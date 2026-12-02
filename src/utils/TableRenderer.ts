import { allColumns, iBoostLoadAdjustEntity, iBoostSlotsEntity } from '../constants';
import { PredbatData } from '../PredbatData';
import { HassEntity } from '../schemas/home-assistant';
import { PredbatRowData } from '../schemas/predbat';
import { WeatherRowData } from '../services/weather-service';
import { EntityObject, TemperatureUnit } from '../types/home-assistant';
import { ConfigManager } from './config-manager';
import { getArrayForEntityForceStates } from './entity-utils';
import { convertTimeStampToFriendly, extractTimeFromFriendlySlot, formatFriendlyDate, formatTotal } from './general-utils';
import { weatherIconElement, spanElement, temperatureElement, rainChanceElement, tableCellElement, tableHeaderRowElement, tableElement, tableBodyElement, tableRowElement, editOveridesIconElement, overrideButtonsDivElement, divElement, overrideIconElement, modalCloseIcon, numberInputElement, buttonElement, errorCard, tableHeadElement, getOverrideIconStyles, infoCard, barElement, socBarElement } from './html-utils';
import { Temporal } from '@js-temporal/polyfill';

export class TableRenderer {
  private _configManager: ConfigManager;
  private _container: HTMLElement | null = null;
  private _onUpdateRequested: (() => void) | null = null;
  private _callInputNumberSetService: ((entityId: string, value: string) => Promise<void>) | null = null;
  private _callSelectOptionService: ((entityId: string, value: string) => Promise<void>) | null = null;
  private _callInputTextSetService: ((entityId: string, value: string) => Promise<void>) | null = null;
  private _state: Record<string, HassEntity | undefined> | null = null;
  private readonly _modalClosers = new Map<string, () => void>();

  // Column groupings - defined once here
  private readonly _columnGroups = {
    energy: ['pv-column', 'load-column', 'net-energy-column', 'car-column', 'iboost-column', 'clip-column', 'xload-column'],
    price: ['import-column', 'export-column', 'cost-column', 'total-column'],
    percentage: ['soc-column', 'limit-column'],
    co2: ['co2kg-column']
  };

  public constructor(configManager: ConfigManager) {
    this._configManager = configManager;
  }

  public set container(container: Element | null) {
    if (!(container instanceof HTMLDivElement)) throw new Error('Outer container not found or is not a div');

    this._container = container;
  }

  public set onUpdate(callback: () => void) {
    this._onUpdateRequested = callback;
  }

  public set callInputNumberSetService(callback: (entity_id: string, option: string) => Promise<void>) {
    this._callInputNumberSetService = callback;
  }

  public set callSelectOptionService(callback: (entity_id: string, option: string) => Promise<void>) {
    this._callSelectOptionService = callback;
  }

  public set callInputTextSetService(callback: (entityId: string, value: string) => Promise<void>) {
    this._callInputTextSetService = callback;
  }

  public set state(state: Record<string, HassEntity | undefined>) {
    this._state = state;
  }

  public render(predbatData: PredbatData, temperatureUnit: TemperatureUnit | null, dayLimit: number, generatingPlan: boolean, carChargeSwitch: 'on' | 'off' | undefined, forceEntityObjects: EntityObject[], weather: Map<string, WeatherRowData> | null): void {
    if (this._container === null) return;

    const maxImportExportValueForColourScale = this._configManager.maxImportExportValueForColourScale;

    const leftColumn = divElement('table-left-column');
    const leftTable = tableElement();
    const leftThead = tableHeadElement();
    const leftTableBody = tableBodyElement();

    const rightColumn = divElement('table-right-column');
    const rightTable = tableElement();
    const rightThead = tableHeadElement();
    const rightTableBody = tableBodyElement();

    // Remove columns that shouldn't be shown
    let rightColumns = this._configManager.visibleColumns
      .filter(col => weather !== null || (col !== 'weather-column' && col !== 'rain-column' && col !== 'temp-column'))
      .filter(col => col in predbatData.hasData ? predbatData.hasData[col as keyof PredbatRowData] === true : true);

    rightColumns = rightColumns.filter(col => col !== 'time-column');

    if (rightColumns.includes('overrides-column')) {
      // insert 'overrides-popup-column' after 'overrides-column' because css decides which to show - makes sure there's only one option in config instead of having to manually add both
      const optionsIndex = rightColumns.indexOf('overrides-column');
      rightColumns.splice(optionsIndex + 1, 0, 'overrides-popup-column');
    }

    const leftHeaderRow = tableHeaderRowElement(['time-column']);
    leftThead.appendChild(leftHeaderRow);
    leftTable.appendChild(leftThead);

    const rightHeaderRow = tableHeaderRowElement(rightColumns);
    rightThead.appendChild(rightHeaderRow);
    rightTable.appendChild(rightThead);

    // Move down rows
    const today = Temporal.Now.plainDateTimeISO().with({
      hour: 0,
      minute: 0,
      second: 0,
      millisecond: 0,
      microsecond: 0,
      nanosecond: 0
    });

    const dayLimitTemporal = today.add({ days: dayLimit });

    for (const [timeValue, data] of predbatData.plan) {
      const rowTime = Temporal.PlainDateTime.from(timeValue);

      if (Temporal.PlainDateTime.compare(rowTime, today) < 0) continue;
      if (Temporal.PlainDateTime.compare(rowTime, dayLimitTemporal) >= 0) break;

      const isCurrentRow = this._isCurrentRow(timeValue);

      const leftRow = tableRowElement();
      const rightRow = tableRowElement();

      if (isCurrentRow) {
        leftRow.classList.add('current-time');
        rightRow.classList.add('current-time');
      }

      const leftCell = tableCellElement('time-column');
      const leftCellInner = spanElement('cellInner');

      const timeMatch = timeValue.match(/\d{2}:\d{2}/);

      if (timeMatch === null) throw new Error('Invalid time');

      const isStartOfDay = timeMatch[0] === '00:00';
      const isEndOfDay = timeMatch[0] === '23:30';
      const timeText = isStartOfDay ? formatFriendlyDate(timeValue) : timeMatch[0];
      const timeSpan = spanElement('datetime', undefined, timeText);
      leftCellInner.appendChild(timeSpan);

      if (isStartOfDay) {
        // Stop if there is no import/export price data
        const tempRowData = predbatData.plan.get(timeValue);
        // eslint-disable-next-line @typescript-eslint/prefer-optional-chain
        if (tempRowData === undefined || tempRowData === null || tempRowData['import-column'] === null) break;

        // Mark as new day
        leftRow.classList.add('newDay');
        rightRow.classList.add('newDay');
      }

      leftCell.appendChild(leftCellInner);
      leftRow.appendChild(leftCell);
      leftTableBody.appendChild(leftRow);

      rightColumns.forEach((column) => {
        if (!allColumns.includes(column)) throw new Error(`Column ${column} not understood`);

        let columnData: PredbatRowData[keyof PredbatRowData] | null = null;

        if (column === 'weather-column' || column === 'rain-column' || column === 'temp-column') {
          // Inject weather data from forecast
          const now = Temporal.Now.plainDateTimeISO();
          const timeValueDate = Temporal.PlainDateTime.from(timeValue);
          const diffMinutes = timeValueDate.until(now).total('minutes');

          // If current time is more than 30 minutes newer than timeValue, skip (compensates for the rounding)
          if (diffMinutes > 30) {
            columnData = null;
          }
          else {
            const weatherKey = timeValue.substring(0, 13) + ':00:00';
            const tempValue = weather?.get(weatherKey)?.[column]?.value;
            const tempColour = weather?.get(weatherKey)?.[column]?.colour;

            if (tempValue === undefined || tempColour === undefined) {
              columnData = null;
            }
            else {
              if (column === 'weather-column') {
                columnData = { value: String(tempValue), colour: tempColour };
              }
              else {
                columnData = { value: tempValue as number, colour: tempColour };
              }
            }
          }
        }
        else if (column === 'time-column' || column === 'overrides-column' || column === 'overrides-popup-column') {
          // data object carries no information for these columns
        }
        else {
          // data object
          columnData = data?.[column] ?? null;
        }

        const newCell = tableCellElement(column);
        const cellInner = spanElement('cellInner');

        if (columnData !== null) {
          // Column-specific manipulation
          switch (column) {
            ////
            case 'export-column':
            case 'import-column': {
              if (typeof columnData.value !== 'number') throw new Error('import/export must be number');

              const maxValue = this._getColumnGroupMax(column, predbatData.plan);

              cellInner.appendChild(barElement(columnData.value, maxValue, column === 'export-column', false, maxImportExportValueForColourScale));

              break;
            }
            ////
            case 'limit-column': {
              cellInner.style.color = columnData.colour;
              cellInner.textContent = `${columnData.value}%`;

              break;
            }
            ////
            case 'weather-column': {
              if (typeof columnData.value !== 'string') throw new Error('Invalid weather-column data');

              const iconElement = weatherIconElement(columnData.value);

              cellInner.style.color = columnData.colour;
              cellInner.className = 'iconContainer';
              cellInner.appendChild(iconElement);

              break;
            }
            ////
            case 'soc-column': {
              if (!('change' in columnData)) throw new Error('Invalid soc-column data');
              if (columnData.change !== 'rising' && columnData.change !== 'falling' && columnData.change !== 'same') throw new Error('Invalid soc-column data');
              if (typeof columnData.value !== 'number') throw new Error();

              const socElement = socBarElement(columnData.value, columnData.colour, columnData.change, this._configManager.batteryLowerLimit);

              cellInner.appendChild(socElement);

              break;
            }
            ////
            case 'temp-column': {
              if (typeof columnData.value !== 'number') throw new Error('Invalid temp-column data' + columnData.value);
              if (temperatureUnit === null) throw new Error('temperatureUnit must have a value to render temp-column'); // this error should be impossible due to the column being excluded for having no data

              cellInner.appendChild(temperatureElement(columnData.value, columnData.colour, temperatureUnit));

              break;
            }
            ////
            case 'rain-column': {
              if (typeof columnData.value !== 'number') throw new Error('Invalid rain-column data' + columnData.value);

              cellInner.appendChild(rainChanceElement(columnData.value, columnData.colour));

              break;
            }
            ////
            case 'cost-column': {
              if (typeof columnData.value !== 'number') throw new Error('Invalid cost-column data' + columnData.value);

              const maxValue = this._getColumnGroupMax(column, predbatData.plan);
              const roundedValue = Math.round(columnData.value);

              cellInner.appendChild(barElement(roundedValue, maxValue, false, false, maxValue));

              break;
            }
            default: {
              if (typeof columnData.value === 'number') {
                const maxValue = this._getColumnGroupMax(column, predbatData.plan);
                const invertBarColour = column === 'pv-column' || column === 'net-energy-column'; // low value is green, high is red; invert for low value is red, high is green

                const hideZero = column === 'pv-column' || column === 'iboost-column';

                cellInner.appendChild(barElement(columnData.value, maxValue, invertBarColour, hideZero, maxValue));
              }
              else {
                cellInner.style.color = columnData.colour;
                cellInner.textContent = String(columnData.value);
              }
            }
          }
        }
        else {
          // Non-data columns
          switch (column) {
            case 'overrides-popup-column': {
              const friendlyTimeValue = convertTimeStampToFriendly(timeValue);
              let isHighlighted = false;
              let activeEntity: EntityObject | null = null;

              const isClickable = this._checkRowIsAllowedForOverride(forceEntityObjects, friendlyTimeValue, timeValue);

              for (const forceEntity of forceEntityObjects) {
                const key = this._extractManualOverrideKey(forceEntity.entityName);

                let isActive: boolean;

                if (key === 'load_adjust') {
                  isActive = this._isIboostSlotActive(friendlyTimeValue);
                }
                else {
                  const tempEntity = this._getState(forceEntity.entityName);

                  const settings = tempEntity === undefined
                    ? []
                    : getArrayForEntityForceStates(tempEntity)
                      .map((s) => s.trim())
                      .filter(Boolean);

                  isActive = key === 'soc'
                    ? settings.some((entry) => entry.startsWith(`${friendlyTimeValue}=`))
                    : settings.includes(friendlyTimeValue);
                }

                if (isActive) {
                  isHighlighted = true;
                  activeEntity = forceEntity;

                  break;
                }
              }

              const editOveridesIcon = activeEntity ? this._createButtonForOverrides(activeEntity, friendlyTimeValue, 18, false, isClickable) : editOveridesIconElement(isHighlighted, isClickable);

              if (isClickable) editOveridesIcon.addEventListener('click', () => this._createPopUpForOverrides(friendlyTimeValue, rightColumns.includes('export-column'), forceEntityObjects));

              cellInner.appendChild(editOveridesIcon);

              break;
            }
            case 'overrides-column': {
              const friendlyTimeValue = convertTimeStampToFriendly(timeValue);
              const isClickable = this._checkRowIsAllowedForOverride(forceEntityObjects, friendlyTimeValue, timeValue);
              const overrideButtonsGroup = spanElement('overrideButtons');

              for (const forceEntity of forceEntityObjects) {
                // Don't show export icons if there is no export column (export is disabled in predbat)
                if (!rightColumns.includes('export-column') && (forceEntity.entityName === 'select.predbat_manual_export' || forceEntity.entityName === 'select.predbat_manual_freeze_export')) continue;

                const icon = this._createButtonForOverrides(forceEntity, friendlyTimeValue, 18, false, isClickable);

                overrideButtonsGroup.appendChild(icon);
              }

              cellInner.appendChild(overrideButtonsGroup);

              break;
            }
          }
        }

        newCell.appendChild(cellInner);
        rightRow.appendChild(newCell);
      });

      rightTableBody.appendChild(rightRow);

      if (isEndOfDay) {
        // Totals
        const previousDate = rowTime.toString().split('T')[0];
        const dayTotals = predbatData.totals.get(previousDate);

        if (dayTotals && Object.keys(dayTotals).length > 0) {
          const totalsLeftRow = tableRowElement();
          totalsLeftRow.classList.add('totals-row');
          const totalsLeftCell = tableCellElement('time-column');
          const totalsLeftCellInner = spanElement('cellInner');

          const totalsLabel = spanElement('datetime');
          totalsLeftCellInner.appendChild(totalsLabel);
          totalsLeftCell.appendChild(totalsLeftCellInner);
          totalsLeftRow.appendChild(totalsLeftCell);
          leftTableBody.appendChild(totalsLeftRow);

          const totalsRightRow = tableRowElement();
          totalsRightRow.classList.add('totals-row');

          rightColumns.forEach((column) => {
            const newCell = tableCellElement(column);
            const cellInner = spanElement('cellInner');
            const value = dayTotals[column];

            if (value !== undefined) {
              cellInner.textContent = formatTotal(column, value, predbatData.currencySymbols);
              cellInner.classList.add('total-cell');
            }

            newCell.appendChild(cellInner);
            totalsRightRow.appendChild(newCell);
          });

          rightTableBody.appendChild(totalsRightRow);
        }
      }
    }

    leftTable.appendChild(leftTableBody);
    rightTable.appendChild(rightTableBody);

    leftColumn.appendChild(leftTable);
    rightColumn.appendChild(rightTable);

    // Replace existing content
    this._container.replaceChildren();
    this._container.appendChild(leftColumn);
    this._container.appendChild(rightColumn);

    // Equalize column widths for each group
    requestAnimationFrame(() => {
      if (this._container === null) throw new Error('this._container is null');

      for (const group of Object.values(this._columnGroups)) {
        this._equalizeColumnWidths(this._container, group);
      }

      const currentRow = this._container.querySelector('tr.current-time');

      if (currentRow !== null) {
        const rowTop = (currentRow as HTMLElement).offsetTop;
        const rowHeight = (currentRow as HTMLElement).offsetHeight;
        const containerHeight = this._container.clientHeight;

        this._container.scrollTop = rowTop - (containerHeight / 2) + (rowHeight / 2);
      }
    });
  }

  public closeModals = (): void => {
    for (const closeModal of [...this._modalClosers.values()]) closeModal();
  };

  public renderError = (message: string): void => {
    if (this._container === null) return;
    this._container.replaceChildren(errorCard(message, this._configManager.config));
  };

  public renderInfo = (message: string): void => {
    if (this._container === null) return;
    this._container.replaceChildren(infoCard(message, this._configManager.config));
  };

  private _extractManualOverrideKey(entityName: string): string {
    return entityName.replace('select.predbat_manual_', '');
  }

  private _isCurrentRow(timeValue: string): boolean {
    const now = Temporal.Now.plainDateTimeISO();
    const timeValueDate = Temporal.PlainDateTime.from(timeValue);

    const minutes = now.minute;
    const currentSlotMinutes = minutes < 30 ? 0 : 30;
    const currentSlot = now.with({
      minute: currentSlotMinutes,
      second: 0,
      millisecond: 0,
      microsecond: 0,
      nanosecond: 0
    });

    return Temporal.PlainDateTime.compare(timeValueDate, currentSlot) === 0;
  }

  private _isIboostSlotActive(friendlyTimeValue: string): boolean {
    const slotsState = this._getState(iBoostSlotsEntity)?.state;

    if (slotsState === undefined) return false;

    const slots = slotsState
      .replace(/^\+/, '')
      .split(',')
      .map((entry: string) => entry.trim())
      .filter(Boolean);

    return slots.includes(friendlyTimeValue);
  }

  private _getColumnGroupMax(column: string, plan: Map<string, PredbatRowData | null>): number {
    // Find which group this column belongs to
    let columnsToCheck: string[] = [column];

    for (const [, cols] of Object.entries(this._columnGroups)) {
      if (cols.includes(column)) {
        columnsToCheck = cols;

        break;
      }
    }

    let max = 0;
    let foundData = false;

    for (const [, data] of plan) {
      if (data === null) continue;

      for (const col of columnsToCheck) {
        const value = data[col as keyof PredbatRowData];

        if (value && typeof value.value === 'number') {
          foundData = true;

          const absValue = Math.abs(value.value);

          if (absValue > max) max = absValue;
        }
      }
    }

    if (!foundData || max === 0) return 1;

    return max;
  }

  private _createButtonForOverrides = (entityObject: EntityObject, timeForSelectOverride: string, size: number, fromPopup: boolean, isClickable: boolean): HTMLDivElement => {
    const key = this._extractManualOverrideKey(entityObject.entityName);

    let isActive: boolean;

    if (key === 'load_adjust') {
      isActive = this._isIboostSlotActive(timeForSelectOverride);
    }
    else {
      const tempEntity = this._getState(entityObject.entityName);

      const settings = tempEntity === undefined
        ? []
        : getArrayForEntityForceStates(tempEntity)
          .map((s) => s.trim())
          .filter(Boolean);

      isActive = key === 'soc'
        ? settings.some((entry) => entry.startsWith(`${timeForSelectOverride}=`))
        : settings.includes(timeForSelectOverride);
    }

    const styles = getOverrideIconStyles(entityObject, isActive, isClickable);

    const container = divElement('overrideButtonOuter');
    const iconWrapper = divElement('overrideButtonIconWrapper');

    // Main icon
    const iconEl = overrideIconElement(entityObject.entityIcon, entityObject.entityTitle, size, styles);

    if (isClickable) this._setupOverrideClickHandler(iconEl, entityObject.entityName, key, timeForSelectOverride, fromPopup);

    iconWrapper.appendChild(iconEl);

    container.appendChild(iconWrapper);
    container.dataset.forceKey = key;

    return container;
  };

  // Helper to setup click handler for override buttons
  private _setupOverrideClickHandler(
    iconEl: HTMLElement,
    entityName: string,
    key: string,
    timeForSelectOverride: string,
    fromPopup: boolean
  ): void {
    const isDetached = (): boolean => !iconEl.isConnected;

    if (key === 'soc') {
      iconEl.addEventListener('click', async () => {
        if (isDetached()) return;
        if (this._callSelectOptionService === null) throw new Error('this._callSelectOptionService is null');

        const tempEntity = this._getState(entityName);

        if (tempEntity === undefined) return;

        const currentSettings = getArrayForEntityForceStates(tempEntity)
          .map((s) => s.trim())
          .filter(Boolean);

        const isSocActive = currentSettings.some((entry) => entry.startsWith(`${timeForSelectOverride}=`));

        if (isSocActive) {
          const remaining = currentSettings.filter((entry) => !entry.startsWith(`${timeForSelectOverride}=`));

          await this._setSettings(entityName, remaining);


          this._closePopupIfOpen(fromPopup);
          if (this._onUpdateRequested) this._onUpdateRequested();
        }
        else {
          this._closePopupIfOpen(fromPopup);
          const inputEntity = 'input_number.predbat_manual_soc_value';
          const socValue = this._getState(inputEntity)?.state ?? '0';
          this._createPopUpForSoCOverride(socValue, entityName, timeForSelectOverride);
        }
      });
    }
    else if (key === 'load_adjust') {
      iconEl.addEventListener('click', () => {
        if (isDetached()) return;

        void this._handleIboostOverrideClick(timeForSelectOverride, fromPopup);
      });
    }
    else {
      iconEl.addEventListener('click', async () => {
        if (isDetached()) return;
        if (this._callSelectOptionService === null) throw new Error('this._callSelectOptionService is null');

        const tempEntity = this._getState(entityName);

        if (tempEntity === undefined) return;

        const currentSettings = getArrayForEntityForceStates(tempEntity);
        const isActive = currentSettings.includes(timeForSelectOverride);

        this._closePopupIfOpen(fromPopup);

        if (isActive) {
          const updatedSettings = currentSettings.filter(t => t !== timeForSelectOverride);

          await this._setSettings(entityName, updatedSettings);
        }
        else {
          await this._callSelectOptionService(entityName, timeForSelectOverride);
        }

        if (this._onUpdateRequested) this._onUpdateRequested();
      });
    }
  }

  private async _setSettings(entityName: string, settings: string[]): Promise<void> {
    if (this._callSelectOptionService === null) throw new Error('this._callSelectOptionService is null');

    const promises = [];

    promises.push(this._callSelectOptionService(entityName, 'off'));

    for (const entry of settings) {
      promises.push(this._callSelectOptionService(entityName, entry));
    }

    await Promise.all(promises);
  }

  private async _handleIboostOverrideClick(timeForSelectOverride: string, fromPopup: boolean): Promise<void> {
    if (this._callInputTextSetService === null) throw new Error('this._callInputTextSetService is null');
    if (this._callSelectOptionService === null) throw new Error('this._callSelectOptionService is null');

    const tempEntity = this._getState(iBoostSlotsEntity);

    if (tempEntity === undefined) return;

    const currentSlots = tempEntity.state
      .replace(/^\+/, '')
      .split(',')
      .map((entry: string) => entry.trim())
      .filter(Boolean);

    const isActive = currentSlots.includes(timeForSelectOverride);

    const updatedSlots = isActive
      ? currentSlots.filter((entry: string) => entry !== timeForSelectOverride)
      : [...currentSlots, timeForSelectOverride];

    await this._callInputTextSetService(iBoostSlotsEntity, updatedSlots.join(','));

    const loadAdjustOptions = updatedSlots.map((slot: string) => `${extractTimeFromFriendlySlot(slot)}=${this._configManager.iboostKwh}`);

    if (loadAdjustOptions.length > 0) {
      await this._callSelectOptionService(iBoostLoadAdjustEntity, loadAdjustOptions.join(','));
    }
    else {
      await this._callSelectOptionService(iBoostLoadAdjustEntity, 'off');
    }

    this._closePopupIfOpen(fromPopup);

    if (this._onUpdateRequested) this._onUpdateRequested();
  }

  private _closePopupIfOpen(fromPopup: boolean): void {
    if (!fromPopup) return;

    this._modalClosers.get('override-modal-overlay')?.();
  }

  private _createPopUpForSoCOverride(socValue: string, entityName: string, timeForSelectOverride: string): void {
    this._openModal('soc-override-modal-overlay', (closeModal) => {
      let saveButton: HTMLButtonElement | null = null;
      const clickHandler = async (): Promise<void> => {
        if (saveButton?.isConnected !== true) return;
        if (this._callInputNumberSetService === null) throw new Error('this._callInputNumberSetService is null');
        if (this._callSelectOptionService === null) throw new Error('this._callSelectOptionService is null');

        const newValue = parseFloat(socOverideInput.value);

        if (Number.isNaN(newValue)) return;

        const formattedValue = newValue.toFixed(1);

        await this._callInputNumberSetService('input_number.predbat_manual_soc_value', formattedValue);

        const existingEntries = (this._getState(entityName)?.state ?? '')
          .replace(/^\+/, '')
          .split(',')
          .map((entry: string) => entry.trim())
          .filter(Boolean);

        const updatedEntries = existingEntries
          .filter((entry: string) => !entry.startsWith(`${timeForSelectOverride}=`));
        updatedEntries.push(`${timeForSelectOverride}=${formattedValue}`);

        await this._callSelectOptionService(entityName, updatedEntries.join(','));

        closeModal();

        if (this._onUpdateRequested) this._onUpdateRequested();
      };

      const modalBox = divElement('modal');
      const socOverrideModal = divElement('socOverrideModal');
      const modalTitle = divElement('modalTitle');
      const modalTitleText = spanElement('modalTitleText', undefined, `Target SoC% for ${timeForSelectOverride}`);
      const closeButtonIcon = modalCloseIcon(closeModal);
      const socOverideInputOuter = divElement('socOverideInputOuter');
      const socOverideInput = numberInputElement('predbat-soc-target-input', 'predbat_soc_target', socValue, 'socOverideInput', 0, 100, 1);
      saveButton = buttonElement('soc-override-save-btn', 'socOverideSaveButton', 'Override', clickHandler);

      modalBox.appendChild(modalTitle);
      modalTitle.appendChild(modalTitleText);
      modalBox.appendChild(closeButtonIcon);
      socOverrideModal.appendChild(socOverideInputOuter);
      socOverideInputOuter.appendChild(socOverideInput);
      socOverrideModal.appendChild(saveButton);
      modalBox.appendChild(socOverrideModal);

      return modalBox;
    });
  }

  private _createPopUpForOverrides(timeForSelectOverride: string, includeExport: boolean, forceEntityObjects: EntityObject[]): void {
    this._openModal('override-modal-overlay', (closeModalCallback) => {
      const modalBox = divElement('modal');
      const bodyContainer = overrideButtonsDivElement(timeForSelectOverride, forceEntityObjects, 40, true, includeExport, this._createButtonForOverrides);
      const modalTitle = divElement('modalTitle');
      const timestampElement = spanElement('modalTitleText', undefined, timeForSelectOverride);
      const closeIcon = modalCloseIcon(closeModalCallback);

      modalBox.appendChild(modalTitle);
      modalTitle.appendChild(timestampElement);
      modalBox.appendChild(closeIcon);
      modalBox.appendChild(bodyContainer);

      return modalBox;
    });
  }

  private _checkRowIsAllowedForOverride(forceEntityObjects: EntityObject[], timeForSelectOverride: string | null, rowTimeValue: string): boolean {
    if (this._isPastSlot(rowTimeValue)) return false;

    let isAllowed = false;

    for (const forceEntity of forceEntityObjects) {
      const tempHassEntity = this._getState(forceEntity.entityName);

      if (tempHassEntity === undefined) continue;

      const allowedOptions = tempHassEntity.attributes.options;

      if (timeForSelectOverride !== null && allowedOptions.includes(timeForSelectOverride)) {
        isAllowed = true;
        break;
      }
    }
    return isAllowed;
  }

  private _isPastSlot(timeValue: string): boolean {
    const rowTime = Temporal.PlainDateTime.from(timeValue);
    const now = Temporal.Now.plainDateTimeISO();
    const currentSlot = now.with({
      minute: now.minute < 30 ? 0 : 30,
      second: 0, millisecond: 0, microsecond: 0, nanosecond: 0
    });
    return Temporal.PlainDateTime.compare(rowTime, currentSlot) < 0;
  }

  private _openModal(overlayId: string, buildModalBox: (closeModal: () => void) => HTMLElement | null): { overlay: HTMLDivElement; closeModal: () => void } | null {
    if (document.getElementById(overlayId)) return null;

    const overlay = divElement('modalOverlay', overlayId);

    let escHandler: ((e: KeyboardEvent) => void) | null = null;

    const closeModal = (): void => {
      overlay.remove();

      if (escHandler) document.removeEventListener('keydown', escHandler);

      if (this._modalClosers.get(overlayId) === closeModal) this._modalClosers.delete(overlayId);
    };

    const modalBox = buildModalBox(closeModal);
    if (!modalBox) return null;

    modalBox.className = 'modal';

    overlay.appendChild(modalBox);
    document.body.appendChild(overlay);

    escHandler = (e): void => {
      if (e.key === 'Escape') closeModal();
    };
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal();
    });
    document.addEventListener('keydown', escHandler);

    this._modalClosers.set(overlayId, closeModal);

    return { overlay, closeModal };
  }

  private _getState(entityId: string): HassEntity | undefined {
    return this._state?.[entityId];
  }

  private _equalizeColumnWidths(container: HTMLElement, columnGroup: string[]): void {
    // Find all cells that belong to this column group
    const cells = container.querySelectorAll('td');
    const columnCells = new Map<string, HTMLTableCellElement[]>();

    // Group cells by column data attribute
    cells.forEach((cell) => {
      const column = cell.dataset.column;
      if (column !== undefined && columnGroup.includes(column)) {
        if (!columnCells.has(column)) {
          columnCells.set(column, []);
        }
        columnCells.get(column)?.push(cell);
      }
    });

    // Find the widest content width among all columns in the group
    let maxWidth = 0;
    columnCells.forEach((cellGroup) => {
      cellGroup.forEach((cell) => {
        const contentWidth = cell.scrollWidth;
        if (contentWidth > maxWidth) {
          maxWidth = contentWidth;
        }
      });
    });

    // Set all cells in the group to the same width
    columnCells.forEach((cellGroup) => {
      cellGroup.forEach((cell) => {
        cell.style.width = `${maxWidth}px`;
        cell.style.minWidth = `${maxWidth}px`;
        cell.style.maxWidth = `${maxWidth}px`;
      });
    });
  }
}

// at 2155, the next day's programme only goes as far as 2130, not 2230 like the prices stretch to