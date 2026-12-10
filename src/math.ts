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

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  return Math.abs(diff) <= maxDelta ? target : current + Math.sign(diff) * maxDelta;
}

export function normalizeDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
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
  return normalizeDeg(Math.atan2(toX - fromX, -(toZ - fromZ)) * RAD2DEG);
}

export function wrapAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  return ((((rad + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
}

export function wrapCoord(val: number, center: number, span: number): number {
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
): { along: number; lateral: number } {
  const dx = x - originX;
  const dz = z - originZ;
  return {
    along: dx * sinH - dz * cosH,
    lateral: dx * cosH + dz * sinH,
  };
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
  let tMin = 0;
  let tMax = 1;
  const axes: readonly [number, number, number, number][] = [
    [ax, bx - ax, minX, maxX],
    [ay, by - ay, minY, maxY],
    [az, bz - az, minZ, maxZ],
  ];
  for (const [start, delta, lo, hi] of axes) {
    if (Math.abs(delta) < 1e-8) {
      if (start < lo || start > hi) return null;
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
    if (tMin > tMax) return null;
  }
  return tMin;
}

export function findTimeSampleBracket(
  count: number,
  getTime: (index: number) => number,
  targetTime: number,
): { lo: number; hi: number; alpha: number } {
  let lo = 0;
  let hi = count - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (getTime(mid) <= targetTime) lo = mid;
    else hi = mid;
  }
  const tA = getTime(lo);
  const span = getTime(hi) - tA;
  return { lo, hi, alpha: span > 1e-5 ? clamp((targetTime - tA) / span, 0, 1) : 0 };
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
