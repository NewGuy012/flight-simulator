import { Vector3 } from 'three';
import { getAircraftDef, isWaterBomberCapable } from './aircraft';
import { CARRIER_DECK_Y, carrierLocalToWorld, type CarrierState } from './carrier';
import { clamp, compactActive, GRAVITY } from './math';
import type { FlightState } from './physics';
import { AIRFIELDS, getTerrainHeight, getTowerPosition, MT_PYRE_POS, sampleAlpineWater } from './terrain';

export const WATER_TANK_CAPACITY_KG = 350;
const SCOOP_MAX_AGL_M = 4.6;
const SCOOP_MIN_KT = 45;
const SCOOP_MAX_KT = 108;
const SCOOP_MAX_ROLL_DEG = 18;
const SCOOP_MAX_PITCH_DEG = 14;
const SCOOP_FILL_RATE_PER_SEC = 0.34;
const SCOOP_DRAG_N = 850;
const DROP_RELEASE_SEC = 1.4;
const DROP_PACKET_INTERVAL_SEC = 0.055;
const FIRE_HIT_RADIUS_PAD_M = 48;

const TOWER_POS = getTowerPosition(AIRFIELDS[0]);
const _dropFwd = new Vector3();
const _dropOffset = new Vector3();

interface WildfireSpec {
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly z: number;
  readonly baseRadiusM: number;
  readonly maxRadiusM: number;
}

export const WILDFIRE_SPECS: readonly WildfireSpec[] = [
  { id: 'fire-vly-west', label: 'VALLEY WEST FIRE', x: -740, z: -260, baseRadiusM: 46, maxRadiusM: 76 },
  { id: 'fire-vly-south', label: 'VALLEY SOUTH FIRE', x: 560, z: 720, baseRadiusM: 48, maxRadiusM: 80 },
  { id: 'fire-rdg-north', label: 'RIDGE NORTH FIRE', x: 2150, z: -2220, baseRadiusM: 46, maxRadiusM: 78 },
];

interface WildfireZone {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly maxRadiusM: number;
  radiusM: number;
  intensity: number;
  extinguished: boolean;
}

interface WaterDropPacket {
  readonly position: Vector3;
  readonly velocity: Vector3;
  age: number;
  active: boolean;
}

export interface FirefightingEvent {
  readonly type:
    | 'scoop-start'
    | 'tank-full'
    | 'drop-start'
    | 'fire-hit'
    | 'fire-extinguished'
    | 'volcano-steam'
    | 'tower-wash'
    | 'carrier-wash';
  readonly position: Vector3;
  readonly fireLabel?: string;
}

export interface FirefightingState {
  active: boolean;
  tankLoadFrac: number;
  scooping: boolean;
  dropping: boolean;
  dropTimerSec: number;
  dropEmitAcc: number;
  extraMassKg: number;
  extraDragN: number;
  fires: WildfireZone[];
  drops: WaterDropPacket[];
  extinguishedCount: number;
  wasFullSignaled: boolean;
  specialEventCooldownSec: number;
}

function buildFires(fireIds?: readonly string[]): WildfireZone[] {
  const specs = fireIds ? WILDFIRE_SPECS.filter((s) => fireIds.includes(s.id)) : WILDFIRE_SPECS;
  return specs.map((s) => ({
    label: s.label,
    x: s.x,
    y: Math.max(0, getTerrainHeight(s.x, s.z)),
    z: s.z,
    maxRadiusM: s.maxRadiusM,
    radiusM: s.baseRadiusM,
    intensity: 1,
    extinguished: false,
  }));
}

export function createFirefightingState(active = false): FirefightingState {
  return {
    active,
    tankLoadFrac: 0,
    scooping: false,
    dropping: false,
    dropTimerSec: 0,
    dropEmitAcc: 0,
    extraMassKg: 0,
    extraDragN: 0,
    fires: buildFires(),
    drops: [],
    extinguishedCount: 0,
    wasFullSignaled: false,
    specialEventCooldownSec: 0,
  };
}

export function resetFirefighting(
  ff: FirefightingState,
  opts?: { active?: boolean; initialLoadFrac?: number; fireIds?: readonly string[] },
): void {
  const active = opts?.active ?? false;
  const initLoad = clamp(opts?.initialLoadFrac ?? 0, 0, 1);
  ff.active = active;
  ff.tankLoadFrac = active ? initLoad : 0;
  ff.scooping = false;
  ff.dropping = false;
  ff.dropTimerSec = 0;
  ff.dropEmitAcc = 0;
  ff.extraMassKg = ff.active ? ff.tankLoadFrac * WATER_TANK_CAPACITY_KG : 0;
  ff.extraDragN = 0;
  ff.fires = buildFires(opts?.fireIds);
  ff.drops.length = 0;
  ff.extinguishedCount = 0;
  ff.wasFullSignaled = ff.tankLoadFrac >= 1;
  ff.specialEventCooldownSec = 0;
}

export function triggerWaterDrop(ff: FirefightingState, state: FlightState, outEvents?: FirefightingEvent[]): boolean {
  if (
    !ff.active ||
    state.crashed ||
    state.pilotless ||
    !isWaterBomberCapable(state.aircraftId) ||
    ff.dropping ||
    ff.tankLoadFrac <= 0.05
  ) {
    return false;
  }
  ff.dropping = true;
  ff.dropTimerSec = DROP_RELEASE_SEC;
  ff.dropEmitAcc = DROP_PACKET_INTERVAL_SEC;
  ff.wasFullSignaled = false;
  outEvents?.push({ type: 'drop-start', position: state.position.clone() });
  return true;
}

export function stepFirefighting(
  ff: FirefightingState,
  state: FlightState,
  dt: number,
  wind?: Vector3,
  outEvents?: FirefightingEvent[],
  carrier?: CarrierState,
): void {
  if (!ff.active) {
    ff.scooping = false;
    ff.dropping = false;
    ff.extraMassKg = 0;
    ff.extraDragN = 0;
    return;
  }
  if (!Number.isFinite(dt) || dt <= 0) {
    return;
  }
  ff.specialEventCooldownSec = Math.max(0, ff.specialEventCooldownSec - dt);

  // 1. Ocean water scooping check for water bombers skimming on or just above water
  const acDef = getAircraftDef(state.aircraftId);
  let canScoop = false;
  if (
    isWaterBomberCapable(state.aircraftId) &&
    !state.crashed &&
    !state.pilotless &&
    !ff.dropping &&
    ff.tankLoadFrac < 1 &&
    !state.onCarrier &&
    state.position.y <= acDef.gearHeight + SCOOP_MAX_AGL_M + 0.5 &&
    state.airspeedKnots >= SCOOP_MIN_KT &&
    state.airspeedKnots <= SCOOP_MAX_KT &&
    Math.abs(state.rollDeg) <= SCOOP_MAX_ROLL_DEG &&
    Math.abs(state.pitchDeg) <= SCOOP_MAX_PITCH_DEG
  ) {
    const terrainY = getTerrainHeight(state.position.x, state.position.z);
    const alpineY = sampleAlpineWater(state.position.x, state.position.z);
    const isOverWater = terrainY <= 0 || (alpineY !== null && alpineY >= terrainY);
    const waterSurfaceY = alpineY !== null ? Math.max(0, alpineY, terrainY) : Math.max(0, terrainY);
    const aglMeters = state.position.y - acDef.gearHeight - waterSurfaceY;
    const onWaterSurface = state.onGround && Boolean(acDef.canWaterLand) && isOverWater;
    canScoop = (!state.onGround || onWaterSurface) && isOverWater && aglMeters >= -0.25 && aglMeters <= SCOOP_MAX_AGL_M;
  }

  if (canScoop) {
    if (!ff.scooping) {
      outEvents?.push({ type: 'scoop-start', position: state.position.clone() });
    }
    ff.scooping = true;
    ff.tankLoadFrac = Math.min(1, ff.tankLoadFrac + SCOOP_FILL_RATE_PER_SEC * dt);
    ff.extraDragN = SCOOP_DRAG_N;
    if (ff.tankLoadFrac >= 1 && !ff.wasFullSignaled) {
      ff.wasFullSignaled = true;
      outEvents?.push({ type: 'tank-full', position: state.position.clone() });
    }
  } else {
    ff.scooping = false;
    ff.extraDragN = 0;
  }

  // 2. Water drop curtain emission
  if (ff.dropping) {
    if (state.crashed || state.pilotless || !isWaterBomberCapable(state.aircraftId)) {
      ff.dropping = false;
    } else {
      ff.dropTimerSec -= dt;
      const drainRate = 1 / DROP_RELEASE_SEC;
      const drained = Math.min(ff.tankLoadFrac, drainRate * dt);
      ff.tankLoadFrac = Math.max(0, ff.tankLoadFrac - drained);
      ff.dropEmitAcc += dt;
      let emitted = 0;
      while (ff.dropEmitAcc >= DROP_PACKET_INTERVAL_SEC && (drained > 0 || ff.dropTimerSec > 0) && emitted < 28) {
        ff.dropEmitAcc -= DROP_PACKET_INTERVAL_SEC;
        emitted++;
        _dropOffset.set(0, -0.75, 0.2).applyQuaternion(state.quaternion).add(state.position);
        _dropFwd.copy(state.velocity).multiplyScalar(0.72);
        _dropFwd.y -= 5.0;
        ff.drops.push({
          position: _dropOffset.clone(),
          velocity: _dropFwd.clone(),
          age: 0,
          active: true,
        });
      }
      if (ff.dropTimerSec <= 0 || ff.tankLoadFrac <= 0.005) {
        ff.dropping = false;
        ff.tankLoadFrac = ff.tankLoadFrac <= 0.005 ? 0 : ff.tankLoadFrac;
      }
    }
  }

  // 3. Step falling water drops & extinguish overlapping wildfire zones
  const wx = wind?.x ?? 0;
  const wz = wind?.z ?? 0;
  const dragScale = Math.exp(-0.65 * dt);
  const hasCarrierIsland = Boolean(carrier && !carrier.sunk && ff.drops.length > 0);
  if (hasCarrierIsland && carrier) {
    carrierLocalToWorld(-12, CARRIER_DECK_Y + 8, 19.5, carrier, _dropOffset);
  }
  for (let i = 0; i < ff.drops.length; i++) {
    const p = ff.drops[i];
    if (!p.active) continue;
    p.age += dt;
    if (p.age > 10) {
      p.active = false;
      continue;
    }
    p.velocity.x = (p.velocity.x - wx) * dragScale + wx;
    p.velocity.z = (p.velocity.z - wz) * dragScale + wz;
    p.velocity.y -= GRAVITY * dt;
    p.position.addScaledVector(p.velocity, dt);

    const vly = AIRFIELDS[0];
    if (
      p.position.y >= vly.elevation + 14 &&
      p.position.y <= vly.elevation + 36 &&
      Math.hypot(p.position.x - TOWER_POS[0], p.position.z - TOWER_POS[2]) <= 22
    ) {
      p.active = false;
      if (ff.specialEventCooldownSec <= 0) {
        ff.specialEventCooldownSec = 3.0;
        outEvents?.push({ type: 'tower-wash', position: p.position.clone() });
      }
      continue;
    }

    if (hasCarrierIsland) {
      if (p.position.distanceToSquared(_dropOffset) <= 24 * 24) {
        p.active = false;
        if (ff.specialEventCooldownSec <= 0) {
          ff.specialEventCooldownSec = 3.0;
          outEvents?.push({ type: 'carrier-wash', position: p.position.clone() });
        }
        continue;
      }
    }

    const groundY = Math.max(0, getTerrainHeight(p.position.x, p.position.z));
    if (p.position.y <= groundY) {
      p.position.y = groundY;
      p.active = false;
      let hitFire = false;
      for (const fire of ff.fires) {
        if (fire.extinguished) continue;
        const hitR = fire.radiusM + FIRE_HIT_RADIUS_PAD_M;
        const dx = p.position.x - fire.x;
        const dz = p.position.z - fire.z;
        if (dx * dx + dz * dz <= hitR * hitR) {
          hitFire = true;
          fire.intensity = Math.max(0, fire.intensity - 0.14);
          outEvents?.push({ type: 'fire-hit', position: p.position.clone(), fireLabel: fire.label });
          if (fire.intensity <= 0.02) {
            fire.intensity = 0;
            fire.extinguished = true;
            ff.extinguishedCount++;
            outEvents?.push({
              type: 'fire-extinguished',
              position: new Vector3(fire.x, fire.y, fire.z),
              fireLabel: fire.label,
            });
          }
          break;
        }
      }
      if (
        !hitFire &&
        ff.specialEventCooldownSec <= 0 &&
        Math.hypot(p.position.x - MT_PYRE_POS.x, p.position.z - MT_PYRE_POS.z) <= MT_PYRE_POS.craterRadius
      ) {
        ff.specialEventCooldownSec = 3.5;
        outEvents?.push({ type: 'volcano-steam', position: p.position.clone() });
      }
    }
  }
  compactActive(ff.drops);

  // 4. Slow wildfire expansion while burning
  for (const fire of ff.fires) {
    if (!fire.extinguished) {
      fire.radiusM = Math.min(fire.maxRadiusM, fire.radiusM + 0.3 * dt);
    }
  }

  ff.extraMassKg = isWaterBomberCapable(state.aircraftId) ? ff.tankLoadFrac * WATER_TANK_CAPACITY_KG : 0;
}

export function sampleFireUpdraftMps(ff: FirefightingState | undefined, pos: Vector3): number {
  if (!ff || !ff.active) return 0;
  let peak = 0;
  const maxR = 260;
  const maxRSq = maxR * maxR;
  for (const fire of ff.fires) {
    if (fire.extinguished || fire.intensity <= 0.05) continue;
    const altAbove = pos.y - fire.y;
    if (altAbove < 10 || altAbove > 650) continue;
    const dx = pos.x - fire.x;
    const dz = pos.z - fire.z;
    const dSq = dx * dx + dz * dz;
    if (dSq >= maxRSq) continue;
    const radial = 1 - dSq / maxRSq;
    const altFade = clamp(altAbove / 50, 0, 1) * clamp((650 - altAbove) / 140, 0, 1);
    const strength = radial * radial * altFade * fire.intensity;
    if (strength > peak) peak = strength;
  }
  return peak;
}
