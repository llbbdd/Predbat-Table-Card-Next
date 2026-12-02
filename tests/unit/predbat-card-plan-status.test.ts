import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import '../../src/predbat-card';

type CardElement = HTMLElement & {
  setConfig(config: Record<string, unknown>): void;
  hass: Record<string, unknown>;
  setPlanData(data: unknown): void;
};

const cardConstructor = (): CustomElementConstructor => {
  const constructor = customElements.get('predbat-card-next');

  if (constructor === undefined) throw new Error('predbat-card-next is not registered');

  return constructor;
};

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const planData = (): unknown => ({ plan: new Map(), hasData: {}, totals: new Map() });

const originalFetch = globalThis.fetch;

let card: CardElement | null = null;

const mountCard = (config: Record<string, unknown>): CardElement => {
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
});

describe('plan status', () => {
  it('shows plan data that arrives after the state path failed', () => {
    const element = mountCard({});

    element.hass = { states: {}, connection: null };

    expect(element.querySelector('.error-card')).not.toBeNull();

    element.setPlanData(planData());

    expect(element.querySelector('.error-card')).toBeNull();
    expect(element.querySelector('table.predbat-table')).not.toBeNull();
  });

  it('ignores a state-path failure that lands after REST has taken over', async () => {
    const fetchMock = jest.fn();
    let resolveProbe: (response: unknown) => void = () => {};
    const probe = new Promise<unknown>((resolve) => {
      resolveProbe = resolve;
    });
    fetchMock.mockReturnValue(probe);

    let resolveRecorder: (value: unknown) => void = () => {};
    const recorder = new Promise<unknown>((resolve) => {
      resolveRecorder = resolve;
    });

    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;

    const element = mountCard({ iboost_history_entity: 'sensor.iboost_history' });

    element.hass = {
      states: {
        'predbat.plan_html': { state: 'idle', last_updated: 'T1', attributes: {} }
      },
      connection: { sendMessagePromise: (): Promise<unknown> => recorder }
    };

    // The REST probe answers while the state path is still waiting on the recorder.
    resolveProbe({ ok: true, json: async () => ({}) });
    await flush();

    element.setPlanData(planData());

    expect(element.querySelector('table.predbat-table')).not.toBeNull();

    // The state parse now fails; it must not overwrite the REST-provided table.
    resolveRecorder({});
    await flush();

    expect(element.querySelector('.error-card')).toBeNull();
    expect(element.querySelector('table.predbat-table')).not.toBeNull();
  });
});
