import { describe, expect, test } from 'bun:test';
import { Color, PlaneGeometry, Quaternion, Vector3 } from 'three';
import { getAircraftDef } from '../src/aircraft';
import { carrierToAirfieldDef, createCarrierState } from '../src/carrier';
import { createFirefightingState } from '../src/firefighting';
import { getAirspeedTapeStep, getAltitudeTapeStep } from '../src/gauges';
import { computeIlsGuidance } from '../src/hud';
import {
  chartToWorld,
  clampChartViewport,
  hitTestChartLandmark,
  MAP_CHART_DEFAULT_HALF_SPAN_M,
  MAP_CHART_ROWS_PER_STEP,
  renderChartTerrainBitmap,
  renderChartTerrainRows,
  resolveLiveLandmarkEntries,
  worldToChart,
  zoomChartAtPoint,
} from '../src/mapChart';
import {
  computeBearingDeg,
  distPointToSegmentSq,
  formatHeadingDeg,
  normalizeDeg,
  segmentIntersectsBox,
  smoothstep,
  wrapAngleRad,
  wrapCoord,
} from '../src/math';
import { CACHE_GRID, CACHE_ROWS_PER_STEP, renderMinimapTerrainRows, worldToMinimap } from '../src/minimap';
import { createInitialState } from '../src/physics';
const GEAR_HEIGHT = getAircraftDef('prop').gearHeight;
import { createRefuelState } from '../src/refuel';
import { createStormCellState } from '../src/storm';
import { AIRFIELDS, getRunwayNumber, getTowerPosition, MT_PYRE_POS, WORLD_SIZE } from '../src/terrain';
import {
  applyChaseZoom,
  applyFreeLookDrag,
  applyTowerZoom,
  computeAdaptiveShadowExtent,
  computePapiLights,
  computeTowerFov,
  createCameraLookState,
  createPoseSnapshot,
  encodeTerrainHeightByte,
  getQualityRenderConfig,
  interpolateFlightPose,
  parseGraphicsQuality,
  recenterFreeLook,
  resolveTowerCameraTarget,
  stepCameraLook,
  TERRAIN_CELL,
  TERRAIN_GRID,
  updateTerrainGrid,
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
    expect(wrapCoord(Number.NaN, 120, 400)).toBe(120);
    expect(Object.is(normalizeDeg(-0), 0)).toBe(true);
    expect(normalizeDeg(Number.NaN)).toBe(0);
    expect(formatHeadingDeg(-0.2)).toBe('360');
    expect(formatHeadingDeg(Number.NaN)).toBe('360');
    expect(distPointToSegmentSq(3, 4, 0, 0, 0, 0, 10, 0, 0)).toBeCloseTo(16, 6);
    expect(segmentIntersectsBox(-10, 5, 0, 10, 5, 0, -2, 2, 0, 10, -2, 2)).not.toBeNull();
    expect(segmentIntersectsBox(-10, 15, 0, 10, 15, 0, -2, 2, 0, 10, -2, 2)).toBeNull();
    expect(segmentIntersectsBox(0, 5, 0, 0, 5, 0, 4, -4, 0, 10, -2, 2)).toBeNull();
    expect(segmentIntersectsBox(Number.NaN, 5, 0, 10, 5, 0, -2, 2, 0, 10, -2, 2)).toBeNull();

    // smoothstep guards NaN, Infinity, inverted edges, and degenerate equal edges
    expect(smoothstep(0, 10, Number.NaN)).toBe(0);
    expect(smoothstep(0, 10, Number.POSITIVE_INFINITY)).toBe(1);
    expect(smoothstep(0, 10, Number.NEGATIVE_INFINITY)).toBe(0);
    expect(smoothstep(10, 0, 2)).toBeGreaterThan(0.8);
    expect(smoothstep(10, 0, Number.POSITIVE_INFINITY)).toBe(0);
    expect(smoothstep(5, 5, 4.9)).toBe(0);
    expect(smoothstep(5, 5, 5)).toBe(1);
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
    jetState.position.set(
      0,
      VLY.elevation + getAircraftDef('jet').gearHeight + 1000 * Math.tan((3 * Math.PI) / 180),
      1460,
    );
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

    // NaN aircraft state disables ILS cleanly without propagating non-finite offsets
    state.position.set(Number.NaN, 150, 1200);
    const nanIls = computeIlsGuidance(state, VLY);
    expect(nanIls.visible).toBe(false);
    expect(Number.isFinite(nanIls.locPx)).toBe(true);
    expect(Number.isFinite(nanIls.gsPx)).toBe(true);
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

    expect(getQualityRenderConfig('simple', 2).pixelRatio).toBe(1);
    expect(getQualityRenderConfig('advanced', 3).pixelRatio).toBe(2);
    expect(parseGraphicsQuality('advanced')).toBe('advanced');
    expect(parseGraphicsQuality('simple')).toBe('simple');
    expect(parseGraphicsQuality('ultra')).toBe('simple');
    expect(parseGraphicsQuality(null)).toBe('simple');

    expect(computeAdaptiveShadowExtent(0)).toBe(125);
    expect(computeAdaptiveShadowExtent(-5)).toBe(125);
    expect(computeAdaptiveShadowExtent(NaN)).toBe(125);
    expect(computeAdaptiveShadowExtent(75)).toBe(190);
    expect(computeAdaptiveShadowExtent(160)).toBe(280);
    expect(computeAdaptiveShadowExtent(260)).toBe(360);
    expect(computeAdaptiveShadowExtent(500)).toBe(420);

    expect(encodeTerrainHeightByte(-12)).toBe(0);
    expect(encodeTerrainHeightByte(-30)).toBe(0);
    expect(encodeTerrainHeightByte(NaN)).toBe(0);
    expect(encodeTerrainHeightByte(0)).toBe(191);
    expect(encodeTerrainHeightByte(4)).toBe(255);
    expect(encodeTerrainHeightByte(25)).toBe(255);
  });

  test('shifts terrain grid incrementally to match full rebuild and chunks minimap terrain rows', () => {
    const geom = new PlaneGeometry(WORLD_SIZE, WORLD_SIZE, TERRAIN_GRID - 1, TERRAIN_GRID - 1);
    geom.rotateX(-Math.PI / 2);
    const pos = geom.attributes.position;
    const localXZ = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      localXZ[i * 2] = pos.getX(i);
      localXZ[i * 2 + 1] = pos.getZ(i);
    }
    geom.dispose();

    const makeBuffers = () => ({
      heights: new Float32Array(pos.count),
      colors: new Float32Array(pos.count * 3),
      normals: new Float32Array(pos.count * 3),
      heightBytes: new Uint8Array(pos.count),
    });
    const inc = makeBuffers();
    const ref = makeBuffers();
    const tmpColor = new Color();

    updateTerrainGrid(
      inc.heights,
      inc.colors,
      inc.normals,
      localXZ,
      TERRAIN_GRID,
      TERRAIN_CELL,
      TERRAIN_GRID,
      TERRAIN_GRID,
      0,
      0,
      tmpColor,
      inc.heightBytes,
    );
    const steps: readonly [number, number][] = [
      [1, 0],
      [2, -1],
      [-1, 2],
      [-3, -2],
    ];
    let ax = 0;
    let az = 0;
    for (const [dx, dz] of steps) {
      ax += dx * TERRAIN_CELL;
      az += dz * TERRAIN_CELL;
      updateTerrainGrid(
        inc.heights,
        inc.colors,
        inc.normals,
        localXZ,
        TERRAIN_GRID,
        TERRAIN_CELL,
        dx,
        dz,
        ax,
        az,
        tmpColor,
        inc.heightBytes,
      );
    }
    updateTerrainGrid(
      ref.heights,
      ref.colors,
      ref.normals,
      localXZ,
      TERRAIN_GRID,
      TERRAIN_CELL,
      TERRAIN_GRID,
      TERRAIN_GRID,
      ax,
      az,
      tmpColor,
      ref.heightBytes,
    );

    let maxHeightDiff = 0;
    let maxColorDiff = 0;
    let maxNormalDiff = 0;
    let maxByteDiff = 0;
    for (let i = 0; i < pos.count; i++) {
      maxHeightDiff = Math.max(maxHeightDiff, Math.abs(inc.heights[i] - ref.heights[i]));
      maxByteDiff = Math.max(maxByteDiff, Math.abs(inc.heightBytes[i] - ref.heightBytes[i]));
      for (let k = 0; k < 3; k++) {
        maxColorDiff = Math.max(maxColorDiff, Math.abs(inc.colors[i * 3 + k] - ref.colors[i * 3 + k]));
        maxNormalDiff = Math.max(maxNormalDiff, Math.abs(inc.normals[i * 3 + k] - ref.normals[i * 3 + k]));
      }
    }
    expect(maxHeightDiff).toBeLessThan(2e-4);
    expect(maxColorDiff).toBeLessThan(1e-5);
    expect(maxNormalDiff).toBeLessThan(1e-5);
    expect(maxByteDiff).toBeLessThanOrEqual(1);

    const fullPixels = new Uint8ClampedArray(CACHE_GRID * CACHE_GRID * 4);
    const chunkedPixels = new Uint8ClampedArray(CACHE_GRID * CACHE_GRID * 4);
    renderMinimapTerrainRows(fullPixels, CACHE_GRID, 350, -420, 5556, 0, CACHE_GRID);
    for (let row = 0; row < CACHE_GRID; row += CACHE_ROWS_PER_STEP) {
      renderMinimapTerrainRows(chunkedPixels, CACHE_GRID, 350, -420, 5556, row, row + CACHE_ROWS_PER_STEP);
    }
    expect(chunkedPixels).toEqual(fullPixels);
  });

  test('interpolates flight pose across sub-ticks and wraps heading across 359 to 1 deg', () => {
    const prevState = createInitialState(VLY, 'jet');
    prevState.position.set(0, 100, 0);
    prevState.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), (1 * Math.PI) / 180);
    prevState.headingDeg = 359;
    prevState.pitchDeg = -4;
    prevState.rollDeg = -10;
    prevState.altitudeFeet = 328;
    prevState.aglFeet = 200;
    const prev = createPoseSnapshot(prevState);

    const curr = createInitialState(VLY, 'jet');
    curr.position.set(100, 200, -50);
    curr.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), (-1 * Math.PI) / 180);
    curr.headingDeg = 1;
    curr.pitchDeg = 6;
    curr.rollDeg = 10;
    curr.altitudeFeet = 656;
    curr.aglFeet = 500;

    const out = createInitialState(VLY, 'jet');
    const outPosRef = out.position;
    const outQuatRef = out.quaternion;

    interpolateFlightPose(prev, curr, 0, out);
    expect(out.position).toBe(outPosRef);
    expect(out.quaternion).toBe(outQuatRef);
    expect(out.position.x).toBeCloseTo(0, 5);
    expect(out.headingDeg).toBeCloseTo(359, 5);
    expect(out.pitchDeg).toBeCloseTo(-4, 5);

    interpolateFlightPose(prev, curr, 0.5, out);
    expect(out.position.x).toBeCloseTo(50, 5);
    expect(out.position.y).toBeCloseTo(150, 5);
    expect(out.position.z).toBeCloseTo(-25, 5);
    expect(out.headingDeg).toBeCloseTo(0, 5);
    expect(out.pitchDeg).toBeCloseTo(1, 5);
    expect(out.rollDeg).toBeCloseTo(0, 5);
    expect(out.altitudeFeet).toBeCloseTo(492, 5);
    expect(out.aglFeet).toBeCloseTo(350, 5);
    const midExpectedQuat = new Quaternion().slerpQuaternions(prev.quaternion, curr.quaternion, 0.5);
    expect(out.quaternion.w).toBeCloseTo(midExpectedQuat.w, 5);
    expect(curr.position.x).toBe(100);

    interpolateFlightPose(prev, curr, 1, out);
    expect(out.position.x).toBeCloseTo(100, 5);
    expect(out.headingDeg).toBeCloseTo(1, 5);
    expect(out.pitchDeg).toBeCloseTo(6, 5);

    // Roll wraps cleanly across the +/-180 deg inverted seam instead of unwinding through 0 deg
    prev.rollDeg = 175;
    curr.rollDeg = -175;
    interpolateFlightPose(prev, curr, 0.5, out);
    expect(Math.abs(out.rollDeg)).toBeCloseTo(180, 4);
  });

  test('projects full-world study chart coordinates, cursor zoom, landmark hits, and terrain relief', () => {
    const vp = { centerX: 0, centerZ: 0, halfSpanM: MAP_CHART_DEFAULT_HALF_SPAN_M };
    const screen = worldToChart(MT_PYRE_POS.x, MT_PYRE_POS.z, vp, 800, 600);
    const roundTrip = chartToWorld(screen.x, screen.y, vp, 800, 600);
    expect(roundTrip.x).toBeCloseTo(MT_PYRE_POS.x, 4);
    expect(roundTrip.z).toBeCloseTo(MT_PYRE_POS.z, 4);

    // Cursor-anchored zoom preserves the world coordinate beneath the anchor pixel
    const anchorBefore = chartToWorld(520, 190, vp, 800, 600);
    zoomChartAtPoint(vp, 0.55, 520, 190, 800, 600);
    const anchorAfter = chartToWorld(520, 190, vp, 800, 600);
    expect(anchorAfter.x).toBeCloseTo(anchorBefore.x, 3);
    expect(anchorAfter.z).toBeCloseTo(anchorBefore.z, 3);

    // Full atlas includes Area 52 and live carrier/tanker/storm/fire entries
    const carrier = createCarrierState();
    const refuel = createRefuelState();
    const storm = createStormCellState(true);
    const ff = createFirefightingState(true);
    const entries = resolveLiveLandmarkEntries({ carrier, refuel, storm, firefighting: ff });
    const cvn = entries.find((e) => e.id === 'cvn-71');
    expect(cvn?.x).toBeCloseTo(carrier.position.x, 3);
    expect(entries.some((e) => e.id === 'area-52')).toBe(true);
    expect(entries.some((e) => e.id === 'hangar-52')).toBe(true);
    expect(entries.some((e) => e.id === 'sub-level-4')).toBe(true);
    expect(entries.some((e) => e.id === 'offshore-rig')).toBe(true);
    expect(entries.some((e) => e.id === 'sentinel-dam')).toBe(true);
    expect(entries.some((e) => e.id === 'ridge-observatory')).toBe(true);
    expect(entries.some((e) => e.id === 'ski-gondola')).toBe(true);
    expect(entries.some((e) => e.id === 'outpost-cascade')).toBe(true);
    expect(entries.some((e) => e.id === 'texaco-1')).toBe(true);
    expect(entries.some((e) => e.id === 'storm-cell')).toBe(true);
    expect(entries.some((e) => e.id.startsWith('fire-'))).toBe(true);

    const hit = hitTestChartLandmark(
      entries,
      screen.x + 2,
      screen.y - 2,
      { centerX: 0, centerZ: 0, halfSpanM: MAP_CHART_DEFAULT_HALF_SPAN_M },
      800,
      600,
    );
    expect(hit?.id).toBe('mt-pyre');
    expect(
      hitTestChartLandmark(
        entries,
        0,
        0,
        { centerX: 0, centerZ: 0, halfSpanM: MAP_CHART_DEFAULT_HALF_SPAN_M },
        800,
        600,
      ),
    ).toBeNull();

    const clampedVp = clampChartViewport({ centerX: 99_000, centerZ: -99_000, halfSpanM: 50_000 });
    expect(clampedVp.halfSpanM).toBe(13500);
    expect(clampedVp.centerX).toBe(12500);
    expect(clampedVp.centerZ).toBe(-12500);

    // Invalid factor or zero canvas dimensions keep chart viewport finite and unchanged
    const guardedVp = { centerX: 250, centerZ: -400, halfSpanM: 3200 };
    expect(zoomChartAtPoint({ ...guardedVp }, Number.NaN, 400, 300, 800, 600)).toEqual(guardedVp);
    expect(zoomChartAtPoint({ ...guardedVp }, 0, 400, 300, 800, 600)).toEqual(guardedVp);
    expect(zoomChartAtPoint({ ...guardedVp }, 0.5, 400, 300, 0, 600)).toEqual(guardedVp);

    const size = 56;
    const pixels = new Uint8ClampedArray(size * size * 4);
    renderChartTerrainBitmap(pixels, size, 10_000);
    // Corner pixel (-10km, -10km) is deep ocean (blue > red); center VLY (0, 0) is green land (green > blue)
    expect(pixels[2]).toBeGreaterThan(pixels[0]);
    const midIdx = ((size / 2) * size + size / 2) * 4;
    expect(pixels[midIdx + 1]).toBeGreaterThan(pixels[midIdx + 2]);

    // Chunked renderChartTerrainRows matches full bitmap byte-for-byte
    const chunkedPixels = new Uint8ClampedArray(size * size * 4);
    const heights = new Float32Array(size * size);
    for (let row = 0; row < size; row += MAP_CHART_ROWS_PER_STEP) {
      renderChartTerrainRows(chunkedPixels, heights, size, 10_000, row, row + MAP_CHART_ROWS_PER_STEP);
    }
    expect(chunkedPixels).toEqual(pixels);
  });
});
