import { Quaternion, Vector3 } from 'three';
import type { AircraftId } from './aircraft';
import { clamp } from './math';
import type { FlightState } from './physics';
import { getTerrainHeight } from './terrain';

export const REPLAY_SAMPLE_HZ = 30;
export const REPLAY_MAX_SECONDS = 15;
export const REPLAY_MAX_FRAMES = REPLAY_SAMPLE_HZ * REPLAY_MAX_SECONDS; // 450 frames

export interface ReplayFrame {
  t: number;
  aircraftId: AircraftId;
  position: Vector3;
  quaternion: Quaternion;
  throttle: number;
  flaps: number;
  afterburner: boolean;
  airbrake: boolean;
  onGround: boolean;
  onCarrier: boolean;
  airspeedKnots: number;
  groundspeedKnots: number;
  altitudeFeet: number;
  aglFeet: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  mach: number;
  smokeEnabled: boolean;
  carrierPhase: number;
}

export interface ReplayRecorder {
  readonly frames: ReplayFrame[];
  head: number;
  count: number;
  clockSec: number;
  sampleAcc: number;
  active: boolean;
  playbackSec: number;
  durationSec: number;
  readonly flybyCamPos: Vector3;
}

function createEmptyFrame(): ReplayFrame {
  return {
    t: 0,
    aircraftId: 'prop',
    position: new Vector3(),
    quaternion: new Quaternion(),
    throttle: 0,
    flaps: 0,
    afterburner: false,
    airbrake: false,
    onGround: true,
    onCarrier: false,
    airspeedKnots: 0,
    groundspeedKnots: 0,
    altitudeFeet: 0,
    aglFeet: 0,
    headingDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    mach: 0,
    smokeEnabled: false,
    carrierPhase: 0.4,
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
  rec.durationSec = 0;
}

function getOrderedFrame(rec: ReplayRecorder, logicalIdx: number): ReplayFrame {
  const start = rec.count < REPLAY_MAX_FRAMES ? 0 : rec.head;
  const idx = (start + logicalIdx) % REPLAY_MAX_FRAMES;
  return rec.frames[idx];
}

export function recordReplayFrame(
  rec: ReplayRecorder,
  state: FlightState,
  smokeEnabled: boolean,
  carrierPhase: number,
  dt: number,
): void {
  if (rec.active || !Number.isFinite(dt) || dt <= 0) return;

  rec.clockSec += dt;
  rec.sampleAcc += dt;
  const interval = 1 / REPLAY_SAMPLE_HZ;
  if (rec.count > 0 && rec.sampleAcc < interval) return;
  rec.sampleAcc = 0;

  const slot = rec.frames[rec.head];
  slot.t = rec.clockSec;
  slot.aircraftId = state.aircraftId;
  slot.position.copy(state.position);
  slot.quaternion.copy(state.quaternion);
  slot.throttle = state.throttle;
  slot.flaps = state.flaps;
  slot.afterburner = state.afterburner;
  slot.airbrake = state.airbrake;
  slot.onGround = state.onGround;
  slot.onCarrier = state.onCarrier;
  slot.airspeedKnots = state.airspeedKnots;
  slot.groundspeedKnots = state.groundspeedKnots;
  slot.altitudeFeet = state.altitudeFeet;
  slot.aglFeet = state.aglFeet;
  slot.headingDeg = state.headingDeg;
  slot.pitchDeg = state.pitchDeg;
  slot.rollDeg = state.rollDeg;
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
  const duration = Math.max(0.05, last.t - first.t);

  rec.active = true;
  rec.playbackSec = 0;
  rec.durationSec = duration;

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
  const camY = Math.max(minY, mid.position.y + 8);
  rec.flybyCamPos.set(camX, camY, camZ);
  return true;
}

export function stopReplay(rec: ReplayRecorder): void {
  rec.active = false;
  rec.playbackSec = 0;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function sampleReplayState(
  rec: ReplayRecorder,
  playbackSec: number,
  outState: FlightState,
): { smokeEnabled: boolean; carrierPhase: number } {
  const first = getOrderedFrame(rec, 0);
  const targetT = first.t + clamp(playbackSec, 0, rec.durationSec);

  let lo = 0;
  let hi = rec.count - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (getOrderedFrame(rec, mid).t <= targetT) lo = mid;
    else hi = mid;
  }

  const a = getOrderedFrame(rec, lo);
  const b = getOrderedFrame(rec, hi);
  const span = b.t - a.t;
  const alpha = span > 1e-5 ? clamp((targetT - a.t) / span, 0, 1) : 0;

  outState.aircraftId = b.aircraftId;
  outState.position.copy(a.position).lerp(b.position, alpha);
  outState.quaternion.slerpQuaternions(a.quaternion, b.quaternion, alpha);
  outState.throttle = lerp(a.throttle, b.throttle, alpha);
  outState.flaps = lerp(a.flaps, b.flaps, alpha);
  outState.afterburner = alpha < 0.5 ? a.afterburner : b.afterburner;
  outState.airbrake = alpha < 0.5 ? a.airbrake : b.airbrake;
  outState.onGround = alpha < 0.5 ? a.onGround : b.onGround;
  outState.onCarrier = alpha < 0.5 ? a.onCarrier : b.onCarrier;
  outState.crashed = false;
  outState.stalling = false;
  outState.airspeedKnots = lerp(a.airspeedKnots, b.airspeedKnots, alpha);
  outState.groundspeedKnots = lerp(a.groundspeedKnots, b.groundspeedKnots, alpha);
  outState.altitudeFeet = lerp(a.altitudeFeet, b.altitudeFeet, alpha);
  outState.aglFeet = lerp(a.aglFeet, b.aglFeet, alpha);
  outState.headingDeg = b.headingDeg;
  outState.pitchDeg = lerp(a.pitchDeg, b.pitchDeg, alpha);
  outState.rollDeg = lerp(a.rollDeg, b.rollDeg, alpha);
  outState.mach = lerp(a.mach, b.mach, alpha);

  return {
    smokeEnabled: alpha < 0.5 ? a.smokeEnabled : b.smokeEnabled,
    carrierPhase: lerp(a.carrierPhase, b.carrierPhase, alpha),
  };
}
