import { Vector3 } from 'three';
import {
  CIVILIZATION_MAX_Y,
  compileTerrainPolyline,
  getCivilizationCollision,
  HYDRO_DAM_SPEC,
  sampleTerrainPolyline,
  type TerrainPolyline,
} from './civilization';
import { clamp, segmentIntersectsBox } from './math';
import type { FlightState } from './physics';
import { awardCustomStunt, type StuntEvent, type StuntTracker } from './stunts';
import {
  AIRFIELDS,
  BRIDGE_ANCHOR_SPEC,
  getTerrainHeight,
  getTowerPosition,
  sampleAlpineWater,
} from './terrain';
import { BERMUDA_CENTER } from './weather';

interface HarborHouseSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly kind: 'cottage' | 'house' | 'warehouse' | 'pier';
}

interface OutpostSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly kind: 'cabin' | 'aframe' | 'dock';
}

interface MooredBoatSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly kind: 'sail' | 'fisher';
}

interface CivilizationTowerSpec {
  readonly id: string;
  readonly kind: 'lookout' | 'relay' | 'turbine';
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly height: number;
  readonly radius: number;
  readonly reason: string;
}

export const BRIDGE_SPEC = {
  ...BRIDGE_ANCHOR_SPEC,
  deckWidth: 16,
  towerAlong: 225,
  towerTopY: 122,
  carCount: 12,
  portalWidth: 29,
  portalHeight: 16.5,
  archWidth: 16.8,
  archHeight: 9.2,
} as const;

export const SEA_ARCH_SPEC = {
  cx: 3560,
  cz: -1260,
  headingRad: 0.55,
  cosH: Math.cos(0.55),
  sinH: Math.sin(0.55),
  clearWidth: 48,
  clearHeight: 36,
  depth: 24,
  crownTopY: 50,
} as const;

export const LIGHTHOUSE_SPEC = {
  cx: -1200,
  cz: -1250,
  baseY: getTerrainHeight(-1200, -1250),
  height: 38,
  radius: 6,
} as const;

export const BLIMP_HANGAR_SPEC = {
  cx: -5500,
  cz: 3400,
  floorY: 16,
  width: 44,
  height: 26,
  length: 80,
} as const;

export const HARBOR_STRUCTURES: readonly HarborHouseSpec[] = (() => {
  const specs: HarborHouseSpec[] = [];
  const rawSpots: readonly [number, number, number, HarborHouseSpec['kind']][] = [
    // Valley South Bay Harbor village & marina piers
    [-455, 1465, 0.35, 'house'],
    [-420, 1475, 0.15, 'cottage'],
    [-390, 1495, 0.25, 'cottage'],
    [-355, 1472, -0.1, 'house'],
    [-345, 1480, -0.1, 'cottage'],
    [-315, 1500, 0.18, 'warehouse'],
    [-275, 1478, -0.22, 'cottage'],
    [-255, 1515, 0.4, 'cottage'],
    [-220, 1485, 0.05, 'house'],
    [-205, 1495, -0.35, 'cottage'],
    [-175, 1525, 0.12, 'warehouse'],
    [-142, 1492, -0.14, 'house'],
    [-110, 1520, 0.22, 'cottage'],
    [-72, 1506, -0.08, 'house'],
    [-35, 1512, 0.1, 'cottage'],
    [5, 1498, -0.15, 'warehouse'],
    [42, 1510, 0.08, 'house'],
    [95, 1495, -0.2, 'cottage'],
    [128, 1518, 0.16, 'house'],
    [145, 1505, 0.3, 'cottage'],
    [182, 1488, -0.12, 'warehouse'],
    [210, 1465, -0.45, 'cottage'],
    [248, 1472, 0.2, 'house'],
    [288, 1458, -0.18, 'cottage'],
    [325, 1442, 0.26, 'house'],
    [-195, 1776, 0.1, 'pier'],
    [45, 1790, 0.02, 'pier'],
    [290, 1770, 0.15, 'pier'],
    // Ridge East Strait Cove waterfront town & piers
    [1718, -1482, 0.48, 'house'],
    [1742, -1498, -0.2, 'cottage'],
    [1755, -1455, 0.6, 'cottage'],
    [1778, -1472, 0.15, 'warehouse'],
    [1795, -1430, 0.35, 'cottage'],
    [1818, -1452, -0.12, 'house'],
    [1830, -1405, -0.25, 'cottage'],
    [1858, -1425, 0.3, 'house'],
    [1878, -1382, -0.4, 'cottage'],
    [1902, -1410, 0.22, 'warehouse'],
    [1625, -1095, 0.8, 'pier'],
    [1545, -1145, 0.95, 'pier'],
  ];
  for (const [x, z, rotY, kind] of rawSpots) {
    const groundY = getTerrainHeight(x, z);
    specs.push({
      x,
      y: kind === 'pier' ? Math.max(1.2, groundY) : Math.max(2.0, groundY),
      z,
      rotY,
      kind,
    });
  }
  return specs;
})();

export const OUTPOST_STRUCTURES: readonly OutpostSpec[] = (() => {
  const rawSpots: readonly [number, number, number, OutpostSpec['kind']][] = [
    // Emerald Cirque Tarn wooden dock & lakeside A-frames
    [-698, 680, Math.PI * 0.5, 'dock'],
    [-655, 650, -0.35, 'aframe'],
    [-655, 708, 0.25, 'aframe'],
    [-680, 608, 0.12, 'aframe'],
    // Backcountry mountain cabins & hillside chalets
    [-455, -965, 0.4, 'cabin'],
    [-510, -1010, -0.2, 'aframe'],
    [585, 420, 0.65, 'cabin'],
    [650, 360, -0.3, 'aframe'],
    [640, -180, 0.2, 'cabin'],
    [1965, -1825, 0.22, 'cabin'],
    [2180, -1660, -0.4, 'aframe'],
    [2695, -1605, 0.5, 'cabin'],
    [2760, -2140, -0.15, 'cabin'],
    [-1165, 490, 0.7, 'aframe'],
    [470, -1290, -0.5, 'cabin'],
  ];
  return rawSpots.map(([x, z, rotY, kind]) => {
    const waterY = kind === 'dock' ? sampleAlpineWater(x, z) : null;
    return {
      x,
      y: waterY !== null ? waterY + 0.35 : Math.max(2.0, getTerrainHeight(x, z)),
      z,
      rotY,
      kind,
    };
  });
})();

export const MOORED_BOATS: readonly MooredBoatSpec[] = (() => {
  const raw: readonly [number, number, number, MooredBoatSpec['kind']][] = [
    // South Bay Harbor marina
    [-212, 1802, 0.12, 'fisher'],
    [-178, 1798, -0.18, 'sail'],
    [-195, 1830, 0.25, 'sail'],
    [28, 1810, 0.05, 'fisher'],
    [62, 1808, -0.15, 'sail'],
    [45, 1836, 0.35, 'fisher'],
    [272, 1796, -0.08, 'sail'],
    [308, 1794, 0.2, 'fisher'],
    [292, 1824, -0.28, 'sail'],
    // East Strait Cove marina
    [1578, -1085, 0.85, 'fisher'],
    [1592, -1108, 0.72, 'sail'],
    [1500, -1140, 0.92, 'fisher'],
    [1490, -1158, 1.05, 'sail'],
    // Emerald Cirque Tarn moored boat
    [-714, 686, 0.3, 'sail'],
  ];
  return raw.map(([x, z, rotY, kind]) => ({
    x,
    y: sampleAlpineWater(x, z) ?? 0,
    z,
    rotY,
    kind,
  }));
})();

export const CIVILIZATION_TOWERS: readonly CivilizationTowerSpec[] = (() => {
  const raw: readonly [string, CivilizationTowerSpec['kind'], number, number, number, number, string][] = [
    ['lookout-vly-se', 'lookout', 1020, 760, 14, 4.2, 'CRASHED INTO FIRE LOOKOUT'],
    ['lookout-vly-sw', 'lookout', -750, 1020, 14, 4.2, 'CRASHED INTO FIRE LOOKOUT'],
    ['lookout-rdg-n', 'lookout', 2280, -2480, 14, 4.2, 'CRASHED INTO FIRE LOOKOUT'],
    ['relay-vly-n', 'relay', 740, -1180, 34, 3.6, 'CRASHED INTO RADIO TOWER'],
    ['relay-vly-w', 'relay', -960, -680, 34, 3.6, 'CRASHED INTO RADIO TOWER'],
    ['relay-rdg-s', 'relay', 2540, -1360, 34, 3.6, 'CRASHED INTO RADIO TOWER'],
    ['turbine-nw-1', 'turbine', -1260, -1090, 67, 10.5, 'CRASHED INTO WIND TURBINE'],
    ['turbine-nw-2', 'turbine', -1315, -1005, 67, 10.5, 'CRASHED INTO WIND TURBINE'],
    ['turbine-nw-3', 'turbine', -1365, -920, 67, 10.5, 'CRASHED INTO WIND TURBINE'],
    ['turbine-nw-4', 'turbine', -1395, -835, 67, 10.5, 'CRASHED INTO WIND TURBINE'],
  ];
  return raw.map(([id, kind, x, z, height, radius, reason]) => ({
    id,
    kind,
    x,
    y: Math.max(1.0, getTerrainHeight(x, z)),
    z,
    height,
    radius,
    reason,
  }));
})();

export const SCENIC_ROADS: readonly TerrainPolyline[] = [
  compileTerrainPolyline(
    'vly-south-bay',
    9.5,
    [
      [210, 486],
      [280, 740],
      [310, 1020],
      [330, 1280],
      [410, 1580],
      [435, 1695],
    ],
    12,
  ),
  compileTerrainPolyline(
    'south-bay-blvd',
    9.0,
    [
      [-445, 1470],
      [-250, 1495],
      [0, 1498],
      [255, 1470],
      [410, 1560],
    ],
    12,
  ),
  compileTerrainPolyline(
    'valley-south-farm-loop',
    8.5,
    [
      [-445, 1470],
      [-360, 1180],
      [-260, 920],
      [-160, 740],
      [280, 740],
    ],
    12,
  ),
  compileTerrainPolyline(
    'north-shore-hwy',
    9.0,
    [
      [-1140, -1240],
      [-880, -1380],
      [-560, -1420],
      [-300, -1420],
      [0, -1430],
      [280, -1410],
      [430, -1460],
    ],
    12,
  ),
  compileTerrainPolyline(
    'rdg-east-cove',
    8.5,
    [
      [2328, -1868],
      [2210, -1795],
      [2060, -1680],
      [1925, -1555],
      [1815, -1455],
    ],
    12,
  ),
  compileTerrainPolyline(
    'rdg-south-bench',
    8.5,
    [
      [1815, -1455],
      [2040, -1590],
      [2340, -1680],
      [2680, -1670],
      [2990, -1710],
    ],
    12,
  ),
  compileTerrainPolyline(
    'rdg-north-bench',
    8.5,
    [
      [2328, -1932],
      [2160, -2060],
      [2420, -2140],
      [2760, -2130],
      [2950, -2110],
    ],
    12,
  ),
];

export const SCENIC_ROAD_CAR_COUNT = 30;

interface LandmarkCollision {
  readonly reason: string;
  readonly hitY: number;
}

export interface LandmarkState {
  elapsedSec: number;
  lighthouseAzimuthRad: number;
  foghornCooldownSec: number;
  aldisColor: 'none' | 'green' | 'red';
  aldisTargetPos: Vector3;
  ghostAngleRad: number;
  inBermuda: boolean;
}

export function createLandmarkState(): LandmarkState {
  return {
    elapsedSec: 0,
    lighthouseAzimuthRad: 0,
    foghornCooldownSec: 0,
    aldisColor: 'none',
    aldisTargetPos: new Vector3(),
    ghostAngleRad: 0,
    inBermuda: false,
  };
}

export function resetLandmarkState(lm: LandmarkState): void {
  lm.elapsedSec = 0;
  lm.lighthouseAzimuthRad = 0;
  lm.foghornCooldownSec = 0;
  lm.aldisColor = 'none';
  lm.ghostAngleRad = 0;
  lm.inBermuda = false;
}

interface LandmarkCollisionBox {
  readonly reason: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

const BRIDGE_BOXES: readonly LandmarkCollisionBox[] = [
  {
    reason: 'CRASHED INTO STRAIT BRIDGE',
    minX: -BRIDGE_SPEC.deckWidth * 0.5,
    maxX: BRIDGE_SPEC.deckWidth * 0.5,
    minY: BRIDGE_SPEC.deckY - 2.6,
    maxY: BRIDGE_SPEC.deckY + 1.4,
    minZ: BRIDGE_SPEC.valleyPortalAlong - BRIDGE_SPEC.boreDepth,
    maxZ: BRIDGE_SPEC.ridgePortalAlong + BRIDGE_SPEC.boreDepth,
  },
  {
    reason: 'CRASHED INTO TUNNEL PORTAL',
    minX: -BRIDGE_SPEC.portalWidth * 0.55,
    maxX: BRIDGE_SPEC.portalWidth * 0.55,
    minY: BRIDGE_SPEC.deckY - 4,
    maxY: BRIDGE_SPEC.deckY + BRIDGE_SPEC.portalHeight + 2.5,
    minZ: BRIDGE_SPEC.valleyPortalAlong - BRIDGE_SPEC.boreDepth,
    maxZ: BRIDGE_SPEC.valleyPortalAlong + 2.2,
  },
  {
    reason: 'CRASHED INTO TUNNEL PORTAL',
    minX: -BRIDGE_SPEC.portalWidth * 0.55,
    maxX: BRIDGE_SPEC.portalWidth * 0.55,
    minY: BRIDGE_SPEC.deckY - 4,
    maxY: BRIDGE_SPEC.deckY + BRIDGE_SPEC.portalHeight + 2.5,
    minZ: BRIDGE_SPEC.ridgePortalAlong - 2.2,
    maxZ: BRIDGE_SPEC.ridgePortalAlong + BRIDGE_SPEC.boreDepth,
  },
  ...[-BRIDGE_SPEC.towerAlong, BRIDGE_SPEC.towerAlong].flatMap((along): LandmarkCollisionBox[] => [
    {
      reason: 'CRASHED INTO BRIDGE TOWER',
      minX: -11.5,
      maxX: -7.5,
      minY: -12,
      maxY: BRIDGE_SPEC.towerTopY,
      minZ: along - 2.2,
      maxZ: along + 2.2,
    },
    {
      reason: 'CRASHED INTO BRIDGE TOWER',
      minX: 7.5,
      maxX: 11.5,
      minY: -12,
      maxY: BRIDGE_SPEC.towerTopY,
      minZ: along - 2.2,
      maxZ: along + 2.2,
    },
  ]),
];

const SEA_ARCH_BOXES: readonly LandmarkCollisionBox[] = [
  {
    reason: 'CRASHED INTO SEA ARCH',
    minX: -36,
    maxX: -SEA_ARCH_SPEC.clearWidth * 0.5,
    minY: -12,
    maxY: SEA_ARCH_SPEC.clearHeight + 6,
    minZ: -SEA_ARCH_SPEC.depth * 0.5,
    maxZ: SEA_ARCH_SPEC.depth * 0.5,
  },
  {
    reason: 'CRASHED INTO SEA ARCH',
    minX: SEA_ARCH_SPEC.clearWidth * 0.5,
    maxX: 36,
    minY: -12,
    maxY: SEA_ARCH_SPEC.clearHeight + 6,
    minZ: -SEA_ARCH_SPEC.depth * 0.5,
    maxZ: SEA_ARCH_SPEC.depth * 0.5,
  },
  {
    reason: 'CRASHED INTO SEA ARCH',
    minX: -34,
    maxX: 34,
    minY: SEA_ARCH_SPEC.clearHeight,
    maxY: SEA_ARCH_SPEC.crownTopY,
    minZ: -SEA_ARCH_SPEC.depth * 0.5,
    maxZ: SEA_ARCH_SPEC.depth * 0.5,
  },
];

const BLIMP_BOXES: readonly LandmarkCollisionBox[] = [
  {
    reason: 'CRASHED INTO BLIMP HANGAR',
    minX: -BLIMP_HANGAR_SPEC.width * 0.5 - 3,
    maxX: -BLIMP_HANGAR_SPEC.width * 0.5 + 1,
    minY: 0,
    maxY: BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height,
    minZ: -BLIMP_HANGAR_SPEC.length * 0.5,
    maxZ: BLIMP_HANGAR_SPEC.length * 0.5,
  },
  {
    reason: 'CRASHED INTO BLIMP HANGAR',
    minX: BLIMP_HANGAR_SPEC.width * 0.5 - 1,
    maxX: BLIMP_HANGAR_SPEC.width * 0.5 + 3,
    minY: 0,
    maxY: BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height,
    minZ: -BLIMP_HANGAR_SPEC.length * 0.5,
    maxZ: BLIMP_HANGAR_SPEC.length * 0.5,
  },
  {
    reason: 'CRASHED INTO BLIMP HANGAR',
    minX: -BLIMP_HANGAR_SPEC.width * 0.5 - 2,
    maxX: BLIMP_HANGAR_SPEC.width * 0.5 + 2,
    minY: BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height - 2.5,
    maxY: BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height + 4,
    minZ: -BLIMP_HANGAR_SPEC.length * 0.5,
    maxZ: BLIMP_HANGAR_SPEC.length * 0.5,
  },
  {
    reason: 'CRASHED INTO BLIMP HANGAR',
    minX: -BLIMP_HANGAR_SPEC.width * 0.5 - 5,
    maxX: BLIMP_HANGAR_SPEC.width * 0.5 + 5,
    minY: 2,
    maxY: BLIMP_HANGAR_SPEC.floorY - 2,
    minZ: -BLIMP_HANGAR_SPEC.length * 0.5 - 6,
    maxZ: BLIMP_HANGAR_SPEC.length * 0.5 + 6,
  },
];

const LANDMARK_MAX_Y = Math.max(
  CIVILIZATION_MAX_Y,
  Math.ceil(
    Math.max(
      BRIDGE_SPEC.towerTopY,
      SEA_ARCH_SPEC.crownTopY,
      LIGHTHOUSE_SPEC.baseY + LIGHTHOUSE_SPEC.height,
      BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height + 4,
      ...CIVILIZATION_TOWERS.map((t) => t.y + t.height),
    ),
  ) + 4,
);

const _lmBoxState = { bestT: Infinity, bestReason: '' };
const VLY_TOWER_POS = getTowerPosition(AIRFIELDS[0]);

function testLandmarkBoxes(
  boxes: readonly LandmarkCollisionBox[],
  lax: number,
  lay: number,
  laz: number,
  lbx: number,
  lby: number,
  lbz: number,
  opts: { padXZ: number; padY: number; gearHeight: number },
): void {
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    const t = segmentIntersectsBox(
      lax,
      lay,
      laz,
      lbx,
      lby,
      lbz,
      box.minX - opts.padXZ,
      box.maxX + opts.padXZ,
      box.minY - opts.padY,
      box.maxY + opts.gearHeight + opts.padY,
      box.minZ - opts.padXZ,
      box.maxZ + opts.padXZ,
    );
    if (t !== null && t < _lmBoxState.bestT) {
      _lmBoxState.bestT = t;
      _lmBoxState.bestReason = box.reason;
    }
  }
}

export function getLandmarkCollision(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  opts: { padXZ: number; padY: number; gearHeight: number },
): LandmarkCollision | null {
  const minY = Math.min(ay, by) - opts.gearHeight - opts.padY;
  if (minY > LANDMARK_MAX_Y) return null;

  const midX = (ax + bx) * 0.5;
  const midZ = (az + bz) * 0.5;
  const halfSegXZ = Math.hypot(bx - ax, bz - az) * 0.5;
  _lmBoxState.bestT = Infinity;
  _lmBoxState.bestReason = '';

  // Bridge broad-phase
  if (Math.hypot(midX - BRIDGE_SPEC.midX, midZ - BRIDGE_SPEC.midZ) <= BRIDGE_SPEC.length * 0.56 + halfSegXZ) {
    const dxA = ax - BRIDGE_SPEC.midX;
    const dzA = az - BRIDGE_SPEC.midZ;
    const dxB = bx - BRIDGE_SPEC.midX;
    const dzB = bz - BRIDGE_SPEC.midZ;
    testLandmarkBoxes(
      BRIDGE_BOXES,
      dxA * BRIDGE_SPEC.normX + dzA * BRIDGE_SPEC.normZ,
      ay,
      dxA * BRIDGE_SPEC.dirX + dzA * BRIDGE_SPEC.dirZ,
      dxB * BRIDGE_SPEC.normX + dzB * BRIDGE_SPEC.normZ,
      by,
      dxB * BRIDGE_SPEC.dirX + dzB * BRIDGE_SPEC.dirZ,
      opts,
    );
  }

  // Sea Arch broad-phase
  if (Math.hypot(midX - SEA_ARCH_SPEC.cx, midZ - SEA_ARCH_SPEC.cz) <= 65 + halfSegXZ) {
    const dxA = ax - SEA_ARCH_SPEC.cx;
    const dzA = az - SEA_ARCH_SPEC.cz;
    const dxB = bx - SEA_ARCH_SPEC.cx;
    const dzB = bz - SEA_ARCH_SPEC.cz;
    testLandmarkBoxes(
      SEA_ARCH_BOXES,
      dxA * SEA_ARCH_SPEC.cosH - dzA * SEA_ARCH_SPEC.sinH,
      ay,
      dxA * SEA_ARCH_SPEC.sinH + dzA * SEA_ARCH_SPEC.cosH,
      dxB * SEA_ARCH_SPEC.cosH - dzB * SEA_ARCH_SPEC.sinH,
      by,
      dxB * SEA_ARCH_SPEC.sinH + dzB * SEA_ARCH_SPEC.cosH,
      opts,
    );
  }

  // Coastal Lighthouse cylinder/box
  if (Math.hypot(midX - LIGHTHOUSE_SPEC.cx, midZ - LIGHTHOUSE_SPEC.cz) <= 30 + halfSegXZ) {
    const t = segmentIntersectsBox(
      ax,
      ay,
      az,
      bx,
      by,
      bz,
      LIGHTHOUSE_SPEC.cx - LIGHTHOUSE_SPEC.radius - opts.padXZ,
      LIGHTHOUSE_SPEC.cx + LIGHTHOUSE_SPEC.radius + opts.padXZ,
      LIGHTHOUSE_SPEC.baseY - 2,
      LIGHTHOUSE_SPEC.baseY + LIGHTHOUSE_SPEC.height + opts.gearHeight + opts.padY,
      LIGHTHOUSE_SPEC.cz - LIGHTHOUSE_SPEC.radius - opts.padXZ,
      LIGHTHOUSE_SPEC.cz + LIGHTHOUSE_SPEC.radius + opts.padXZ,
    );
    if (t !== null && t < _lmBoxState.bestT) {
      _lmBoxState.bestT = t;
      _lmBoxState.bestReason = 'CRASHED INTO LIGHTHOUSE';
    }
  }

  // Outer SW Blimp Hangar
  if (Math.hypot(midX - BLIMP_HANGAR_SPEC.cx, midZ - BLIMP_HANGAR_SPEC.cz) <= 75 + halfSegXZ) {
    testLandmarkBoxes(
      BLIMP_BOXES,
      ax - BLIMP_HANGAR_SPEC.cx,
      ay,
      az - BLIMP_HANGAR_SPEC.cz,
      bx - BLIMP_HANGAR_SPEC.cx,
      by,
      bz - BLIMP_HANGAR_SPEC.cz,
      opts,
    );
  }

  // Tall mountaintop lookouts, summit radio towers & coastal wind turbines
  for (let i = 0; i < CIVILIZATION_TOWERS.length; i++) {
    const tower = CIVILIZATION_TOWERS[i];
    if (Math.hypot(midX - tower.x, midZ - tower.z) > tower.radius + 12 + halfSegXZ) continue;
    const t = segmentIntersectsBox(
      ax,
      ay,
      az,
      bx,
      by,
      bz,
      tower.x - tower.radius - opts.padXZ,
      tower.x + tower.radius + opts.padXZ,
      tower.y - 2,
      tower.y + tower.height + opts.gearHeight + opts.padY,
      tower.z - tower.radius - opts.padXZ,
      tower.z + tower.radius + opts.padXZ,
    );
    if (t !== null && t < _lmBoxState.bestT) {
      _lmBoxState.bestT = t;
      _lmBoxState.bestReason = tower.reason;
    }
  }

  const bestT = _lmBoxState.bestT;
  const bestReason = _lmBoxState.bestReason;
  const civHit = getCivilizationCollision(ax, ay, az, bx, by, bz, opts);
  if (civHit && (!bestReason || civHit.t < bestT)) {
    return { reason: civHit.reason, hitY: civHit.hitY };
  }

  if (!bestReason) return null;
  return {
    reason: bestReason,
    hitY: ay + (by - ay) * bestT,
  };
}

export function stepLandmarksAndThreads(
  lm: LandmarkState,
  state: FlightState,
  dt: number,
  opts: {
    squawkCode: string;
    fogActive: boolean;
    stunts?: StuntTracker;
    stuntEvents?: StuntEvent[];
    onFoghorn?: () => void;
  },
): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  lm.elapsedSec += dt;
  lm.lighthouseAzimuthRad = (lm.lighthouseAzimuthRad + dt * 1.1) % (Math.PI * 2);
  lm.ghostAngleRad = (lm.ghostAngleRad + dt * 0.28) % (Math.PI * 2);
  lm.foghornCooldownSec = Math.max(0, lm.foghornCooldownSec - dt);

  const px = state.position.x;
  const py = state.position.y;
  const pz = state.position.z;

  // Bermuda ghost visibility check
  lm.inBermuda = Math.hypot(px - BERMUDA_CENTER.x, pz - BERMUDA_CENTER.z) < BERMUDA_CENTER.radiusM;

  // Lighthouse low-altitude foghorn trigger
  if (
    !state.crashed &&
    lm.foghornCooldownSec <= 0 &&
    (opts.fogActive || py < 220) &&
    Math.hypot(px - LIGHTHOUSE_SPEC.cx, pz - LIGHTHOUSE_SPEC.cz) <= 700
  ) {
    lm.foghornCooldownSec = 14;
    opts.onFoghorn?.();
  }

  // Valley Tower Aldis light gun when squawking 7600 NORDO
  if (
    opts.squawkCode === '7600' &&
    !state.crashed &&
    Math.hypot(px - VLY_TOWER_POS[0], pz - VLY_TOWER_POS[2]) <= 3200
  ) {
    lm.aldisTargetPos.copy(state.position);
    lm.aldisColor = Math.abs(px) < 420 && Math.abs(pz) < 1900 ? 'green' : 'red';
  } else {
    lm.aldisColor = 'none';
  }

  if (state.onGround || state.crashed || state.pilotless || !opts.stunts) return;

  // Bridge thread under open water main span
  if (Math.hypot(px - BRIDGE_SPEC.midX, pz - BRIDGE_SPEC.midZ) <= 220) {
    const dx = px - BRIDGE_SPEC.midX;
    const dz = pz - BRIDGE_SPEC.midZ;
    const lat = Math.abs(dx * BRIDGE_SPEC.normX + dz * BRIDGE_SPEC.normZ);
    const along = Math.abs(dx * BRIDGE_SPEC.dirX + dz * BRIDGE_SPEC.dirZ);
    if (lat <= 26 && along <= BRIDGE_SPEC.towerAlong - 20 && py >= 2 && py <= BRIDGE_SPEC.deckY - 3) {
      awardCustomStunt(opts.stunts, 'bridge-thread', 'NEEDLE THREAD', 'STRAIT BRIDGE', 12, opts.stuntEvents);
    }
  }

  // Coastal Sea Arch thread
  if (Math.hypot(px - SEA_ARCH_SPEC.cx, pz - SEA_ARCH_SPEC.cz) <= 45) {
    const dx = px - SEA_ARCH_SPEC.cx;
    const dz = pz - SEA_ARCH_SPEC.cz;
    const lx = Math.abs(dx * SEA_ARCH_SPEC.cosH - dz * SEA_ARCH_SPEC.sinH);
    const lz = Math.abs(dx * SEA_ARCH_SPEC.sinH + dz * SEA_ARCH_SPEC.cosH);
    if (lx <= SEA_ARCH_SPEC.clearWidth * 0.44 && lz <= SEA_ARCH_SPEC.depth * 0.6 && py >= 2.5 && py <= SEA_ARCH_SPEC.clearHeight - 2) {
      awardCustomStunt(opts.stunts, 'arch-thread', 'ARCH RUNNER', 'SEA ARCH', 12, opts.stuntEvents);
    }
  }

  // Open-ended Outer SW Blimp Hangar fly-through
  if (
    Math.abs(px - BLIMP_HANGAR_SPEC.cx) <= BLIMP_HANGAR_SPEC.width * 0.42 &&
    Math.abs(pz - BLIMP_HANGAR_SPEC.cz) <= BLIMP_HANGAR_SPEC.length * 0.35 &&
    py >= BLIMP_HANGAR_SPEC.floorY + 1.5 &&
    py <= BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height - 2.5
  ) {
    awardCustomStunt(opts.stunts, 'hangar-thread', 'BARNSTORMER', 'BLIMP HANGAR', 15, opts.stuntEvents);
  }

  // Sentinel Falls Hydro Dam low-pass spillway skim
  if (
    !opts.stunts.cooldowns.has('dam-skim') &&
    state.airspeedKnots >= 70 &&
    py >= HYDRO_DAM_SPEC.crestY + 1.5 &&
    py <= HYDRO_DAM_SPEC.crestY + 34 &&
    Math.hypot(px - HYDRO_DAM_SPEC.cx, pz - HYDRO_DAM_SPEC.cz) <= 46
  ) {
    awardCustomStunt(opts.stunts, 'dam-skim', 'DAM SKIM', 'SENTINEL DAM', 12, opts.stuntEvents);
  }
}

export function getBridgeCarPosition(
  index: number,
  elapsedSec: number,
  out: { x: number; y: number; z: number; fwdSign: number },
): void {
  const lane = index % 2 === 0 ? 1 : -1;
  const speedMps = 22 + (index % 3) * 4;
  const minAlong = BRIDGE_SPEC.valleyPortalAlong - 12;
  const maxAlong = BRIDGE_SPEC.ridgePortalAlong + 12;
  const span = maxAlong - minAlong;
  const raw = (((elapsedSec * speedMps + index * 78) % span) + span) % span / span;
  const along = lane > 0 ? minAlong + raw * span : maxAlong - raw * span;
  const lat = lane * 3.2;
  out.x = BRIDGE_SPEC.midX + BRIDGE_SPEC.dirX * along + BRIDGE_SPEC.normX * lat;
  out.y = BRIDGE_SPEC.deckY + 0.8;
  out.z = BRIDGE_SPEC.midZ + BRIDGE_SPEC.dirZ * along + BRIDGE_SPEC.normZ * lat;
  out.fwdSign = lane;
}

export function getScenicRoadCarPosition(
  index: number,
  elapsedSec: number,
  out: { x: number; y: number; z: number; headingRad: number; dirX: number; dirZ: number },
): void {
  const road = SCENIC_ROADS[index % SCENIC_ROADS.length];
  const dirSign: 1 | -1 = Math.floor(index / SCENIC_ROADS.length) % 2 === 0 ? 1 : -1;
  const speedMps = 16 + (index % 4) * 2.5;
  const rawDist = (((elapsedSec * speedMps + index * 137) % road.totalLength) + road.totalLength) % road.totalLength;
  const distAlong = dirSign > 0 ? rawDist : road.totalLength - rawDist;
  sampleTerrainPolyline(road, distAlong, dirSign, 2.0, out);
  out.y += 0.9;
}

export function computeLiveSolarPhase(simSec: number, offsetPhase = 0): number {
  const CYCLE_SEC = 480;
  return clamp(((simSec / CYCLE_SEC + offsetPhase) % 1 + 1) % 1, 0, 1);
}
