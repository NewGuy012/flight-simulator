import { Vector3 } from 'three';
import { clamp, segmentIntersectsBox } from './math';
import type { FlightState } from './physics';
import { awardCustomStunt, type StuntEvent, type StuntTracker } from './stunts';
import { AIRFIELDS, getTerrainHeight, getTowerPosition } from './terrain';
import { BERMUDA_CENTER } from './weather';

interface HarborHouseSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly kind: 'cottage' | 'pier';
}

export const BRIDGE_SPEC = (() => {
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
    deckWidth: 16,
    towerAlong: 225,
    towerTopY: 122,
    carCount: 10,
  } as const;
})();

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
  const rawSpots: readonly [number, number, number, 'cottage' | 'pier'][] = [
    [-390, 1495, 0.25, 'cottage'],
    [-345, 1480, -0.1, 'cottage'],
    [-255, 1515, 0.4, 'cottage'],
    [-205, 1495, -0.35, 'cottage'],
    [-195, 1776, 0.1, 'pier'],
    [95, 1495, -0.2, 'cottage'],
    [145, 1505, 0.3, 'cottage'],
    [210, 1465, -0.45, 'cottage'],
    [290, 1770, 0.15, 'pier'],
    [1755, -1455, 0.6, 'cottage'],
    [1795, -1430, 0.35, 'cottage'],
    [1830, -1405, -0.25, 'cottage'],
    [1625, -1095, 0.8, 'pier'],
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
    minZ: -BRIDGE_SPEC.length * 0.5,
    maxZ: BRIDGE_SPEC.length * 0.5,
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

const LANDMARK_MAX_Y =
  Math.ceil(
    Math.max(
      BRIDGE_SPEC.towerTopY,
      SEA_ARCH_SPEC.crownTopY,
      LIGHTHOUSE_SPEC.baseY + LIGHTHOUSE_SPEC.height,
      BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height + 4,
    ),
  ) + 4;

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
  let bestT = Infinity;
  let bestReason = '';

  const testBoxes = (
    boxes: readonly LandmarkCollisionBox[],
    lax: number,
    lay: number,
    laz: number,
    lbx: number,
    lby: number,
    lbz: number,
  ) => {
    for (const box of boxes) {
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
      if (t !== null && t < bestT) {
        bestT = t;
        bestReason = box.reason;
      }
    }
  };

  // Bridge broad-phase
  if (Math.hypot(midX - BRIDGE_SPEC.midX, midZ - BRIDGE_SPEC.midZ) <= BRIDGE_SPEC.length * 0.56 + halfSegXZ) {
    const dxA = ax - BRIDGE_SPEC.midX;
    const dzA = az - BRIDGE_SPEC.midZ;
    const dxB = bx - BRIDGE_SPEC.midX;
    const dzB = bz - BRIDGE_SPEC.midZ;
    testBoxes(
      BRIDGE_BOXES,
      dxA * BRIDGE_SPEC.normX + dzA * BRIDGE_SPEC.normZ,
      ay,
      dxA * BRIDGE_SPEC.dirX + dzA * BRIDGE_SPEC.dirZ,
      dxB * BRIDGE_SPEC.normX + dzB * BRIDGE_SPEC.normZ,
      by,
      dxB * BRIDGE_SPEC.dirX + dzB * BRIDGE_SPEC.dirZ,
    );
  }

  // Sea Arch broad-phase
  if (Math.hypot(midX - SEA_ARCH_SPEC.cx, midZ - SEA_ARCH_SPEC.cz) <= 65 + halfSegXZ) {
    const dxA = ax - SEA_ARCH_SPEC.cx;
    const dzA = az - SEA_ARCH_SPEC.cz;
    const dxB = bx - SEA_ARCH_SPEC.cx;
    const dzB = bz - SEA_ARCH_SPEC.cz;
    testBoxes(
      SEA_ARCH_BOXES,
      dxA * SEA_ARCH_SPEC.cosH - dzA * SEA_ARCH_SPEC.sinH,
      ay,
      dxA * SEA_ARCH_SPEC.sinH + dzA * SEA_ARCH_SPEC.cosH,
      dxB * SEA_ARCH_SPEC.cosH - dzB * SEA_ARCH_SPEC.sinH,
      by,
      dxB * SEA_ARCH_SPEC.sinH + dzB * SEA_ARCH_SPEC.cosH,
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
    if (t !== null && t < bestT) {
      bestT = t;
      bestReason = 'CRASHED INTO LIGHTHOUSE';
    }
  }

  // Outer SW Blimp Hangar
  if (Math.hypot(midX - BLIMP_HANGAR_SPEC.cx, midZ - BLIMP_HANGAR_SPEC.cz) <= 75 + halfSegXZ) {
    testBoxes(
      BLIMP_BOXES,
      ax - BLIMP_HANGAR_SPEC.cx,
      ay,
      az - BLIMP_HANGAR_SPEC.cz,
      bx - BLIMP_HANGAR_SPEC.cx,
      by,
      bz - BLIMP_HANGAR_SPEC.cz,
    );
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
  const [twrX, , twrZ] = getTowerPosition(AIRFIELDS[0]);
  const distToTower = Math.hypot(px - twrX, pz - twrZ);
  if (opts.squawkCode === '7600' && distToTower <= 3200 && !state.crashed) {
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
      awardCustomStunt(opts.stunts, 'bridge-thread', 'NEEDLE THREAD', 'STRAIT BRIDGE', 350, 12, opts.stuntEvents);
    }
  }

  // Coastal Sea Arch thread
  if (Math.hypot(px - SEA_ARCH_SPEC.cx, pz - SEA_ARCH_SPEC.cz) <= 45) {
    const dx = px - SEA_ARCH_SPEC.cx;
    const dz = pz - SEA_ARCH_SPEC.cz;
    const lx = Math.abs(dx * SEA_ARCH_SPEC.cosH - dz * SEA_ARCH_SPEC.sinH);
    const lz = Math.abs(dx * SEA_ARCH_SPEC.sinH + dz * SEA_ARCH_SPEC.cosH);
    if (lx <= SEA_ARCH_SPEC.clearWidth * 0.44 && lz <= SEA_ARCH_SPEC.depth * 0.6 && py >= 2.5 && py <= SEA_ARCH_SPEC.clearHeight - 2) {
      awardCustomStunt(opts.stunts, 'arch-thread', 'ARCH RUNNER', 'SEA ARCH', 400, 12, opts.stuntEvents);
    }
  }

  // Open-ended Outer SW Blimp Hangar fly-through
  if (
    Math.abs(px - BLIMP_HANGAR_SPEC.cx) <= BLIMP_HANGAR_SPEC.width * 0.42 &&
    Math.abs(pz - BLIMP_HANGAR_SPEC.cz) <= BLIMP_HANGAR_SPEC.length * 0.35 &&
    py >= BLIMP_HANGAR_SPEC.floorY + 1.5 &&
    py <= BLIMP_HANGAR_SPEC.floorY + BLIMP_HANGAR_SPEC.height - 2.5
  ) {
    awardCustomStunt(opts.stunts, 'hangar-thread', 'BARNSTORMER', 'BLIMP HANGAR', 400, 15, opts.stuntEvents);
  }
}

export function getBridgeCarPosition(
  index: number,
  elapsedSec: number,
  out: { x: number; y: number; z: number; fwdSign: number },
): void {
  const lane = index % 2 === 0 ? 1 : -1;
  const speedMps = 22 + (index % 3) * 4;
  const span = BRIDGE_SPEC.length - 40;
  const raw = ((elapsedSec * speedMps + index * 88) % span) / span;
  const along = (lane > 0 ? raw - 0.5 : 0.5 - raw) * span;
  const lat = lane * 3.2;
  out.x = BRIDGE_SPEC.midX + BRIDGE_SPEC.dirX * along + BRIDGE_SPEC.normX * lat;
  out.y = BRIDGE_SPEC.deckY + 0.8;
  out.z = BRIDGE_SPEC.midZ + BRIDGE_SPEC.dirZ * along + BRIDGE_SPEC.normZ * lat;
  out.fwdSign = lane;
}

export function computeLiveSolarPhase(simSec: number, offsetPhase = 0): number {
  const CYCLE_SEC = 480;
  return clamp(((simSec / CYCLE_SEC + offsetPhase) % 1 + 1) % 1, 0, 1);
}
