import { Quaternion, Vector3 } from 'three';
import { getAircraftDef, type AircraftId } from './aircraft';
import type { AmbientState, TrafficAircraft } from './ambient';
import {
  CARRIER_DECK_Y,
  CARRIER_TARGET_ID,
  CARRIER_CIWS_AFT_LOCAL,
  CARRIER_CIWS_FWD_LOCAL,
  CARRIER_SAM_LOCAL,
  carrierLocalToWorld,
  damageCarrier,
  getCarrierHitboxCollision,
  getCarrierLocalCoords,
  provokeCarrier,
  type CarrierState,
} from './carrier';
import { clamp, DEG2RAD, distPointToSegmentSq, GRAVITY, wrapAngleRad } from './math';
import { crashAircraft, type FlightState } from './physics';
import { getTerrainHeight } from './terrain';

export const MAX_ACTIVE_MISSILES = 48;
export const MISSILE_COOLDOWN_SEC = 0.35;
const MISSILE_BURN_SEC = 4.5;
const MISSILE_MAX_AGE_SEC = 18.0;

const MISSILE_THRUST_ACCEL = 115; // m/s^2
const MISSILE_DRAG_COEFF = 0.000155; // 1/m (~860 m/s peak)
const MISSILE_MAX_TURN_ACCEL = 245; // m/s^2 (~25G)
const MISSILE_GIMBAL_COS = Math.cos(75 * DEG2RAD);

const SAM_MAX_ACTIVE = 2;
const SAM_COOLDOWN_SEC = 5.5;
const SAM_MIN_RANGE_M = 350;
const SAM_MAX_RANGE_M = 6500;
const SAM_BURN_SEC = 3.6;
const SAM_MAX_AGE_SEC = 14.0;
const SAM_THRUST_ACCEL = 125;
const SAM_DRAG_COEFF = 0.00022;
const SAM_MAX_TURN_ACCEL = 135;
const SAM_GIMBAL_COS = Math.cos(68 * DEG2RAD);
const SAM_PROX_RADIUS_M = 16;

export const MAX_ACTIVE_FLARES = 24;
export const FLARE_COOLDOWN_SEC = 0.65;
const FLARE_LIFE_SEC = 3.2;
const FLARE_HOT_SEC = 2.4;
const FLARE_ARM_SEC = 0.06;
const FLARE_DRAG_RATE = 0.9;
const FLARE_GRAVITY_SCALE = 0.55;
const FLARE_DECOY_RANGE_DRY_M = 1800;
const FLARE_DECOY_RANGE_AB_M = 1200;
const FLARE_SEPARATION_MAX_M = 380;
const FLARE_TARGET_PREFIX = 'flare:';

const CIWS_MISSILE_RANGE_M = 1650;
const CIWS_AA_RANGE_M = 1350;
const CIWS_INTERCEPT_SEC = 0.65;
const CIWS_REACQUIRE_DELAY_SEC = -0.25;
const CIWS_FIRE_INTERVAL_SEC = 0.06;
const CIWS_TRACER_SPEED_MPS = 950;
const CIWS_TRACER_LIFE_SEC = 1.45;
const CIWS_SPREAD_RAD = 0.026;
const CIWS_PLAYER_HIT_RADIUS_M = 7.0;
const CIWS_PLAYER_MAX_HITS = 4;
const CIWS_FLAK_DECAY_SEC = 3.5;

export const TURRET_MAX_RANGE_M = 2200;
const TURRET_AUTO_RANGE_M = 1850;
const TURRET_FIRE_INTERVAL_SEC = 0.085;
const TURRET_BULLET_SPEED_MPS = 780;
const TURRET_BULLET_LIFE_SEC = 2.8;
const TURRET_SPREAD_RAD = 0.012;
const TURRET_SLEW_RATE = 4.6;
const TURRET_MIN_PITCH_AIR = -26 * DEG2RAD;
const TURRET_MIN_PITCH_GND = -1 * DEG2RAD;
const TURRET_MAX_PITCH = 78 * DEG2RAD;
const TURRET_CARRIER_HITS_PER_HP = 10;

export type TurretMode = 'manual' | 'auto';

export const SEEKER_MAX_RANGE_M = 6500;
export const SEEKER_CONE_DEG = 12;
const SEEKER_CONE_COS = Math.cos(SEEKER_CONE_DEG * DEG2RAD);
const TARGET_CUE_CONE_COS = Math.cos(35 * DEG2RAD);
const SEEKER_LOCK_TIME_SEC = 0.45;
const SEEKER_LOCK_ARM_MIN = 0.5;
const LOS_SAMPLE_STEPS = 16;

const PROVOKE_CONE_COS = Math.cos(22 * DEG2RAD);
const PROVOKE_MAX_RANGE_M = 4800;

export type TargetKind = 'drone' | 'bandit' | 'barge' | 'frigate' | 'radar' | 'carrier';

const TARGET_RESPAWN_SEC: Record<TargetKind, number> = {
  drone: 10,
  bandit: 12,
  barge: 14,
  frigate: 16,
  radar: 18,
  carrier: 20,
};

const TURRET_HITS_TO_KILL: Record<Exclude<TargetKind, 'carrier'>, number> = {
  drone: 3,
  bandit: 4,
  radar: 4,
  barge: 5,
  frigate: 7,
};

export interface TargetEntity {
  readonly id: string;
  readonly kind: TargetKind;
  readonly position: Vector3;
  readonly velocity: Vector3;
  headingRad: number;
  readonly hitRadius: number;
  hp: number;
  readonly maxHp: number;
  bulletHits: number;
  alive: boolean;
  respawnTimer: number;
  readonly trackType: 'ellipse' | 'figure8';
  readonly centerX: number;
  readonly centerZ: number;
  readonly baseY: number;
  readonly altAmp: number;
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
  checkedProvoke?: boolean;
}

export interface TracerRound {
  readonly position: Vector3;
  readonly velocity: Vector3;
  age: number;
  readonly life: number;
  active: boolean;
}

export interface FlareEntity {
  readonly id: number;
  readonly position: Vector3;
  readonly velocity: Vector3;
  age: number;
  readonly life: number;
  active: boolean;
}

export type WeaponEvent =
  | {
      type: 'launch';
      position: Vector3;
      direction: Vector3;
      stationIndex: number;
      hostile?: boolean;
    }
  | {
      type: 'turret-fire';
      position: Vector3;
      direction: Vector3;
    }
  | {
      type: 'flare-deploy';
      position: Vector3;
      count: number;
    }
  | {
      type: 'impact';
      position: Vector3;
      kind: 'ground' | 'water' | 'target' | 'intercept' | 'player' | 'bullet-hit' | 'traffic' | 'decoy';
      targetKind?: TargetKind;
      trafficCallsign?: string;
      trafficKind?: TrafficAircraft['kind'];
      destroyed?: boolean;
      hpRemaining?: number;
      maxHp?: number;
    };

export interface WeaponSystemState {
  aircraftId: AircraftId;
  ammoMask: boolean[];
  ammoRemaining: number;
  maxAmmo: number;
  gunAmmoRemaining: number;
  maxGunAmmo: number;
  unlimitedAmmo: boolean;
  cooldown: number;
  flaresRemaining: number;
  maxFlares: number;
  flareCooldown: number;
  designatedTargetId: string | null;
  lockedTargetId: string | null;
  lockStrength: number;
  kills: number;
  nextMissileId: number;
  missiles: MissileState[];
  enemyMissiles: MissileState[];
  flares: FlareEntity[];
  ciwsTracers: TracerRound[];
  playerBullets: TracerRound[];
  targets: TargetEntity[];
  turretMode: TurretMode;
  turretYaw: number;
  turretPitch: number;
  turretTargetId: string | null;
  turretCooldown: number;
  turretFiring: boolean;
  carrierBulletHits: number;
  playerFlakHits: number;
  playerFlakDecay: number;
  missileWarning: boolean;
  ciwsWarning: boolean;
  carrierHostile: boolean;
  friendlyFirePenalty: string | null;
  trackedMissileId: number | null;
  missileCamImpactPos: Vector3;
  missileCamLingerSec: number;
}

export interface MissileCamView {
  readonly active: boolean;
  readonly lingering: boolean;
  readonly camPos: Vector3;
  readonly lookAt: Vector3;
}

interface TargetHudSelection {
  target: TargetEntity;
  locked: boolean;
  lockStrength: number;
  designated: boolean;
  turretTracked: boolean;
}

interface TargetSpec {
  id: string;
  kind: Exclude<TargetKind, 'carrier'>;
  centerX: number;
  centerZ: number;
  baseY: number;
  altAmp?: number;
  trackType?: 'ellipse' | 'figure8';
  radiusX: number;
  radiusZ: number;
  angularSpeed: number;
  phase: number;
  hitRadius: number;
}

const TARGET_SPECS: readonly TargetSpec[] = [
  // Twelve aerial target drones patrolling Valley Bay, Strait, Ridge, and outer corridors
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
  {
    id: 'drone-9',
    kind: 'drone',
    centerX: 900,
    centerZ: 1750,
    baseY: 520,
    radiusX: 620,
    radiusZ: 460,
    angularSpeed: 0.082,
    phase: 1.4,
    hitRadius: 15,
  },
  {
    id: 'drone-10',
    kind: 'drone',
    centerX: -2600,
    centerZ: -2200,
    baseY: 640,
    radiusX: 680,
    radiusZ: 540,
    angularSpeed: -0.079,
    phase: 2.5,
    hitRadius: 15,
  },
  {
    id: 'drone-11',
    kind: 'drone',
    centerX: 3200,
    centerZ: -3200,
    baseY: 760,
    radiusX: 640,
    radiusZ: 520,
    angularSpeed: 0.084,
    phase: 0.7,
    hitRadius: 15,
  },
  {
    id: 'drone-12',
    kind: 'drone',
    centerX: -1800,
    centerZ: 2500,
    baseY: 580,
    radiusX: 700,
    radiusZ: 500,
    angularSpeed: -0.077,
    phase: 3.9,
    hitRadius: 15,
  },

  // Six high-speed aggressor bandit fighter targets
  {
    id: 'bandit-1',
    kind: 'bandit',
    trackType: 'figure8',
    centerX: 100,
    centerZ: -2100,
    baseY: 980,
    altAmp: 65,
    radiusX: 1350,
    radiusZ: 820,
    angularSpeed: 0.11,
    phase: 0.5,
    hitRadius: 16,
  },
  {
    id: 'bandit-2',
    kind: 'bandit',
    trackType: 'ellipse',
    centerX: 1450,
    centerZ: -950,
    baseY: 880,
    altAmp: 65,
    radiusX: 1150,
    radiusZ: 900,
    angularSpeed: -0.115,
    phase: 1.9,
    hitRadius: 16,
  },
  {
    id: 'bandit-3',
    kind: 'bandit',
    trackType: 'figure8',
    centerX: 2500,
    centerZ: -2250,
    baseY: 1120,
    altAmp: 65,
    radiusX: 1200,
    radiusZ: 850,
    angularSpeed: 0.105,
    phase: 3.2,
    hitRadius: 16,
  },
  {
    id: 'bandit-4',
    kind: 'bandit',
    trackType: 'ellipse',
    centerX: -2300,
    centerZ: 150,
    baseY: 920,
    altAmp: 65,
    radiusX: 1100,
    radiusZ: 1050,
    angularSpeed: 0.112,
    phase: 4.5,
    hitRadius: 16,
  },
  {
    id: 'bandit-5',
    kind: 'bandit',
    trackType: 'figure8',
    centerX: -200,
    centerZ: 2250,
    baseY: 860,
    altAmp: 65,
    radiusX: 1400,
    radiusZ: 800,
    angularSpeed: -0.108,
    phase: 2.8,
    hitRadius: 16,
  },
  {
    id: 'bandit-6',
    kind: 'bandit',
    trackType: 'ellipse',
    centerX: 450,
    centerZ: -350,
    baseY: 1320,
    altAmp: 65,
    radiusX: 1550,
    radiusZ: 1150,
    angularSpeed: 0.098,
    phase: 5.4,
    hitRadius: 16,
  },

  // Ten naval target barges anchored/cruising in deep open ocean bays
  {
    id: 'barge-1',
    kind: 'barge',
    centerX: -1280,
    centerZ: -2150,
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
    centerX: 1280,
    centerZ: -2750,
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
  {
    id: 'barge-7',
    kind: 'barge',
    centerX: 1450,
    centerZ: -3100,
    baseY: 0,
    radiusX: 95,
    radiusZ: 80,
    angularSpeed: 0.043,
    phase: 0.9,
    hitRadius: 19,
  },
  {
    id: 'barge-8',
    kind: 'barge',
    centerX: 3550,
    centerZ: -450,
    baseY: 0,
    radiusX: 100,
    radiusZ: 85,
    angularSpeed: -0.041,
    phase: 2.3,
    hitRadius: 19,
  },
  {
    id: 'barge-9',
    kind: 'barge',
    centerX: 250,
    centerZ: 2450,
    baseY: 0,
    radiusX: 110,
    radiusZ: 80,
    angularSpeed: 0.044,
    phase: 3.7,
    hitRadius: 19,
  },
  {
    id: 'barge-10',
    kind: 'barge',
    centerX: -1450,
    centerZ: 2350,
    baseY: 0,
    radiusX: 95,
    radiusZ: 75,
    angularSpeed: -0.042,
    phase: 5.1,
    hitRadius: 19,
  },

  // Six fast patrol frigates cruising deep sea lanes
  {
    id: 'frigate-1',
    kind: 'frigate',
    centerX: 0,
    centerZ: -3600,
    baseY: 0,
    radiusX: 380,
    radiusZ: 190,
    angularSpeed: 0.072,
    phase: 0.3,
    hitRadius: 24,
  },
  {
    id: 'frigate-2',
    kind: 'frigate',
    centerX: -2650,
    centerZ: -1800,
    baseY: 0,
    radiusX: 260,
    radiusZ: 240,
    angularSpeed: -0.068,
    phase: 1.7,
    hitRadius: 24,
  },
  {
    id: 'frigate-3',
    kind: 'frigate',
    centerX: 2250,
    centerZ: 500,
    baseY: 0,
    radiusX: 240,
    radiusZ: 240,
    angularSpeed: 0.074,
    phase: 2.9,
    hitRadius: 24,
  },
  {
    id: 'frigate-4',
    kind: 'frigate',
    centerX: 650,
    centerZ: 2850,
    baseY: 0,
    radiusX: 360,
    radiusZ: 200,
    angularSpeed: -0.066,
    phase: 4.1,
    hitRadius: 24,
  },
  {
    id: 'frigate-5',
    kind: 'frigate',
    centerX: -2350,
    centerZ: 2150,
    baseY: 0,
    radiusX: 280,
    radiusZ: 240,
    angularSpeed: 0.07,
    phase: 5.2,
    hitRadius: 24,
  },
  {
    id: 'frigate-6',
    kind: 'frigate',
    centerX: 3650,
    centerZ: -550,
    baseY: 0,
    radiusX: 240,
    radiusZ: 220,
    angularSpeed: -0.065,
    phase: 1.1,
    hitRadius: 24,
  },

  // Six hilltop coastal radar emplacements across Valley, Ridge, and outer islands
  {
    id: 'radar-1',
    kind: 'radar',
    centerX: -1175,
    centerZ: -50,
    baseY: 0,
    radiusX: 0,
    radiusZ: 0,
    angularSpeed: 0.9,
    phase: 0.2,
    hitRadius: 18,
  },
  {
    id: 'radar-2',
    kind: 'radar',
    centerX: 1050,
    centerZ: -575,
    baseY: 0,
    radiusX: 0,
    radiusZ: 0,
    angularSpeed: -0.9,
    phase: 1.4,
    hitRadius: 18,
  },
  {
    id: 'radar-3',
    kind: 'radar',
    centerX: 1025,
    centerZ: 925,
    baseY: 0,
    radiusX: 0,
    radiusZ: 0,
    angularSpeed: 0.85,
    phase: 2.6,
    hitRadius: 18,
  },
  {
    id: 'radar-4',
    kind: 'radar',
    centerX: 1950,
    centerZ: -2475,
    baseY: 0,
    radiusX: 0,
    radiusZ: 0,
    angularSpeed: -0.95,
    phase: 3.8,
    hitRadius: 18,
  },
  {
    id: 'radar-5',
    kind: 'radar',
    centerX: 2675,
    centerZ: -1550,
    baseY: 0,
    radiusX: 0,
    radiusZ: 0,
    angularSpeed: 0.9,
    phase: 4.7,
    hitRadius: 18,
  },
  {
    id: 'radar-6',
    kind: 'radar',
    centerX: 4100,
    centerZ: -3875,
    baseY: 0,
    radiusX: 0,
    radiusZ: 0,
    angularSpeed: -0.88,
    phase: 5.5,
    hitRadius: 18,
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
const _carrierAimPos = new Vector3();
const _mountPos = new Vector3();
const _leadPos = new Vector3();
const _tracerPrev = new Vector3();

function syncTargetKinematics(t: TargetEntity): void {
  if (t.kind === 'carrier') return;
  if (t.kind === 'radar') {
    t.position.set(t.centerX, t.baseY, t.centerZ);
    t.velocity.set(0, 0, 0);
    t.headingRad = t.phase;
    return;
  }

  const c = Math.cos(t.phase);
  const s = Math.sin(t.phase);
  const fig8 = t.trackType === 'figure8';
  const x = t.centerX + t.radiusX * c;
  const z = t.centerZ + t.radiusZ * (fig8 ? Math.sin(t.phase * 2) : s);
  const vx = -t.radiusX * t.angularSpeed * s;
  const vz = t.radiusZ * t.angularSpeed * (fig8 ? 2 * Math.cos(t.phase * 2) : c);
  const isAir = t.kind === 'drone' || t.kind === 'bandit';
  const y = isAir ? t.baseY + t.altAmp * Math.sin(t.phase * 2) : t.baseY;
  const vy = isAir ? 2 * t.altAmp * t.angularSpeed * Math.cos(t.phase * 2) : 0;

  t.position.set(x, y, z);
  t.velocity.set(vx, vy, vz);
  t.headingRad = Math.atan2(vx, -vz);
}

export function createInitialTargets(): TargetEntity[] {
  return TARGET_SPECS.map((spec) => {
    const baseY =
      spec.kind === 'radar' ? getTerrainHeight(spec.centerX, spec.centerZ) + 4.0 : spec.baseY;
    const altAmp = spec.altAmp ?? (spec.kind === 'drone' ? 35 : 0);
    const entity: TargetEntity = {
      id: spec.id,
      kind: spec.kind,
      trackType: spec.trackType ?? 'ellipse',
      centerX: spec.centerX,
      centerZ: spec.centerZ,
      baseY,
      altAmp,
      radiusX: spec.radiusX,
      radiusZ: spec.radiusZ,
      angularSpeed: spec.angularSpeed,
      phase: spec.phase,
      hitRadius: spec.hitRadius,
      hp: 1,
      maxHp: 1,
      bulletHits: 0,
      position: new Vector3(),
      velocity: new Vector3(),
      headingRad: 0,
      alive: true,
      respawnTimer: 0,
    };
    syncTargetKinematics(entity);
    return entity;
  });
}

/** Keeps CVN-71 synced inside weapons.targets so seeker, Tab cycling, HUD, and radar see it. */
export function syncCarrierTarget(weapons: WeaponSystemState, carrier: CarrierState): TargetEntity {
  let target = weapons.targets.find((t) => t.id === CARRIER_TARGET_ID);
  if (!target) {
    target = {
      id: CARRIER_TARGET_ID,
      kind: 'carrier',
      trackType: 'ellipse',
      centerX: carrier.centerX,
      centerZ: carrier.centerZ,
      baseY: CARRIER_DECK_Y + 3,
      altAmp: 0,
      radiusX: carrier.radiusX,
      radiusZ: carrier.radiusZ,
      angularSpeed: carrier.angularSpeed,
      phase: carrier.phase,
      hitRadius: 28,
      hp: carrier.hp,
      maxHp: carrier.maxHp,
      bulletHits: 0,
      position: new Vector3(),
      velocity: new Vector3(),
      headingRad: carrier.headingRad,
      alive: !carrier.sunk && carrier.hp > 0,
      respawnTimer: carrier.respawnTimer,
    };
    weapons.targets.push(target);
  }
  target.position.set(carrier.position.x, CARRIER_DECK_Y + 3, carrier.position.z);
  target.velocity.copy(carrier.velocity);
  target.headingRad = carrier.headingRad;
  target.phase = carrier.phase;
  target.hp = carrier.hp;
  target.alive = !carrier.sunk && carrier.hp > 0;
  target.respawnTimer = carrier.respawnTimer;
  return target;
}

function buildAmmoMask(aircraftId: AircraftId): boolean[] {
  const count = getAircraftDef(aircraftId).missileHardpoints.length;
  return Array.from({ length: count }, () => true);
}

export function createWeaponState(
  aircraftId: AircraftId = 'prop',
  unlimitedAmmo = false,
): WeaponSystemState {
  const acDef = getAircraftDef(aircraftId);
  const ammoMask = buildAmmoMask(aircraftId);
  return {
    aircraftId,
    ammoMask,
    ammoRemaining: ammoMask.length,
    maxAmmo: ammoMask.length,
    gunAmmoRemaining: acDef.gunCapacity,
    maxGunAmmo: acDef.gunCapacity,
    unlimitedAmmo,
    cooldown: 0,
    flaresRemaining: acDef.flareCapacity,
    maxFlares: acDef.flareCapacity,
    flareCooldown: 0,
    designatedTargetId: null,
    lockedTargetId: null,
    lockStrength: 0,
    kills: 0,
    nextMissileId: 1,
    missiles: [],
    enemyMissiles: [],
    flares: [],
    ciwsTracers: [],
    playerBullets: [],
    targets: createInitialTargets(),
    turretMode: 'manual',
    turretYaw: 0,
    turretPitch: 0.02,
    turretTargetId: null,
    turretCooldown: 0,
    turretFiring: false,
    carrierBulletHits: 0,
    playerFlakHits: 0,
    playerFlakDecay: 0,
    missileWarning: false,
    ciwsWarning: false,
    carrierHostile: false,
    friendlyFirePenalty: null,
    trackedMissileId: null,
    missileCamImpactPos: new Vector3(),
    missileCamLingerSec: 0,
  };
}

export function toggleTurretMode(weapons: WeaponSystemState): TurretMode {
  weapons.turretMode = weapons.turretMode === 'manual' ? 'auto' : 'manual';
  return weapons.turretMode;
}

export function rearmWeapons(weapons: WeaponSystemState, aircraftId: AircraftId): void {
  const acDef = getAircraftDef(aircraftId);
  const ammoMask = buildAmmoMask(aircraftId);
  weapons.aircraftId = aircraftId;
  weapons.ammoMask = ammoMask;
  weapons.ammoRemaining = ammoMask.length;
  weapons.maxAmmo = ammoMask.length;
  weapons.gunAmmoRemaining = acDef.gunCapacity;
  weapons.maxGunAmmo = acDef.gunCapacity;
  weapons.cooldown = 0;
  weapons.turretCooldown = 0;
  weapons.flaresRemaining = acDef.flareCapacity;
  weapons.maxFlares = acDef.flareCapacity;
  weapons.flareCooldown = 0;
}

export function needsWeaponsRearm(weapons: WeaponSystemState): boolean {
  return (
    (!weapons.unlimitedAmmo &&
      ((weapons.maxAmmo > 0 && weapons.ammoRemaining < weapons.maxAmmo) ||
        (weapons.maxGunAmmo > 0 && weapons.gunAmmoRemaining < weapons.maxGunAmmo))) ||
    (weapons.maxFlares > 0 && weapons.flaresRemaining < weapons.maxFlares)
  );
}

export function resetWeapons(weapons: WeaponSystemState, aircraftId: AircraftId): void {
  rearmWeapons(weapons, aircraftId);
  weapons.designatedTargetId = null;
  weapons.lockedTargetId = null;
  weapons.lockStrength = 0;
  weapons.kills = 0;
  weapons.missiles.length = 0;
  weapons.enemyMissiles.length = 0;
  weapons.flares.length = 0;
  weapons.ciwsTracers.length = 0;
  weapons.playerBullets.length = 0;
  weapons.targets = createInitialTargets();
  weapons.turretYaw = 0;
  weapons.turretPitch = 0.02;
  weapons.turretTargetId = null;
  weapons.turretCooldown = 0;
  weapons.turretFiring = false;
  weapons.carrierBulletHits = 0;
  weapons.playerFlakHits = 0;
  weapons.playerFlakDecay = 0;
  weapons.missileWarning = false;
  weapons.ciwsWarning = false;
  weapons.carrierHostile = false;
  weapons.friendlyFirePenalty = null;
  weapons.trackedMissileId = null;
  weapons.missileCamImpactPos.set(0, 0, 0);
  weapons.missileCamLingerSec = 0;
}

function noteTrackedMissileImpact(weapons: WeaponSystemState, missileId: number, pos: Vector3): void {
  if (weapons.trackedMissileId !== missileId) return;
  weapons.missileCamImpactPos.copy(pos);
  weapons.missileCamLingerSec = 1.25;
}

const _mcFwd = new Vector3();

export function getActiveMissileCamTarget(
  weapons: WeaponSystemState,
  out?: { camPos: Vector3; lookAt: Vector3 },
): MissileCamView | null {
  let tracked: MissileState | null = null;
  for (let i = weapons.missiles.length - 1; i >= 0; i--) {
    const m = weapons.missiles[i];
    if (!m.active) continue;
    if (m.id === weapons.trackedMissileId) {
      tracked = m;
      break;
    }
    if (!tracked) tracked = m;
  }

  const camPos = out?.camPos ?? new Vector3();
  const lookAt = out?.lookAt ?? new Vector3();

  if (tracked) {
    weapons.trackedMissileId = tracked.id;
    if (tracked.velocity.lengthSq() > 1) {
      _mcFwd.copy(tracked.velocity).normalize();
    } else {
      _mcFwd.set(0, 0, -1).applyQuaternion(tracked.quaternion).normalize();
    }
    camPos.copy(tracked.position).addScaledVector(_mcFwd, -7.5);
    camPos.y += 1.8;
    const minY = Math.max(0, getTerrainHeight(camPos.x, camPos.z)) + 1.5;
    if (camPos.y < minY) camPos.y = minY;
    lookAt.copy(tracked.position).addScaledVector(_mcFwd, 36);
    return { active: true, lingering: false, camPos, lookAt };
  }

  if (weapons.missileCamLingerSec > 0) {
    camPos.copy(weapons.missileCamImpactPos).add(_mcFwd.set(18, 12, 18));
    const minY = Math.max(0, getTerrainHeight(camPos.x, camPos.z)) + 1.5;
    if (camPos.y < minY) camPos.y = minY;
    lookAt.copy(weapons.missileCamImpactPos);
    return { active: true, lingering: true, camPos, lookAt };
  }

  return null;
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

function getDesignatedTarget(weapons: WeaponSystemState): TargetEntity | null {
  return findAliveTargetById(weapons.targets, weapons.designatedTargetId);
}

export function clearTargetDesignation(weapons: WeaponSystemState): void {
  weapons.designatedTargetId = null;
}

function isAircraftArmed(aircraftId: AircraftId): boolean {
  const ac = getAircraftDef(aircraftId);
  return ac.missileHardpoints.length > 0 || ac.turretMount !== null;
}

export function cycleTarget(weapons: WeaponSystemState, state: FlightState): TargetEntity | null {
  if (state.crashed || !isAircraftArmed(state.aircraftId)) return null;

  const alive = weapons.targets
    .filter((t) => t.alive)
    .sort((a, b) => a.position.distanceToSquared(state.position) - b.position.distanceToSquared(state.position));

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

/** Returns true when segment from origin to targetPos clears terrain and sea level. */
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

export function selectHudTargetCue(
  weapons: WeaponSystemState,
  state: FlightState,
  suppressCarrierAutoLock = false,
): TargetHudSelection | null {
  if (state.crashed || state.onGround || !isAircraftArmed(state.aircraftId)) {
    return null;
  }

  const locked = getLockedTarget(weapons);
  if (locked) {
    return {
      target: locked,
      locked: true,
      lockStrength: weapons.lockStrength,
      designated: locked.id === weapons.designatedTargetId,
      turretTracked: locked.id === weapons.turretTargetId,
    };
  }

  const designated = getDesignatedTarget(weapons);
  if (designated) {
    return {
      target: designated,
      locked: false,
      lockStrength: 0,
      designated: true,
      turretTracked: designated.id === weapons.turretTargetId,
    };
  }

  const turretTarget = findAliveTargetById(weapons.targets, weapons.turretTargetId);
  if (turretTarget && (!suppressCarrierAutoLock || turretTarget.kind !== 'carrier')) {
    return {
      target: turretTarget,
      locked: false,
      lockStrength: 0,
      designated: false,
      turretTracked: true,
    };
  }

  if (weapons.maxAmmo === 0) {
    return null;
  }

  _fwd.set(0, 0, -1).applyQuaternion(state.quaternion).normalize();
  let best: TargetEntity | null = null;
  let bestCos = TARGET_CUE_CONE_COS;

  for (const t of weapons.targets) {
    if (!t.alive) continue;
    if (suppressCarrierAutoLock && t.kind === 'carrier') continue;
    _toTarget.copy(t.position).sub(state.position);
    const dist = _toTarget.length();
    if (dist < 25 || dist > SEEKER_MAX_RANGE_M) continue;
    const cosAngle = _toTarget.dot(_fwd) / dist;
    if (cosAngle >= bestCos && hasTargetLineOfSight(state.position, t.position)) {
      bestCos = cosAngle;
      best = t;
    }
  }

  return best ? { target: best, locked: false, lockStrength: 0, designated: false, turretTracked: false } : null;
}

function updateSeeker(
  weapons: WeaponSystemState,
  state: FlightState,
  dt: number,
  suppressCarrierAutoLock = false,
): void {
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
    if (!designated && suppressCarrierAutoLock && t.kind === 'carrier') continue;
    _toTarget.copy(t.position).sub(state.position);
    const dist = _toTarget.length();
    if (dist < 25 || dist > SEEKER_MAX_RANGE_M) continue;
    const cosAngle = _toTarget.dot(_fwd) / dist;
    if (cosAngle < SEEKER_CONE_COS) continue;
    if (!hasTargetLineOfSight(state.position, t.position)) continue;
    // Prefer hostile drones/ships/sites over CVN-71 unless aiming directly at CVN, plus lock hysteresis
    const nonCarrierBias = !designated && t.kind !== 'carrier' ? 0.015 : 0;
    const lockBias = !designated && t.id === weapons.lockedTargetId ? 0.04 : 0;
    const score = cosAngle + nonCarrierBias + lockBias;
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
  if (
    state.crashed ||
    weapons.friendlyFirePenalty !== null ||
    weapons.cooldown > 0 ||
    weapons.missiles.length >= MAX_ACTIVE_MISSILES ||
    (!weapons.unlimitedAmmo && weapons.ammoRemaining <= 0)
  ) {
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
    checkedProvoke: false,
  };
  weapons.missiles.push(missile);
  weapons.trackedMissileId = missile.id;
  weapons.missileCamLingerSec = 0;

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

export function deployFlares(
  weapons: WeaponSystemState,
  state: FlightState,
  events?: WeaponEvent[],
): boolean {
  if (
    state.crashed ||
    state.onGround ||
    weapons.flareCooldown > 0 ||
    weapons.flaresRemaining <= 0
  ) {
    return false;
  }

  const acDef = getAircraftDef(state.aircraftId);
  if (acDef.flareDispensers.length === 0) {
    return false;
  }

  weapons.flaresRemaining = Math.max(0, weapons.flaresRemaining - 1);
  weapons.flareCooldown = FLARE_COOLDOWN_SEC;

  for (const offset of acDef.flareDispensers) {
    const side = offset[0] < 0 ? -1 : 1;
    _offset.set(offset[0], offset[1], offset[2]).applyQuaternion(state.quaternion);
    const position = state.position.clone().add(_offset);

    // Eject outward, downward, and slightly aft for rapid angular separation
    _desiredDir.set(side * 28, -16, 8).applyQuaternion(state.quaternion);
    const velocity = state.velocity.clone().add(_desiredDir);

    if (weapons.flares.length >= MAX_ACTIVE_FLARES) {
      weapons.flares.shift();
    }
    weapons.flares.push({
      id: weapons.nextMissileId++,
      position,
      velocity,
      age: 0,
      life: FLARE_LIFE_SEC,
      active: true,
    });
  }

  if (events) {
    events.push({
      type: 'flare-deploy',
      position: state.position.clone(),
      count: acDef.flareDispensers.length,
    });
  }
  return true;
}

function stepFlares(weapons: WeaponSystemState, dt: number, wind: Vector3 | undefined): void {
  if (weapons.flares.length === 0) return;
  const drag = Math.exp(-FLARE_DRAG_RATE * dt);
  for (const f of weapons.flares) {
    if (!f.active) continue;
    f.age += dt;
    if (f.age >= f.life) {
      f.active = false;
      continue;
    }
    if (wind) {
      f.velocity.sub(wind).multiplyScalar(drag).add(wind);
    } else {
      f.velocity.multiplyScalar(drag);
    }
    f.velocity.y -= GRAVITY * FLARE_GRAVITY_SCALE * dt;
    f.position.addScaledVector(f.velocity, dt);
    const surfaceY = Math.max(0, getTerrainHeight(f.position.x, f.position.z));
    if (f.position.y <= surfaceY) {
      f.position.y = surfaceY;
      f.active = false;
    }
  }
  compactActive(weapons.flares);
}

function findActiveFlareById(flares: readonly FlareEntity[], id: number): FlareEntity | null {
  for (const f of flares) {
    if (f.active && f.id === id) return f;
  }
  return null;
}

function findDecoyFlareForSam(
  weapons: WeaponSystemState,
  m: MissileState,
  state: FlightState,
): FlareEntity | null {
  if (weapons.flares.length === 0) return null;
  const speed = m.velocity.length();
  if (speed < 10) return null;
  _velDir.copy(m.velocity).divideScalar(speed);

  const maxRange = state.afterburner ? FLARE_DECOY_RANGE_AB_M : FLARE_DECOY_RANGE_DRY_M;
  const distToPlayer = m.position.distanceTo(state.position);
  let best: FlareEntity | null = null;
  let bestDist = Infinity;

  for (const f of weapons.flares) {
    if (!f.active || f.age < FLARE_ARM_SEC || f.age > FLARE_HOT_SEC) continue;
    _toTarget.copy(f.position).sub(m.position);
    const dist = _toTarget.length();
    if (dist < 1 || dist > maxRange) continue;
    if (_toTarget.dot(_velDir) / dist < SAM_GIMBAL_COS) continue;
    if (f.position.distanceTo(state.position) > FLARE_SEPARATION_MAX_M && dist >= distToPlayer) continue;
    if (!hasTargetLineOfSight(m.position, f.position)) continue;
    if (dist < bestDist) {
      bestDist = dist;
      best = f;
    }
  }
  return best;
}

/** Shared proportional navigation guidance for player AIM-9 and carrier Sea Sparrow SAMs. */
function guideMissileToward(
  m: MissileState,
  targetPos: Vector3,
  targetVel: Vector3,
  maxTurnAccel: number,
  gimbalCos: number,
  dt: number,
): boolean {
  const speed = m.velocity.length();
  if (speed < 10) return true;

  _velDir.copy(m.velocity).divideScalar(speed);
  _toTarget.copy(targetPos).sub(m.position);
  const dist = _toTarget.length();
  if (dist < 1) return true;

  // Drop seeker track if target breaks past gimbal cone
  if (_toTarget.dot(_velDir) / dist < gimbalCos) {
    m.targetId = null;
    return false;
  }

  const relClosing =
    -(
      (_toTarget.x * (targetVel.x - m.velocity.x) +
        _toTarget.y * (targetVel.y - m.velocity.y) +
        _toTarget.z * (targetVel.z - m.velocity.z)) /
      dist
    );
  const tGo = clamp(dist / Math.max(80, relClosing), 0.04, 4.0);

  _desiredDir
    .copy(targetPos)
    .addScaledVector(targetVel, 0.85 * tGo)
    .sub(m.position)
    .normalize();

  const cosAngle = clamp(_velDir.dot(_desiredDir), -1, 1);
  const angle = Math.acos(cosAngle);
  if (angle < 1e-4) return true;

  const maxStepAngle = (maxTurnAccel / Math.max(60, speed)) * dt;
  const turnAngle = Math.min(angle, maxStepAngle);

  _turnAxis.crossVectors(_velDir, _desiredDir);
  if (_turnAxis.lengthSq() < 1e-8) {
    _turnAxis.set(0, 1, 0);
  } else {
    _turnAxis.normalize();
  }

  _turnQuat.setFromAxisAngle(_turnAxis, turnAngle);
  m.velocity.applyQuaternion(_turnQuat);
  return true;
}

/** Shared rocket motor burn, air-relative drag, gravity, and orientation integration. */
function stepMissileKinematics(
  m: MissileState,
  thrustAccel: number,
  dragCoeff: number,
  wind: Vector3 | undefined,
  dt: number,
): void {
  if (m.burnRemaining > 0) {
    const burnDt = Math.min(dt, m.burnRemaining);
    m.burnRemaining -= burnDt;
    const speedNow = m.velocity.length();
    if (speedNow > 1) {
      _velDir.copy(m.velocity).divideScalar(speedNow);
    } else {
      _velDir.copy(_negZ).applyQuaternion(m.quaternion);
    }
    m.velocity.addScaledVector(_velDir, thrustAccel * burnDt);
  }

  _desiredDir.copy(m.velocity);
  if (wind) _desiredDir.sub(wind);
  const airSpeed = _desiredDir.length();
  if (airSpeed > 0.5) {
    m.velocity.addScaledVector(_desiredDir, -dragCoeff * airSpeed * dt);
  }
  m.velocity.y -= GRAVITY * dt;
}

function syncMissileOrientationAndAdvance(m: MissileState, dt: number): void {
  const nextSpeed = m.velocity.length();
  if (nextSpeed > 1) {
    _velDir.copy(m.velocity).divideScalar(nextSpeed);
    m.quaternion.setFromUnitVectors(_negZ, _velDir);
  }
  m.position.addScaledVector(m.velocity, dt);
}

function compactActive<T extends { active: boolean }>(list: T[]): void {
  let write = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i].active) list[write++] = list[i];
  }
  list.length = write;
}

function pickCiwsMount(targetWorld: Vector3, carrier: CarrierState, out: Vector3): void {
  const local = getCarrierLocalCoords(targetWorld.x, targetWorld.z, carrier);
  const spec = local.along > 0 || local.lateral < -4 ? CARRIER_CIWS_FWD_LOCAL : CARRIER_CIWS_AFT_LOCAL;
  carrierLocalToWorld(spec.along, spec.y, spec.lateral, carrier, out);
}

function updateCiwsAim(targetWorld: Vector3, mountWorld: Vector3, carrier: CarrierState): void {
  const mLocal = getCarrierLocalCoords(mountWorld.x, mountWorld.z, carrier);
  const tLocal = getCarrierLocalCoords(targetWorld.x, targetWorld.z, carrier);
  const dAlong = tLocal.along - mLocal.along;
  const dLat = tLocal.lateral - mLocal.lateral;
  const dY = targetWorld.y - mountWorld.y;
  carrier.ciwsAimYaw = Math.atan2(dLat, dAlong);
  carrier.ciwsAimPitch = clamp(Math.atan2(dY, Math.max(1, Math.hypot(dAlong, dLat))), -0.25, 1.35);
}

const _qInv = new Quaternion();
const _localDir = new Vector3();
const _aimDirWorld = new Vector3();

function spawnTracerRound(
  list: TracerRound[],
  origin: Vector3,
  dir: Vector3,
  speed: number,
  life: number,
  spreadRad: number,
  seed: number,
  baseVelocity?: Vector3,
): Vector3 {
  _desiredDir.copy(dir).normalize();
  const s1 = Math.sin(seed * 12.9898) * 43758.5453;
  const s2 = Math.cos(seed * 78.233) * 19341.123;
  const r1 = (s1 - Math.floor(s1)) * 2 - 1;
  const r2 = (s2 - Math.floor(s2)) * 2 - 1;
  _desiredDir.x += r1 * spreadRad;
  _desiredDir.y += r2 * spreadRad;
  _desiredDir.z += (r1 - r2) * 0.5 * spreadRad;
  _desiredDir.normalize();

  const vel = _desiredDir.clone().multiplyScalar(speed);
  if (baseVelocity) vel.add(baseVelocity);
  list.push({
    position: origin.clone(),
    velocity: vel,
    age: 0,
    life,
    active: true,
  });
  return _desiredDir;
}

function spawnCiwsTracer(
  weapons: WeaponSystemState,
  origin: Vector3,
  aimPoint: Vector3,
  spreadRad: number,
  seed: number,
): void {
  _desiredDir.copy(aimPoint).sub(origin);
  if (_desiredDir.lengthSq() < 1) return;
  spawnTracerRound(
    weapons.ciwsTracers,
    origin,
    _desiredDir,
    CIWS_TRACER_SPEED_MPS,
    CIWS_TRACER_LIFE_SEC,
    spreadRad,
    seed,
  );
}

function applyCarrierDamage(
  weapons: WeaponSystemState,
  carrier: CarrierState,
  hitPos: Vector3,
  events: WeaponEvent[],
): void {
  const dmg = damageCarrier(carrier, 1);
  syncCarrierTarget(weapons, carrier);
  if (dmg.sunkNow) {
    weapons.carrierBulletHits = 0;
    if (weapons.lockedTargetId === CARRIER_TARGET_ID) {
      weapons.lockedTargetId = null;
      weapons.lockStrength = 0;
    }
    if (weapons.designatedTargetId === CARRIER_TARGET_ID) {
      weapons.designatedTargetId = null;
    }
    if (weapons.turretTargetId === CARRIER_TARGET_ID) {
      weapons.turretTargetId = null;
    }
    weapons.kills++;
  }
  events.push({
    type: 'impact',
    position: hitPos,
    kind: 'target',
    targetKind: 'carrier',
    destroyed: dmg.sunkNow,
    hpRemaining: carrier.hp,
    maxHp: carrier.maxHp,
  });
}

function destroyPointTarget(
  weapons: WeaponSystemState,
  hitTarget: TargetEntity,
  hitPos: Vector3,
  events: WeaponEvent[],
): void {
  hitTarget.hp = 0;
  hitTarget.bulletHits = 0;
  hitTarget.alive = false;
  hitTarget.respawnTimer = TARGET_RESPAWN_SEC[hitTarget.kind];
  if (weapons.lockedTargetId === hitTarget.id) {
    weapons.lockedTargetId = null;
    weapons.lockStrength = 0;
  }
  if (weapons.designatedTargetId === hitTarget.id) {
    weapons.designatedTargetId = null;
  }
  if (weapons.turretTargetId === hitTarget.id) {
    weapons.turretTargetId = null;
  }
  weapons.kills++;
  events.push({
    type: 'impact',
    position: hitPos,
    kind: 'target',
    targetKind: hitTarget.kind,
    destroyed: true,
    hpRemaining: 0,
    maxHp: hitTarget.maxHp,
  });
}

function destroyTrafficAircraft(
  weapons: WeaponSystemState,
  traffic: TrafficAircraft,
  events: WeaponEvent[],
): void {
  traffic.alive = false;
  traffic.bulletHits = 0;
  weapons.friendlyFirePenalty ??= `SHOT DOWN TRAFFIC (${traffic.callsign})`;
  events.push({
    type: 'impact',
    position: traffic.position.clone(),
    kind: 'traffic',
    trafficCallsign: traffic.callsign,
    trafficKind: traffic.kind,
    destroyed: true,
  });
}

function stepCarrierDefense(
  weapons: WeaponSystemState,
  state: FlightState,
  carrier: CarrierState,
  dt: number,
  wind: Vector3 | undefined,
  events: WeaponEvent[],
): void {
  // 1. Update airborne Sea Sparrow SAMs (even if CVN just sank)
  for (const m of weapons.enemyMissiles) {
    if (!m.active) continue;
    m.age += dt;
    if (m.age >= SAM_MAX_AGE_SEC) {
      m.active = false;
      continue;
    }

    _prevPos.copy(m.position);
    stepMissileKinematics(m, SAM_THRUST_ACCEL, SAM_DRAG_COEFF, wind, dt);

    let decoyFlare: FlareEntity | null = null;
    if (m.targetId === 'player' && !state.crashed && m.age > 0.12) {
      const lured = findDecoyFlareForSam(weapons, m, state);
      if (lured) {
        m.targetId = `${FLARE_TARGET_PREFIX}${lured.id}`;
        decoyFlare = lured;
      } else if (!hasTargetLineOfSight(m.position, state.position)) {
        m.targetId = null;
      } else {
        guideMissileToward(m, state.position, state.velocity, SAM_MAX_TURN_ACCEL, SAM_GIMBAL_COS, dt);
      }
    } else if (m.targetId?.startsWith(FLARE_TARGET_PREFIX)) {
      decoyFlare = findActiveFlareById(weapons.flares, Number(m.targetId.slice(FLARE_TARGET_PREFIX.length)));
      if (!decoyFlare) {
        m.targetId = null;
      }
    }

    if (decoyFlare) {
      guideMissileToward(m, decoyFlare.position, decoyFlare.velocity, SAM_MAX_TURN_ACCEL, SAM_GIMBAL_COS, dt);
    }

    syncMissileOrientationAndAdvance(m, dt);

    if (
      decoyFlare &&
      distPointToSegmentSq(
        decoyFlare.position.x,
        decoyFlare.position.y,
        decoyFlare.position.z,
        _prevPos.x,
        _prevPos.y,
        _prevPos.z,
        m.position.x,
        m.position.y,
        m.position.z,
      ) <=
        SAM_PROX_RADIUS_M * SAM_PROX_RADIUS_M
    ) {
      m.active = false;
      decoyFlare.active = false;
      events.push({
        type: 'impact',
        position: decoyFlare.position.clone(),
        kind: 'decoy',
      });
      continue;
    }

    if (
      !state.crashed &&
      !(state.onGround && state.onCarrier) &&
      distPointToSegmentSq(
        state.position.x,
        state.position.y,
        state.position.z,
        _prevPos.x,
        _prevPos.y,
        _prevPos.z,
        m.position.x,
        m.position.y,
        m.position.z,
      ) <=
        SAM_PROX_RADIUS_M * SAM_PROX_RADIUS_M
    ) {
      m.active = false;
      crashAircraft(state, state.position.y, 'SHOT DOWN BY CVN-71', !state.onGround);
      events.push({
        type: 'impact',
        position: state.position.clone(),
        kind: 'player',
      });
      continue;
    }

    const terrainY = getTerrainHeight(m.position.x, m.position.z);
    const surfaceY = Math.max(0, terrainY);
    if (m.position.y <= surfaceY && m.age > 0.2) {
      m.position.y = surfaceY;
      m.active = false;
      events.push({
        type: 'impact',
        position: m.position.clone(),
        kind: terrainY <= 0 ? 'water' : 'ground',
      });
    }
  }
  compactActive(weapons.enemyMissiles);

  // 2. Step CIWS tracer bolts & check player flak hits
  for (const tr of weapons.ciwsTracers) {
    if (!tr.active) continue;
    tr.age += dt;
    if (tr.age >= tr.life) {
      tr.active = false;
      continue;
    }
    _tracerPrev.copy(tr.position);
    tr.position.addScaledVector(tr.velocity, dt);

    if (
      !state.crashed &&
      !state.onGround &&
      distPointToSegmentSq(
        state.position.x,
        state.position.y,
        state.position.z,
        _tracerPrev.x,
        _tracerPrev.y,
        _tracerPrev.z,
        tr.position.x,
        tr.position.y,
        tr.position.z,
      ) <=
        CIWS_PLAYER_HIT_RADIUS_M * CIWS_PLAYER_HIT_RADIUS_M
    ) {
      tr.active = false;
      weapons.playerFlakHits++;
      weapons.playerFlakDecay = 0;
      if (weapons.playerFlakHits >= CIWS_PLAYER_MAX_HITS) {
        crashAircraft(state, state.position.y, 'SHOT DOWN BY CVN-71', !state.onGround);
        events.push({
          type: 'impact',
          position: state.position.clone(),
          kind: 'player',
        });
      }
      continue;
    }

    const surfaceY = Math.max(0, getTerrainHeight(tr.position.x, tr.position.z));
    if (tr.position.y <= surfaceY) {
      tr.active = false;
    }
  }
  compactActive(weapons.ciwsTracers);

  if (weapons.playerFlakHits > 0) {
    weapons.playerFlakDecay += dt;
    if (weapons.playerFlakDecay >= CIWS_FLAK_DECAY_SEC) {
      weapons.playerFlakHits = 0;
      weapons.playerFlakDecay = 0;
    }
  }

  carrier.alertTimer = Math.max(0, carrier.alertTimer - dt);
  carrier.samCooldown = Math.max(0, carrier.samCooldown - dt);
  carrier.ciwsCooldown = Math.max(0, carrier.ciwsCooldown - dt);
  carrier.ciwsFiring = false;
  weapons.ciwsWarning = false;

  if (carrier.sunk || state.crashed) {
    if (carrier.sunk) carrier.alertTimer = 0;
    carrier.ciwsTargetId = null;
    carrier.ciwsTrackSec = 0;
    weapons.carrierHostile = carrier.alertTimer > 0 && !carrier.sunk;
    weapons.missileWarning = !state.crashed && weapons.enemyMissiles.some((m) => m.active && m.targetId === 'player');
    return;
  }

  weapons.carrierHostile = carrier.alertTimer > 0;
  if (carrier.alertTimer > 0) {
    _carrierAimPos.set(carrier.position.x, CARRIER_DECK_Y + 4, carrier.position.z);

    // 3A. Phalanx CIWS: prioritize incoming player missiles first, then close attacking aircraft
    let threatMissile: MissileState | null = null;
    let bestMissileDistSq = CIWS_MISSILE_RANGE_M * CIWS_MISSILE_RANGE_M;
    for (const pm of weapons.missiles) {
      if (!pm.active || pm.age < 0.08) continue;
      const dSq = pm.position.distanceToSquared(_carrierAimPos);
      if (dSq < bestMissileDistSq) {
        bestMissileDistSq = dSq;
        threatMissile = pm;
      }
    }

    if (threatMissile) {
      const idStr = String(threatMissile.id);
      if (carrier.ciwsTargetId !== idStr) {
        carrier.ciwsTargetId = idStr;
        carrier.ciwsTrackSec = Math.min(0, carrier.ciwsTrackSec);
      }
      carrier.ciwsTrackSec += dt;
      pickCiwsMount(threatMissile.position, carrier, _mountPos);
      updateCiwsAim(threatMissile.position, _mountPos, carrier);
      carrier.ciwsFiring = true;

      if (carrier.ciwsCooldown <= 0) {
        carrier.ciwsCooldown = CIWS_FIRE_INTERVAL_SEC;
        const leadT = Math.sqrt(bestMissileDistSq) / CIWS_TRACER_SPEED_MPS;
        _leadPos.copy(threatMissile.position).addScaledVector(threatMissile.velocity, leadT);
        spawnCiwsTracer(weapons, _mountPos, _leadPos, CIWS_SPREAD_RAD * 0.6, weapons.nextMissileId + carrier.phase * 100 + threatMissile.age * 60);
      }

      if (carrier.ciwsTrackSec >= CIWS_INTERCEPT_SEC) {
        threatMissile.active = false;
        noteTrackedMissileImpact(weapons, threatMissile.id, threatMissile.position);
        carrier.ciwsTargetId = null;
        carrier.ciwsTrackSec = CIWS_REACQUIRE_DELAY_SEC;
        events.push({
          type: 'impact',
          position: threatMissile.position.clone(),
          kind: 'intercept',
        });
      }
    } else if (
      !state.onGround &&
      state.position.distanceToSquared(_carrierAimPos) <= CIWS_AA_RANGE_M * CIWS_AA_RANGE_M &&
      hasTargetLineOfSight(_carrierAimPos, state.position)
    ) {
      carrier.ciwsTargetId = 'player';
      carrier.ciwsTrackSec = 0;
      pickCiwsMount(state.position, carrier, _mountPos);
      const dist = _mountPos.distanceTo(state.position);
      _leadPos.copy(state.position).addScaledVector(state.velocity, (dist / CIWS_TRACER_SPEED_MPS) * 0.92);
      updateCiwsAim(_leadPos, _mountPos, carrier);
      carrier.ciwsFiring = true;
      weapons.ciwsWarning = true;

      if (carrier.ciwsCooldown <= 0) {
        carrier.ciwsCooldown = CIWS_FIRE_INTERVAL_SEC;
        spawnCiwsTracer(weapons, _mountPos, _leadPos, CIWS_SPREAD_RAD, weapons.nextMissileId + carrier.phase * 100 + state.position.x * 0.13);
      }
    } else {
      carrier.ciwsTargetId = null;
      carrier.ciwsTrackSec = Math.max(0, carrier.ciwsTrackSec - dt);
    }

    // 3B. Sea Sparrow SAM defense
    const distToPlayer = state.position.distanceTo(_carrierAimPos);
    if (
      !state.onGround &&
      carrier.samCooldown <= 0 &&
      weapons.enemyMissiles.length < SAM_MAX_ACTIVE &&
      distToPlayer >= SAM_MIN_RANGE_M &&
      distToPlayer <= SAM_MAX_RANGE_M
    ) {
      carrierLocalToWorld(CARRIER_SAM_LOCAL.along, CARRIER_SAM_LOCAL.y, CARRIER_SAM_LOCAL.lateral, carrier, _mountPos);
      if (hasTargetLineOfSight(_mountPos, state.position)) {
        const samDir = _desiredDir.copy(state.position).sub(_mountPos).normalize();
        samDir.y = Math.max(samDir.y + 0.28, 0.34);
        samDir.normalize();

        const samVel = samDir.clone().multiplyScalar(68).add(carrier.velocity);
        const samQuat = new Quaternion().setFromUnitVectors(_negZ, samDir);
        weapons.enemyMissiles.push({
          id: weapons.nextMissileId++,
          stationIndex: 0,
          position: _mountPos.clone(),
          velocity: samVel,
          quaternion: samQuat,
          age: 0,
          burnRemaining: SAM_BURN_SEC,
          targetId: 'player',
          active: true,
        });
        carrier.samCooldown = SAM_COOLDOWN_SEC;
        events.push({
          type: 'launch',
          position: _mountPos.clone(),
          direction: samDir.clone(),
          stationIndex: 0,
          hostile: true,
        });
      }
    }
  } else {
    carrier.ciwsTargetId = null;
    carrier.ciwsTrackSec = 0;
  }

  weapons.missileWarning = !state.crashed && weapons.enemyMissiles.some((m) => m.active && m.targetId === 'player');
}

const MANUAL_TRAFFIC_CONE_COS = Math.cos(24 * DEG2RAD);
const BORE_TRAFFIC_MISSILE_COS = Math.cos(14 * DEG2RAD);

function solveTurretAimSolution(
  targetPos: Vector3,
  targetVel: Vector3,
  state: FlightState,
  minPitchRad: number,
  maxForwardCos = -1,
): { dist: number; yaw: number; pitch: number } | null {
  const dist = targetPos.distanceTo(state.position);
  if (dist < 12 || dist > TURRET_MAX_RANGE_M) return null;
  if (!hasTargetLineOfSight(state.position, targetPos)) return null;

  const leadT = dist / TURRET_BULLET_SPEED_MPS;
  _leadPos
    .copy(targetPos)
    .addScaledVector(targetVel, leadT)
    .addScaledVector(state.velocity, -leadT * 0.6);
  _localDir.copy(_leadPos).sub(state.position).applyQuaternion(_qInv);
  const len = _localDir.length();
  if (len < 1e-3) return null;
  _localDir.divideScalar(len);
  if (maxForwardCos > -1 && -_localDir.z < maxForwardCos) return null;
  const pitch = Math.asin(clamp(_localDir.y, -1, 1));
  if (pitch < minPitchRad || pitch > TURRET_MAX_PITCH) return null;
  return { dist, yaw: Math.atan2(_localDir.x, -_localDir.z), pitch };
}

function findTurretTarget(
  weapons: WeaponSystemState,
  state: FlightState,
  minPitchRad: number,
  suppressCarrierAutoLock: boolean,
): { target: TargetEntity; dist: number; yaw: number; pitch: number } | null {
  _qInv.copy(state.quaternion).invert();

  const tryTarget = (t: TargetEntity | null) => {
    if (!t || !t.alive) return null;
    const sol = solveTurretAimSolution(t.position, t.velocity, state, minPitchRad);
    return sol ? { target: t, ...sol } : null;
  };

  const designated = getDesignatedTarget(weapons);
  if (designated) {
    return tryTarget(designated);
  }
  const locked = getLockedTarget(weapons);
  if (locked) {
    const res = tryTarget(locked);
    if (res) return res;
  }

  let best: { target: TargetEntity; dist: number; yaw: number; pitch: number } | null = null;
  for (const t of weapons.targets) {
    if (!t.alive) continue;
    if (suppressCarrierAutoLock && t.kind === 'carrier') continue;
    const candidate = tryTarget(t);
    if (candidate && (!best || candidate.dist < best.dist)) {
      best = candidate;
    }
  }
  return best;
}

function findManualTrafficAim(
  state: FlightState,
  ambient: AmbientState,
  minPitchRad: number,
): { dist: number; yaw: number; pitch: number } | null {
  _qInv.copy(state.quaternion).invert();
  let best: { dist: number; yaw: number; pitch: number } | null = null;
  for (const t of ambient.traffic) {
    if (!t.alive) continue;
    const sol = solveTurretAimSolution(t.position, t.velocity, state, minPitchRad, MANUAL_TRAFFIC_CONE_COS);
    if (sol && (!best || sol.dist < best.dist)) {
      best = sol;
    }
  }
  return best;
}

function updateTurretAndBullets(
  weapons: WeaponSystemState,
  state: FlightState,
  dt: number,
  carrier: CarrierState | undefined,
  suppressCarrierAutoLock: boolean,
  turretFireHeld: boolean,
  events: WeaponEvent[],
  ambient?: AmbientState,
): void {
  weapons.turretCooldown = Math.max(0, weapons.turretCooldown - dt);
  weapons.turretFiring = false;

  const turretMount = getAircraftDef(state.aircraftId).turretMount;
  const hasGunAmmo = weapons.unlimitedAmmo || weapons.gunAmmoRemaining > 0;
  if (turretMount) {
    const minPitch = state.onGround ? TURRET_MIN_PITCH_GND : TURRET_MIN_PITCH_AIR;
    const manualAllowed = hasGunAmmo && turretFireHeld && weapons.friendlyFirePenalty === null;
    const solution =
      state.crashed || !hasGunAmmo
        ? null
        : findTurretTarget(weapons, state, minPitch, suppressCarrierAutoLock);
    const manualTraffic =
      !state.crashed && manualAllowed && !solution && ambient?.enabled
        ? findManualTrafficAim(state, ambient, minPitch)
        : null;

    weapons.turretTargetId = solution ? solution.target.id : null;
    const desiredYaw = solution ? solution.yaw : manualTraffic ? manualTraffic.yaw : 0;
    const desiredPitch = solution ? solution.pitch : manualTraffic ? manualTraffic.pitch : 0.02;

    const maxSlew = TURRET_SLEW_RATE * dt;
    const yawDiff = wrapAngleRad(desiredYaw - weapons.turretYaw);
    weapons.turretYaw = wrapAngleRad(
      weapons.turretYaw + clamp(yawDiff, -maxSlew, maxSlew),
    );
    const pitchDiff = desiredPitch - weapons.turretPitch;
    weapons.turretPitch = clamp(
      weapons.turretPitch + clamp(pitchDiff, -maxSlew, maxSlew),
      minPitch,
      TURRET_MAX_PITCH,
    );

    const cosP = Math.cos(weapons.turretPitch);
    _aimDirWorld
      .set(
        Math.sin(weapons.turretYaw) * cosP,
        Math.sin(weapons.turretPitch),
        -Math.cos(weapons.turretYaw) * cosP,
      )
      .applyQuaternion(state.quaternion)
      .normalize();

    const aimErr = Math.hypot(wrapAngleRad(desiredYaw - weapons.turretYaw), desiredPitch - weapons.turretPitch);
    const carrierAutoAllowed =
      solution?.target.kind !== 'carrier' ||
      weapons.designatedTargetId === CARRIER_TARGET_ID ||
      weapons.carrierHostile;
    const autoFire =
      hasGunAmmo &&
      weapons.turretMode === 'auto' &&
      weapons.friendlyFirePenalty === null &&
      !state.onGround &&
      solution !== null &&
      carrierAutoAllowed &&
      solution.dist <= TURRET_AUTO_RANGE_M &&
      aimErr <= 0.16;

    if (!state.crashed && weapons.friendlyFirePenalty === null && hasGunAmmo && (manualAllowed || autoFire)) {
      weapons.turretFiring = true;
      if (weapons.turretCooldown <= 0) {
        weapons.turretCooldown = TURRET_FIRE_INTERVAL_SEC;
        if (!weapons.unlimitedAmmo) {
          weapons.gunAmmoRemaining = Math.max(0, weapons.gunAmmoRemaining - 1);
        }
        _mountPos.set(turretMount[0], turretMount[1], turretMount[2]).applyQuaternion(state.quaternion).add(state.position);
        _mountPos.addScaledVector(_aimDirWorld, 1.15);

        const shotDir = spawnTracerRound(
          weapons.playerBullets,
          _mountPos,
          _aimDirWorld,
          TURRET_BULLET_SPEED_MPS,
          TURRET_BULLET_LIFE_SEC,
          TURRET_SPREAD_RAD,
          weapons.nextMissileId + weapons.playerBullets.length * 17 + weapons.turretYaw * 90 + state.position.x * 0.3,
          state.velocity,
        );
        weapons.nextMissileId++;
        events.push({
          type: 'turret-fire',
          position: _mountPos.clone(),
          direction: shotDir.clone(),
        });

        if (carrier && !carrier.sunk && !state.onGround && (!solution || solution.target.kind === 'carrier')) {
          _carrierAimPos.set(carrier.position.x, CARRIER_DECK_Y + 3, carrier.position.z);
          _toTarget.copy(_carrierAimPos).sub(_mountPos);
          const dist = _toTarget.length();
          if (
            dist > 25 &&
            dist <= 2600 &&
            _toTarget.dot(_aimDirWorld) / dist >= PROVOKE_CONE_COS &&
            hasTargetLineOfSight(_mountPos, _carrierAimPos)
          ) {
            provokeCarrier(carrier);
          }
        }
      }
    }
  } else {
    weapons.turretTargetId = null;
    weapons.turretYaw = 0;
    weapons.turretPitch = 0.02;
  }

  for (const b of weapons.playerBullets) {
    if (!b.active) continue;
    b.age += dt;
    if (b.age >= b.life) {
      b.active = false;
      continue;
    }

    _tracerPrev.copy(b.position);
    b.position.addScaledVector(b.velocity, dt);

    const carrierHit =
      carrier && !carrier.sunk
        ? getCarrierHitboxCollision(
            _tracerPrev.x,
            _tracerPrev.y,
            _tracerPrev.z,
            b.position.x,
            b.position.y,
            b.position.z,
            carrier,
            { padXZ: 0.75, padY: 0.35, includeIsland: true, includeDeck: true, includeHull: true },
          )
        : null;

    if (carrierHit && carrier) {
      b.active = false;
      const hitPos = new Vector3(carrierHit.hitX, carrierHit.hitY, carrierHit.hitZ);
      provokeCarrier(carrier);
      weapons.carrierBulletHits++;
      if (weapons.carrierBulletHits >= TURRET_CARRIER_HITS_PER_HP) {
        weapons.carrierBulletHits = 0;
        applyCarrierDamage(weapons, carrier, hitPos, events);
      } else {
        events.push({
          type: 'impact',
          position: hitPos,
          kind: 'bullet-hit',
          targetKind: 'carrier',
        });
      }
      continue;
    }

    let hitTarget: TargetEntity | null = null;
    for (const t of weapons.targets) {
      if (!t.alive || t.kind === 'carrier') continue;
      const r = Math.max(8, t.hitRadius * 0.85);
      if (
        distPointToSegmentSq(
          t.position.x,
          t.position.y,
          t.position.z,
          _tracerPrev.x,
          _tracerPrev.y,
          _tracerPrev.z,
          b.position.x,
          b.position.y,
          b.position.z,
        ) <=
        r * r
      ) {
        hitTarget = t;
        break;
      }
    }

    if (hitTarget) {
      b.active = false;
      hitTarget.bulletHits++;
      const hitsNeeded = TURRET_HITS_TO_KILL[hitTarget.kind as Exclude<TargetKind, 'carrier'>];
      if (hitTarget.bulletHits >= hitsNeeded) {
        destroyPointTarget(weapons, hitTarget, hitTarget.position.clone(), events);
      } else {
        events.push({
          type: 'impact',
          position: hitTarget.position.clone(),
          kind: 'bullet-hit',
          targetKind: hitTarget.kind,
        });
      }
      continue;
    }

    if (ambient?.enabled) {
      let hitTraffic: TrafficAircraft | null = null;
      for (const t of ambient.traffic) {
        if (!t.alive) continue;
        const r = Math.max(8, t.hitRadius * 0.85);
        if (
          distPointToSegmentSq(
            t.position.x,
            t.position.y,
            t.position.z,
            _tracerPrev.x,
            _tracerPrev.y,
            _tracerPrev.z,
            b.position.x,
            b.position.y,
            b.position.z,
          ) <=
          r * r
        ) {
          hitTraffic = t;
          break;
        }
      }
      if (hitTraffic) {
        b.active = false;
        hitTraffic.bulletHits++;
        if (hitTraffic.bulletHits >= hitTraffic.maxBulletHits) {
          destroyTrafficAircraft(weapons, hitTraffic, events);
        } else {
          events.push({
            type: 'impact',
            position: hitTraffic.position.clone(),
            kind: 'bullet-hit',
            trafficCallsign: hitTraffic.callsign,
            trafficKind: hitTraffic.kind,
            destroyed: false,
          });
        }
        continue;
      }
    }

    const surfaceY = Math.max(0, getTerrainHeight(b.position.x, b.position.z));
    if (b.position.y <= surfaceY && b.age > 0.05) {
      b.active = false;
    }
  }
  compactActive(weapons.playerBullets);
}

export function stepWeapons(
  weapons: WeaponSystemState,
  state: FlightState,
  dt: number,
  wind?: Vector3,
  carrier?: CarrierState,
  suppressCarrierAutoLock = false,
  turretFireHeld = false,
  ambient?: AmbientState,
): WeaponEvent[] {
  const events: WeaponEvent[] = [];
  if (!Number.isFinite(dt) || dt <= 0) return events;

  if (weapons.aircraftId !== state.aircraftId) {
    resetWeapons(weapons, state.aircraftId);
  }

  if (carrier) {
    syncCarrierTarget(weapons, carrier);
  }

  weapons.cooldown = Math.max(0, weapons.cooldown - dt);
  weapons.flareCooldown = Math.max(0, weapons.flareCooldown - dt);
  weapons.missileCamLingerSec = Math.max(0, weapons.missileCamLingerSec - dt);

  for (const t of weapons.targets) {
    if (t.kind === 'carrier') continue;
    if (t.alive) {
      t.phase += t.angularSpeed * dt;
      syncTargetKinematics(t);
    } else {
      t.respawnTimer -= dt;
      if (t.respawnTimer <= 0) {
        t.alive = true;
        t.hp = t.maxHp;
        t.bulletHits = 0;
        t.respawnTimer = 0;
        t.phase += 1.6;
        syncTargetKinematics(t);
      }
    }
  }

  updateSeeker(weapons, state, dt, suppressCarrierAutoLock);

  if (carrier && !carrier.sunk) {
    _carrierAimPos.set(carrier.position.x, CARRIER_DECK_Y + 3, carrier.position.z);
  }

  for (const m of weapons.missiles) {
    if (!m.active) continue;

    // Provoke carrier defense only if missile is locked on CVN-71 or fired unguided directly at CVN-71
    if (!m.checkedProvoke) {
      m.checkedProvoke = true;
      if (carrier && !carrier.sunk) {
        if (m.targetId === CARRIER_TARGET_ID) {
          provokeCarrier(carrier);
        } else if (m.targetId === null && !state.onGround) {
          _toTarget.copy(_carrierAimPos).sub(m.position);
          const dist = _toTarget.length();
          const speed = m.velocity.length();
          if (
            dist > 30 &&
            dist <= PROVOKE_MAX_RANGE_M &&
            speed > 1 &&
            _toTarget.dot(m.velocity) / (dist * speed) >= PROVOKE_CONE_COS &&
            hasTargetLineOfSight(m.position, _carrierAimPos)
          ) {
            provokeCarrier(carrier);
          }
        }
      }
    }

    m.age += dt;
    if (m.age >= MISSILE_MAX_AGE_SEC) {
      m.active = false;
      continue;
    }

    _prevPos.copy(m.position);
    stepMissileKinematics(m, MISSILE_THRUST_ACCEL, MISSILE_DRAG_COEFF, wind, dt);

    // Proportional navigation steering after brief pylon clearance
    if (m.age > 0.08) {
      const target = findAliveTargetById(weapons.targets, m.targetId);
      if (!target) {
        m.targetId = null;
        if (ambient?.enabled) {
          const speedNow = m.velocity.length();
          if (speedNow > 1) {
            let boreTraffic: TrafficAircraft | null = null;
            let bestCos = BORE_TRAFFIC_MISSILE_COS;
            for (const t of ambient.traffic) {
              if (!t.alive) continue;
              _toTarget.copy(t.position).sub(m.position);
              const d = _toTarget.length();
              if (d < 15 || d > 1800) continue;
              const cosAngle = _toTarget.dot(m.velocity) / (d * speedNow);
              if (cosAngle >= bestCos && hasTargetLineOfSight(m.position, t.position)) {
                bestCos = cosAngle;
                boreTraffic = t;
              }
            }
            if (boreTraffic) {
              guideMissileToward(m, boreTraffic.position, boreTraffic.velocity, MISSILE_MAX_TURN_ACCEL, MISSILE_GIMBAL_COS, dt);
            }
          }
        }
      } else {
        guideMissileToward(m, target.position, target.velocity, MISSILE_MAX_TURN_ACCEL, MISSILE_GIMBAL_COS, dt);
      }
    }

    syncMissileOrientationAndAdvance(m, dt);

    // 1. Check CVN-71 3D hull/deck/island collision (with deck launch clearance guard)
    const canHitCarrier = carrier !== undefined && !carrier.sunk && (m.age > 0.08 || m.position.y < CARRIER_DECK_Y - 0.2);
    const carrierHit = canHitCarrier
      ? getCarrierHitboxCollision(_prevPos.x, _prevPos.y, _prevPos.z, m.position.x, m.position.y, m.position.z, carrier, {
          padXZ: 1.2,
          padY: 0.45,
          includeIsland: true,
          includeDeck: true,
          includeHull: true,
        })
      : null;

    if (carrierHit && carrier) {
      m.active = false;
      const hitPt = new Vector3(carrierHit.hitX, carrierHit.hitY, carrierHit.hitZ);
      noteTrackedMissileImpact(weapons, m.id, hitPt);
      applyCarrierDamage(weapons, carrier, hitPt, events);
      continue;
    }

    // 2. Swept proximity-fuse point target check (non-carrier targets)
    let hitTarget: TargetEntity | null = null;
    for (const t of weapons.targets) {
      if (!t.alive || t.kind === 'carrier') continue;
      if (
        distPointToSegmentSq(
          t.position.x,
          t.position.y,
          t.position.z,
          _prevPos.x,
          _prevPos.y,
          _prevPos.z,
          m.position.x,
          m.position.y,
          m.position.z,
        ) <=
        t.hitRadius * t.hitRadius
      ) {
        hitTarget = t;
        break;
      }
    }

    if (hitTarget) {
      m.active = false;
      noteTrackedMissileImpact(weapons, m.id, hitTarget.position);
      destroyPointTarget(weapons, hitTarget, hitTarget.position.clone(), events);
      continue;
    }

    if (ambient?.enabled) {
      let hitTraffic: TrafficAircraft | null = null;
      for (const t of ambient.traffic) {
        if (!t.alive) continue;
        if (
          distPointToSegmentSq(
            t.position.x,
            t.position.y,
            t.position.z,
            _prevPos.x,
            _prevPos.y,
            _prevPos.z,
            m.position.x,
            m.position.y,
            m.position.z,
          ) <=
          t.hitRadius * t.hitRadius
        ) {
          hitTraffic = t;
          break;
        }
      }
      if (hitTraffic) {
        m.active = false;
        noteTrackedMissileImpact(weapons, m.id, hitTraffic.position);
        destroyTrafficAircraft(weapons, hitTraffic, events);
        continue;
      }
    }

    // 3. Terrain / ocean surface collision (short clearance guard right off ground launch)
    const terrainY = getTerrainHeight(m.position.x, m.position.z);
    const surfaceY = Math.max(0, terrainY);
    if (m.position.y <= surfaceY && (m.age > 0.06 || m.position.y < surfaceY - 0.5)) {
      m.position.y = surfaceY;
      m.active = false;
      noteTrackedMissileImpact(weapons, m.id, m.position);
      events.push({
        type: 'impact',
        position: m.position.clone(),
        kind: terrainY <= 0 ? 'water' : 'ground',
      });
    }
  }

  updateTurretAndBullets(weapons, state, dt, carrier, suppressCarrierAutoLock, turretFireHeld, events, ambient);
  stepFlares(weapons, dt, wind);

  if (carrier) {
    stepCarrierDefense(weapons, state, carrier, dt, wind, events);
    compactActive(weapons.flares);
  } else {
    weapons.missileWarning = false;
    weapons.ciwsWarning = false;
    weapons.carrierHostile = false;
  }

  compactActive(weapons.missiles);
  return events;
}
