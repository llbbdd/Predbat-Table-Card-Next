import z from 'zod';
import { restApiBackoffMs, restApiFailureThreshold, restApiRequestTimeoutMs } from '../constants';
import { PredbatData } from '../PredbatData';
import { RawData, PredbatRawDataSchema } from '../schemas/predbat';
import { logger } from '../utils/logger';

export type PredbatRestApiStatusCallback = (stale: boolean, reason: string | null) => void;

type PredbatPlanResponse = {
  yesterday?: unknown;
  plan?: unknown;
} | null | undefined;

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => void,
  message: string
): Promise<T> => {
  let rejectTimeout: (reason: Error) => void = () => {};

  const timeout = new Promise<never>((_resolve, reject) => {
    rejectTimeout = reject;
  });
  const timeoutHandle = setTimeout(() => {
    rejectTimeout(new Error(message));
    onTimeout();
  }, timeoutMs);

  try {
    return await Promise.race([promise, timeout]);
  }
  finally {
    clearTimeout(timeoutHandle);
  }
};

export class PredbatRestApiService {
  private _dataCallback: ((predbatData: PredbatData) => void) | null;
  private _statusCallback: PredbatRestApiStatusCallback | null;
  private _iboostHistoryProvider: () => Promise<Map<string, number> | null>;
  private _port: number;
  private _updateInterval: ReturnType<typeof setInterval> | null = null;
  private _retryTimeout: ReturnType<typeof setInterval> | null = null;
  private _initialUpdateTimeout: ReturnType<typeof setTimeout> | null = null;
  private _requestAbortController: AbortController | null = null;
  private _isAvailable = false;
  private _fetchInProgress = false;
  private _consecutiveFailures = 0;
  private _nextRequestAt = 0;
  private _isStale = false;
  private _hasBeenDisposed = false;
  private _refreshPending = false;

  private _isDisposed(): boolean {
    return this._hasBeenDisposed;
  }

  public constructor(
    port: number,
    dataCallback: (predbatData: PredbatData) => void,
    iboostHistoryProvider: () => Promise<Map<string, number> | null>,
    statusCallback: PredbatRestApiStatusCallback | null = null
  ) {
    this._port = port;
    this._dataCallback = dataCallback;
    this._iboostHistoryProvider = iboostHistoryProvider;
    this._statusCallback = statusCallback;
    this._startPolling();
  }

  public refreshNow(): void {
    if (this._isDisposed()) return;
    if (Date.now() < this._nextRequestAt) return;

    if (this._fetchInProgress) {
      // Fold this request into the next fetch rather than stacking them.
      this._refreshPending = true;

      return;
    }

    void this._fetchData();
  }

  private _startPolling(): void {
    void this._fetchData();

    this._retryTimeout = setInterval(() => {
      if (this._isAvailable) {
        this._clearRetryTimeout();

        return;
      }

      if (this._fetchInProgress) return;
      if (Date.now() < this._nextRequestAt) return;

      void this._fetchData();
    }, 1000);
  }

  private _clearRetryTimeout(): void {
    if (this._retryTimeout === null) return;

    clearInterval(this._retryTimeout);
    this._retryTimeout = null;
  }

  private async _fetchData(): Promise<void> {
    if (this._fetchInProgress || this._isDisposed()) return;

    this._fetchInProgress = true;

    try {
      const planData = await this._getPlanDataWithTimeout(this._port);

      if (this._isDisposed()) return;

      if (planData === null || planData === undefined) {
        const reason = 'malformed plan payload';

        logger.error(`Predbat REST API failure (${reason}): Predbat API returned an empty plan response`);
        this._recordFailure(reason);

        return;
      }

      if (planData.yesterday === undefined) {
        logger.warn('No data received from Predbat API');
        this._recordFailure('no plan data returned');

        return;
      }

      const validatedHistoricPlanData: RawData = PredbatRawDataSchema.parse(planData.yesterday);
      const validatedPlanData: RawData = PredbatRawDataSchema.parse(planData.plan);

      let iboostHistory: Map<string, number> | null = null;

      try {
        iboostHistory = await withTimeout(
          this._iboostHistoryProvider(),
          restApiRequestTimeoutMs,
          () => undefined,
          `Predbat iBoost history request timed out after ${restApiRequestTimeoutMs}ms`
        );
      }
      catch (error) {
        logger.warn('Failed to fetch iBoost history', error);
      }

      if (this._isDisposed()) return;

      const dataCallback = this._dataCallback;

      if (dataCallback === null) return;

      this._recordSuccess();
      dataCallback(new PredbatData(validatedHistoricPlanData, validatedPlanData, iboostHistory));
    }
    catch (error) {
      if (this._isDisposed()) return;

      const reason = this._classifyFailure(error);

      this._recordFailure(reason);
      this._logFailure(error, reason);
    }
    finally {
      this._fetchInProgress = false;

      if (this._refreshPending) {
        this._refreshPending = false;
        this.refreshNow();
      }
    }
  }

  private _recordFailure(reason: string): void {
    this._consecutiveFailures += 1;

    if (this._consecutiveFailures >= restApiFailureThreshold) {
      this._nextRequestAt = Date.now() + restApiBackoffMs;
    }

    this._setStale(true, reason);
  }

  private _recordSuccess(): void {
    this._consecutiveFailures = 0;
    this._nextRequestAt = 0;

    this._clearRetryTimeout();
    this._setStale(false);

    if (!this._isAvailable) {
      logger.info('Successfully fetched Predbat API data');

      this._isAvailable = true;
      this._scheduleHalfHourUpdate(5);
    }
  }

  private _setStale(stale: boolean, reason: string | null = null): void {
    if (this._isStale === stale && !stale) return;

    this._isStale = stale;

    if (this._statusCallback !== null) this._statusCallback(stale, reason);
  }

  private _classifyFailure(error: unknown): string {
    if (error instanceof z.ZodError) return 'malformed plan payload';

    const message = error instanceof Error ? error.message : String(error);

    if (message.includes('timed out')) return 'unreachable (request timed out)';

    const httpStatus = /HTTP (\d{3})/.exec(message);

    if (httpStatus !== null) {
      const status = Number(httpStatus[1]);

      if (status === 401 || status === 403) return `unauthorised (HTTP ${status})`;
      if (status >= 500) return `unreachable (HTTP ${status})`;

      return `request failed (HTTP ${status})`;
    }

    if (error instanceof SyntaxError) return 'malformed response';
    if (error instanceof TypeError) return 'unreachable';

    return 'request failed';
  }

  private _logFailure(error: unknown, reason: string): void {
    const message = error instanceof Error ? error.message : String(error);

    logger.error(`Predbat REST API failure (${reason}): ${message}`, error);

    if (error instanceof z.ZodError) {
      for (const issue of error.issues) {
        logger.error(`  ${issue.path.join('.') || '(root)'}: ${issue.message}`);
      }
    }
  }

  private _scheduleHalfHourUpdate(updateIntervalMinutes: number): void {
    if (this._updateInterval) {
      clearInterval(this._updateInterval);
    }

    const now = new Date();
    const minutes = now.getMinutes();
    const nextMinute = minutes < 30 ? 30 : 0;
    const nextHour = minutes < 30 ? now.getHours() : now.getHours() + 1;

    const nextUpdate = new Date(now);
    nextUpdate.setHours(nextHour, nextMinute, 0, 0);
    const delay = nextUpdate.getTime() - now.getTime() + 5000;

    this._initialUpdateTimeout = setTimeout(() => {
      this._initialUpdateTimeout = null;
      void this._fetchData();
      this._updateInterval = setInterval(() => {
        void this._fetchData();
      }, updateIntervalMinutes * 60 * 1000);
    }, delay);
  }

  private async _getPlanDataWithTimeout(port: number): Promise<PredbatPlanResponse> {
    const controller = new AbortController();
    this._requestAbortController = controller;

    try {
      return await withTimeout(
        this._getPlanData(port, controller.signal),
        restApiRequestTimeoutMs,
        () => controller.abort(),
        `Predbat API request timed out after ${restApiRequestTimeoutMs}ms`
      );
    }
    finally {
      if (this._requestAbortController === controller) this._requestAbortController = null;
    }
  }

  private async _getPlanData(port: number, signal: AbortSignal): Promise<PredbatPlanResponse> {
    const response = await fetch(`http://${window.location.hostname}:${port}/api/plan_data`, { signal });

    if (!response.ok) {
      const statusText = response.statusText ? ` ${response.statusText}` : '';

      throw new Error(`Predbat API returned HTTP ${response.status}${statusText}`);
    }

    return await response.json() as PredbatPlanResponse;
  }

  public static async restApiAvailable(port: number): Promise<boolean> {
    const controller = new AbortController();

    try {
      const available = await withTimeout(
        fetch(`http://${window.location.hostname}:${port}/api/plan_data`, { signal: controller.signal })
          .then(async (response) => {
            if (!response.ok) return false;

            await response.json();

            return true;
          }),
        restApiRequestTimeoutMs,
        () => controller.abort(),
        `Predbat API availability probe timed out after ${restApiRequestTimeoutMs}ms`
      );

      if (!available) {
        logger.info('Using HASS state for Predbat plan data');

        return false;
      }

      logger.info('Using REST API for Predbat data');

      return true;
    }
    catch {
      logger.info('Using HASS state for Predbat data');

      return false;
    }
  }

  public disconnect(): void {
    this._hasBeenDisposed = true;

    if (this._requestAbortController !== null) {
      this._requestAbortController.abort();
      this._requestAbortController = null;
    }

    this._clearRetryTimeout();

    if (this._updateInterval) {
      clearInterval(this._updateInterval);
      this._updateInterval = null;
    }

    if (this._initialUpdateTimeout) {
      clearTimeout(this._initialUpdateTimeout);
      this._initialUpdateTimeout = null;
    }

    this._dataCallback = null;
    this._statusCallback = null;
    this._isAvailable = false;
    this._isStale = false;
    this._refreshPending = false;
  }
}
