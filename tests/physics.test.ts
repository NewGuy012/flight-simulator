import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { createInitialState, GEAR_HEIGHT, stepPhysics, type ControlInput } from '../src/physics';
import { getTerrainHeight, isOnRunway, RUNWAY } from '../src/terrain';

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
): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    stepPhysics(state, inputFn(i * DT), DT);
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
        pitch: safeState.onGround ? 0 : 0.15,
        brake: safeState.onGround,
      }),
    );

    expect(safeState.onGround).toBe(true);
    expect(safeState.crashed).toBe(false);
    expect(safeState.lastTouchdownFpm).not.toBeNull();
    expect(safeState.lastTouchdownFpm!).toBeLessThan(400);

    // Steep crash into runway
    const crashState = createInitialState();
    crashState.onGround = false;
    crashState.position.set(0, RUNWAY.elevation + GEAR_HEIGHT + 5, 200);
    crashState.velocity = new Vector3(0, -18, -45);

    stepSeconds(crashState, 1, () => neutralInput({ throttle: 0 }));

    expect(crashState.crashed).toBe(true);
    expect(crashState.onGround).toBe(true);
  });
});
