import { getAircraftDef, type AircraftDef } from './aircraft';
import { clamp, DEG2RAD } from './math';
import type { ControlInput, FlightState } from './physics';

const PITCH_RAMP_IN_RATE = 3.4;
const ROLL_RAMP_IN_RATE = 4.0;
const YAW_RAMP_IN_RATE = 3.4;
const RELEASE_RATE = 18.0;
const THROTTLE_RATE = 0.65;

const INVERTED_GUARD_RAD = 75 * DEG2RAD;

const PITCH_DOWN_KEYS = ['KeyW', 'ArrowUp'] as const;
const PITCH_UP_KEYS = ['KeyS', 'ArrowDown'] as const;
const ROLL_LEFT_KEYS = ['KeyA', 'ArrowLeft'] as const;
const ROLL_RIGHT_KEYS = ['KeyD', 'ArrowRight'] as const;
const THROTTLE_UP_KEYS = ['KeyX', 'ShiftLeft', 'ShiftRight', 'Equal', 'NumpadAdd', 'PageUp'] as const;
const THROTTLE_DOWN_KEYS = ['KeyZ', 'ControlLeft', 'ControlRight', 'Minus', 'NumpadSubtract', 'PageDown'] as const;

function sanitizeAxis(v: number, min = -1): number {
  return Number.isFinite(v) ? clamp(v, min, 1) : 0;
}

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
  getControlMode(): ControlMode;
  toggleAssist(): boolean;
  toggleFlaps(): void;
  adjustNozzle(deltaDeg: number, maxDeg?: number): number;
  cycleNozzlePreset(maxDeg?: number): number;
  resetTrim(): void;
  reset(opts?: { throttle?: number; flaps?: number; nozzleTargetDeg?: number }): void;
  step(state: FlightState, keys: ReadonlySet<string>, dt: number, pad?: GamepadInput): void;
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

// Progressive curve: fine adjustments on short taps, full authority on sustained holds
export function shapeKeyboardAxis(v: number): number {
  return Math.sign(v) * (0.45 * Math.abs(v) + 0.55 * v * v);
}

export function deadzone(v: number, dz = 0.08): number {
  if (Math.abs(v) <= dz) return 0;
  return ((Math.abs(v) - dz) / (1 - dz)) * Math.sign(v);
}

function stepKeyboardAxis(current: number, target: number, rampInRate: number, dt: number): number {
  const rate = target === 0 || target * current < 0 ? RELEASE_RATE : rampInRate;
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
  const sign = Math.sign(cmd);
  if (sign === 0) return cmd;
  const pred = angle + angleRate * 0.22;
  if (sign * pred <= softStart) return cmd;

  const t = clamp((sign * pred - softStart) / (maxAngle - softStart), 0, 1.3);
  const resist = resistGain > 0 ? clamp(sign * maxAngle - angle, -0.3, 0.3) * resistGain : 0;
  const out = cmd * (1 - t) + resist;
  return sign > 0 ? clamp(out, -0.35, 1) : clamp(out, -1, 0.35);
}

export function createFlightController(): FlightController {
  const input: ControlInput = {
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0,
    flaps: 0,
    brake: false,
    trim: 0,
    nozzleTargetDeg: 0,
  };

  let assistEnabled = true;
  let activeSource: 'keyboard' | 'gamepad' = 'keyboard';
  let kbPitch = 0;
  let kbRoll = 0;
  let kbYaw = 0;
  let targetFlaps = 0;
  let targetPitchRad = 0;
  let nozzleTargetDeg = 0;
  let pitchHold: 'off' | 'settling' | 'active' = 'off';

  function clampAssistPitch(rad: number, aircraft: AircraftDef): number {
    return clamp(rad, -aircraft.assistMaxPitchRad, aircraft.assistMaxPitchRad);
  }

  function computeAssistRoll(
    rollOut: number,
    kbRollTarget: number,
    state: FlightState,
    aircraft: AircraftDef,
  ): number {
    const rollRad = state.rollDeg * DEG2RAD;
    if (kbRollTarget !== 0) {
      return applySoftLimit(
        rollOut,
        rollRad,
        -state.angularVel.z,
        aircraft.assistSoftBankRad,
        aircraft.assistMaxBankRad,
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
    aircraft: AircraftDef,
    dt: number,
  ): number {
    const pitchRad = state.pitchDeg * DEG2RAD;
    const rollRad = state.rollDeg * DEG2RAD;
    const invertedGuard = Math.max(INVERTED_GUARD_RAD, aircraft.assistMaxBankRad + 12 * DEG2RAD);

    // Suppress attitude hold while deeply inverted until auto-level recovers wings
    if (Math.abs(rollRad) > invertedGuard) {
      pitchHold = 'off';
      return clamp(pitchOut - 0.5 * state.angularVel.x, -1, 1);
    }

    if (kbPitchTarget !== 0) {
      pitchHold = 'settling';
      targetPitchRad = clampAssistPitch(pitchRad, aircraft);
      return applySoftLimit(
        pitchOut,
        pitchRad,
        state.angularVel.x,
        aircraft.assistSoftPitchRad,
        aircraft.assistMaxPitchRad,
      );
    }

    if (pitchHold === 'settling') {
      targetPitchRad = clampAssistPitch(pitchRad, aircraft);
      if (Math.abs(state.angularVel.x) < 0.04 && Math.abs(kbPitch) < 0.02) {
        pitchHold = 'active';
      } else {
        return clamp(pitchOut - 0.95 * state.angularVel.x, -1, 1);
      }
    }

    if (pitchHold === 'off') {
      targetPitchRad = clampAssistPitch(pitchRad, aircraft);
      pitchHold = 'active';
    }
    if (trimDir !== 0) {
      targetPitchRad = clampAssistPitch(targetPitchRad + trimDir * (8 * DEG2RAD) * dt, aircraft);
    }

    const pitchErr = targetPitchRad - pitchRad;
    const bankGain = 1 / Math.max(0.55, Math.cos(rollRad));
    const turnLiftComp = 0.24 * (1 - Math.cos(rollRad));
    let holdCmd = clamp(2.8 * pitchErr * bankGain + turnLiftComp - 0.72 * state.angularVel.x, -0.65, 0.65);

    // AoA protection yields pitch hold near stall (suppressed during VTOL hover)
    const inVtolHover = aircraft.vtolMaxNozzleDeg > 0 && (state.nozzleDeg ?? 0) >= 35;
    if (!inVtolHover && state.aoaDeg > aircraft.assistAoaProtectDeg) {
      holdCmd = Math.min(
        holdCmd,
        -0.35 * ((state.aoaDeg - aircraft.assistAoaProtectDeg) / aircraft.assistAoaProtectSpanDeg),
      );
      targetPitchRad = Math.min(targetPitchRad, pitchRad - 1.5 * DEG2RAD);
    }
    return clamp(pitchOut + holdCmd, -1, 1);
  }

  return {
    input,

    getControlMode(): ControlMode {
      if (activeSource === 'gamepad') return 'gamepad';
      return assistEnabled ? 'assist' : 'manual';
    },

    toggleAssist(): boolean {
      assistEnabled = !assistEnabled;
      pitchHold = 'off';
      return assistEnabled;
    },

    toggleFlaps(): void {
      targetFlaps = targetFlaps > 0.5 ? 0 : 1;
    },

    adjustNozzle(deltaDeg: number, maxDeg = 90): number {
      nozzleTargetDeg = clamp(nozzleTargetDeg + deltaDeg, 0, maxDeg);
      input.nozzleTargetDeg = nozzleTargetDeg;
      return nozzleTargetDeg;
    },

    cycleNozzlePreset(maxDeg = 90): number {
      if (maxDeg <= 0) {
        nozzleTargetDeg = 0;
      } else if (nozzleTargetDeg < 22) {
        nozzleTargetDeg = Math.min(45, maxDeg);
      } else if (nozzleTargetDeg < 68) {
        nozzleTargetDeg = maxDeg;
      } else {
        nozzleTargetDeg = 0;
      }
      input.nozzleTargetDeg = nozzleTargetDeg;
      return nozzleTargetDeg;
    },

    resetTrim(): void {
      input.trim = 0;
      if (assistEnabled) {
        targetPitchRad = 0;
        pitchHold = 'active';
      }
    },

    reset(opts?: { throttle?: number; flaps?: number; nozzleTargetDeg?: number }): void {
      const initThr = clamp(opts?.throttle ?? 0, 0, 1);
      const initFlaps = clamp(opts?.flaps ?? 0, 0, 1);
      const initNoz = clamp(opts?.nozzleTargetDeg ?? 0, 0, 90);
      input.pitch = 0;
      input.roll = 0;
      input.yaw = 0;
      input.throttle = initThr;
      input.flaps = initFlaps;
      input.trim = 0;
      input.brake = false;
      input.nozzleTargetDeg = initNoz;
      kbPitch = 0;
      kbRoll = 0;
      kbYaw = 0;
      targetFlaps = initFlaps;
      targetPitchRad = 0;
      nozzleTargetDeg = initNoz;
      activeSource = 'keyboard';
      pitchHold = 'off';
    },

    step(state: FlightState, keys: ReadonlySet<string>, dt: number, pad?: GamepadInput): void {
      if (!Number.isFinite(dt) || dt <= 0) return;

      const kbPitchTarget = (hasAnyKey(keys, PITCH_UP_KEYS) ? 1 : 0) - (hasAnyKey(keys, PITCH_DOWN_KEYS) ? 1 : 0);
      const kbRollTarget = (hasAnyKey(keys, ROLL_RIGHT_KEYS) ? 1 : 0) - (hasAnyKey(keys, ROLL_LEFT_KEYS) ? 1 : 0);
      const kbYawTarget = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
      const trimDir = (keys.has('BracketRight') ? 1 : 0) - (keys.has('BracketLeft') ? 1 : 0);

      const thrUp = hasAnyKey(keys, THROTTLE_UP_KEYS) ? 1 : 0;
      const thrDown = hasAnyKey(keys, THROTTLE_DOWN_KEYS) ? 1 : 0;
      const rawPadThrUp = pad ? sanitizeAxis(pad.throttleUp, 0) : 0;
      const rawPadThrDown = pad ? sanitizeAxis(pad.throttleDown, 0) : 0;
      const padThrUp = rawPadThrUp > 0.1 ? rawPadThrUp : 0;
      const padThrDown = rawPadThrDown > 0.1 ? rawPadThrDown : 0;
      input.throttle = clamp(
        input.throttle + (Math.max(thrUp, padThrUp) - Math.max(thrDown, padThrDown)) * THROTTLE_RATE * dt,
        0,
        1,
      );

      const aircraft = getAircraftDef(state.aircraftId);
      const nozDir = (keys.has('Semicolon') ? 1 : 0) - (keys.has('Quote') ? 1 : 0);
      if (aircraft.vtolMaxNozzleDeg > 0) {
        nozzleTargetDeg = clamp(nozzleTargetDeg + nozDir * 38 * dt, 0, aircraft.vtolMaxNozzleDeg);
      } else {
        nozzleTargetDeg = 0;
      }
      input.nozzleTargetDeg = nozzleTargetDeg;

      input.trim = clamp((input.trim ?? 0) + trimDir * 0.35 * dt, -1, 1);
      input.flaps = moveToward(input.flaps, targetFlaps, 1.5 * dt);
      input.brake = keys.has('KeyB') || Boolean(pad?.brake);

      const padPitch = pad ? sanitizeAxis(pad.pitch) : 0;
      const padRoll = pad ? sanitizeAxis(pad.roll) : 0;
      const padYaw = pad ? sanitizeAxis(pad.yaw) : 0;

      if (!pad || kbPitchTarget !== 0 || kbRollTarget !== 0 || kbYawTarget !== 0 || trimDir !== 0) {
        activeSource = 'keyboard';
      } else if (Math.abs(padPitch) > 0 || Math.abs(padRoll) > 0 || Math.abs(padYaw) > 0) {
        activeSource = 'gamepad';
      }

      kbPitch = stepKeyboardAxis(kbPitch, kbPitchTarget, PITCH_RAMP_IN_RATE, dt);
      kbRoll = stepKeyboardAxis(kbRoll, kbRollTarget, ROLL_RAMP_IN_RATE, dt);
      kbYaw = stepKeyboardAxis(kbYaw, kbYawTarget, YAW_RAMP_IN_RATE, dt);

      if (activeSource === 'gamepad' && pad) {
        input.pitch = padPitch;
        input.roll = padRoll;
        input.yaw = padYaw;
        pitchHold = 'off';
        return;
      }

      const pitchOut = shapeKeyboardAxis(kbPitch);
      const rollOut = shapeKeyboardAxis(kbRoll);
      const yawOut = shapeKeyboardAxis(kbYaw);

      if (!assistEnabled || state.onGround) {
        if (state.onGround) {
          targetPitchRad = 0;
          pitchHold = 'off';
        }
        input.pitch = pitchOut;
        input.roll = rollOut;
        input.yaw = yawOut;
        return;
      }

      input.roll = computeAssistRoll(rollOut, kbRollTarget, state, aircraft);
      input.pitch = computeAssistPitch(pitchOut, kbPitchTarget, trimDir, state, aircraft, dt);
      input.yaw = yawOut;
    },
  };
}
