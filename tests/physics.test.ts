import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { getAircraftDef, type AircraftId } from '../src/aircraft';
import { createAmbientState } from '../src/ambient';
import {
  CARRIER_DECK_Y,
  CARRIER_ID,
  carrierToAirfieldDef,
  computeMeatballOffset,
  createCarrierState,
  detectCarrierWire,
  getCarrierLocalCoords,
  isOnCarrierDeck,
  stepCarrier,
} from '../src/carrier';
import { createInitialState, GEAR_HEIGHT, stepPhysics, type ControlInput, type PhysicsEnv } from '../src/physics';
import { AIRFIELDS, findRunwayAt, getLocalRunwayCoords, getTerrainHeight } from '../src/terrain';
import { createInitialTargets } from '../src/weapons';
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
    expect(WEATHER_PRESETS.map((p) => p.label)).toEqual(['CALM', '8KT HDW', '15KT XW', 'THERMALS', 'LOW FOG']);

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
    const barges = createInitialTargets().filter((t) => t.kind === 'barge');
    for (let i = 0; i < 200; i++) {
      stepCarrier(carrier, 1.0);
      expect(getTerrainHeight(carrier.position.x, carrier.position.z)).toBeLessThan(-5);
      for (const b of barges) {
        expect(Math.hypot(carrier.position.x - b.centerX, carrier.position.z - b.centerZ)).toBeGreaterThan(280);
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
});
