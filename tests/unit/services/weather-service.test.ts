import { describe, it, expect } from '@jest/globals';
import { WeatherForecastArraySchema } from '../../../src/schemas/weather';
import { WeatherService } from '../../../src/services/weather-service';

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
