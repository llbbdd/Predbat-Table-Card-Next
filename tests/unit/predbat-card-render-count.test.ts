import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import '../../src/predbat-card';
import { Temporal } from '@js-temporal/polyfill';
import { PredbatData } from '../../src/PredbatData';
import { PredbatRawDataSchema } from '../../src/schemas/predbat';
import { TableRenderer } from '../../src/utils/TableRenderer';
import { sampleRawPlan } from './helpers/predbat-plan';

type CardElement = HTMLElement & {
  setConfig(config: Record<string, unknown>): void;
  setPlanData(data: PredbatData): void;
  hass: Record<string, unknown>;
};

type CardInternals = {
  _weatherService: { _onUpdate: (() => void) | null };
  _tableRenderer: { _onUpdateRequested: (() => void) | null };
};

const cardConstructor = (): CustomElementConstructor => {
  const constructor = customElements.get('predbat-card-next');

  if (constructor === undefined) throw new Error('predbat-card-next is not registered');

  return constructor;
};

const planAt = (soc: number): Record<string, unknown> => {
  const time = Temporal.Now.plainDateTimeISO().add({ days: 1 }).with({
    hour: 13,
    minute: 0,
    second: 0,
    millisecond: 0,
    microsecond: 0,
    nanosecond: 0
  }).toString();
  const plan = sampleRawPlan(time);
  const rows = plan.rows as Array<Record<string, unknown>>;

  rows[0].soc_percent = soc;
  plan.timestamp = `plan-${soc}`;

  return plan;
};

type HassOptions = {
  generating?: boolean;
  chargeOverride?: string;
};

const hassFor = (raw: Record<string, unknown>, lastUpdated: string, options: HassOptions = {}): Record<string, unknown> => ({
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
    },
    'switch.predbat_active': {
      entity_id: 'switch.predbat_active',
      state: options.generating === true ? 'on' : 'off',
      last_updated: lastUpdated,
      attributes: {}
    },
    'select.predbat_manual_charge': {
      entity_id: 'select.predbat_manual_charge',
      state: options.chargeOverride ?? '',
      last_updated: lastUpdated,
      attributes: { options: [] }
    }
  },
  connection: null
});

const originalFetch = globalThis.fetch;

let card: CardElement | null = null;
let renderSpy: jest.SpiedFunction<TableRenderer['render']>;

const mountCard = (): CardElement => {
  const element = new (cardConstructor())() as CardElement;

  element.setConfig({ type: 'custom:predbat-card-next', columns: ['soc-column'] });
  document.body.appendChild(element);
  card = element;

  return element;
};

const loadInitialPlan = async (element: CardElement): Promise<void> => {
  element.hass = hassFor(planAt(50), 'plan-v1');
  await jest.advanceTimersByTimeAsync(0);
  renderSpy.mockClear();
};

beforeEach(() => {
  jest.useFakeTimers();
  (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(() => Promise.reject(new Error('offline')));
  renderSpy = jest.spyOn(TableRenderer.prototype, 'render');
});

afterEach(() => {
  card?.remove();
  card = null;
  jest.useRealTimers();
  jest.restoreAllMocks();
  (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
});

describe('render redundancy', () => {
  it('renders once for a recalculated plan on the state path', async () => {
    const element = mountCard();

    await loadInitialPlan(element);

    element.hass = hassFor(planAt(80), 'plan-v2');
    await jest.advanceTimersByTimeAsync(0);

    expect(renderSpy).toHaveBeenCalledTimes(1);
  });

  it('updates the generating spinner without rebuilding the table', async () => {
    const element = mountCard();

    await loadInitialPlan(element);

    element.hass = hassFor(planAt(50), 'plan-v1', { generating: true });
    await jest.advanceTimersByTimeAsync(0);

    element.hass = hassFor(planAt(50), 'plan-v1', { generating: false });
    await jest.advanceTimersByTimeAsync(0);

    expect(renderSpy).not.toHaveBeenCalled();
  });

  it('still renders when an override changes', async () => {
    const element = mountCard();

    await loadInitialPlan(element);

    element.hass = hassFor(planAt(50), 'plan-v1', { chargeOverride: 'Mon 13:00' });
    await jest.advanceTimersByTimeAsync(0);

    expect(renderSpy).toHaveBeenCalledTimes(1);
  });

  it('skips a plan with the same timestamp but renders a new one', async () => {
    const element = mountCard();

    await loadInitialPlan(element);

    element.setPlanData(new PredbatData(null, PredbatRawDataSchema.parse(planAt(50))));

    expect(renderSpy).not.toHaveBeenCalled();

    element.setPlanData(new PredbatData(null, PredbatRawDataSchema.parse(planAt(80))));

    expect(renderSpy).toHaveBeenCalledTimes(1);
  });

  it('renders from the weather and renderer update hooks without REST', async () => {
    const element = mountCard();
    const internals = element as unknown as CardInternals;

    await loadInitialPlan(element);

    internals._weatherService._onUpdate?.();
    expect(renderSpy).toHaveBeenCalledTimes(1);

    internals._tableRenderer._onUpdateRequested?.();
    expect(renderSpy).toHaveBeenCalledTimes(2);
  });
});
