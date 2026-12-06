import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { createInitialState } from '../src/physics';
import {
  clearReplay,
  createReplayRecorder,
  recordReplayFrame,
  REPLAY_MAX_FRAMES,
  sampleReplayState,
  startReplay,
  stopReplay,
} from '../src/replay';
import { AIRFIELDS, getTerrainHeight } from '../src/terrain';

const [VLY] = AIRFIELDS;

describe('15-second instant flyby/tower replay recorder', () => {
  test('records 30Hz snapshots, wraps cleanly at 450 frames, and interpolates pose', () => {
    const rec = createReplayRecorder();
    expect(startReplay(rec)).toBe(false);

    const live = createInitialState(VLY, 'jet');
    live.onGround = false;
    live.throttle = 0.85;

    // Record 18 seconds at 60Hz -> wraps past 15s (450 frames)
    for (let i = 0; i < 18 * 60; i++) {
      const t = i / 60;
      live.position.set(t * 10, 220 + t * 2, -t * 100);
      live.airspeedKnots = 200 + t * 5;
      recordReplayFrame(rec, live, t > 10, 0.4 + t * 0.03, 1 / 60);
    }

    expect(rec.count).toBe(REPLAY_MAX_FRAMES);
    expect(startReplay(rec)).toBe(true);
    expect(rec.active).toBe(true);
    expect(rec.durationSec).toBeGreaterThan(14.5);
    expect(rec.durationSec).toBeLessThanOrEqual(15.5);

    // Flyby camera stays safely above terrain/ocean
    const camGround = Math.max(0, getTerrainHeight(rec.flybyCamPos.x, rec.flybyCamPos.z));
    expect(rec.flybyCamPos.y).toBeGreaterThanOrEqual(camGround + 5);

    // Sample start, midpoint, and end cleanly
    const out = createInitialState(VLY, 'prop');
    const s0 = sampleReplayState(rec, 0, out);
    const x0 = out.position.x;
    const sMid = sampleReplayState(rec, rec.durationSec * 0.5, out);
    const xMid = out.position.x;
    const sEnd = sampleReplayState(rec, rec.durationSec, out);
    const xEnd = out.position.x;

    expect(out.aircraftId).toBe('jet');
    expect(xMid).toBeGreaterThan(x0);
    expect(xEnd).toBeGreaterThan(xMid);
    expect(sEnd.carrierPhase).toBeGreaterThan(s0.carrierPhase);
    expect(sMid.smokeEnabled).toBe(true);

    stopReplay(rec);
    expect(rec.active).toBe(false);

    clearReplay(rec);
    expect(rec.count).toBe(0);
    expect(startReplay(rec)).toBe(false);
  });
});
