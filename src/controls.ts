import type { ControlInput, FlightState } from './physics';

const DEG2RAD = Math.PI / 180;

const PITCH_RAMP_IN_RATE = 3.4;
const ROLL_RAMP_IN_RATE = 4.0;
const YAW_RAMP_IN_RATE = 3.4;
const RELEASE_RATE = 18.0;
const THROTTLE_RATE = 0.65;

const SOFT_BANK_START_RAD = 28 * DEG2RAD;
const MAX_ASSIST_BANK_RAD = 38 * DEG2RAD;
const SOFT_PITCH_START_RAD = 12 * DEG2RAD;
const MAX_ASSIST_PITCH_RAD = 18 * DEG2RAD;
const INVERTED_GUARD_RAD = 75 * DEG2RAD;

const PITCH_DOWN_KEYS = ['KeyW', 'ArrowUp'] as const;
const PITCH_UP_KEYS = ['KeyS', 'ArrowDown'] as const;
const ROLL_LEFT_KEYS = ['KeyA', 'ArrowLeft'] as const;
const ROLL_RIGHT_KEYS = ['KeyD', 'ArrowRight'] as const;
const YAW_LEFT_KEYS = ['KeyQ'] as const;
const YAW_RIGHT_KEYS = ['KeyE'] as const;
const THROTTLE_UP_KEYS = ['KeyX', 'ShiftLeft', 'ShiftRight', 'Equal', 'NumpadAdd', 'PageUp'] as const;
const THROTTLE_DOWN_KEYS = ['KeyZ', 'ControlLeft', 'ControlRight', 'Minus', 'NumpadSubtract', 'PageDown'] as const;
const BRAKE_KEYS = ['KeyB', 'Space'] as const;

export interface GamepadInput {
  roll: number;
  pitch: number;
  yaw: number;
  throttleUp: number;
  throttleDown: number;
  brake: boolean;
}

export type ControlMode = 'assist' | 'manual' | 'gamepad';

export interface FlightController {
  readonly input: ControlInput;
  isAssistEnabled(): boolean;
  getControlMode(): ControlMode;
  toggleAssist(): boolean;
  setAssist(enabled: boolean, state?: FlightState): void;
  toggleFlaps(): void;
  resetTrim(assistLevel?: boolean): void;
  reset(): void;
  step(state: FlightState, keys: ReadonlySet<string>, dt: number, pad?: GamepadInput): void;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  return Math.abs(diff) <= maxDelta ? target : current + Math.sign(diff) * maxDelta;
}

function hasAnyKey(keys: ReadonlySet<string>, codes: readonly string[]): boolean {
  for (const code of codes) {
    if (keys.has(code)) return true;
  }
  return false;
}

/**
 * Applies a progressive non-linear response curve to keyboard axes so short taps
 * give fine, precise adjustments while sustained holds reach full authority.
 */
export function shapeKeyboardAxis(v: number): number {
  return Math.sign(v) * (0.45 * Math.abs(v) + 0.55 * v * v);
}

/** Applies a symmetric analog deadzone with smooth rescaling from 0..1. */
export function deadzone(v: number, dz = 0.08): number {
  if (Math.abs(v) <= dz) return 0;
  return ((Math.abs(v) - dz) / (1 - dz)) * Math.sign(v);
}

function stepKeyboardAxis(current: number, target: number, rampInRate: number, dt: number): number {
  const releasingOrReversing = target === 0 || target * current < 0;
  const rate = releasingOrReversing ? RELEASE_RATE : rampInRate;
  return moveToward(current, target, rate * dt);
}

function applySoftLimit(
  cmd: number,
  angle: number,
  angleRate: number,
  softStart: number,
  maxAngle: number,
  resistGain = 0,
): number {
  const pred = angle + angleRate * 0.22;
  const span = maxAngle - softStart;
  if (cmd > 0 && pred > softStart) {
    const t = clamp((pred - softStart) / span, 0, 1.3);
    const resist = resistGain > 0 ? clamp(maxAngle - angle, -0.3, 0.3) * resistGain : 0;
    return clamp(cmd * (1 - t) + resist, -0.35, 1);
  }
  if (cmd < 0 && pred < -softStart) {
    const t = clamp((-pred - softStart) / span, 0, 1.3);
    const resist = resistGain > 0 ? clamp(-maxAngle - angle, -0.3, 0.3) * resistGain : 0;
    return clamp(cmd * (1 - t) + resist, -1, 0.35);
  }
  return cmd;
}

/**
 * Creates a keyboard-friendly flight controller with progressive axis shaping
 * and toggleable Flight Assist (auto-level, pitch hold, turn compensation, and
 * soft bank/pitch/AoA envelope protection).
 */
export function createFlightController(): FlightController {
  const input: ControlInput = {
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0,
    flaps: 0,
    brake: false,
    trim: 0,
  };

  let assistEnabled = true;
  let activeSource: 'keyboard' | 'gamepad' = 'keyboard';
  let kbPitch = 0;
  let kbRoll = 0;
  let kbYaw = 0;
  let targetFlaps = 0;
  let trimSetting = 0;
  let targetPitchRad = 0;
  let pitchHoldActive = false;
  let settlingPitch = false;

  function clampAssistPitch(rad: number): number {
    return clamp(rad, -MAX_ASSIST_PITCH_RAD, MAX_ASSIST_PITCH_RAD);
  }

  function resetPitchHold(): void {
    pitchHoldActive = false;
    settlingPitch = false;
  }

  function computeAssistRoll(rollOut: number, kbRollTarget: number, state: FlightState): number {
    const rollRad = state.rollDeg * DEG2RAD;
    if (kbRollTarget !== 0) {
      return applySoftLimit(
        rollOut,
        rollRad,
        -state.angularVel.z,
        SOFT_BANK_START_RAD,
        MAX_ASSIST_BANK_RAD,
        1.5,
      );
    }
    const levelCmd = clamp(-1.1 * rollRad + 0.28 * state.angularVel.z, -0.55, 0.55);
    return clamp(rollOut + levelCmd, -1, 1);
  }

  function computeAssistPitch(
    pitchOut: number,
    kbPitchTarget: number,
    trimDir: number,
    state: FlightState,
    dt: number,
  ): number {
    const pitchRad = state.pitchDeg * DEG2RAD;
    const rollRad = state.rollDeg * DEG2RAD;

    // Suppress attitude hold while deeply inverted until auto-level recovers wings
    if (Math.abs(rollRad) > INVERTED_GUARD_RAD) {
      resetPitchHold();
      return clamp(pitchOut - 0.5 * state.angularVel.x, -1, 1);
    }

    if (kbPitchTarget !== 0) {
      settlingPitch = true;
      pitchHoldActive = false;
      targetPitchRad = clampAssistPitch(pitchRad);
      return applySoftLimit(
        pitchOut,
        pitchRad,
        state.angularVel.x,
        SOFT_PITCH_START_RAD,
        MAX_ASSIST_PITCH_RAD,
      );
    }

    if (settlingPitch) {
      targetPitchRad = clampAssistPitch(pitchRad);
      if (Math.abs(state.angularVel.x) < 0.04 && Math.abs(kbPitch) < 0.02) {
        settlingPitch = false;
        pitchHoldActive = true;
      } else {
        return clamp(pitchOut - 0.95 * state.angularVel.x, -1, 1);
      }
    }

    if (!pitchHoldActive) {
      targetPitchRad = clampAssistPitch(pitchRad);
      pitchHoldActive = true;
    }
    if (trimDir !== 0) {
      targetPitchRad = clampAssistPitch(targetPitchRad + trimDir * (8 * DEG2RAD) * dt);
    }

    const pitchErr = targetPitchRad - pitchRad;
    const bankGain = 1 / Math.max(0.55, Math.cos(rollRad));
    const turnLiftComp = 0.24 * (1 - Math.cos(rollRad));
    let holdCmd = clamp(2.8 * pitchErr * bankGain + turnLiftComp - 0.72 * state.angularVel.x, -0.65, 0.65);

    // AoA protection yields pitch hold near stall so low throttle won't stall hands-off
    if (state.aoaDeg > 13.0) {
      const excess = (state.aoaDeg - 13.0) / 3.0;
      holdCmd = Math.min(holdCmd, -0.35 * excess);
      targetPitchRad = Math.min(targetPitchRad, pitchRad - 1.5 * DEG2RAD);
    }
    return clamp(pitchOut + holdCmd, -1, 1);
  }

  return {
    input,

    isAssistEnabled(): boolean {
      return assistEnabled;
    },

    getControlMode(): ControlMode {
      if (activeSource === 'gamepad') return 'gamepad';
      return assistEnabled ? 'assist' : 'manual';
    },

    toggleAssist(): boolean {
      assistEnabled = !assistEnabled;
      resetPitchHold();
      return assistEnabled;
    },

    setAssist(enabled: boolean, state?: FlightState): void {
      assistEnabled = enabled;
      resetPitchHold();
      if (enabled && state && !state.onGround) {
        targetPitchRad = clampAssistPitch(state.pitchDeg * DEG2RAD);
        pitchHoldActive = true;
      }
    },

    toggleFlaps(): void {
      targetFlaps = targetFlaps > 0.5 ? 0 : 1;
    },

    resetTrim(assistLevel = true): void {
      trimSetting = 0;
      input.trim = 0;
      if (assistEnabled && assistLevel) {
        targetPitchRad = 0;
        pitchHoldActive = true;
        settlingPitch = false;
      }
    },

    reset(): void {
      input.pitch = 0;
      input.roll = 0;
      input.yaw = 0;
      input.throttle = 0;
      input.flaps = 0;
      input.trim = 0;
      input.brake = false;
      kbPitch = 0;
      kbRoll = 0;
      kbYaw = 0;
      targetFlaps = 0;
      trimSetting = 0;
      targetPitchRad = 0;
      activeSource = 'keyboard';
      resetPitchHold();
    },

    step(state: FlightState, keys: ReadonlySet<string>, dt: number, pad?: GamepadInput): void {
      const kbPitchTarget = (hasAnyKey(keys, PITCH_UP_KEYS) ? 1 : 0) - (hasAnyKey(keys, PITCH_DOWN_KEYS) ? 1 : 0);
      const kbRollTarget = (hasAnyKey(keys, ROLL_RIGHT_KEYS) ? 1 : 0) - (hasAnyKey(keys, ROLL_LEFT_KEYS) ? 1 : 0);
      const kbYawTarget = (hasAnyKey(keys, YAW_RIGHT_KEYS) ? 1 : 0) - (hasAnyKey(keys, YAW_LEFT_KEYS) ? 1 : 0);
      const trimDir = (keys.has('BracketRight') ? 1 : 0) - (keys.has('BracketLeft') ? 1 : 0);

      const thrUp = hasAnyKey(keys, THROTTLE_UP_KEYS) ? 1 : 0;
      const thrDown = hasAnyKey(keys, THROTTLE_DOWN_KEYS) ? 1 : 0;
      const padThrUp = pad && pad.throttleUp > 0.1 ? pad.throttleUp : 0;
      const padThrDown = pad && pad.throttleDown > 0.1 ? pad.throttleDown : 0;
      input.throttle = clamp(
        input.throttle + (Math.max(thrUp, padThrUp) - Math.max(thrDown, padThrDown)) * THROTTLE_RATE * dt,
        0,
        1,
      );

      trimSetting = clamp(trimSetting + trimDir * 0.35 * dt, -1, 1);
      input.trim = trimSetting;
      input.flaps = moveToward(input.flaps, targetFlaps, 1.5 * dt);
      input.brake = hasAnyKey(keys, BRAKE_KEYS) || Boolean(pad?.brake);

      if (!pad || kbPitchTarget !== 0 || kbRollTarget !== 0 || kbYawTarget !== 0 || trimDir !== 0) {
        activeSource = 'keyboard';
      } else if (Math.abs(pad.pitch) > 0 || Math.abs(pad.roll) > 0 || Math.abs(pad.yaw) > 0) {
        activeSource = 'gamepad';
      }

      kbPitch = stepKeyboardAxis(kbPitch, kbPitchTarget, PITCH_RAMP_IN_RATE, dt);
      kbRoll = stepKeyboardAxis(kbRoll, kbRollTarget, ROLL_RAMP_IN_RATE, dt);
      kbYaw = stepKeyboardAxis(kbYaw, kbYawTarget, YAW_RAMP_IN_RATE, dt);

      if (activeSource === 'gamepad' && pad) {
        input.pitch = pad.pitch;
        input.roll = pad.roll;
        input.yaw = pad.yaw;
        resetPitchHold();
        return;
      }

      const pitchOut = shapeKeyboardAxis(kbPitch);
      const rollOut = shapeKeyboardAxis(kbRoll);
      const yawOut = shapeKeyboardAxis(kbYaw);

      if (!assistEnabled || state.onGround) {
        if (state.onGround) {
          targetPitchRad = 0;
          resetPitchHold();
        }
        input.pitch = pitchOut;
        input.roll = rollOut;
        input.yaw = yawOut;
        return;
      }

      input.roll = computeAssistRoll(rollOut, kbRollTarget, state);
      input.pitch = computeAssistPitch(pitchOut, kbPitchTarget, trimDir, state, dt);
      input.yaw = yawOut;
    },
  };
}
