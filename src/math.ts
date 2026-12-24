import { Quaternion, Vector3 } from 'three';

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const GRAVITY = 9.81;
export const MPS_TO_KNOTS = 1.943844;
export const MPS_TO_FPM = 196.8504;
export const M_TO_FEET = 3.28084;
export const NM_TO_METERS = 1852;
const TAU = Math.PI * 2;

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function clampFinite(v: number, min: number, max: number, fallback = min): number {
  return Number.isFinite(v) ? clamp(v, min, max) : fallback;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (!Number.isFinite(span) || Math.abs(span) < 1e-12) {
    return Number.isFinite(edge1) && x >= edge1 ? 1 : 0;
  }
  if (!Number.isFinite(x)) {
    if (Number.isNaN(x)) return 0;
    return x > 0 === span > 0 ? 1 : 0;
  }
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

export function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  return Math.abs(diff) <= maxDelta ? target : current + Math.sign(diff) * maxDelta;
}

export function wrapPositive(val: number, span: number): number {
  if (!Number.isFinite(val) || !Number.isFinite(span) || span <= 0) return 0;
  return ((val % span) + span) % span;
}

export function normalizeDeg(deg: number): number {
  return wrapPositive(deg, 360);
}

/** Shortest signed angular delta (fromDeg -> toDeg) in [-180, 180). */
export function wrapDeltaDeg(fromDeg: number, toDeg: number): number {
  if (!Number.isFinite(fromDeg) || !Number.isFinite(toDeg)) return 0;
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

/** Formats headings in aviation convention: 001..360. */
export function formatHeadingDeg(deg: number): string {
  const rounded = Math.round(normalizeDeg(deg)) % 360;
  return String(rounded === 0 ? 360 : rounded).padStart(3, '0');
}

export function computeBearingDeg(fromX: number, fromZ: number, toX: number, toZ: number): number {
  return normalizeDeg(Math.atan2(toX - fromX, fromZ - toZ) * RAD2DEG);
}

export function wrapAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  return ((((rad + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
}

export function wrapCoord(val: number, center: number, span: number): number {
  if (!Number.isFinite(val) || !Number.isFinite(center) || !Number.isFinite(span) || span <= 0) {
    return Number.isFinite(center) ? center : 0;
  }
  const half = span / 2;
  return center + ((((val - center + half) % span) + span) % span) - half;
}

/** Projects world (x, z) into local coords (+along = forward, +lateral = right). */
export function projectHeadingCoords(
  x: number,
  z: number,
  originX: number,
  originZ: number,
  sinH: number,
  cosH: number,
  out?: { along: number; lateral: number },
): { along: number; lateral: number } {
  const dx = x - originX;
  const dz = z - originZ;
  const along = dx * sinH - dz * cosH;
  const lateral = dx * cosH + dz * sinH;
  if (out) {
    out.along = along;
    out.lateral = lateral;
    return out;
  }
  return { along, lateral };
}

export function distPointToSegmentSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  const t = abLenSq > 1e-8 ? clamp((apx * abx + apy * aby + apz * abz) / abLenSq, 0, 1) : 0;
  const dx = ax + abx * t - px;
  const dy = ay + aby * t - py;
  const dz = az + abz * t - pz;
  return dx * dx + dy * dy + dz * dz;
}

export function segmentIntersectsBox(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
): number | null {
  if (!Number.isFinite(ax + ay + az + bx + by + bz)) return null;
  let tMin = 0;
  let tMax = 1;
  for (let axis = 0; axis < 3; axis++) {
    const start = axis === 0 ? ax : axis === 1 ? ay : az;
    const end = axis === 0 ? bx : axis === 1 ? by : bz;
    const lo = axis === 0 ? minX : axis === 1 ? minY : minZ;
    const hi = axis === 0 ? maxX : axis === 1 ? maxY : maxZ;
    if (!(lo <= hi)) return null;
    const delta = end - start;
    if (Math.abs(delta) < 1e-8) {
      if (!(start >= lo && start <= hi)) return null;
      continue;
    }
    let t1 = (lo - start) / delta;
    let t2 = (hi - start) / delta;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (!(tMin <= tMax)) return null;
  }
  return tMin;
}

export function findTimeSampleBracket(
  count: number,
  getTime: (index: number) => number,
  targetTime: number,
): { lo: number; hi: number; alpha: number } {
  if (count <= 1 || !Number.isFinite(targetTime)) return { lo: 0, hi: 0, alpha: 0 };
  let lo = 0;
  let hi = count - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (getTime(mid) <= targetTime) lo = mid;
    else hi = mid;
  }
  const tA = getTime(lo);
  const span = getTime(hi) - tA;
  return {
    lo,
    hi,
    alpha: Number.isFinite(span) && span > 1e-5 ? clamp((targetTime - tA) / span, 0, 1) : 0,
  };
}

export function compactActive<T extends { active: boolean }>(list: T[]): void {
  let write = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i].active) list[write++] = list[i];
  }
  list.length = write;
}

export function createRng(seedInit = 42): () => number {
  let seed = seedInit >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

const _upAxis = new Vector3(0, 1, 0);
const _rightAxis = new Vector3(1, 0, 0);
const _fwdZAxis = new Vector3(0, 0, 1);
const _qYaw = new Quaternion();
const _qPitch = new Quaternion();
const _qRoll = new Quaternion();

export function setCraftOrientation(out: Quaternion, headingRad: number, pitchRad: number, bankRad: number): void {
  _qYaw.setFromAxisAngle(_upAxis, -headingRad);
  _qPitch.setFromAxisAngle(_rightAxis, pitchRad);
  _qRoll.setFromAxisAngle(_fwdZAxis, -bankRad);
  out.copy(_qYaw).multiply(_qPitch).multiply(_qRoll);
}
