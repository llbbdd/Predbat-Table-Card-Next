import { Connection } from 'home-assistant-js-websocket';
import { Sun, TemperatureUnit } from '../types/home-assistant';
import { ForecastSubscriptionError } from '../utils/ForecastSubscriptionError';
import { maxWeatherSubscriptionRetries, white } from '../constants';
import { getColourFromScale } from '../utils/general-utils';
import { parseWeatherForecastItems, WeatherAttributesSchema, WeatherForecastArray } from '../schemas/weather';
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
  private readonly _reportedForecastErrors = new Set<string>();
  private _subscribedEntityId: string | null = null;
  private _pendingEntityId: string | null = null;
  private _pendingSubscription: Promise<void> | null = null;
  private _releasePromise: Promise<void> | null = null;
  private _subscriptionGeneration = 0;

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
        : getColourFromScale(14, 104, temp, 'redToBlue', true);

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

  /**
   * Keep at most one weather forecast subscription for the configured entity.
   * Repeated calls for the same entity are coalesced; `undefined` tears down.
   */
  public async subscribe(weatherEntityId: string | undefined): Promise<void> {
    if (weatherEntityId === undefined) {
      await this.unsubscribe();
      logger.info('No weather forecast entity configured');

      return;
    }

    if (this._unsubscribeWeather !== null && this._subscribedEntityId === weatherEntityId) return;

    if (this._pendingSubscription !== null && this._pendingEntityId === weatherEntityId) {
      await this._pendingSubscription;

      return;
    }

    const subscription = this._subscribeTo(weatherEntityId);

    this._pendingEntityId = weatherEntityId;
    this._pendingSubscription = subscription;

    try {
      await subscription;
    }
    finally {
      if (this._pendingSubscription === subscription) {
        this._pendingSubscription = null;
        this._pendingEntityId = null;
      }
    }
  }

  private async _subscribeTo(weatherEntityId: string): Promise<void> {
    const generation = ++this._subscriptionGeneration;

    await this._releaseCurrentSubscription();

    if (generation !== this._subscriptionGeneration) return;

    await this._createSubscription(weatherEntityId, generation);
  }

  private _releaseCurrentSubscription(): Promise<void> {
    if (this._releasePromise !== null) return this._releasePromise;

    const unsubscribeWeather = this._unsubscribeWeather;

    this._unsubscribeWeather = null;
    this._subscribedEntityId = null;
    this._forecast = null;
    this._emptyForecastWarned = false;
    this._reportedForecastErrors.clear();

    if (unsubscribeWeather === null) return Promise.resolve();

    const release = this._safeUnsubscribe(unsubscribeWeather, 'Failed to unsubscribe from weather forecast — continuing');

    this._releasePromise = release;

    void release.finally(() => {
      if (this._releasePromise === release) this._releasePromise = null;
    });

    return release;
  }

  private _parseForecastPayload(event: unknown): WeatherForecastArray | null {
    if (event === null || typeof event !== 'object') {
      return this._rejectForecast('Weather forecast payload is missing — keeping the previous forecast');
    }

    const forecast = (event as { forecast?: unknown }).forecast;

    if (forecast === null || forecast === undefined) {
      return this._rejectForecast('Weather forecast is null — keeping the previous forecast');
    }

    if (!Array.isArray(forecast)) {
      return this._rejectForecast('Weather forecast payload is malformed — keeping the previous forecast');
    }

    if (forecast.length === 0) {
      this._reportedForecastErrors.clear();

      return [];
    }

    const { forecast: validatedForecast, rejectedItems } = parseWeatherForecastItems(forecast);

    if (validatedForecast.length === 0) {
      return this._rejectForecast('Weather forecast contained no usable items — keeping the previous forecast');
    }

    if (rejectedItems > 0) {
      logger.warn(`Ignoring ${rejectedItems} malformed weather forecast item(s)`);
    }

    this._reportedForecastErrors.clear();

    return validatedForecast;
  }

  private _rejectForecast(message: string): null {
    if (!this._reportedForecastErrors.has(message)) {
      this._reportedForecastErrors.add(message);
      logger.warn(message);
    }

    return null;
  }

  private async _safeUnsubscribe(
    unsubscribeWeather: () => Promise<void>,
    failureMessage: string
  ): Promise<void> {
    try {
      await unsubscribeWeather();
    }
    catch (error) {
      logger.warn(failureMessage, error);
    }
  }

  private async _createSubscription(weatherEntityId: string, generation: number): Promise<void> {
    let attempts = 0;
    const connection = (): Connection | null => this._connection;

    while (connection() === null) {
      if (generation !== this._subscriptionGeneration) return;

      attempts++;

      const delayMs = attempts * 1000;

      if (attempts > maxWeatherSubscriptionRetries) {
        throw new Error(`Failed to subscribe to forecast - connection not available after ${maxWeatherSubscriptionRetries} attempts`);
      }

      logger.info(`Waiting for hass connection... attempt ${attempts}/${maxWeatherSubscriptionRetries} (waiting ${delayMs}ms)`);

      await new Promise(resolve => setTimeout(resolve, delayMs));
    }

    const hassConnection = connection();

    if (hassConnection === null || generation !== this._subscriptionGeneration) return;

    try {
      const unsubscribeWeather = await hassConnection.subscribeMessage(
        (event: unknown) => {
          try {
            if (generation !== this._subscriptionGeneration) return;

            const validatedForecast = this._parseForecastPayload(event);

            if (validatedForecast === null) return;

            this._forecast = validatedForecast;

            if (validatedForecast.length > 0) this._emptyForecastWarned = false;

            if (this._onUpdate) this._onUpdate();
          }
          catch (error) {
            logger.warn('Failed to process weather forecast update — continuing', error);
          }
        },
        {
          type: 'weather/subscribe_forecast',
          entity_id: weatherEntityId,
          forecast_type: 'hourly'
        }
      );

      if (generation !== this._subscriptionGeneration) {
        await this._safeUnsubscribe(unsubscribeWeather, 'Failed to release superseded weather forecast subscription');

        return;
      }

      this._unsubscribeWeather = unsubscribeWeather;
      this._subscribedEntityId = weatherEntityId;

      logger.info('Weather forecast subscription successful');
    }
    catch (error) {
      if (generation !== this._subscriptionGeneration) return;

      const forecastSubscriptionError = error as ForecastSubscriptionError;

      if (forecastSubscriptionError.code !== 'invalid_format') {
        logger.error('Failed to subscribe to forecast:', forecastSubscriptionError);
      }

      throw new Error('Failed to subscribe to forecast - Correct the entity value and refresh');
    }
  }

  /** True while a forecast subscription is being established, is live, or is being released. */
  public get subscribed(): boolean {
    return this._unsubscribeWeather !== null || this._pendingSubscription !== null || this._releasePromise !== null;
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
    this._subscriptionGeneration += 1;
    this._pendingEntityId = null;
    this._pendingSubscription = null;

    await this._releaseCurrentSubscription();
  }

  public set connection(connection: Connection) {
    this._connection = connection;
  }
}