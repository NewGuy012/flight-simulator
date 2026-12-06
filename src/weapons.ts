import { Quaternion, Vector3 } from 'three';
import { getAircraftDef, type AircraftId } from './aircraft';
import { clamp, DEG2RAD } from './math';
import type { FlightState } from './physics';
import { getTerrainHeight } from './terrain';

export const MISSILE_COOLDOWN_SEC = 0.35;
export const MISSILE_BURN_SEC = 4.5;
export const MISSILE_MAX_AGE_SEC = 18.0;

const MISSILE_THRUST_ACCEL = 115; // m/s^2
const MISSILE_DRAG_COEFF = 0.000155; // 1/m (~860 m/s peak)
const MISSILE_GRAVITY = 9.81;
const MISSILE_MAX_TURN_ACCEL = 245; // m/s^2 (~25G)
const MISSILE_GIMBAL_COS = Math.cos(75 * DEG2RAD);

export const SEEKER_MAX_RANGE_M = 6500;
export const SEEKER_CONE_DEG = 12;
export const SEEKER_CONE_COS = Math.cos(SEEKER_CONE_DEG * DEG2RAD);
const TARGET_CUE_CONE_COS = Math.cos(35 * DEG2RAD);
const SEEKER_LOCK_TIME_SEC = 0.45;
const SEEKER_LOCK_ARM_MIN = 0.5;
const LOS_SAMPLE_STEPS = 16;

const DRONE_RESPAWN_SEC = 10;
const BARGE_RESPAWN_SEC = 14;

export type TargetKind = 'drone' | 'barge';

export interface TargetEntity {
  readonly id: string;
  readonly kind: TargetKind;
  readonly position: Vector3;
  readonly velocity: Vector3;
  headingRad: number;
  readonly hitRadius: number;
  alive: boolean;
  respawnTimer: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly baseY: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly angularSpeed: number;
  phase: number;
}

export interface MissileState {
  readonly id: number;
  readonly stationIndex: number;
  readonly position: Vector3;
  readonly velocity: Vector3;
  readonly quaternion: Quaternion;
  age: number;
  burnRemaining: number;
  targetId: string | null;
  active: boolean;
}

export type WeaponEvent =
  | {
      type: 'launch';
      position: Vector3;
      direction: Vector3;
      stationIndex: number;
    }
  | {
      type: 'impact';
      position: Vector3;
      kind: 'ground' | 'water' | 'target';
      targetKind?: TargetKind;
    };

export interface WeaponSystemState {
  aircraftId: AircraftId;
  ammoMask: boolean[];
  ammoRemaining: number;
  maxAmmo: number;
  unlimitedAmmo: boolean;
  cooldown: number;
  designatedTargetId: string | null;
  lockedTargetId: string | null;
  lockStrength: number;
  kills: number;
  nextMissileId: number;
  missiles: MissileState[];
  targets: TargetEntity[];
}

export interface TargetHudSelection {
  target: TargetEntity;
  locked: boolean;
  lockStrength: number;
  designated: boolean;
}

interface TargetSpec {
  id: string;
  kind: TargetKind;
  centerX: number;
  centerZ: number;
  baseY: number;
  radiusX: number;
  radiusZ: number;
  angularSpeed: number;
  phase: number;
  hitRadius: number;
}

const TARGET_SPECS: readonly TargetSpec[] = [
  // Eight aerial target drones patrolling Valley Bay, Strait, Ridge, and outer corridors
  {
    id: 'drone-1',
    kind: 'drone',
    centerX: 0,
    centerZ: -2250,
    baseY: 460,
    radiusX: 720,
    radiusZ: 480,
    angularSpeed: 0.075,
    phase: 0.4,
    hitRadius: 15,
  },
  {
    id: 'drone-2',
    kind: 'drone',
    centerX: 1200,
    centerZ: -1150,
    baseY: 610,
    radiusX: 620,
    radiusZ: 520,
    angularSpeed: -0.082,
    phase: 2.1,
    hitRadius: 15,
  },
  {
    id: 'drone-3',
    kind: 'drone',
    centerX: 2150,
    centerZ: -2450,
    baseY: 730,
    radiusX: 680,
    radiusZ: 520,
    angularSpeed: 0.078,
    phase: 4.0,
    hitRadius: 15,
  },
  {
    id: 'drone-4',
    kind: 'drone',
    centerX: -1850,
    centerZ: -700,
    baseY: 540,
    radiusX: 580,
    radiusZ: 650,
    angularSpeed: 0.085,
    phase: 1.1,
    hitRadius: 15,
  },
  {
    id: 'drone-5',
    kind: 'drone',
    centerX: -350,
    centerZ: 2050,
    baseY: 500,
    radiusX: 760,
    radiusZ: 480,
    angularSpeed: -0.076,
    phase: 2.7,
    hitRadius: 15,
  },
  {
    id: 'drone-6',
    kind: 'drone',
    centerX: 3350,
    centerZ: -1350,
    baseY: 840,
    radiusX: 620,
    radiusZ: 560,
    angularSpeed: 0.088,
    phase: 0.9,
    hitRadius: 15,
  },
  {
    id: 'drone-7',
    kind: 'drone',
    centerX: 750,
    centerZ: 950,
    baseY: 1050,
    radiusX: 880,
    radiusZ: 620,
    angularSpeed: 0.095,
    phase: 4.9,
    hitRadius: 15,
  },
  {
    id: 'drone-8',
    kind: 'drone',
    centerX: -1350,
    centerZ: -3350,
    baseY: 680,
    radiusX: 750,
    radiusZ: 520,
    angularSpeed: -0.08,
    phase: 3.3,
    hitRadius: 15,
  },
  // Six naval target barges anchored/cruising in deep open ocean bays
  {
    id: 'barge-1',
    kind: 'barge',
    centerX: -720,
    centerZ: -2300,
    baseY: 0,
    radiusX: 80,
    radiusZ: 60,
    angularSpeed: 0.045,
    phase: 0.2,
    hitRadius: 19,
  },
  {
    id: 'barge-2',
    kind: 'barge',
    centerX: 740,
    centerZ: -2350,
    baseY: 0,
    radiusX: 90,
    radiusZ: 70,
    angularSpeed: -0.04,
    phase: 1.8,
    hitRadius: 19,
  },
  {
    id: 'barge-3',
    kind: 'barge',
    centerX: 2050,
    centerZ: -320,
    baseY: 0,
    radiusX: 85,
    radiusZ: 75,
    angularSpeed: 0.042,
    phase: 3.4,
    hitRadius: 19,
  },
  {
    id: 'barge-4',
    kind: 'barge',
    centerX: -2200,
    centerZ: 1200,
    baseY: 0,
    radiusX: 100,
    radiusZ: 80,
    angularSpeed: -0.044,
    phase: 1.0,
    hitRadius: 19,
  },
  {
    id: 'barge-5',
    kind: 'barge',
    centerX: 1900,
    centerZ: 1400,
    baseY: 0,
    radiusX: 110,
    radiusZ: 85,
    angularSpeed: 0.039,
    phase: 2.6,
    hitRadius: 19,
  },
  {
    id: 'barge-6',
    kind: 'barge',
    centerX: -2600,
    centerZ: -800,
    baseY: 0,
    radiusX: 95,
    radiusZ: 75,
    angularSpeed: 0.046,
    phase: 4.3,
    hitRadius: 19,
  },
];

// Single-threaded scratch vectors/quaternions
const _fwd = new Vector3();
const _up = new Vector3();
const _offset = new Vector3();
const _prevPos = new Vector3();
const _velDir = new Vector3();
const _toTarget = new Vector3();
const _desiredDir = new Vector3();
const _turnAxis = new Vector3();
const _turnQuat = new Quaternion();
const _negZ = new Vector3(0, 0, -1);

function syncTargetKinematics(t: TargetEntity): void {
  const c = Math.cos(t.phase);
  const s = Math.sin(t.phase);
  const x = t.centerX + t.radiusX * c;
  const z = t.centerZ + t.radiusZ * s;
  const vx = -t.radiusX * t.angularSpeed * s;
  const vz = t.radiusZ * t.angularSpeed * c;
  const y = t.kind === 'drone' ? t.baseY + 35 * Math.sin(t.phase * 2) : t.baseY;
  const vy = t.kind === 'drone' ? 70 * t.angularSpeed * Math.cos(t.phase * 2) : 0;

  t.position.set(x, y, z);
  t.velocity.set(vx, vy, vz);
  t.headingRad = Math.atan2(vx, -vz);
}

export function createInitialTargets(): TargetEntity[] {
  return TARGET_SPECS.map((spec) => {
    const entity: TargetEntity = {
      id: spec.id,
      kind: spec.kind,
      position: new Vector3(),
      velocity: new Vector3(),
      headingRad: 0,
      hitRadius: spec.hitRadius,
      alive: true,
      respawnTimer: 0,
      centerX: spec.centerX,
      centerZ: spec.centerZ,
      baseY: spec.baseY,
      radiusX: spec.radiusX,
      radiusZ: spec.radiusZ,
      angularSpeed: spec.angularSpeed,
      phase: spec.phase,
    };
    syncTargetKinematics(entity);
    return entity;
  });
}

function buildAmmoMask(aircraftId: AircraftId): boolean[] {
  const count = getAircraftDef(aircraftId).missileHardpoints.length;
  return Array.from({ length: count }, () => true);
}

export function createWeaponState(
  aircraftId: AircraftId = 'prop',
  unlimitedAmmo = true,
): WeaponSystemState {
  const ammoMask = buildAmmoMask(aircraftId);
  return {
    aircraftId,
    ammoMask,
    ammoRemaining: ammoMask.length,
    maxAmmo: ammoMask.length,
    unlimitedAmmo,
    cooldown: 0,
    designatedTargetId: null,
    lockedTargetId: null,
    lockStrength: 0,
    kills: 0,
    nextMissileId: 1,
    missiles: [],
    targets: createInitialTargets(),
  };
}

export function rearmWeapons(weapons: WeaponSystemState, aircraftId: AircraftId): void {
  const ammoMask = buildAmmoMask(aircraftId);
  weapons.aircraftId = aircraftId;
  weapons.ammoMask = ammoMask;
  weapons.ammoRemaining = ammoMask.length;
  weapons.maxAmmo = ammoMask.length;
  weapons.cooldown = 0;
}

export function resetWeapons(weapons: WeaponSystemState, aircraftId: AircraftId): void {
  rearmWeapons(weapons, aircraftId);
  weapons.designatedTargetId = null;
  weapons.lockedTargetId = null;
  weapons.lockStrength = 0;
  weapons.kills = 0;
  weapons.missiles.length = 0;
  weapons.targets = createInitialTargets();
}

function findAliveTargetById(targets: readonly TargetEntity[], id: string | null): TargetEntity | null {
  if (!id) return null;
  for (const t of targets) {
    if (t.id === id && t.alive) return t;
  }
  return null;
}

export function getLockedTarget(weapons: WeaponSystemState): TargetEntity | null {
  return findAliveTargetById(weapons.targets, weapons.lockedTargetId);
}

export function getDesignatedTarget(weapons: WeaponSystemState): TargetEntity | null {
  return findAliveTargetById(weapons.targets, weapons.designatedTargetId);
}

export function clearTargetDesignation(weapons: WeaponSystemState): void {
  weapons.designatedTargetId = null;
}

/**
 * Cycles manual target designation across alive targets (sorted nearest-first) and wraps back to AUTO (`null`).
 */
export function cycleTarget(weapons: WeaponSystemState, state: FlightState): TargetEntity | null {
  if (weapons.maxAmmo === 0 || state.crashed) return null;

  const alive = weapons.targets
    .filter((t) => t.alive)
    .sort((a, b) => a.position.distanceTo(state.position) - b.position.distanceTo(state.position));

  if (alive.length === 0) {
    weapons.designatedTargetId = null;
    return null;
  }

  let next: TargetEntity | null = null;
  if (weapons.designatedTargetId === null) {
    // Skip whichever target the auto seeker is currently tracking if other targets exist
    next = alive.find((t) => t.id !== weapons.lockedTargetId) ?? alive[0];
  } else {
    const idx = alive.findIndex((t) => t.id === weapons.designatedTargetId);
    if (idx >= 0 && idx + 1 < alive.length) {
      next = alive[idx + 1];
    }
  }

  weapons.designatedTargetId = next ? next.id : null;
  if (weapons.lockedTargetId !== null && weapons.lockedTargetId !== weapons.designatedTargetId) {
    weapons.lockedTargetId = null;
    weapons.lockStrength = 0;
  }
  return next;
}

/**
 * Returns true if the straight line segment from `origin` to `targetPos` clears terrain and sea level.
 */
export function hasTargetLineOfSight(origin: Vector3, targetPos: Vector3): boolean {
  for (let i = 1; i <= LOS_SAMPLE_STEPS; i++) {
    const frac = i / (LOS_SAMPLE_STEPS + 1);
    const x = origin.x + (targetPos.x - origin.x) * frac;
    const y = origin.y + (targetPos.y - origin.y) * frac;
    const z = origin.z + (targetPos.z - origin.z) * frac;
    if (Math.max(0, getTerrainHeight(x, z)) > y + 1.5) {
      return false;
    }
  }
  return true;
}

/**
 * Selects the primary target cue for the 3D HUD (suppressed on ground; forward/visible or designated when airborne).
 */
export function selectHudTargetCue(weapons: WeaponSystemState, state: FlightState): TargetHudSelection | null {
  if (weapons.maxAmmo === 0 || state.crashed || state.onGround) {
    return null;
  }

  const locked = getLockedTarget(weapons);
  if (locked) {
    return {
      target: locked,
      locked: true,
      lockStrength: weapons.lockStrength,
      designated: locked.id === weapons.designatedTargetId,
    };
  }

  const designated = getDesignatedTarget(weapons);
  if (designated) {
    return {
      target: designated,
      locked: false,
      lockStrength: 0,
      designated: true,
    };
  }

  _fwd.set(0, 0, -1).applyQuaternion(state.quaternion).normalize();
  let best: TargetEntity | null = null;
  let bestCos = TARGET_CUE_CONE_COS;

  for (const t of weapons.targets) {
    if (!t.alive) continue;
    _toTarget.copy(t.position).sub(state.position);
    const dist = _toTarget.length();
    if (dist < 25 || dist > SEEKER_MAX_RANGE_M) continue;
    const cosAngle = _toTarget.dot(_fwd) / dist;
    if (cosAngle >= bestCos && hasTargetLineOfSight(state.position, t.position)) {
      bestCos = cosAngle;
      best = t;
    }
  }

  return best ? { target: best, locked: false, lockStrength: 0, designated: false } : null;
}

function distPointToSegmentSq(p: Vector3, a: Vector3, b: Vector3): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const apx = p.x - a.x;
  const apy = p.y - a.y;
  const apz = p.z - a.z;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  const t = abLenSq > 1e-8 ? clamp((apx * abx + apy * aby + apz * abz) / abLenSq, 0, 1) : 0;
  const dx = a.x + abx * t - p.x;
  const dy = a.y + aby * t - p.y;
  const dz = a.z + abz * t - p.z;
  return dx * dx + dy * dy + dz * dz;
}

function updateSeeker(weapons: WeaponSystemState, state: FlightState, dt: number): void {
  // Safe seeker on ground (WOW), when crashed, unarmed, or out of missiles
  if (
    weapons.maxAmmo === 0 ||
    state.crashed ||
    state.onGround ||
    (!weapons.unlimitedAmmo && weapons.ammoRemaining <= 0)
  ) {
    weapons.lockedTargetId = null;
    weapons.lockStrength = 0;
    return;
  }

  _fwd.set(0, 0, -1).applyQuaternion(state.quaternion).normalize();

  // Clear dead/expired manual designation so seeker can fall back cleanly to auto boresight
  const designated = getDesignatedTarget(weapons);
  if (weapons.designatedTargetId !== null && !designated) {
    weapons.designatedTargetId = null;
  }

  let bestId: string | null = null;
  let bestScore = SEEKER_CONE_COS;

  const candidates = designated ? [designated] : weapons.targets;
  for (const t of candidates) {
    if (!t.alive) continue;
    _toTarget.copy(t.position).sub(state.position);
    const dist = _toTarget.length();
    if (dist < 25 || dist > SEEKER_MAX_RANGE_M) continue;
    const cosAngle = _toTarget.dot(_fwd) / dist;
    if (cosAngle < SEEKER_CONE_COS) continue;
    if (!hasTargetLineOfSight(state.position, t.position)) continue;
    // Hysteresis bonus keeps current auto lock from flickering between close targets
    const score = cosAngle + (!designated && t.id === weapons.lockedTargetId ? 0.04 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestId = t.id;
    }
  }

  if (bestId === null) {
    weapons.lockedTargetId = null;
    weapons.lockStrength = Math.max(0, weapons.lockStrength - dt / 0.2);
    return;
  }

  if (bestId !== weapons.lockedTargetId) {
    weapons.lockedTargetId = bestId;
    weapons.lockStrength = 0;
  }
  weapons.lockStrength = clamp(weapons.lockStrength + dt / SEEKER_LOCK_TIME_SEC, 0, 1);
}

export function fireMissile(
  weapons: WeaponSystemState,
  state: FlightState,
  events?: WeaponEvent[],
): MissileState | null {
  if (state.crashed || weapons.cooldown > 0 || (!weapons.unlimitedAmmo && weapons.ammoRemaining <= 0)) {
    return null;
  }

  const acDef = getAircraftDef(state.aircraftId);
  if (acDef.missileHardpoints.length === 0) {
    return null;
  }

  let stationIndex: number;
  if (weapons.unlimitedAmmo) {
    stationIndex = (weapons.nextMissileId - 1) % acDef.missileHardpoints.length;
  } else {
    stationIndex = weapons.ammoMask.indexOf(true);
    if (stationIndex < 0) return null;
    weapons.ammoMask[stationIndex] = false;
    weapons.ammoRemaining = Math.max(0, weapons.ammoRemaining - 1);
  }

  const hp = acDef.missileHardpoints[stationIndex];
  weapons.cooldown = MISSILE_COOLDOWN_SEC;

  _fwd.set(0, 0, -1).applyQuaternion(state.quaternion).normalize();
  _up.set(0, 1, 0).applyQuaternion(state.quaternion).normalize();
  _offset.set(hp.offset[0], hp.offset[1], hp.offset[2]).applyQuaternion(state.quaternion);

  const position = state.position.clone().add(_offset);
  const velocity = state.velocity.clone().addScaledVector(_fwd, 18);
  if (hp.railDrop && !state.onGround) {
    velocity.addScaledVector(_up, -2.6);
  }

  const targetId =
    weapons.lockedTargetId !== null && weapons.lockStrength >= SEEKER_LOCK_ARM_MIN
      ? weapons.lockedTargetId
      : null;

  const quaternion = new Quaternion().copy(state.quaternion);
  const missile: MissileState = {
    id: weapons.nextMissileId++,
    stationIndex,
    position,
    velocity,
    quaternion,
    age: 0,
    burnRemaining: MISSILE_BURN_SEC,
    targetId,
    active: true,
  };
  weapons.missiles.push(missile);

  if (events) {
    events.push({
      type: 'launch',
      position: position.clone(),
      direction: _fwd.clone(),
      stationIndex,
    });
  }

  return missile;
}

function guideMissile(m: MissileState, targets: readonly TargetEntity[], dt: number): void {
  if (!m.targetId) return;

  let target: TargetEntity | null = null;
  for (const t of targets) {
    if (t.id === m.targetId && t.alive) {
      target = t;
      break;
    }
  }
  if (!target) {
    m.targetId = null;
    return;
  }

  const speed = m.velocity.length();
  if (speed < 10) return;

  _velDir.copy(m.velocity).divideScalar(speed);
  _toTarget.copy(target.position).sub(m.position);
  const dist = _toTarget.length();
  if (dist < 1) return;

  // Drop seeker track if target breaks past gimbal cone
  if (_toTarget.dot(_velDir) / dist < MISSILE_GIMBAL_COS) {
    m.targetId = null;
    return;
  }

  const relClosing =
    -(
      (_toTarget.x * (target.velocity.x - m.velocity.x) +
        _toTarget.y * (target.velocity.y - m.velocity.y) +
        _toTarget.z * (target.velocity.z - m.velocity.z)) /
      dist
    );
  const tGo = clamp(dist / Math.max(80, relClosing), 0.04, 4.0);

  _desiredDir
    .copy(target.position)
    .addScaledVector(target.velocity, 0.85 * tGo)
    .sub(m.position)
    .normalize();

  const cosAngle = clamp(_velDir.dot(_desiredDir), -1, 1);
  const angle = Math.acos(cosAngle);
  if (angle < 1e-4) return;

  const maxStepAngle = (MISSILE_MAX_TURN_ACCEL / Math.max(60, speed)) * dt;
  const turnAngle = Math.min(angle, maxStepAngle);

  _turnAxis.crossVectors(_velDir, _desiredDir);
  if (_turnAxis.lengthSq() < 1e-8) {
    _turnAxis.set(0, 1, 0);
  } else {
    _turnAxis.normalize();
  }

  _turnQuat.setFromAxisAngle(_turnAxis, turnAngle);
  m.velocity.applyQuaternion(_turnQuat);
}

export function stepWeapons(
  weapons: WeaponSystemState,
  state: FlightState,
  dt: number,
  wind?: Vector3,
): WeaponEvent[] {
  const events: WeaponEvent[] = [];
  if (!Number.isFinite(dt) || dt <= 0) return events;

  if (weapons.aircraftId !== state.aircraftId) {
    resetWeapons(weapons, state.aircraftId);
  }

  weapons.cooldown = Math.max(0, weapons.cooldown - dt);

  for (const t of weapons.targets) {
    if (t.alive) {
      t.phase += t.angularSpeed * dt;
      syncTargetKinematics(t);
    } else {
      t.respawnTimer -= dt;
      if (t.respawnTimer <= 0) {
        t.alive = true;
        t.respawnTimer = 0;
        t.phase += 1.6;
        syncTargetKinematics(t);
      }
    }
  }

  updateSeeker(weapons, state, dt);

  for (const m of weapons.missiles) {
    if (!m.active) continue;
    m.age += dt;
    if (m.age >= MISSILE_MAX_AGE_SEC) {
      m.active = false;
      continue;
    }

    _prevPos.copy(m.position);

    if (m.burnRemaining > 0) {
      const burnDt = Math.min(dt, m.burnRemaining);
      m.burnRemaining -= burnDt;
      const speedNow = m.velocity.length();
      if (speedNow > 1) {
        _velDir.copy(m.velocity).divideScalar(speedNow);
      } else {
        _velDir.copy(_negZ).applyQuaternion(m.quaternion);
      }
      m.velocity.addScaledVector(_velDir, MISSILE_THRUST_ACCEL * burnDt);
    }

    // Air-relative drag + gravity
    _desiredDir.copy(m.velocity);
    if (wind) _desiredDir.sub(wind);
    const airSpeed = _desiredDir.length();
    if (airSpeed > 0.5) {
      m.velocity.addScaledVector(_desiredDir, -MISSILE_DRAG_COEFF * airSpeed * dt);
    }
    m.velocity.y -= MISSILE_GRAVITY * dt;

    // Proportional navigation steering after brief pylon clearance
    if (m.age > 0.08) {
      guideMissile(m, weapons.targets, dt);
    }

    const nextSpeed = m.velocity.length();
    if (nextSpeed > 1) {
      _velDir.copy(m.velocity).divideScalar(nextSpeed);
      m.quaternion.setFromUnitVectors(_negZ, _velDir);
    }

    m.position.addScaledVector(m.velocity, dt);

    // Swept proximity-fuse target check
    let hitTarget: TargetEntity | null = null;
    for (const t of weapons.targets) {
      if (!t.alive) continue;
      if (distPointToSegmentSq(t.position, _prevPos, m.position) <= t.hitRadius * t.hitRadius) {
        hitTarget = t;
        break;
      }
    }

    if (hitTarget) {
      hitTarget.alive = false;
      hitTarget.respawnTimer = hitTarget.kind === 'drone' ? DRONE_RESPAWN_SEC : BARGE_RESPAWN_SEC;
      if (weapons.lockedTargetId === hitTarget.id) {
        weapons.lockedTargetId = null;
        weapons.lockStrength = 0;
      }
      if (weapons.designatedTargetId === hitTarget.id) {
        weapons.designatedTargetId = null;
      }
      weapons.kills++;
      m.active = false;
      events.push({
        type: 'impact',
        position: hitTarget.position.clone(),
        kind: 'target',
        targetKind: hitTarget.kind,
      });
      continue;
    }

    // Terrain / ocean surface collision (short clearance guard right off ground launch)
    const terrainY = getTerrainHeight(m.position.x, m.position.z);
    const surfaceY = Math.max(0, terrainY);
    if (m.position.y <= surfaceY && (m.age > 0.06 || m.position.y < surfaceY - 0.5)) {
      m.position.y = surfaceY;
      m.active = false;
      events.push({
        type: 'impact',
        position: m.position.clone(),
        kind: terrainY <= 0 ? 'water' : 'ground',
      });
    }
  }

  // Compact finished missiles in-place
  let write = 0;
  for (let i = 0; i < weapons.missiles.length; i++) {
    if (weapons.missiles[i].active) {
      weapons.missiles[write++] = weapons.missiles[i];
    }
  }
  weapons.missiles.length = write;

  return events;
}
