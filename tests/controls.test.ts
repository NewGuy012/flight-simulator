import { describe, expect, test } from 'bun:test';
import { createFlightController, shapeKeyboardAxis } from '../src/controls';
import { createInitialState, stepPhysics } from '../src/physics';
import { AIRFIELDS } from '../src/terrain';

const DT = 1 / 120;

function airborneState(y = 400, vz = -54) {
  const state = createInitialState();
  state.onGround = false;
  state.position.set(0, y, 0);
  state.velocity.set(0, 0, vz);
  return state;
}

function stepFlight(
  controller: ReturnType<typeof createFlightController>,
  state: ReturnType<typeof createInitialState>,
  seconds: number,
  keysForTime: (elapsed: number) => string[],
): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    controller.step(state, new Set(keysForTime(i * DT)), DT);
    stepPhysics(state, controller.input, DT);
  }
}

describe('keyboard flight controller', () => {
  test('progressive curve attenuates short taps while preserving full authority', () => {
    expect(shapeKeyboardAxis(0)).toBe(0);
    expect(shapeKeyboardAxis(1)).toBeCloseTo(1, 6);
    expect(shapeKeyboardAxis(-1)).toBeCloseTo(-1, 6);
    expect(shapeKeyboardAxis(0.25)).toBeLessThan(0.16);
    expect(shapeKeyboardAxis(-0.25)).toBeCloseTo(-shapeKeyboardAxis(0.25), 6);
  });

  test('auto-level returns wings smoothly toward level after releasing roll key', () => {
    const ctrl = createFlightController();
    const state = airborneState();
    ctrl.input.throttle = 0.65;

    stepFlight(ctrl, state, 1.0, () => ['KeyD']);
    expect(state.rollDeg).toBeGreaterThan(20);

    stepFlight(ctrl, state, 3.0, () => []);
    expect(Math.abs(state.rollDeg)).toBeLessThan(5);
    expect(state.headingDeg).toBeGreaterThan(3);
  });

  test('soft bank ceiling prevents flipping inverted during sustained roll hold', () => {
    const ctrl = createFlightController();
    const state = airborneState(500);
    ctrl.input.throttle = 0.7;

    stepFlight(ctrl, state, 3.5, () => ['KeyD']);
    expect(state.rollDeg).toBeGreaterThan(30);
    expect(state.rollDeg).toBeLessThan(43);
    expect(Math.abs(state.pitchDeg)).toBeLessThan(4);
  });

  test('pitch hold arrests overshoot after releasing pitch key and holds climb attitude', () => {
    const ctrl = createFlightController();
    const state = airborneState();
    ctrl.input.throttle = 0.75;

    stepFlight(ctrl, state, 0.35, () => ['KeyS']);
    const pitchAtRelease = state.pitchDeg;

    let maxPitch = pitchAtRelease;
    const steps = Math.round(2.5 / DT);
    for (let i = 0; i < steps; i++) {
      ctrl.step(state, new Set(), DT);
      stepPhysics(state, ctrl.input, DT);
      if (state.pitchDeg > maxPitch) maxPitch = state.pitchDeg;
    }

    expect(maxPitch - pitchAtRelease).toBeLessThan(3.0);
    expect(state.pitchDeg).toBeGreaterThan(2.0);
    expect(state.pitchDeg).toBeLessThan(8.0);
  });

  test('AoA protection avoids stall during hands-off idle glide in assist mode', () => {
    const ctrl = createFlightController();
    const state = airborneState(600);

    stepFlight(ctrl, state, 10, () => []);
    expect(state.stalling).toBe(false);
    expect(state.aoaDeg).toBeLessThan(14);
  });

  test('manual mode allows steep roll and supports throttle keys & rapid surface centering', () => {
    const ctrl = createFlightController();
    expect(ctrl.toggleAssist()).toBe(false);
    expect(ctrl.getControlMode()).toBe('manual');

    const state = airborneState(500);
    ctrl.input.throttle = 0.7;
    stepFlight(ctrl, state, 1.5, () => ['KeyD']);
    expect(state.rollDeg).toBeGreaterThan(48);

    ctrl.reset();
    ctrl.step(state, new Set(['KeyX']), 0.5);
    const raised = ctrl.input.throttle;
    expect(raised).toBeGreaterThan(0.25);

    ctrl.step(state, new Set(['KeyZ']), 0.5);
    expect(ctrl.input.throttle).toBeLessThan(raised);

    ctrl.step(state, new Set(['PageUp']), 0.5);
    expect(ctrl.input.throttle).toBeGreaterThan(0.25);
    ctrl.step(state, new Set(['PageDown']), 0.5);
    expect(ctrl.input.throttle).toBeCloseTo(0, 4);

    ctrl.step(state, new Set(['KeyS']), 0.3);
    expect(ctrl.input.pitch).toBeGreaterThan(0.5);
    ctrl.step(state, new Set(), 0.08);
    expect(ctrl.input.pitch).toBeCloseTo(0, 4);

    // KeyB engages brakes/airbrake while Space is reserved for missile launch
    ctrl.step(state, new Set(['KeyB']), DT);
    expect(ctrl.input.brake).toBe(true);
    ctrl.step(state, new Set(['Space']), DT);
    expect(ctrl.input.brake).toBe(false);
  });

  test('gamepad input yields assist, reports mode, and resumes keyboard assist on input or disconnect', () => {
    const ctrl = createFlightController();
    const state = airborneState();
    expect(ctrl.getControlMode()).toBe('assist');

    ctrl.step(state, new Set(), DT, {
      roll: 0.4,
      pitch: -0.2,
      yaw: 0.1,
      throttleUp: 0,
      throttleDown: 0,
      brake: false,
    });
    expect(ctrl.getControlMode()).toBe('gamepad');
    expect(ctrl.input.roll).toBeCloseTo(0.4, 5);
    expect(ctrl.input.pitch).toBeCloseTo(-0.2, 5);
    expect(ctrl.input.yaw).toBeCloseTo(0.1, 5);

    ctrl.step(state, new Set(['KeyD']), DT, {
      roll: 0,
      pitch: 0,
      yaw: 0,
      throttleUp: 0,
      throttleDown: 0,
      brake: false,
    });
    expect(ctrl.getControlMode()).toBe('assist');
    expect(ctrl.input.roll).toBeGreaterThan(0);
    expect(ctrl.input.pitch).not.toBe(-0.2);

    ctrl.step(state, new Set(), DT, {
      roll: 0.35,
      pitch: 0,
      yaw: 0,
      throttleUp: 0,
      throttleDown: 0,
      brake: false,
    });
    expect(ctrl.getControlMode()).toBe('gamepad');

    ctrl.step(state, new Set(), DT, undefined);
    expect(ctrl.getControlMode()).toBe('assist');
  });

  test('jet fighter assist envelope supports steep fighter bank and auto-levels smoothly', () => {
    const ctrl = createFlightController();
    const jet = createInitialState(AIRFIELDS[0], 'jet');
    jet.onGround = false;
    jet.position.set(0, 1000, 0);
    jet.velocity.set(0, 0, -210);
    ctrl.input.throttle = 0.65;

    stepFlight(ctrl, jet, 3.0, () => ['KeyD']);
    expect(jet.rollDeg).toBeGreaterThan(55);
    expect(jet.rollDeg).toBeLessThan(72);

    stepFlight(ctrl, jet, 3.0, () => []);
    expect(Math.abs(jet.rollDeg)).toBeLessThan(4);

    // Steep fighter climb hold under afterburner
    ctrl.input.throttle = 1.0;
    stepFlight(ctrl, jet, 2.5, () => ['KeyS']);
    expect(jet.pitchDeg).toBeGreaterThan(28);
    expect(jet.pitchDeg).toBeLessThan(46);
  });
});
