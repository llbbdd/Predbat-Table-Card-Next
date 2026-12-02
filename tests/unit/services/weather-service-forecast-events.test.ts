import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import type { Connection } from 'home-assistant-js-websocket';
import { WeatherService } from '../../../src/services/weather-service';

type ForecastCallback = (event: unknown) => void;

let warn: jest.SpiedFunction<typeof console.warn>;

const validItem = (hour: number): Record<string, unknown> => ({
  condition: 'sunny',
  datetime: new Date(2026, 6, 1, hour, 0, 0).toISOString(),
  temperature: 20,
  precipitation: 0
});

const setupService = async (): Promise<{ service: WeatherService; emit: (event: unknown) => void }> => {
  let forecastCallback: ForecastCallback | null = null;
  const unsubscribe = jest.fn(async () => {});
  const subscribeMessage = jest.fn((callback: ForecastCallback) => {
    forecastCallback = callback;

    return Promise.resolve(unsubscribe);
  });
  const service = new WeatherService();

  service.connection = { subscribeMessage } as unknown as Connection;

  await service.subscribe('weather.home');

  return {
    service,
    emit: (event: unknown): void => {
      if (forecastCallback === null) throw new Error('weather subscription callback was not captured');

      forecastCallback(event);
    }
  };
};

beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('weather forecast subscription events', () => {
  it('logs a null forecast once and keeps the previous forecast intact', async () => {
    const { service, emit } = await setupService();

    emit({ forecast: [validItem(12)] });

    expect(service.getWeatherData(1)?.has('2026-07-01T12:00:00')).toBe(true);

    expect(() => emit({ forecast: null })).not.toThrow();
    expect(() => emit({ forecast: null })).not.toThrow();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(service.getWeatherData(1)?.has('2026-07-01T12:00:00')).toBe(true);

    // A different invalid shape is a distinct error and is logged as such.
    expect(() => emit({ forecast: 'not-an-array' })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('drops only the malformed items when the rest of the forecast is usable', async () => {
    const { service, emit } = await setupService();
    const missingTemperature = validItem(13);
    const missingPrecipitation = validItem(14);

    delete missingTemperature.temperature;
    delete missingPrecipitation.precipitation;

    emit({
      forecast: [
        validItem(12),
        missingTemperature,
        missingPrecipitation,
        validItem(15)
      ]
    });

    const weather = service.getWeatherData(1);

    // The item missing precipitation is still usable; only the one missing temperature is dropped.
    expect(weather?.size).toBe(3);
    expect(weather?.has('2026-07-01T12:00:00')).toBe(true);
    expect(weather?.has('2026-07-01T14:00:00')).toBe(true);
    expect(weather?.has('2026-07-01T15:00:00')).toBe(true);
  });

  it('drops only the item with an invalid datetime', async () => {
    const { service, emit } = await setupService();
    const invalidDatetime = { ...validItem(13), datetime: 'not-a-date' };

    expect(() => emit({
      forecast: [
        validItem(12),
        invalidDatetime,
        validItem(15)
      ]
    })).not.toThrow();

    const weather = service.getWeatherData(1);

    expect(weather?.size).toBe(2);
    expect(weather?.has('2026-07-01T12:00:00')).toBe(true);
    expect(weather?.has('2026-07-01T15:00:00')).toBe(true);
  });

  it('keeps the previous forecast when no item is usable', async () => {
    const { service, emit } = await setupService();

    emit({ forecast: [validItem(12)] });
    emit({ forecast: [{ condition: 'sunny' }, { condition: 'rainy' }] });

    expect(service.getWeatherData(1)?.has('2026-07-01T12:00:00')).toBe(true);
  });

  it('never throws out of the subscription callback', async () => {
    const { service, emit } = await setupService();

    service.onUpdate = (): void => {
      throw new Error('render failed');
    };

    expect(() => emit({ forecast: null })).not.toThrow();
    expect(() => emit({ forecast: 'not-an-array' })).not.toThrow();
    expect(() => emit({ forecast: [validItem(12)] })).not.toThrow();
  });
});
