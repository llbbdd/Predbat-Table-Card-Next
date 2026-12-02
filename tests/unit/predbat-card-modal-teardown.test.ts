import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import '../../src/predbat-card';
import { PredbatData } from '../../src/PredbatData';
import { PredbatRawDataSchema } from '../../src/schemas/predbat';
import { convertTimeStampToFriendly } from '../../src/utils/general-utils';
import { Temporal } from '@js-temporal/polyfill';
import { sampleRawPlan } from './helpers/predbat-plan';

type CardElement = HTMLElement & {
  setConfig(config: Record<string, unknown>): void;
  hass: Record<string, unknown>;
  setPlanData(data: PredbatData): void;
};

type MountedCard = {
  element: CardElement;
  callService: jest.Mock<(...args: unknown[]) => unknown>;
};

const cardConstructor = (): CustomElementConstructor => {
  const constructor = customElements.get('predbat-card-next');

  if (constructor === undefined) throw new Error('predbat-card-next is not registered');

  return constructor;
};

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const originalFetch = globalThis.fetch;

let card: CardElement | null = null;

const mountPlannedCard = (overrideEntityId: string): MountedCard => {
  const tomorrow = Temporal.Now.plainDateTimeISO().add({ days: 1 }).with({
    hour: 13,
    minute: 0,
    second: 0,
    millisecond: 0,
    microsecond: 0,
    nanosecond: 0
  });
  const planTime = tomorrow.toString();
  const friendlySlot = convertTimeStampToFriendly(planTime);
  const rawPlan = PredbatRawDataSchema.parse(sampleRawPlan(planTime));
  const callService = jest.fn<(...args: unknown[]) => unknown>();
  const element = new (cardConstructor())() as CardElement;

  element.setConfig({ type: 'custom:predbat-card-next', columns: ['overrides-column'] });
  document.body.appendChild(element);
  card = element;

  element.hass = {
    states: {
      [overrideEntityId]: {
        entity_id: overrideEntityId,
        state: '',
        last_updated: 'T1',
        attributes: { options: [friendlySlot] }
      }
    },
    connection: null,
    callService
  };

  element.setPlanData(new PredbatData(rawPlan, rawPlan));

  return { element, callService };
};

beforeEach(() => {
  (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(() => Promise.reject(new Error('offline')));
});

afterEach(() => {
  card?.remove();
  card = null;
  document.querySelectorAll('.modalOverlay').forEach((overlay) => overlay.remove());
  (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('modal teardown', () => {
  it('closes an open override modal and makes its buttons inert when the card is removed', async () => {
    const { element, callService } = mountPlannedCard('select.predbat_manual_charge');

    const openModal = (): void => {
      element.querySelector<HTMLElement>('.editOverideIcon')?.click();
    };
    const chargeButton = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('#override-modal-overlay [data-force-key="charge"] .overrideButtonIcon');

    openModal();

    const liveChargeButton = chargeButton();

    expect(liveChargeButton).not.toBeNull();

    liveChargeButton?.click();
    await flush();

    // Positive control: a live modal button does call Home Assistant.
    expect(callService).toHaveBeenCalledTimes(1);

    openModal();

    const staleChargeButton = chargeButton();

    expect(staleChargeButton?.isConnected).toBe(true);

    const removeListenerSpy = jest.spyOn(document, 'removeEventListener');

    element.remove();

    expect(document.getElementById('override-modal-overlay')).toBeNull();
    expect(removeListenerSpy).toHaveBeenCalledWith('keydown', expect.any(Function));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(document.getElementById('override-modal-overlay')).toBeNull();

    staleChargeButton?.click();
    await flush();

    expect(callService).toHaveBeenCalledTimes(1);
  });

  it('closes an open SoC modal and makes its save button inert when the card is removed', async () => {
    const { element, callService } = mountPlannedCard('select.predbat_manual_soc');

    const openModal = (): void => {
      element.querySelector<HTMLElement>('[data-force-key="soc"] .overrideButtonIcon')?.click();
    };
    const saveButton = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('#soc-override-modal-overlay .socOverideSaveButton');

    openModal();

    const liveSaveButton = saveButton();

    expect(liveSaveButton).not.toBeNull();

    liveSaveButton?.click();
    await flush();

    // Positive control: the live save button writes the SoC value and override.
    expect(callService).toHaveBeenCalledTimes(2);

    openModal();

    const staleSaveButton = saveButton();

    expect(staleSaveButton?.isConnected).toBe(true);

    element.remove();

    expect(document.getElementById('soc-override-modal-overlay')).toBeNull();

    staleSaveButton?.click();
    await flush();

    expect(callService).toHaveBeenCalledTimes(2);
  });
});
