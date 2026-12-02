import { describe, it, expect, jest } from '@jest/globals';
import { WeatherForecastArray, WeatherForecastArraySchema } from '../../../src/schemas/weather';
import { WeatherService, WeatherRowData } from '../../../src/services/weather-service';

describe('weather forecast wall-clock alignment', () => {
  it('turns a forecast instant into the local wall-clock key', () => {
    const localMidnight = new Date(2026, 6, 1, 0, 0, 0);

    const parsed = WeatherForecastArraySchema.parse([
      { condition: 'sunny', datetime: localMidnight.toISOString(), temperature: 20, precipitation: 0 }
    ]);

    expect(parsed[0].datetime).toBe('2026-07-01T00:00:00');
  });

  it('covers the final hour of the requested window', () => {
    const forecast = WeatherForecastArraySchema.parse(
      Array.from({ length: 48 }, (_, index) => {
        const hour = new Date(2026, 6, 1, index, 0, 0);

        return { condition: 'sunny', datetime: hour.toISOString(), temperature: 15, precipitation: 0 };
      })
    );

    const service = new WeatherService();
    (service as unknown as { _forecast: typeof forecast })._forecast = forecast;

    const weather = service.getWeatherData(2);

    expect(weather?.size).toBe(48);
    expect(weather?.has('2026-07-01T23:00:00')).toBe(true);
    expect(weather?.has('2026-07-02T23:00:00')).toBe(true);
  });
});

describe('empty forecast', () => {
  const serviceWithEmptyForecast = (): WeatherService => {
    const service = new WeatherService();
    (service as unknown as { _forecast: WeatherForecastArray })._forecast = [];

    return service;
  };

  it('treats an empty forecast as no weather instead of throwing', () => {
    expect(serviceWithEmptyForecast().getWeatherData(2)).toBeNull();
  });

  it('warns once, not on every render', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const service = serviceWithEmptyForecast();

    service.getWeatherData(2);
    service.getWeatherData(2);

    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('temperature colour', () => {
  const temperatureColour = (temperature: number, unit: '°C' | '°F'): string => {
    const service = new WeatherService();

    service.temperatureUnit = { friendly_name: 'Home', temperature_unit: unit };

    (service as unknown as { _forecast: WeatherForecastArray })._forecast = WeatherForecastArraySchema.parse([
      { condition: 'sunny', datetime: '2026-07-01T12:00:00', temperature, precipitation: 0 }
    ]);

    const colour = service.getWeatherData(1)?.get('2026-07-01T12:00:00')?.['temp-column']?.colour;

    if (colour === undefined) throw new Error('temperature colour was not produced');

    return colour;
  };

  it('keeps a below-zero Celsius temperature on the scale', () => {
    expect(temperatureColour(-7, '°C')).toBe('rgb(42, 132, 196)');
  });

  it('renders Fahrenheit the same way round as Celsius', () => {
    expect(temperatureColour(104, '°F')).toBe('rgb(220, 67, 20)');
    expect(temperatureColour(14, '°F')).toBe('rgb(31, 136, 207)');
  });
});

describe('rain column', () => {
  const NOON = '2026-07-01T12:00:00';

  const rainCell = (items: unknown[]): WeatherRowData['rain-column'] | undefined => {
    const service = new WeatherService();
    (service as unknown as { _forecast: WeatherForecastArray })._forecast = WeatherForecastArraySchema.parse(items);

    return service.getWeatherData(1)?.get(NOON)?.['rain-column'];
  };

  it('uses the precipitation probability, not the millimetres', () => {
    const cell = rainCell([
      { condition: 'rainy', datetime: NOON, temperature: 12, precipitation: 0.4, precipitation_probability: 80 }
    ]);

    expect(cell?.value).toBe(80);
  });

  it('keeps a low probability low even when the amount is high', () => {
    const cell = rainCell([
      { condition: 'rainy', datetime: NOON, temperature: 12, precipitation: 5, precipitation_probability: 10 }
    ]);

    expect(cell?.value).toBe(10);
  });

  it('leaves the cell empty when no probability is reported', () => {
    const cell = rainCell([
      { condition: 'rainy', datetime: NOON, temperature: 12, precipitation: 0.4 }
    ]);

    expect(cell).toBeNull();
  });

  it('leaves the cell empty when the probability is explicitly null', () => {
    const cell = rainCell([
      { condition: 'rainy', datetime: NOON, temperature: 12, precipitation: 0.4, precipitation_probability: null }
    ]);

    expect(cell).toBeNull();
  });
});
