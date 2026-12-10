import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { getAircraftDef } from '../src/aircraft';
import { carrierToAirfieldDef, createCarrierState } from '../src/carrier';
import { getAirspeedTapeStep, getAltitudeTapeStep } from '../src/gauges';
import { computeIlsGuidance } from '../src/hud';
import {
  computeBearingDeg,
  distPointToSegmentSq,
  formatHeadingDeg,
  normalizeDeg,
  wrapAngleRad,
  wrapCoord,
} from '../src/math';
import { worldToMinimap } from '../src/minimap';
import { createInitialState, GEAR_HEIGHT } from '../src/physics';
import { AIRFIELDS, getRunwayNumber, getTowerPosition } from '../src/terrain';
import {
  applyChaseZoom,
  applyFreeLookDrag,
  applyTowerZoom,
  computePapiLights,
  computeTowerFov,
  createCameraLookState,
  DEFAULT_GRAPHICS_QUALITY,
  getQualityRenderConfig,
  recenterFreeLook,
  resolveTowerCameraTarget,
  stepCameraLook,
} from '../src/world';

const [VLY, RDG, VLY_HEAVY] = AIRFIELDS;

describe('math, headings, bearings & runway formatting', () => {
  test('formats aviation headings, bearings, runway numbers, and modular/segment utilities', () => {
    expect(normalizeDeg(-15)).toBe(345);
    expect(normalizeDeg(365)).toBe(5);
    expect(formatHeadingDeg(0)).toBe('360');
    expect(formatHeadingDeg(359.7)).toBe('360');
    expect(formatHeadingDeg(0.6)).toBe('001');
    expect(formatHeadingDeg(-1)).toBe('359');

    expect(computeBearingDeg(0, 0, 0, -1000)).toBeCloseTo(0, 4);
    expect(computeBearingDeg(0, 0, 1000, 0)).toBeCloseTo(90, 4);
    expect(computeBearingDeg(0, 0, 0, 1000)).toBeCloseTo(180, 4);
    expect(computeBearingDeg(0, 0, -1000, 0)).toBeCloseTo(270, 4);

    expect(getRunwayNumber(0)).toBe('36');
    expect(getRunwayNumber(180)).toBe('18');
    expect(getRunwayNumber(90)).toBe('09');
    expect(getRunwayNumber(270)).toBe('27');

    expect(wrapAngleRad(Number.NaN)).toBe(0);
    expect(wrapAngleRad(Number.POSITIVE_INFINITY)).toBe(0);
    expect(wrapAngleRad(Math.PI * 3)).toBeCloseTo(-Math.PI, 6);
    expect(wrapCoord(50, 10_000, 3800)).toBeGreaterThanOrEqual(10_000 - 1900);
    expect(wrapCoord(50, 10_000, 3800)).toBeLessThan(10_000 + 1900);
    expect(distPointToSegmentSq(3, 4, 0, 0, 0, 0, 10, 0, 0)).toBeCloseTo(16, 6);
  });
});

describe('bidirectional ILS & PAPI guidance', () => {
  test('guides primary and reciprocal ends across VLY, rotated RDG, and jet gear height', () => {
    const cases = [
      { af: VLY, hdg: 358, rwy: '36', x: 35, z: 1460, dist: 1000, locSign: -1 },
      { af: VLY, hdg: 180, rwy: '18', x: 35, z: -1460, dist: 1000, locSign: 1 },
      { af: RDG, hdg: 90, rwy: '09', x: RDG.cx - 1020, z: RDG.cz + 30, dist: 800, locSign: -1 },
      { af: RDG, hdg: 270, rwy: '27', x: RDG.cx + 1020, z: RDG.cz + 30, dist: 800, locSign: 1 },
    ];

    const state = createInitialState(VLY);
    state.onGround = false;

    for (const c of cases) {
      state.headingDeg = c.hdg;
      state.position.set(c.x, c.af.elevation + GEAR_HEIGHT + c.dist * Math.tan((3 * Math.PI) / 180), c.z);
      const ils = computeIlsGuidance(state, c.af);
      expect(ils.visible).toBe(true);
      expect(ils.showGlideslope).toBe(true);
      expect(ils.runwayNumber).toBe(c.rwy);
      expect(ils.locPx * c.locSign).toBeGreaterThan(5);
      expect(Math.abs(ils.gsPx)).toBeLessThan(0.5);
    }

    const baseY = VLY.elevation + GEAR_HEIGHT + 1000 * Math.tan((3 * Math.PI) / 180);
    state.headingDeg = 358;
    state.position.set(35, baseY + 20, 1460);
    expect(computeIlsGuidance(state, VLY).gsPx).toBeGreaterThan(10);
    state.position.y = baseY - 20;
    expect(computeIlsGuidance(state, VLY).gsPx).toBeLessThan(-10);

    state.headingDeg = 180;
    state.position.set(0, VLY.elevation + GEAR_HEIGHT + 15, 0);
    expect(computeIlsGuidance(state, VLY).showGlideslope).toBe(false);

    const jetState = createInitialState(VLY, 'jet');
    jetState.onGround = false;
    jetState.headingDeg = 360;
    jetState.position.set(0, VLY.elevation + getAircraftDef('jet').gearHeight + 1000 * Math.tan((3 * Math.PI) / 180), 1460);
    expect(Math.abs(computeIlsGuidance(jetState, VLY).gsPx)).toBeLessThan(0.5);

    // Bidirectional ILS on heavy diagonal runway VLY-H (06 and 24)
    const sin60 = Math.sin((60 * Math.PI) / 180);
    const cos60 = Math.cos((60 * Math.PI) / 180);
    const aim06 = VLY_HEAVY.length / 2 - 140;
    for (const [hdg, rwy, alongPos] of [
      [60, '06', -(aim06 + 900)],
      [240, '24', aim06 + 900],
    ] as const) {
      state.headingDeg = hdg;
      state.position.set(
        VLY_HEAVY.cx + alongPos * sin60,
        VLY_HEAVY.elevation + GEAR_HEIGHT + 900 * Math.tan((3 * Math.PI) / 180),
        VLY_HEAVY.cz - alongPos * cos60,
      );
      const hIls = computeIlsGuidance(state, VLY_HEAVY);
      expect(hIls.visible).toBe(true);
      expect(hIls.runwayNumber).toBe(rwy);
      expect(Math.abs(hIls.locPx)).toBeLessThan(0.5);
      expect(Math.abs(hIls.gsPx)).toBeLessThan(0.5);
    }
  });

  test('maps ICAO PAPI thresholds and disables lights behind aiming point', () => {
    const dist = 1000;
    const hForDeg = (deg: number) => dist * Math.tan((deg * Math.PI) / 180);
    expect(computePapiLights(hForDeg(2.0), dist)).toEqual(['red', 'red', 'red', 'red']);
    expect(computePapiLights(hForDeg(2.65), dist)).toEqual(['white', 'red', 'red', 'red']);
    expect(computePapiLights(hForDeg(3.0), dist)).toEqual(['white', 'white', 'red', 'red']);
    expect(computePapiLights(hForDeg(3.35), dist)).toEqual(['white', 'white', 'white', 'red']);
    expect(computePapiLights(hForDeg(3.8), dist)).toEqual(['white', 'white', 'white', 'white']);
    expect(computePapiLights(50, 0)).toEqual(['off', 'off', 'off', 'off']);
  });
});

describe('camera, minimap, gauges & quality presets', () => {
  test('clamps cockpit look, wraps chase look/zoom, ignores tower, and recenters', () => {
    const look = createCameraLookState();
    applyFreeLookDrag(look, 'cockpit', 10_000, -10_000);
    expect(look.yaw).toBeCloseTo((115 * Math.PI) / 180, 4);
    expect(look.pitch).toBeCloseTo((55 * Math.PI) / 180, 4);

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
    applyTowerZoom(look, -5000);
    expect(look.towerZoom).toBeCloseTo(0.35, 4);
    applyTowerZoom(look, 5000);
    expect(look.towerZoom).toBeCloseTo(2.0, 4);

    recenterFreeLook(look, false);
    for (let i = 0; i < 60; i++) stepCameraLook(look, 1 / 60);
    expect(look.recentering).toBe(false);
    expect(look.yaw).toBe(0);
    expect(look.chaseZoom).toBe(1);
    expect(look.towerZoom).toBe(1);
  });

  test('computes telephoto tower FOV and resolves airfield vs CVN-71 Pri-Fly tower targets', () => {
    expect(computeTowerFov(150)).toBe(65);
    expect(computeTowerFov(600)).toBeGreaterThan(35);
    expect(computeTowerFov(2220)).toBeLessThan(15);
    expect(computeTowerFov(2220)).toBeGreaterThan(10);
    expect(computeTowerFov(5000)).toBe(9);
    expect(computeTowerFov(2220, 0.35)).toBeCloseTo(computeTowerFov(2220) * 0.35, 4);
    expect(computeTowerFov(5000, 0.35)).toBe(4);

    const carrier = createCarrierState();
    const carrierAf = carrierToAirfieldDef(carrier);

    // Flying north of VLY while targeting VLY stays on VLY watch tower
    const vlyCam = resolveTowerCameraTarget(new Vector3(0, 74, -2220), false, carrier, VLY);
    expect(vlyCam.airfieldId).toBe('VLY');
    expect(vlyCam.onCarrier).toBe(false);
    expect([vlyCam.x, vlyCam.y, vlyCam.z]).toEqual(getTowerPosition(VLY));
    expect(getTowerPosition(VLY_HEAVY)).toEqual(getTowerPosition(VLY));
    const heavyCam = resolveTowerCameraTarget(new Vector3(VLY_HEAVY.cx, 60, VLY_HEAVY.cz), false, carrier, VLY_HEAVY);
    expect(heavyCam.airfieldId).toBe('VLY');
    expect([heavyCam.x, heavyCam.y, heavyCam.z]).toEqual(getTowerPosition(VLY));

    // Flying near RDG picks RDG vantage
    const rdgCam = resolveTowerCameraTarget(new Vector3(2350, 90, -1880), false, carrier, VLY);
    expect(rdgCam.airfieldId).toBe('RDG');
    expect(rdgCam.onCarrier).toBe(false);

    // On carrier deck or approaching CVN-71 with CVN selected uses carrier Pri-Fly
    const deckCam = resolveTowerCameraTarget(
      new Vector3(carrier.position.x, 18.6, carrier.position.z),
      true,
      carrier,
      carrierAf,
    );
    expect(deckCam.onCarrier).toBe(true);
    expect(deckCam.airfieldId).toBeNull();
    expect(deckCam.y).toBeCloseTo(33.5, 4);

    const approachCam = resolveTowerCameraTarget(
      new Vector3(carrier.position.x, 80, carrier.position.z + 400),
      false,
      carrier,
      carrierAf,
    );
    expect(approachCam.onCarrier).toBe(true);

    // Sunk carrier falls back to nearest land airfield tower
    carrier.sunk = true;
    const sunkFallback = resolveTowerCameraTarget(
      new Vector3(carrier.position.x, 80, carrier.position.z + 400),
      true,
      carrier,
      carrierAf,
    );
    expect(sunkFallback.onCarrier).toBe(false);
    expect(sunkFallback.airfieldId).toBe('VLY');
  });

  test('maps minimap coordinates, scales HUD tapes, and caps simple quality DPR', () => {
    const northPt = worldToMinimap(0, -2500, 0, 0, 90, 'north', 74, 74, 70, 5000);
    expect(northPt.inRange).toBe(true);
    expect(northPt.y).toBeCloseTo(39, 5);
    expect(northPt.bearingRad).toBeCloseTo(0, 5);

    const aheadEast = worldToMinimap(2500, 0, 0, 0, 90, 'heading', 74, 74, 70, 5000);
    expect(aheadEast.x).toBeCloseTo(74, 5);
    expect(aheadEast.y).toBeCloseTo(39, 5);

    const farSouth = worldToMinimap(0, 12_000, 0, 0, 0, 'north', 74, 74, 70, 5000);
    expect(farSouth.inRange).toBe(false);
    expect(farSouth.clampedY).toBeCloseTo(144, 5);

    expect(getAirspeedTapeStep(false).pxPerKt).toBeGreaterThan(getAirspeedTapeStep(true).pxPerKt);
    expect(getAltitudeTapeStep(false, 8000).major).toBeGreaterThan(getAltitudeTapeStep(false, 1200).major);

    expect(DEFAULT_GRAPHICS_QUALITY).toBe('simple');
    expect(getQualityRenderConfig('simple', 2).pixelRatio).toBe(1);
    expect(getQualityRenderConfig('advanced', 3).pixelRatio).toBe(2);
  });
});
