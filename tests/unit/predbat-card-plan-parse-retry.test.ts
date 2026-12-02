import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import '../../src/predbat-card';
import { planParseRetryDelayMs } from '../../src/constants';
import { sampleRawPlan } from './helpers/predbat-plan';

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

    element.hass = hassFor(sampleRawPlan(), 'plan-v2', sendMessagePromise);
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
    (hass.states as Record<string, { attributes: Record<string, unknown> }>)['predbat.plan_html'].attributes.raw = sampleRawPlan();
    (hass.states as Record<string, { attributes: Record<string, unknown> }>)['predbat.cost_yesterday'].attributes.json = sampleRawPlan();

    element.hass = hass;

    for (let i = 0; i < 10; i++) await Promise.resolve();
    await jest.advanceTimersByTimeAsync(0);

    expect(element.querySelector('.error-card')).not.toBeNull();

    await jest.advanceTimersByTimeAsync(planParseRetryDelayMs);

    expect(element.querySelector('.error-card')).toBeNull();
    expect(element.querySelector('table.predbat-table')).not.toBeNull();
  });
});
