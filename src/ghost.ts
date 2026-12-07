import { Quaternion, Vector3 } from 'three';
import type { AircraftId } from './aircraft';
import { clamp, lerp } from './math';
import { getMissionById } from './missions';
import type { FlightState } from './physics';

export const GHOST_STORAGE_KEY = 'flight-sim-mission-ghosts-v1';
export const GHOST_SAMPLE_HZ = 5;
export const GHOST_MAX_SAMPLES = 1800; // 6 minutes at 5Hz
export const TRAIL_MAX_POINTS = 300; // 60 seconds at 5Hz
const MAX_STORAGE_BYTES = 400_000;

const _qA = new Quaternion();
const _qB = new Quaternion();

export interface GhostSample {
  readonly t: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly qx: number;
  readonly qy: number;
  readonly qz: number;
  readonly qw: number;
  readonly spdKt: number;
}

export interface GhostTrack {
  readonly missionId: string;
  readonly aircraftId: AircraftId;
  readonly durationSec: number;
  readonly samples: readonly GhostSample[];
}

export interface GhostRecorder {
  clockSec: number;
  sampleAcc: number;
  readonly samples: GhostSample[];
}

export interface TrailPoint {
  x: number;
  y: number;
  z: number;
  speedKt: number;
}

export interface TrailRecorder {
  readonly points: TrailPoint[];
  head: number;
  count: number;
  sampleAcc: number;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function buildSample(t: number, state: FlightState): GhostSample {
  return {
    t: round2(t),
    x: round2(state.position.x),
    y: round2(state.position.y),
    z: round2(state.position.z),
    qx: round3(state.quaternion.x),
    qy: round3(state.quaternion.y),
    qz: round3(state.quaternion.z),
    qw: round3(state.quaternion.w),
    spdKt: Math.round(state.airspeedKnots),
  };
}

export function createGhostRecorder(): GhostRecorder {
  return {
    clockSec: 0,
    sampleAcc: 0,
    samples: [],
  };
}

export function resetGhostRecorder(rec: GhostRecorder): void {
  rec.clockSec = 0;
  rec.sampleAcc = 0;
  rec.samples.length = 0;
}

export function recordGhostFrame(rec: GhostRecorder, state: FlightState, dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0 || state.crashed || state.pilotless) return;
  rec.clockSec += dt;
  rec.sampleAcc += dt;
  if (rec.samples.length > 0 && rec.sampleAcc < 1 / GHOST_SAMPLE_HZ) return;
  rec.sampleAcc = 0;
  if (rec.samples.length < GHOST_MAX_SAMPLES) {
    rec.samples.push(buildSample(rec.clockSec, state));
  }
}

export function finalizeGhostTrack(
  rec: GhostRecorder,
  missionId: string,
  state: FlightState,
  durationSec: number,
): GhostTrack {
  const finalT = Math.max(0.05, durationSec);
  const samples = rec.samples.slice();
  if (samples.length === 0 || finalT - samples[samples.length - 1].t > 0.04) {
    samples.push(buildSample(finalT, state));
  }
  return {
    missionId,
    aircraftId: state.aircraftId,
    durationSec: round2(finalT),
    samples,
  };
}

export function sampleGhostTrack(
  track: GhostTrack,
  elapsedSec: number,
  outPos: Vector3,
  outQuat: Quaternion,
): { active: boolean; finished: boolean; progressFrac: number; speedKt: number } {
  const list = track.samples;
  if (list.length === 0) {
    return { active: false, finished: false, progressFrac: 0, speedKt: 0 };
  }
  const dur = Math.max(0.05, track.durationSec);
  const clampedT = clamp(elapsedSec, 0, dur);
  const finished = elapsedSec >= dur;

  let lo = 0;
  let hi = list.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t <= clampedT) lo = mid;
    else hi = mid;
  }

  const a = list[lo];
  const b = list[hi];
  const span = b.t - a.t;
  const alpha = span > 1e-5 ? clamp((clampedT - a.t) / span, 0, 1) : 0;

  outPos.set(lerp(a.x, b.x, alpha), lerp(a.y, b.y, alpha), lerp(a.z, b.z, alpha));
  _qA.set(a.qx, a.qy, a.qz, a.qw).normalize();
  _qB.set(b.qx, b.qy, b.qz, b.qw).normalize();
  outQuat.slerpQuaternions(_qA, _qB, alpha);

  return {
    active: !finished,
    finished,
    progressFrac: clamp(clampedT / dur, 0, 1),
    speedKt: lerp(a.spdKt, b.spdKt, alpha),
  };
}

/** Estimates live split delta (negative = player ahead of ghost, positive = behind). */
export function computeGhostSplitSec(
  track: GhostTrack,
  playerPos: Vector3,
  elapsedSec: number,
): number | null {
  const list = track.samples;
  if (list.length < 2) return null;

  let bestIdx = -1;
  let bestDistSq = 950 * 950;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const dx = s.x - playerPos.x;
    const dy = s.y - playerPos.y;
    const dz = s.z - playerPos.z;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return null;
  return elapsedSec - list[bestIdx].t;
}

function isValidAircraftId(v: unknown): v is AircraftId {
  return v === 'prop' || v === 'jet' || (v as string) === 'vtol';
}

function isFiniteSample(s: unknown): s is GhostSample {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
  const rec = s as Record<string, unknown>;
  return (
    typeof rec.t === 'number' &&
    Number.isFinite(rec.t) &&
    rec.t >= 0 &&
    typeof rec.x === 'number' &&
    Number.isFinite(rec.x) &&
    typeof rec.y === 'number' &&
    Number.isFinite(rec.y) &&
    typeof rec.z === 'number' &&
    Number.isFinite(rec.z) &&
    typeof rec.qx === 'number' &&
    Number.isFinite(rec.qx) &&
    typeof rec.qy === 'number' &&
    Number.isFinite(rec.qy) &&
    typeof rec.qz === 'number' &&
    Number.isFinite(rec.qz) &&
    typeof rec.qw === 'number' &&
    Number.isFinite(rec.qw) &&
    typeof rec.spdKt === 'number' &&
    Number.isFinite(rec.spdKt)
  );
}

export function parseMissionGhostsJson(raw: string | null): Record<string, GhostTrack> {
  const out = Object.create(null) as Record<string, GhostTrack>;
  if (!raw || raw.length > MAX_STORAGE_BYTES * 2) return out;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [key, val] of Object.entries(parsed)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (!getMissionById(key) || !val || typeof val !== 'object' || Array.isArray(val)) continue;
      const track = val as Record<string, unknown>;
      if (
        track.missionId !== key ||
        !isValidAircraftId(track.aircraftId) ||
        typeof track.durationSec !== 'number' ||
        !Number.isFinite(track.durationSec) ||
        track.durationSec <= 0 ||
        !Array.isArray(track.samples) ||
        track.samples.length === 0 ||
        track.samples.length > GHOST_MAX_SAMPLES + 2
      ) {
        continue;
      }
      const validSamples: GhostSample[] = [];
      let allValid = true;
      for (const s of track.samples) {
        if (!isFiniteSample(s)) {
          allValid = false;
          break;
        }
        validSamples.push({
          t: s.t,
          x: s.x,
          y: s.y,
          z: s.z,
          qx: s.qx,
          qy: s.qy,
          qz: s.qz,
          qw: s.qw,
          spdKt: s.spdKt,
        });
      }
      if (!allValid || validSamples.length === 0) continue;
      out[key] = {
        missionId: key,
        aircraftId: track.aircraftId,
        durationSec: track.durationSec,
        samples: validSamples,
      };
    }
  } catch {
    // Ignore malformed storage JSON
  }
  return out;
}

export function loadMissionGhosts(): Record<string, GhostTrack> {
  try {
    return parseMissionGhostsJson(localStorage.getItem(GHOST_STORAGE_KEY));
  } catch {
    return Object.create(null) as Record<string, GhostTrack>;
  }
}

export function saveMissionGhosts(records: Record<string, GhostTrack>): void {
  try {
    const keys = Object.keys(records);
    let payload = JSON.stringify(records);
    while (payload.length > MAX_STORAGE_BYTES && keys.length > 0) {
      const oldestKey = keys.shift();
      if (oldestKey) delete records[oldestKey];
      payload = JSON.stringify(records);
    }
    localStorage.setItem(GHOST_STORAGE_KEY, payload);
  } catch {
    // Ignore storage quota or restriction errors
  }
}

export function createTrailRecorder(): TrailRecorder {
  return {
    points: Array.from({ length: TRAIL_MAX_POINTS }, () => ({ x: 0, y: 0, z: 0, speedKt: 0 })),
    head: 0,
    count: 0,
    sampleAcc: 0,
  };
}

export function resetTrail(trail: TrailRecorder): void {
  trail.head = 0;
  trail.count = 0;
  trail.sampleAcc = 0;
}

export function recordTrailPoint(trail: TrailRecorder, state: FlightState, dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0 || state.crashed || state.pilotless) return;
  trail.sampleAcc += dt;
  if (trail.count > 0 && trail.sampleAcc < 1 / GHOST_SAMPLE_HZ) return;
  trail.sampleAcc = 0;

  const slot = trail.points[trail.head];
  slot.x = state.position.x;
  slot.y = state.position.y;
  slot.z = state.position.z;
  slot.speedKt = state.airspeedKnots;

  trail.head = (trail.head + 1) % TRAIL_MAX_POINTS;
  if (trail.count < TRAIL_MAX_POINTS) trail.count++;
}

function writeSpeedRgb(speedKt: number, out: Float32Array, offset: number): void {
  const t = clamp(speedKt / 660, 0, 1);
  if (t < 0.35) {
    const u = t / 0.35;
    out[offset] = lerp(0.22, 0.29, u);
    out[offset + 1] = lerp(0.82, 0.91, u);
    out[offset + 2] = lerp(0.97, 0.5, u);
  } else if (t < 0.7) {
    const u = (t - 0.35) / 0.35;
    out[offset] = lerp(0.29, 0.98, u);
    out[offset + 1] = lerp(0.91, 0.75, u);
    out[offset + 2] = lerp(0.5, 0.15, u);
  } else {
    const u = (t - 0.7) / 0.3;
    out[offset] = lerp(0.98, 0.96, u);
    out[offset + 1] = lerp(0.75, 0.28, u);
    out[offset + 2] = lerp(0.15, 0.85, u);
  }
}

export function copyOrderedTrailPoints(
  trail: TrailRecorder,
  outPositions: Float32Array,
  outColors: Float32Array,
): number {
  const n = trail.count;
  if (n <= 0) return 0;
  const start = n < TRAIL_MAX_POINTS ? 0 : trail.head;
  for (let i = 0; i < n; i++) {
    const pt = trail.points[(start + i) % TRAIL_MAX_POINTS];
    const o = i * 3;
    outPositions[o] = pt.x;
    outPositions[o + 1] = pt.y;
    outPositions[o + 2] = pt.z;
    writeSpeedRgb(pt.speedKt, outColors, o);
  }
  return n;
}
