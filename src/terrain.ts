import { DEG2RAD, projectHeadingCoords, segmentIntersectsBox, smoothstep } from './math';

export const WORLD_SIZE = 4400;
export const TOWER_LOCAL_X = 62;
export const TOWER_LOCAL_Z = 160;
export const MT_PYRE_POS = { x: 4800, z: 4800, outerRadius: 950, craterRadius: 210 } as const;
export const AREA_52_POS = { x: -4800, z: 4400, width: 32, length: 260, elevation: 18 } as const;

export interface AirfieldDef {
  readonly id: string;
  readonly airportId?: string;
  readonly name: string;
  readonly cx: number;
  readonly cz: number;
  readonly width: number;
  readonly length: number;
  readonly elevation: number;
  readonly headingDeg: number; // 0 = North (-Z), 90 = East (+X)
  readonly startAlong: number; // spawn offset along runway from center
  readonly hasTower: boolean;
}

export function getAirfieldAirportId(af: AirfieldDef): string {
  return af.airportId ?? af.id;
}

export const VLY_INTERSECTION = { x: 0, z: -200 } as const;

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
  {
    id: 'VLY-H',
    airportId: 'VLY',
    name: 'Valley Intl Heavy',
    cx: 104,
    cz: -260,
    width: 56,
    length: 1800,
    elevation: 12,
    headingDeg: 60,
    startAlong: -800,
    hasTower: false,
  },
];

const SIN_60 = Math.sin(60 * DEG2RAD);
const COS_60 = Math.cos(60 * DEG2RAD);

/** Projects Valley Intl 06/24 local (along, lateral) coordinates into world (x, z). */
export function heavyRunwayLocalToWorld(along: number, lateral: number): [number, number] {
  return [104 + along * SIN_60 + lateral * COS_60, -260 - along * COS_60 + lateral * SIN_60];
}

export interface PavedZoneDef {
  readonly id: string;
  readonly airportId: string;
  readonly kind: 'taxiway' | 'apron' | 'hangar-floor';
  readonly cx: number;
  readonly cz: number;
  readonly width: number;
  readonly length: number;
  readonly headingDeg: number;
  readonly serviceable: boolean;
}

export interface HangarVisualSpec {
  readonly id: string;
  readonly cx: number;
  readonly cz: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly roofType: 'arched' | 'gabled';
  readonly openBay: boolean;
  readonly roofHex: number;
  readonly wallHex: number;
}

export const VLY_HANGARS: readonly HangarVisualSpec[] = [
  { id: 'hangar-1', cx: 68, cz: 220, width: 28, depth: 34, height: 10, roofType: 'arched', openBay: false, roofHex: 0x64748b, wallHex: 0x475569 },
  { id: 'hangar-2', cx: 152, cz: 305, width: 28, depth: 32, height: 10, roofType: 'arched', openBay: true, roofHex: 0x3b82f6, wallHex: 0xe2e8f0 },
  { id: 'hangar-3', cx: 152, cz: 363.5, width: 28, depth: 32, height: 10, roofType: 'gabled', openBay: true, roofHex: 0x0ea5e9, wallHex: 0xe2e8f0 },
  { id: 'hangar-4', cx: 152, cz: 422, width: 28, depth: 32, height: 10, roofType: 'arched', openBay: true, roofHex: 0x10b981, wallHex: 0xe2e8f0 },
  { id: 'hangar-5', cx: 272, cz: 220, width: 44, depth: 48, height: 14, roofType: 'gabled', openBay: false, roofHex: 0x334155, wallHex: 0xcbd5e1 },
  { id: 'hangar-6', cx: 272, cz: 310, width: 44, depth: 48, height: 14, roofType: 'gabled', openBay: false, roofHex: 0x475569, wallHex: 0xcbd5e1 },
];

export const VLY_TERMINAL_SPEC = {
  alongCenter: 230,
  latCenter: 229,
  length: 240,
  depth: 38,
  height: 16,
  gateAlongs: [135, 195, 260, 325] as const,
} as const;

export const VLY_FUEL_FARM = { cx: 245, cz: 95 } as const;
export const VLY_RADAR_POS = { cx: 360, cz: 145 } as const;

const [bravoCx, bravoCz] = heavyRunwayLocalToWorld(0, 76);
const [b1Cx, b1Cz] = heavyRunwayLocalToWorld(-820, 52);
const [b2Cx, b2Cz] = heavyRunwayLocalToWorld(280, 52);
const [b3Cx, b3Cz] = heavyRunwayLocalToWorld(820, 52);
const [heavyApronCx, heavyApronCz] = heavyRunwayLocalToWorld(230, 155.5);
const [linkEndX, linkEndZ] = heavyRunwayLocalToWorld(112, 108);
const linkDx = linkEndX - 195;
const linkDz = linkEndZ - 115;

export const VLY_PAVED_ZONES: readonly PavedZoneDef[] = [
  { id: 'tx-alpha', airportId: 'VLY', kind: 'taxiway', cx: 42, cz: 207.5, width: 16, length: 705, headingDeg: 0, serviceable: false },
  { id: 'tx-a1', airportId: 'VLY', kind: 'taxiway', cx: 30, cz: 540, width: 24, length: 18, headingDeg: 0, serviceable: false },
  { id: 'tx-a2', airportId: 'VLY', kind: 'taxiway', cx: 34, cz: 260, width: 32, length: 18, headingDeg: 0, serviceable: false },
  { id: 'tx-a3', airportId: 'VLY', kind: 'taxiway', cx: 30, cz: -20, width: 24, length: 18, headingDeg: 0, serviceable: false },
  { id: 'tx-bravo', airportId: 'VLY', kind: 'taxiway', cx: bravoCx, cz: bravoCz, width: 20, length: 1680, headingDeg: 60, serviceable: false },
  { id: 'tx-b1', airportId: 'VLY', kind: 'taxiway', cx: b1Cx, cz: b1Cz, width: 48, length: 22, headingDeg: 60, serviceable: false },
  { id: 'tx-b2', airportId: 'VLY', kind: 'taxiway', cx: b2Cx, cz: b2Cz, width: 48, length: 22, headingDeg: 60, serviceable: false },
  { id: 'tx-b3', airportId: 'VLY', kind: 'taxiway', cx: b3Cx, cz: b3Cz, width: 48, length: 22, headingDeg: 60, serviceable: false },
  { id: 'apron-heavy', airportId: 'VLY', kind: 'apron', cx: heavyApronCx, cz: heavyApronCz, width: 139, length: 300, headingDeg: 60, serviceable: true },
  { id: 'apron-ga', airportId: 'VLY', kind: 'apron', cx: 132.5, cz: 297.5, width: 165, length: 365, headingDeg: 0, serviceable: true },
  { id: 'apron-comm', airportId: 'VLY', kind: 'apron', cx: 232.5, cz: 265, width: 35, length: 200, headingDeg: 0, serviceable: true },
  {
    id: 'tx-apron-link',
    airportId: 'VLY',
    kind: 'taxiway',
    cx: (195 + linkEndX) * 0.5,
    cz: (115 + linkEndZ) * 0.5,
    width: 20,
    length: Math.hypot(linkDx, linkDz) + 20,
    headingDeg: (Math.atan2(linkDx, -linkDz) * 180) / Math.PI,
    serviceable: false,
  },
  ...VLY_HANGARS.filter((h) => h.openBay).map(
    (h): PavedZoneDef => ({
      id: `${h.id}-floor`,
      airportId: 'VLY',
      kind: 'hangar-floor',
      cx: h.cx,
      cz: h.cz,
      width: h.width,
      length: h.depth,
      headingDeg: 0,
      serviceable: true,
    }),
  ),
];

export const RDG_PAVED_ZONES: readonly PavedZoneDef[] = [
  { id: 'rdg-apron', airportId: 'RDG', kind: 'apron', cx: 2360, cz: -1871, width: 64, length: 30, headingDeg: 0, serviceable: true },
];

interface AirfieldSpawn {
  x: number;
  y: number;
  z: number;
  headingRad: number;
}

interface ActiveRunwayEnd {
  isReciprocal: boolean;
  runwayNumber: string;
  activeAlong: number;
  activeLateral: number;
  aimAlong: number;
  departureEndAlong: number;
}

function getHeadingBasis(headingDeg: number): { headingRad: number; sinH: number; cosH: number } {
  const headingRad = headingDeg * DEG2RAD;
  const rawSin = Math.sin(headingRad);
  const rawCos = Math.cos(headingRad);
  return {
    headingRad,
    sinH: Math.abs(rawSin) < 1e-12 ? 0 : rawSin,
    cosH: Math.abs(rawCos) < 1e-12 ? 0 : rawCos,
  };
}

export function getAimOffset(af: AirfieldDef): number {
  return Math.max(80, af.length / 2 - 140);
}

export function getRunwayNumber(headingDeg: number): string {
  if (!Number.isFinite(headingDeg)) return '36';
  const num = ((Math.round(headingDeg / 10) % 36) + 36) % 36;
  return String(num === 0 ? 36 : num).padStart(2, '0');
}

export function getTowerPosition(af: AirfieldDef): [number, number, number] {
  if (getAirfieldAirportId(af) === 'VLY') {
    const vly = AIRFIELDS[0];
    return [vly.cx + TOWER_LOCAL_X, vly.elevation + 27, vly.cz + TOWER_LOCAL_Z];
  }
  return [af.cx - 40, af.elevation + 18, af.cz - 75];
}

type AirfieldStructurePart = 'tower' | 'hangar' | 'building';

interface AirfieldStructureCollision {
  readonly t: number;
  readonly part: AirfieldStructurePart;
  readonly airfieldId: string;
  readonly reason: string;
  readonly hitX: number;
  readonly hitY: number;
  readonly hitZ: number;
}

interface AirfieldBoxDef {
  readonly part: AirfieldStructurePart;
  readonly reason: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

const HANGAR_WALL_THICK = 1.5;

const TOWER_FIELD_STRUCTURES: readonly AirfieldBoxDef[] = [
  {
    part: 'tower',
    reason: 'CRASHED INTO WATCH TOWER',
    minX: TOWER_LOCAL_X - 3,
    maxX: TOWER_LOCAL_X + 3,
    minY: 0,
    maxY: 22,
    minZ: TOWER_LOCAL_Z - 3,
    maxZ: TOWER_LOCAL_Z + 3,
  },
  {
    part: 'tower',
    reason: 'CRASHED INTO WATCH TOWER',
    minX: TOWER_LOCAL_X - 5.5,
    maxX: TOWER_LOCAL_X + 5.5,
    minY: 21.9,
    maxY: 26.6,
    minZ: TOWER_LOCAL_Z - 5.5,
    maxZ: TOWER_LOCAL_Z + 5.5,
  },
  {
    part: 'tower',
    reason: 'CRASHED INTO WATCH TOWER',
    minX: TOWER_LOCAL_X - 1.0,
    maxX: TOWER_LOCAL_X + 1.0,
    minY: 26.6,
    maxY: 27.7,
    minZ: TOWER_LOCAL_Z - 1.0,
    maxZ: TOWER_LOCAL_Z + 1.0,
  },
  ...VLY_HANGARS.flatMap((h): AirfieldBoxDef[] => {
    const hw = h.width * 0.5;
    const hd = h.depth * 0.5;
    if (!h.openBay) {
      return [
        {
          part: 'hangar',
          reason: 'CRASHED INTO HANGAR',
          minX: h.cx - hw,
          maxX: h.cx + hw,
          minY: 0,
          maxY: h.height,
          minZ: h.cz - hd,
          maxZ: h.cz + hd,
        },
      ];
    }
    // Hollow open-bay hangars face -X: side walls, back wall, and roof form a clear tunnel
    return [
      {
        part: 'hangar',
        reason: 'CRASHED INTO HANGAR',
        minX: h.cx - hw,
        maxX: h.cx + hw,
        minY: 0,
        maxY: h.height,
        minZ: h.cz - hd,
        maxZ: h.cz - hd + HANGAR_WALL_THICK,
      },
      {
        part: 'hangar',
        reason: 'CRASHED INTO HANGAR',
        minX: h.cx - hw,
        maxX: h.cx + hw,
        minY: 0,
        maxY: h.height,
        minZ: h.cz + hd - HANGAR_WALL_THICK,
        maxZ: h.cz + hd,
      },
      {
        part: 'hangar',
        reason: 'CRASHED INTO HANGAR',
        minX: h.cx + hw - HANGAR_WALL_THICK,
        maxX: h.cx + hw,
        minY: 0,
        maxY: h.height,
        minZ: h.cz - hd,
        maxZ: h.cz + hd,
      },
      {
        part: 'hangar',
        reason: 'CRASHED INTO HANGAR',
        minX: h.cx - hw,
        maxX: h.cx + hw,
        minY: h.height - 1.0,
        maxY: h.height + 3.2,
        minZ: h.cz - hd,
        maxZ: h.cz + hd,
      },
    ];
  }),
  {
    part: 'building',
    reason: 'CRASHED INTO FUEL FARM',
    minX: VLY_FUEL_FARM.cx - 18,
    maxX: VLY_FUEL_FARM.cx + 18,
    minY: 0,
    maxY: 6.5,
    minZ: VLY_FUEL_FARM.cz - 13,
    maxZ: VLY_FUEL_FARM.cz + 13,
  },
  {
    part: 'building',
    reason: 'CRASHED INTO RADAR TOWER',
    minX: VLY_RADAR_POS.cx - 5,
    maxX: VLY_RADAR_POS.cx + 5,
    minY: 0,
    maxY: 22,
    minZ: VLY_RADAR_POS.cz - 5,
    maxZ: VLY_RADAR_POS.cz + 5,
  },
];

const HEAVY_FIELD_STRUCTURES: readonly AirfieldBoxDef[] = [
  {
    part: 'building',
    reason: 'CRASHED INTO TERMINAL',
    minX: VLY_TERMINAL_SPEC.latCenter - VLY_TERMINAL_SPEC.depth * 0.5,
    maxX: VLY_TERMINAL_SPEC.latCenter + VLY_TERMINAL_SPEC.depth * 0.5,
    minY: 0,
    maxY: VLY_TERMINAL_SPEC.height,
    minZ: -(VLY_TERMINAL_SPEC.alongCenter + VLY_TERMINAL_SPEC.length * 0.5),
    maxZ: -(VLY_TERMINAL_SPEC.alongCenter - VLY_TERMINAL_SPEC.length * 0.5),
  },
  {
    part: 'building',
    reason: 'CRASHED INTO TERMINAL',
    minX: VLY_TERMINAL_SPEC.latCenter - 15,
    maxX: VLY_TERMINAL_SPEC.latCenter + 15,
    minY: VLY_TERMINAL_SPEC.height,
    maxY: VLY_TERMINAL_SPEC.height + 3,
    minZ: -(VLY_TERMINAL_SPEC.alongCenter + 60),
    maxZ: -(VLY_TERMINAL_SPEC.alongCenter - 60),
  },
  ...VLY_TERMINAL_SPEC.gateAlongs.map(
    (s): AirfieldBoxDef => ({
      part: 'building',
      reason: 'CRASHED INTO JETWAY',
      minX: 186,
      maxX: VLY_TERMINAL_SPEC.latCenter - VLY_TERMINAL_SPEC.depth * 0.5,
      minY: 3.5,
      maxY: 7.5,
      minZ: -(s + 2.5),
      maxZ: -(s - 2.5),
    }),
  ),
];

/** Tests world segment (a -> b) against airfield watch tower, hangar, and ops buildings. */
export function getAirfieldStructureCollision(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  opts?: {
    padXZ?: number;
    padY?: number;
    gearHeight?: number;
  },
): AirfieldStructureCollision | null {
  const padXZ = opts?.padXZ ?? 1.2;
  const padY = opts?.padY ?? 0.35;
  const gearH = opts?.gearHeight ?? 0;

  let bestT = Infinity;
  let bestHit: AirfieldBoxDef | null = null;
  let bestAirfieldId = '';

  const testBox = (
    box: AirfieldBoxDef,
    afId: string,
    axL: number,
    ayL: number,
    azL: number,
    bxL: number,
    byL: number,
    bzL: number,
  ): void => {
    const t = segmentIntersectsBox(
      axL,
      ayL,
      azL,
      bxL,
      byL,
      bzL,
      box.minX - padXZ,
      box.maxX + padXZ,
      box.minY - (box.minY > 0 ? padY : 0.1),
      box.maxY + gearH + padY,
      box.minZ - padXZ,
      box.maxZ + padXZ,
    );
    if (t !== null && t < bestT) {
      bestT = t;
      bestHit = box;
      bestAirfieldId = afId;
    }
  };

  for (const af of AIRFIELDS) {
    const broadRadius = getAirfieldAirportId(af) === 'VLY' ? 680 : 320;
    const minWorldX = Math.min(ax, bx);
    const maxWorldX = Math.max(ax, bx);
    const minWorldZ = Math.min(az, bz);
    const maxWorldZ = Math.max(az, bz);
    if (
      maxWorldX < af.cx - broadRadius ||
      minWorldX > af.cx + broadRadius ||
      maxWorldZ < af.cz - broadRadius ||
      minWorldZ > af.cz + broadRadius
    ) {
      continue;
    }

    const aLocal = getLocalRunwayCoords(ax, az, af);
    const bLocal = getLocalRunwayCoords(bx, bz, af);
    const ayLocal = ay - af.elevation;
    const byLocal = by - af.elevation;

    if (af.hasTower) {
      for (const box of TOWER_FIELD_STRUCTURES) {
        testBox(box, af.id, aLocal.lateral, ayLocal, -aLocal.along, bLocal.lateral, byLocal, -bLocal.along);
      }
    } else if (af.id === 'VLY-H') {
      for (const box of HEAVY_FIELD_STRUCTURES) {
        testBox(box, getAirfieldAirportId(af), aLocal.lateral, ayLocal, -aLocal.along, bLocal.lateral, byLocal, -bLocal.along);
      }
    } else {
      const shedCenterX = af.width / 2 + 16;
      testBox(
        {
          part: 'building',
          reason: 'CRASHED INTO AIRFIELD BUILDING',
          minX: shedCenterX - 6.5,
          maxX: shedCenterX + 6.5,
          minY: 0,
          maxY: 5.5,
          minZ: 33.5,
          maxZ: 46.5,
        },
        af.id,
        aLocal.lateral,
        ayLocal,
        -aLocal.along,
        bLocal.lateral,
        byLocal,
        -bLocal.along,
      );
    }
  }

  if (bestHit === null) return null;
  const hit: AirfieldBoxDef = bestHit;
  return {
    t: bestT,
    part: hit.part,
    airfieldId: bestAirfieldId,
    reason: hit.reason,
    hitX: ax + (bx - ax) * bestT,
    hitY: ay + (by - ay) * bestT,
    hitZ: az + (bz - az) * bestT,
  };
}

// Projects world (x, z) into local runway coords (+along = toward departure end, +lateral = right)
export function getLocalRunwayCoords(
  x: number,
  z: number,
  af: AirfieldDef,
): { lateral: number; along: number } {
  const { sinH, cosH } = getHeadingBasis(af.headingDeg);
  return projectHeadingCoords(x, z, af.cx, af.cz, sinH, cosH);
}

export function getAirfieldSpawn(af: AirfieldDef): AirfieldSpawn {
  const { headingRad, sinH, cosH } = getHeadingBasis(af.headingDeg);
  const x = af.cx + af.startAlong * sinH;
  const z = af.cz - af.startAlong * cosH;
  return { x, y: Math.max(getTerrainHeight(x, z), af.elevation), z, headingRad };
}

// Resolves primary vs. reciprocal runway end from heading and position
export function getActiveRunwayEnd(
  x: number,
  z: number,
  headingDeg: number,
  af: AirfieldDef,
): ActiveRunwayEnd {
  const { lateral, along } = getLocalRunwayCoords(x, z, af);
  const cosRel = Math.cos((headingDeg - af.headingDeg) * DEG2RAD);
  const isReciprocal = Math.abs(cosRel) < 0.15 ? along > 0 : cosRel < 0;
  const activeHeading = isReciprocal ? (af.headingDeg + 180) % 360 : af.headingDeg;

  return {
    isReciprocal,
    runwayNumber: getRunwayNumber(activeHeading),
    activeAlong: isReciprocal ? -along : along,
    activeLateral: isReciprocal ? -lateral : lateral,
    aimAlong: -getAimOffset(af),
    departureEndAlong: af.length / 2,
  };
}

function isPointInZone(x: number, z: number, zone: PavedZoneDef): boolean {
  const { sinH, cosH } = getHeadingBasis(zone.headingDeg);
  const { along, lateral } = projectHeadingCoords(x, z, zone.cx, zone.cz, sinH, cosH);
  return Math.abs(lateral) <= zone.width * 0.5 + 1e-6 && Math.abs(along) <= zone.length * 0.5 + 1e-6;
}

export function isOnArea52Strip(x: number, z: number): boolean {
  return (
    Math.abs(x - AREA_52_POS.x) <= AREA_52_POS.width * 0.5 + 1e-6 &&
    Math.abs(z - AREA_52_POS.z) <= AREA_52_POS.length * 0.5 + 1e-6
  );
}

export function isOnOuterIsland(x: number, z: number): boolean {
  const vlyRadius = Math.hypot(x, z);
  const rdgRadius = Math.hypot(x - AIRFIELDS[1].cx, z - AIRFIELDS[1].cz);
  return vlyRadius > 3000 && rdgRadius > 1350 && getTerrainHeight(x, z) > 0;
}

export function isOnPavedSurface(x: number, z: number): boolean {
  if (findRunwayAt(x, z) !== null || isOnArea52Strip(x, z)) return true;
  for (const zone of VLY_PAVED_ZONES) {
    if (isPointInZone(x, z, zone)) return true;
  }
  for (const zone of RDG_PAVED_ZONES) {
    if (isPointInZone(x, z, zone)) return true;
  }
  return false;
}

export function findServicePadAt(x: number, z: number): string | null {
  const rw = findRunwayAt(x, z);
  if (rw) return getAirfieldAirportId(rw);
  for (const zone of VLY_PAVED_ZONES) {
    if (zone.serviceable && isPointInZone(x, z, zone)) return zone.airportId;
  }
  for (const zone of RDG_PAVED_ZONES) {
    if (zone.serviceable && isPointInZone(x, z, zone)) return zone.airportId;
  }
  return null;
}

export function findRunwayAt(x: number, z: number): AirfieldDef | null {
  for (const af of AIRFIELDS) {
    const { lateral, along } = getLocalRunwayCoords(x, z, af);
    if (Math.abs(lateral) <= af.width / 2 + 1e-6 && Math.abs(along) <= af.length / 2 + 1e-6) {
      return af;
    }
  }
  return null;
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
  const baseElev = AIRFIELDS[0].elevation;
  const dx36 = Math.max(0, Math.abs(x) - 110) / 340;
  const dz36 = Math.max(0, Math.abs(z) - 720) / 420;
  const blend36 = smoothstep(0, 1, Math.hypot(dx36, dz36));

  const dxH = x - 104;
  const dzH = z + 260;
  const alongH = dxH * SIN_60 - dzH * COS_60;
  const latH = dxH * COS_60 + dzH * SIN_60;
  const blend06 = smoothstep(
    0,
    1,
    Math.hypot(Math.max(0, Math.abs(latH) - 110) / 300, Math.max(0, Math.abs(alongH) - 1020) / 400),
  );

  // Keep SE terminal, hangars, fuel farm, and ASR radar plateau flat at 12 m
  const blendCompound = smoothstep(
    0,
    1,
    Math.hypot(Math.max(0, Math.abs(x - 280) - 280) / 240, Math.max(0, Math.abs(z - 50) - 430) / 280),
  );
  const plateauBlend = Math.min(blend36, blend06, blendCompound);

  const northCorridor = z < -450 ? smoothstep(90, 420, Math.abs(x)) : 1;
  const corridor06 = Math.abs(alongH) > 650 ? smoothstep(130, 460, Math.abs(latH)) : 1;

  const hills =
    65 * Math.sin(x * 0.0024 + 0.5) * Math.cos(z * 0.0021 - 0.3) +
    38 * Math.sin(x * 0.0053 - z * 0.0041) +
    18 * Math.cos(x * 0.011 + z * 0.009);

  const ridgeMask = smoothstep(380, 1150, Math.abs(x) * 0.95 + Math.max(0, -z - 900) * 0.45);
  const mountainPeaks =
    ridgeMask *
    northCorridor *
    corridor06 *
    (185 + 95 * Math.sin(x * 0.0042 + 1.1) * Math.sin(z * 0.0038 + 0.7));

  const hillScale = 0.35 + 0.65 * corridor06;
  const rawHeight = baseElev + 22 + hills * hillScale + mountainPeaks;
  return baseElev + (rawHeight - baseElev) * plateauBlend;
}

function getRidgeIslandHeight(rx: number, rz: number): number {
  const baseElev = AIRFIELDS[1].elevation;
  const dx = Math.max(0, Math.abs(rx) - 460) / 260;
  const dz = Math.max(0, Math.abs(rz) - 110) / 260;
  const plateauBlend = smoothstep(0, 1, Math.hypot(dx, dz));

  const slopes =
    48 * Math.sin(rx * 0.0036 + 0.8) * Math.cos(rz * 0.0039 - 0.4) +
    22 * Math.cos(rx * 0.0085 - rz * 0.0072);
  const rawHeight = 56 + slopes;
  return baseElev + (rawHeight - baseElev) * plateauBlend;
}

// Deterministic infinite heightmap shared by terrain mesh and ground physics (<= 0 is ocean)
export function getTerrainHeight(x: number, z: number): number {
  const oceanDepth = -12;

  const vlyRadius = Math.hypot(x, z);
  const vlyMask = 1 - smoothstep(1450, 1950, vlyRadius);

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

  // Procedural outer islands beyond the two home airfields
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

  // Hidden outer landmarks: Mt. Pyre Caldera & Area 52 unmarked island strip
  const pyreDist = Math.hypot(x - MT_PYRE_POS.x, z - MT_PYRE_POS.z);
  if (pyreDist < MT_PYRE_POS.outerRadius) {
    const islandMask = 1 - smoothstep(680, MT_PYRE_POS.outerRadius, pyreDist);
    const cone = 1 - smoothstep(MT_PYRE_POS.craterRadius, 800, pyreDist);
    const craterDip = 1 - smoothstep(40, MT_PYRE_POS.craterRadius, pyreDist);
    const ridgeNoise = 16 * Math.sin(x * 0.012) * Math.cos(z * 0.011);
    const hPyre = oceanDepth + islandMask * (24 + 408 * cone - 235 * craterDip + ridgeNoise * cone);
    height = height * (1 - islandMask) + hPyre * islandMask;
  }

  const a52Dx = Math.max(0, Math.abs(x - AREA_52_POS.x) - 110) / 360;
  const a52Dz = Math.max(0, Math.abs(z - AREA_52_POS.z) - 240) / 380;
  const a52IslandMask = 1 - smoothstep(0.35, 1.0, Math.hypot(a52Dx, a52Dz));
  if (a52IslandMask > 0) {
    const stripDx = Math.max(0, Math.abs(x - AREA_52_POS.x) - AREA_52_POS.width * 0.65) / 60;
    const stripDz = Math.max(0, Math.abs(z - AREA_52_POS.z) - AREA_52_POS.length * 0.56) / 70;
    const plateauBlend = smoothstep(0, 1, Math.hypot(stripDx, stripDz));
    const hills = 24 * Math.sin(x * 0.008) * Math.cos(z * 0.007) + 12;
    const hA52 = AREA_52_POS.elevation + hills * plateauBlend;
    height = height * (1 - a52IslandMask) + hA52 * a52IslandMask;
  }

  return height;
}
