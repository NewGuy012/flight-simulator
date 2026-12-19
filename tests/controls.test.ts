import { describe, expect, test } from 'bun:test';
import { applySoftLimit, createFlightController, deadzone } from '../src/controls';
import { createInitialState, stepPhysics } from '../src/physics';
import { AIRFIELDS } from '../src/terrain';

const DT = 1 / 120;

function airborneState(y = 400, vz = -54, aircraft: 'prop' | 'jet' | 'vtol' = 'prop') {
  const state = createInitialState(AIRFIELDS[0], aircraft);
  state.onGround = false;
  state.position.set(0, y, 0);
  state.velocity.set(0, 0, vz);
  return state;
}

function stepFlight(
  controller: ReturnType<typeof createFlightController>,
  state: ReturnType<typeof createInitialState>,
  seconds: number,
  keysForTime: () => string[],
): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    controller.step(state, new Set(keysForTime()), DT);
    stepPhysics(state, controller.input, DT);
  }
}

describe('flight controller', () => {
  test('shapes keyboard axis progressively and enforces roll/pitch/AoA assist limits', () => {
    // Gentle keyboard tap yields progressive response below linear proportionality
    const tapCtrl = createFlightController();
    const tapState = airborneState();
    tapCtrl.step(tapState, new Set(['KeyW']), 0.05);
    const tapVal = tapCtrl.input.pitch;
    expect(Math.abs(tapVal)).toBeGreaterThan(0);
    expect(Math.abs(tapVal)).toBeLessThan(0.16);
    tapCtrl.reset();
    const negTapState = airborneState();
    tapCtrl.step(negTapState, new Set(['KeyS']), 0.05);
    expect(tapCtrl.input.pitch).toBeCloseTo(-tapVal, 6);

    const ctrl = createFlightController();
    const state = airborneState();
    ctrl.input.throttle = 0.65;
    stepFlight(ctrl, state, 1.0, () => ['KeyD']);
    expect(state.rollDeg).toBeGreaterThan(20);
    stepFlight(ctrl, state, 3.0, () => []);
    expect(Math.abs(state.rollDeg)).toBeLessThan(5);

    const bankCap = airborneState(500);
    ctrl.reset({ throttle: 0.7 });
    stepFlight(ctrl, bankCap, 3.5, () => ['KeyD']);
    expect(bankCap.rollDeg).toBeGreaterThan(30);
    expect(bankCap.rollDeg).toBeLessThan(43);

    const pitchCtrl = createFlightController();
    const pitchState = airborneState();
    pitchCtrl.input.throttle = 0.75;
    stepFlight(pitchCtrl, pitchState, 0.35, () => ['KeyS']);
    const pitchAtRelease = pitchState.pitchDeg;
    let maxPitch = pitchAtRelease;
    for (let i = 0; i < Math.round(2.5 / DT); i++) {
      pitchCtrl.step(pitchState, new Set(), DT);
      stepPhysics(pitchState, pitchCtrl.input, DT);
      if (pitchState.pitchDeg > maxPitch) maxPitch = pitchState.pitchDeg;
    }
    expect(maxPitch - pitchAtRelease).toBeLessThan(3.0);
    expect(pitchState.pitchDeg).toBeGreaterThan(2.0);
    expect(pitchState.pitchDeg).toBeLessThan(8.0);

    const glide = airborneState(600);
    stepFlight(createFlightController(), glide, 10, () => []);
    expect(glide.stalling).toBe(false);
    expect(glide.aoaDeg).toBeLessThan(14);
  });

  test('supports manual mode, throttle/brake keys, jet assist envelope, and sanitized gamepad input', () => {
    const ctrl = createFlightController();
    expect(ctrl.toggleAssist()).toBe(false);
    expect(ctrl.getControlMode()).toBe('manual');

    const state = airborneState(500);
    ctrl.input.throttle = 0.7;
    stepFlight(ctrl, state, 1.5, () => ['KeyD']);
    expect(state.rollDeg).toBeGreaterThan(48);

    ctrl.reset();
    ctrl.step(state, new Set(['KeyX']), 0.5);
    expect(ctrl.input.throttle).toBeGreaterThan(0.25);
    ctrl.step(state, new Set(['PageDown']), 1.0);
    expect(ctrl.input.throttle).toBeCloseTo(0, 4);

    ctrl.step(state, new Set(['KeyS']), 0.3);
    expect(ctrl.input.pitch).toBeGreaterThan(0.5);
    ctrl.step(state, new Set(), 0.08);
    expect(ctrl.input.pitch).toBeCloseTo(0, 4);

    ctrl.step(state, new Set(['KeyB']), DT);
    expect(ctrl.input.brake).toBe(true);
    ctrl.step(state, new Set(['Space']), DT);
    expect(ctrl.input.brake).toBe(false);

    // Gamepad yields assist, clamps malformed/NaN axes safely, and resumes on keyboard or disconnect
    ctrl.toggleAssist();
    ctrl.step(state, new Set(), DT, {
      roll: 4.5,
      pitch: Number.NaN,
      yaw: 0.1,
      throttleUp: Number.POSITIVE_INFINITY,
      throttleDown: 0,
      brake: false,
    });
    expect(ctrl.getControlMode()).toBe('gamepad');
    expect(ctrl.input.roll).toBe(1);
    expect(ctrl.input.pitch).toBe(0);
    expect(Number.isFinite(ctrl.input.throttle)).toBe(true);

    ctrl.step(state, new Set(['KeyD']), DT, {
      roll: 0,
      pitch: 0,
      yaw: 0,
      throttleUp: 0,
      throttleDown: 0,
      brake: false,
    });
    expect(ctrl.getControlMode()).toBe('assist');
    ctrl.step(state, new Set(), DT, { roll: 0.35, pitch: 0, yaw: 0, throttleUp: 0, throttleDown: 0, brake: false });
    expect(ctrl.getControlMode()).toBe('gamepad');
    ctrl.step(state, new Set(), DT, undefined);
    expect(ctrl.getControlMode()).toBe('assist');

    const jetCtrl = createFlightController();
    const jet = airborneState(1000, -210, 'jet');
    jetCtrl.input.throttle = 0.65;
    stepFlight(jetCtrl, jet, 3.0, () => ['KeyD']);
    expect(jet.rollDeg).toBeGreaterThan(55);
    expect(jet.rollDeg).toBeLessThan(72);
    stepFlight(jetCtrl, jet, 3.0, () => []);
    expect(Math.abs(jet.rollDeg)).toBeLessThan(4);
  });

  test('cycles and slews VTOL nozzles cleanly and suppresses AoA protection during hover', () => {
    const ctrl = createFlightController();
    const vtol = airborneState(350, -8, 'vtol');

    expect(ctrl.cycleNozzlePreset(90)).toBe(45);
    expect(ctrl.cycleNozzlePreset(90)).toBe(90);
    expect(ctrl.cycleNozzlePreset(90)).toBe(0);
    // Partial maxDeg (< 68) wraps cleanly back to 0 instead of sticking
    expect(ctrl.cycleNozzlePreset(45)).toBe(45);
    expect(ctrl.cycleNozzlePreset(45)).toBe(0);
    expect(ctrl.cycleNozzlePreset(Number.NaN)).toBe(0);
    expect(ctrl.cycleNozzlePreset(0)).toBe(0);

    // Continuous Semicolon (down toward 90°) / Quote (aft toward 0°) slew clamped to [0, 90]
    ctrl.step(vtol, new Set(['Semicolon']), 0.5);
    expect(ctrl.input.nozzleTargetDeg).toBeCloseTo(19, 1);
    ctrl.step(vtol, new Set(['Quote']), 0.25);
    expect(ctrl.input.nozzleTargetDeg).toBeCloseTo(9.5, 1);

    // Hover AoA suppression: nose-up pitch stick should not get zeroed out by AoA limiter when nozzle >= 35
    vtol.aoaDeg = 28;
    vtol.nozzleDeg = 90;
    ctrl.reset({ nozzleTargetDeg: 90, throttle: 0.7 });
    ctrl.step(vtol, new Set(['KeyS']), 0.2);
    expect(ctrl.input.pitch).toBeGreaterThan(0.3);

    // Non-hover AoA protection clamps active nose-up stick when exceeding assistAoaProtectDeg
    vtol.nozzleDeg = 0;
    ctrl.reset({ nozzleTargetDeg: 0, throttle: 0.7 });
    ctrl.step(vtol, new Set(['KeyS']), 0.2);
    expect(ctrl.input.pitch).toBeLessThanOrEqual(0);
  });

  test('applies monotonic soft limit, symmetric deadzone, flaps/trim, and inverted assist guard', () => {
    expect(deadzone(0.05)).toBe(0);
    expect(deadzone(Number.NaN)).toBe(0);
    expect(deadzone(-0.5)).toBeCloseTo(-deadzone(0.5), 6);
    expect(deadzone(1)).toBeCloseTo(1, 6);

    let prev = applySoftLimit(1, 0.45, 0, 0.5, 0.8, 1.5);
    for (const angle of [0.55, 0.75, 0.8, 0.9, 1.05]) {
      const next = applySoftLimit(1, angle, 0, 0.5, 0.8, 1.5);
      expect(next).toBeLessThanOrEqual(prev + 1e-6);
      prev = next;
    }
    expect(prev).toBeLessThan(0);

    const ctrl = createFlightController();
    const state = airborneState(600, -54, 'prop');
    ctrl.toggleFlaps();
    ctrl.step(state, new Set(['BracketRight']), 0.5);
    expect(ctrl.input.flaps).toBeGreaterThan(0.6);
    expect(ctrl.input.trim).toBeGreaterThan(0.1);
    ctrl.toggleFlaps();
    ctrl.resetTrim();
    ctrl.step(state, new Set(), 0.5);
    expect(ctrl.input.flaps).toBeLessThan(0.3);
    expect(ctrl.input.trim).toBe(0);

    // Deeply inverted craft disables assist attitude hold so pitch damps instead of pulling down
    state.rollDeg = 175;
    state.angularVel.set(0.4, 0, 0);
    ctrl.step(state, new Set(), DT);
    expect(ctrl.input.pitch).toBeLessThan(0);
  });
});
