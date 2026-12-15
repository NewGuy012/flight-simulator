import { Quaternion, Vector3 } from 'three';
import type { AircraftId } from './aircraft';
import { CARRIER_INITIAL_PHASE } from './carrier';
import { clamp, findTimeSampleBracket, lerp, normalizeDeg, wrapDeltaDeg } from './math';
import type { FlightState } from './physics';
import { getTerrainHeight } from './terrain';

const REPLAY_SAMPLE_HZ = 30;
const REPLAY_MAX_SECONDS = 15;
export const REPLAY_MAX_FRAMES = REPLAY_SAMPLE_HZ * REPLAY_MAX_SECONDS;
const REPLAY_SPEEDS = [0.25, 0.5, 1, 2] as const;

interface ReplayFrame {
  t: number;
  aircraftId: AircraftId;
  position: Vector3;
  velocity: Vector3;
  quaternion: Quaternion;
  throttle: number;
  fuel: number;
  flaps: number;
  trim: number;
  nozzleDeg: number;
  afterburner: boolean;
  airbrake: boolean;
  onGround: boolean;
  onCarrier: boolean;
  airspeedKnots: number;
  groundspeedKnots: number;
  altitudeFeet: number;
  aglFeet: number;
  vsiFpm: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  aoaDeg: number;
  gForce: number;
  gStrain: number;
  mach: number;
  smokeEnabled: boolean;
  carrierPhase: number;
}

interface ReplayRecorder {
  readonly frames: ReplayFrame[];
  head: number;
  count: number;
  clockSec: number;
  sampleAcc: number;
  active: boolean;
  playbackSec: number;
  playbackSpeed: number;
  playbackPaused: boolean;
  durationSec: number;
  readonly flybyCamPos: Vector3;
}

function createEmptyFrame(): ReplayFrame {
  return {
    t: 0,
    aircraftId: 'prop',
    position: new Vector3(),
    velocity: new Vector3(),
    quaternion: new Quaternion(),
    throttle: 0,
    fuel: 1,
    flaps: 0,
    trim: 0,
    nozzleDeg: 0,
    afterburner: false,
    airbrake: false,
    onGround: true,
    onCarrier: false,
    airspeedKnots: 0,
    groundspeedKnots: 0,
    altitudeFeet: 0,
    aglFeet: 0,
    vsiFpm: 0,
    headingDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    aoaDeg: 0,
    gForce: 1,
    gStrain: 0,
    mach: 0,
    smokeEnabled: false,
    carrierPhase: CARRIER_INITIAL_PHASE,
  };
}

export function createReplayRecorder(): ReplayRecorder {
  return {
    frames: Array.from({ length: REPLAY_MAX_FRAMES }, createEmptyFrame),
    head: 0,
    count: 0,
    clockSec: 0,
    sampleAcc: 0,
    active: false,
    playbackSec: 0,
    playbackSpeed: 1,
    playbackPaused: false,
    durationSec: 0,
    flybyCamPos: new Vector3(),
  };
}

export function clearReplay(rec: ReplayRecorder): void {
  rec.head = 0;
  rec.count = 0;
  rec.clockSec = 0;
  rec.sampleAcc = 0;
  rec.active = false;
  rec.playbackSec = 0;
  rec.playbackSpeed = 1;
  rec.playbackPaused = false;
  rec.durationSec = 0;
}

function getOrderedFrame(rec: ReplayRecorder, logicalIdx: number): ReplayFrame {
  const start = rec.count < REPLAY_MAX_FRAMES ? 0 : rec.head;
  return rec.frames[(start + logicalIdx) % REPLAY_MAX_FRAMES];
}

export function recordReplayFrame(
  rec: ReplayRecorder,
  state: FlightState,
  smokeEnabled: boolean,
  carrierPhase: number,
  dt: number,
): void {
  if (rec.active || state.crashed || state.pilotless || !Number.isFinite(dt) || dt <= 0) return;

  rec.clockSec += dt;
  rec.sampleAcc += dt;
  if (rec.count > 0 && rec.sampleAcc < 1 / REPLAY_SAMPLE_HZ) return;
  rec.sampleAcc = 0;

  const slot = rec.frames[rec.head];
  slot.t = rec.clockSec;
  slot.aircraftId = state.aircraftId;
  slot.position.copy(state.position);
  slot.velocity.copy(state.velocity);
  slot.quaternion.copy(state.quaternion);
  slot.throttle = state.throttle;
  slot.fuel = state.fuel;
  slot.flaps = state.flaps;
  slot.trim = state.trim;
  slot.nozzleDeg = state.nozzleDeg ?? 0;
  slot.afterburner = state.afterburner;
  slot.airbrake = state.airbrake;
  slot.onGround = state.onGround;
  slot.onCarrier = state.onCarrier;
  slot.airspeedKnots = state.airspeedKnots;
  slot.groundspeedKnots = state.groundspeedKnots;
  slot.altitudeFeet = state.altitudeFeet;
  slot.aglFeet = state.aglFeet;
  slot.vsiFpm = state.vsiFpm;
  slot.headingDeg = state.headingDeg;
  slot.pitchDeg = state.pitchDeg;
  slot.rollDeg = state.rollDeg;
  slot.aoaDeg = state.aoaDeg;
  slot.gForce = state.gForce;
  slot.gStrain = state.gStrain ?? 0;
  slot.mach = state.mach;
  slot.smokeEnabled = smokeEnabled;
  slot.carrierPhase = carrierPhase;

  rec.head = (rec.head + 1) % REPLAY_MAX_FRAMES;
  if (rec.count < REPLAY_MAX_FRAMES) rec.count++;
}

export function startReplay(rec: ReplayRecorder): boolean {
  if (rec.count < 2) return false;
  const first = getOrderedFrame(rec, 0);
  const last = getOrderedFrame(rec, rec.count - 1);

  rec.active = true;
  rec.playbackSec = 0;
  rec.playbackSpeed = 1;
  rec.playbackPaused = false;
  rec.durationSec = Math.max(0.05, last.t - first.t);

  // Place cinematic flyby camera near 65% along recorded path, offset laterally & above terrain
  const midIdx = Math.min(rec.count - 1, Math.floor(rec.count * 0.65));
  const mid = getOrderedFrame(rec, midIdx);
  const prev = getOrderedFrame(rec, Math.max(0, midIdx - 1));
  let dx = mid.position.x - prev.position.x;
  let dz = mid.position.z - prev.position.z;
  const hLen = Math.hypot(dx, dz);
  if (hLen > 0.1) {
    dx /= hLen;
    dz /= hLen;
  } else {
    dx = 0;
    dz = -1;
  }
  const camX = mid.position.x - dz * 36 + dx * 24;
  const camZ = mid.position.z + dx * 36 + dz * 24;
  const minY = Math.max(0, getTerrainHeight(camX, camZ)) + 6;
  rec.flybyCamPos.set(camX, Math.max(minY, mid.position.y + 8), camZ);
  return true;
}

export function stopReplay(rec: ReplayRecorder): void {
  rec.active = false;
  rec.playbackSec = 0;
  rec.playbackSpeed = 1;
  rec.playbackPaused = false;
}

export function toggleReplayPause(rec: ReplayRecorder): boolean {
  if (!rec.active) return false;
  rec.playbackPaused = !rec.playbackPaused;
  return rec.playbackPaused;
}

export function stepReplaySpeed(rec: ReplayRecorder, dir: -1 | 1): number {
  if (!rec.active) return rec.playbackSpeed;
  const idx = REPLAY_SPEEDS.indexOf(rec.playbackSpeed as (typeof REPLAY_SPEEDS)[number]);
  const curIdx = idx >= 0 ? idx : 2;
  const nextIdx = clamp(curIdx + dir, 0, REPLAY_SPEEDS.length - 1);
  rec.playbackSpeed = REPLAY_SPEEDS[nextIdx];
  return rec.playbackSpeed;
}

export function scrubReplay(rec: ReplayRecorder, deltaSec: number): number {
  if (!rec.active || !Number.isFinite(deltaSec) || rec.durationSec <= 0) return rec.playbackSec;
  const dur = rec.durationSec;
  rec.playbackSec = (((rec.playbackSec + deltaSec) % dur) + dur) % dur;
  return rec.playbackSec;
}

export function advanceReplay(rec: ReplayRecorder, dt: number): number {
  if (!rec.active || rec.playbackPaused || !Number.isFinite(dt) || dt <= 0 || rec.durationSec <= 0) {
    return rec.playbackSec;
  }
  rec.playbackSec = (rec.playbackSec + dt * rec.playbackSpeed) % rec.durationSec;
  return rec.playbackSec;
}

export function sampleReplayState(
  rec: ReplayRecorder,
  playbackSec: number,
  outState: FlightState,
): { smokeEnabled: boolean; carrierPhase: number } {
  if (rec.count === 0) {
    return { smokeEnabled: false, carrierPhase: CARRIER_INITIAL_PHASE };
  }
  const first = getOrderedFrame(rec, 0);
  const safePlayback = Number.isFinite(playbackSec) ? playbackSec : 0;
  const targetT = first.t + clamp(safePlayback, 0, rec.durationSec);

  const { lo, hi, alpha } = findTimeSampleBracket(rec.count, (i) => getOrderedFrame(rec, i).t, targetT);
  const a = getOrderedFrame(rec, lo);
  const b = getOrderedFrame(rec, hi);

  outState.aircraftId = b.aircraftId;
  outState.position.copy(a.position).lerp(b.position, alpha);
  outState.velocity.copy(a.velocity).lerp(b.velocity, alpha);
  outState.quaternion.slerpQuaternions(a.quaternion, b.quaternion, alpha);
  outState.throttle = lerp(a.throttle, b.throttle, alpha);
  outState.fuel = lerp(a.fuel, b.fuel, alpha);
  outState.flaps = lerp(a.flaps, b.flaps, alpha);
  outState.trim = lerp(a.trim, b.trim, alpha);
  outState.nozzleDeg = lerp(a.nozzleDeg, b.nozzleDeg, alpha);
  outState.afterburner = alpha < 0.5 ? a.afterburner : b.afterburner;
  outState.airbrake = alpha < 0.5 ? a.airbrake : b.airbrake;
  outState.onGround = alpha < 0.5 ? a.onGround : b.onGround;
  outState.onCarrier = alpha < 0.5 ? a.onCarrier : b.onCarrier;
  outState.onPaved = outState.onGround;
  outState.arrestingWire = null;
  outState.catapultArmed = false;
  outState.catapultTimer = 0;
  outState.pilotless = false;
  outState.lastTouchdown = null;
  outState.crashed = false;
  outState.stalling = false;
  outState.airspeedKnots = lerp(a.airspeedKnots, b.airspeedKnots, alpha);
  outState.groundspeedKnots = lerp(a.groundspeedKnots, b.groundspeedKnots, alpha);
  outState.altitudeFeet = lerp(a.altitudeFeet, b.altitudeFeet, alpha);
  outState.aglFeet = lerp(a.aglFeet, b.aglFeet, alpha);
  outState.vsiFpm = lerp(a.vsiFpm, b.vsiFpm, alpha);
  outState.headingDeg = normalizeDeg(a.headingDeg + wrapDeltaDeg(a.headingDeg, b.headingDeg) * alpha);
  outState.pitchDeg = lerp(a.pitchDeg, b.pitchDeg, alpha);
  outState.rollDeg = wrapDeltaDeg(0, a.rollDeg + wrapDeltaDeg(a.rollDeg, b.rollDeg) * alpha);
  outState.aoaDeg = lerp(a.aoaDeg, b.aoaDeg, alpha);
  outState.gForce = lerp(a.gForce, b.gForce, alpha);
  outState.gStrain = lerp(a.gStrain, b.gStrain, alpha);
  outState.mach = lerp(a.mach, b.mach, alpha);

  return {
    smokeEnabled: alpha < 0.5 ? a.smokeEnabled : b.smokeEnabled,
    carrierPhase: lerp(a.carrierPhase, b.carrierPhase, alpha),
  };
}
