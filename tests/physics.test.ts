import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { getAircraftDef, type AircraftId } from '../src/aircraft';
import { createAmbientState, sampleWakeTurbulence } from '../src/ambient';
import { createRefuelState } from '../src/refuel';
import {
  CARRIER_DECK_Y,
  carrierLocalToWorld,
  carrierToAirfieldDef,
  computeMeatballOffset,
  createCarrierState,
  damageCarrier,
  detectCarrierWire,
  getCarrierDeckVelocity,
  getCarrierLocalCoords,
  getRelativeDeckSpeedKt,
  stepCarrier,
} from '../src/carrier';
import { createFirefightingState, resetFirefighting, WATER_TANK_CAPACITY_KG } from '../src/firefighting';
import { createFailureState, resetFailures } from '../src/failures';
import {
  BLIMP_HANGAR_SPEC,
  BRIDGE_SPEC,
  CIVILIZATION_TOWERS,
  getLandmarkCollision,
  LIGHTHOUSE_SPEC,
  SEA_ARCH_SPEC,
} from '../src/landmarks';
import {
  CITY_BUILDINGS,
  ELEVATED_HELIPADS,
  HYDRO_DAM_SPEC,
  OBSERVATORY_SPEC,
  OFFSHORE_RIG_SPEC,
  OUTER_OUTPOSTS,
  PORT_CRANES,
  POWER_PYLONS,
} from '../src/civilization';
import { wrapDeltaDeg } from '../src/math';
import {
  crashAircraft,
  createInitialState,
  getSurfaceHeight,
  stepPhysics,
  type ControlInput,
  type PhysicsEnv,
} from '../src/physics';
const GEAR_HEIGHT = getAircraftDef('prop').gearHeight;
import {
  AIRFIELDS,
  ALPINE_CREEKS,
  ALPINE_TARNS,
  AREA_52_HANGAR_52,
  AREA_52_POS,
  AREA_52_RADOME_POS,
  AREA_52_SHELTERS,
  AREA_52_TOWER_POS,
  findRunwayAt,
  findServicePadAt,
  getAirfieldAirportId,
  getAirfieldStructureCollision,
  getArea52DesertMask,
  getLocalRunwayCoords,
  getTerrainHeight,
  isInsideHangar52,
  isOnArea52Strip,
  isOnOuterIsland,
  isOnPavedSurface,
  MONOLITH_POS,
  MT_PYRE_POS,
  sampleAlpineWater,
  TOWER_LOCAL_X,
  TOWER_LOCAL_Z,
  VLY_HANGARS,
} from '../src/terrain';
import { createWeaponState } from '../src/weapons';
import {
  createStormCellState,
  CYCLONE_CENTER_X,
  CYCLONE_CENTER_Z,
  CYCLONE_EYEWALL_IN_M,
  CYCLONE_EYEWALL_OUT_M,
  sampleStormWindAndFog,
  SQUALL_FULL_RADIUS_M,
} from '../src/storm';
import { BERMUDA_CENTER, sampleLocalWind, sampleMagneticAnomaly, WEATHER_PRESETS } from '../src/weather';

const DT = 1 / 120;
const [VLY, RDG, VLY_HEAVY] = AIRFIELDS;

function neutralInput(overrides: Partial<ControlInput> = {}): ControlInput {
  return { pitch: 0, roll: 0, yaw: 0, throttle: 0, flaps: 0, brake: false, ...overrides };
}

function airborne(y = 400, vz = -54, x = 0, z = 0, aircraft: AircraftId = 'prop') {
  const state = createInitialState(VLY, aircraft);
  state.onGround = false;
  state.position.set(x, y, z);
  state.velocity.set(0, 0, vz);
  return state;
}

function stepSeconds(
  state: ReturnType<typeof createInitialState>,
  seconds: number,
  inputFn: (elapsed: number) => ControlInput,
  env?: PhysicsEnv,
): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    stepPhysics(state, inputFn(i * DT), DT, env);
  }
}

describe('terrain & runway', () => {
  test('all airfields have flat runways and accurate local runway coordinates', () => {
    for (const af of AIRFIELDS) {
      const rad = (af.headingDeg * Math.PI) / 180;
      const fwdX = Math.sin(rad);
      const fwdZ = -Math.cos(rad);
      const rightX = Math.cos(rad);
      const rightZ = Math.sin(rad);

      let allOnRunway = true;
      let maxElevDiff = 0;
      for (let along = -af.length / 2; along <= af.length / 2; along += 60) {
        for (let lat = -af.width / 2; lat <= af.width / 2; lat += 7) {
          const wx = af.cx + along * fwdX + lat * rightX;
          const wz = af.cz + along * fwdZ + lat * rightZ;
          const hitRw = findRunwayAt(wx, wz);
          if (!hitRw || getAirfieldAirportId(hitRw) !== getAirfieldAirportId(af)) allOnRunway = false;
          maxElevDiff = Math.max(maxElevDiff, Math.abs(getTerrainHeight(wx, wz) - af.elevation));
        }
      }
      expect(allOnRunway).toBe(true);
      expect(maxElevDiff).toBe(0);
      expect(findRunwayAt(af.cx + af.width * rightX, af.cz + af.width * rightZ)).toBeNull();
    }

    expect(getAirfieldAirportId(VLY_HEAVY)).toBe('VLY');
    const heavySpawn = createInitialState(VLY_HEAVY);
    expect(heavySpawn.headingDeg).toBeCloseTo(60, 2);
    expect(findRunwayAt(heavySpawn.position.x, heavySpawn.position.z)?.id).toBe('VLY-H');

    const rdgCoords = getLocalRunwayCoords(RDG.cx + 100, RDG.cz + 5, RDG);
    expect(rdgCoords.along).toBeCloseTo(100, 4);
    expect(rdgCoords.lateral).toBeCloseTo(5, 4);
    expect(findRunwayAt(0, VLY.length)).toBeNull();
  });

  test('VLY 06/24 touchdown grades as VLY and paved taxiways roll smoothly vs grass', () => {
    const heavyRad = (VLY_HEAVY.headingDeg * Math.PI) / 180;
    const hLanding = airborne(VLY_HEAVY.elevation + GEAR_HEIGHT + 1.6, 0, VLY_HEAVY.cx, VLY_HEAVY.cz);
    hLanding.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -heavyRad);
    hLanding.velocity.set(Math.sin(heavyRad) * 30, -1.0, -Math.cos(heavyRad) * 30);
    stepSeconds(hLanding, 5, () => neutralInput({ throttle: 0, flaps: 1, pitch: hLanding.onGround ? 0 : 0.14 }));
    expect(hLanding.crashed).toBe(false);
    expect(hLanding.onGround).toBe(true);
    expect(hLanding.lastTouchdown?.airfieldId).toBe('VLY');
    expect(hLanding.lastTouchdown?.onRunway).toBe(true);

    // Taxiway Alpha (x=42, z=350) is paved and rolls faster under identical throttle than grass (x=160, z=0)
    expect(isOnPavedSurface(42, 350)).toBe(true);
    expect(isOnPavedSurface(160, 0)).toBe(false);
    const pavedTaxi = createInitialState(VLY);
    pavedTaxi.position.set(42, VLY.elevation + GEAR_HEIGHT, 350);
    const grassTaxi = createInitialState(VLY);
    grassTaxi.position.set(160, getTerrainHeight(160, 0) + GEAR_HEIGHT, 0);
    stepSeconds(pavedTaxi, 3, () => neutralInput({ throttle: 0.35 }));
    stepSeconds(grassTaxi, 3, () => neutralInput({ throttle: 0.35 }));
    expect(pavedTaxi.airspeedKnots).toBeGreaterThan(grassTaxi.airspeedKnots + 2);
  });

  test('carves Mt. Pyre Caldera and unmarked flat Area 52 strip in outer archipelago', () => {
    const craterY = getTerrainHeight(MT_PYRE_POS.x, MT_PYRE_POS.z);
    const rimY = getTerrainHeight(MT_PYRE_POS.x + MT_PYRE_POS.craterRadius, MT_PYRE_POS.z);
    expect(rimY).toBeGreaterThan(380);
    expect(craterY).toBeLessThan(rimY - 180);
    expect(isOnOuterIsland(MT_PYRE_POS.x, MT_PYRE_POS.z)).toBe(true);

    expect(isOnArea52Strip(AREA_52_POS.x, AREA_52_POS.z)).toBe(true);
    expect(isOnPavedSurface(AREA_52_POS.x, AREA_52_POS.z)).toBe(true);
    expect(isOnPavedSurface(AREA_52_POS.x + 58, AREA_52_POS.z)).toBe(true);
    expect(isOnPavedSurface(AREA_52_POS.x + 116, AREA_52_POS.z - 10)).toBe(true);
    expect(findServicePadAt(AREA_52_POS.x + 116, AREA_52_POS.z - 10, false)).toBeNull();
    expect(findServicePadAt(AREA_52_POS.x + 116, AREA_52_POS.z - 10, true)).toBe('A52');
    expect(findRunwayAt(AREA_52_POS.x, AREA_52_POS.z)).toBeNull();
    expect(getTerrainHeight(AREA_52_POS.x, AREA_52_POS.z)).toBe(AREA_52_POS.elevation);
    expect(getTerrainHeight(AREA_52_POS.x + 12, AREA_52_POS.z - 350)).toBe(AREA_52_POS.elevation);
    expect(getTerrainHeight(MONOLITH_POS.x, MONOLITH_POS.z)).toBe(AREA_52_POS.elevation);
    expect(getArea52DesertMask(AREA_52_POS.x, AREA_52_POS.z)).toBe(1);
    expect(getArea52DesertMask(-5500, 3400)).toBe(0);
    expect(getTerrainHeight(-5500, 3400)).toBeCloseTo(16, 1);

    // Rolling coastal ridges (moderate peaks without sheer cliffs) and carved tarns/creeks below water surface
    let maxVlyPeak = -Infinity;
    let maxVlyNorthPeak = -Infinity;
    let maxSlopeGrad = 0;
    for (let x = -1600; x <= 1600; x += 60) {
      for (let z = -1600; z <= 1600; z += 60) {
        const h = getTerrainHeight(x, z);
        maxVlyPeak = Math.max(maxVlyPeak, h);
        if (z <= 0) maxVlyNorthPeak = Math.max(maxVlyNorthPeak, h);
        const hx = (getTerrainHeight(x + 10, z) - getTerrainHeight(x - 10, z)) / 20;
        const hz = (getTerrainHeight(x, z + 10) - getTerrainHeight(x, z - 10)) / 20;
        maxSlopeGrad = Math.max(maxSlopeGrad, Math.hypot(hx, hz));
      }
    }
    expect(maxVlyPeak).toBeGreaterThan(270);
    expect(maxVlyPeak).toBeLessThan(360);
    expect(maxVlyNorthPeak).toBeLessThan(280);
    expect(maxSlopeGrad).toBeLessThan(1.4);

    for (const tarn of ALPINE_TARNS) {
      expect(sampleAlpineWater(tarn.cx, tarn.cz)).toBe(tarn.waterY);
      expect(getTerrainHeight(tarn.cx, tarn.cz)).toBeLessThan(tarn.waterY - 2);
    }
    for (const creek of ALPINE_CREEKS) {
      for (const [cx, cz, wy] of creek.points) {
        expect(sampleAlpineWater(cx, cz)).not.toBeNull();
        expect(getTerrainHeight(cx, cz)).toBeLessThan(wy);
      }
    }

    // Bridge tunnel approaches & recessed bore pockets clear deckY cleanly on both Valley & Ridge sides
    for (const along of [-462, -448, -434, 366, 382, 398]) {
      const bx = BRIDGE_SPEC.midX + BRIDGE_SPEC.dirX * along;
      const bz = BRIDGE_SPEC.midZ + BRIDGE_SPEC.dirZ * along;
      expect(getTerrainHeight(bx, bz)).toBeLessThan(BRIDGE_SPEC.deckY - 1.0);
    }
  });
});

describe('prop flight physics', () => {
  test('spawns aligned on VLY (36) and RDG (09) and accelerates along runway', () => {
    const vlyState = createInitialState(VLY);
    expect(vlyState.onGround).toBe(true);
    expect(vlyState.crashed).toBe(false);
    expect(vlyState.airspeedKnots).toBeCloseTo(0, 3);
    expect(vlyState.headingDeg).toBeCloseTo(0, 3);
    expect(vlyState.aglFeet).toBeCloseTo(0, 3);
    expect(vlyState.position.y).toBeCloseTo(VLY.elevation + GEAR_HEIGHT, 4);

    const rdgState = createInitialState(RDG);
    expect(rdgState.onGround).toBe(true);
    expect(rdgState.headingDeg).toBeCloseTo(90, 3);
    expect(rdgState.position.y).toBeCloseTo(RDG.elevation + GEAR_HEIGHT, 4);
    expect(findRunwayAt(rdgState.position.x, rdgState.position.z)?.id).toBe('RDG');

    const startX = rdgState.position.x;
    stepSeconds(rdgState, 4, () => neutralInput({ throttle: 0.9 }));
    expect(rdgState.crashed).toBe(false);
    expect(rdgState.position.x).toBeGreaterThan(startX + 20);
    expect(Math.abs(rdgState.position.z - RDG.cz)).toBeLessThan(1.5);
  });

  test('full-throttle takeoff climbs cleanly and cruise stays stable', () => {
    const takeoff = createInitialState();
    stepSeconds(takeoff, 22, () =>
      neutralInput({
        throttle: 1,
        flaps: 0.5,
        pitch: takeoff.airspeedKnots > 54 && takeoff.pitchDeg < 9 ? 0.6 : 0,
      }),
    );
    expect(takeoff.crashed).toBe(false);
    expect(takeoff.onGround).toBe(false);
    expect(takeoff.airspeedKnots).toBeGreaterThan(60);
    expect(takeoff.aglFeet).toBeGreaterThan(80);
    expect(takeoff.vsiFpm).toBeGreaterThan(200);

    const cruise = airborne(300, -54);
    stepSeconds(cruise, 10, () => neutralInput({ throttle: 0.62 }));
    expect(cruise.crashed).toBe(false);
    expect(cruise.stalling).toBe(false);
    expect(cruise.airspeedKnots).toBeGreaterThan(90);
    expect(cruise.airspeedKnots).toBeLessThan(130);
    expect(Math.abs(cruise.rollDeg)).toBeLessThan(2);
    expect(Math.abs(cruise.pitchDeg)).toBeLessThan(15);
  });

  test('stalls at high pitch/low speed, recovers nose-down, and resists spiral divergence', () => {
    const stall = airborne(600, -35);
    let sawStall = false;
    stepSeconds(stall, 6, () => {
      if (stall.stalling) sawStall = true;
      return neutralInput({ throttle: 0.05, pitch: 1 });
    });
    expect(sawStall).toBe(true);
    stepSeconds(stall, 5, (t) => neutralInput({ throttle: 1, pitch: t < 1.5 ? -0.8 : 0 }));
    expect(stall.stalling).toBe(false);
    expect(stall.airspeedKnots).toBeGreaterThan(60);

    const turn = airborne(400, -54);
    stepSeconds(turn, 0.8, () => neutralInput({ throttle: 0.65, roll: 0.8 }));
    stepSeconds(turn, 0.7, () => neutralInput({ throttle: 0.65 }));
    const settledBank = turn.rollDeg;
    expect(settledBank).toBeGreaterThan(18);
    expect(turn.headingDeg).toBeGreaterThan(1);
    expect(turn.headingDeg).toBeLessThan(180);

    stepSeconds(turn, 4, () => neutralInput({ throttle: 0.65 }));
    expect(turn.rollDeg).toBeLessThan(settledBank);
    expect(turn.rollDeg).toBeGreaterThan(0);
    expect(turn.headingDeg).toBeGreaterThan(15);
  });

  test('touchdown grades centered vs off-runway and steep dives or ocean taxi crash', () => {
    const centered = airborne(VLY.elevation + GEAR_HEIGHT + 2, -30, 0, 480);
    centered.velocity.y = -1.0;
    stepSeconds(centered, 5, () => neutralInput({ throttle: 0, flaps: 1, pitch: centered.onGround ? 0 : 0.14 }));

    const offRunway = airborne(VLY.elevation + GEAR_HEIGHT + 1.5, -30, 70, 200);
    offRunway.velocity.y = -1.5;
    stepSeconds(offRunway, 5, () => neutralInput({ throttle: 0, flaps: 1, pitch: offRunway.onGround ? 0 : 0.1 }));

    expect(centered.onGround).toBe(true);
    expect(centered.lastTouchdown?.airfieldId).toBe('VLY');
    expect(centered.lastTouchdown?.onRunway).toBe(true);
    expect(centered.lastTouchdown!.score).toBeGreaterThanOrEqual(80);
    expect(offRunway.lastTouchdown?.grade).toBe('OFF-RUNWAY');
    expect(centered.lastTouchdown!.score).toBeGreaterThan(offRunway.lastTouchdown!.score);

    const crash = airborne(VLY.elevation + GEAR_HEIGHT + 5, -45, 0, 200);
    crash.velocity.y = -18;
    stepSeconds(crash, 1, () => neutralInput());
    expect(crash.crashed).toBe(true);
    expect(crash.lastTouchdown).toBeNull();

    let shoreZ = -1400;
    while (getTerrainHeight(0, shoreZ - 5) > 0 && shoreZ > -2200) shoreZ -= 5;
    const waterTaxi = createInitialState();
    waterTaxi.position.set(0, getTerrainHeight(0, shoreZ) + GEAR_HEIGHT, shoreZ);
    waterTaxi.velocity.set(0, 0, -14);
    stepSeconds(waterTaxi, 3, () => neutralInput({ throttle: 0.4 }));
    expect(waterTaxi.crashed).toBe(true);
    expect(waterTaxi.velocity.length()).toBe(0);
  });

  test('wind drift, ground effect, trim climb, and attitude crash guards', () => {
    const windy = airborne(400, -50);
    stepSeconds(windy, 4, () => neutralInput({ throttle: 0.65 }), { wind: new Vector3(8, 0, 0) });
    expect(windy.position.x).toBeGreaterThan(5);
    expect(Math.abs(windy.airspeedKnots - windy.groundspeedKnots)).toBeGreaterThan(0.5);

    const low = airborne(VLY.elevation + GEAR_HEIGHT + 2, -34);
    const high = airborne(VLY.elevation + GEAR_HEIGHT + 120, -34);
    stepSeconds(low, 1, () => neutralInput({ throttle: 0.2, flaps: 1 }));
    stepSeconds(high, 1, () => neutralInput({ throttle: 0.2, flaps: 1 }));
    expect(low.vsiFpm).toBeGreaterThan(high.vsiFpm);

    const neutralTrim = airborne(400, -52);
    const upTrim = airborne(400, -52);
    stepSeconds(neutralTrim, 4, () => neutralInput({ throttle: 0.65, trim: 0 }));
    stepSeconds(upTrim, 4, () => neutralInput({ throttle: 0.65, trim: 0.6 }));
    expect(upTrim.pitchDeg).toBeGreaterThan(neutralTrim.pitchDeg + 1);
    expect(upTrim.position.y).toBeGreaterThan(neutralTrim.position.y + 5);

    const bankedLanding = airborne(VLY.elevation + GEAR_HEIGHT + 1.5, -32, 0, 300);
    bankedLanding.velocity.y = -1.2;
    bankedLanding.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), (-10 * Math.PI) / 180);
    stepSeconds(bankedLanding, 4, () => neutralInput({ throttle: 0, flaps: 1 }));
    expect(bankedLanding.crashed).toBe(false);
    expect(Math.abs(bankedLanding.rollDeg)).toBeLessThan(2);

    // Stationary with brake held does not creep; crash clears stalling flag
    const brakedIdle = createInitialState(VLY, 'prop');
    stepSeconds(brakedIdle, 2, () => neutralInput({ brake: true, throttle: 0 }));
    expect(brakedIdle.groundspeedKnots).toBeLessThan(0.05);
    brakedIdle.onGround = false;
    brakedIdle.stalling = true;
    crashAircraft(brakedIdle, brakedIdle.position.y, 'STALL TEST');
    expect(brakedIdle.stalling).toBe(false);

    const invertedOnGround = createInitialState(VLY);
    invertedOnGround.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), Math.PI);
    stepPhysics(invertedOnGround, neutralInput(), DT);
    expect(invertedOnGround.crashed).toBe(true);
    expect(invertedOnGround.lastTouchdown).toBeNull();
  });
});

describe('jet fighter physics', () => {
  const JET_GEAR_HEIGHT = getAircraftDef('jet').gearHeight;

  test('launches under afterburner, breaks Mach 1 only on AB, enforces G-limit, and lands cleanly', () => {
    const launch = createInitialState(VLY, 'jet');
    expect(launch.position.y).toBeCloseTo(VLY.elevation + JET_GEAR_HEIGHT, 4);
    stepSeconds(launch, 12, () =>
      neutralInput({
        throttle: 1,
        flaps: 0.5,
        pitch: launch.airspeedKnots > 130 && launch.pitchDeg < 14 ? 0.65 : 0,
      }),
    );
    expect(launch.crashed).toBe(false);
    expect(launch.onGround).toBe(false);
    expect(launch.afterburner).toBe(true);
    expect(launch.airspeedKnots).toBeGreaterThan(220);

    const dry = airborne(1000, -250, 0, 0, 'jet');
    stepSeconds(dry, 25, () => neutralInput({ throttle: 0.8 }));
    expect(dry.afterburner).toBe(false);
    expect(dry.mach).toBeLessThan(0.95);

    const ab = airborne(1000, -250, 0, 0, 'jet');
    stepSeconds(ab, 25, () => neutralInput({ throttle: 1.0 }));
    expect(ab.afterburner).toBe(true);
    expect(ab.mach).toBeGreaterThan(1.0);

    const pull = airborne(1500, -285, 0, 0, 'jet');
    let maxG = 0;
    let sawStall = false;
    stepSeconds(pull, 3, () => {
      if (pull.gForce > maxG) maxG = pull.gForce;
      if (pull.stalling) sawStall = true;
      return neutralInput({ throttle: 0.9, pitch: 1 });
    });
    expect(maxG).toBeGreaterThan(6.5);
    expect(maxG).toBeLessThan(10.5);
    expect(sawStall).toBe(false);

    const clean = airborne(1000, -230, 0, 0, 'jet');
    const braked = airborne(1000, -230, 0, 0, 'jet');
    stepSeconds(clean, 5, () => neutralInput({ throttle: 0, brake: false }));
    stepSeconds(braked, 5, () => neutralInput({ throttle: 0, brake: true }));
    expect(braked.airbrake).toBe(true);
    expect(braked.airspeedKnots).toBeLessThan(clean.airspeedKnots - 45);

    const landing = airborne(VLY.elevation + JET_GEAR_HEIGHT + 2.2, -65, 0, 480, 'jet');
    landing.velocity.y = -1.2;
    stepSeconds(landing, 14, () =>
      neutralInput({
        throttle: 0,
        flaps: 1,
        brake: landing.onGround,
        pitch: landing.onGround ? 0 : landing.pitchDeg < 7 ? 0.35 : 0,
      }),
    );
    expect(landing.onGround).toBe(true);
    expect(landing.crashed).toBe(false);
    expect(landing.lastTouchdown?.airfieldId).toBe('VLY');
    expect(landing.lastTouchdown!.score).toBeGreaterThanOrEqual(75);
  });
});

describe('weather thermals & CVN-71 carrier ops', () => {
  test('hawk-marked thermal columns generate upward lift and boost Skyhawk climb', () => {
    const ambient = createAmbientState();
    const hawkFlock = ambient.flocks.find((f) => f.kind === 'hawk')!;
    const thermals = WEATHER_PRESETS[3];
    const windOut = new Vector3();

    expect(
      sampleLocalWind(thermals, 5, new Vector3(hawkFlock.center.x, 300, hawkFlock.center.z), ambient, windOut),
    ).toBeGreaterThan(0.8);
    expect(windOut.y).toBeGreaterThan(3.5);
    expect(sampleLocalWind(thermals, 5, new Vector3(-3000, 300, 3000), ambient, windOut)).toBe(0);
    expect(windOut.y).toBe(0);

    const calmPlane = airborne(320, -45, hawkFlock.center.x, hawkFlock.center.z);
    const thermalPlane = airborne(320, -45, hawkFlock.center.x, hawkFlock.center.z);
    const input = neutralInput({ throttle: 0.2 });
    const calmWind = new Vector3();
    for (let i = 0; i < 180; i++) {
      stepPhysics(calmPlane, input, DT, { wind: calmWind });
      sampleLocalWind(thermals, i * DT, thermalPlane.position, ambient, windOut);
      stepPhysics(thermalPlane, input, DT, { wind: windOut });
    }
    expect(thermalPlane.position.y).toBeGreaterThan(calmPlane.position.y + 2.5);
  });

  test('CVN-71 cruises deep water, catches wires/bolters, advects/catapults, and guides meatball', () => {
    const carrier = createCarrierState();
    const ships = createWeaponState('jet').targets.filter((t) => t.kind === 'barge' || t.kind === 'frigate');
    let maxTerrainH = -Infinity;
    let minShipSep = Infinity;
    for (let i = 0; i < 360; i++) {
      stepCarrier(carrier, 1.0);
      maxTerrainH = Math.max(maxTerrainH, getTerrainHeight(carrier.position.x, carrier.position.z));
      for (const s of ships) {
        minShipSep = Math.min(minShipSep, Math.hypot(carrier.position.x - s.centerX, carrier.position.z - s.centerZ));
      }
    }
    expect(maxTerrainH).toBeLessThan(-5);
    expect(minShipSep).toBeGreaterThan(280);

    const jetDef = getAircraftDef('jet');
    const sinH = Math.sin(carrier.headingRad);
    const cosH = Math.cos(carrier.headingRad);
    const trap = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    trap.onGround = false;
    trap.position.set(
      carrier.position.x - 62 * sinH,
      CARRIER_DECK_Y + jetDef.gearHeight + 0.04,
      carrier.position.z + 62 * cosH,
    );
    trap.velocity.set(sinH * 65, -3.5, -cosH * 65);

    const idle = neutralInput();
    for (let i = 0; i < 10 && !trap.onGround; i++) stepPhysics(trap, idle, 1 / 60, { carrier });
    expect(trap.onCarrier).toBe(true);
    expect(trap.arrestingWire).toBe(3);
    expect(trap.lastTouchdown?.grade).toBe('WIRE 3');

    for (let i = 0; i < 360; i++) {
      stepCarrier(carrier, DT);
      stepPhysics(trap, idle, DT, { carrier });
    }
    expect(trap.onCarrier).toBe(true);
    expect(trap.arrestingWire).toBeNull();
    expect(Math.hypot(trap.velocity.x - carrier.velocity.x, trap.velocity.z - carrier.velocity.z)).toBeLessThan(2);

    expect(detectCarrierWire(-10)).toBeNull();
    const bolter = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    bolter.onGround = false;
    bolter.position.set(
      carrier.position.x + 10 * sinH,
      CARRIER_DECK_Y + jetDef.gearHeight + 0.04,
      carrier.position.z - 10 * cosH,
    );
    bolter.velocity.set(sinH * 65, -3.5, -cosH * 65);
    for (let i = 0; i < 10 && !bolter.onGround; i++) stepPhysics(bolter, idle, 1 / 60, { carrier });
    expect(bolter.lastTouchdown?.grade).toBe('BOLTER');

    // Deck advection + deck rotational velocity + catapult launch & clearing
    const cat = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    cat.position.y = CARRIER_DECK_Y + jetDef.gearHeight;
    getCarrierDeckVelocity(cat.position.x, cat.position.z, carrier, cat.velocity);
    cat.onCarrier = true;
    expect(getRelativeDeckSpeedKt(cat, carrier)).toBeLessThan(0.2);

    const offsetCraft = { onCarrier: true, position: new Vector3(), velocity: new Vector3(), groundspeedKnots: 25 };
    carrierLocalToWorld(-100, CARRIER_DECK_Y + jetDef.gearHeight, 12, carrier, offsetCraft.position);
    getCarrierDeckVelocity(offsetCraft.position.x, offsetCraft.position.z, carrier, offsetCraft.velocity);
    expect(getRelativeDeckSpeedKt(offsetCraft, carrier)).toBeLessThan(0.05);

    const startPos = cat.position.clone();
    stepSeconds(cat, 1, () => neutralInput({ brake: true }), { carrier });
    expect(cat.position.distanceTo(startPos)).toBeGreaterThan(4);

    stepPhysics(cat, neutralInput({ throttle: 1, flaps: 1, brake: true }), DT, { carrier });
    expect(cat.catapultArmed).toBe(true);
    for (let i = 0; i < 360; i++) {
      stepCarrier(carrier, DT);
      stepPhysics(cat, neutralInput({ pitch: 0.2, throttle: 1, flaps: 1 }), DT, { carrier });
    }
    expect(cat.crashed).toBe(false);
    expect(cat.onGround).toBe(false);
    expect(cat.onCarrier).toBe(false);
    expect(cat.catapultArmed).toBe(false);
    expect(cat.airspeedKnots).toBeGreaterThan(150);

    // Optical meatball
    const along = -58 - 1000;
    const bx = carrier.position.x + along * Math.sin(carrier.headingRad);
    const bz = carrier.position.z - along * Math.cos(carrier.headingRad);
    const idealAlt = CARRIER_DECK_Y + jetDef.gearHeight + Math.tan((3.5 * Math.PI) / 180) * 1000;
    expect(Math.abs(computeMeatballOffset(bx, idealAlt, bz, jetDef.gearHeight, carrier).errorNorm)).toBeLessThan(0.05);
    expect(computeMeatballOffset(bx, idealAlt + 40, bz, jetDef.gearHeight, carrier).errorNorm).toBeGreaterThan(0.8);
    expect(computeMeatballOffset(bx, idealAlt - 30, bz, jetDef.gearHeight, carrier).errorNorm).toBeLessThan(-0.7);
    const local = getCarrierLocalCoords(bx, bz, carrier);
    expect(local.along).toBeCloseTo(along, 1);
  });

  test('crashes properly into CVN-71 hull, deck edge, island, and sinks cleanly', () => {
    const jetDef = getAircraftDef('jet');
    const carrier = createCarrierState();
    const sinH = Math.sin(carrier.headingRad);
    const cosH = Math.cos(carrier.headingRad);

    for (const { local, vel, dur, throttle, ground, yaw } of [
      {
        local: [-145, 10, 0],
        vel: [sinH * 140, 0, -cosH * 140],
        dur: 0.5,
        throttle: 0.7,
        ground: false,
        yaw: -carrier.headingRad,
      },
      {
        local: [-140, CARRIER_DECK_Y + jetDef.gearHeight - 0.9, 0],
        vel: [sinH * 90, 0, -cosH * 90],
        dur: 0.4,
        throttle: 0.6,
        ground: false,
        yaw: -carrier.headingRad,
      },
      {
        local: [-45, 26, 19.5],
        vel: [sinH * 120, 0, -cosH * 120],
        dur: 0.4,
        throttle: 0.6,
        ground: false,
        yaw: -carrier.headingRad,
      },
      {
        local: [-40, CARRIER_DECK_Y + jetDef.gearHeight, 18.5],
        vel: [sinH * 28, 0, -cosH * 28],
        dur: 1.0,
        throttle: 0.5,
        ground: true,
        yaw: -carrier.headingRad,
      },
    ] as const) {
      const craft = ground
        ? createInitialState(carrierToAirfieldDef(carrier), jetDef)
        : airborne(local[1], 0, 0, 0, 'jet');
      craft.onCarrier = ground;
      craft.onGround = ground;
      carrierLocalToWorld(local[0], local[1], local[2], carrier, craft.position);
      craft.velocity.set(vel[0], vel[1], vel[2]);
      craft.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), yaw);
      stepSeconds(craft, dur, () => neutralInput({ throttle }), { carrier });
      expect(craft.crashed).toBe(true);
      expect(craft.crashReason).toBe('CRASHED INTO CVN-71');
      if (!ground) expect(craft.onCarrier).toBe(false);
    }

    // 4b. Deck-crashed wreck advects with carrier and drops into sea if carrier sinks
    const deckWreck = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    deckWreck.onCarrier = true;
    deckWreck.onGround = true;
    carrierLocalToWorld(-40, CARRIER_DECK_Y + jetDef.gearHeight, 18.5, carrier, deckWreck.position);
    deckWreck.velocity.set(sinH * 28, 0, -cosH * 28);
    deckWreck.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -carrier.headingRad);
    stepSeconds(deckWreck, 0.5, () => neutralInput(), { carrier });
    expect(deckWreck.crashed).toBe(true);
    expect(deckWreck.onCarrier).toBe(true);
    const posBeforeMove = deckWreck.position.clone();
    for (let i = 0; i < 60; i++) {
      stepCarrier(carrier, DT);
      stepPhysics(deckWreck, neutralInput(), DT, { carrier });
    }
    expect(deckWreck.position.distanceTo(posBeforeMove)).toBeGreaterThan(0.5);
    damageCarrier(carrier, 3);
    const nonDeckWreck = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    nonDeckWreck.position.y = CARRIER_DECK_Y + 40;
    nonDeckWreck.crashed = true;
    nonDeckWreck.onCarrier = false;
    const nonDeckStart = nonDeckWreck.position.clone();
    stepSeconds(nonDeckWreck, 0.5, () => neutralInput(), { carrier });
    expect(nonDeckWreck.position.distanceTo(nonDeckStart)).toBeLessThan(1e-6);
    stepSeconds(deckWreck, 4.0, () => neutralInput(), { carrier });
    expect(deckWreck.onCarrier).toBe(false);
    expect(deckWreck.position.y).toBeLessThan(CARRIER_DECK_Y - 1);

    // Repair fresh carrier before remaining checks
    const sinkTestCarrier = createCarrierState();
    // 5. Midair shootdown falls under gravity until ocean impact
    const downed = airborne(180, -80, 0, -1800, 'jet');
    crashAircraft(downed, downed.position.y, 'SHOT DOWN BY CVN-71', true);
    expect(downed.crashed).toBe(true);
    expect(downed.onGround).toBe(false);
    stepSeconds(downed, 9.0, () => neutralInput(), { carrier: sinkTestCarrier });
    expect(downed.onGround).toBe(true);
    expect(downed.velocity.length()).toBe(0);

    // 6. Sunken carrier provides no deck surface
    damageCarrier(sinkTestCarrier, 3);
    expect(sinkTestCarrier.sunk).toBe(true);
    expect(
      getSurfaceHeight(
        sinkTestCarrier.position.x,
        sinkTestCarrier.position.z,
        CARRIER_DECK_Y + 2,
        false,
        sinkTestCarrier,
      ),
    ).toBe(0);
  });

  test('crashes properly into VLY watch tower, cab/beacon, hangar, and rotated RDG building while clearing flyovers', () => {
    const towerWorldX = VLY.cx + TOWER_LOCAL_X;
    const towerWorldZ = VLY.cz + TOWER_LOCAL_Z;

    for (const c of [
      {
        y: VLY.elevation + 14,
        x: towerWorldX,
        z: towerWorldZ + 55,
        vx: 0,
        vz: -140,
        ac: 'jet' as const,
        dur: 0.5,
        thr: 0.7,
        ground: false,
        yaw: 0,
        reason: 'CRASHED INTO WATCH TOWER',
      },
      {
        y: VLY.elevation + 24.5,
        x: towerWorldX - 3,
        z: towerWorldZ + 32,
        vx: 0,
        vz: -60,
        ac: 'prop' as const,
        dur: 0.7,
        thr: 0.75,
        ground: false,
        yaw: 0,
        reason: 'CRASHED INTO WATCH TOWER',
      },
      {
        y: VLY.elevation + 27.3,
        x: towerWorldX,
        z: towerWorldZ + 38,
        vx: 0,
        vz: -100,
        ac: 'jet' as const,
        dur: 0.5,
        thr: 0.7,
        ground: false,
        yaw: 0,
        reason: 'CRASHED INTO WATCH TOWER',
      },
      {
        y: VLY.elevation + getAircraftDef('prop').gearHeight,
        x: towerWorldX,
        z: towerWorldZ + 28,
        vx: 0,
        vz: -24,
        ac: 'prop' as const,
        dur: 1.5,
        thr: 0.6,
        ground: true,
        yaw: 0,
        reason: 'CRASHED INTO WATCH TOWER',
      },
      {
        y: VLY.elevation + 5,
        x: 68,
        z: 265,
        vx: 0,
        vz: -90,
        ac: 'prop' as const,
        dur: 0.6,
        thr: 0.75,
        ground: false,
        yaw: 0,
        reason: 'CRASHED INTO HANGAR',
      },
      {
        y: RDG.elevation + 2.5,
        x: RDG.cx - 70,
        z: RDG.cz + 30,
        vx: 110,
        vz: 0,
        ac: 'jet' as const,
        dur: 0.5,
        thr: 0.65,
        ground: false,
        yaw: -Math.PI / 2,
        reason: 'CRASHED INTO AIRFIELD BUILDING',
      },
    ]) {
      const craft = c.ground ? createInitialState(VLY, c.ac) : airborne(c.y, c.vz, c.x, c.z, c.ac);
      craft.onGround = c.ground;
      if (c.ground) craft.position.set(c.x, c.y, c.z);
      craft.velocity.set(c.vx, 0, c.vz);
      if (c.yaw !== 0) craft.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), c.yaw);
      stepSeconds(craft, c.dur, () => neutralInput({ throttle: c.thr }));
      expect(craft.crashed).toBe(true);
      expect(craft.crashReason).toBe(c.reason);
    }

    const safeBuzz = airborne(55, -140, towerWorldX, towerWorldZ + 60, 'jet');
    stepSeconds(safeBuzz, 0.9, () => neutralInput({ throttle: 0.65 }));
    expect(safeBuzz.crashed).toBe(false);

    // Hollow open-bay Hangar 2 allows taxiing safely inside while crashing into side wall, back wall, roof, or terminal
    const h2 = VLY_HANGARS.find((h) => h.id === 'hangar-2')!;
    const taxiIn = createInitialState(VLY, 'prop');
    taxiIn.position.set(h2.cx - 24, VLY.elevation + GEAR_HEIGHT, h2.cz);
    taxiIn.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2);
    taxiIn.velocity.set(10, 0, 0);
    stepSeconds(taxiIn, 2.2, () => neutralInput({ throttle: 0.25 }));
    expect(taxiIn.crashed).toBe(false);
    expect(taxiIn.position.x).toBeGreaterThan(h2.cx - 8);
    expect(taxiIn.position.x).toBeLessThan(h2.cx + 10);

    // Back wall & side wall & roof collisions inside Hangar 2
    expect(
      getAirfieldStructureCollision(
        h2.cx,
        VLY.elevation + GEAR_HEIGHT,
        h2.cz,
        h2.cx + h2.width * 0.5 + 2,
        VLY.elevation + GEAR_HEIGHT,
        h2.cz,
      )?.reason,
    ).toBe('CRASHED INTO HANGAR');
    expect(
      getAirfieldStructureCollision(
        h2.cx,
        VLY.elevation + GEAR_HEIGHT,
        h2.cz,
        h2.cx,
        VLY.elevation + GEAR_HEIGHT,
        h2.cz + h2.depth * 0.5 + 2,
      )?.reason,
    ).toBe('CRASHED INTO HANGAR');
    expect(
      getAirfieldStructureCollision(
        h2.cx,
        VLY.elevation + h2.height + 1,
        h2.cz - 20,
        h2.cx,
        VLY.elevation + h2.height + 1,
        h2.cz + 5,
      )?.reason,
    ).toBe('CRASHED INTO HANGAR');

    // Passenger Terminal collision in VLY-H local space
    const termSin = Math.sin((60 * Math.PI) / 180);
    const termCos = Math.cos((60 * Math.PI) / 180);
    const termX = VLY_HEAVY.cx + 230 * termSin + 229 * termCos;
    const termZ = VLY_HEAVY.cz - 230 * termCos + 229 * termSin;
    expect(
      getAirfieldStructureCollision(termX - 60, VLY.elevation + 8, termZ - 60, termX, VLY.elevation + 8, termZ)?.reason,
    ).toBe('CRASHED INTO TERMINAL');

    // Area 52 open-bay Hangar 52 admits taxi-in while colliding with walls, HAS bunkers, tower, and radome
    const h52 = AREA_52_HANGAR_52;
    const a52Y = AREA_52_POS.elevation + GEAR_HEIGHT;
    expect(getAirfieldStructureCollision(h52.cx - 30, a52Y, h52.cz, h52.cx + 6, a52Y, h52.cz)).toBeNull();
    expect(isInsideHangar52(h52.cx + 4, a52Y, h52.cz)).toBe(true);
    expect(
      getAirfieldStructureCollision(h52.cx, a52Y, h52.cz, h52.cx + h52.width * 0.5 + 2, a52Y, h52.cz)?.reason,
    ).toBe('CRASHED INTO HANGAR 52');
    expect(
      getAirfieldStructureCollision(h52.cx, a52Y, h52.cz, h52.cx, a52Y, h52.cz + h52.depth * 0.5 + 2)?.reason,
    ).toBe('CRASHED INTO HANGAR 52');
    const has1 = AREA_52_SHELTERS[0];
    expect(getAirfieldStructureCollision(has1.cx - 30, a52Y, has1.cz, has1.cx, a52Y, has1.cz)?.reason).toBe(
      'CRASHED INTO HARDENED SHELTER',
    );
    expect(
      getAirfieldStructureCollision(
        AREA_52_TOWER_POS.x - 20,
        AREA_52_POS.elevation + 14,
        AREA_52_TOWER_POS.z,
        AREA_52_TOWER_POS.x,
        AREA_52_POS.elevation + 14,
        AREA_52_TOWER_POS.z,
      )?.reason,
    ).toBe('CRASHED INTO AREA 52 TOWER');
    expect(
      getAirfieldStructureCollision(
        AREA_52_RADOME_POS.x - 25,
        AREA_52_POS.elevation + 10,
        AREA_52_RADOME_POS.z,
        AREA_52_RADOME_POS.x,
        AREA_52_POS.elevation + 10,
        AREA_52_RADOME_POS.z,
      )?.reason,
    ).toBe('CRASHED INTO GEODESIC RADOME');

    // Collision with active airport AI aircraft and ground service vehicles when ambient is enabled
    const ambient = createAmbientState();
    const skyhawk74 = ambient.airportTraffic.find((t) => t.callsign === 'SKYHAWK 74')!;
    const groundHitCraft = createInitialState(VLY, 'prop');
    groundHitCraft.position.set(skyhawk74.position.x - 16, VLY.elevation + GEAR_HEIGHT, skyhawk74.position.z);
    groundHitCraft.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2);
    groundHitCraft.velocity.set(16, 0, 0);
    stepSeconds(groundHitCraft, 1.5, () => neutralInput({ throttle: 0.4 }), { ambient });
    expect(groundHitCraft.crashed).toBe(true);
    expect(groundHitCraft.crashReason).toContain('SKYHAWK 74');

    const fuelTruck = ambient.groundVehicles.find((v) => v.kind === 'fuel-truck')!;
    const truckHitCraft = createInitialState(VLY, 'prop');
    truckHitCraft.position.set(fuelTruck.position.x - 14, VLY.elevation + GEAR_HEIGHT, fuelTruck.position.z);
    truckHitCraft.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2);
    truckHitCraft.velocity.set(18, 0, 0);
    stepSeconds(truckHitCraft, 1.2, () => neutralInput({ throttle: 0.4 }), { ambient });
    expect(truckHitCraft.crashed).toBe(true);
    expect(truckHitCraft.crashReason).toBe('COLLIDED WITH SERVICE VEHICLE');
  });

  test('pilotless ejected aircraft ignores stick input and crashes autonomously', () => {
    const jet = airborne(180, -160, -1500, -1500, 'jet');
    jet.pilotless = true;
    jet.throttle = 0.7;
    stepSeconds(jet, 25, () => neutralInput({ pitch: 1, roll: -1, throttle: 0 }));
    expect(jet.throttle).toBeCloseTo(0.7, 5);
    expect(jet.crashed).toBe(true);
  });

  test('water bomber extra mass reduces Skyhawk climb and wildfires generate thermal updrafts', () => {
    const light = airborne(220, -48, 0, -400, 'prop');
    const heavy = airborne(220, -48, 0, -400, 'prop');
    stepSeconds(light, 2.5, () => neutralInput({ pitch: 0.2, throttle: 1 }), { extraMassKg: 0 });
    stepSeconds(heavy, 2.5, () => neutralInput({ pitch: 0.2, throttle: 1 }), {
      extraMassKg: WATER_TANK_CAPACITY_KG,
    });
    expect(light.position.y).toBeGreaterThan(heavy.position.y + 0.5);

    const ff = createFirefightingState(true);
    resetFirefighting(ff, { active: true, initialLoadFrac: 1 });
    const fire = ff.fires[0];
    const windOut = new Vector3();
    const strength = sampleLocalWind(
      WEATHER_PRESETS[0],
      0,
      new Vector3(fire.x, fire.y + 120, fire.z),
      undefined,
      windOut,
      ff,
    );
    expect(strength).toBeGreaterThan(0.5);
    expect(windOut.y).toBeGreaterThan(2.5);
  });

  test('localized storm cell generates core microburst shear, rain intensity, and fog boost while keeping presets 0..4 intact', () => {
    const storm = createStormCellState(true);
    const coreWind = new Vector3();
    const coreEnv = sampleStormWindAndFog(storm, new Vector3(storm.centerX, 180, storm.centerZ), 1.0, coreWind);
    expect(coreEnv.rainIntensity).toBeGreaterThan(0.7);
    expect(coreEnv.fogBoost).toBeGreaterThan(2.5);
    expect(coreWind.y).toBeLessThan(-2);

    const farWind = new Vector3();
    const farEnv = sampleStormWindAndFog(storm, new Vector3(storm.centerX + 4000, 180, storm.centerZ), 1.0, farWind);
    expect(farEnv.rainIntensity).toBe(0);
    expect(farEnv.fogBoost).toBe(1);
    expect(farWind.length()).toBe(0);

    // Offshore cyclone eyewall, calm eye, boundary squall, high-altitude jet stream & Bermuda anomaly
    const calmPresetStorm = createStormCellState(false);
    const eyeWind = new Vector3();
    const eyeEnv = sampleStormWindAndFog(
      calmPresetStorm,
      new Vector3(CYCLONE_CENTER_X, 400, CYCLONE_CENTER_Z),
      2.0,
      eyeWind,
    );
    expect(eyeEnv.rainIntensity).toBe(0);
    expect(eyeWind.length()).toBe(0);

    const wallR = (CYCLONE_EYEWALL_IN_M + CYCLONE_EYEWALL_OUT_M) * 0.5;
    const wallWind = new Vector3();
    const wallEnv = sampleStormWindAndFog(
      calmPresetStorm,
      new Vector3(CYCLONE_CENTER_X + wallR, 400, CYCLONE_CENTER_Z),
      2.0,
      wallWind,
    );
    expect(wallEnv.rainIntensity).toBeGreaterThan(0.7);
    expect(wallWind.length()).toBeGreaterThan(10);

    const squallWind = new Vector3();
    const squallEnv = sampleStormWindAndFog(
      calmPresetStorm,
      new Vector3(SQUALL_FULL_RADIUS_M, 400, 0),
      2.0,
      squallWind,
    );
    expect(squallEnv.rainIntensity).toBeGreaterThan(0.7);
    expect(squallEnv.fogBoost).toBeGreaterThan(2.5);

    const jetWind = new Vector3();
    sampleLocalWind(WEATHER_PRESETS[0], 1.0, new Vector3(0, 3200, 0), undefined, jetWind, undefined, calmPresetStorm);
    expect(jetWind.x).toBeGreaterThan(18);
    expect(sampleMagneticAnomaly(BERMUDA_CENTER.x, BERMUDA_CENTER.z)).toBe(1);
    expect(sampleMagneticAnomaly(0, 0)).toBe(0);
  });

  test('F-35B Lightning II performs vertical carrier liftoff, forward cruise, hover RCS control, and VTOL landings', () => {
    const vtolDef = getAircraftDef('vtol');

    // Parked F-35B on CVN-71 deck rotates and translates rigidly with the turning carrier before liftoff
    const deckCarrier = createCarrierState();
    const parked = createInitialState(carrierToAirfieldDef(deckCarrier), 'vtol');
    parked.position.y = CARRIER_DECK_Y + vtolDef.gearHeight;
    getCarrierDeckVelocity(parked.position.x, parked.position.z, deckCarrier, parked.velocity);
    parked.onCarrier = true;
    parked.nozzleDeg = 45;
    const initialCarrierHeading = deckCarrier.headingDeg;
    const parkedIdle = neutralInput({ throttle: 0, nozzleTargetDeg: 45 });
    for (let i = 0; i < 30 * 120; i++) {
      stepCarrier(deckCarrier, DT);
      stepPhysics(parked, parkedIdle, DT, { carrier: deckCarrier });
    }
    const carrierHeadingDelta = wrapDeltaDeg(initialCarrierHeading, deckCarrier.headingDeg);
    const parkedHeadingError = wrapDeltaDeg(deckCarrier.headingDeg, parked.headingDeg);
    const parkedLocal = getCarrierLocalCoords(parked.position.x, parked.position.z, deckCarrier);
    expect(Math.abs(carrierHeadingDelta)).toBeGreaterThan(15);
    expect(parked.crashed).toBe(false);
    expect(parked.onGround).toBe(true);
    expect(parked.onCarrier).toBe(true);
    expect(Math.abs(parkedHeadingError)).toBeLessThan(0.15);
    expect(parkedLocal.along).toBeCloseTo(-10, 1);
    expect(Math.abs(parkedLocal.lateral)).toBeLessThan(0.1);

    // Once lifted vertically off deck, F-35B climbs cleanly and decouples from carrier yaw rotation
    const liftoffInput = neutralInput({ throttle: 0.9, nozzleTargetDeg: 90 });
    for (let i = 0; i < 4 * 120; i++) {
      stepCarrier(deckCarrier, DT);
      stepPhysics(parked, liftoffInput, DT, { carrier: deckCarrier });
    }
    expect(parked.crashed).toBe(false);
    expect(parked.onGround).toBe(false);
    expect(parked.onCarrier).toBe(false);
    expect(parked.stalling).toBe(false);
    expect(parked.position.y).toBeGreaterThan(CARRIER_DECK_Y + vtolDef.gearHeight + 7);
    const airborneHeadingError = wrapDeltaDeg(deckCarrier.headingDeg, parked.headingDeg);
    expect(Math.abs(airborneHeadingError)).toBeGreaterThan(2);

    const carrier = createCarrierState();
    const shipAf = carrierToAirfieldDef(carrier);

    // STOVL 45° carrier launch with stick rotation climbs smoothly off deck without stalling
    const stovl = createInitialState(shipAf, 'vtol');
    stovl.position.y = CARRIER_DECK_Y + vtolDef.gearHeight;
    stovl.velocity.copy(carrier.velocity);
    stovl.onCarrier = true;
    stovl.nozzleDeg = 45;
    stepSeconds(stovl, 8.0, () => neutralInput({ throttle: 0.95, pitch: 0.45, nozzleTargetDeg: 45 }), { carrier });
    expect(stovl.crashed).toBe(false);
    expect(stovl.onCarrier).toBe(false);
    expect(stovl.position.y).toBeGreaterThan(CARRIER_DECK_Y + 25);

    // Transition from airborne hover to 0° forward flight accelerates past 300 kt
    const cruise = airborne(700, -20, 0, 1200, 'vtol');
    cruise.nozzleDeg = 90;
    stepSeconds(cruise, 14.0, () => neutralInput({ throttle: 1.0, pitch: 0.08, nozzleTargetDeg: 0 }), { carrier });
    expect(cruise.crashed).toBe(false);
    expect(cruise.nozzleDeg).toBeCloseTo(0, 1);
    expect(cruise.airspeedKnots).toBeGreaterThan(300);

    // Slow hover RCS control yields positive pitch rate even below stall speed
    const hover = airborne(220, -2, 0, -400, 'vtol');
    hover.nozzleDeg = 90;
    stepSeconds(hover, 0.5, () => neutralInput({ pitch: 0.6, throttle: 0.68, nozzleTargetDeg: 90 }));
    expect(hover.pitchDeg).toBeGreaterThan(2.5);

    // Vertical VTOL TRAP landing on CVN-71 deck (no wire required)
    const deckLand = createInitialState(shipAf, 'vtol');
    carrierLocalToWorld(15, CARRIER_DECK_Y + vtolDef.gearHeight + 2.0, 0, carrier, deckLand.position);
    deckLand.velocity.set(carrier.velocity.x, -1.6, carrier.velocity.z);
    deckLand.onGround = false;
    deckLand.onCarrier = false;
    deckLand.nozzleDeg = 90;
    stepSeconds(deckLand, 2.0, () => neutralInput({ throttle: 0.4, nozzleTargetDeg: 90 }), { carrier });
    expect(deckLand.crashed).toBe(false);
    expect(deckLand.onCarrier).toBe(true);
    expect(deckLand.lastTouchdown?.grade).toBe('VTOL TRAP');
    expect(deckLand.arrestingWire).toBeNull();

    // Vertical VTOL OK landing on Valley runway
    const rwyHover = airborne(VLY.elevation + vtolDef.gearHeight + 1.8, -1.5, VLY.cx, VLY.cz, 'vtol');
    rwyHover.velocity.set(0, -1.2, -3);
    rwyHover.nozzleDeg = 90;
    stepSeconds(rwyHover, 2.0, () => neutralInput({ throttle: 0.62, nozzleTargetDeg: 90 }));
    expect(rwyHover.crashed).toBe(false);
    expect(rwyHover.onGround).toBe(true);
    expect(rwyHover.lastTouchdown?.grade).toBe('VTOL OK');
  });

  test('emergency failures disable thrust, lock flaps, degrade hydraulics, and allow survivable belly landings', () => {
    const failures = createFailureState();

    // engineOut: full throttle accelerates zero forward speed
    resetFailures(failures, { initialFailures: { engineOut: true } });
    const deadEngine = createInitialState(VLY, 'prop');
    stepSeconds(deadEngine, 3.0, () => neutralInput({ throttle: 1.0 }), { failures });
    expect(deadEngine.airspeedKnots).toBeCloseTo(0, 2);

    // flapJam: freezes flaps at jammed setting regardless of input
    resetFailures(failures, { initialFailures: { flapJam: true }, currentFlaps: 0.4 });
    const jammedFlap = airborne(500, -52, 0, 0, 'prop');
    stepSeconds(jammedFlap, 0.5, () => neutralInput({ throttle: 0.6, flaps: 1.0 }), { failures });
    expect(jammedFlap.flaps).toBeCloseTo(0.4, 3);

    // hydraulicsDegraded: noticeably lowers roll rate vs normal flight
    const healthy = airborne(800, -160, 0, 0, 'jet');
    stepSeconds(healthy, 0.8, () => neutralInput({ throttle: 0.7, roll: 0.8 }));
    resetFailures(failures, { initialFailures: { hydraulicsDegraded: true } });
    const hydFail = airborne(800, -160, 0, 0, 'jet');
    stepSeconds(hydFail, 0.8, () => neutralInput({ throttle: 0.7, roll: 0.8 }), { failures });
    expect(Math.abs(hydFail.rollDeg)).toBeLessThan(Math.abs(healthy.rollDeg) * 0.72);

    // gearJam: survivable flared touchdown on paved runway OR parallel paved taxiway grades 'BELLY SAFE'
    resetFailures(failures, { initialFailures: { gearJam: true } });
    const jetDef = getAircraftDef('jet');
    const belly = airborne(VLY.elevation + jetDef.gearHeight + 0.35, -72, VLY.cx, VLY.cz + 180, 'jet');
    belly.velocity.set(0, -1.4, -72);
    stepSeconds(belly, 3.5, () => neutralInput({ throttle: 0, flaps: 0, pitch: 0.05 }), { failures });
    expect(belly.crashed).toBe(false);
    expect(belly.onGround).toBe(true);
    expect(belly.lastTouchdown?.grade).toBe('BELLY SAFE');
    expect(belly.airspeedKnots).toBeLessThan(125);

    const pavedBelly = airborne(VLY.elevation + jetDef.gearHeight + 0.35, -70, 42, 250, 'jet');
    pavedBelly.velocity.set(0, -1.3, -70);
    stepSeconds(pavedBelly, 2.5, () => neutralInput({ throttle: 0 }), { failures });
    expect(pavedBelly.crashed).toBe(false);
    expect(pavedBelly.lastTouchdown?.grade).toBe('BELLY SAFE');

    // gearJam: steep hard sink (> 3.8 m/s) or off-runway crash-lands
    const hardBelly = airborne(VLY.elevation + jetDef.gearHeight + 1.5, -75, VLY.cx, VLY.cz, 'jet');
    hardBelly.velocity.set(0, -5.5, -75);
    stepSeconds(hardBelly, 1.0, () => neutralInput({ throttle: 0 }), { failures });
    expect(hardBelly.crashed).toBe(true);
    expect(hardBelly.crashReason).toBe('GEAR-UP CRASH LANDING');

    // gearJam: gentle belly touchdown on CVN-71 deck survives without catching a wire
    const cvn = createCarrierState();
    const cvnAf = carrierToAirfieldDef(cvn);
    const cvnBelly = createInitialState(cvnAf, 'hornet');
    const hornetDef = getAircraftDef('hornet');
    carrierLocalToWorld(-40, CARRIER_DECK_Y + hornetDef.gearHeight + 0.35, 0, cvn, cvnBelly.position);
    cvnBelly.velocity.set(
      cvn.velocity.x + Math.sin(cvn.headingRad) * 58,
      -1.5,
      cvn.velocity.z - Math.cos(cvn.headingRad) * 58,
    );
    cvnBelly.onGround = false;
    cvnBelly.onCarrier = false;
    stepSeconds(cvnBelly, 1.5, () => neutralInput({ throttle: 0, flaps: 1 }), { carrier: cvn, failures });
    expect(cvnBelly.crashed).toBe(false);
    expect(cvnBelly.onCarrier).toBe(true);
    expect(cvnBelly.arrestingWire).toBeNull();
    expect(cvnBelly.lastTouchdown?.grade).toBe('BELLY SAFE');
  });

  test('fuel burns faster at afterburner than dry cruise, lightens aircraft, and flames out engine at zero fuel', () => {
    const dryJet = airborne(1500, -220, 0, 0, 'jet');
    const abJet = airborne(1500, -220, 0, 0, 'jet');
    stepSeconds(dryJet, 10, () => neutralInput({ throttle: 0.65 }));
    stepSeconds(abJet, 10, () => neutralInput({ throttle: 1.0 }));
    expect(dryJet.fuel).toBeLessThan(1);
    expect(dryJet.fuel).toBeGreaterThan(0.9);
    expect(abJet.fuel).toBeLessThan(dryJet.fuel - 0.04);

    // At 0 fuel, engine flames out with zero thrust/afterburner on runway or in flight
    const dryOnRunway = createInitialState(VLY, 'jet');
    dryOnRunway.fuel = 0;
    stepSeconds(dryOnRunway, 2.0, () => neutralInput({ throttle: 1.0 }));
    expect(dryOnRunway.fuel).toBe(0);
    expect(dryOnRunway.afterburner).toBe(false);
    expect(dryOnRunway.airspeedKnots).toBeCloseTo(0, 3);

    // Prop also burns fuel and glides without thrust once exhausted
    const prop = airborne(600, -48, 0, 0, 'prop');
    prop.fuel = 0.002;
    stepSeconds(prop, 2.5, () => neutralInput({ throttle: 1.0 }));
    expect(prop.fuel).toBe(0);
  });

  test('gStrain ramps under sustained high/+G and negative/-G and recovers smoothly', () => {
    const jet = airborne(2200, -280, 0, 0, 'jet');
    stepSeconds(jet, 2.5, () => neutralInput({ throttle: 0.9, pitch: 1 }));
    expect(jet.gStrain).toBeGreaterThan(0.25);

    stepSeconds(jet, 3.0, () => neutralInput({ throttle: 0.65, pitch: 0 }));
    expect(jet.gStrain).toBeLessThan(0.15);

    const neg = airborne(2200, -260, 0, 0, 'jet');
    stepSeconds(neg, 2.0, () => neutralInput({ throttle: 0.85, pitch: -1 }));
    expect(neg.gStrain).toBeLessThan(-0.15);
  });

  test('coastal landmarks detect crashes cleanly while clearing fly-unders and fly-throughs', () => {
    const opts = { padXZ: 2.2, padY: 0.4, gearHeight: GEAR_HEIGHT };
    // Bridge upper towers detect crashes (including swept segment tunneling) while midspan & between-tower lane clear
    const southTowerX = BRIDGE_SPEC.midX - BRIDGE_SPEC.dirX * BRIDGE_SPEC.towerAlong + BRIDGE_SPEC.normX * 9.5;
    const southTowerZ = BRIDGE_SPEC.midZ - BRIDGE_SPEC.dirZ * BRIDGE_SPEC.towerAlong + BRIDGE_SPEC.normZ * 9.5;
    expect(getLandmarkCollision(southTowerX, 80, southTowerZ, southTowerX, 80, southTowerZ, opts)?.reason).toBe(
      'CRASHED INTO BRIDGE TOWER',
    );
    expect(
      getLandmarkCollision(
        southTowerX + BRIDGE_SPEC.dirX * 22,
        115,
        southTowerZ + BRIDGE_SPEC.dirZ * 22,
        southTowerX - BRIDGE_SPEC.dirX * 22,
        115,
        southTowerZ - BRIDGE_SPEC.dirZ * 22,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO BRIDGE TOWER');
    expect(
      getLandmarkCollision(
        BRIDGE_SPEC.midX - BRIDGE_SPEC.dirX * BRIDGE_SPEC.towerAlong,
        85,
        BRIDGE_SPEC.midZ - BRIDGE_SPEC.dirZ * BRIDGE_SPEC.towerAlong,
        BRIDGE_SPEC.midX - BRIDGE_SPEC.dirX * BRIDGE_SPEC.towerAlong,
        85,
        BRIDGE_SPEC.midZ - BRIDGE_SPEC.dirZ * BRIDGE_SPEC.towerAlong,
        opts,
      ),
    ).toBeNull();

    // Clear under bridge midspan, crash into deck
    expect(
      getLandmarkCollision(BRIDGE_SPEC.midX, 24, BRIDGE_SPEC.midZ, BRIDGE_SPEC.midX, 24, BRIDGE_SPEC.midZ, opts),
    ).toBeNull();
    expect(
      getLandmarkCollision(
        BRIDGE_SPEC.midX,
        BRIDGE_SPEC.deckY - 1,
        BRIDGE_SPEC.midZ,
        BRIDGE_SPEC.midX,
        BRIDGE_SPEC.deckY - 1,
        BRIDGE_SPEC.midZ,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO STRAIT BRIDGE');

    // Clear through sea arch opening, crash into crown
    expect(
      getLandmarkCollision(SEA_ARCH_SPEC.cx, 16, SEA_ARCH_SPEC.cz, SEA_ARCH_SPEC.cx, 16, SEA_ARCH_SPEC.cz, opts),
    ).toBeNull();
    expect(
      getLandmarkCollision(
        SEA_ARCH_SPEC.cx,
        SEA_ARCH_SPEC.clearHeight + 4,
        SEA_ARCH_SPEC.cz,
        SEA_ARCH_SPEC.cx,
        SEA_ARCH_SPEC.clearHeight + 4,
        SEA_ARCH_SPEC.cz,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO SEA ARCH');

    // Lighthouse upper cylinder/lantern room hit (> 26m) & Blimp Hangar plinth slab hit
    expect(
      getLandmarkCollision(
        LIGHTHOUSE_SPEC.cx,
        LIGHTHOUSE_SPEC.baseY + 20,
        LIGHTHOUSE_SPEC.cz + 12,
        LIGHTHOUSE_SPEC.cx,
        LIGHTHOUSE_SPEC.baseY + 20,
        LIGHTHOUSE_SPEC.cz,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO LIGHTHOUSE');
    expect(
      getLandmarkCollision(
        LIGHTHOUSE_SPEC.cx,
        LIGHTHOUSE_SPEC.baseY + LIGHTHOUSE_SPEC.height - 1,
        LIGHTHOUSE_SPEC.cz + 10,
        LIGHTHOUSE_SPEC.cx,
        LIGHTHOUSE_SPEC.baseY + LIGHTHOUSE_SPEC.height - 1,
        LIGHTHOUSE_SPEC.cz,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO LIGHTHOUSE');

    // Clear through open-ended Blimp Hangar interior, crash into roof or plinth slab
    expect(
      getLandmarkCollision(
        BLIMP_HANGAR_SPEC.cx,
        BLIMP_HANGAR_SPEC.floorY + 10,
        BLIMP_HANGAR_SPEC.cz - 30,
        BLIMP_HANGAR_SPEC.cx,
        BLIMP_HANGAR_SPEC.floorY + 10,
        BLIMP_HANGAR_SPEC.cz + 30,
        opts,
      ),
    ).toBeNull();
    expect(
      getLandmarkCollision(
        BLIMP_HANGAR_SPEC.cx,
        BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height + 1,
        BLIMP_HANGAR_SPEC.cz,
        BLIMP_HANGAR_SPEC.cx,
        BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height + 1,
        BLIMP_HANGAR_SPEC.cz,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO BLIMP HANGAR');
    expect(
      getLandmarkCollision(
        BLIMP_HANGAR_SPEC.cx,
        BLIMP_HANGAR_SPEC.floorY - 4,
        BLIMP_HANGAR_SPEC.cz,
        BLIMP_HANGAR_SPEC.cx,
        BLIMP_HANGAR_SPEC.floorY - 4,
        BLIMP_HANGAR_SPEC.cz,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO BLIMP HANGAR');

    // Bridge tunnel portals and tall civilization towers collide accurately
    const vpX = BRIDGE_SPEC.midX + BRIDGE_SPEC.dirX * (BRIDGE_SPEC.valleyPortalAlong - 2);
    const vpZ = BRIDGE_SPEC.midZ + BRIDGE_SPEC.dirZ * (BRIDGE_SPEC.valleyPortalAlong - 2);
    const rpX = BRIDGE_SPEC.midX + BRIDGE_SPEC.dirX * (BRIDGE_SPEC.ridgePortalAlong + 2);
    const rpZ = BRIDGE_SPEC.midZ + BRIDGE_SPEC.dirZ * (BRIDGE_SPEC.ridgePortalAlong + 2);
    expect(getLandmarkCollision(vpX, BRIDGE_SPEC.deckY + 11, vpZ, vpX, BRIDGE_SPEC.deckY + 11, vpZ, opts)?.reason).toBe(
      'CRASHED INTO TUNNEL PORTAL',
    );
    expect(getLandmarkCollision(rpX, BRIDGE_SPEC.deckY + 11, rpZ, rpX, BRIDGE_SPEC.deckY + 11, rpZ, opts)?.reason).toBe(
      'CRASHED INTO TUNNEL PORTAL',
    );
    for (const tw of CIVILIZATION_TOWERS) {
      expect(
        getLandmarkCollision(tw.x, tw.y + tw.height * 0.5, tw.z, tw.x, tw.y + tw.height * 0.5, tw.z, opts)?.reason,
      ).toBe(tw.reason);
      expect(findRunwayAt(tw.x, tw.z)).toBeNull();
    }

    // Tall PNW civilization setpieces collide accurately while clearing all runways
    const bv = CITY_BUILDINGS[0];
    expect(getLandmarkCollision(bv.x, bv.y + 20, bv.z, bv.x, bv.y + 20, bv.z, opts)?.reason).toBe(
      'CRASHED INTO BAYVIEW TOWER',
    );
    expect(
      getLandmarkCollision(PORT_CRANES[0].x, 25, PORT_CRANES[0].z, PORT_CRANES[0].x, 25, PORT_CRANES[0].z, opts)
        ?.reason,
    ).toBe('CRASHED INTO PORT CRANE');
    expect(
      getLandmarkCollision(HYDRO_DAM_SPEC.cx, 75, HYDRO_DAM_SPEC.cz, HYDRO_DAM_SPEC.cx, 75, HYDRO_DAM_SPEC.cz, opts)
        ?.reason,
    ).toBe('CRASHED INTO HYDRO DAM');
    // Rotated hydro dam wing hits along its angled crest and misses the unrotated off-axis quadrant
    const damHitX = HYDRO_DAM_SPEC.cx + HYDRO_DAM_SPEC.cosH * 36;
    const damHitZ = HYDRO_DAM_SPEC.cz - HYDRO_DAM_SPEC.sinH * 36;
    const damMissZ = HYDRO_DAM_SPEC.cz + HYDRO_DAM_SPEC.sinH * 36;
    expect(getLandmarkCollision(damHitX, 75, damHitZ, damHitX, 75, damHitZ, opts)?.reason).toBe(
      'CRASHED INTO HYDRO DAM',
    );
    expect(getLandmarkCollision(damHitX, 75, damMissZ, damHitX, 75, damMissZ, opts)).toBeNull();
    // Swept segment crossing Bayview Tower (t ~ 0.02) before Strait Bridge (t ~ 0.35) returns the nearer civilization hit
    const rayDx = BRIDGE_SPEC.midX - bv.x;
    const rayDz = BRIDGE_SPEC.midZ - bv.z;
    expect(
      getLandmarkCollision(
        bv.x - rayDx * 0.02,
        BRIDGE_SPEC.deckY - 1,
        bv.z - rayDz * 0.02,
        bv.x + rayDx * 2.8,
        BRIDGE_SPEC.deckY - 1,
        bv.z + rayDz * 2.8,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO BAYVIEW TOWER');
    expect(
      getLandmarkCollision(
        OBSERVATORY_SPEC.x,
        OBSERVATORY_SPEC.y + 8,
        OBSERVATORY_SPEC.z,
        OBSERVATORY_SPEC.x,
        OBSERVATORY_SPEC.y + 8,
        OBSERVATORY_SPEC.z,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO OBSERVATORY');
    expect(
      getLandmarkCollision(
        OFFSHORE_RIG_SPEC.cx + 5,
        36,
        OFFSHORE_RIG_SPEC.cz,
        OFFSHORE_RIG_SPEC.cx + 5,
        36,
        OFFSHORE_RIG_SPEC.cz,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO RIG DERRICK');
    expect(
      getLandmarkCollision(
        POWER_PYLONS[0].x,
        POWER_PYLONS[0].y + 18,
        POWER_PYLONS[0].z,
        POWER_PYLONS[0].x,
        POWER_PYLONS[0].y + 18,
        POWER_PYLONS[0].z,
        opts,
      )?.reason,
    ).toBe('CRASHED INTO POWER PYLON');
    const cascadeLh = OUTER_OUTPOSTS.find((o) => o.id === 'outpost-cascade')!.lighthouse!;
    expect(
      getLandmarkCollision(cascadeLh.x, cascadeLh.y + 12, cascadeLh.z, cascadeLh.x, cascadeLh.y + 12, cascadeLh.z, opts)
        ?.reason,
    ).toBe('CRASHED INTO OUTER LIGHTHOUSE');
    for (const b of CITY_BUILDINGS) expect(findRunwayAt(b.x, b.z)).toBeNull();
    for (const p of POWER_PYLONS) expect(findRunwayAt(p.x, p.z)).toBeNull();
  });

  test('elevated helipads support VTOL landings, measure AGL to deck, and roll off edge back into flight', () => {
    const vtolDef = getAircraftDef('vtol');
    for (const pad of ELEVATED_HELIPADS) {
      expect(getSurfaceHeight(pad.x, pad.z, pad.y + 10, false, undefined, vtolDef.gearHeight)).toBeCloseTo(pad.y, 3);
      // Flying beneath an elevated helipad resolves terrain/water below rather than snapping ground-effect up to the deck
      expect(getSurfaceHeight(pad.x, pad.z, pad.y - 8, false, undefined, vtolDef.gearHeight)).toBeLessThan(pad.y - 4);
      const craft = airborne(pad.y + vtolDef.gearHeight + 2.2, 0, pad.x, pad.z, 'vtol');
      craft.velocity.set(0, -1.6, 0);
      craft.nozzleDeg = 90;
      stepSeconds(craft, 3.0, () => neutralInput({ throttle: 0.1, brake: true, nozzleTargetDeg: 90 }));
      expect(craft.crashed).toBe(false);
      expect(craft.onGround).toBe(true);
      expect(craft.position.y).toBeCloseTo(pad.y + vtolDef.gearHeight, 2);
      expect(craft.lastTouchdown?.airfieldId).toBe(pad.id);
      expect(craft.lastTouchdown?.onRunway).toBe(true);

      // Western perimeter touchdown must clear adjacent structures (e.g. Offshore Rig derrick) across subsequent frames
      const west = airborne(pad.y + vtolDef.gearHeight + 0.1, 0, pad.x - 11.5, pad.z, 'vtol');
      west.velocity.set(0, -1.2, 0);
      west.nozzleDeg = 90;
      stepSeconds(west, 0.5, () => neutralInput({ throttle: 0.1, brake: true, nozzleTargetDeg: 90 }));
      expect(west.onGround).toBe(true);
      expect(west.crashed).toBe(false);

      // Rolling off the pad perimeter smoothly transitions back to airborne
      craft.position.x = pad.x + pad.radiusM + 1.5;
      stepPhysics(craft, neutralInput({ throttle: 0, nozzleTargetDeg: 90 }), DT);
      expect(craft.onGround).toBe(false);
    }
    expect(getTerrainHeight(Number.NaN, Number.NaN)).toBe(-12);
    // Gentle gear-up landing off-runway still crashes (unlike paved belly landing)
    const offRwy = airborne(getTerrainHeight(400, 400) + 1.8, 45, 400, 400, 'prop');
    offRwy.velocity.set(0, -1.5, -25);
    stepSeconds(offRwy, 2.0, () => neutralInput({ throttle: 0 }), {
      failures: { ...createFailureState(false), gearJam: true },
    });
    expect(offRwy.crashed).toBe(true);
  });

  test('wake turbulence trails behind TEXACO-1 outside AAR envelope and imparts roll torque', () => {
    const ambient = createAmbientState();
    const refuel = createRefuelState();
    const t = refuel.tanker;
    const h = t.headingRad;
    const fwdX = Math.sin(h);
    const fwdZ = -Math.cos(h);
    const rightX = Math.cos(h);
    const rightZ = Math.sin(h);

    // Close boom contact box (< 35m aft) is wake-free
    const aarPos = t.position.clone().add(new Vector3(-fwdX * 20, -2, -fwdZ * 20));
    expect(sampleWakeTurbulence(ambient, refuel, aarPos).intensity).toBe(0);

    // 180m aft & 8m right is strongly turbulent and induces roll torque in stepPhysics
    const wakePos = t.position.clone().add(new Vector3(-fwdX * 180 + rightX * 8, -3, -fwdZ * 180 + rightZ * 8));
    const wake = sampleWakeTurbulence(ambient, refuel, wakePos);
    expect(wake.intensity).toBeGreaterThan(0.3);
    expect(Math.abs(wake.rollTorque)).toBeGreaterThan(0.2);

    const jet = airborne(1500, -200, 0, 0, 'jet');
    stepPhysics(jet, neutralInput({ throttle: 0.7 }), 0.2, {
      wakeRollTorque: wake.rollTorque,
      wakeIntensity: wake.intensity,
    });
    expect(Math.abs(jet.angularVel.z)).toBeGreaterThan(0.05);
  });

  test('Beaver Floatplane performs amphibious ocean landings, water takeoffs, and supports water bombing', () => {
    const floatDef = getAircraftDef('float');

    // Gentle descent over open strait water sets down cleanly as WATER OK
    const plane = airborne(floatDef.gearHeight + 2.2, -32, 0, -2000, 'float');
    plane.velocity.y = -1.6;
    plane.flaps = 1;
    stepSeconds(plane, 6, () => neutralInput({ throttle: 0, flaps: 1, pitch: -0.02 }));
    expect(plane.crashed).toBe(false);
    expect(plane.onGround).toBe(true);
    expect(plane.lastTouchdown?.grade).toBe('WATER OK');

    // gearJam must NOT crash Beaver Float on gentle water landing (pontoons float), and bellySlide adds land friction
    const jammedFloat = airborne(floatDef.gearHeight + 1.8, -30, 0, -2400, 'float');
    jammedFloat.velocity.y = -1.5;
    const gearJamFailures = createFailureState();
    resetFailures(gearJamFailures, { initialFailures: { gearJam: true } });
    stepSeconds(jammedFloat, 4, () => neutralInput({ throttle: 0, flaps: 1 }), { failures: gearJamFailures });
    expect(jammedFloat.crashed).toBe(false);
    expect(jammedFloat.lastTouchdown?.grade).toBe('WATER OK');

    // Step throttle up and lift cleanly back off the strait
    stepSeconds(plane, 12, (t) => neutralInput({ throttle: 1, flaps: 1, pitch: t > 4 ? 0.42 : 0 }));
    expect(plane.crashed).toBe(false);
    expect(plane.onGround).toBe(false);
    expect(plane.position.y).toBeGreaterThan(15);
  });

  test('X-52 Blackbird is secret, unarmed, and accelerates past Mach 3.0 at high altitude', () => {
    const bb = airborne(12000, -480, 0, 0, 'blackbird');
    stepSeconds(bb, 55, () => {
      const targetVy = (12000 - bb.position.y) * 0.25;
      const pitchCmd = Math.max(-0.35, Math.min(0.35, (targetVy - bb.velocity.y) * 0.03));
      return neutralInput({ throttle: 1, pitch: pitchCmd });
    });
    expect(bb.crashed).toBe(false);
    expect(bb.mach).toBeGreaterThanOrEqual(3.0);
  });

  test('F/A-18E SUPER HORNET launches via CVN-71 catapult, breaks Mach 1, pulls high-AoA, and traps', () => {
    const hornetDef = getAircraftDef('hornet');
    expect(hornetDef.defaultAirfieldId).toBe('CVN');
    expect(hornetDef.missileHardpoints.length).toBe(6);

    const carrier = createCarrierState();
    const shipAf = carrierToAirfieldDef(carrier);
    const hornet = createInitialState(shipAf, 'hornet');
    hornet.position.y = CARRIER_DECK_Y + hornetDef.gearHeight;
    getCarrierDeckVelocity(hornet.position.x, hornet.position.z, carrier, hornet.velocity);
    hornet.onCarrier = true;
    stepPhysics(hornet, neutralInput({ throttle: 1, flaps: 1, brake: true }), DT, { carrier });
    expect(hornet.catapultArmed).toBe(true);
    for (let i = 0; i < 420; i++) {
      stepCarrier(carrier, DT);
      stepPhysics(hornet, neutralInput({ pitch: 0.22, throttle: 1, flaps: 1 }), DT, { carrier });
    }
    expect(hornet.crashed).toBe(false);
    expect(hornet.onCarrier).toBe(false);
    expect(hornet.position.y).toBeGreaterThan(CARRIER_DECK_Y + 10);

    // Full AB acceleration breaks Mach 1.0 & subsonic high-AoA pull retains full control
    const sup = airborne(1800, -250, 0, -500, 'hornet');
    stepSeconds(sup, 16, () => neutralInput({ throttle: 1.0, pitch: 0.02 }));
    expect(sup.crashed).toBe(false);
    expect(sup.mach).toBeGreaterThanOrEqual(1.0);
    const highAoa = airborne(1600, -95, 0, -500, 'hornet');
    stepSeconds(highAoa, 1.5, () => neutralInput({ throttle: 0.55, pitch: 1.0 }));
    expect(highAoa.crashed).toBe(false);
    expect(highAoa.aoaDeg).toBeGreaterThan(14);

    // Arrested carrier wire trap aboard CVN-71
    const trap = createInitialState(shipAf, 'hornet');
    carrierLocalToWorld(-58, CARRIER_DECK_Y + hornetDef.gearHeight + 0.4, 0, carrier, trap.position);
    trap.velocity.set(
      carrier.velocity.x + Math.sin(carrier.headingRad) * 65,
      -1.8,
      carrier.velocity.z - Math.cos(carrier.headingRad) * 65,
    );
    trap.onGround = false;
    trap.onCarrier = false;
    stepSeconds(trap, 2.5, () => neutralInput({ throttle: 0, brake: true, flaps: 1 }), { carrier });
    expect(trap.crashed).toBe(false);
    expect(trap.onCarrier).toBe(true);
    expect(trap.lastTouchdown?.grade?.startsWith('WIRE ')).toBe(true);
  });
});
