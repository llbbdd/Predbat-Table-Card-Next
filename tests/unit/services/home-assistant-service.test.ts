import { describe, it, expect } from '@jest/globals';
import { HomeAssistantService } from '../../../src/services/home-assistant-service';
import type { HomeAssistant } from '../../../src/types/home-assistant';

describe('HomeAssistantService with missing entities', () => {
  const service = new HomeAssistantService();

  service.hass = { states: {} } as unknown as HomeAssistant;

  it('returns undefined instead of throwing for an absent entity', () => {
    expect(service.getStateIfPresent('input_text.iboost_forced_slots')).toBeUndefined();
  });

  it('reports no plan generation when the switch is absent', () => {
    expect(service.generatingPlan).toBe(false);
  });

  it('returns no sun data when sun.sun is absent', () => {
    expect(service.sun).toBeNull();
  });

  it('still throws for a required lookup, so real failures stay visible', () => {
    expect(() => service.getState('predbat.plan_html')).toThrow('predbat.plan_html is null');
  });
});
