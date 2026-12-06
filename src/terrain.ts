export const WORLD_SIZE = 4400;

export interface AirfieldDef {
  readonly id: string;
  readonly name: string;
  readonly cx: number;
  readonly cz: number;
  readonly width: number;
  readonly length: number;
  readonly elevation: number;
  readonly headingDeg: number; // 0 = North (-Z), 90 = East (+X)
  readonly startAlong: number; // initial spawn offset along runway from center
  readonly hasTower: boolean;
}

export const AIRFIELDS: readonly AirfieldDef[] = [
  {
    id: 'VLY',
    name: 'Valley Intl',
    cx: 0,
    cz: 0,
    width: 36,
    length: 1200,
    elevation: 12,
    headingDeg: 0,
    startAlong: -520,
    hasTower: true,
  },
  {
    id: 'RDG',
    name: 'Ridge Strip',
    cx: 2400,
    cz: -1900,
    width: 28,
    length: 720,
    elevation: 42,
    headingDeg: 90,
    startAlong: -290,
    hasTower: false,
  },
];

export const RUNWAY = {
  width: AIRFIELDS[0].width,
  length: AIRFIELDS[0].length,
  elevation: AIRFIELDS[0].elevation,
  startZ: -AIRFIELDS[0].startAlong,
} as const;

function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export interface AirfieldSpawn {
  x: number;
  y: number;
  z: number;
  headingRad: number;
}

export interface ActiveRunwayEnd {
  isReciprocal: boolean;
  runwayNumber: string;
  activeAlong: number;
  activeLateral: number;
  aimAlong: number;
  departureEndAlong: number;
}

export function getRunwayNumber(headingDeg: number): string {
  const num = ((Math.round(headingDeg / 10) % 36) + 36) % 36;
  return String(num === 0 ? 36 : num).padStart(2, '0');
}

/**
 * Projects world (x, z) into an airfield's local runway frame:
 * - along: distance along runway heading (+ toward departure end)
 * - lateral: signed perpendicular distance (+ to right of centerline)
 */
export function getLocalRunwayCoords(
  x: number,
  z: number,
  af: AirfieldDef,
): { lateral: number; along: number } {
  const rad = (af.headingDeg * Math.PI) / 180;
  const sinH = Math.abs(Math.sin(rad)) < 1e-12 ? 0 : Math.sin(rad);
  const cosH = Math.abs(Math.cos(rad)) < 1e-12 ? 0 : Math.cos(rad);
  const fwdX = sinH;
  const fwdZ = -cosH;
  const rightX = cosH;
  const rightZ = sinH;

  const dx = x - af.cx;
  const dz = z - af.cz;
  return {
    along: dx * fwdX + dz * fwdZ,
    lateral: dx * rightX + dz * rightZ,
  };
}

export function getAirfieldSpawn(af: AirfieldDef): AirfieldSpawn {
  const headingRad = (af.headingDeg * Math.PI) / 180;
  const sinH = Math.abs(Math.sin(headingRad)) < 1e-12 ? 0 : Math.sin(headingRad);
  const cosH = Math.abs(Math.cos(headingRad)) < 1e-12 ? 0 : Math.cos(headingRad);
  const x = af.cx + af.startAlong * sinH;
  const z = af.cz - af.startAlong * cosH;
  return {
    x,
    y: getTerrainHeight(x, z),
    z,
    headingRad,
  };
}

/**
 * Resolves the active runway end (primary vs. reciprocal) from aircraft heading
 * and position, projecting local coordinates into that end's approach frame.
 */
export function getActiveRunwayEnd(
  x: number,
  z: number,
  headingDeg: number,
  af: AirfieldDef,
): ActiveRunwayEnd {
  const { lateral, along } = getLocalRunwayCoords(x, z, af);
  const relRad = ((headingDeg - af.headingDeg) * Math.PI) / 180;
  const cosRel = Math.cos(relRad);

  const isReciprocal = Math.abs(cosRel) < 0.15 ? along > 0 : cosRel < 0;
  const activeHeading = isReciprocal ? (af.headingDeg + 180) % 360 : af.headingDeg;

  return {
    isReciprocal,
    runwayNumber: getRunwayNumber(activeHeading),
    activeAlong: isReciprocal ? -along : along,
    activeLateral: isReciprocal ? -lateral : lateral,
    aimAlong: -af.length / 2 + 140,
    departureEndAlong: af.length / 2,
  };
}

export function findRunwayAt(x: number, z: number): AirfieldDef | null {
  for (const af of AIRFIELDS) {
    const { lateral, along } = getLocalRunwayCoords(x, z, af);
    if (Math.abs(lateral) <= af.width / 2 && Math.abs(along) <= af.length / 2) {
      return af;
    }
  }
  return null;
}

export function isOnRunway(x: number, z: number): boolean {
  return findRunwayAt(x, z) !== null;
}

export function getNearestAirfield(x: number, z: number): AirfieldDef {
  let best = AIRFIELDS[0];
  let bestDistSq = Infinity;
  for (const af of AIRFIELDS) {
    const dx = x - af.cx;
    const dz = z - af.cz;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = af;
    }
  }
  return best;
}

function getValleyIslandHeight(x: number, z: number): number {
  const dx = Math.max(0, Math.abs(x) - 110) / 340;
  const dz = Math.max(0, Math.abs(z) - 720) / 420;
  const plateauBlend = smoothstep(0, 1, Math.hypot(dx, dz));
  const northCorridor = z < -450 ? smoothstep(90, 420, Math.abs(x)) : 1;

  const hills =
    65 * Math.sin(x * 0.0024 + 0.5) * Math.cos(z * 0.0021 - 0.3) +
    38 * Math.sin(x * 0.0053 - z * 0.0041) +
    18 * Math.cos(x * 0.011 + z * 0.009);

  const ridgeMask = smoothstep(380, 1150, Math.abs(x) * 0.95 + Math.max(0, -z - 900) * 0.45);
  const mountainPeaks =
    ridgeMask *
    northCorridor *
    (185 + 95 * Math.sin(x * 0.0042 + 1.1) * Math.sin(z * 0.0038 + 0.7));

  const rawHeight = RUNWAY.elevation + 22 + hills + mountainPeaks;
  return RUNWAY.elevation + (rawHeight - RUNWAY.elevation) * plateauBlend;
}

function getRidgeIslandHeight(rx: number, rz: number): number {
  const dx = Math.max(0, Math.abs(rx) - 460) / 260;
  const dz = Math.max(0, Math.abs(rz) - 110) / 260;
  const plateauBlend = smoothstep(0, 1, Math.hypot(dx, dz));

  const slopes =
    48 * Math.sin(rx * 0.0036 + 0.8) * Math.cos(rz * 0.0039 - 0.4) +
    22 * Math.cos(rx * 0.0085 - rz * 0.0072);
  const rawHeight = 56 + slopes;
  return 42 + (rawHeight - 42) * plateauBlend;
}

/**
 * Deterministic infinite heightmap shared by 3D terrain rendering and ground physics.
 * Returns elevation in meters MSL (<= 0 represents ocean water).
 */
export function getTerrainHeight(x: number, z: number): number {
  const oceanDepth = -12;

  // Home Valley Intl island (centered at 0, 0)
  const vlyRadius = Math.hypot(x, z);
  const vlyMask = 1 - smoothstep(1450, 1950, vlyRadius);

  // Ridge Strip coastal island (centered at 2400, -1900)
  const rx = x - AIRFIELDS[1].cx;
  const rz = z - AIRFIELDS[1].cz;
  const rdgRadius = Math.hypot(rx * 0.85, rz * 1.1);
  const rdgMask = 1 - smoothstep(780, 1220, rdgRadius);

  let height = oceanDepth;
  if (vlyMask > 0) {
    const hVly = getValleyIslandHeight(x, z);
    height = oceanDepth * (1 - vlyMask) + hVly * vlyMask;
  }
  if (rdgMask > 0) {
    const hRdg = getRidgeIslandHeight(rx, rz);
    height = height * (1 - rdgMask) + hRdg * rdgMask;
  }

  // Distant procedural ocean islands so infinite flight never hits an empty void
  const farBlend = smoothstep(2850, 3650, vlyRadius) * smoothstep(1050, 1550, rdgRadius);
  if (farBlend > 0) {
    const macro =
      Math.sin(x * 0.00072 + 1.2) * Math.cos(z * 0.00068 - 0.6) +
      0.45 * Math.sin((x - z) * 0.00043);
    const islandShape = smoothstep(0.18, 0.78, macro);
    const detail = 42 * Math.sin(x * 0.0041) * Math.cos(z * 0.0039) + 20 * Math.cos(x * 0.009 + z * 0.008);
    const hFar = oceanDepth + islandShape * (135 + detail);
    height = height * (1 - farBlend) + hFar * farBlend;
  }

  return height;
}
