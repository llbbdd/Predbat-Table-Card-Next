import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import '../../src/predbat-card';

type CardElement = HTMLElement & {
  setConfig(config: Record<string, unknown>): void;
  hass: Record<string, unknown>;
};

const cardConstructor = (): CustomElementConstructor => {
  const constructor = customElements.get('predbat-card-next');

  if (constructor === undefined) throw new Error('predbat-card-next is not registered');

  return constructor;
};

const originalFetch = globalThis.fetch;

let card: CardElement | null = null;

const mountCard = (config: Record<string, unknown>): CardElement => {
  const element = new (cardConstructor())() as CardElement;

  element.setConfig({ type: 'custom:predbat-card-next', columns: ['soc-column'], ...config });
  document.body.appendChild(element);
  card = element;

  return element;
};

const connectionWith = (subscribeMessage: jest.Mock): Record<string, unknown> => ({ subscribeMessage });

beforeEach(() => {
  jest.useFakeTimers();
  (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(() => Promise.reject(new Error('offline')));
});

afterEach(() => {
  card?.remove();
  card = null;
  jest.useRealTimers();
  jest.restoreAllMocks();
  (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
});

describe('card weather subscription lifecycle', () => {
  it('sends one subscribe frame for two config sets and tears it down on removal', async () => {
    const unsubscribe = jest.fn(async () => {});
    const subscribeMessage = jest.fn<(...args: unknown[]) => Promise<() => Promise<void>>>()
      .mockResolvedValue(unsubscribe);

    const element = mountCard({ weather_entity: 'weather.home' });

    element.setConfig({
      type: 'custom:predbat-card-next',
      columns: ['soc-column'],
      weather_entity: 'weather.home'
    });

    element.hass = { states: {}, connection: connectionWith(subscribeMessage) };

    await jest.advanceTimersByTimeAsync(1000);

    expect(subscribeMessage).toHaveBeenCalledTimes(1);

    element.remove();

    await jest.advanceTimersByTimeAsync(0);

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('resubscribes when weather_entity changes', async () => {
    const oldUnsubscribe = jest.fn(async () => {});
    const newUnsubscribe = jest.fn(async () => {});
    const subscribeMessage = jest.fn<(...args: unknown[]) => Promise<() => Promise<void>>>()
      .mockResolvedValueOnce(oldUnsubscribe)
      .mockResolvedValueOnce(newUnsubscribe);

    const element = mountCard({ weather_entity: 'weather.home' });

    element.hass = { states: {}, connection: connectionWith(subscribeMessage) };

    await jest.advanceTimersByTimeAsync(1000);

    expect(subscribeMessage).toHaveBeenCalledTimes(1);

    element.setConfig({
      type: 'custom:predbat-card-next',
      columns: ['soc-column'],
      weather_entity: 'weather.work'
    });

    await jest.advanceTimersByTimeAsync(0);

    expect(oldUnsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribeMessage).toHaveBeenCalledTimes(2);
    expect(subscribeMessage).toHaveBeenNthCalledWith(
      2,
      expect.any(Function),
      expect.objectContaining({ entity_id: 'weather.work' })
    );
  });
});
