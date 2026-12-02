import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import '../../src/predbat-card';
import { sampleRawPlan } from './helpers/predbat-plan';

type CardElement = HTMLElement & {
  setConfig(config: Record<string, unknown>): void;
  setPlanData(data: unknown): void;
};

const cardConstructor = (): CustomElementConstructor => {
  const constructor = customElements.get('predbat-card-next');

  if (constructor === undefined) throw new Error('predbat-card-next is not registered');

  return constructor;
};

const planData = (): unknown => ({ plan: new Map(), hasData: {}, totals: new Map() });

const originalFetch = globalThis.fetch;

let card: CardElement | null = null;

const mountCard = (): CardElement => {
  const element = new (cardConstructor())() as CardElement;

  element.setConfig({ type: 'custom:predbat-card-next', columns: ['soc-column'] });
  document.body.appendChild(element);
  card = element;

  return element;
};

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

describe('REST API stale data', () => {
  it('keeps the last plan visible while showing that it is stale, then clears the notice', async () => {
    let planDataCalls = 0;

    const fetchMock = jest.fn((url: string): Promise<unknown> => {
      if (!url.includes('/api/plan_data')) return Promise.reject(new Error('offline'));

      planDataCalls += 1;

      if (planDataCalls === 1) {
        // Availability probe: REST is present.
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      }

      if (planDataCalls === 2) {
        // First plan request fails.
        return Promise.reject(new TypeError('Failed to fetch'));
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ plan: sampleRawPlan(), yesterday: sampleRawPlan() })
      });
    });

    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;

    const element = mountCard();

    await jest.advanceTimersByTimeAsync(0);

    const banner = element.querySelector<HTMLElement>('.stale-banner');

    expect(banner).not.toBeNull();
    expect(banner?.hidden).toBe(false);
    expect(banner?.textContent).toContain('stale');
    expect(banner?.textContent).toContain('retrying');

    element.setPlanData(planData());

    await jest.advanceTimersByTimeAsync(0);

    expect(banner?.hidden).toBe(false);
    expect(banner?.textContent).toContain('last plan');

    // The one-second retry recovers and clears the notice.
    await jest.advanceTimersByTimeAsync(1000);

    expect(banner?.hidden).toBe(true);
    expect(element.querySelector('table.predbat-table')).not.toBeNull();
    expect(planDataCalls).toBe(3);
  });
});
