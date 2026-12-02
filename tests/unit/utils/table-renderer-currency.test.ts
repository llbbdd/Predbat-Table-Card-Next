import { describe, it, expect } from '@jest/globals';
import { Temporal } from '@js-temporal/polyfill';
import { PredbatData } from '../../../src/PredbatData';
import { PredbatRawDataSchema } from '../../../src/schemas/predbat';
import { PredbatTableCardConfigSchema } from '../../../src/schemas/home-assistant';
import { ConfigManager } from '../../../src/utils/config-manager';
import { TableRenderer } from '../../../src/utils/TableRenderer';
import { sampleRawPlan } from '../helpers/predbat-plan';

const renderTotals = (currencySymbols?: [string, string]): string | null => {
  const firstSlot = Temporal.Now.plainDateTimeISO().add({ days: 1 }).with({
    hour: 23,
    minute: 0,
    second: 0,
    millisecond: 0,
    microsecond: 0,
    nanosecond: 0
  });
  const secondSlot = firstSlot.add({ minutes: 30 });
  const firstPlan = sampleRawPlan(firstSlot.toString());
  const secondPlan = sampleRawPlan(secondSlot.toString());
  const payload = {
    ...firstPlan,
    rows: [...(firstPlan.rows as unknown[]), ...(secondPlan.rows as unknown[])]
  };
  const rawPlan = PredbatRawDataSchema.parse(
    currencySymbols === undefined ? payload : { ...payload, currency_symbols: currencySymbols }
  );

  const configManager = new ConfigManager();
  configManager.config = PredbatTableCardConfigSchema.parse({
    type: 'custom:predbat-card-next',
    columns: ['cost-column']
  });

  const renderer = new TableRenderer(configManager);
  const container = document.createElement('div');
  renderer.container = container;
  renderer.render(new PredbatData(null, rawPlan), null, 2, false, undefined, [], null);

  const totalCell = container.querySelector<HTMLElement>('tr.totals-row td[data-column="cost-column"]');

  return totalCell?.textContent ?? null;
};

describe('TableRenderer totals row currency', () => {
  it('uses the currency symbol reported by the plan', () => {
    expect(renderTotals(['$', 'c'])).toBe('$0.02');
  });

  it('keeps the pound symbol for the default plan', () => {
    expect(renderTotals(['£', 'p'])).toBe('£0.02');
  });

  it('falls back to the pound symbol when the plan omits currency symbols', () => {
    expect(renderTotals()).toBe('£0.02');
  });
});
