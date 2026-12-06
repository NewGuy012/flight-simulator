import { describe, expect, test } from 'bun:test';
import { createAmbientState } from '../src/ambient';
import { createInitialState } from '../src/physics';
import {
  createStuntTracker,
  resetStuntTracker,
  stepStunts,
  type StuntEvent,
} from '../src/stunts';
import { AIRFIELDS } from '../src/terrain';

const [VLY] = AIRFIELDS;

function makeAirborneJet() {
  const s = createInitialState(VLY, 'jet');
  s.onGround = false;
  s.position.set(0, 350, -1500);
  s.airspeedKnots = 260;
  s.mach = 0.42;
  s.aglFeet = 600;
  return s;
}

describe('aerobatics stunt detector', () => {
  test('detects tower buzz, barrel roll, full loop, and respects cooldowns', () => {
    const tracker = createStuntTracker();
    const jet = makeAirborneJet();
    const events: StuntEvent[] = [];

    // Tower buzz near VLY tower (62, 39, 160)
    jet.position.set(62, 55, 160);
    jet.airspeedKnots = 320;
    stepStunts(tracker, jet, undefined, 0.05, events);
    expect(events.map((e) => e.kind)).toEqual(['tower-buzz']);

    // Immediate repeat stays throttled by cooldown
    stepStunts(tracker, jet, undefined, 0.05, events);
    expect(events.length).toBe(1);

    // Move away & complete barrel roll (6.0 rad total)
    jet.position.set(0, 500, -1200);
    jet.angularVel.set(0, 0, 3.0);
    for (let i = 0; i < 40; i++) {
      stepStunts(tracker, jet, undefined, 0.05, events);
    }
    expect(events.some((e) => e.kind === 'barrel-roll')).toBe(true);

    // Complete full pitch loop
    jet.angularVel.set(2.5, 0, 0);
    for (let i = 0; i < 50; i++) {
      stepStunts(tracker, jet, undefined, 0.05, events);
    }
    expect(events.some((e) => e.kind === 'full-loop')).toBe(true);
    expect(tracker.score).toBeGreaterThanOrEqual(400);
  });

  test('detects inverted pass, wave skimmer, Mach boom, and wingman ace', () => {
    const tracker = createStuntTracker();
    const jet = makeAirborneJet();
    const ambient = createAmbientState();
    const events: StuntEvent[] = [];

    // Low-altitude inverted pass (2.5s+)
    jet.rollDeg = 175;
    jet.aglFeet = 350;
    for (let i = 0; i < 30; i++) {
      stepStunts(tracker, jet, ambient, 0.1, events);
    }
    expect(events.some((e) => e.kind === 'inverted-pass')).toBe(true);

    // Wave skimmer over open ocean (-2200, -2200 is ocean)
    jet.rollDeg = 0;
    jet.position.set(-2200, 10, -2200);
    jet.aglFeet = 22;
    jet.airspeedKnots = 160;
    for (let i = 0; i < 35; i++) {
      stepStunts(tracker, jet, ambient, 0.1, events);
    }
    expect(events.some((e) => e.kind === 'wave-skimmer')).toBe(true);

    // Mach boom transition
    jet.mach = 0.9;
    stepStunts(tracker, jet, ambient, 0.1, events);
    jet.mach = 1.04;
    stepStunts(tracker, jet, ambient, 0.1, events);
    expect(events.some((e) => e.kind === 'mach-boom')).toBe(true);

    // Wingman Ace (10s formation)
    ambient.nearestTraffic = {
      aircraft: ambient.traffic[4],
      distanceM: 90,
      relAltFt: 20,
      clockPos: 3,
      isFormation: true,
    };
    for (let i = 0; i < 105; i++) {
      stepStunts(tracker, jet, ambient, 0.1, events);
    }
    expect(events.some((e) => e.kind === 'wingman-ace')).toBe(true);

    resetStuntTracker(tracker);
    expect(tracker.score).toBe(0);
    expect(tracker.count).toBe(0);
  });
});
