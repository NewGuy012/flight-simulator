import { Quaternion, Vector3 } from 'three';
import { AIRCRAFT, type AircraftId } from './aircraft';
import { clamp, clampFinite, findTimeSampleBracket, lerp } from './math';
import { getMissionById } from './missions';
import type { FlightState } from './physics';

const GHOST_STORAGE_KEY = 'flight-sim-mission-ghosts-v1';
const GHOST_SAMPLE_HZ = 5;
export const GHOST_MAX_SAMPLES = 1800; // 6 minutes at 5Hz
export const TRAIL_MAX_POINTS = 300; // 60 seconds at 5Hz
const MAX_STORAGE_BYTES = 400_000;

const _qA = new Quaternion();
const _qB = new Quaternion();

interface GhostSample {
  readonly t: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly qx: number;
  readonly qy: number;
  readonly qz: number;
  readonly qw: number;
}

export interface GhostTrack {
  readonly missionId: string;
  readonly aircraftId: AircraftId;
  readonly durationSec: number;
  readonly samples: readonly GhostSample[];
}

interface GhostRecorder {
  clockSec: number;
  sampleAcc: number;
  readonly samples: GhostSample[];
}

interface TrailPoint {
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
  if (rec.samples.length > 0 && rec.sampleAcc + 1e-6 < 1 / GHOST_SAMPLE_HZ) return;
  rec.sampleAcc = rec.samples.length === 0 ? 0 : Math.max(0, rec.sampleAcc - 1 / GHOST_SAMPLE_HZ);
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
  const finalT = clampFinite(durationSec, 0.05, 86400, 0.05);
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
): { active: boolean; finished: boolean } {
  const list = track.samples;
  if (list.length === 0) {
    return { active: false, finished: false };
  }
  const dur = Math.max(0.05, track.durationSec);
  const safeT = Number.isFinite(elapsedSec) ? elapsedSec : 0;
  const clampedT = clamp(safeT, 0, dur);
  const finished = safeT >= dur;

  const { lo, hi, alpha } = findTimeSampleBracket(list.length, (i) => list[i].t, clampedT);
  const a = list[lo];
  const b = list[hi];

  outPos.set(lerp(a.x, b.x, alpha), lerp(a.y, b.y, alpha), lerp(a.z, b.z, alpha));
  _qA.set(a.qx, a.qy, a.qz, a.qw).normalize();
  _qB.set(b.qx, b.qy, b.qz, b.qw).normalize();
  outQuat.slerpQuaternions(_qA, _qB, alpha);

  return { active: !finished, finished };
}

/** Estimates live split delta (negative = player ahead of ghost, positive = behind). */
export function computeGhostSplitSec(track: GhostTrack, playerPos: Vector3, elapsedSec: number): number | null {
  const list = track.samples;
  if (list.length < 2 || !Number.isFinite(elapsedSec)) return null;

  let bestWindowIdx = -1;
  let bestWindowDistSq = 950 * 950;
  let bestAnyIdx = -1;
  let bestAnyDistSq = 950 * 950;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const dx = s.x - playerPos.x;
    const dy = s.y - playerPos.y;
    const dz = s.z - playerPos.z;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (Math.abs(s.t - elapsedSec) <= 45 && dSq < bestWindowDistSq) {
      bestWindowDistSq = dSq;
      bestWindowIdx = i;
    }
    if (dSq < bestAnyDistSq) {
      bestAnyDistSq = dSq;
      bestAnyIdx = i;
    }
  }
  const bestIdx = bestWindowIdx >= 0 ? bestWindowIdx : bestAnyIdx;
  if (bestIdx < 0) return null;
  return elapsedSec - list[bestIdx].t;
}

const VALID_AIRCRAFT_IDS = new Set<string>(AIRCRAFT.map((a) => a.id));

function isValidAircraftId(v: unknown): v is AircraftId {
  return typeof v === 'string' && VALID_AIRCRAFT_IDS.has(v);
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isValidSample(s: unknown, minT: number): s is GhostSample {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
  const r = s as Record<string, unknown>;
  if (
    !isFiniteNum(r.t) ||
    r.t < minT ||
    r.t > 86400 ||
    !isFiniteNum(r.x) ||
    Math.abs(r.x) > 1e6 ||
    !isFiniteNum(r.y) ||
    Math.abs(r.y) > 1e6 ||
    !isFiniteNum(r.z) ||
    Math.abs(r.z) > 1e6 ||
    !isFiniteNum(r.qx) ||
    !isFiniteNum(r.qy) ||
    !isFiniteNum(r.qz) ||
    !isFiniteNum(r.qw)
  ) {
    return false;
  }
  const qLenSq = r.qx * r.qx + r.qy * r.qy + r.qz * r.qz + r.qw * r.qw;
  return Number.isFinite(qLenSq) && qLenSq > 1e-6 && qLenSq <= 4;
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
        !isFiniteNum(track.durationSec) ||
        track.durationSec <= 0 ||
        track.durationSec > 86400 ||
        !Array.isArray(track.samples) ||
        track.samples.length === 0 ||
        track.samples.length > GHOST_MAX_SAMPLES + 2
      ) {
        continue;
      }
      const validSamples: GhostSample[] = [];
      let prevT = 0;
      let allValid = true;
      for (const s of track.samples) {
        if (!isValidSample(s, prevT)) {
          allValid = false;
          break;
        }
        prevT = s.t;
        validSamples.push({
          t: s.t,
          x: s.x,
          y: s.y,
          z: s.z,
          qx: s.qx,
          qy: s.qy,
          qz: s.qz,
          qw: s.qw,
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

export function saveMissionGhosts(records: Record<string, GhostTrack>, keepKey?: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const staged = Object.assign(Object.create(null) as Record<string, GhostTrack>, records);
    const evictOrder = Object.keys(staged).filter((k) => k !== keepKey);
    let payload = JSON.stringify(staged);
    while (payload.length > MAX_STORAGE_BYTES && evictOrder.length > 0) {
      const oldestKey = evictOrder.shift();
      if (oldestKey) delete staged[oldestKey];
      payload = JSON.stringify(staged);
    }
    if (payload.length > MAX_STORAGE_BYTES) return;
    while (true) {
      try {
        localStorage.setItem(GHOST_STORAGE_KEY, payload);
        for (const k of Object.keys(records)) {
          if (!(k in staged)) delete records[k];
        }
        return;
      } catch (err) {
        if (evictOrder.length === 0) throw err;
        const oldestKey = evictOrder.shift();
        if (oldestKey) delete staged[oldestKey];
        payload = JSON.stringify(staged);
      }
    }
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
  if (trail.count > 0 && trail.sampleAcc + 1e-6 < 1 / GHOST_SAMPLE_HZ) return;
  trail.sampleAcc = trail.count === 0 ? 0 : Math.max(0, trail.sampleAcc - 1 / GHOST_SAMPLE_HZ);

  const slot = trail.points[trail.head];
  slot.x = state.position.x;
  slot.y = state.position.y;
  slot.z = state.position.z;
  slot.speedKt = state.airspeedKnots;

  trail.head = (trail.head + 1) % TRAIL_MAX_POINTS;
  if (trail.count < TRAIL_MAX_POINTS) trail.count++;
}

function writeSpeedRgb(speedKt: number, out: Float32Array, offset: number): void {
  const t = clampFinite(speedKt / 660, 0, 1, 0);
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
