import { describe, it, expect } from '@jest/globals';
import { PredbatTableCardConfigSchema } from '../../../src/schemas/home-assistant';

const configWithLowerLimit = (batteryLowerLimit: number): unknown => ({
  type: 'custom:predbat-card-next',
  columns: ['soc-column'],
  battery_lower_limit: batteryLowerLimit
});

describe('battery_lower_limit', () => {
  it.each([0, 100])('accepts the boundary value %i', (value) => {
    expect(PredbatTableCardConfigSchema.safeParse(configWithLowerLimit(value)).success).toBe(true);
  });

  it.each([-1, 101])('rejects the out-of-range value %i', (value) => {
    expect(PredbatTableCardConfigSchema.safeParse(configWithLowerLimit(value)).success).toBe(false);
  });

  it('defaults an omitted value to 0', () => {
    const parsed = PredbatTableCardConfigSchema.parse({
      type: 'custom:predbat-card-next',
      columns: ['soc-column']
    });

    expect(parsed.battery_lower_limit).toBe(0);
  });
});
