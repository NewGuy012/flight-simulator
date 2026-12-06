import { describe, expect, test } from 'bun:test';
import {
  createRadioState,
  getActiveRadioLine,
  pushRadioCall,
  resetRadio,
} from '../src/radio';

describe('procedural VHF radio callouts', () => {
  test('throttles per-category cooldowns, formats active captions, and expires cleanly', () => {
    const radio = createRadioState();
    expect(getActiveRadioLine(radio, 1000)).toBeNull();

    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Negative Ghost Rider!', 1000, 10000, 4000)).toBe(true);
    expect(getActiveRadioLine(radio, 2000)).toBe('VLY TWR: Negative Ghost Rider!');

    // Same category stays throttled during cooldown
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Again!', 3000, 10000, 4000)).toBe(false);

    // Different category can override cleanly
    expect(pushRadioCall(radio, 'kill', 'AWACS', 'Splash one!', 3500, 5000, 3000)).toBe(true);
    expect(getActiveRadioLine(radio, 4000)).toBe('AWACS: Splash one!');

    // Expires after duration
    expect(getActiveRadioLine(radio, 7000)).toBeNull();

    // Reset clears cooldowns & current line
    resetRadio(radio);
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Cleared', 4000)).toBe(true);
  });
});
