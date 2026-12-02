import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import type { Connection } from 'home-assistant-js-websocket';
import { WeatherService } from '../../../src/services/weather-service';

type SubscribeMessageMock = jest.Mock<(...args: unknown[]) => Promise<() => Promise<void>>>;

const connectionWith = (subscribeMessage: SubscribeMessageMock): Connection =>
  ({ subscribeMessage } as unknown as Connection);

const subscribeMessageMock = (): SubscribeMessageMock =>
  jest.fn<(...args: unknown[]) => Promise<() => Promise<void>>>();

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('weather subscription lifecycle', () => {
  it('sends one subscribe frame for two config sets before the connection arrives', async () => {
    const service = new WeatherService();
    const unsubscribe = jest.fn(async () => {});
    const subscribeMessage = subscribeMessageMock();

    subscribeMessage.mockResolvedValue(unsubscribe);

    const first = service.subscribe('weather.home');
    const second = service.subscribe('weather.home');

    expect(service.subscribed).toBe(true);
    expect(subscribeMessage).not.toHaveBeenCalled();

    service.connection = connectionWith(subscribeMessage);

    await jest.advanceTimersByTimeAsync(1000);
    await Promise.all([first, second]);

    expect(subscribeMessage).toHaveBeenCalledTimes(1);
    expect(subscribeMessage).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ entity_id: 'weather.home' })
    );

    await service.unsubscribe();

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending subscription when the card is removed before the connection arrives', async () => {
    const service = new WeatherService();
    const subscribeMessage = subscribeMessageMock();
    const pending = service.subscribe('weather.home');

    await service.unsubscribe();

    service.connection = connectionWith(subscribeMessage);

    await jest.advanceTimersByTimeAsync(1000);
    await pending;

    expect(subscribeMessage).not.toHaveBeenCalled();
    expect(service.subscribed).toBe(false);
  });

  it('unsubscribes a live subscription even when no forecast has arrived', async () => {
    const service = new WeatherService();
    const unsubscribe = jest.fn(async () => {});
    const subscribeMessage = subscribeMessageMock();

    subscribeMessage.mockResolvedValue(unsubscribe);
    service.connection = connectionWith(subscribeMessage);

    await service.subscribe('weather.home');

    expect(service.subscribed).toBe(true);
    expect(service.getWeatherData(2)).toBeNull();

    await service.unsubscribe();

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(service.subscribed).toBe(false);
  });

  it('releases the old entity and subscribes the new one when weather_entity changes', async () => {
    const service = new WeatherService();
    const oldUnsubscribe = jest.fn(async () => {});
    const newUnsubscribe = jest.fn(async () => {});
    const subscribeMessage = subscribeMessageMock();

    subscribeMessage
      .mockResolvedValueOnce(oldUnsubscribe)
      .mockResolvedValueOnce(newUnsubscribe);

    service.connection = connectionWith(subscribeMessage);

    await service.subscribe('weather.home');
    await service.subscribe('weather.work');

    expect(oldUnsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribeMessage).toHaveBeenCalledTimes(2);
    expect(subscribeMessage).toHaveBeenNthCalledWith(
      1,
      expect.any(Function),
      expect.objectContaining({ entity_id: 'weather.home' })
    );
    expect(subscribeMessage).toHaveBeenNthCalledWith(
      2,
      expect.any(Function),
      expect.objectContaining({ entity_id: 'weather.work' })
    );

    await service.unsubscribe();

    expect(newUnsubscribe).toHaveBeenCalledTimes(1);
  });

  it('does not resubscribe when the same entity is configured again', async () => {
    const service = new WeatherService();
    const unsubscribe = jest.fn(async () => {});
    const subscribeMessage = subscribeMessageMock();

    subscribeMessage.mockResolvedValue(unsubscribe);
    service.connection = connectionWith(subscribeMessage);

    await service.subscribe('weather.home');
    await service.subscribe('weather.home');

    expect(subscribeMessage).toHaveBeenCalledTimes(1);

    await service.unsubscribe();
  });

  it('waits for a slow teardown before opening the new subscription', async () => {
    const service = new WeatherService();
    let resolveOldUnsubscribe: () => void = () => {};
    const slowUnsubscribe = jest.fn(() => new Promise<void>((resolve) => {
      resolveOldUnsubscribe = resolve;
    }));
    const newUnsubscribe = jest.fn(async () => {});
    const subscribeMessage = subscribeMessageMock();

    subscribeMessage
      .mockResolvedValueOnce(slowUnsubscribe)
      .mockResolvedValueOnce(newUnsubscribe);

    service.connection = connectionWith(subscribeMessage);

    await service.subscribe('weather.home');

    const change = service.subscribe('weather.work');

    await jest.advanceTimersByTimeAsync(0);

    expect(subscribeMessage).toHaveBeenCalledTimes(1);

    resolveOldUnsubscribe();

    await change;

    expect(subscribeMessage).toHaveBeenCalledTimes(2);
    expect(subscribeMessage).toHaveBeenNthCalledWith(
      2,
      expect.any(Function),
      expect.objectContaining({ entity_id: 'weather.work' })
    );
  });

  it('tears down when the configured entity is removed', async () => {
    const service = new WeatherService();
    const unsubscribe = jest.fn(async () => {});
    const subscribeMessage = subscribeMessageMock();

    subscribeMessage.mockResolvedValue(unsubscribe);
    service.connection = connectionWith(subscribeMessage);

    await service.subscribe('weather.home');
    await service.subscribe(undefined);

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(service.subscribed).toBe(false);
  });

  it('releases a subscription that resolves after teardown', async () => {
    const service = new WeatherService();
    let resolveSubscribe: (unsubscribe: () => Promise<void>) => void = () => {};
    const subscribeMessage = subscribeMessageMock();

    subscribeMessage.mockReturnValue(new Promise<() => Promise<void>>((resolve) => {
      resolveSubscribe = resolve;
    }));

    service.connection = connectionWith(subscribeMessage);

    const pending = service.subscribe('weather.home');

    await jest.advanceTimersByTimeAsync(0);

    expect(subscribeMessage).toHaveBeenCalledTimes(1);

    await service.unsubscribe();

    const lateUnsubscribe = jest.fn(async () => {});

    resolveSubscribe(lateUnsubscribe);
    await pending;
    await jest.advanceTimersByTimeAsync(0);

    expect(lateUnsubscribe).toHaveBeenCalledTimes(1);
    expect(service.subscribed).toBe(false);
  });

  it('recovers when the previous unsubscribe rejects', async () => {
    const service = new WeatherService();
    const rejectedUnsubscribe = jest.fn(async () => {
      throw new Error('unsubscribe failed');
    });
    const recoveredUnsubscribe = jest.fn(async () => {});
    const subscribeMessage = subscribeMessageMock();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    subscribeMessage
      .mockResolvedValueOnce(rejectedUnsubscribe)
      .mockResolvedValueOnce(recoveredUnsubscribe);

    service.connection = connectionWith(subscribeMessage);

    await service.subscribe('weather.home');
    await expect(service.unsubscribe()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalled();

    await service.subscribe('weather.home');

    expect(subscribeMessage).toHaveBeenCalledTimes(2);
    expect(service.subscribed).toBe(true);

    await service.unsubscribe();

    expect(recoveredUnsubscribe).toHaveBeenCalledTimes(1);
  });
});
