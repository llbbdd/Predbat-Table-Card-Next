import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import '../../src/predbat-card';
import { planParseRetryDelayMs } from '../../src/constants';

type CardElement = HTMLElement & {
  setConfig(config: Record<string, unknown>): void;
  hass: Record<string, unknown>;
};

const cardConstructor = (): CustomElementConstructor => {
  const constructor = customElements.get('predbat-card-next');

  if (constructor === undefined) throw new Error('predbat-card-next is not registered');

  return constructor;
};

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const rawPlan = (): Record<string, unknown> => ({
  rows: [
    {
      time: '2026-10-23T10:00:00',
      slot_minute: 600,
      import_rate: 28.82,
      export_rate: 18.79,
      import_rate_adjusted: 31.77,
      export_rate_adjusted: 17.14,
      state: 'Demand',
      state_target: '',
      state_override: '',
      state_html: '&rarr;',
      state_text: '&rarr;',
      state_color: '#FFFFFF',
      state2_text: null,
      state2_color: null,
      show_limit: '',
      pv_forecast: 0.06,
      pv_forecast10: 0.01,
      pv_forecast_total: 0.06,
      load_forecast: 0.5,
      load_forecast10: 0.48,
      load_forecast_total: 0.5,
      clipped: 0,
      rate_color_import: '#F18261',
      rate_color_export: '#dcdcdc',
      pv_color: '#FFFFFF',
      load_color: '#FFFF00',
      soc_color: '#FFFF00',
      cost_color: '#FFFFFF',
      clipped_color: '#FFFFFF',
      extra_load: 0.04,
      extra_load_total: 0.04,
      extra_color: '#FFFF00',
      soc_percent: 50,
      soc_change: 0,
      soc_sym: '&rarr;',
      cost_change: 0.01,
      rowspan_state: 0,
      skip_state_cell: false,
      rowspan_limit: 0,
      skip_limit_cell: false,
      split: false
    }
  ],
  import_cost_threshold: 14.13,
  export_cost_threshold: 26.49,
  currency_symbols: ['£', 'p'],
  soc: 50,
  soc_max: 100,
  reserve: 10,
  time: '2026-10-23T10:00:00',
  mode: 'Control charge & discharge',
  plan_debug: false,
  forecast_minutes: 2880,
  end_record: 0,
  end_plan: 0,
  num_cars: 0,
  iboost_enable: false,
  carbon_enable: false,
  manual_load_value: 0.5,
  totals: {
    pv_forecast: 0.06,
    load_forecast: 0.5,
    clipped: 0,
    extra_load: 0.04,
    soc_percent: 50
  },
  timestamp: '2026-10-23T10:00:00+01:00'
});

const invalidPlan = (): Record<string, unknown> => ({ rows: [] });

const differentInvalidPlan = (): Record<string, unknown> => ({ rows: 'not-an-array' });

const hassFor = (raw: unknown, lastUpdated: string, sendMessagePromise?: () => Promise<unknown>): Record<string, unknown> => ({
  states: {
    'predbat.plan_html': {
      entity_id: 'predbat.plan_html',
      state: 'idle',
      last_updated: lastUpdated,
      attributes: { raw }
    },
    'predbat.cost_yesterday': {
      entity_id: 'predbat.cost_yesterday',
      state: '0',
      last_updated: lastUpdated,
      attributes: { json: raw }
    }
  },
  connection: sendMessagePromise === undefined ? null : { sendMessagePromise }
});

const originalFetch = globalThis.fetch;

let card: CardElement | null = null;

const mountCard = (config: Record<string, unknown> = {}): CardElement => {
  const element = new (cardConstructor())() as CardElement;

  element.setConfig({ type: 'custom:predbat-card-next', columns: ['soc-column'], ...config });
  document.body.appendChild(element);
  card = element;

  return element;
};

beforeEach(() => {
  (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(() => Promise.reject(new Error('offline')));
});

afterEach(() => {
  card?.remove();
  card = null;
  (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('plan parse retry', () => {
  it('attempts a failing payload once across ten state events', async () => {
    const sendMessagePromise = jest.fn(async () => ({}));
    const element = mountCard({ iboost_history_entity: 'sensor.iboost_history' });
    const hass = hassFor(invalidPlan(), 'plan-v1', sendMessagePromise);

    element.hass = hass;

    for (let event = 0; event < 9; event++) {
      element.hass = hass;
    }

    await flush();

    expect(sendMessagePromise).toHaveBeenCalledTimes(1);

    // Events arriving after the failure settle must not retry the same version.
    for (let event = 0; event < 10; event++) {
      element.hass = hass;
    }

    await flush();

    expect(sendMessagePromise).toHaveBeenCalledTimes(1);
  });

  it('picks up a payload that becomes valid under a new plan version', async () => {
    const sendMessagePromise = jest.fn(async () => ({}));
    const element = mountCard({ iboost_history_entity: 'sensor.iboost_history' });

    element.hass = hassFor(invalidPlan(), 'plan-v1', sendMessagePromise);
    await flush();

    expect(element.querySelector('.error-card')).not.toBeNull();

    element.hass = hassFor(rawPlan(), 'plan-v2', sendMessagePromise);
    await flush();

    expect(element.querySelector('.error-card')).toBeNull();
    expect(element.querySelector('table.predbat-table')).not.toBeNull();
  });

  it('does not start a second attempt while the first is still running', async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    const firstAttempt = new Promise<unknown>((resolve) => {
      resolveFirst = resolve;
    });

    const sendMessagePromise = jest.fn(() => firstAttempt);
    const element = mountCard({ iboost_history_entity: 'sensor.iboost_history' });

    element.hass = hassFor(invalidPlan(), 'plan-v1', sendMessagePromise);
    element.hass = hassFor(invalidPlan(), 'plan-v2', sendMessagePromise);

    // Let the first attempt reach the recorder query.
    await Promise.resolve();
    await Promise.resolve();

    expect(sendMessagePromise).toHaveBeenCalledTimes(1);

    resolveFirst({});
    await flush();

    expect(sendMessagePromise).toHaveBeenCalledTimes(2);
  });

  it('logs a failure once per distinct error rather than once per event', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const element = mountCard();

    const firstFailure = hassFor(invalidPlan(), 'plan-v1');
    const secondFailure = hassFor(differentInvalidPlan(), 'plan-v2');

    for (let event = 0; event < 10; event++) {
      element.hass = firstFailure;
    }

    await flush();

    expect(errorSpy).toHaveBeenCalledTimes(1);

    element.hass = secondFailure;

    await flush();

    expect(errorSpy).toHaveBeenCalledTimes(2);

    for (let event = 0; event < 10; event++) {
      element.hass = secondFailure;
    }

    await flush();

    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  it('retries a failed payload after a bounded delay', async () => {
    jest.useFakeTimers();

    const element = mountCard();
    const hass = hassFor(invalidPlan(), 'plan-v1');

    element.hass = hass;

    for (let i = 0; i < 10; i++) await Promise.resolve();
    await jest.advanceTimersByTimeAsync(0);

    expect(element.querySelector('.error-card')).not.toBeNull();

    // The payload is replaced in place, with no new plan version to trigger a parse.
    (hass.states as Record<string, { attributes: Record<string, unknown> }>)['predbat.plan_html'].attributes.raw = rawPlan();
    (hass.states as Record<string, { attributes: Record<string, unknown> }>)['predbat.cost_yesterday'].attributes.json = rawPlan();

    element.hass = hass;

    for (let i = 0; i < 10; i++) await Promise.resolve();
    await jest.advanceTimersByTimeAsync(0);

    expect(element.querySelector('.error-card')).not.toBeNull();

    await jest.advanceTimersByTimeAsync(planParseRetryDelayMs);

    expect(element.querySelector('.error-card')).toBeNull();
    expect(element.querySelector('table.predbat-table')).not.toBeNull();
  });
});
