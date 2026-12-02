import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import '../../src/predbat-card';
import { Temporal } from '@js-temporal/polyfill';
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

const hassFor = (raw: Record<string, unknown>, lastUpdated: string): Record<string, unknown> => ({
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
  connection: null
});

const restResponse = (plan: Record<string, unknown>): unknown => ({
  ok: true,
  status: 200,
  json: async () => ({ plan, yesterday: plan })
});

const originalFetch = globalThis.fetch;

let card: CardElement | null = null;

const mountCard = (): CardElement => {
  const element = new (cardConstructor())() as CardElement;

  element.setConfig({ type: 'custom:predbat-card-next', columns: ['soc-column'] });
  document.body.appendChild(element);
  card = element;

  return element;
};

const socText = (element: CardElement): string | null | undefined => element.querySelector('.batterySoC')?.textContent;

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  card?.remove();
  card = null;
  jest.useRealTimers();
  jest.restoreAllMocks();
  (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
});

describe('plan refresh', () => {
  it('re-renders when a recalculated plan arrives over the state path', async () => {
    (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(() => Promise.reject(new Error('offline')));

    const element = mountCard();

    element.hass = hassFor(planAt(50), 'plan-v1');
    await jest.advanceTimersByTimeAsync(0);

    expect(socText(element)).toBe('50%');

    element.hass = hassFor(planAt(80), 'plan-v2');
    await jest.advanceTimersByTimeAsync(0);

    expect(socText(element)).toBe('80%');
  });

  it('fetches immediately when a recalculated plan arrives over the REST path', async () => {
    let planDataCalls = 0;
    const fetchMock = jest.fn((url: string): Promise<unknown> => {
      if (!url.includes('/api/plan_data')) return Promise.reject(new Error('offline'));

      planDataCalls += 1;

      if (planDataCalls === 1) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      if (planDataCalls === 2) return Promise.resolve(restResponse(planAt(50)));

      return Promise.resolve(restResponse(planAt(80)));
    });

    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;

    const element = mountCard();

    await jest.advanceTimersByTimeAsync(0);

    expect(planDataCalls).toBe(2);
    expect(socText(element)).toBe('50%');

    const recalculated = hassFor(planAt(80), 'plan-v2');

    element.hass = recalculated;
    await jest.advanceTimersByTimeAsync(0);

    // The plan entity changed, so a fetch happens without waiting for the next poll.
    expect(planDataCalls).toBe(3);
    expect(socText(element)).toBe('80%');

    // The same plan version must not keep triggering fetches.
    element.hass = recalculated;
    await jest.advanceTimersByTimeAsync(0);

    expect(planDataCalls).toBe(3);
  });
});
