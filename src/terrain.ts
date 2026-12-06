export const WORLD_SIZE = 4000;

export const RUNWAY = {
  width: 36,
  length: 1200,
  elevation: 12,
  startZ: 520,
} as const;

function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic heightmap shared by both 3D terrain rendering and ground physics.
 * Returns elevation in meters MSL (<= 0 represents ocean water).
 */
export function getTerrainHeight(x: number, z: number): number {
  // Smoothly blend out from the flat airfield plateau around the runway
  const dx = Math.max(0, Math.abs(x) - 110) / 340;
  const dz = Math.max(0, Math.abs(z) - 720) / 420;
  const plateauBlend = smoothstep(0, 1, Math.hypot(dx, dz));

  // Keep a scenic open valley corridor straight north (-Z) of Runway 36
  const northCorridor = z < -450 ? smoothstep(90, 420, Math.abs(x)) : 1;

  // Multi-octave ridge & valley terrain
  const hills =
    65 * Math.sin(x * 0.0024 + 0.5) * Math.cos(z * 0.0021 - 0.3) +
    38 * Math.sin(x * 0.0053 - z * 0.0041) +
    18 * Math.cos(x * 0.011 + z * 0.009);

  // Asymmetric mountain massifs flanking the valley east/west and far north
  const ridgeMask = smoothstep(380, 1150, Math.abs(x) * 0.95 + Math.max(0, -z - 900) * 0.45);
  const mountainPeaks =
    ridgeMask *
    northCorridor *
    (185 + 95 * Math.sin(x * 0.0042 + 1.1) * Math.sin(z * 0.0038 + 0.7));

  const rawHeight = RUNWAY.elevation + 22 + hills + mountainPeaks;
  let height = RUNWAY.elevation + (rawHeight - RUNWAY.elevation) * plateauBlend;

  // Taper outer perimeter down into coastal water
  const radial = Math.hypot(x, z);
  const coastBlend = smoothstep(1450, 1950, radial);
  height = height * (1 - coastBlend) + -12 * coastBlend;

  return height;
}

export function isOnRunway(x: number, z: number): boolean {
  return Math.abs(x) <= RUNWAY.width / 2 && Math.abs(z) <= RUNWAY.length / 2;
}
