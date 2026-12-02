import { Connection } from 'home-assistant-js-websocket';
import { Sun, TemperatureUnit } from '../types/home-assistant';
import { ForecastSubscriptionError } from '../utils/ForecastSubscriptionError';
import { maxWeatherSubscriptionRetries, white } from '../constants';
import { getColourFromScale } from '../utils/general-utils';
import { WeatherAttributesSchema, WeatherForecastArray, WeatherForecastArraySchema } from '../schemas/weather';
import { logger } from '../utils/logger';
import { Temporal } from '@js-temporal/polyfill';

export type WeatherRowData = {
  'weather-column': { value: string, colour: string } | null;
  'temp-column': { value: number, colour: string } | null;
  'rain-column': { value: number, colour: string } | null;
};

export class WeatherService {
  private _unsubscribeWeather: (() => Promise<void>) | null = null;
  private _connection: Connection | null = null;
  private _onUpdate: (() => void) | null = null;
  private _temperatureUnit: TemperatureUnit | null = null;
  private _forecast: WeatherForecastArray | null = null;
  private _sun: Sun | null = null;
  private _emptyForecastWarned = false;

  public getWeatherData(days: number): Map<string, WeatherRowData> | null {
    if (this._forecast === null) return null;

    if (this._forecast.length === 0) {
      if (!this._emptyForecastWarned) {
        this._emptyForecastWarned = true;
        logger.warn('Weather forecast is empty — weather columns will be hidden');
      }

      return null;
    }

    const startIndex = 0;

    // Calculate hours from first entry to end of that day
    const firstItemDate = Temporal.PlainDateTime.from(this._forecast[0].datetime);
    const endOfDay = firstItemDate.with({ hour: 23, minute: 0, second: 0, millisecond: 0 });
    const hoursFirstDay = Math.round(Temporal.Duration.from(firstItemDate.until(endOfDay)).total('hours'));

    // Remaining days after the first day; +1 keeps the 23:00 slot of each full day
    const totalHours = hoursFirstDay + 1 + ((days - 1) * 24);
    const endIndex = Math.min(startIndex + totalHours, this._forecast.length);
    const result = new Map<string, WeatherRowData>();

    const tempUnit = this.temperatureUnit;

    for (let i = startIndex; i < endIndex; i++) {
      const item = this._forecast[i];
      const temp = item.temperature.toFixed(1);

      const weatherColour = tempUnit === '°C'
        ? getColourFromScale(-10, 40, temp, 'redToBlue', true)
        : getColourFromScale(14, 104, temp, 'redToBlue');

      const rainChance = item.precipitation_probability;

      result.set(this._forecast[i].datetime.toString(), {
        'weather-column': { value: this._forecast[i].condition, colour: white },
        'temp-column': { value: this._forecast[i].temperature, colour: weatherColour },
        'rain-column': rainChance === undefined || rainChance === null
          ? null
          : { value: rainChance, colour: white }
      });
    }

    return result;
  }

  public async subscribe(weatherEntityId: string | undefined): Promise<void> {
    if (weatherEntityId === undefined) {
      logger.info('No weather forecast entity configured');
    }
    else {
      // Prevent multiple subscription attempts
      if (this._unsubscribeWeather) return;

      // Exponential backoff because config can initialise before hass
      let attempts = 0;

      while (this._connection === null) {
        attempts++;

        const delayMs = attempts * 1000;

        if (attempts > maxWeatherSubscriptionRetries) {
          throw new Error('throw new Error(`Failed to subscribe to forecast - connection not available after ${maxWeatherSubscriptionRetries} attempts`);');
        }

        logger.info(`Waiting for hass connection... attempt ${attempts}/${maxWeatherSubscriptionRetries} (waiting ${delayMs}ms)`);

        await new Promise(resolve => setTimeout(resolve, delayMs));
      }

      // Attempt weather subscription
      try {
        this._unsubscribeWeather = await this._connection.subscribeMessage(
          (event: { forecast: unknown[]; }) => {
            const validatedForecast = WeatherForecastArraySchema.parse(event.forecast);

            this._forecast = validatedForecast;

            if (validatedForecast.length > 0) this._emptyForecastWarned = false;

            if (this._onUpdate) this._onUpdate();
          },
          {
            type: 'weather/subscribe_forecast',
            entity_id: weatherEntityId,
            forecast_type: 'hourly'
          }
        );

        logger.info('Weather forecast subscription successful');
      }
      catch (error) {
        const forecastSubscriptionError = error as ForecastSubscriptionError;

        if (forecastSubscriptionError.code !== 'invalid_format') {
          logger.error('Failed to subscribe to forecast:', forecastSubscriptionError);
        }

        throw new Error('Failed to subscribe to forecast - Correct the entity value and refresh');
      }
    }
  }

  public get subscribed(): boolean {
    return this._forecast !== null;
  }

  public get temperatureUnit(): TemperatureUnit | null {
    return this._temperatureUnit;
  }

  public set onUpdate(callback: () => void) {
    this._onUpdate = callback;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public set temperatureUnit(weatherAttributes: any) {
    try {
      const validated = WeatherAttributesSchema.parse(weatherAttributes);

      this._temperatureUnit = validated.temperature_unit;
    }
    catch {
      this._temperatureUnit = '°C';
    }
  }

  public set sun(sun: Sun | null) {
    this._sun = sun;
  }

  public async unsubscribe(): Promise<void> {
    if (this._unsubscribeWeather !== null) {
      await this._unsubscribeWeather();
      this._unsubscribeWeather = null;
    }

    this._forecast = null;
    this._emptyForecastWarned = false;
  }

  public set connection(connection: Connection) {
    this._connection = connection;
  }
}