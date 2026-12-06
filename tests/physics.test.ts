import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { getAircraftDef } from '../src/aircraft';
import { createInitialState, GEAR_HEIGHT, stepPhysics, type ControlInput, type PhysicsEnv } from '../src/physics';
import { AIRFIELDS, findRunwayAt, getLocalRunwayCoords, getTerrainHeight } from '../src/terrain';

const DT = 1 / 120;
const [VLY, RDG] = AIRFIELDS;

function neutralInput(overrides: Partial<ControlInput> = {}): ControlInput {
  return { pitch: 0, roll: 0, yaw: 0, throttle: 0, flaps: 0, brake: false, ...overrides };
}

function airborneState(y = 400, vz = -54, x = 0, z = 0) {
  const state = createInitialState();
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

describe('flight physics', () => {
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

  test('full-throttle takeoff accelerates, rotates, and climbs cleanly', () => {
    const state = createInitialState();
    stepSeconds(state, 22, () =>
      neutralInput({
        throttle: 1,
        flaps: 0.5,
        pitch: state.airspeedKnots > 54 && state.pitchDeg < 9 ? 0.6 : 0,
      }),
    );

    expect(state.crashed).toBe(false);
    expect(state.onGround).toBe(false);
    expect(state.airspeedKnots).toBeGreaterThan(60);
    expect(state.aglFeet).toBeGreaterThan(80);
    expect(state.vsiFpm).toBeGreaterThan(200);
  });

  test('cruise flight stays stable without diverging or flipping', () => {
    const state = airborneState(300, -54);
    stepSeconds(state, 10, () => neutralInput({ throttle: 0.62 }));

    expect(state.crashed).toBe(false);
    expect(state.stalling).toBe(false);
    expect(state.airspeedKnots).toBeGreaterThan(90);
    expect(state.airspeedKnots).toBeLessThan(130);
    expect(Math.abs(state.rollDeg)).toBeLessThan(2);
    expect(Math.abs(state.pitchDeg)).toBeLessThan(15);
  });

  test('stall triggers at high pitch & low airspeed and recovers on nose-down + power', () => {
    const state = airborneState(600, -35);
    let sawStall = false;
    stepSeconds(state, 6, () => {
      if (state.stalling) sawStall = true;
      return neutralInput({ throttle: 0.05, pitch: 1 });
    });
    expect(sawStall).toBe(true);

    stepSeconds(state, 5, (t) => neutralInput({ throttle: 1, pitch: t < 1.5 ? -0.8 : 0 }));
    expect(state.stalling).toBe(false);
    expect(state.airspeedKnots).toBeGreaterThan(60);
  });

  test('right bank turns clockwise and positive dihedral resists spiral divergence', () => {
    const state = airborneState(400, -54);
    stepSeconds(state, 0.8, () => neutralInput({ throttle: 0.65, roll: 0.8 }));
    stepSeconds(state, 0.7, () => neutralInput({ throttle: 0.65 }));
    const settledBank = state.rollDeg;

    expect(settledBank).toBeGreaterThan(18);
    expect(state.headingDeg).toBeGreaterThan(1);
    expect(state.headingDeg).toBeLessThan(180);

    stepSeconds(state, 4, () => neutralInput({ throttle: 0.65 }));
    expect(state.rollDeg).toBeLessThan(settledBank);
    expect(state.rollDeg).toBeGreaterThan(0);
    expect(state.headingDeg).toBeGreaterThan(15);
    expect(state.headingDeg).toBeLessThan(180);
  });

  test('touchdown grades centered runway higher than off-runway and steep dive crashes', () => {
    const centered = airborneState(VLY.elevation + GEAR_HEIGHT + 2, -30, 0, 480);
    centered.velocity.y = -1.0;
    stepSeconds(centered, 5, () => neutralInput({ throttle: 0, flaps: 1, pitch: centered.onGround ? 0 : 0.14 }));

    const offRunway = airborneState(VLY.elevation + GEAR_HEIGHT + 1.5, -30, 70, 200);
    offRunway.velocity.y = -1.5;
    stepSeconds(offRunway, 5, () => neutralInput({ throttle: 0, flaps: 1, pitch: offRunway.onGround ? 0 : 0.1 }));

    expect(centered.onGround).toBe(true);
    expect(centered.crashed).toBe(false);
    expect(centered.lastTouchdown?.airfieldId).toBe('VLY');
    expect(centered.lastTouchdown?.onRunway).toBe(true);
    expect(centered.lastTouchdown!.fpm).toBeLessThan(300);
    expect(centered.lastTouchdown!.score).toBeGreaterThanOrEqual(80);
    expect(offRunway.lastTouchdown?.onRunway).toBe(false);
    expect(offRunway.lastTouchdown?.grade).toBe('OFF-RUNWAY');
    expect(centered.lastTouchdown!.score).toBeGreaterThan(offRunway.lastTouchdown!.score);

    const crash = airborneState(VLY.elevation + GEAR_HEIGHT + 5, -45, 0, 200);
    crash.velocity.y = -18;
    stepSeconds(crash, 1, () => neutralInput({ throttle: 0 }));
    expect(crash.crashed).toBe(true);
    expect(crash.onGround).toBe(true);
    expect(crash.lastTouchdown).toBeNull();
  });

  test('wind drifts aircraft, ground effect increases lift, and positive trim climbs', () => {
    const windy = airborneState(400, -50);
    stepSeconds(windy, 4, () => neutralInput({ throttle: 0.65 }), { wind: new Vector3(8, 0, 0) });
    expect(windy.position.x).toBeGreaterThan(5);
    expect(Math.abs(windy.airspeedKnots - windy.groundspeedKnots)).toBeGreaterThan(0.5);

    const low = airborneState(VLY.elevation + GEAR_HEIGHT + 2, -34);
    const high = airborneState(VLY.elevation + GEAR_HEIGHT + 120, -34);
    stepSeconds(low, 1, () => neutralInput({ throttle: 0.2, flaps: 1 }));
    stepSeconds(high, 1, () => neutralInput({ throttle: 0.2, flaps: 1 }));
    expect(low.vsiFpm).toBeGreaterThan(high.vsiFpm);

    const neutralTrim = airborneState(400, -52);
    const upTrim = airborneState(400, -52);
    stepSeconds(neutralTrim, 4, () => neutralInput({ throttle: 0.65, trim: 0 }));
    stepSeconds(upTrim, 4, () => neutralInput({ throttle: 0.65, trim: 0.6 }));
    expect(upTrim.pitchDeg).toBeGreaterThan(neutralTrim.pitchDeg + 1);
    expect(upTrim.position.y).toBeGreaterThan(neutralTrim.position.y + 5);
  });

  test('taxiing off land into ocean water triggers a crash', () => {
    let shoreZ = -1400;
    while (getTerrainHeight(0, shoreZ - 5) > 0 && shoreZ > -2200) {
      shoreZ -= 5;
    }
    expect(getTerrainHeight(0, shoreZ)).toBeGreaterThan(0);
    expect(getTerrainHeight(0, shoreZ - 25)).toBeLessThan(0);

    const state = createInitialState();
    state.onGround = true;
    state.position.set(0, getTerrainHeight(0, shoreZ) + GEAR_HEIGHT, shoreZ);
    state.velocity.set(0, 0, -14);

    stepSeconds(state, 3, () => neutralInput({ throttle: 0.4 }));
    expect(state.crashed).toBe(true);
    expect(state.velocity.length()).toBe(0);
  });

  test('ground steering and mildly banked landings keep wings level instead of flipping inverted', () => {
    const taxi = createInitialState(VLY);
    stepSeconds(taxi, 8, (t) => neutralInput({ throttle: 0.4, roll: t < 1.5 ? 0.8 : 0, yaw: t < 1.5 ? 0.5 : 0 }));
    expect(taxi.onGround).toBe(true);
    expect(taxi.crashed).toBe(false);
    expect(Math.abs(taxi.rollDeg)).toBeLessThan(2);

    const bankedLanding = airborneState(VLY.elevation + GEAR_HEIGHT + 1.5, -32, 0, 300);
    bankedLanding.velocity.y = -1.2;
    bankedLanding.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), (-10 * Math.PI) / 180);
    stepSeconds(bankedLanding, 4, () => neutralInput({ throttle: 0, flaps: 1 }));
    expect(bankedLanding.onGround).toBe(true);
    expect(bankedLanding.crashed).toBe(false);
    expect(Math.abs(bankedLanding.rollDeg)).toBeLessThan(2);
  });

  test('inverted or excessive bank attitudes crash both on touchdown and while on ground', () => {
    const invertedTouchdown = airborneState(VLY.elevation + GEAR_HEIGHT + 0.5, -35, 0, 200);
    invertedTouchdown.velocity.y = -1.2;
    invertedTouchdown.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), Math.PI);
    stepSeconds(invertedTouchdown, 1, () => neutralInput());
    expect(invertedTouchdown.crashed).toBe(true);
    expect(invertedTouchdown.lastTouchdown).toBeNull();
    expect(invertedTouchdown.velocity.length()).toBe(0);

    const invertedOnGround = createInitialState(VLY);
    invertedOnGround.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), Math.PI);
    stepPhysics(invertedOnGround, neutralInput(), DT);
    expect(invertedOnGround.crashed).toBe(true);
    expect(invertedOnGround.lastTouchdown).toBeNull();
    expect(invertedOnGround.velocity.length()).toBe(0);

    const rolloverAfterTouchdown = airborneState(VLY.elevation + GEAR_HEIGHT + 0.01, -34, 0, 300);
    rolloverAfterTouchdown.velocity.y = -1.5;
    rolloverAfterTouchdown.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), (-40 * Math.PI) / 180);
    rolloverAfterTouchdown.angularVel.set(0, 0, -3.5);
    stepSeconds(rolloverAfterTouchdown, 0.25, () => neutralInput());
    expect(rolloverAfterTouchdown.onGround).toBe(true);
    expect(rolloverAfterTouchdown.crashed).toBe(true);
    expect(rolloverAfterTouchdown.lastTouchdown).toBeNull();
  });
});

describe('jet fighter physics', () => {
  const JET_GEAR_HEIGHT = getAircraftDef('jet').gearHeight;

  function airborneJet(y = 1000, vz = -220, x = 0, z = 0) {
    const state = createInitialState(VLY, 'jet');
    state.onGround = false;
    state.position.set(x, y, z);
    state.velocity.set(0, 0, vz);
    return state;
  }

  test('spawns with jet gear height and launches rapidly under afterburner on VLY', () => {
    const state = createInitialState(VLY, 'jet');
    expect(state.aircraftId).toBe('jet');
    expect(state.onGround).toBe(true);
    expect(state.position.y).toBeCloseTo(VLY.elevation + JET_GEAR_HEIGHT, 4);
    expect(state.afterburner).toBe(false);

    stepSeconds(state, 12, () =>
      neutralInput({
        throttle: 1,
        flaps: 0.5,
        pitch: state.airspeedKnots > 130 && state.pitchDeg < 14 ? 0.65 : 0,
      }),
    );

    expect(state.crashed).toBe(false);
    expect(state.onGround).toBe(false);
    expect(state.afterburner).toBe(true);
    expect(state.airspeedKnots).toBeGreaterThan(220);
    expect(state.aglFeet).toBeGreaterThan(300);
    expect(state.vsiFpm).toBeGreaterThan(4000);
  });

  test('afterburner breaks Mach 1 while military dry throttle stays subsonic', () => {
    const dry = airborneJet(1000, -250);
    stepSeconds(dry, 25, () => neutralInput({ throttle: 0.8 }));
    expect(dry.crashed).toBe(false);
    expect(dry.afterburner).toBe(false);
    expect(dry.mach).toBeGreaterThan(0.75);
    expect(dry.mach).toBeLessThan(0.95);

    const ab = airborneJet(1000, -250);
    stepSeconds(ab, 25, () => neutralInput({ throttle: 1.0 }));
    expect(ab.crashed).toBe(false);
    expect(ab.afterburner).toBe(true);
    expect(ab.mach).toBeGreaterThan(1.0);
    expect(ab.airspeedKnots).toBeGreaterThan(dry.airspeedKnots + 80);
  });

  test('high-speed pull enforces G-limiter without stalling and airbrakes decelerate in flight', () => {
    const pull = airborneJet(1500, -285);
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

    const clean = airborneJet(1000, -230);
    const braked = airborneJet(1000, -230);
    stepSeconds(clean, 5, () => neutralInput({ throttle: 0, brake: false }));
    stepSeconds(braked, 5, () => neutralInput({ throttle: 0, brake: true }));
    expect(clean.airbrake).toBe(false);
    expect(braked.airbrake).toBe(true);
    expect(braked.airspeedKnots).toBeLessThan(clean.airspeedKnots - 45);
  });

  test('stalls at high AoA, recovers under afterburner, and lands cleanly on VLY', () => {
    const stall = airborneJet(1500, -68);
    let sawStall = false;
    stepSeconds(stall, 6, () => {
      if (stall.stalling) sawStall = true;
      return neutralInput({ throttle: 0, pitch: 1 });
    });
    expect(sawStall).toBe(true);

    stepSeconds(stall, 5, (t) => neutralInput({ throttle: 1, pitch: t < 1.5 ? -0.8 : 0 }));
    expect(stall.stalling).toBe(false);
    expect(stall.airspeedKnots).toBeGreaterThan(180);

    const landing = airborneJet(VLY.elevation + JET_GEAR_HEIGHT + 2.2, -65, 0, 480);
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
    expect(landing.airbrake).toBe(false);
    expect(landing.lastTouchdown?.onRunway).toBe(true);
    expect(landing.lastTouchdown?.airfieldId).toBe('VLY');
    expect(landing.lastTouchdown!.score).toBeGreaterThanOrEqual(75);
    expect(landing.airspeedKnots).toBeLessThan(20);
  });
});
