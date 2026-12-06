import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import {
  createInitialState,
  GEAR_HEIGHT,
  stepPhysics,
  type ControlInput,
  type PhysicsEnv,
} from '../src/physics';
import {
  AIRFIELDS,
  findRunwayAt,
  getLocalRunwayCoords,
  getTerrainHeight,
  isOnRunway,
  RUNWAY,
} from '../src/terrain';

const DT = 1 / 120;

function neutralInput(overrides: Partial<ControlInput> = {}): ControlInput {
  return {
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0,
    flaps: 0,
    brake: false,
    ...overrides,
  };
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
  test('runway surface is completely flat at RUNWAY.elevation', () => {
    for (let z = -RUNWAY.length / 2; z <= RUNWAY.length / 2; z += 50) {
      for (let x = -RUNWAY.width / 2; x <= RUNWAY.width / 2; x += 9) {
        expect(isOnRunway(x, z)).toBe(true);
        expect(getTerrainHeight(x, z)).toBe(RUNWAY.elevation);
      }
    }
    expect(isOnRunway(RUNWAY.width, 0)).toBe(false);
    expect(isOnRunway(0, RUNWAY.length)).toBe(false);
  });

  test('second airfield (RDG) is flat at 42m and rotated coords resolve cleanly', () => {
    const rdg = AIRFIELDS[1];
    for (let dx = -rdg.length / 2; dx <= rdg.length / 2; dx += 60) {
      for (let dz = -rdg.width / 2; dz <= rdg.width / 2; dz += 7) {
        const wx = rdg.cx + dx;
        const wz = rdg.cz + dz;
        expect(findRunwayAt(wx, wz)?.id).toBe('RDG');
        expect(getTerrainHeight(wx, wz)).toBe(rdg.elevation);
      }
    }
    const coords = getLocalRunwayCoords(rdg.cx + 100, rdg.cz + 5, rdg);
    expect(coords.along).toBeCloseTo(100, 4);
    expect(coords.lateral).toBeCloseTo(5, 4);
    expect(findRunwayAt(rdg.cx, rdg.cz + rdg.width)).toBeNull();
  });
});

describe('flight physics', () => {
  test('spawns stationary on Runway 36 facing North', () => {
    const state = createInitialState();
    expect(state.onGround).toBe(true);
    expect(state.crashed).toBe(false);
    expect(state.airspeedKnots).toBeCloseTo(0, 3);
    expect(state.headingDeg).toBeCloseTo(0, 3);
    expect(state.aglFeet).toBeCloseTo(0, 3);
    expect(state.position.y).toBeCloseTo(RUNWAY.elevation + GEAR_HEIGHT, 4);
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
    const state = createInitialState();
    state.onGround = false;
    state.position.set(0, 300, 0);
    state.velocity.set(0, 0, -54); // ~105 kt North

    stepSeconds(state, 10, () => neutralInput({ throttle: 0.62 }));

    expect(state.crashed).toBe(false);
    expect(state.stalling).toBe(false);
    expect(state.airspeedKnots).toBeGreaterThan(90);
    expect(state.airspeedKnots).toBeLessThan(130);
    expect(Math.abs(state.rollDeg)).toBeLessThan(2);
    expect(Math.abs(state.pitchDeg)).toBeLessThan(15);
  });

  test('stall triggers at high pitch & low airspeed and recovers on nose-down + power', () => {
    const state = createInitialState();
    state.onGround = false;
    state.position.set(0, 600, 0);
    state.velocity.set(0, 0, -35); // ~68 kt

    let sawStall = false;
    stepSeconds(state, 6, () => {
      if (state.stalling) sawStall = true;
      return neutralInput({ throttle: 0.05, pitch: 1 });
    });

    expect(sawStall).toBe(true);

    // Recover: nose down + full throttle
    stepSeconds(state, 5, (t) =>
      neutralInput({
        throttle: 1,
        pitch: t < 1.5 ? -0.8 : 0,
      }),
    );

    expect(state.stalling).toBe(false);
    expect(state.airspeedKnots).toBeGreaterThan(60);
  });

  test('right bank produces clockwise heading turn', () => {
    const state = createInitialState();
    state.onGround = false;
    state.position.set(0, 400, 0);
    state.velocity.set(0, 0, -52);

    stepSeconds(state, 5, (t) =>
      neutralInput({
        throttle: 0.75,
        roll: t < 1.0 ? 0.8 : 0,
        pitch: 0.15,
      }),
    );

    expect(state.rollDeg).toBeGreaterThan(10);
    expect(state.headingDeg).toBeGreaterThan(15);
    expect(state.headingDeg).toBeLessThan(180);
  });

  test('positive dihedral gently resists spiral divergence in neutral unassisted flight', () => {
    const state = createInitialState();
    state.onGround = false;
    state.position.set(0, 400, 0);
    state.velocity.set(0, 0, -54);

    stepSeconds(state, 0.8, () => neutralInput({ throttle: 0.65, roll: 0.6 }));
    stepSeconds(state, 0.7, () => neutralInput({ throttle: 0.65 }));
    const settledBank = state.rollDeg;
    expect(settledBank).toBeGreaterThan(18);

    stepSeconds(state, 4, () => neutralInput({ throttle: 0.65 }));
    expect(state.rollDeg).toBeLessThan(settledBank);
    expect(state.rollDeg).toBeGreaterThan(0);
  });

  test('gentle touchdown lands safely while steep dive crashes', () => {
    // Gentle flared landing on runway
    const safeState = createInitialState();
    safeState.onGround = false;
    safeState.position.set(0, RUNWAY.elevation + GEAR_HEIGHT + 3, 200);
    safeState.velocity.set(0, -1.5, -31);

    stepSeconds(safeState, 6, () =>
      neutralInput({
        throttle: 0,
        flaps: 1,
        pitch: safeState.onGround ? 0 : 0.1,
        brake: safeState.onGround,
      }),
    );

    expect(safeState.onGround).toBe(true);
    expect(safeState.crashed).toBe(false);
    expect(safeState.lastTouchdownFpm).not.toBeNull();
    expect(safeState.lastTouchdownFpm!).toBeLessThan(300);
    expect(safeState.lastTouchdown?.airfieldId).toBe('VLY');
    expect(safeState.lastTouchdown?.score).toBeGreaterThanOrEqual(70);

    // Steep crash into runway
    const crashState = createInitialState();
    crashState.onGround = false;
    crashState.position.set(0, RUNWAY.elevation + GEAR_HEIGHT + 5, 200);
    crashState.velocity = new Vector3(0, -18, -45);

    stepSeconds(crashState, 1, () => neutralInput({ throttle: 0 }));

    expect(crashState.crashed).toBe(true);
    expect(crashState.onGround).toBe(true);
  });

  test('wind separates airspeed from groundspeed and drifts aircraft laterally', () => {
    const state = createInitialState();
    state.onGround = false;
    state.position.set(0, 400, 0);
    state.velocity.set(0, 0, -50); // North

    const crosswind = new Vector3(8, 0, 0); // 8 m/s wind blowing East
    stepSeconds(state, 4, () => neutralInput({ throttle: 0.65 }), { wind: crosswind });

    expect(state.position.x).toBeGreaterThan(5);
    expect(Math.abs(state.airspeedKnots - state.groundspeedKnots)).toBeGreaterThan(0.5);
  });

  test('ground effect increases lift close to the runway compared to altitude', () => {
    const lowState = createInitialState();
    lowState.onGround = false;
    lowState.position.set(0, RUNWAY.elevation + GEAR_HEIGHT + 2, 0);
    lowState.velocity.set(0, 0, -34);

    const highState = createInitialState();
    highState.onGround = false;
    highState.position.set(0, RUNWAY.elevation + GEAR_HEIGHT + 120, 0);
    highState.velocity.set(0, 0, -34);

    stepSeconds(lowState, 1, () => neutralInput({ throttle: 0.2, flaps: 1 }));
    stepSeconds(highState, 1, () => neutralInput({ throttle: 0.2, flaps: 1 }));

    expect(lowState.vsiFpm).toBeGreaterThan(highState.vsiFpm);
  });

  test('positive elevator trim pitches nose up and climbs relative to zero trim', () => {
    const neutral = createInitialState();
    neutral.onGround = false;
    neutral.position.set(0, 400, 0);
    neutral.velocity.set(0, 0, -52);

    const trimmedUp = createInitialState();
    trimmedUp.onGround = false;
    trimmedUp.position.set(0, 400, 0);
    trimmedUp.velocity.set(0, 0, -52);

    stepSeconds(neutral, 4, () => neutralInput({ throttle: 0.65, trim: 0 }));
    stepSeconds(trimmedUp, 4, () => neutralInput({ throttle: 0.65, trim: 0.6 }));

    expect(trimmedUp.pitchDeg).toBeGreaterThan(neutral.pitchDeg + 1);
    expect(trimmedUp.position.y).toBeGreaterThan(neutral.position.y + 5);
  });

  test('landing score grades centered runway touchdown higher than off-runway field landing', () => {
    const centered = createInitialState();
    centered.onGround = false;
    centered.position.set(0, RUNWAY.elevation + GEAR_HEIGHT + 2, 480);
    centered.velocity.set(0, -1.0, -30);
    stepSeconds(centered, 5, () => neutralInput({ throttle: 0, flaps: 1, pitch: centered.onGround ? 0 : 0.14 }));

    const offRunway = createInitialState();
    offRunway.onGround = false;
    offRunway.position.set(70, RUNWAY.elevation + GEAR_HEIGHT + 1.5, 200);
    offRunway.velocity.set(0, -1.5, -30);
    stepSeconds(offRunway, 5, () => neutralInput({ throttle: 0, flaps: 1, pitch: offRunway.onGround ? 0 : 0.1 }));

    expect(centered.onGround).toBe(true);
    expect(centered.lastTouchdown?.onRunway).toBe(true);
    expect(centered.lastTouchdown?.score).toBeGreaterThanOrEqual(80);
    expect(offRunway.lastTouchdown?.onRunway).toBe(false);
    expect(offRunway.lastTouchdown?.grade).toBe('OFF-RUNWAY');
    expect(centered.lastTouchdown!.score).toBeGreaterThan(offRunway.lastTouchdown!.score);
  });

  test('spawns aligned on Ridge Strip (RDG) Runway 09 facing East and accelerates down runway', () => {
    const rdg = AIRFIELDS[1];
    const state = createInitialState(rdg);

    expect(state.onGround).toBe(true);
    expect(state.crashed).toBe(false);
    expect(state.headingDeg).toBeCloseTo(90, 3);
    expect(state.position.y).toBeCloseTo(rdg.elevation + GEAR_HEIGHT, 4);
    expect(findRunwayAt(state.position.x, state.position.z)?.id).toBe('RDG');

    const startX = state.position.x;
    stepSeconds(state, 4, () => neutralInput({ throttle: 0.9 }));
    expect(state.crashed).toBe(false);
    expect(state.position.x).toBeGreaterThan(startX + 20);
    expect(Math.abs(state.position.z - rdg.cz)).toBeLessThan(1.5);
  });

  test('taxiing off land into ocean water triggers a crash instead of driving on water', () => {
    // Walk north from Valley island until right before the shoreline (terrainY <= 0)
    let shoreZ = -1400;
    while (getTerrainHeight(0, shoreZ - 5) > 0 && shoreZ > -2200) {
      shoreZ -= 5;
    }
    expect(getTerrainHeight(0, shoreZ)).toBeGreaterThan(0);
    expect(getTerrainHeight(0, shoreZ - 25)).toBeLessThan(0);

    const state = createInitialState();
    state.onGround = true;
    state.position.set(0, getTerrainHeight(0, shoreZ) + GEAR_HEIGHT, shoreZ);
    state.velocity.set(0, 0, -14); // Taxiing north into the ocean

    stepSeconds(state, 3, () => neutralInput({ throttle: 0.4 }));
    expect(state.crashed).toBe(true);
    expect(state.velocity.length()).toBe(0);
  });
});
