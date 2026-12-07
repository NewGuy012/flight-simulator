import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { getAircraftDef, isArmedAircraft, isJetClass, type AircraftId } from '../src/aircraft';
import { createAmbientState } from '../src/ambient';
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
  isOnCarrierDeck,
  stepCarrier,
} from '../src/carrier';
import {
  createFirefightingState,
  resetFirefighting,
  WATER_TANK_CAPACITY_KG,
} from '../src/firefighting';
import { createFailureState, resetFailures } from '../src/failures';
import {
  crashAircraft,
  createInitialState,
  GEAR_HEIGHT,
  getSurfaceHeight,
  stepPhysics,
  type ControlInput,
  type PhysicsEnv,
} from '../src/physics';
import {
  AIRFIELDS,
  findRunwayAt,
  getLocalRunwayCoords,
  getTerrainHeight,
  TOWER_LOCAL_X,
  TOWER_LOCAL_Z,
} from '../src/terrain';
import { createInitialTargets } from '../src/weapons';
import { createStormCellState, sampleStormWindAndFog } from '../src/storm';
import { sampleLocalWind, WEATHER_PRESETS } from '../src/weather';

const DT = 1 / 120;
const [VLY, RDG] = AIRFIELDS;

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

      for (let along = -af.length / 2; along <= af.length / 2; along += 60) {
        for (let lat = -af.width / 2; lat <= af.width / 2; lat += 7) {
          const wx = af.cx + along * fwdX + lat * rightX;
          const wz = af.cz + along * fwdZ + lat * rightZ;
          expect(findRunwayAt(wx, wz)?.id).toBe(af.id);
          expect(getTerrainHeight(wx, wz)).toBe(af.elevation);
        }
      }
      expect(findRunwayAt(af.cx + af.width * rightX, af.cz + af.width * rightZ)).toBeNull();
    }

    const rdgCoords = getLocalRunwayCoords(RDG.cx + 100, RDG.cz + 5, RDG);
    expect(rdgCoords.along).toBeCloseTo(100, 4);
    expect(rdgCoords.lateral).toBeCloseTo(5, 4);
    expect(findRunwayAt(0, VLY.length)).toBeNull();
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
    expect(WEATHER_PRESETS.map((p) => p.label)).toEqual(['CALM', '8KT HDW', '15KT XW', 'THERMALS', 'LOW FOG', 'STORM CELL']);

    const ambient = createAmbientState();
    const hawkFlock = ambient.flocks.find((f) => f.kind === 'hawk')!;
    const thermals = WEATHER_PRESETS[3];
    const windOut = new Vector3();

    expect(sampleLocalWind(thermals, 5, new Vector3(hawkFlock.center.x, 300, hawkFlock.center.z), ambient, windOut)).toBeGreaterThan(0.8);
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
    expect(carrier.radiusX).toBeGreaterThanOrEqual(600);
    const ships = createInitialTargets().filter((t) => t.kind === 'barge' || t.kind === 'frigate');
    for (let i = 0; i < 360; i++) {
      stepCarrier(carrier, 1.0);
      expect(getTerrainHeight(carrier.position.x, carrier.position.z)).toBeLessThan(-5);
      for (const s of ships) {
        expect(Math.hypot(carrier.position.x - s.centerX, carrier.position.z - s.centerZ)).toBeGreaterThan(280);
      }
    }

    const jetDef = getAircraftDef('jet');
    const sinH = Math.sin(carrier.headingRad);
    const cosH = Math.cos(carrier.headingRad);
    const trap = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    trap.onGround = false;
    trap.position.set(carrier.position.x - 62 * sinH, CARRIER_DECK_Y + jetDef.gearHeight + 0.04, carrier.position.z + 62 * cosH);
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
    bolter.position.set(carrier.position.x + 10 * sinH, CARRIER_DECK_Y + jetDef.gearHeight + 0.04, carrier.position.z - 10 * cosH);
    bolter.velocity.set(sinH * 65, -3.5, -cosH * 65);
    for (let i = 0; i < 10 && !bolter.onGround; i++) stepPhysics(bolter, idle, 1 / 60, { carrier });
    expect(bolter.lastTouchdown?.grade).toBe('BOLTER');

    // Deck advection + catapult launch
    const cat = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    cat.position.y = CARRIER_DECK_Y + jetDef.gearHeight;
    cat.velocity.copy(carrier.velocity);
    cat.onCarrier = true;
    const startPos = cat.position.clone();
    stepSeconds(cat, 1, () => neutralInput({ brake: true }), { carrier });
    expect(cat.position.distanceTo(startPos)).toBeGreaterThan(4);
    expect(isOnCarrierDeck(cat.position.x, cat.position.z, carrier)).toBe(true);

    stepPhysics(cat, neutralInput({ throttle: 1, flaps: 1, brake: true }), DT, { carrier });
    expect(cat.catapultArmed).toBe(true);
    for (let i = 0; i < 360; i++) {
      stepCarrier(carrier, DT);
      stepPhysics(cat, neutralInput({ pitch: 0.2, throttle: 1, flaps: 1 }), DT, { carrier });
    }
    expect(cat.crashed).toBe(false);
    expect(cat.onGround).toBe(false);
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

    // 1. Flying horizontally into carrier hull at y=10m
    const hullCrash = airborne(10, 0, 0, 0, 'jet');
    const hullStart = carrierLocalToWorld(-145, 10, 0, carrier, new Vector3());
    hullCrash.position.copy(hullStart);
    hullCrash.velocity.set(sinH * 140, 0, -cosH * 140);
    hullCrash.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -carrier.headingRad);
    stepSeconds(hullCrash, 0.5, () => neutralInput({ throttle: 0.7 }), { carrier });
    expect(hullCrash.crashed).toBe(true);
    expect(hullCrash.crashReason).toBe('CRASHED INTO CVN-71');

    // 2. Ramp strike: flying horizontally into stern below deck top (wheels < 17.65m)
    const rampCrash = airborne(CARRIER_DECK_Y + jetDef.gearHeight - 0.9, 0, 0, 0, 'jet');
    const rampStart = carrierLocalToWorld(-140, CARRIER_DECK_Y + jetDef.gearHeight - 0.9, 0, carrier, new Vector3());
    rampCrash.position.copy(rampStart);
    rampCrash.velocity.set(sinH * 90, 0, -cosH * 90);
    rampCrash.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -carrier.headingRad);
    stepSeconds(rampCrash, 0.4, () => neutralInput({ throttle: 0.6 }), { carrier });
    expect(rampCrash.crashed).toBe(true);
    expect(rampCrash.onCarrier).toBe(false);
    expect(rampCrash.crashReason).toBe('CRASHED INTO CVN-71');

    // 3. Flying straight into carrier island superstructure
    const islandCrash = airborne(26, 0, 0, 0, 'jet');
    const islandStart = carrierLocalToWorld(-45, 26, 19.5, carrier, new Vector3());
    islandCrash.position.copy(islandStart);
    islandCrash.velocity.set(sinH * 120, 0, -cosH * 120);
    islandCrash.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -carrier.headingRad);
    stepSeconds(islandCrash, 0.4, () => neutralInput({ throttle: 0.6 }), { carrier });
    expect(islandCrash.crashed).toBe(true);
    expect(islandCrash.crashReason).toBe('CRASHED INTO CVN-71');

    // 4. Taxiing on deck into the island
    const taxiIsland = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    taxiIsland.onCarrier = true;
    taxiIsland.onGround = true;
    const taxiStart = carrierLocalToWorld(-40, CARRIER_DECK_Y + jetDef.gearHeight, 18.5, carrier, new Vector3());
    taxiIsland.position.copy(taxiStart);
    taxiIsland.velocity.set(sinH * 28, 0, -cosH * 28);
    taxiIsland.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -carrier.headingRad);
    stepSeconds(taxiIsland, 1.0, () => neutralInput({ throttle: 0.5 }), { carrier });
    expect(taxiIsland.crashed).toBe(true);
    expect(taxiIsland.crashReason).toBe('CRASHED INTO CVN-71');

    // 5. Midair shootdown falls under gravity until ocean impact
    const downed = airborne(180, -80, 0, -1800, 'jet');
    crashAircraft(downed, downed.position.y, 'SHOT DOWN BY CVN-71', true);
    expect(downed.crashed).toBe(true);
    expect(downed.onGround).toBe(false);
    stepSeconds(downed, 9.0, () => neutralInput(), { carrier });
    expect(downed.onGround).toBe(true);
    expect(downed.velocity.length()).toBe(0);

    // 6. Sunken carrier provides no deck surface
    damageCarrier(carrier, 3);
    expect(carrier.sunk).toBe(true);
    expect(isOnCarrierDeck(carrier.position.x, carrier.position.z, carrier)).toBe(false);
    expect(getSurfaceHeight(carrier.position.x, carrier.position.z, CARRIER_DECK_Y + 2, false, carrier)).toBe(0);
  });

  test('crashes properly into VLY watch tower, cab/beacon, hangar, and rotated RDG building while clearing flyovers', () => {
    const towerWorldX = VLY.cx + TOWER_LOCAL_X;
    const towerWorldZ = VLY.cz + TOWER_LOCAL_Z;

    // 1. Flying straight into watch tower shaft (mid-tower height)
    const shaftCrash = airborne(VLY.elevation + 14, -140, towerWorldX, towerWorldZ + 55, 'jet');
    stepSeconds(shaftCrash, 0.5, () => neutralInput({ throttle: 0.7 }));
    expect(shaftCrash.crashed).toBe(true);
    expect(shaftCrash.crashReason).toBe('CRASHED INTO WATCH TOWER');

    // 2. Flying into watch tower control cab
    const cabCrash = airborne(VLY.elevation + 24.5, -60, towerWorldX - 3, towerWorldZ + 32, 'prop');
    stepSeconds(cabCrash, 0.7, () => neutralInput({ throttle: 0.75 }));
    expect(cabCrash.crashed).toBe(true);
    expect(cabCrash.crashReason).toBe('CRASHED INTO WATCH TOWER');

    // 3. Flying at beacon level above roof crashes, while flying 55m over clears cleanly
    const beaconCrash = airborne(VLY.elevation + 27.3, -100, towerWorldX, towerWorldZ + 38, 'jet');
    stepSeconds(beaconCrash, 0.5, () => neutralInput({ throttle: 0.7 }));
    expect(beaconCrash.crashed).toBe(true);
    expect(beaconCrash.crashReason).toBe('CRASHED INTO WATCH TOWER');

    const safeBuzz = airborne(55, -140, towerWorldX, towerWorldZ + 60, 'jet');
    stepSeconds(safeBuzz, 0.9, () => neutralInput({ throttle: 0.65 }));
    expect(safeBuzz.crashed).toBe(false);

    // 4. Taxiing off-runway directly into the watch tower base
    const taxiTower = createInitialState(VLY, 'prop');
    taxiTower.onGround = true;
    taxiTower.position.set(towerWorldX, VLY.elevation + getAircraftDef('prop').gearHeight, towerWorldZ + 28);
    taxiTower.velocity.set(0, 0, -24);
    stepSeconds(taxiTower, 1.5, () => neutralInput({ throttle: 0.6 }));
    expect(taxiTower.crashed).toBe(true);
    expect(taxiTower.crashReason).toBe('CRASHED INTO WATCH TOWER');

    // 5. Flying into VLY hangar & rotated RDG ops building
    const hangarCrash = airborne(VLY.elevation + 5, -90, 68, 265, 'prop');
    stepSeconds(hangarCrash, 0.6, () => neutralInput({ throttle: 0.75 }));
    expect(hangarCrash.crashed).toBe(true);
    expect(hangarCrash.crashReason).toBe('CRASHED INTO HANGAR');

    const rdgBuilding = airborne(RDG.elevation + 2.5, 0, RDG.cx - 40 - 30, RDG.cz + 30, 'jet');
    rdgBuilding.velocity.set(110, 0, 0);
    rdgBuilding.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2);
    stepSeconds(rdgBuilding, 0.5, () => neutralInput({ throttle: 0.65 }));
    expect(rdgBuilding.crashed).toBe(true);
    expect(rdgBuilding.crashReason).toBe('CRASHED INTO AIRFIELD BUILDING');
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
    const strength = sampleLocalWind(WEATHER_PRESETS[0], 0, new Vector3(fire.x, fire.y + 120, fire.z), undefined, windOut, ff);
    expect(strength).toBeGreaterThan(0.5);
    expect(windOut.y).toBeGreaterThan(2.5);
  });

  test('localized storm cell generates core microburst shear, rain intensity, and fog boost while keeping presets 0..4 intact', () => {
    expect(WEATHER_PRESETS[4].id).toBe('fog');
    expect(WEATHER_PRESETS[5].id).toBe('storm');
    expect(WEATHER_PRESETS[5].hasStormCell).toBe(true);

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
  });

  test('F-35B Lightning II performs vertical carrier liftoff, forward cruise, hover RCS control, and VTOL landings', () => {
    const vtolDef = getAircraftDef('vtol');
    expect(isJetClass('vtol')).toBe(true);
    expect(isArmedAircraft('vtol')).toBe(true);
    expect(vtolDef.defaultAirfieldId).toBe('CVN');

    // Parked F-35B on CVN-71 deck rotates and translates rigidly with the turning carrier before liftoff
    const deckCarrier = createCarrierState();
    const parked = createInitialState(carrierToAirfieldDef(deckCarrier), 'vtol');
    parked.position.y = CARRIER_DECK_Y + vtolDef.gearHeight;
    getCarrierDeckVelocity(parked.position.x, parked.position.z, deckCarrier, parked.velocity);
    parked.onCarrier = true;
    parked.nozzleDeg = 45;
    const initialCarrierHeading = deckCarrier.headingDeg;
    const parkedIdle = neutralInput({ throttle: 0, nozzleTargetDeg: 45 });
    for (let i = 0; i < 80 * 120; i++) {
      stepCarrier(deckCarrier, DT);
      stepPhysics(parked, parkedIdle, DT, { carrier: deckCarrier });
    }
    const carrierHeadingDelta = (((deckCarrier.headingDeg - initialCarrierHeading) % 360) + 540) % 360 - 180;
    const parkedHeadingError = (((parked.headingDeg - deckCarrier.headingDeg) % 360) + 540) % 360 - 180;
    const parkedLocal = getCarrierLocalCoords(parked.position.x, parked.position.z, deckCarrier);
    expect(Math.abs(carrierHeadingDelta)).toBeGreaterThan(45);
    expect(parked.crashed).toBe(false);
    expect(parked.onGround).toBe(true);
    expect(parked.onCarrier).toBe(true);
    expect(Math.abs(parkedHeadingError)).toBeLessThan(0.15);
    expect(parkedLocal.along).toBeCloseTo(-10, 1);
    expect(Math.abs(parkedLocal.lateral)).toBeLessThan(0.1);

    // Once lifted vertically off deck, F-35B decouples from carrier yaw rotation
    const liftoffInput = neutralInput({ throttle: 0.9, nozzleTargetDeg: 90 });
    for (let i = 0; i < 4 * 120; i++) {
      stepCarrier(deckCarrier, DT);
      stepPhysics(parked, liftoffInput, DT, { carrier: deckCarrier });
    }
    expect(parked.onGround).toBe(false);
    expect(parked.onCarrier).toBe(false);
    const airborneHeadingError = (((parked.headingDeg - deckCarrier.headingDeg) % 360) + 540) % 360 - 180;
    expect(Math.abs(airborneHeadingError)).toBeGreaterThan(2);

    const carrier = createCarrierState();
    const shipAf = carrierToAirfieldDef(carrier);

    const vtol = createInitialState(shipAf, 'vtol');
    vtol.position.y = CARRIER_DECK_Y + vtolDef.gearHeight;
    vtol.velocity.copy(carrier.velocity);
    vtol.onCarrier = true;
    vtol.nozzleDeg = 90;

    // Vertical liftoff from CVN-71 deck at 90° nozzle
    stepSeconds(vtol, 3.5, () => neutralInput({ throttle: 0.9, nozzleTargetDeg: 90 }), { carrier });
    expect(vtol.crashed).toBe(false);
    expect(vtol.onGround).toBe(false);
    expect(vtol.onCarrier).toBe(false);
    expect(vtol.position.y).toBeGreaterThan(CARRIER_DECK_Y + vtolDef.gearHeight + 7);
    expect(vtol.stalling).toBe(false);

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

    // gearJam: survivable flared touchdown on paved runway grades 'BELLY SAFE' and decelerates quickly
    resetFailures(failures, { initialFailures: { gearJam: true } });
    const jetDef = getAircraftDef('jet');
    const belly = airborne(VLY.elevation + jetDef.gearHeight + 0.35, -72, VLY.cx, VLY.cz + 180, 'jet');
    belly.velocity.set(0, -1.4, -72);
    stepSeconds(belly, 3.5, () => neutralInput({ throttle: 0, flaps: 0, pitch: 0.05 }), { failures });
    expect(belly.crashed).toBe(false);
    expect(belly.onGround).toBe(true);
    expect(belly.lastTouchdown?.grade).toBe('BELLY SAFE');
    expect(belly.airspeedKnots).toBeLessThan(125);

    // gearJam: steep hard sink (> 3.8 m/s) or off-runway crash-lands
    const hardBelly = airborne(VLY.elevation + jetDef.gearHeight + 1.5, -75, VLY.cx, VLY.cz, 'jet');
    hardBelly.velocity.set(0, -5.5, -75);
    stepSeconds(hardBelly, 1.0, () => neutralInput({ throttle: 0 }), { failures });
    expect(hardBelly.crashed).toBe(true);
    expect(hardBelly.crashReason).toBe('GEAR-UP CRASH LANDING');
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
});
