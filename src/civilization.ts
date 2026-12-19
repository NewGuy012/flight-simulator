import { clamp, distPointToSegmentSq, lerp, segmentIntersectsBox } from './math';
import { getTerrainHeight } from './terrain';

export interface TerrainPolyline {
  readonly id: string;
  readonly widthM: number;
  readonly points: readonly (readonly [number, number])[];
  readonly segLengths: readonly number[];
  readonly totalLength: number;
  readonly sampleStepM: number;
  readonly heights: Float32Array;
}

export interface PolylineSampleOut {
  x: number;
  y: number;
  z: number;
  headingRad: number;
  dirX: number;
  dirZ: number;
}

/** Compiles a 2D polyline with a pre-sampled terrain elevation LUT for O(1) traffic queries. */
export function compileTerrainPolyline(
  id: string,
  widthM: number,
  points: readonly (readonly [number, number])[],
  sampleStepM = 12,
): TerrainPolyline {
  const segLengths: number[] = [];
  let totalLength = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i];
    const [bx, bz] = points[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    segLengths.push(len);
    totalLength += len;
  }
  const sampleCount = Math.max(2, Math.ceil(totalLength / Math.max(1, sampleStepM)) + 1);
  const step = totalLength > 0 ? totalLength / (sampleCount - 1) : Math.max(1, sampleStepM);
  const heights = new Float32Array(sampleCount);
  for (let s = 0; s < sampleCount; s++) {
    const dist = totalLength > 0 ? Math.min(totalLength, s * step) : 0;
    evalPolylineXZ(points, segLengths, dist, _polyXZOut);
    heights[s] = Math.max(0.5, getTerrainHeight(_polyXZOut.x, _polyXZOut.z));
  }
  return { id, widthM, points, segLengths, totalLength, sampleStepM: step, heights };
}

const _polyXZOut = { x: 0, z: 0, segDx: 0, segDz: 1 };

function evalPolylineXZ(
  points: readonly (readonly [number, number])[],
  segLengths: readonly number[],
  distAlong: number,
  out: typeof _polyXZOut,
): void {
  if (points.length < 2 || segLengths.length === 0) {
    out.x = points[0]?.[0] ?? 0;
    out.z = points[0]?.[1] ?? 0;
    out.segDx = 0;
    out.segDz = 1;
    return;
  }
  let rem = Number.isFinite(distAlong) ? clamp(distAlong, 0, Infinity) : 0;
  let ax = 0;
  let az = 0;
  let bx = 0;
  let bz = 0;
  let segLen = 1;
  for (let i = 0; i < segLengths.length; i++) {
    const sl = segLengths[i];
    if (rem <= sl || i === segLengths.length - 1) {
      ax = points[i][0];
      az = points[i][1];
      bx = points[i + 1][0];
      bz = points[i + 1][1];
      segLen = Math.max(1, sl);
      break;
    }
    rem -= sl;
  }
  const t = clamp(rem / segLen, 0, 1);
  out.x = ax + (bx - ax) * t;
  out.z = az + (bz - az) * t;
  out.segDx = (bx - ax) / segLen;
  out.segDz = (bz - az) / segLen;
}

/** Evaluates position, cached ground Y, and forward tangent along a compiled TerrainPolyline. */
export function sampleTerrainPolyline(
  poly: TerrainPolyline,
  distAlong: number,
  dirSign: 1 | -1,
  latOffsetM: number,
  out: PolylineSampleOut,
): void {
  const clampedDist = Number.isFinite(distAlong) ? clamp(distAlong, 0, poly.totalLength) : 0;
  evalPolylineXZ(poly.points, poly.segLengths, clampedDist, _polyXZOut);
  const fwdX = _polyXZOut.segDx * dirSign;
  const fwdZ = _polyXZOut.segDz * dirSign;
  const latX = -fwdZ * latOffsetM;
  const latZ = fwdX * latOffsetM;

  const fIdx = clampedDist / poly.sampleStepM;
  const i0 = Math.min(poly.heights.length - 1, Math.floor(fIdx));
  const i1 = Math.min(poly.heights.length - 1, i0 + 1);
  const frac = fIdx - i0;
  const y = lerp(poly.heights[i0], poly.heights[i1], frac);

  out.x = _polyXZOut.x + latX;
  out.y = y;
  out.z = _polyXZOut.z + latZ;
  out.dirX = fwdX;
  out.dirZ = fwdZ;
  out.headingRad = Math.atan2(fwdX, fwdZ);
}

interface CityBuildingSpec {
  readonly id: string;
  readonly cluster: 'south-east' | 'south-west' | 'east-cove';
  readonly kind: 'tower' | 'midrise' | 'clock' | 'townhouse' | 'inn';
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly rotY: number;
  readonly colorHex: number;
  readonly crownHex: number;
  readonly collidable: boolean;
  readonly hasBeacon: boolean;
  readonly isHelipadTower?: boolean;
}

export const CITY_BUILDINGS: readonly CityBuildingSpec[] = (() => {
  // [id, cluster, kind, x, z, w, d, h, rotY, colorHex, crownHex, collidable, hasBeacon, isHelipadTower?]
  const raw: readonly [
    string,
    CityBuildingSpec['cluster'],
    CityBuildingSpec['kind'],
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    boolean,
    boolean,
    boolean?,
  ][] = [
    // South Bay East Terrace Downtown (flanks VLY 36/18 centerline at x >= 155)
    ['bayview-tower', 'south-east', 'tower', 265, 1345, 28, 28, 50, 0, 0x334155, 0x94a3b8, true, true, true],
    ['sb-clock', 'south-east', 'clock', 155, 1455, 8, 8, 24, 0.04, 0x92400e, 0x1e293b, true, false],
    ['sb-e-1', 'south-east', 'tower', 210, 1280, 20, 20, 34, 0.12, 0x475569, 0x64748b, true, true],
    ['sb-e-2', 'south-east', 'tower', 320, 1390, 22, 18, 40, -0.08, 0x1e3a5f, 0x94a3b8, true, true],
    ['sb-e-3', 'south-east', 'tower', 345, 1310, 18, 22, 30, 0.15, 0x64748b, 0x334155, true, true],
    ['sb-e-4', 'south-east', 'tower', 185, 1375, 18, 18, 27, -0.05, 0x3f4c5e, 0x94a3b8, true, true],
    ['sb-e-5', 'south-east', 'tower', 240, 1420, 22, 16, 32, 0.05, 0x3b4d63, 0xcbd5e1, true, true],
    ['sb-e-6', 'south-east', 'midrise', 295, 1265, 18, 16, 22, 0.08, 0x7c5a46, 0x475569, true, false],
    ['sb-e-7', 'south-east', 'midrise', 365, 1365, 16, 18, 21, -0.1, 0x64748b, 0x334155, true, false],
    ['sb-e-8', 'south-east', 'midrise', 200, 1448, 18, 14, 18, 0.1, 0x8a6d56, 0x334155, false, false],
    ['sb-e-9', 'south-east', 'midrise', 288, 1435, 18, 15, 20, -0.12, 0x526071, 0x94a3b8, false, false],
    ['sb-e-10', 'south-east', 'midrise', 255, 1250, 16, 15, 19, 0.04, 0x475569, 0x94a3b8, false, false],
    ['sb-e-11', 'south-east', 'midrise', 378, 1420, 16, 15, 17, 0.2, 0x6b7280, 0x334155, false, false],
    ['sb-e-12', 'south-east', 'midrise', 168, 1320, 16, 15, 20, -0.15, 0x4b5563, 0x94a3b8, false, false],
    // South Bay West Harbor Quarter (flanks VLY 36/18 centerline at x <= -175)
    ['sb-w-1', 'south-west', 'midrise', -215, 1365, 18, 16, 22, 0.08, 0x475569, 0x94a3b8, true, false],
    ['sb-w-2', 'south-west', 'midrise', -290, 1405, 20, 16, 20, -0.12, 0x64748b, 0x334155, true, false],
    ['sb-w-3', 'south-west', 'midrise', -345, 1380, 18, 18, 17, 0.2, 0x7c5a46, 0x334155, false, false],
    ['sb-w-4', 'south-west', 'midrise', -185, 1425, 16, 15, 15, -0.06, 0x526071, 0x94a3b8, false, false],
    ['sb-w-5', 'south-west', 'midrise', -255, 1442, 18, 14, 14, 0.14, 0x8a6d56, 0x475569, false, false],
    ['sb-w-6', 'south-west', 'midrise', -325, 1448, 16, 14, 13, -0.18, 0x64748b, 0x334155, false, false],
    ['sb-w-7', 'south-west', 'midrise', -245, 1320, 16, 15, 16, 0.05, 0x4b5563, 0x94a3b8, false, false],
    ['sb-w-8', 'south-west', 'midrise', -370, 1430, 15, 14, 12, 0.3, 0x7c5a46, 0x334155, false, false],
    // East Strait Cove Expansion (Ridge Island waterfront)
    ['ec-inn', 'east-cove', 'inn', 1765, -1385, 18, 14, 15, 0.32, 0x7c5a46, 0x1e3a2f, true, false],
    ['ec-1', 'east-cove', 'townhouse', 1710, -1425, 12, 11, 10, 0.45, 0xe2e8f0, 0x334155, false, false],
    ['ec-2', 'east-cove', 'townhouse', 1738, -1405, 11, 11, 11, 0.28, 0xcbd5e1, 0xb45309, false, false],
    ['ec-3', 'east-cove', 'townhouse', 1790, -1360, 12, 10, 10, 0.4, 0xe2e8f0, 0x334155, false, false],
    ['ec-4', 'east-cove', 'townhouse', 1825, -1345, 12, 11, 11, -0.15, 0xdbeafe, 0x1e3a8a, false, false],
    ['ec-5', 'east-cove', 'townhouse', 1860, -1355, 12, 10, 10, 0.22, 0xe2e8f0, 0xb45309, false, false],
    ['ec-6', 'east-cove', 'townhouse', 1895, -1370, 13, 11, 11, -0.2, 0xcbd5e1, 0x334155, false, false],
    ['ec-7', 'east-cove', 'townhouse', 1928, -1392, 12, 11, 10, 0.15, 0xe2e8f0, 0x1e3a2f, false, false],
    ['ec-8', 'east-cove', 'townhouse', 1702, -1515, 12, 10, 10, 0.5, 0xcbd5e1, 0xb45309, false, false],
    ['ec-9', 'east-cove', 'townhouse', 1752, -1520, 13, 11, 11, -0.1, 0xe2e8f0, 0x334155, false, false],
  ];

  return raw.map(
    ([
      id,
      cluster,
      kind,
      x,
      z,
      width,
      depth,
      height,
      rotY,
      colorHex,
      crownHex,
      collidable,
      hasBeacon,
      isHelipadTower,
    ]) => ({
      id,
      cluster,
      kind,
      x,
      y: Math.max(2.0, getTerrainHeight(x, z)),
      z,
      width,
      depth,
      height,
      rotY,
      colorHex,
      crownHex,
      collidable,
      hasBeacon,
      isHelipadTower,
    }),
  );
})();

export const CONTAINER_PORT_SPEC = {
  cx: 435,
  cz: 1735,
  width: 180,
  depth: 66,
  deckY: 10.0,
  warehouseX: 360,
  warehouseZ: 1720,
  stackX: 366,
  stackZ: 1650,
  stackTopY: Math.max(10, getTerrainHeight(366, 1650)) + 26,
} as const;

export const PORT_CRANES: readonly {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly height: number;
}[] = [
  { id: 'port-crane-1', x: 385, z: 1756, height: 42 },
  { id: 'port-crane-2', x: 435, z: 1756, height: 42 },
  { id: 'port-crane-3', x: 485, z: 1756, height: 42 },
];

interface ContainerStackSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly colorHex: number;
}

export const CONTAINER_STACKS: readonly ContainerStackSpec[] = (() => {
  const colors = [0xdc2626, 0x2563eb, 0xd97706, 0x059669, 0x475569, 0x0284c7];
  const stacks: ContainerStackSpec[] = [];
  let idx = 0;
  for (let row = 0; row < 3; row++) {
    const z = 1712 + row * 12;
    for (let col = 0; col < 8; col++) {
      const x = 398 + col * 14.5;
      const tiers = ((row + col) % 3) + 1;
      for (let t = 0; t < tiers; t++) {
        stacks.push({
          x,
          y: CONTAINER_PORT_SPEC.deckY + 1.45 + t * 2.9,
          z,
          colorHex: colors[idx++ % colors.length],
        });
      }
    }
  }
  return stacks;
})();

interface FarmPlotSpec {
  readonly cx: number;
  readonly cz: number;
  readonly width: number;
  readonly depth: number;
  readonly rotY: number;
  readonly colorHex: number;
}

interface FarmSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly plots: readonly FarmPlotSpec[];
}

export const FARM_SPECS: readonly FarmSpec[] = (() => {
  const raw: readonly {
    x: number;
    z: number;
    rotY: number;
    plots: readonly [number, number, number, number, number, number][];
  }[] = [
    {
      x: -320,
      z: -1120,
      rotY: 0.15,
      plots: [
        [-42, 26, 70, 48, 0.1, 0xca8a04],
        [44, -22, 66, 52, 0.1, 0x65a30d],
        [-30, -40, 52, 38, 0.1, 0x78553a],
      ],
    },
    {
      x: 280,
      z: -1180,
      rotY: -0.2,
      plots: [
        [42, 24, 68, 48, -0.15, 0x84cc16],
        [-38, -28, 62, 44, -0.15, 0xd97706],
      ],
    },
    {
      x: -215,
      z: 920,
      rotY: 0.08,
      plots: [
        [-38, 28, 68, 52, 0.08, 0xca8a04],
        [44, -18, 60, 46, 0.08, 0x4d7c0f],
        [-28, -38, 54, 38, 0.08, 0x65a30d],
      ],
    },
    {
      x: 220,
      z: 880,
      rotY: -0.12,
      plots: [
        [40, 26, 66, 48, -0.12, 0x84cc16],
        [-36, -30, 56, 44, -0.12, 0x78553a],
      ],
    },
    {
      x: 195,
      z: 1140,
      rotY: 0.25,
      plots: [
        [-40, 24, 64, 46, 0.22, 0xd97706],
        [38, -22, 58, 46, 0.22, 0x65a30d],
      ],
    },
    {
      x: 2960,
      z: -1700,
      rotY: 0.05,
      plots: [
        [-42, 24, 68, 48, 0.05, 0xca8a04],
        [40, -24, 64, 46, 0.05, 0x65a30d],
      ],
    },
    {
      x: 2920,
      z: -2130,
      rotY: -0.1,
      plots: [
        [-36, -24, 64, 46, -0.1, 0x84cc16],
        [40, 22, 60, 44, -0.1, 0x78553a],
      ],
    },
  ];
  return raw.map((f) => ({
    x: f.x,
    y: Math.max(2.0, getTerrainHeight(f.x, f.z)),
    z: f.z,
    rotY: f.rotY,
    plots: f.plots.map(([ox, oz, width, depth, rotY, colorHex]) => ({
      cx: f.x + ox,
      cz: f.z + oz,
      width,
      depth,
      rotY,
      colorHex,
    })),
  }));
})();

export const RAIL_LINE: TerrainPolyline = compileTerrainPolyline(
  'coastal-rail',
  4.6,
  [
    [-520, 1565],
    [-260, 1580],
    [0, 1585],
    [240, 1590],
    [435, 1645],
    [435, 1530],
    [390, 1240],
    [370, 920],
    [430, 560],
    [545, 220],
  ],
  12,
);

export const TRAIN_CAR_COUNT = 6;
const TRAIN_CAR_SPACING_M = 15.5;
const TRAIN_SPEED_MPS = 17.5;

/** Evaluates a single car pose along the ping-pong coastal railroad without allocating. */
export function getTrainCarPose(carIndex: number, elapsedSec: number, out: PolylineSampleOut): void {
  const safeElapsed = Number.isFinite(elapsedSec) ? elapsedSec : 0;
  const usableSpan = Math.max(40, RAIL_LINE.totalLength - (TRAIN_CAR_COUNT - 1) * TRAIN_CAR_SPACING_M - 30);
  const halfCycleSec = usableSpan / TRAIN_SPEED_MPS;
  const fullCycleSec = halfCycleSec * 2;
  const tCycle = ((safeElapsed % fullCycleSec) + fullCycleSec) % fullCycleSec;
  const forward = tCycle < halfCycleSec;
  const travelDist = (forward ? tCycle : fullCycleSec - tCycle) * TRAIN_SPEED_MPS;
  const spanLen = (TRAIN_CAR_COUNT - 1) * TRAIN_CAR_SPACING_M;
  const dirSign: 1 | -1 = forward ? 1 : -1;
  // Keep locomotive (carIndex 0) at the leading end on both legs
  const carDist = forward
    ? 15 + spanLen + travelDist - carIndex * TRAIN_CAR_SPACING_M
    : 15 + travelDist + carIndex * TRAIN_CAR_SPACING_M;
  sampleTerrainPolyline(RAIL_LINE, carDist, dirSign, 0, out);
  out.y += 1.25;
}

export const HYDRO_DAM_SPEC = {
  id: 'sentinel-dam',
  cx: 523,
  cz: -1238,
  headingRad: -0.27,
  cosH: Math.cos(-0.27),
  sinH: Math.sin(-0.27),
  width: 86,
  thickness: 18,
  baseY: 50,
  crestY: 104,
} as const;

export const POWER_PYLONS: readonly {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly height: number;
}[] = (() => {
  const raw: readonly [string, number, number, number][] = [
    ['pylon-n1', -1230, -1120, 0.5],
    ['pylon-n2', -940, -1290, 0.25],
    ['pylon-n3', -620, -1350, 0.05],
    ['pylon-n4', -280, -1350, 0.02],
    ['pylon-n5', 260, -1330, -0.15],
    ['pylon-n6', 485, -1275, -0.25],
    ['pylon-s1', 540, 140, 0.06],
    ['pylon-s2', 515, 560, 0.06],
    ['pylon-s3', 490, 960, 0.06],
    ['pylon-s4', 465, 1340, 0.1],
    ['pylon-s5', 425, 1585, 0.15],
  ];
  return raw.map(([id, x, z, rotY]) => ({
    id,
    x,
    y: Math.max(1.0, getTerrainHeight(x, z)),
    z,
    rotY,
    height: 34,
  }));
})();

export const POWER_SPANS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 5],
  [6, 7],
  [7, 8],
  [8, 9],
  [9, 10],
];

export const OBSERVATORY_SPEC = {
  id: 'ridge-observatory',
  x: 2440,
  y: getTerrainHeight(2440, -2470),
  z: -2470,
  radius: 11,
  height: 21,
} as const;

export const SKI_RESORT_SPEC = {
  base: { x: 580, y: getTerrainHeight(580, 180), z: 180 },
  summit: { x: 1100, y: getTerrainHeight(1100, 320), z: 320 },
  towers: [
    { x: 700, y: getTerrainHeight(700, 220), z: 220, height: 18 },
    { x: 820, y: getTerrainHeight(820, 260), z: 260, height: 20 },
    { x: 960, y: getTerrainHeight(960, 290), z: 290, height: 18 },
  ] as const,
} as const;

export const GONDOLA_CABIN_COUNT = 8;
export const GONDOLA_ANCHORS: readonly (readonly [number, number, number])[] = [
  [SKI_RESORT_SPEC.base.x, SKI_RESORT_SPEC.base.y + 8.5, SKI_RESORT_SPEC.base.z],
  [
    SKI_RESORT_SPEC.towers[0].x,
    SKI_RESORT_SPEC.towers[0].y + SKI_RESORT_SPEC.towers[0].height,
    SKI_RESORT_SPEC.towers[0].z,
  ],
  [
    SKI_RESORT_SPEC.towers[1].x,
    SKI_RESORT_SPEC.towers[1].height + SKI_RESORT_SPEC.towers[1].y,
    SKI_RESORT_SPEC.towers[1].z,
  ],
  [
    SKI_RESORT_SPEC.towers[2].x,
    SKI_RESORT_SPEC.towers[2].y + SKI_RESORT_SPEC.towers[2].height,
    SKI_RESORT_SPEC.towers[2].z,
  ],
  [SKI_RESORT_SPEC.summit.x, SKI_RESORT_SPEC.summit.y + 8.5, SKI_RESORT_SPEC.summit.z],
];

const GONDOLA_HEADING_RAD = Math.atan2(
  SKI_RESORT_SPEC.summit.x - SKI_RESORT_SPEC.base.x,
  SKI_RESORT_SPEC.summit.z - SKI_RESORT_SPEC.base.z,
);

/** Evaluates gondola cabin world pose along the twin haul cables without allocating. */
export function getGondolaCabinPose(
  index: number,
  elapsedSec: number,
  out: { x: number; y: number; z: number; headingRad: number },
): void {
  const halfCount = GONDOLA_CABIN_COUNT / 2;
  const ascending = index < halfCount;
  const slot = index % halfCount;
  const cycleFrac = (((elapsedSec * 0.045 + slot / halfCount) % 1) + 1) % 1;
  const pathT = ascending ? cycleFrac : 1 - cycleFrac;
  const segCount = GONDOLA_ANCHORS.length - 1;
  const scaled = pathT * segCount;
  const sIdx = Math.min(segCount - 1, Math.floor(scaled));
  const f = scaled - sIdx;
  const [ax, ay, az] = GONDOLA_ANCHORS[sIdx];
  const [bx, by, bz] = GONDOLA_ANCHORS[sIdx + 1];
  const latSide = ascending ? -3.4 : 3.4;
  const perpX = Math.cos(GONDOLA_HEADING_RAD) * latSide;
  const perpZ = -Math.sin(GONDOLA_HEADING_RAD) * latSide;
  out.x = lerp(ax, bx, f) + perpX;
  out.y = lerp(ay, by, f) - 2.6;
  out.z = lerp(az, bz, f) + perpZ;
  out.headingRad = ascending ? GONDOLA_HEADING_RAD : GONDOLA_HEADING_RAD + Math.PI;
}

export const OFFSHORE_RIG_SPEC = {
  id: 'deepwater-rig-alpha',
  cx: -2050,
  cz: 650,
  deckW: 48,
  deckD: 38,
  deckY: 22,
  derrickTopY: 58,
  helipadX: -2024,
  helipadY: 26,
  helipadZ: 650,
  helipadRadiusM: 15,
  flareX: -2088,
  flareY: 40,
  flareZ: 632,
} as const;

export const CHANNEL_BUOYS: readonly { readonly x: number; readonly z: number; readonly side: 'port' | 'starboard' }[] =
  [
    // South Bay & Container Port entrance channel
    { x: -80, z: 1920, side: 'port' },
    { x: 160, z: 1920, side: 'starboard' },
    { x: 350, z: 1890, side: 'port' },
    { x: 520, z: 1890, side: 'starboard' },
    { x: 350, z: 2080, side: 'port' },
    { x: 520, z: 2080, side: 'starboard' },
    // East Strait shipping lane under Suspension Bridge & Cove approach
    { x: 1830, z: -820, side: 'port' },
    { x: 1980, z: -920, side: 'starboard' },
    { x: 1860, z: -640, side: 'port' },
    { x: 2040, z: -740, side: 'starboard' },
    { x: 1890, z: -460, side: 'port' },
    { x: 2070, z: -560, side: 'starboard' },
    { x: 1620, z: -980, side: 'port' },
    { x: 1760, z: -960, side: 'starboard' },
  ];

interface OuterOutpostHouseSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly kind: 'cottage' | 'warehouse' | 'pier' | 'boat';
}

interface OuterOutpostCluster {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly cx: number;
  readonly cz: number;
  readonly elevationM: number;
  readonly summary: string;
  readonly tip: string;
  readonly lighthouse?: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly height: number;
    readonly radius: number;
  };
  readonly beaconMast?: { readonly x: number; readonly y: number; readonly z: number; readonly height: number };
  readonly structures: readonly OuterOutpostHouseSpec[];
}

export const OUTER_OUTPOSTS: readonly OuterOutpostCluster[] = (() => {
  const buildCluster = (
    id: string,
    name: string,
    shortLabel: string,
    cx: number,
    cz: number,
    summary: string,
    tip: string,
    items: readonly [number, number, number, OuterOutpostHouseSpec['kind']][],
    extras?: {
      lighthouse?: readonly [number, number, number, number];
      beaconMast?: readonly [number, number, number];
    },
  ): OuterOutpostCluster => {
    const structures = items.map(([dx, dz, rotY, kind]) => {
      const x = cx + dx;
      const z = cz + dz;
      const g = getTerrainHeight(x, z);
      const y = kind === 'boat' ? 0 : kind === 'pier' ? Math.max(0.8, g) : Math.max(1.8, g);
      return { x, y, z, rotY, kind };
    });
    const lh = extras?.lighthouse
      ? {
          x: cx + extras.lighthouse[0],
          y: Math.max(1.5, getTerrainHeight(cx + extras.lighthouse[0], cz + extras.lighthouse[1])),
          z: cz + extras.lighthouse[1],
          height: extras.lighthouse[2],
          radius: extras.lighthouse[3],
        }
      : undefined;
    const bm = extras?.beaconMast
      ? {
          x: cx + extras.beaconMast[0],
          y: Math.max(1.5, getTerrainHeight(cx + extras.beaconMast[0], cz + extras.beaconMast[1])),
          z: cz + extras.beaconMast[1],
          height: extras.beaconMast[2],
        }
      : undefined;
    return {
      id,
      name,
      shortLabel,
      cx,
      cz,
      elevationM: Math.max(0, Math.round(getTerrainHeight(cx, cz))),
      summary,
      tip,
      lighthouse: lh,
      beaconMast: bm,
      structures,
    };
  };

  return [
    buildCluster(
      'outpost-northwind',
      'Northwind Cove',
      'NORTHWIND',
      -2700,
      -2450,
      'Sheltered outer NW fjord fishing hamlet with timber docks, moored skiffs, and coastal warning mast.',
      'Scenic waypoint en route to the NW Bermuda anomaly or CVN-71 patrol lane.',
      [
        [-22, -16, 0.25, 'cottage'],
        [8, -12, -0.15, 'cottage'],
        [34, -8, 0.4, 'cottage'],
        [-34, 6, 0.1, 'warehouse'],
        [18, 12, -0.3, 'cottage'],
        [0, 56, 0.05, 'pier'],
        [-14, 72, 0.2, 'boat'],
        [15, 76, -0.25, 'boat'],
      ],
      { beaconMast: [44, -22, 18] },
    ),
    buildCluster(
      'outpost-cascade',
      'Cascade Cay',
      'CASCADE',
      3050,
      -3700,
      'Far NE archipelago reef station anchored by an automated 32 m rotating coastal lighthouse.',
      'Useful visual turnpoint northeast of Ridge Strip in low fog.',
      [
        [12, -18, 0.3, 'cottage'],
        [24, 14, -0.2, 'cottage'],
        [-12, 24, 0.45, 'warehouse'],
        [-4, -36, -0.1, 'cottage'],
        [-52, 4, 1.48, 'pier'],
        [-68, 16, 0.9, 'boat'],
      ],
      { lighthouse: [38, 6, 32, 5.2] },
    ),
    buildCluster(
      'outpost-ember',
      'Ember Point',
      'EMBER PT',
      4300,
      3550,
      'Volcanology monitoring outpost perched along the outer SE archipelago cove overlooking Mt. Pyre.',
      'Spot Beaver Float or C172 along the calm cove shoreline before approaching Mt. Pyre.',
      [
        [-20, 18, 0.15, 'cottage'],
        [14, 22, -0.25, 'cottage'],
        [36, 8, 0.35, 'warehouse'],
        [-6, 40, 0.08, 'cottage'],
        [4, -52, 0.02, 'pier'],
        [-12, -66, 0.4, 'boat'],
      ],
      { beaconMast: [-36, 26, 15] },
    ),
    buildCluster(
      'outpost-driftwood',
      'Driftwood Bay',
      'DRIFTWOOD',
      -2950,
      4050,
      'Remote SW archipelago timber camp along the approach toward Area 52 and the Blimp Hangar.',
      'Low-altitude bush landmark between Valley South Bay and the far SW islands.',
      [
        [-26, 16, -0.2, 'cottage'],
        [6, 20, 0.3, 'cottage'],
        [32, 12, -0.1, 'cottage'],
        [-12, 38, 0.42, 'warehouse'],
        [24, 34, 0.12, 'cottage'],
        [2, -54, 0.04, 'pier'],
        [16, -68, -0.35, 'boat'],
        [-14, -64, 0.25, 'boat'],
      ],
    ),
  ];
})();

export interface ElevatedHelipadSpec {
  readonly id: 'offshore-rig' | 'skyline-tower';
  readonly label: string;
  readonly detail: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radiusM: number;
  readonly crashReason: string;
}

const BAYVIEW_TOWER = CITY_BUILDINGS[0];

export const ELEVATED_HELIPADS: readonly ElevatedHelipadSpec[] = [
  {
    id: 'offshore-rig',
    label: 'DEEPWATER RIG ALPHA',
    detail: 'RIG HELIPAD',
    x: OFFSHORE_RIG_SPEC.helipadX,
    y: OFFSHORE_RIG_SPEC.helipadY,
    z: OFFSHORE_RIG_SPEC.helipadZ,
    radiusM: OFFSHORE_RIG_SPEC.helipadRadiusM,
    crashReason: 'CRASHED INTO OFFSHORE RIG',
  },
  {
    id: 'skyline-tower',
    label: 'BAYVIEW TOWER',
    detail: 'ROOFTOP PAD',
    x: BAYVIEW_TOWER.x,
    y: BAYVIEW_TOWER.y + BAYVIEW_TOWER.height + 0.6,
    z: BAYVIEW_TOWER.z,
    radiusM: 13,
    crashReason: 'CRASHED INTO BAYVIEW TOWER',
  },
];

/** Returns an elevated helipad directly under (x, z) if aircraft altitude is above deck clearance. */
export function sampleElevatedHelipadAt(
  x: number,
  z: number,
  aircraftY: number,
  gearHeight = 0,
): ElevatedHelipadSpec | null {
  for (const pad of ELEVATED_HELIPADS) {
    const dx = x - pad.x;
    const dz = z - pad.z;
    if (dx * dx + dz * dz <= pad.radiusM * pad.radiusM && aircraftY - gearHeight >= pad.y - 0.8) {
      return pad;
    }
  }
  return null;
}

interface CivBox {
  readonly reason: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

interface CivRegion {
  readonly cx: number;
  readonly cz: number;
  readonly radiusM: number;
  readonly boxes: readonly CivBox[];
}

const CIV_REGIONS: readonly CivRegion[] = (() => {
  const southBayBoxes: CivBox[] = [];
  for (const b of CITY_BUILDINGS) {
    if (!b.collidable || b.cluster === 'east-cove') continue;
    const cosR = Math.abs(Math.cos(b.rotY));
    const sinR = Math.abs(Math.sin(b.rotY));
    const hw = (b.width * cosR + b.depth * sinR) * 0.5;
    const hd = (b.depth * cosR + b.width * sinR) * 0.5;
    // Cap Bayview Tower collision below its landable rooftop pad so clean roof landings succeed
    const topY = b.isHelipadTower ? b.y + b.height - 0.45 : b.y + b.height;
    southBayBoxes.push({
      reason: b.isHelipadTower ? 'CRASHED INTO BAYVIEW TOWER' : 'CRASHED INTO DOWNTOWN BUILDING',
      minX: b.x - hw,
      maxX: b.x + hw,
      minY: b.y - 2,
      maxY: topY,
      minZ: b.z - hd,
      maxZ: b.z + hd,
    });
  }
  for (const c of PORT_CRANES) {
    southBayBoxes.push({
      reason: 'CRASHED INTO PORT CRANE',
      minX: c.x - 6,
      maxX: c.x + 6,
      minY: CONTAINER_PORT_SPEC.deckY - 2,
      maxY: CONTAINER_PORT_SPEC.deckY + c.height,
      minZ: c.z - 12,
      maxZ: c.z + 24,
    });
  }
  southBayBoxes.push({
    reason: 'CRASHED INTO PORT STACK',
    minX: CONTAINER_PORT_SPEC.stackX - 3,
    maxX: CONTAINER_PORT_SPEC.stackX + 3,
    minY: CONTAINER_PORT_SPEC.deckY - 2,
    maxY: CONTAINER_PORT_SPEC.stackTopY,
    minZ: CONTAINER_PORT_SPEC.stackZ - 3,
    maxZ: CONTAINER_PORT_SPEC.stackZ + 3,
  });

  const eastCoveBoxes: CivBox[] = CITY_BUILDINGS.filter((b) => b.collidable && b.cluster === 'east-cove').map((b) => ({
    reason: 'CRASHED INTO HARBOR INN',
    minX: b.x - b.width * 0.5,
    maxX: b.x + b.width * 0.5,
    minY: b.y - 2,
    maxY: b.y + b.height,
    minZ: b.z - b.depth * 0.5,
    maxZ: b.z + b.depth * 0.5,
  }));

  const obsBoxes: CivBox[] = [
    {
      reason: 'CRASHED INTO OBSERVATORY',
      minX: OBSERVATORY_SPEC.x - OBSERVATORY_SPEC.radius,
      maxX: OBSERVATORY_SPEC.x + OBSERVATORY_SPEC.radius,
      minY: OBSERVATORY_SPEC.y - 2,
      maxY: OBSERVATORY_SPEC.y + OBSERVATORY_SPEC.height,
      minZ: OBSERVATORY_SPEC.z - OBSERVATORY_SPEC.radius,
      maxZ: OBSERVATORY_SPEC.z + OBSERVATORY_SPEC.radius,
    },
  ];

  const skiBoxes: CivBox[] = SKI_RESORT_SPEC.towers.map((t) => ({
    reason: 'CRASHED INTO GONDOLA TOWER',
    minX: t.x - 2.6,
    maxX: t.x + 2.6,
    minY: t.y - 2,
    maxY: t.y + t.height + 1.5,
    minZ: t.z - 4.5,
    maxZ: t.z + 4.5,
  }));

  const rigBoxes: CivBox[] = [
    {
      reason: 'CRASHED INTO OFFSHORE RIG',
      minX: OFFSHORE_RIG_SPEC.cx - OFFSHORE_RIG_SPEC.deckW * 0.5,
      maxX: OFFSHORE_RIG_SPEC.cx + OFFSHORE_RIG_SPEC.deckW * 0.5,
      minY: -4,
      maxY: OFFSHORE_RIG_SPEC.deckY,
      minZ: OFFSHORE_RIG_SPEC.cz - OFFSHORE_RIG_SPEC.deckD * 0.5,
      maxZ: OFFSHORE_RIG_SPEC.cz + OFFSHORE_RIG_SPEC.deckD * 0.5,
    },
    {
      reason: 'CRASHED INTO RIG QUARTERS',
      minX: OFFSHORE_RIG_SPEC.cx - 18,
      maxX: OFFSHORE_RIG_SPEC.cx - 4,
      minY: OFFSHORE_RIG_SPEC.deckY,
      maxY: OFFSHORE_RIG_SPEC.deckY + 11,
      minZ: OFFSHORE_RIG_SPEC.cz - 13,
      maxZ: OFFSHORE_RIG_SPEC.cz + 13,
    },
    {
      reason: 'CRASHED INTO RIG DERRICK',
      minX: OFFSHORE_RIG_SPEC.cx + 1,
      maxX: OFFSHORE_RIG_SPEC.cx + 9,
      minY: OFFSHORE_RIG_SPEC.deckY,
      maxY: OFFSHORE_RIG_SPEC.derrickTopY,
      minZ: OFFSHORE_RIG_SPEC.cz - 4.2,
      maxZ: OFFSHORE_RIG_SPEC.cz + 4.2,
    },
  ];

  const pylonBoxes: CivBox[] = POWER_PYLONS.map((p) => ({
    reason: 'CRASHED INTO POWER PYLON',
    minX: p.x - 4.2,
    maxX: p.x + 4.2,
    minY: p.y - 2,
    maxY: p.y + p.height,
    minZ: p.z - 4.2,
    maxZ: p.z + 4.2,
  }));

  const outerRegions: CivRegion[] = [];
  for (const c of OUTER_OUTPOSTS) {
    const boxes: CivBox[] = [];
    if (c.lighthouse) {
      const lh = c.lighthouse;
      boxes.push({
        reason: 'CRASHED INTO OUTER LIGHTHOUSE',
        minX: lh.x - lh.radius,
        maxX: lh.x + lh.radius,
        minY: lh.y - 2,
        maxY: lh.y + lh.height,
        minZ: lh.z - lh.radius,
        maxZ: lh.z + lh.radius,
      });
    }
    if (c.beaconMast) {
      const bm = c.beaconMast;
      boxes.push({
        reason: 'CRASHED INTO BEACON MAST',
        minX: bm.x - 2.2,
        maxX: bm.x + 2.2,
        minY: bm.y - 2,
        maxY: bm.y + bm.height,
        minZ: bm.z - 2.2,
        maxZ: bm.z + 2.2,
      });
    }
    if (boxes.length > 0) outerRegions.push({ cx: c.cx, cz: c.cz, radiusM: 120, boxes });
  }

  return [
    { cx: 60, cz: 1510, radiusM: 520, boxes: southBayBoxes },
    { cx: 1765, cz: -1385, radiusM: 80, boxes: eastCoveBoxes },
    { cx: OBSERVATORY_SPEC.x, cz: OBSERVATORY_SPEC.z, radiusM: 40, boxes: obsBoxes },
    { cx: 830, cz: 255, radiusM: 220, boxes: skiBoxes },
    { cx: OFFSHORE_RIG_SPEC.cx, cz: OFFSHORE_RIG_SPEC.cz, radiusM: 80, boxes: rigBoxes },
    { cx: -350, cz: -1250, radiusM: 1100, boxes: pylonBoxes.slice(0, 6) },
    { cx: 485, cz: 860, radiusM: 820, boxes: pylonBoxes.slice(6) },
    ...outerRegions,
  ];
})();

export const CIVILIZATION_MAX_Y = (() => {
  let maxY = HYDRO_DAM_SPEC.crestY + 1.5;
  for (const reg of CIV_REGIONS) {
    for (const box of reg.boxes) {
      if (box.maxY > maxY) maxY = box.maxY;
    }
  }
  return Math.ceil(maxY) + 4;
})();

/** Tests world segment (a -> b) against solid civilization towers, cranes, dam, pylons, rig, and outer lighthouses. */
export function getCivilizationCollision(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  opts: { padXZ: number; padY: number; gearHeight: number },
): { reason: string; hitY: number; t: number } | null {
  if (Math.min(ay, by) - opts.gearHeight - opts.padY > CIVILIZATION_MAX_Y) return null;
  const midX = (ax + bx) * 0.5;
  const midZ = (az + bz) * 0.5;
  const halfSegXZ = Math.hypot(bx - ax, bz - az) * 0.5;
  let bestT = Infinity;
  let bestReason = '';

  // Hydro Dam rotated box check in dam-local coordinates matching civilizationVisuals
  if (Math.hypot(midX - HYDRO_DAM_SPEC.cx, midZ - HYDRO_DAM_SPEC.cz) <= 68 + halfSegXZ) {
    const adx = ax - HYDRO_DAM_SPEC.cx;
    const adz = az - HYDRO_DAM_SPEC.cz;
    const bdx = bx - HYDRO_DAM_SPEC.cx;
    const bdz = bz - HYDRO_DAM_SPEC.cz;
    const alx = adx * HYDRO_DAM_SPEC.cosH - adz * HYDRO_DAM_SPEC.sinH;
    const alz = adx * HYDRO_DAM_SPEC.sinH + adz * HYDRO_DAM_SPEC.cosH;
    const blx = bdx * HYDRO_DAM_SPEC.cosH - bdz * HYDRO_DAM_SPEC.sinH;
    const blz = bdx * HYDRO_DAM_SPEC.sinH + bdz * HYDRO_DAM_SPEC.cosH;
    const damT = segmentIntersectsBox(
      alx,
      ay,
      alz,
      blx,
      by,
      blz,
      -HYDRO_DAM_SPEC.width * 0.5 - opts.padXZ,
      HYDRO_DAM_SPEC.width * 0.5 + opts.padXZ,
      HYDRO_DAM_SPEC.baseY - 4 - opts.padY,
      HYDRO_DAM_SPEC.crestY + 1.5 + opts.gearHeight + opts.padY,
      -HYDRO_DAM_SPEC.thickness * 0.5 - opts.padXZ,
      HYDRO_DAM_SPEC.thickness * 0.5 + opts.padXZ,
    );
    if (damT !== null && damT < bestT) {
      bestT = damT;
      bestReason = 'CRASHED INTO HYDRO DAM';
    }
  }

  for (const reg of CIV_REGIONS) {
    if (Math.hypot(midX - reg.cx, midZ - reg.cz) > reg.radiusM + halfSegXZ) continue;
    for (const box of reg.boxes) {
      const t = segmentIntersectsBox(
        ax,
        ay,
        az,
        bx,
        by,
        bz,
        box.minX - opts.padXZ,
        box.maxX + opts.padXZ,
        box.minY - opts.padY,
        box.maxY + opts.gearHeight + opts.padY,
        box.minZ - opts.padXZ,
        box.maxZ + opts.padXZ,
      );
      if (t !== null && t < bestT) {
        bestT = t;
        bestReason = box.reason;
      }
    }
  }

  if (!bestReason) return null;
  return { reason: bestReason, hitY: ay + (by - ay) * bestT, t: bestT };
}

/** Startup-only check keeping procedural forests clear of cities, port, farms, rail, dam, ski slopes, and outposts. */
export function isNearCivilizationStructure(x: number, z: number): boolean {
  for (const b of CITY_BUILDINGS) {
    if (Math.abs(x - b.x) < b.width * 0.5 + 14 && Math.abs(z - b.z) < b.depth * 0.5 + 14) return true;
  }
  if (
    Math.abs(x - CONTAINER_PORT_SPEC.cx) < CONTAINER_PORT_SPEC.width * 0.5 + 22 &&
    Math.abs(z - CONTAINER_PORT_SPEC.cz) < CONTAINER_PORT_SPEC.depth * 0.5 + 26
  ) {
    return true;
  }
  for (const f of FARM_SPECS) {
    if (Math.hypot(x - f.x, z - f.z) < 88) return true;
  }
  for (let i = 0; i < RAIL_LINE.points.length - 1; i++) {
    const [ax, az] = RAIL_LINE.points[i];
    const [bx, bz] = RAIL_LINE.points[i + 1];
    if (distPointToSegmentSq(x, 0, z, ax, 0, az, bx, 0, bz) < 100) return true;
  }
  if (Math.hypot(x - HYDRO_DAM_SPEC.cx, z - HYDRO_DAM_SPEC.cz) < 60) return true;
  if (Math.hypot(x - OBSERVATORY_SPEC.x, z - OBSERVATORY_SPEC.z) < 32) return true;
  if (
    distPointToSegmentSq(
      x,
      0,
      z,
      SKI_RESORT_SPEC.base.x,
      0,
      SKI_RESORT_SPEC.base.z,
      SKI_RESORT_SPEC.summit.x,
      0,
      SKI_RESORT_SPEC.summit.z,
    ) < 784
  ) {
    return true;
  }
  for (const p of POWER_PYLONS) {
    if (Math.hypot(x - p.x, z - p.z) < 16) return true;
  }
  for (const o of OUTER_OUTPOSTS) {
    if (Math.hypot(x - o.cx, z - o.cz) < 72) return true;
  }
  return false;
}
