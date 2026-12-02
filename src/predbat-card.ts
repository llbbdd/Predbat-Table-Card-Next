import { cardHeight, githubRepo, iBoostLoadAdjustEntity, iBoostSlotsEntity, planParseRetryDelayMs, restApiPort } from './constants';
import { configForm } from './schemas/configForm';
import { HomeAssistantService } from './services/home-assistant-service';
import { WeatherService } from './services/weather-service';
import type { HomeAssistant, PredbatTableCardConfig, StubConfig } from './types/home-assistant';
import { ConfigManager } from './utils/config-manager';
import { TableRenderer } from './utils/TableRenderer';
import { tableStyles } from './styles/table-styles';
import { modalStyles } from './styles/modal-styles';
import { divElement, getVersionRowElement, haCardElement, styleElement, toggleCarCharging, toggleGeneratingPlan } from './utils/html-utils';
import { PredbatRestApiService } from './services/predbat-service';
import { PredbatData } from './PredbatData';
import { logger } from './utils/logger';
import z from 'zod';
import { GitHubService } from './services/github-service';
import { extractTimeFromFriendlySlot, friendlySlotToPlainDateTime } from './utils/general-utils';
import { Temporal } from '@js-temporal/polyfill';

type PlanStatus = 'waiting' | 'failed' | 'available';

class PredbatTableCard extends HTMLElement {
  private _haService = new HomeAssistantService();
  private _predbatRestApiService: PredbatRestApiService | null = null;
  private _gitHubService: GitHubService | null = null;
  private _configManager: ConfigManager = new ConfigManager();
  private _tableRenderer: TableRenderer = new TableRenderer(this._configManager);
  private _weatherService = new WeatherService();
  private _planData: PredbatData | null = null;
  private _planStatus: PlanStatus = 'waiting';
  private _restApiAvailable = false;
  private _lastPlanUpdated: string | null = null;
  private _lastRestPlanUpdated: string | null = null;
  private _connected = true;
  private _planParseInProgress = false;
  private _inFlightPlanUpdated: string | null = null;
  private _pendingPlanUpdated: string | null = null;
  private _failedPlanUpdated: string | null = null;
  private _planRetryTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly _reportedPlanErrors = new Set<string>();
  private _restApiStale = false;
  private _restApiStaleReason: string | null = null;
  private _staleBanner: HTMLDivElement | null = null;
  private _initialisingRestApi = false;
  private _pruneInProgress = false;
  private readonly _warnedEntities = new Set<string>();

  // reactive data
  private _reactiveDataState: { overrides: string | null, generatingPlan: boolean, carCharging: 'on' | 'off' | undefined } = {
    overrides: null,
    generatingPlan: false,
    carCharging: undefined
  };

  //  * New card config data received from home assistant
  public setConfig(config: PredbatTableCardConfig): void {
    this._configManager.config = config;
    this._haService.dayLimit = this._configManager.dayLimit;

    void this._weatherService.subscribe(this._configManager.weatherEntity)
      .catch((error) => {
        logger.warn('Weather subscription failed — continuing without weather', error);
      });

    if (this._configManager.carChargeSwitch !== this._reactiveDataState.carCharging) {
      this._reactiveDataState.carCharging = this._configManager.carChargeSwitch;

      toggleCarCharging(this, this._reactiveDataState.carCharging);
    }

    this._reactiveDataState.carCharging = this._configManager.carChargeSwitch;

    this._initialiseRestApi();
  }

  // * New state received from Home Assistant
  public set hass(hass: HomeAssistant) {
    this._haService.hass = hass;
    this._weatherService.connection = hass.connection;

    if (this._configManager.weatherEntity !== undefined) {
      const weatherEntity = this._haService.getStateIfPresent(this._configManager.weatherEntity);

      if (weatherEntity === undefined) {
        this._warnMissingEntity(this._configManager.weatherEntity);
      }
      else {
        this._weatherService.temperatureUnit = weatherEntity.attributes;
      }
    }

    this._weatherService.sun = this._haService.sun;

    this._tableRenderer.callSelectOptionService = this._haService.callSelectOptionService;
    this._tableRenderer.callInputTextSetService = this._haService.callInputTextSetService;
    this._tableRenderer.callInputNumberSetService = this._haService.callInputNumberSetService;
    this._tableRenderer.state = this._haService.getAllState();

    void this._pruneIboostPastSlotsIfNeeded()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);

        logger.warn(`_pruneIboostPastSlotsIfNeeded failed: ${message}`, error);
      });

    // Render on override changes; the generating spinner only needs its icon updated
    const currentOverrideState = this._getOverrideStateString();
    const generatingPlan = this._haService.generatingPlan;
    const overridesChanged = currentOverrideState !== this._reactiveDataState.overrides;
    const generatingChanged = generatingPlan !== this._reactiveDataState.generatingPlan;

    this._reactiveDataState.overrides = currentOverrideState;
    this._reactiveDataState.generatingPlan = generatingPlan;

    if (generatingChanged) toggleGeneratingPlan(this, generatingPlan);
    if (overridesChanged) this._render();

    // Refresh whenever Predbat publishes a new plan version. The state path parses
    // the plan entity directly; the REST path asks the poller for an immediate fetch.
    const planEntityState = hass.states[this._configManager.planEntity];

    if (planEntityState === undefined) {
      if (!this._restApiAvailable && this._planStatus !== 'failed') {
        this._planStatus = 'failed';
        this._render();
      }
    }
    else if (this._restApiAvailable) {
      if (planEntityState.last_updated !== this._lastRestPlanUpdated) {
        this._lastRestPlanUpdated = planEntityState.last_updated;

        this._predbatRestApiService?.refreshNow();
      }
    }
    else if (planEntityState.last_updated !== this._lastPlanUpdated) {
      this._requestPlanParse(planEntityState.last_updated);
    }
  }

  // * Pass card config form back to Home Assistant
  public static getConfigForm(): object {
    return configForm;
  }

  // * Pass card height back to Home Assistant
  public getCardSize(): number {
    return cardHeight;
  }

  // * Provides default configuration template for Home Assistant visual card picker
  public static getStubConfig(): StubConfig {
    return {
      'columns': [
        'import-column',
        'export-column',
        'limit-column',
        'pv-column',
        'load-column',
        'soc-column',
        'cost-column',
        'weather-column',
        'overrides-column',
        'temp-column',
        'rain-column'
      ]
    };
  }

  // * Declare reactive properties
  public static get properties(): Record<string, unknown> {
    return {
      _config: {},
      _hass: {}
    };
  }

  // * Lifecycle - Card component added to DOM
  public connectedCallback(): void {
    this._connected = true;

    const cardOuterContainer = haCardElement();

    const staleBanner = divElement('stale-banner');
    staleBanner.hidden = true;
    cardOuterContainer.appendChild(staleBanner);
    this._staleBanner = staleBanner;

    const tableOuterContainer = divElement('table-outer-container');
    cardOuterContainer.appendChild(tableOuterContainer);

    this.replaceChildren(cardOuterContainer);

    try {
      const homeAssistantVersion = this._haService.getHomeAssistantVersions();
      const cardVersion = this._haService.getCardVersions();
      const versionRow = getVersionRowElement(homeAssistantVersion, cardVersion);
      cardOuterContainer.appendChild(versionRow);
    }
    catch (error) {
      logger.warn('Could not render version row — continuing without it', error);
    }

    this._gitHubService = new GitHubService(githubRepo, (latest) => {
      if (latest === null) return;

      const cardVersion = this._haService.getCardVersions();

      if (cardVersion.installed === null) return;

      logger.info(`Card version: current ${cardVersion.installed}, latest release ${latest}`);

      // Prefer HACS's latest version, fall back to GitHub's.
      const effectiveLatest = cardVersion.latest ?? latest;

      if (effectiveLatest === cardVersion.latest) return;

      const updatedRow = getVersionRowElement(
        this._haService.getHomeAssistantVersions(),
        { installed: cardVersion.installed, latest: effectiveLatest }
      );

      const existingRow = this.querySelector('.version-row-container');

      if (existingRow !== null) existingRow.replaceWith(updatedRow);
    });

    // Add styles
    const cardStyleTag = styleElement('predbat-table-styles', tableStyles);
    this.prepend(cardStyleTag);
    const modalStyleTag = styleElement('predbat-modal-styles', modalStyles);
    document.head.appendChild(modalStyleTag);

    this._tableRenderer.container = tableOuterContainer;
    this._tableRenderer.onUpdate = (): void => {
      if (this._connected) this._render();
    };
    this._weatherService.onUpdate = (): void => {
      if (this._connected) this._render();
    };

    this._initialiseRestApi();
    this._render();
  }

  // * Lifecycle - Card component removed from DOM
  public async disconnectedCallback(): Promise<void> {
    this._connected = false;
    this._tableRenderer.closeModals();

    await this._weatherService.unsubscribe();

    if (this._predbatRestApiService) {
      this._predbatRestApiService.disconnect();
      this._predbatRestApiService = null;
    }

    if (this._gitHubService !== null) {
      this._gitHubService.disconnect();
      this._gitHubService = null;
    }

    this._clearPlanRetry();
    this._lastPlanUpdated = null;
    this._lastRestPlanUpdated = null;
    this._pendingPlanUpdated = null;
    this._failedPlanUpdated = null;
    this._reportedPlanErrors.clear();
    this._restApiStale = false;
    this._restApiStaleReason = null;
    this._staleBanner = null;
    this._planData = null;
  }

  // * Register card with Home Assistant
  public static register(): void {
    customElements.define('predbat-card-next', PredbatTableCard);

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, @typescript-eslint/strict-boolean-expressions
    window.customCards = window.customCards || [];
    window.customCards.push({
      type: 'predbat-card-next',
      name: 'PredBat Card',
      preview: true,
      description: 'Predbat Card showing the plan table in a nicer format',
      documentationURL: 'https://github.com/llbbdd/Predbat-Table-Card-Next/blob/main/README.md'
    });
  }

  public setPlanData = (planData: PredbatData): void => {
    const samePlan = this._planData !== null && planData.timestamp === this._planData.timestamp;
    const statusChanged = this._planStatus !== 'available';

    this._planData = planData;
    this._planStatus = 'available';

    if (samePlan && !statusChanged) return;

    this._render();
  };

  private _initialiseRestApi(): void {
    if (this._initialisingRestApi) return;

    this._setRestApiStale(false, null);

    if (this._predbatRestApiService) {
      this._predbatRestApiService.disconnect();
      this._predbatRestApiService = null;
    }

    this._restApiAvailable = false;
    this._initialisingRestApi = true;

    PredbatRestApiService.restApiAvailable(restApiPort)
      .then((restApiAvailable) => {
        this._restApiAvailable = restApiAvailable;

        if (restApiAvailable) {
          this._clearPlanRetry();

          const planEntityState = this._haService.getStateIfPresent(this._configManager.planEntity);

          this._lastRestPlanUpdated = planEntityState?.last_updated ?? null;

          this._predbatRestApiService = new PredbatRestApiService(
            restApiPort,
            this.setPlanData,
            () => this._fetchIboostHistory(),
            this._setRestApiStale
          );
        }

        this._render();
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);

        logger.warn(`_initialiseRestApi failed: ${message}`, error);

        this._restApiAvailable = false;

        this._render();
      })
      .finally(() => {
        this._initialisingRestApi = false;
      });
  }

  private async _pruneIboostPastSlotsIfNeeded(): Promise<void> {
    if (this._pruneInProgress) return;

    const slotsState = this._haService.getAllState()[iBoostSlotsEntity]?.state;

    if (slotsState === undefined) return;

    const currentSlots = slotsState
      .replace(/^\+/, '')
      .split(',')
      .map((entry: string) => entry.trim())
      .filter(Boolean);

    if (currentSlots.length === 0) return;

    const now = Temporal.Now.plainDateTimeISO();
    const currentSlot = now.with({
      minute: now.minute < 30 ? 0 : 30,
      second: 0,
      millisecond: 0,
      microsecond: 0,
      nanosecond: 0
    });

    const futureSlots = currentSlots.filter((slot) => {
      const parsed = friendlySlotToPlainDateTime(slot);
      if (parsed === null) return true;

      return Temporal.PlainDateTime.compare(parsed, currentSlot) >= 0;
    });

    if (futureSlots.length === currentSlots.length) return;

    this._pruneInProgress = true;

    try {
      await this._haService.callInputTextSetService(iBoostSlotsEntity, futureSlots.join(','));

      const iboostKwh = this._configManager.iboostKwh;
      const loadAdjustOptions = futureSlots.map((slot: string) => {
        const time = extractTimeFromFriendlySlot(slot);
        return `${time}=${iboostKwh}`;
      });

      if (loadAdjustOptions.length > 0) {
        await this._haService.callSelectOptionService(iBoostLoadAdjustEntity, loadAdjustOptions.join(','));
      }
      else {
        await this._haService.callSelectOptionService(iBoostLoadAdjustEntity, 'off');
      }
    }
    finally {
      this._pruneInProgress = false;
      this._render();
    }
  }

  private async _fetchIboostHistory(): Promise<Map<string, number> | null> {
    const entityId = this._configManager.iboostHistoryEntity;

    if (entityId === undefined) return null;

    try {
      const history = await this._haService.fetchIboostHistory(entityId);

      return history.size > 0 ? history : null;
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      logger.warn(`_fetchIboostHistory failed: ${message}`, error);

      return null;
    }
  }

  private _requestPlanParse(lastUpdated: string): void {
    if (!this._connected || this._restApiAvailable) return;
    if (lastUpdated === this._lastPlanUpdated) return;
    if (lastUpdated === this._failedPlanUpdated) return;

    if (this._planParseInProgress) {
      if (lastUpdated !== this._inFlightPlanUpdated) {
        this._pendingPlanUpdated = lastUpdated;
      }

      return;
    }

    this._startPlanParse(lastUpdated);
  }

  private _startPlanParse(lastUpdated: string): void {
    this._clearPlanRetry();

    this._planParseInProgress = true;
    this._inFlightPlanUpdated = lastUpdated;
    this._pendingPlanUpdated = null;

    void this._handleHassPlanUpdate(lastUpdated)
      .catch((error: unknown) => {
        // REST may have taken over, or the card may have been removed, while this
        // attempt was waiting on the recorder.
        if (!this._connected || this._restApiAvailable) return;

        this._failedPlanUpdated = lastUpdated;
        this._logPlanParseFailure(error);
        this._schedulePlanRetry();

        if (this._planStatus !== 'failed') {
          this._planStatus = 'failed';
          this._render();
        }
      })
      .finally(() => {
        this._planParseInProgress = false;
        this._inFlightPlanUpdated = null;

        const pendingPlanUpdated = this._pendingPlanUpdated;

        this._pendingPlanUpdated = null;

        if (this._connected && pendingPlanUpdated !== null) this._requestPlanParse(pendingPlanUpdated);
      });
  }

  private _schedulePlanRetry(): void {
    this._clearPlanRetry();

    this._planRetryTimeout = setTimeout(() => {
      this._planRetryTimeout = null;
      this._failedPlanUpdated = null;

      if (!this._connected || this._restApiAvailable) return;

      const planEntityState = this._haService.getStateIfPresent(this._configManager.planEntity);

      if (planEntityState === undefined) return;

      this._requestPlanParse(planEntityState.last_updated);
    }, planParseRetryDelayMs);
  }

  private _clearPlanRetry(): void {
    if (this._planRetryTimeout === null) return;

    clearTimeout(this._planRetryTimeout);
    this._planRetryTimeout = null;
  }

  private _logPlanParseFailure(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const issueDetails = error instanceof z.ZodError
      ? error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      : [];
    const errorKey = issueDetails.length > 0 ? `zod:${issueDetails.join('|')}` : `error:${message}`;

    if (this._reportedPlanErrors.has(errorKey)) return;

    this._reportedPlanErrors.add(errorKey);

    if (issueDetails.length > 0) {
      const formattedIssues = issueDetails
        .map((issueDetail) => `  ${issueDetail}`)
        .join('\n');

      logger.error(`_handleHassPlanUpdate failed: ${message}\n${formattedIssues}`, error);

      return;
    }

    logger.error(`_handleHassPlanUpdate failed: ${message}`, error);
  }

  private async _handleHassPlanUpdate(lastUpdated: string): Promise<void> {
    const planEntityId = this._configManager.planEntity;
    const planEntityState = this._haService.getState(planEntityId);

    if (planEntityState.state === 'unavailable') return;

    const iboostHistory = await this._fetchIboostHistory();

    // REST may have taken over, or the card may have been removed, while we waited.
    if (!this._connected || this._restApiAvailable) return;

    const predbatData = this._haService.getPredbatData(planEntityId, iboostHistory);

    if (predbatData !== null) {
      this.setPlanData(predbatData);
      this._lastPlanUpdated = lastUpdated;
      this._failedPlanUpdated = null;
    }
  }

  // TODO - adjust select.predbat_mode (Control Charge, Control Charge & Discharge, Demand, etc)
  // TODO - add holiday schedule - set input_number.predbat_holiday_days_left
  // TODO - does force charge work?
  private _setRestApiStale = (stale: boolean, reason: string | null): void => {
    this._restApiStale = stale;
    this._restApiStaleReason = reason;

    this._updateStaleBanner();
  };

  private _updateStaleBanner(): void {
    if (this._staleBanner === null) return;

    this._staleBanner.hidden = !this._restApiStale;

    if (!this._restApiStale) {
      this._staleBanner.textContent = '';

      return;
    }

    const reason = this._restApiStaleReason === null ? '' : ` (${this._restApiStaleReason})`;
    const detail = this._planData === null
      ? 'retrying the REST API'
      : 'showing the last plan while retrying';

    this._staleBanner.textContent = `Predbat plan data is stale${reason} — ${detail}`;
  }

  private _render(): void {
    this._updateStaleBanner();

    if (this._planStatus === 'failed') {
      this._tableRenderer.renderError('Predbat plan not available');

      return;
    }

    if (this._planStatus === 'waiting') {
      this._tableRenderer.renderInfo('Waiting for Predbat plan');

      return;
    }

    if (this._planData === null) {
      this._tableRenderer.renderInfo('Loading Predbat plan data...');

      return;
    }

    this._tableRenderer.render(
      this._planData,
      this._weatherService.temperatureUnit,
      this._configManager.dayLimit,
      this._reactiveDataState.generatingPlan,
      this._reactiveDataState.carCharging,
      this._haService.getOverrideEntities(),
      this._weatherService.getWeatherData(this._configManager.dayLimit)
    );
  }

  private _warnMissingEntity(entityId: string): void {
    if (this._warnedEntities.has(entityId)) return;

    this._warnedEntities.add(entityId);
    logger.warn(`Entity "${entityId}" is not available — its column will be empty`);
  }

  private _getOverrideStateString(): string {
    const overrideEntities = this._haService.getOverrideEntities();

    return overrideEntities.map(entity => {
      const isIboost = entity.entityName.endsWith('_load_adjust');
      const entityId = isIboost ? 'input_text.iboost_forced_slots' : entity.entityName;
      const state = this._haService.getStateIfPresent(entityId);
      const stateValue = state?.state;

      return `${entityId}:${stateValue !== undefined && stateValue.length > 0 ? stateValue : 'null'}`;
    }).join('|');
  }
}

PredbatTableCard.register();