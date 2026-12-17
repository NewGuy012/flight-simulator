import { Vector3 } from 'three';
import { clamp, MPS_TO_KNOTS, normalizeDeg, projectHeadingCoords, RAD2DEG, segmentIntersectsBox } from './math';
import type { AirfieldDef } from './terrain';

export const CARRIER_ID = 'CVN';
export const CARRIER_TARGET_ID = 'cvn-71';
export const CARRIER_LENGTH = 260;
export const CARRIER_WIDTH = 48;
export const CARRIER_DECK_Y = 18;
export const CARRIER_WIRES_ALONG = [-86, -72, -58, -44] as const;
const CARRIER_MAX_HP = 3;
export const CARRIER_RESPAWN_SEC = 20;
const CARRIER_ALERT_SEC = 45;
export const CARRIER_INITIAL_PHASE = 1.35;

interface CarrierHitboxCollision {
  readonly hitX: number;
  readonly hitY: number;
  readonly hitZ: number;
}

export interface CarrierState {
  readonly position: Vector3; // Hull waterline center (y = 0)
  readonly velocity: Vector3; // Deck world velocity (m/s)
  headingRad: number; // 0 = North (-Z), pi/2 = East (+X)
  headingDeg: number;
  phase: number;
  radarAngle: number;
  hp: number;
  readonly maxHp: number;
  sunk: boolean;
  sinkProgress: number;
  respawnTimer: number;
  alertTimer: number;
  samCooldown: number;
  ciwsCooldown: number;
  ciwsTargetId: string | null;
  ciwsTrackSec: number;
  ciwsAimYaw: number;
  ciwsAimPitch: number;
  ciwsFiring: boolean;
  readonly centerX: number;
  readonly centerZ: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly angularSpeed: number;
}

interface MeatballView {
  readonly visible: boolean;
  readonly errorNorm: number; // -1 (low/red) .. 0 (on 3.5 deg slope) .. +1 (high)
}

type MutableAirfieldDef = { -readonly [K in keyof AirfieldDef]: AirfieldDef[K] };

function syncCarrierKinematics(c: CarrierState): void {
  const cosP = Math.cos(c.phase);
  const sinP = Math.sin(c.phase);
  const vx = -c.radiusX * c.angularSpeed * sinP;
  const vz = c.radiusZ * c.angularSpeed * cosP;

  c.position.set(c.centerX + c.radiusX * cosP, 0, c.centerZ + c.radiusZ * sinP);
  c.velocity.set(vx, 0, vz);
  c.headingRad = Math.atan2(vx, -vz);
  c.headingDeg = normalizeDeg(c.headingRad * RAD2DEG);
}

function clearCarrierDefenseState(carrier: CarrierState): void {
  carrier.alertTimer = 0;
  carrier.samCooldown = 0;
  carrier.ciwsCooldown = 0;
  carrier.ciwsTargetId = null;
  carrier.ciwsTrackSec = 0;
  carrier.ciwsAimYaw = 0;
  carrier.ciwsAimPitch = 0;
  carrier.ciwsFiring = false;
}

export function createCarrierState(): CarrierState {
  const c: CarrierState = {
    position: new Vector3(),
    velocity: new Vector3(),
    headingRad: 0,
    headingDeg: 0,
    phase: CARRIER_INITIAL_PHASE,
    radarAngle: 0,
    hp: CARRIER_MAX_HP,
    maxHp: CARRIER_MAX_HP,
    sunk: false,
    sinkProgress: 0,
    respawnTimer: 0,
    alertTimer: 0,
    samCooldown: 0,
    ciwsCooldown: 0,
    ciwsTargetId: null,
    ciwsTrackSec: 0,
    ciwsAimYaw: 0,
    ciwsAimPitch: 0,
    ciwsFiring: false,
    centerX: 0,
    centerZ: -2700,
    radiusX: 900,
    radiusZ: 450,
    angularSpeed: 0.018,
  };
  syncCarrierKinematics(c);
  return c;
}

export function resetCarrier(carrier: CarrierState): void {
  carrier.phase = CARRIER_INITIAL_PHASE;
  carrier.radarAngle = 0;
  carrier.hp = carrier.maxHp;
  carrier.sunk = false;
  carrier.sinkProgress = 0;
  carrier.respawnTimer = 0;
  clearCarrierDefenseState(carrier);
  syncCarrierKinematics(carrier);
}

export function stepCarrier(carrier: CarrierState, dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  carrier.phase += carrier.angularSpeed * dt;
  if (carrier.sunk) {
    carrier.sinkProgress = Math.min(1, carrier.sinkProgress + dt * 0.35);
    carrier.respawnTimer -= dt;
    if (carrier.respawnTimer <= 0) {
      carrier.sunk = false;
      carrier.hp = carrier.maxHp;
      carrier.sinkProgress = 0;
      carrier.respawnTimer = 0;
      clearCarrierDefenseState(carrier);
    }
  } else {
    carrier.radarAngle += 1.8 * dt;
  }
  syncCarrierKinematics(carrier);
}

export function provokeCarrier(carrier: CarrierState, durationSec = CARRIER_ALERT_SEC): void {
  if (carrier.sunk) return;
  if (carrier.alertTimer <= 0 && carrier.samCooldown <= 0) {
    carrier.samCooldown = 0.85;
  }
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : CARRIER_ALERT_SEC;
  carrier.alertTimer = Math.max(carrier.alertTimer, safeDur);
}

export function damageCarrier(carrier: CarrierState, amount = 1): { sunkNow: boolean } {
  if (carrier.sunk) return { sunkNow: false };
  const dmg = Number.isFinite(amount) ? Math.max(1, amount) : 1;
  carrier.hp = Math.max(0, carrier.hp - dmg);
  if (carrier.hp <= 0) {
    carrier.sunk = true;
    carrier.sinkProgress = 0;
    carrier.respawnTimer = CARRIER_RESPAWN_SEC;
    clearCarrierDefenseState(carrier);
    return { sunkNow: true };
  }
  provokeCarrier(carrier);
  return { sunkNow: false };
}

/** Tests world segment (a -> b) against CVN-71 island, deck slab, and hull boxes. */
export function getCarrierHitboxCollision(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  carrier: CarrierState,
  opts?: {
    padXZ?: number;
    padY?: number;
    gearHeight?: number;
    includeIsland?: boolean;
    includeDeck?: boolean;
    includeHull?: boolean;
    deckTopMaxY?: number;
  },
): CarrierHitboxCollision | null {
  if (carrier.sunk || !Number.isFinite(ax + ay + az + bx + by + bz)) return null;

  const padXZ = opts?.padXZ ?? 0;
  const padY = opts?.padY ?? 0;
  const gearH = opts?.gearHeight ?? 0;
  const includeIsland = opts?.includeIsland ?? true;
  const includeDeck = opts?.includeDeck ?? true;
  const includeHull = opts?.includeHull ?? true;

  const midDx = (ax + bx) * 0.5 - carrier.position.x;
  const midDz = (az + bz) * 0.5 - carrier.position.z;
  const segHalf = Math.hypot(bx - ax, bz - az) * 0.5;
  if (Math.hypot(midDx, midDz) > CARRIER_LENGTH * 0.6 + padXZ + segHalf) return null;

  const sinH = Math.sin(carrier.headingRad);
  const cosH = Math.cos(carrier.headingRad);
  const aLocal = projectHeadingCoords(ax, az, carrier.position.x, carrier.position.z, sinH, cosH, _carrierLocalA);
  const bLocal = projectHeadingCoords(bx, bz, carrier.position.x, carrier.position.z, sinH, cosH, _carrierLocalB);

  let bestT = Infinity;

  if (includeIsland) {
    let t = segmentIntersectsBox(
      aLocal.along,
      ay,
      aLocal.lateral,
      bLocal.along,
      by,
      bLocal.lateral,
      -30 - padXZ,
      6 + padXZ,
      CARRIER_DECK_Y + (gearH > 0 ? 0.1 : 0) - padY,
      CARRIER_DECK_Y + 16 + gearH + padY,
      14.4 - padXZ,
      24.6 + padXZ,
    );
    if (t !== null && t < bestT) bestT = t;
    // Mast & rotating radar assembly above island
    t = segmentIntersectsBox(
      aLocal.along,
      ay,
      aLocal.lateral,
      bLocal.along,
      by,
      bLocal.lateral,
      -17.2 - padXZ,
      -10.8 + padXZ,
      CARRIER_DECK_Y + 16 - padY,
      CARRIER_DECK_Y + 25.8 + gearH + padY,
      16.3 - padXZ,
      22.7 + padXZ,
    );
    if (t !== null && t < bestT) bestT = t;
  }

  if (includeDeck) {
    const deckMaxY = opts?.deckTopMaxY ?? CARRIER_DECK_Y + padY;
    const t = segmentIntersectsBox(
      aLocal.along,
      ay,
      aLocal.lateral,
      bLocal.along,
      by,
      bLocal.lateral,
      -CARRIER_LENGTH / 2 - padXZ,
      CARRIER_LENGTH / 2 + padXZ,
      CARRIER_DECK_Y - 1.2 - padY,
      deckMaxY,
      -CARRIER_WIDTH / 2 - padXZ,
      CARRIER_WIDTH / 2 + padXZ,
    );
    if (t !== null && t < bestT) bestT = t;
  }

  if (includeHull) {
    const halfHullLen = (CARRIER_LENGTH - 18) / 2;
    const t = segmentIntersectsBox(
      aLocal.along,
      ay,
      aLocal.lateral,
      bLocal.along,
      by,
      bLocal.lateral,
      -halfHullLen - padXZ,
      halfHullLen + padXZ,
      -1,
      CARRIER_DECK_Y - 0.1 + padY,
      -17 - padXZ,
      17 + padXZ,
    );
    if (t !== null && t < bestT) bestT = t;
  }

  if (!Number.isFinite(bestT)) return null;
  return {
    hitX: ax + (bx - ax) * bestT,
    hitY: ay + (by - ay) * bestT,
    hitZ: az + (bz - az) * bestT,
  };
}

export function setCarrierPhase(carrier: CarrierState, phase: number): void {
  if (!Number.isFinite(phase)) return;
  carrier.phase = phase;
  syncCarrierKinematics(carrier);
}

/** Projects world (x, z) into deck coordinates (+along toward bow, +lateral starboard). */
export function getCarrierLocalCoords(
  x: number,
  z: number,
  carrier: CarrierState,
): { along: number; lateral: number } {
  return projectHeadingCoords(
    x,
    z,
    carrier.position.x,
    carrier.position.z,
    Math.sin(carrier.headingRad),
    Math.cos(carrier.headingRad),
  );
}

const _carrierLocalA = { along: 0, lateral: 0 };
const _carrierLocalB = { along: 0, lateral: 0 };
const _deckCheckLocal = { along: 0, lateral: 0 };
const CARRIER_DECK_BROAD_SQ = (CARRIER_LENGTH * 0.55) * (CARRIER_LENGTH * 0.55);
export const CARRIER_CIWS_FWD_LOCAL = { along: 98, y: CARRIER_DECK_Y + 2.4, lateral: -22.5 } as const;
export const CARRIER_CIWS_AFT_LOCAL = { along: -112, y: CARRIER_DECK_Y + 2.4, lateral: 22.5 } as const;
export const CARRIER_SAM_LOCAL = { along: -74, y: CARRIER_DECK_Y + 3.2, lateral: 22.5 } as const;

/** Returns the carrier's instantaneous clockwise yaw angular rate (rad/s). */
export function getCarrierYawRateRad(carrier: CarrierState): number {
  const speedSq = carrier.velocity.x * carrier.velocity.x + carrier.velocity.z * carrier.velocity.z;
  if (speedSq < 1e-8 || carrier.angularSpeed === 0) return 0;
  return (
    (carrier.radiusX * carrier.radiusZ * carrier.angularSpeed * carrier.angularSpeed * carrier.angularSpeed) /
    speedSq
  );
}

/** Computes world-space deck surface velocity (m/s) at (x, z), including carrier yaw rotation. */
export function getCarrierDeckVelocity(
  x: number,
  z: number,
  carrier: CarrierState,
  out: Vector3,
): Vector3 {
  const yawRate = getCarrierYawRateRad(carrier);
  const rx = x - carrier.position.x;
  const rz = z - carrier.position.z;
  return out.set(carrier.velocity.x - rz * yawRate, 0, carrier.velocity.z + rx * yawRate);
}

/** Converts carrier deck-local (along, y, lateral) coords into world coordinates. */
export function carrierLocalToWorld(
  along: number,
  y: number,
  lateral: number,
  carrier: CarrierState,
  out: Vector3,
): Vector3 {
  const sinH = Math.sin(carrier.headingRad);
  const cosH = Math.cos(carrier.headingRad);
  return out.set(
    carrier.position.x + along * sinH + lateral * cosH,
    y,
    carrier.position.z - along * cosH + lateral * sinH,
  );
}

export function isOnCarrierDeck(x: number, z: number, carrier: CarrierState): boolean {
  if (carrier.sunk) return false;
  const dx = x - carrier.position.x;
  const dz = z - carrier.position.z;
  if (dx * dx + dz * dz > CARRIER_DECK_BROAD_SQ) return false;
  projectHeadingCoords(
    x,
    z,
    carrier.position.x,
    carrier.position.z,
    Math.sin(carrier.headingRad),
    Math.cos(carrier.headingRad),
    _deckCheckLocal,
  );
  return Math.abs(_deckCheckLocal.along) <= CARRIER_LENGTH / 2 && Math.abs(_deckCheckLocal.lateral) <= CARRIER_WIDTH / 2;
}

export function detectCarrierWire(along: number): 1 | 2 | 3 | 4 | null {
  if (along < -96 || along > -34) return null;
  let bestWire: 1 | 2 | 3 | 4 = 3;
  let bestDist = Infinity;
  for (let i = 0; i < CARRIER_WIRES_ALONG.length; i++) {
    const d = Math.abs(along - CARRIER_WIRES_ALONG[i]);
    if (d < bestDist) {
      bestDist = d;
      bestWire = (i + 1) as 1 | 2 | 3 | 4;
    }
  }
  return bestWire;
}

/** Computes Fresnel Lens ("Meatball") optical glideslope error for stern approaches. */
export function computeMeatballOffset(
  acX: number,
  acY: number,
  acZ: number,
  gearHeight: number,
  carrier: CarrierState,
): MeatballView {
  if (carrier.sunk || !Number.isFinite(acX + acY + acZ + gearHeight)) {
    return { visible: false, errorNorm: 0 };
  }
  const { along, lateral } = getCarrierLocalCoords(acX, acZ, carrier);
  const distBehindAim = -58 - along; // Aiming at Wire 3 (-58m)
  if (distBehindAim < 10 || distBehindAim > 3600 || Math.abs(lateral) > 950) {
    return { visible: false, errorNorm: 0 };
  }
  const heightAboveDeck = Math.max(0, acY - gearHeight - CARRIER_DECK_Y);
  const slopeDeg = Math.atan2(heightAboveDeck, distBehindAim) * RAD2DEG;
  return { visible: true, errorNorm: clamp((slopeDeg - 3.5) / 1.5, -1, 1) };
}

export function carrierToAirfieldDef(carrier: CarrierState): MutableAirfieldDef {
  return {
    id: CARRIER_ID,
    cx: carrier.position.x,
    cz: carrier.position.z,
    width: CARRIER_WIDTH,
    length: CARRIER_LENGTH,
    elevation: CARRIER_DECK_Y,
    headingDeg: carrier.headingDeg,
    startAlong: -10,
    hasTower: false,
  };
}

export function syncCarrierAirfieldDef(carrier: CarrierState, target: MutableAirfieldDef): AirfieldDef {
  target.cx = carrier.position.x;
  target.cz = carrier.position.z;
  target.headingDeg = carrier.headingDeg;
  return target;
}

const _relDeckVel = new Vector3();

export function getRelativeDeckSpeedKt(
  state: {
    readonly onCarrier: boolean;
    readonly position: Vector3;
    readonly velocity: Vector3;
    readonly groundspeedKnots: number;
  },
  carrier?: CarrierState,
): number {
  if (!state.onCarrier || !carrier || carrier.sunk) return state.groundspeedKnots;
  getCarrierDeckVelocity(state.position.x, state.position.z, carrier, _relDeckVel);
  return Math.hypot(state.velocity.x - _relDeckVel.x, state.velocity.z - _relDeckVel.z) * MPS_TO_KNOTS;
}
