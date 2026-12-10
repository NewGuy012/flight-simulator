import { Vector3 } from 'three';
import { clamp } from './math';
import { getTerrainHeight } from './terrain';

const STORM_OUTER_RADIUS_M = 1350;
const STORM_CORE_RADIUS_M = 580;
const STORM_BASE_ALT_M = 280;
const SPEED_OF_SOUND_MPS = 343;

interface ThunderCue {
  remainingSec: number;
  distanceM: number;
  intensity: number;
  position: Vector3;
}

export interface StormEvent {
  readonly type: 'lightning' | 'thunder';
  readonly position: Vector3;
  readonly distanceM: number;
  readonly intensity: number;
}

export interface StormCellState {
  active: boolean;
  phase: number;
  centerX: number;
  centerZ: number;
  velX: number;
  velZ: number;
  outerRadiusM: number;
  coreRadiusM: number;
  baseAltM: number;
  intensityAtPlayer: number;
  inRain: boolean;
  inCore: boolean;
  lightningFlash: number;
  boltActive: boolean;
  boltTimerSec: number;
  boltPos: Vector3;
  boltSeed: number;
  nextBoltTimer: number;
  pendingThunders: ThunderCue[];
}

function syncStormKinematics(storm: StormCellState): void {
  const omega = 0.0085;
  const sinP = Math.sin(storm.phase);
  const cosP = Math.cos(storm.phase);
  const sin2P = Math.sin(2 * storm.phase);
  const cos2P = Math.cos(2 * storm.phase);

  storm.centerX = 450 + 1350 * sinP;
  storm.centerZ = -1350 + 720 * sin2P;
  storm.velX = 1350 * omega * cosP;
  storm.velZ = 720 * 2 * omega * cos2P;
}

export function createStormCellState(active = false): StormCellState {
  const s: StormCellState = {
    active,
    phase: 0.35,
    centerX: 0,
    centerZ: 0,
    velX: 0,
    velZ: 0,
    outerRadiusM: STORM_OUTER_RADIUS_M,
    coreRadiusM: STORM_CORE_RADIUS_M,
    baseAltM: STORM_BASE_ALT_M,
    intensityAtPlayer: 0,
    inRain: false,
    inCore: false,
    lightningFlash: 0,
    boltActive: false,
    boltTimerSec: 0,
    boltPos: new Vector3(),
    boltSeed: 1,
    nextBoltTimer: 4.5,
    pendingThunders: [],
  };
  syncStormKinematics(s);
  return s;
}

export function resetStormCell(storm: StormCellState, active = storm.active): void {
  storm.active = active;
  storm.phase = 0.35;
  storm.intensityAtPlayer = 0;
  storm.inRain = false;
  storm.inCore = false;
  storm.lightningFlash = 0;
  storm.boltActive = false;
  storm.boltTimerSec = 0;
  storm.boltSeed = 1;
  storm.nextBoltTimer = 4.5;
  storm.pendingThunders.length = 0;
  syncStormKinematics(storm);
}

export function triggerLightningStrike(
  storm: StormCellState,
  playerPos: Vector3,
  outEvents?: StormEvent[],
): void {
  storm.boltSeed++;
  const ang = ((storm.boltSeed * 2.39996) % (Math.PI * 2));
  const rad = ((storm.boltSeed * 173) % 100) * 0.01 * storm.coreRadiusM * 0.82;
  const bx = storm.centerX + Math.cos(ang) * rad;
  const bz = storm.centerZ + Math.sin(ang) * rad;
  const groundY = Math.max(0, getTerrainHeight(bx, bz));

  storm.boltPos.set(bx, groundY, bz);
  storm.boltActive = true;
  storm.boltTimerSec = 0.28;
  storm.lightningFlash = 1.0;

  const distM = playerPos.distanceTo(storm.boltPos);
  const intensity = clamp(1 - distM / 4500, 0.2, 1.0);
  const strikePos = storm.boltPos.clone();
  storm.pendingThunders.push({
    remainingSec: distM / SPEED_OF_SOUND_MPS,
    distanceM: distM,
    intensity,
    position: strikePos,
  });
  outEvents?.push({
    type: 'lightning',
    position: strikePos.clone(),
    distanceM: distM,
    intensity,
  });
}

export function stepStormCell(
  storm: StormCellState,
  playerPos: Vector3,
  dt: number,
  outEvents?: StormEvent[],
): void {
  if (!storm.active || !Number.isFinite(dt) || dt <= 0) {
    storm.intensityAtPlayer = 0;
    storm.inRain = false;
    storm.inCore = false;
    storm.lightningFlash = 0;
    storm.boltActive = false;
    return;
  }

  storm.phase += 0.0085 * dt;
  syncStormKinematics(storm);

  const dx = playerPos.x - storm.centerX;
  const dz = playerPos.z - storm.centerZ;
  const dist = Math.hypot(dx, dz);
  const innerStart = storm.coreRadiusM * 0.45;
  const radial = clamp(1 - (dist - innerStart) / Math.max(1, storm.outerRadiusM - innerStart), 0, 1);
  const altFade = clamp((storm.baseAltM + 750 - playerPos.y) / 280, 0, 1);

  storm.intensityAtPlayer = radial * altFade;
  storm.inRain = storm.intensityAtPlayer > 0.12 && playerPos.y <= storm.baseAltM + 420;
  storm.inCore = dist <= storm.coreRadiusM && playerPos.y <= storm.baseAltM + 480;

  if (storm.lightningFlash > 0) {
    storm.lightningFlash = Math.max(0, storm.lightningFlash - dt * 2.8);
  }
  if (storm.boltActive) {
    storm.boltTimerSec -= dt;
    if (storm.boltTimerSec <= 0) {
      storm.boltActive = false;
      storm.boltTimerSec = 0;
    }
  }

  storm.nextBoltTimer -= dt;
  if (storm.nextBoltTimer <= 0) {
    storm.nextBoltTimer = 5.5 + ((storm.boltSeed * 37) % 55) * 0.1;
    triggerLightningStrike(storm, playerPos, outEvents);
  }

  let writeIdx = 0;
  for (let i = 0; i < storm.pendingThunders.length; i++) {
    const cue = storm.pendingThunders[i];
    cue.remainingSec -= dt;
    if (cue.remainingSec <= 0) {
      outEvents?.push({
        type: 'thunder',
        position: cue.position,
        distanceM: cue.distanceM,
        intensity: cue.intensity,
      });
      continue;
    }
    storm.pendingThunders[writeIdx++] = cue;
  }
  storm.pendingThunders.length = writeIdx;
}

export function sampleStormWindAndFog(
  storm: StormCellState | undefined,
  pos: Vector3,
  elapsedSec: number,
  outWind?: Vector3,
): { rainIntensity: number; fogBoost: number } {
  if (!storm || !storm.active) {
    return { rainIntensity: 0, fogBoost: 1 };
  }

  const dx = pos.x - storm.centerX;
  const dz = pos.z - storm.centerZ;
  const dist = Math.hypot(dx, dz);
  if (dist >= storm.outerRadiusM || pos.y > storm.baseAltM + 850) {
    return { rainIntensity: 0, fogBoost: 1 };
  }

  const radial = clamp(1 - dist / storm.outerRadiusM, 0, 1);
  const altFade = clamp((storm.baseAltM + 850 - pos.y) / 260, 0, 1);
  const strength = radial * altFade;

  if (outWind) {
    // Cyclonic swirl + gusty crosswind turbulence
    const invD = dist > 5 ? 1 / dist : 0;
    const swirlX = -dz * invD;
    const swirlZ = dx * invD;
    const turbX = Math.sin(elapsedSec * 2.1 + pos.z * 0.008) * 3.8 + Math.cos(elapsedSec * 4.3 + pos.x * 0.015) * 2.2;
    const turbZ = Math.cos(elapsedSec * 1.9 + pos.x * 0.008) * 3.8 + Math.sin(elapsedSec * 3.9 + pos.z * 0.015) * 2.2;

    outWind.x += (swirlX * 9.0 + turbX) * strength;
    outWind.z += (swirlZ * 9.0 + turbZ) * strength;

    // Core microburst downdraft surrounded by gust front updraft ring
    if (dist < storm.coreRadiusM) {
      const coreFrac = 1 - dist / storm.coreRadiusM;
      const microburst = -6.2 * coreFrac + Math.sin(elapsedSec * 3.1 + pos.x * 0.01) * 2.4;
      outWind.y += microburst * altFade;
    } else {
      outWind.y += 2.6 * strength;
    }
  }

  const rainIntensity = pos.y <= storm.baseAltM + 420 ? clamp(strength * 1.35, 0, 1) : 0;
  const fogBoost = 1 + rainIntensity * 3.1;
  return { rainIntensity, fogBoost };
}
