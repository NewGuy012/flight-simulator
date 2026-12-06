import { describe, expect, test } from 'bun:test';
import { getAircraftDef } from '../src/aircraft';
import { computeIlsGuidance, formatHeadingDeg } from '../src/hud';
import { wrapAngleRad, wrapCoord } from '../src/math';
import { createInitialState, GEAR_HEIGHT } from '../src/physics';
import { AIRFIELDS, getRunwayNumber } from '../src/terrain';
import {
  applyChaseZoom,
  applyFreeLookDrag,
  computePapiLights,
  createCameraLookState,
  recenterFreeLook,
  stepCameraLook,
} from '../src/world';

const [VLY, RDG] = AIRFIELDS;

describe('heading & runway formatting', () => {
  test('formats aviation 001..360 headings and primary/reciprocal runway numbers', () => {
    expect(formatHeadingDeg(0)).toBe('360');
    expect(formatHeadingDeg(360)).toBe('360');
    expect(formatHeadingDeg(359.7)).toBe('360');
    expect(formatHeadingDeg(0.4)).toBe('360');
    expect(formatHeadingDeg(0.6)).toBe('001');
    expect(formatHeadingDeg(90)).toBe('090');
    expect(formatHeadingDeg(-1)).toBe('359');

    expect(getRunwayNumber(0)).toBe('36');
    expect(getRunwayNumber(180)).toBe('18');
    expect(getRunwayNumber(90)).toBe('09');
    expect(getRunwayNumber(270)).toBe('27');
  });
});

describe('bidirectional ILS & PAPI guidance', () => {
  test('guides primary and reciprocal ends across VLY and rotated RDG', () => {
    const cases = [
      { af: VLY, hdg: 358, rwy: '36', x: 35, z: 1460, dist: 1000, locSign: -1 },
      { af: VLY, hdg: 180, rwy: '18', x: 35, z: -1460, dist: 1000, locSign: 1 },
      { af: RDG, hdg: 90, rwy: '09', x: RDG.cx - 1020, z: RDG.cz + 30, dist: 800, locSign: -1 },
      { af: RDG, hdg: 270, rwy: '27', x: RDG.cx + 1020, z: RDG.cz + 30, dist: 800, locSign: 1 },
    ];

    const state = createInitialState(VLY);
    state.onGround = false;

    for (const c of cases) {
      const onSlopeY = c.af.elevation + GEAR_HEIGHT + c.dist * Math.tan((3 * Math.PI) / 180);
      state.headingDeg = c.hdg;
      state.position.set(c.x, onSlopeY, c.z);

      const ils = computeIlsGuidance(state, c.af);
      expect(ils.visible).toBe(true);
      expect(ils.showGlideslope).toBe(true);
      expect(ils.runwayNumber).toBe(c.rwy);
      expect(ils.locPx * c.locSign).toBeGreaterThan(5);
      expect(Math.abs(ils.gsPx)).toBeLessThan(0.5);
    }

    // Glideslope deviation signs & past-aimpoint hiding
    const baseY = VLY.elevation + GEAR_HEIGHT + 1000 * Math.tan((3 * Math.PI) / 180);
    state.headingDeg = 358;
    state.position.set(35, baseY + 20, 1460);
    expect(computeIlsGuidance(state, VLY).gsPx).toBeGreaterThan(10);
    state.position.y = baseY - 20;
    expect(computeIlsGuidance(state, VLY).gsPx).toBeLessThan(-10);

    state.headingDeg = 180;
    state.position.set(0, VLY.elevation + GEAR_HEIGHT + 15, 0);
    const overRunway = computeIlsGuidance(state, VLY);
    expect(overRunway.visible).toBe(true);
    expect(overRunway.showGlideslope).toBe(false);
    expect(Math.abs(overRunway.locPx)).toBeLessThan(0.5);

    // Jet fighter uses its own gear height for ILS glideslope reference
    const jetState = createInitialState(VLY, 'jet');
    jetState.onGround = false;
    jetState.headingDeg = 360;
    const jetGear = getAircraftDef('jet').gearHeight;
    jetState.position.set(0, VLY.elevation + jetGear + 1000 * Math.tan((3 * Math.PI) / 180), 1460);
    const jetIls = computeIlsGuidance(jetState, VLY);
    expect(jetIls.visible).toBe(true);
    expect(Math.abs(jetIls.gsPx)).toBeLessThan(0.5);
  });

  test('maps ICAO PAPI order and disables lights behind aiming point', () => {
    const dist = 1000;
    const hForDeg = (deg: number) => dist * Math.tan((deg * Math.PI) / 180);

    expect(computePapiLights(hForDeg(2.0), dist)).toEqual(['red', 'red', 'red', 'red']);
    expect(computePapiLights(hForDeg(2.65), dist)).toEqual(['white', 'red', 'red', 'red']);
    expect(computePapiLights(hForDeg(3.0), dist)).toEqual(['white', 'white', 'red', 'red']);
    expect(computePapiLights(hForDeg(3.35), dist)).toEqual(['white', 'white', 'white', 'red']);
    expect(computePapiLights(hForDeg(3.8), dist)).toEqual(['white', 'white', 'white', 'white']);
    expect(computePapiLights(50, 0)).toEqual(['off', 'off', 'off', 'off']);
    expect(computePapiLights(50, -120)).toEqual(['off', 'off', 'off', 'off']);
  });
});

describe('camera free-look & modular wrapping', () => {
  test('clamps cockpit look, wraps chase look/zoom, ignores tower, and recenters', () => {
    const look = createCameraLookState();
    applyFreeLookDrag(look, 'cockpit', 10_000, -10_000);
    expect(look.yaw).toBeCloseTo((115 * Math.PI) / 180, 4);
    expect(look.pitch).toBeCloseTo((55 * Math.PI) / 180, 4);

    applyFreeLookDrag(look, 'cockpit', -20_000, 20_000);
    expect(look.yaw).toBeCloseTo((-115 * Math.PI) / 180, 4);
    expect(look.pitch).toBeCloseTo((-35 * Math.PI) / 180, 4);

    recenterFreeLook(look, true);
    applyFreeLookDrag(look, 'chase', 700, 0);
    expect(look.yaw).toBeGreaterThanOrEqual(-Math.PI);
    expect(look.yaw).toBeLessThanOrEqual(Math.PI);

    applyChaseZoom(look, -5000);
    expect(look.chaseZoom).toBeCloseTo(0.65, 4);
    applyChaseZoom(look, 5000);
    expect(look.chaseZoom).toBeCloseTo(2.0, 4);

    const beforeTower = { ...look };
    applyFreeLookDrag(look, 'tower', 200, 100);
    expect(look.yaw).toBe(beforeTower.yaw);
    expect(look.pitch).toBe(beforeTower.pitch);

    recenterFreeLook(look, false);
    expect(look.recentering).toBe(true);
    for (let i = 0; i < 60; i++) stepCameraLook(look, 1 / 60);
    expect(look.recentering).toBe(false);
    expect(look.yaw).toBe(0);
    expect(look.pitch).toBe(0);
    expect(look.chaseZoom).toBe(1);
  });

  test('modular wrap utilities handle large offsets and non-finite angles safely', () => {
    expect(wrapAngleRad(Number.NaN)).toBe(0);
    expect(wrapAngleRad(Number.POSITIVE_INFINITY)).toBe(0);
    expect(wrapAngleRad(Math.PI * 3)).toBeCloseTo(-Math.PI, 6);
    expect(wrapCoord(50, 10_000, 3800)).toBeGreaterThanOrEqual(10_000 - 1900);
    expect(wrapCoord(50, 10_000, 3800)).toBeLessThan(10_000 + 1900);
  });
});
