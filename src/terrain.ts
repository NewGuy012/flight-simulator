import {
  clamp,
  computeBearingDeg,
  DEG2RAD,
  distPointToSegmentSq,
  lerp,
  projectHeadingCoords,
  segmentIntersectsBox,
  smoothstep,
} from './math';

export const WORLD_SIZE = 4400;
export const TOWER_LOCAL_X = 62;
export const TOWER_LOCAL_Z = 160;
export const MT_PYRE_POS = { x: 4800, z: 4800, outerRadius: 950, craterRadius: 210 } as const;
export const AREA_52_POS = { x: -4800, z: 4400, width: 36, length: 750, elevation: 18 } as const;
export const AREA_52_RESTRICTED_RADIUS_M = 950;
export const AREA_52_TOWER_POS = { x: AREA_52_POS.x + 100, z: AREA_52_POS.z - 285 } as const;
export const AREA_52_RADOME_POS = { x: AREA_52_POS.x + 170, z: AREA_52_POS.z - 290, radius: 10, pedestalH: 6 } as const;
export const AREA_52_RADAR_POS = { x: AREA_52_POS.x + 175, z: AREA_52_POS.z + 45 } as const;
export const AREA_52_FUEL_POS = { x: AREA_52_POS.x + 180, z: AREA_52_POS.z + 110 } as const;
export const AREA_52_HELIPAD_POS = { x: AREA_52_POS.x + 102, z: AREA_52_POS.z + 255 } as const;
export const AREA_52_SILO_POS = { x: AREA_52_POS.x + 126, z: AREA_52_POS.z + 305 } as const;
export const MONOLITH_POS = { x: AREA_52_POS.x + 182, y: AREA_52_POS.elevation + 5, z: AREA_52_POS.z + 180 } as const;
export const BRIDGE_ANCHOR_SPEC = (() => {
  const startX = 1650;
  const startZ = -415;
  const endX = 2180;
  const endZ = -1080;
  const dx = endX - startX;
  const dz = endZ - startZ;
  const length = Math.hypot(dx, dz);
  const dirX = dx / length;
  const dirZ = dz / length;
  return {
    startX,
    startZ,
    endX,
    endZ,
    midX: (startX + endX) * 0.5,
    midZ: (startZ + endZ) * 0.5,
    length,
    dirX,
    dirZ,
    // Right-handed perp in XZ plane
    normX: -dirZ,
    normZ: dirX,
    headingRad: Math.atan2(dirX, dirZ),
    deckY: 48,
    valleyPortalAlong: -442,
    ridgePortalAlong: 380,
    boreDepth: 26,
  } as const;
})();

export interface AirfieldDef {
  readonly id: string;
  readonly airportId?: string;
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
  {
    id: 'hangar-1',
    cx: 68,
    cz: 220,
    width: 28,
    depth: 34,
    height: 10,
    roofType: 'arched',
    openBay: false,
    roofHex: 0x64748b,
    wallHex: 0x475569,
  },
  {
    id: 'hangar-2',
    cx: 152,
    cz: 305,
    width: 28,
    depth: 32,
    height: 10,
    roofType: 'arched',
    openBay: true,
    roofHex: 0x3b82f6,
    wallHex: 0xe2e8f0,
  },
  {
    id: 'hangar-3',
    cx: 152,
    cz: 363.5,
    width: 28,
    depth: 32,
    height: 10,
    roofType: 'gabled',
    openBay: true,
    roofHex: 0x0ea5e9,
    wallHex: 0xe2e8f0,
  },
  {
    id: 'hangar-4',
    cx: 152,
    cz: 422,
    width: 28,
    depth: 32,
    height: 10,
    roofType: 'arched',
    openBay: true,
    roofHex: 0x10b981,
    wallHex: 0xe2e8f0,
  },
  {
    id: 'hangar-5',
    cx: 272,
    cz: 220,
    width: 44,
    depth: 48,
    height: 14,
    roofType: 'gabled',
    openBay: false,
    roofHex: 0x334155,
    wallHex: 0xcbd5e1,
  },
  {
    id: 'hangar-6',
    cx: 272,
    cz: 310,
    width: 44,
    depth: 48,
    height: 14,
    roofType: 'gabled',
    openBay: false,
    roofHex: 0x475569,
    wallHex: 0xcbd5e1,
  },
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
  { airportId: 'VLY', kind: 'taxiway', cx: 42, cz: 207.5, width: 16, length: 705, headingDeg: 0, serviceable: false },
  { airportId: 'VLY', kind: 'taxiway', cx: 30, cz: 540, width: 24, length: 18, headingDeg: 0, serviceable: false },
  { airportId: 'VLY', kind: 'taxiway', cx: 34, cz: 260, width: 32, length: 18, headingDeg: 0, serviceable: false },
  { airportId: 'VLY', kind: 'taxiway', cx: 30, cz: -20, width: 24, length: 18, headingDeg: 0, serviceable: false },
  {
    airportId: 'VLY',
    kind: 'taxiway',
    cx: bravoCx,
    cz: bravoCz,
    width: 20,
    length: 1680,
    headingDeg: 60,
    serviceable: false,
  },
  { airportId: 'VLY', kind: 'taxiway', cx: b1Cx, cz: b1Cz, width: 48, length: 22, headingDeg: 60, serviceable: false },
  { airportId: 'VLY', kind: 'taxiway', cx: b2Cx, cz: b2Cz, width: 48, length: 22, headingDeg: 60, serviceable: false },
  { airportId: 'VLY', kind: 'taxiway', cx: b3Cx, cz: b3Cz, width: 48, length: 22, headingDeg: 60, serviceable: false },
  {
    airportId: 'VLY',
    kind: 'apron',
    cx: heavyApronCx,
    cz: heavyApronCz,
    width: 139,
    length: 300,
    headingDeg: 60,
    serviceable: true,
  },
  { airportId: 'VLY', kind: 'apron', cx: 132.5, cz: 297.5, width: 165, length: 365, headingDeg: 0, serviceable: true },
  { airportId: 'VLY', kind: 'apron', cx: 232.5, cz: 265, width: 35, length: 200, headingDeg: 0, serviceable: true },
  {
    airportId: 'VLY',
    kind: 'taxiway',
    cx: (195 + linkEndX) * 0.5,
    cz: (115 + linkEndZ) * 0.5,
    width: 20,
    length: Math.hypot(linkDx, linkDz) + 20,
    headingDeg: computeBearingDeg(0, 0, linkDx, linkDz),
    serviceable: false,
  },
  ...VLY_HANGARS.filter((h) => h.openBay).map((h): PavedZoneDef => ({
    airportId: 'VLY',
    kind: 'hangar-floor',
    cx: h.cx,
    cz: h.cz,
    width: h.width,
    length: h.depth,
    headingDeg: 0,
    serviceable: true,
  })),
];

export const RDG_PAVED_ZONES: readonly PavedZoneDef[] = [
  { airportId: 'RDG', kind: 'apron', cx: 2360, cz: -1871, width: 64, length: 30, headingDeg: 0, serviceable: true },
];

export const AREA_52_HANGAR_52: HangarVisualSpec = {
  id: 'a52-hangar-52',
  cx: AREA_52_POS.x + 182,
  cz: AREA_52_POS.z - 40,
  width: 42,
  depth: 44,
  height: 15,
  roofType: 'arched',
  openBay: true,
  roofHex: 0x334155,
  wallHex: 0x475569,
};

export const AREA_52_SHELTERS: readonly HangarVisualSpec[] = [
  {
    id: 'a52-has-1',
    cx: AREA_52_POS.x + 178,
    cz: AREA_52_POS.z - 110,
    width: 26,
    depth: 30,
    height: 10,
    roofType: 'arched',
    openBay: false,
    roofHex: 0x64748b,
    wallHex: 0x94a3b8,
  },
  {
    id: 'a52-has-2',
    cx: AREA_52_POS.x + 178,
    cz: AREA_52_POS.z - 160,
    width: 26,
    depth: 30,
    height: 10,
    roofType: 'arched',
    openBay: false,
    roofHex: 0x64748b,
    wallHex: 0x94a3b8,
  },
  {
    id: 'a52-has-3',
    cx: AREA_52_POS.x + 178,
    cz: AREA_52_POS.z - 210,
    width: 26,
    depth: 30,
    height: 10,
    roofType: 'arched',
    openBay: false,
    roofHex: 0x64748b,
    wallHex: 0x94a3b8,
  },
];

export const AREA_52_WATCHTOWERS: readonly { readonly x: number; readonly z: number }[] = [
  { x: AREA_52_POS.x - 70, z: AREA_52_POS.z - 415 },
  { x: AREA_52_POS.x + 228, z: AREA_52_POS.z - 415 },
  { x: AREA_52_POS.x - 70, z: AREA_52_POS.z },
  { x: AREA_52_POS.x + 228, z: AREA_52_POS.z },
  { x: AREA_52_POS.x - 70, z: AREA_52_POS.z + 415 },
  { x: AREA_52_POS.x + 228, z: AREA_52_POS.z + 415 },
];

export const AREA_52_PAVED_ZONES: readonly PavedZoneDef[] = [
  {
    airportId: 'A52',
    kind: 'apron',
    cx: AREA_52_POS.x,
    cz: AREA_52_POS.z - 393,
    width: 36,
    length: 36,
    headingDeg: 0,
    serviceable: false,
  },
  {
    airportId: 'A52',
    kind: 'apron',
    cx: AREA_52_POS.x,
    cz: AREA_52_POS.z + 393,
    width: 36,
    length: 36,
    headingDeg: 0,
    serviceable: false,
  },
  {
    airportId: 'A52',
    kind: 'taxiway',
    cx: AREA_52_POS.x + 58,
    cz: AREA_52_POS.z,
    width: 18,
    length: 750,
    headingDeg: 0,
    serviceable: false,
  },
  {
    airportId: 'A52',
    kind: 'taxiway',
    cx: AREA_52_POS.x + 33.5,
    cz: AREA_52_POS.z - 300,
    width: 33,
    length: 18,
    headingDeg: 0,
    serviceable: false,
  },
  {
    airportId: 'A52',
    kind: 'taxiway',
    cx: AREA_52_POS.x + 33.5,
    cz: AREA_52_POS.z,
    width: 33,
    length: 18,
    headingDeg: 0,
    serviceable: false,
  },
  {
    airportId: 'A52',
    kind: 'taxiway',
    cx: AREA_52_POS.x + 33.5,
    cz: AREA_52_POS.z + 300,
    width: 33,
    length: 18,
    headingDeg: 0,
    serviceable: false,
  },
  {
    airportId: 'A52',
    kind: 'apron',
    cx: AREA_52_POS.x + 116,
    cz: AREA_52_POS.z - 10,
    width: 100,
    length: 410,
    headingDeg: 0,
    serviceable: true,
  },
  {
    airportId: 'A52',
    kind: 'apron',
    cx: AREA_52_POS.x + 115,
    cz: AREA_52_POS.z + 280,
    width: 100,
    length: 130,
    headingDeg: 0,
    serviceable: true,
  },
  {
    airportId: 'A52',
    kind: 'hangar-floor',
    cx: AREA_52_HANGAR_52.cx,
    cz: AREA_52_HANGAR_52.cz,
    width: AREA_52_HANGAR_52.width,
    length: AREA_52_HANGAR_52.depth,
    headingDeg: 0,
    serviceable: true,
  },
  {
    airportId: 'A52',
    kind: 'apron',
    cx: MONOLITH_POS.x,
    cz: MONOLITH_POS.z,
    width: 34,
    length: 34,
    headingDeg: 0,
    serviceable: false,
  },
];

interface AirfieldSpawn {
  x: number;
  y: number;
  z: number;
  headingRad: number;
}

interface ActiveRunwayEnd {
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

const AIRFIELD_BASES = AIRFIELDS.map((af) => {
  const { sinH, cosH } = getHeadingBasis(af.headingDeg);
  const halfW = af.width * 0.5 + 1e-6;
  const halfL = af.length * 0.5 + 1e-6;
  const extX = Math.abs(cosH) * halfW + Math.abs(sinH) * halfL;
  const extZ = Math.abs(sinH) * halfW + Math.abs(cosH) * halfL;
  return {
    af,
    sinH,
    cosH,
    halfW,
    halfL,
    minX: af.cx - extX,
    maxX: af.cx + extX,
    minZ: af.cz - extZ,
    maxZ: af.cz + extZ,
  };
});

const _localA = { along: 0, lateral: 0 };
const _localB = { along: 0, lateral: 0 };
const _zoneProj = { along: 0, lateral: 0 };

export function getAimOffset(af: Pick<AirfieldDef, 'length'>): number {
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

interface AirfieldStructureCollision {
  readonly reason: string;
  readonly hitY: number;
}

interface AirfieldBoxDef {
  readonly reason: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

const HANGAR_WALL_THICK = 1.5;

function buildOpenBayHangarBoxes(
  h: {
    readonly cx: number;
    readonly cz: number;
    readonly width: number;
    readonly depth: number;
    readonly height: number;
  },
  reason: string,
  roofPad: number,
): AirfieldBoxDef[] {
  const hw = h.width * 0.5;
  const hd = h.depth * 0.5;
  // Hollow open-bay hangars face -X: north/south walls, east back wall, and roof form a clear tunnel
  return [
    {
      reason,
      minX: h.cx - hw,
      maxX: h.cx + hw,
      minY: 0,
      maxY: h.height,
      minZ: h.cz - hd,
      maxZ: h.cz - hd + HANGAR_WALL_THICK,
    },
    {
      reason,
      minX: h.cx - hw,
      maxX: h.cx + hw,
      minY: 0,
      maxY: h.height,
      minZ: h.cz + hd - HANGAR_WALL_THICK,
      maxZ: h.cz + hd,
    },
    {
      reason,
      minX: h.cx + hw - HANGAR_WALL_THICK,
      maxX: h.cx + hw,
      minY: 0,
      maxY: h.height,
      minZ: h.cz - hd,
      maxZ: h.cz + hd,
    },
    {
      reason,
      minX: h.cx - hw,
      maxX: h.cx + hw,
      minY: h.height - 1.0,
      maxY: h.height + roofPad,
      minZ: h.cz - hd,
      maxZ: h.cz + hd,
    },
  ];
}

const TOWER_FIELD_STRUCTURES: readonly AirfieldBoxDef[] = [
  {
    reason: 'CRASHED INTO WATCH TOWER',
    minX: TOWER_LOCAL_X - 3,
    maxX: TOWER_LOCAL_X + 3,
    minY: 0,
    maxY: 22,
    minZ: TOWER_LOCAL_Z - 3,
    maxZ: TOWER_LOCAL_Z + 3,
  },
  {
    reason: 'CRASHED INTO WATCH TOWER',
    minX: TOWER_LOCAL_X - 5.5,
    maxX: TOWER_LOCAL_X + 5.5,
    minY: 21.9,
    maxY: 26.6,
    minZ: TOWER_LOCAL_Z - 5.5,
    maxZ: TOWER_LOCAL_Z + 5.5,
  },
  {
    reason: 'CRASHED INTO WATCH TOWER',
    minX: TOWER_LOCAL_X - 1.0,
    maxX: TOWER_LOCAL_X + 1.0,
    minY: 26.6,
    maxY: 27.7,
    minZ: TOWER_LOCAL_Z - 1.0,
    maxZ: TOWER_LOCAL_Z + 1.0,
  },
  ...VLY_HANGARS.flatMap((h): AirfieldBoxDef[] => {
    if (h.openBay) return buildOpenBayHangarBoxes(h, 'CRASHED INTO HANGAR', 3.2);
    const hw = h.width * 0.5;
    const hd = h.depth * 0.5;
    return [
      {
        reason: 'CRASHED INTO HANGAR',
        minX: h.cx - hw,
        maxX: h.cx + hw,
        minY: 0,
        maxY: h.height,
        minZ: h.cz - hd,
        maxZ: h.cz + hd,
      },
    ];
  }),
  {
    reason: 'CRASHED INTO FUEL FARM',
    minX: VLY_FUEL_FARM.cx - 18,
    maxX: VLY_FUEL_FARM.cx + 18,
    minY: 0,
    maxY: 6.5,
    minZ: VLY_FUEL_FARM.cz - 13,
    maxZ: VLY_FUEL_FARM.cz + 13,
  },
  {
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
    reason: 'CRASHED INTO TERMINAL',
    minX: VLY_TERMINAL_SPEC.latCenter - VLY_TERMINAL_SPEC.depth * 0.5,
    maxX: VLY_TERMINAL_SPEC.latCenter + VLY_TERMINAL_SPEC.depth * 0.5,
    minY: 0,
    maxY: VLY_TERMINAL_SPEC.height,
    minZ: -(VLY_TERMINAL_SPEC.alongCenter + VLY_TERMINAL_SPEC.length * 0.5),
    maxZ: -(VLY_TERMINAL_SPEC.alongCenter - VLY_TERMINAL_SPEC.length * 0.5),
  },
  {
    reason: 'CRASHED INTO TERMINAL',
    minX: VLY_TERMINAL_SPEC.latCenter - 15,
    maxX: VLY_TERMINAL_SPEC.latCenter + 15,
    minY: VLY_TERMINAL_SPEC.height,
    maxY: VLY_TERMINAL_SPEC.height + 3,
    minZ: -(VLY_TERMINAL_SPEC.alongCenter + 60),
    maxZ: -(VLY_TERMINAL_SPEC.alongCenter - 60),
  },
  ...VLY_TERMINAL_SPEC.gateAlongs.map((s): AirfieldBoxDef => ({
    reason: 'CRASHED INTO JETWAY',
    minX: 186,
    maxX: VLY_TERMINAL_SPEC.latCenter - VLY_TERMINAL_SPEC.depth * 0.5,
    minY: 3.5,
    maxY: 7.5,
    minZ: -(s + 2.5),
    maxZ: -(s - 2.5),
  })),
];

const RDG_SHED_CENTER_X = AIRFIELDS[1].width / 2 + 16;
const RDG_FIELD_STRUCTURES: readonly AirfieldBoxDef[] = [
  {
    reason: 'CRASHED INTO AIRFIELD BUILDING',
    minX: RDG_SHED_CENTER_X - 6.5,
    maxX: RDG_SHED_CENTER_X + 6.5,
    minY: 0,
    maxY: 5.5,
    minZ: 33.5,
    maxZ: 46.5,
  },
];

const AREA_52_STRUCTURES: readonly AirfieldBoxDef[] = [
  ...buildOpenBayHangarBoxes(AREA_52_HANGAR_52, 'CRASHED INTO HANGAR 52', 3.8),
  // 3 Hardened Aircraft Shelters
  ...AREA_52_SHELTERS.map((s): AirfieldBoxDef => ({
    reason: 'CRASHED INTO HARDENED SHELTER',
    minX: s.cx - s.width * 0.5,
    maxX: s.cx + s.width * 0.5,
    minY: 0,
    maxY: s.height + 3.2,
    minZ: s.cz - s.depth * 0.5,
    maxZ: s.cz + s.depth * 0.5,
  })),
  // Military Ops Tower (shaft + cab)
  {
    reason: 'CRASHED INTO AREA 52 TOWER',
    minX: AREA_52_TOWER_POS.x - 4,
    maxX: AREA_52_TOWER_POS.x + 4,
    minY: 0,
    maxY: 24,
    minZ: AREA_52_TOWER_POS.z - 4,
    maxZ: AREA_52_TOWER_POS.z + 4,
  },
  {
    reason: 'CRASHED INTO AREA 52 TOWER',
    minX: AREA_52_TOWER_POS.x - 6.5,
    maxX: AREA_52_TOWER_POS.x + 6.5,
    minY: 23.8,
    maxY: 29.5,
    minZ: AREA_52_TOWER_POS.z - 6.5,
    maxZ: AREA_52_TOWER_POS.z + 6.5,
  },
  // White Geodesic Radome
  {
    reason: 'CRASHED INTO GEODESIC RADOME',
    minX: AREA_52_RADOME_POS.x - AREA_52_RADOME_POS.radius,
    maxX: AREA_52_RADOME_POS.x + AREA_52_RADOME_POS.radius,
    minY: 0,
    maxY: AREA_52_RADOME_POS.pedestalH + AREA_52_RADOME_POS.radius * 1.5,
    minZ: AREA_52_RADOME_POS.z - AREA_52_RADOME_POS.radius,
    maxZ: AREA_52_RADOME_POS.z + AREA_52_RADOME_POS.radius,
  },
  // Military Surveillance Radar Tower
  {
    reason: 'CRASHED INTO AREA 52 RADAR',
    minX: AREA_52_RADAR_POS.x - 4.5,
    maxX: AREA_52_RADAR_POS.x + 4.5,
    minY: 0,
    maxY: 22,
    minZ: AREA_52_RADAR_POS.z - 4.5,
    maxZ: AREA_52_RADAR_POS.z + 4.5,
  },
  // JP-8 Fuel Bunker
  {
    reason: 'CRASHED INTO FUEL BUNKER',
    minX: AREA_52_FUEL_POS.x - 18,
    maxX: AREA_52_FUEL_POS.x + 18,
    minY: 0,
    maxY: 6.5,
    minZ: AREA_52_FUEL_POS.z - 13,
    maxZ: AREA_52_FUEL_POS.z + 13,
  },
  // 6 Perimeter Security Watchtowers
  ...AREA_52_WATCHTOWERS.map((wt): AirfieldBoxDef => ({
    reason: 'CRASHED INTO SECURITY TOWER',
    minX: wt.x - 2.5,
    maxX: wt.x + 2.5,
    minY: 0,
    maxY: 15,
    minZ: wt.z - 2.5,
    maxZ: wt.z + 2.5,
  })),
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

  const minWorldX = Math.min(ax, bx);
  const maxWorldX = Math.max(ax, bx);
  const minWorldZ = Math.min(az, bz);
  const maxWorldZ = Math.max(az, bz);

  for (let i = 0; i < AIRFIELD_BASES.length; i++) {
    const ab = AIRFIELD_BASES[i];
    const af = ab.af;
    const broadRadius = getAirfieldAirportId(af) === 'VLY' ? 680 : 320;
    if (
      maxWorldX < af.cx - broadRadius ||
      minWorldX > af.cx + broadRadius ||
      maxWorldZ < af.cz - broadRadius ||
      minWorldZ > af.cz + broadRadius
    ) {
      continue;
    }

    projectHeadingCoords(ax, az, af.cx, af.cz, ab.sinH, ab.cosH, _localA);
    projectHeadingCoords(bx, bz, af.cx, af.cz, ab.sinH, ab.cosH, _localB);
    const ayLocal = ay - af.elevation;
    const byLocal = by - af.elevation;
    const boxes = af.hasTower
      ? TOWER_FIELD_STRUCTURES
      : af.id === 'VLY-H'
        ? HEAVY_FIELD_STRUCTURES
        : RDG_FIELD_STRUCTURES;
    for (let j = 0; j < boxes.length; j++) {
      const box = boxes[j];
      const t = segmentIntersectsBox(
        _localA.lateral,
        ayLocal,
        -_localA.along,
        _localB.lateral,
        byLocal,
        -_localB.along,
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
      }
    }
  }

  const a52Cx = AREA_52_POS.x + 55;
  if (
    maxWorldX >= a52Cx - 520 &&
    minWorldX <= a52Cx + 520 &&
    maxWorldZ >= AREA_52_POS.z - 520 &&
    minWorldZ <= AREA_52_POS.z + 520
  ) {
    const ayLocal = ay - AREA_52_POS.elevation;
    const byLocal = by - AREA_52_POS.elevation;
    for (let j = 0; j < AREA_52_STRUCTURES.length; j++) {
      const box = AREA_52_STRUCTURES[j];
      const t = segmentIntersectsBox(
        ax,
        ayLocal,
        az,
        bx,
        byLocal,
        bz,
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
      }
    }
  }

  if (bestHit === null) return null;
  return {
    reason: bestHit.reason,
    hitY: ay + (by - ay) * bestT,
  };
}

// Projects world (x, z) into local runway coords (+along = toward departure end, +lateral = right)
export function getLocalRunwayCoords(
  x: number,
  z: number,
  af: AirfieldDef,
  out?: { lateral: number; along: number },
): { lateral: number; along: number } {
  const headingRad = af.headingDeg * DEG2RAD;
  const rawSin = Math.sin(headingRad);
  const rawCos = Math.cos(headingRad);
  const sinH = Math.abs(rawSin) < 1e-12 ? 0 : rawSin;
  const cosH = Math.abs(rawCos) < 1e-12 ? 0 : rawCos;
  return projectHeadingCoords(x, z, af.cx, af.cz, sinH, cosH, out);
}

export function getAirfieldSpawn(af: AirfieldDef): AirfieldSpawn {
  const { headingRad, sinH, cosH } = getHeadingBasis(af.headingDeg);
  const x = af.cx + af.startAlong * sinH;
  const z = af.cz - af.startAlong * cosH;
  return { x, y: Math.max(getTerrainHeight(x, z), af.elevation), z, headingRad };
}

// Resolves primary vs. reciprocal runway end from heading and position
export function getActiveRunwayEnd(x: number, z: number, headingDeg: number, af: AirfieldDef): ActiveRunwayEnd {
  const { lateral, along } = getLocalRunwayCoords(x, z, af);
  const cosRel = Math.cos((headingDeg - af.headingDeg) * DEG2RAD);
  const isReciprocal = Math.abs(cosRel) < 0.15 ? along > 0 : cosRel < 0;
  const activeHeading = isReciprocal ? (af.headingDeg + 180) % 360 : af.headingDeg;

  return {
    runwayNumber: getRunwayNumber(activeHeading),
    activeAlong: isReciprocal ? -along : along,
    activeLateral: isReciprocal ? -lateral : lateral,
    aimAlong: -getAimOffset(af),
    departureEndAlong: af.length / 2,
  };
}

export function isOnArea52Strip(x: number, z: number): boolean {
  return (
    Math.abs(x - AREA_52_POS.x) <= AREA_52_POS.width * 0.5 + 1e-6 &&
    Math.abs(z - AREA_52_POS.z) <= AREA_52_POS.length * 0.5 + 1e-6
  );
}

export function isInsideHangar52(x: number, y: number, z: number): boolean {
  return (
    Math.abs(x - AREA_52_HANGAR_52.cx) <= 18.5 &&
    Math.abs(z - AREA_52_HANGAR_52.cz) <= 19.5 &&
    y >= AREA_52_POS.elevation - 1 &&
    y < AREA_52_POS.elevation + AREA_52_HANGAR_52.height
  );
}

export function isOnOuterIsland(x: number, z: number): boolean {
  const vlyRadius = Math.hypot(x, z);
  const rdgRadius = Math.hypot(x - AIRFIELDS[1].cx, z - AIRFIELDS[1].cz);
  return vlyRadius > 3000 && rdgRadius > 1350 && getTerrainHeight(x, z) > 0;
}

export const ALL_PAVED_ZONES: readonly PavedZoneDef[] = [
  ...VLY_PAVED_ZONES,
  ...RDG_PAVED_ZONES,
  ...AREA_52_PAVED_ZONES,
];

const PRECOMPUTED_PAVED_ZONES = ALL_PAVED_ZONES.map((zone) => {
  const { sinH, cosH } = getHeadingBasis(zone.headingDeg);
  const halfW = zone.width * 0.5 + 1e-6;
  const halfL = zone.length * 0.5 + 1e-6;
  const extX = Math.abs(cosH) * halfW + Math.abs(sinH) * halfL;
  const extZ = Math.abs(sinH) * halfW + Math.abs(cosH) * halfL;
  return {
    zone,
    sinH,
    cosH,
    halfW,
    halfL,
    minX: zone.cx - extX,
    maxX: zone.cx + extX,
    minZ: zone.cz - extZ,
    maxZ: zone.cz + extZ,
  };
});

function computeZoneGroupBounds(zones: readonly (typeof PRECOMPUTED_PAVED_ZONES)[number][]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const z of zones) {
    if (z.minX < minX) minX = z.minX;
    if (z.maxX > maxX) maxX = z.maxX;
    if (z.minZ < minZ) minZ = z.minZ;
    if (z.maxZ > maxZ) maxZ = z.maxZ;
  }
  return { minX, maxX, minZ, maxZ, zones };
}

const PAVED_ZONE_GROUPS = (['VLY', 'RDG', 'A52'] as const).map((id) =>
  computeZoneGroupBounds(PRECOMPUTED_PAVED_ZONES.filter((pz) => pz.zone.airportId === id)),
);

function isPointInPrecomputedZone(x: number, z: number, pz: (typeof PRECOMPUTED_PAVED_ZONES)[number]): boolean {
  if (x < pz.minX || x > pz.maxX || z < pz.minZ || z > pz.maxZ) return false;
  projectHeadingCoords(x, z, pz.zone.cx, pz.zone.cz, pz.sinH, pz.cosH, _zoneProj);
  return Math.abs(_zoneProj.lateral) <= pz.halfW && Math.abs(_zoneProj.along) <= pz.halfL;
}

export function isOnPavedSurface(x: number, z: number): boolean {
  if (findRunwayAt(x, z) !== null || isOnArea52Strip(x, z)) return true;
  for (let g = 0; g < PAVED_ZONE_GROUPS.length; g++) {
    const grp = PAVED_ZONE_GROUPS[g];
    if (x < grp.minX || x > grp.maxX || z < grp.minZ || z > grp.maxZ) continue;
    for (let i = 0; i < grp.zones.length; i++) {
      if (isPointInPrecomputedZone(x, z, grp.zones[i])) return true;
    }
  }
  return false;
}

const VERGE_MARGIN_M = 20;

/** Returns 0..1 proximity to runways/aprons/taxiways for GPU gravel-shoulder & verge blending. */
export function samplePavedVergeMask(x: number, z: number): number {
  let mask = 0;
  for (let i = 0; i < AIRFIELD_BASES.length; i++) {
    const ab = AIRFIELD_BASES[i];
    if (
      x < ab.minX - VERGE_MARGIN_M ||
      x > ab.maxX + VERGE_MARGIN_M ||
      z < ab.minZ - VERGE_MARGIN_M ||
      z > ab.maxZ + VERGE_MARGIN_M
    ) {
      continue;
    }
    projectHeadingCoords(x, z, ab.af.cx, ab.af.cz, ab.sinH, ab.cosH, _zoneProj);
    const dLat = Math.max(0, Math.abs(_zoneProj.lateral) - ab.halfW);
    const dAlong = Math.max(0, Math.abs(_zoneProj.along) - ab.halfL);
    const dist = Math.hypot(dLat, dAlong);
    if (dist < VERGE_MARGIN_M) {
      const m = 1 - smoothstep(0, VERGE_MARGIN_M, dist);
      if (m > mask) mask = m;
    }
  }
  const a52Dx = Math.max(0, Math.abs(x - AREA_52_POS.x) - AREA_52_POS.width * 0.5);
  const a52Dz = Math.max(0, Math.abs(z - AREA_52_POS.z) - AREA_52_POS.length * 0.5);
  const a52Dist = Math.hypot(a52Dx, a52Dz);
  if (a52Dist < VERGE_MARGIN_M) {
    const m = 1 - smoothstep(0, VERGE_MARGIN_M, a52Dist);
    if (m > mask) mask = m;
  }
  if (mask >= 0.999) return 1;
  for (let g = 0; g < PAVED_ZONE_GROUPS.length; g++) {
    const grp = PAVED_ZONE_GROUPS[g];
    if (
      x < grp.minX - VERGE_MARGIN_M ||
      x > grp.maxX + VERGE_MARGIN_M ||
      z < grp.minZ - VERGE_MARGIN_M ||
      z > grp.maxZ + VERGE_MARGIN_M
    ) {
      continue;
    }
    for (let i = 0; i < grp.zones.length; i++) {
      const pz = grp.zones[i];
      if (
        x < pz.minX - VERGE_MARGIN_M ||
        x > pz.maxX + VERGE_MARGIN_M ||
        z < pz.minZ - VERGE_MARGIN_M ||
        z > pz.maxZ + VERGE_MARGIN_M
      ) {
        continue;
      }
      projectHeadingCoords(x, z, pz.zone.cx, pz.zone.cz, pz.sinH, pz.cosH, _zoneProj);
      const dLat = Math.max(0, Math.abs(_zoneProj.lateral) - pz.halfW);
      const dAlong = Math.max(0, Math.abs(_zoneProj.along) - pz.halfL);
      const dist = Math.hypot(dLat, dAlong);
      if (dist < VERGE_MARGIN_M) {
        const m = 1 - smoothstep(0, VERGE_MARGIN_M, dist);
        if (m > mask) mask = m;
      }
    }
  }
  return mask;
}

export function findServicePadAt(x: number, z: number, area52Cleared = false): string | null {
  const rw = findRunwayAt(x, z);
  if (rw) return getAirfieldAirportId(rw);
  if (area52Cleared && isOnArea52Strip(x, z)) return 'A52';
  for (let i = 0; i < PRECOMPUTED_PAVED_ZONES.length; i++) {
    const pz = PRECOMPUTED_PAVED_ZONES[i];
    if (!pz.zone.serviceable) continue;
    if (pz.zone.airportId === 'A52' && !area52Cleared) continue;
    if (isPointInPrecomputedZone(x, z, pz)) return pz.zone.airportId;
  }
  return null;
}

export function findRunwayAt(x: number, z: number): AirfieldDef | null {
  for (let i = 0; i < AIRFIELD_BASES.length; i++) {
    const ab = AIRFIELD_BASES[i];
    if (x < ab.minX || x > ab.maxX || z < ab.minZ || z > ab.maxZ) continue;
    projectHeadingCoords(x, z, ab.af.cx, ab.af.cz, ab.sinH, ab.cosH, _zoneProj);
    if (Math.abs(_zoneProj.lateral) <= ab.halfW && Math.abs(_zoneProj.along) <= ab.halfL) {
      return ab.af;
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

interface AlpineTarnDef {
  readonly id: string;
  readonly name: string;
  readonly cx: number;
  readonly cz: number;
  readonly rx: number;
  readonly rz: number;
  readonly waterY: number;
  readonly bedDepth: number;
}

interface AlpineCreekDef {
  readonly id: string;
  readonly name: string;
  readonly widthM: number;
  readonly bedDepth: number;
  readonly points: readonly (readonly [number, number, number])[];
}

export const ALPINE_TARNS: readonly AlpineTarnDef[] = [
  {
    id: 'west-cirque-tarn',
    name: 'Emerald Cirque Tarn',
    cx: -760,
    cz: 680,
    rx: 96,
    rz: 78,
    waterY: 132,
    bedDepth: 7,
  },
];

export const ALPINE_CREEKS: readonly AlpineCreekDef[] = [
  {
    id: 'silver-creek',
    name: 'Silver Falls Creek',
    widthM: 14,
    bedDepth: 4.5,
    points: [
      [-785, 725, 131.6],
      [-845, 800, 124.0],
      [-910, 880, 108.0],
      [-965, 950, 92.0],
      [-1005, 1000, 44.0],
      [-1065, 1075, 28.0],
      [-1130, 1155, 8.0],
      [-1185, 1220, -0.5],
      [-1255, 1300, -1.2],
    ],
  },
  {
    id: 'north-cascade',
    name: 'Sentinel Falls Creek',
    widthM: 12,
    bedDepth: 4.0,
    points: [
      [585, -1020, 142.0],
      [555, -1125, 124.0],
      [530, -1210, 102.0],
      [512, -1275, 52.0],
      [492, -1365, 26.0],
      [475, -1465, 5.0],
      [462, -1555, -0.5],
      [445, -1665, -1.2],
    ],
  },
];

function hash2(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function noise2(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uz);
}

// Rotated multi-octave fBM in [-1, 1] for organic domain warping and foothill undulation
function fbm2(x: number, z: number, octaves = 3): number {
  let px = x;
  let pz = z;
  let amp = 0.5;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += (noise2(px, pz) * 2 - 1) * amp;
    norm += amp;
    const nx = px * 0.8 - pz * 0.6;
    const nz = px * 0.6 + pz * 0.8;
    px = nx * 2.04 + 13.7;
    pz = nz * 2.04 - 7.9;
    amp *= 0.5;
  }
  return sum / Math.max(1e-6, norm);
}

// Hybrid ridged multifractal in [0, 1]: smoothly rounded ridges without sharp V-cusps
function ridgedFbm(x: number, z: number, octaves = 4): number {
  const wx = x + 0.16 * fbm2(x * 0.85 + 4.1, z * 0.85 - 2.7, 2);
  const wz = z + 0.16 * fbm2(x * 0.85 - 6.3, z * 0.85 + 5.2, 2);
  let px = wx;
  let pz = wz;
  let weight = 1;
  let amp = 0.54;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const v = noise2(px, pz) * 2 - 1;
    let signal = clamp(1 - Math.sqrt(v * v + 0.05), 0, 1);
    signal *= signal;
    signal *= weight;
    weight = clamp(signal * 1.35, 0.3, 1);
    sum += signal * amp;
    norm += amp;
    const nx = px * 0.82 - pz * 0.57;
    const nz = px * 0.57 + pz * 0.82;
    px = nx * 2.08 + 11.3;
    pz = nz * 2.08 + 5.7;
    amp *= 0.5;
  }
  return clamp(sum / Math.max(1e-6, norm), 0, 1);
}

function gaussianPeak(x: number, z: number, cx: number, cz: number, rx: number, rz: number): number {
  const dx = (x - cx) / rx;
  const dz = (z - cz) / rz;
  return Math.exp(-(dx * dx + dz * dz));
}

const ALPINE_CREEK_BOUNDS = ALPINE_CREEKS.map((creek) => {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [px, pz] of creek.points) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }
  const halfW = creek.widthM * 0.5;
  const bankOuter = halfW * 40;
  const sampleHalfW = creek.widthM * 0.58;
  return {
    creek,
    minX,
    maxX,
    minZ,
    maxZ,
    halfW,
    bankOuter,
    sampleHalfW,
    sampleHalfWSq: sampleHalfW * sampleHalfW,
  };
});

function carveAlpineWaterChannels(x: number, z: number, rawHeight: number): number {
  let h = rawHeight;

  for (let ti = 0; ti < ALPINE_TARNS.length; ti++) {
    const tarn = ALPINE_TARNS[ti];
    const d = Math.hypot((x - tarn.cx) / tarn.rx, (z - tarn.cz) / tarn.rz);
    if (d < 3.6) {
      const basinMask = 1 - smoothstep(0.65, 1.15, d);
      const bankRimMask = 1 - smoothstep(1.0, 3.55, d);
      const bedY = tarn.waterY - tarn.bedDepth * (1 - smoothstep(0.0, 0.88, d));
      const bankY = tarn.waterY + 3.5 + Math.max(0, d - 1.0) * 35;
      h = lerp(h, Math.min(h, bankY), bankRimMask * 0.8);
      h = lerp(h, bedY, basinMask);
    }
  }

  for (let ci = 0; ci < ALPINE_CREEK_BOUNDS.length; ci++) {
    const cb = ALPINE_CREEK_BOUNDS[ci];
    if (
      x < cb.minX - cb.bankOuter ||
      x > cb.maxX + cb.bankOuter ||
      z < cb.minZ - cb.bankOuter ||
      z > cb.maxZ + cb.bankOuter
    ) {
      continue;
    }
    const creek = cb.creek;
    let minDistSq = Infinity;
    let bestWaterY = h;
    const pts = creek.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az, ay] = pts[i];
      const [bx, bz, by] = pts[i + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      const t = lenSq > 1e-6 ? clamp(((x - ax) * vx + (z - az) * vz) / lenSq, 0, 1) : 0;
      const dx = ax + vx * t - x;
      const dz = az + vz * t - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDistSq) {
        minDistSq = dSq;
        bestWaterY = lerp(ay, by, t);
      }
    }
    const dist = Math.sqrt(minDistSq);
    if (dist < cb.bankOuter) {
      const halfW = cb.halfW;
      const channelMask = 1 - smoothstep(halfW * 0.55, halfW * 2.0, dist);
      const valleySlopeMask = 1 - smoothstep(halfW * 1.4, cb.bankOuter, dist);
      const bedY = bestWaterY - creek.bedDepth * (1 - smoothstep(0, halfW * 1.35, dist));
      const valleyTarget = bestWaterY + 1.5 + Math.max(0, dist - halfW) * 0.36;
      h = lerp(h, Math.min(h, valleyTarget), valleySlopeMask);
      h = lerp(h, Math.min(h, bedY), channelMask);
    }
  }

  return h;
}

/** Samples alpine creek or tarn water surface height at (x, z), or null if dry. */
export function sampleAlpineWater(x: number, z: number): number | null {
  for (let ti = 0; ti < ALPINE_TARNS.length; ti++) {
    const tarn = ALPINE_TARNS[ti];
    const d = Math.hypot((x - tarn.cx) / tarn.rx, (z - tarn.cz) / tarn.rz);
    if (d <= 1.05) return tarn.waterY;
  }
  for (let ci = 0; ci < ALPINE_CREEK_BOUNDS.length; ci++) {
    const cb = ALPINE_CREEK_BOUNDS[ci];
    if (
      x < cb.minX - cb.sampleHalfW ||
      x > cb.maxX + cb.sampleHalfW ||
      z < cb.minZ - cb.sampleHalfW ||
      z > cb.maxZ + cb.sampleHalfW
    ) {
      continue;
    }
    const pts = cb.creek.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az, ay] = pts[i];
      const [bx, bz, by] = pts[i + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const lenSq = vx * vx + vz * vz;
      const t = lenSq > 1e-6 ? clamp(((x - ax) * vx + (z - az) * vz) / lenSq, 0, 1) : 0;
      const dx = x - (ax + vx * t);
      const dz = z - (az + vz * t);
      if (dx * dx + dz * dz <= cb.sampleHalfWSq) {
        return lerp(ay, by, t);
      }
    }
  }
  return null;
}

function getValleyIslandHeight(x: number, z: number): number {
  const baseElev = AIRFIELDS[0].elevation;
  const dx36 = Math.max(0, Math.abs(x) - 110) / 480;
  const dz36 = Math.max(0, Math.abs(z) - 720) / 540;
  const blend36 = smoothstep(0, 1, Math.hypot(dx36, dz36));

  const dxH = x - 104;
  const dzH = z + 260;
  const alongH = dxH * SIN_60 - dzH * COS_60;
  const latH = dxH * COS_60 + dzH * SIN_60;
  const blend06 = smoothstep(
    0,
    1,
    Math.hypot(Math.max(0, Math.abs(latH) - 95) / 320, Math.max(0, Math.abs(alongH) - 960) / 360),
  );

  // Keep SE terminal, hangars, fuel farm, and ASR radar plateau flat at 12 m
  const blendCompound = smoothstep(
    0,
    1,
    Math.hypot(Math.max(0, Math.abs(x - 280) - 280) / 440, Math.max(0, Math.abs(z - 50) - 430) / 440),
  );
  const plateauBlend = Math.min(blend36, blend06, blendCompound);
  if (plateauBlend <= 0) return baseElev;

  // Smoothly gated departure/approach corridors activated past thresholds so ramps never double up
  const northGate = smoothstep(-520, -960, z);
  const northCorridor = 1 - northGate * (1 - smoothstep(220, 780, Math.abs(x)));
  const southGate = smoothstep(520, 960, z);
  const southCorridor = 1 - southGate * (1 - smoothstep(140, 620, Math.abs(x)));
  const gate06 = smoothstep(820, 1300, Math.abs(alongH));
  const corridor06 = 1 - gate06 * (1 - smoothstep(130, 560, Math.abs(latH)));
  const corridorMask = northCorridor * southCorridor * corridor06;
  const thermalClear = 1 - 0.42 * gaussianPeak(x, z, -880, -320, 380, 380);
  const lighthouseClear = 1 - 0.78 * gaussianPeak(x, z, -1200, -1250, 380, 380);
  const patternClear = 1 - 0.16 * gaussianPeak(x, z, -1150, 450, 380, 580);
  const silverDist = Math.sqrt(distPointToSegmentSq(x, 0, z, -860, 0, 810, -1260, 0, 1300));
  const silverValley = lerp(0.58, 1.0, smoothstep(60, 400, silverDist));

  const foothills = 26 * (0.5 + 0.5 * fbm2(x * 0.0017 + 0.8, z * 0.0016 - 0.5, 3));
  const ridge = ridgedFbm(x * 0.00085 + 1.4, z * 0.00085 - 0.9, 4);

  // Broad, rolling coastal ridges framing the runways (~210-250 m north flanks, ~305 m south cirque)
  const westMassif =
    gaussianPeak(x, z, -960, -680, 540, 540) * 145 +
    gaussianPeak(x, z, -1080, 220, 500, 500) * 125 +
    gaussianPeak(x, z, -790, 710, 540, 520) * 195 +
    gaussianPeak(x, z, -750, 1020, 520, 480) * 180;
  const eastMassif =
    gaussianPeak(x, z, 1220, -400, 460, 460) * 160 +
    gaussianPeak(x, z, 1140, 220, 520, 520) * 145 +
    gaussianPeak(x, z, 1020, 760, 580, 580) * 235;
  const northFlanks =
    gaussianPeak(x, z, -880, -1040, 510, 480) * 135 +
    gaussianPeak(x, z, 720, -1160, 490, 460) * 195 +
    gaussianPeak(x, z, 880, -1240, 460, 440) * 85;

  const peakEnvelope =
    (westMassif + eastMassif + northFlanks) *
    corridorMask *
    thermalClear *
    lighthouseClear *
    patternClear *
    silverValley;
  const cragBlend = peakEnvelope > 85 ? smoothstep(85, 250, peakEnvelope) : 0;
  const crags = cragBlend > 0 ? 8 * ridgedFbm(x * 0.0025 - 2.1, z * 0.0025 + 1.7, 3) : 0;
  const alpineHeight = peakEnvelope * (0.78 + 0.24 * ridge) + crags * cragBlend;

  const rawHeight = carveAlpineWaterChannels(
    x,
    z,
    baseElev + 16 + foothills * (0.45 + 0.55 * corridor06) * northCorridor + alpineHeight,
  );
  return lerp(baseElev, rawHeight, plateauBlend);
}

function getRidgeIslandHeight(rx: number, rz: number): number {
  const baseElev = AIRFIELDS[1].elevation;
  const dx = Math.max(0, Math.abs(rx) - 460) / 400;
  const dz = Math.max(0, Math.abs(rz) - 110) / 440;
  const plateauBlend = smoothstep(0, 1, Math.hypot(dx, dz));
  if (plateauBlend <= 0) return baseElev;

  const ewGate = smoothstep(180, 560, Math.abs(rx));
  const ewCorridor = 1 - ewGate * (1 - smoothstep(130, 460, Math.abs(rz)));
  const ridge = ridgedFbm(rx * 0.001 + 3.2, rz * 0.001 - 1.4, 4);
  const slopes = 24 * (0.5 + 0.5 * fbm2(rx * 0.0022 + 0.4, rz * 0.0024 - 0.7, 3));

  const northPeak = gaussianPeak(rx, rz, -120, -580, 510, 430) * 165 + gaussianPeak(rx, rz, 330, -520, 440, 390) * 115;
  const southPeak = gaussianPeak(rx, rz, 140, 540, 480, 420) * 160;
  const mountain = (northPeak + southPeak) * ewCorridor * (0.78 + 0.24 * ridge);

  const rawHeight = 44 + slopes + mountain;
  return lerp(baseElev, rawHeight, plateauBlend);
}

function carveBridgeTunnelApproaches(x: number, z: number, height: number): number {
  if (x < 1460 || x > 2360 || z < -1260 || z > -240) return height;
  const dx = x - BRIDGE_ANCHOR_SPEC.midX;
  const dz = z - BRIDGE_ANCHOR_SPEC.midZ;
  const lat = Math.abs(dx * BRIDGE_ANCHOR_SPEC.normX + dz * BRIDGE_ANCHOR_SPEC.normZ);
  if (lat >= 54) return height;
  const along = dx * BRIDGE_ANCHOR_SPEC.dirX + dz * BRIDGE_ANCHOR_SPEC.dirZ;
  const target = BRIDGE_ANCHOR_SPEC.deckY - 2.2 + Math.max(0, lat - 15) * 0.35;
  const latMask = 1 - smoothstep(15, 50, lat);
  let h = height;

  if (along >= -512 && along <= -385) {
    const alongMask = smoothstep(-510, -466, along) * (1 - smoothstep(-414, -388, along));
    h = lerp(h, Math.min(h, target), alongMask * latMask);
  }
  if (along >= 328 && along <= 454) {
    const alongMask = smoothstep(330, 356, along) * (1 - smoothstep(404, 452, along));
    h = lerp(h, Math.min(h, target), alongMask * latMask);
  }
  return h;
}

function getArea52IslandDist(x: number, z: number): number {
  const dx = Math.max(0, Math.abs(x - (AREA_52_POS.x + 55)) - 235) / 220;
  const dz = Math.max(0, Math.abs(z - AREA_52_POS.z) - 470) / 220;
  return Math.hypot(dx, dz);
}

export function getArea52DesertMask(x: number, z: number): number {
  return 1 - smoothstep(0.35, 1.0, getArea52IslandDist(x, z));
}

// Deterministic infinite heightmap shared by terrain mesh and ground physics (<= 0 is ocean)
export function getTerrainHeight(x: number, z: number): number {
  const oceanDepth = -12;
  if (!Number.isFinite(x) || !Number.isFinite(z)) return oceanDepth;

  const vlyRadius = Math.hypot(x, z);
  const vlyMask = 1 - smoothstep(1450, 1950, vlyRadius);

  const rx = x - AIRFIELDS[1].cx;
  const rz = z - AIRFIELDS[1].cz;
  const rdgRadius = Math.hypot(rx * 0.85, rz * 1.1);
  const rdgMask = 1 - smoothstep(780, 1220, rdgRadius);

  let height = oceanDepth;
  if (vlyMask > 0) {
    height = lerp(oceanDepth, getValleyIslandHeight(x, z), vlyMask);
  }
  if (rdgMask > 0) {
    height = lerp(height, getRidgeIslandHeight(rx, rz), rdgMask);
  }
  if (vlyMask > 0 || rdgMask > 0) {
    height = carveBridgeTunnelApproaches(x, z, height);
  }

  // Procedural outer alpine fjord islands beyond the two home airfields
  const farBlend = smoothstep(2850, 3650, vlyRadius) * smoothstep(1050, 1550, rdgRadius);
  if (farBlend > 0) {
    const macro = Math.sin(x * 0.00072 + 1.2) * Math.cos(z * 0.00068 - 0.6) + 0.45 * Math.sin((x - z) * 0.00043);
    const islandShape = smoothstep(0.18, 0.78, macro);
    if (islandShape > 0) {
      const ridge = ridgedFbm(x * 0.00085 - 2.6, z * 0.00085 + 1.8, 4);
      const detail = 24 * fbm2(x * 0.0026 + 0.9, z * 0.0024 - 1.1, 3);
      const alpineSpine = smoothstep(0.32, 0.96, islandShape) * (75 + 175 * ridge);
      const hFar = oceanDepth + islandShape * (85 + detail) + alpineSpine;
      height = lerp(height, hFar, farBlend);
    } else if (height !== oceanDepth) {
      height = lerp(height, oceanDepth, farBlend);
    }
  }

  // Hidden outer landmarks: Mt. Pyre Caldera, Area 52 strip & SW Blimp Hangar pad
  const pyreDist = Math.hypot(x - MT_PYRE_POS.x, z - MT_PYRE_POS.z);
  if (pyreDist < MT_PYRE_POS.outerRadius) {
    const islandMask = 1 - smoothstep(680, MT_PYRE_POS.outerRadius, pyreDist);
    const cone = 1 - smoothstep(MT_PYRE_POS.craterRadius, 800, pyreDist);
    const craterDip = 1 - smoothstep(40, MT_PYRE_POS.craterRadius, pyreDist);
    const ridgeNoise = 22 * (ridgedFbm(x * 0.006, z * 0.006, 3) - 0.45);
    const hPyre = oceanDepth + islandMask * (24 + 408 * cone - 235 * craterDip + ridgeNoise * cone);
    height = lerp(height, hPyre, islandMask);
  }

  const a52IslandDist = getArea52IslandDist(x, z);
  const a52IslandMask = 1 - smoothstep(0.35, 1.0, a52IslandDist);
  if (a52IslandMask > 0) {
    const platDx = Math.max(0, Math.abs(x - (AREA_52_POS.x + 55)) - 195) / 75;
    const platDz = Math.max(0, Math.abs(z - AREA_52_POS.z) - 435) / 85;
    const plateauBlend = smoothstep(0, 1, Math.hypot(platDx, platDz));
    const hills = 20 * Math.sin(x * 0.008) * Math.cos(z * 0.007) + 14;
    const edgeDrop = 16 * smoothstep(0.55, 0.95, a52IslandDist);
    const hA52 = AREA_52_POS.elevation + hills * plateauBlend - edgeDrop;
    height = lerp(height, hA52, a52IslandMask);
  }

  // Keep SW outer island blimp hangar pad anchored near 16 m floor elevation
  const blimpDx = Math.max(0, Math.abs(x + 5500) - 34) / 75;
  const blimpDz = Math.max(0, Math.abs(z - 3400) - 52) / 75;
  const blimpPadBlend = 1 - smoothstep(0, 1, Math.hypot(blimpDx, blimpDz));
  if (blimpPadBlend > 0) {
    height = lerp(height, 16, blimpPadBlend);
  }

  return height;
}
