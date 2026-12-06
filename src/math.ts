export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
const TAU = Math.PI * 2;

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function wrapAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  return ((((rad + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
}

export function wrapCoord(val: number, center: number, span: number): number {
  const half = span / 2;
  return center + ((((val - center + half) % span) + span) % span) - half;
}
