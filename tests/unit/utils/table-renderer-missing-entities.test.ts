import { describe, it, expect } from '@jest/globals';
import { TableRenderer } from '../../../src/utils/TableRenderer';
import { ConfigManager } from '../../../src/utils/config-manager';
import type { HassEntity } from '../../../src/schemas/home-assistant';
import type { EntityObject } from '../../../src/types/home-assistant';

type RendererInternals = {
  _state: Record<string, HassEntity | undefined>;
  _isIboostSlotActive: (friendlyTimeValue: string) => boolean;
  _checkRowIsAllowedForOverride: (entities: EntityObject[], slot: string | null, rowTime: string) => boolean;
  _createButtonForOverrides: (entity: EntityObject, slot: string, size: number, fromPopup: boolean, isClickable: boolean) => HTMLDivElement;
};

const internals = (renderer: TableRenderer): RendererInternals => renderer as unknown as RendererInternals;

const forceDemand: EntityObject = {
  entityName: 'select.predbat_manual_demand',
  entityIcon: 'home-lightning-bolt',
  entityTitle: 'Force Demand'
};

describe('TableRenderer with missing entities', () => {
  it('treats a missing iBoost helper as no active slots', () => {
    const renderer = new TableRenderer(new ConfigManager());
    internals(renderer)._state = {};

    expect(internals(renderer)._isIboostSlotActive('Mon 10:00')).toBe(false);
  });

  it('does not allow an override when its select is missing', () => {
    const renderer = new TableRenderer(new ConfigManager());
    internals(renderer)._state = {};

    expect(internals(renderer)._checkRowIsAllowedForOverride([forceDemand], 'Mon 10:00', '2099-01-01T10:00:00')).toBe(false);
  });

  it('builds an inert override button instead of throwing', () => {
    const renderer = new TableRenderer(new ConfigManager());
    internals(renderer)._state = {};

    expect(() => internals(renderer)._createButtonForOverrides(forceDemand, 'Mon 10:00', 18, false, false)).not.toThrow();
  });
});
