import { Vector3 } from 'three';
import { clamp, lerp, smoothstep } from './math';
import { getTerrainHeight } from './terrain';

const STORM_OUTER_RADIUS_M = 1350;
const STORM_CORE_RADIUS_M = 580;
const STORM_BASE_ALT_M = 280;
const SPEED_OF_SOUND_MPS = 343;

export const CYCLONE_CENTER_X = 0;
export const CYCLONE_CENTER_Z = -7600;
export const CYCLONE_OUTER_RADIUS_M = 2800;
export const CYCLONE_EYEWALL_IN_M = 850;
export const CYCLONE_EYEWALL_OUT_M = 1850;
const CYCLONE_CEILING_M = 2400;
export const SQUALL_START_RADIUS_M = 9000;
export const SQUALL_FULL_RADIUS_M = 12500;

interface ThunderCue {
  remainingSec: number;
  distanceM: number;
  intensity: number;
  position: Vector3;
}

export interface StormEvent {
  readonly type: 'lightning' | 'thunder' | 'near-miss';
  readonly position: Vector3;
  readonly distanceM: number;
  readonly intensity: number;
}

export interface StormCellState {
  active: boolean;
  offshoreActive: boolean;
  phase: number;
  centerX: number;
  centerZ: number;
  cycloneX: number;
  cycloneZ: number;
  velX: number;
  velZ: number;
  outerRadiusM: number;
  coreRadiusM: number;
  baseAltM: number;
  intensityAtPlayer: number;
  inRain: boolean;
  inCore: boolean;
  inCycloneWall: boolean;
  inCycloneEye: boolean;
  squallFactor: number;
  lightningFlash: number;
  nearMissTimerSec: number;
  boltActive: boolean;
  boltTimerSec: number;
  boltPos: Vector3;
  boltSeed: number;
  nextBoltTimer: number;
  coreExposureSec: number;
  nextNearMissSec: number;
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

export function createStormCellState(active = false, offshoreActive = true): StormCellState {
  const s: StormCellState = {
    active,
    offshoreActive,
    phase: 0.35,
    centerX: 0,
    centerZ: 0,
    cycloneX: CYCLONE_CENTER_X,
    cycloneZ: CYCLONE_CENTER_Z,
    velX: 0,
    velZ: 0,
    outerRadiusM: STORM_OUTER_RADIUS_M,
    coreRadiusM: STORM_CORE_RADIUS_M,
    baseAltM: STORM_BASE_ALT_M,
    intensityAtPlayer: 0,
    inRain: false,
    inCore: false,
    inCycloneWall: false,
    inCycloneEye: false,
    squallFactor: 0,
    lightningFlash: 0,
    nearMissTimerSec: 0,
    boltActive: false,
    boltTimerSec: 0,
    boltPos: new Vector3(),
    boltSeed: 1,
    nextBoltTimer: 4.5,
    coreExposureSec: 0,
    nextNearMissSec: 8.5,
    pendingThunders: [],
  };
  syncStormKinematics(s);
  return s;
}

export function resetStormCell(
  storm: StormCellState,
  active = storm.active,
  offshoreActive = storm.offshoreActive,
): void {
  storm.active = active;
  storm.offshoreActive = offshoreActive;
  storm.phase = 0.35;
  storm.cycloneX = CYCLONE_CENTER_X;
  storm.cycloneZ = CYCLONE_CENTER_Z;
  storm.intensityAtPlayer = 0;
  storm.inRain = false;
  storm.inCore = false;
  storm.inCycloneWall = false;
  storm.inCycloneEye = false;
  storm.squallFactor = 0;
  storm.lightningFlash = 0;
  storm.nearMissTimerSec = 0;
  storm.boltActive = false;
  storm.boltTimerSec = 0;
  storm.boltPos.set(0, 0, 0);
  storm.boltSeed = 1;
  storm.nextBoltTimer = 4.5;
  storm.coreExposureSec = 0;
  storm.nextNearMissSec = 8.5;
  storm.pendingThunders.length = 0;
  syncStormKinematics(storm);
}

export function triggerLightningStrike(
  storm: StormCellState,
  playerPos: Vector3,
  outEvents?: StormEvent[],
  anchorX = storm.centerX,
  anchorZ = storm.centerZ,
  spreadRadiusM = storm.coreRadiusM * 0.82,
): void {
  storm.boltSeed++;
  const ang = ((storm.boltSeed * 2.39996) % (Math.PI * 2));
  const rad = ((storm.boltSeed * 173) % 100) * 0.01 * spreadRadiusM;
  const bx = anchorX + Math.cos(ang) * rad;
  const bz = anchorZ + Math.sin(ang) * rad;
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

function addSwirlAndTurb(
  dx: number,
  dz: number,
  dist: number,
  swirlSpeed: number,
  turbScale: number,
  strength: number,
  elapsedSec: number,
  outWind: Vector3,
): void {
  const invD = dist > 5 ? 1 / dist : 0;
  const swirlX = -dz * invD;
  const swirlZ = dx * invD;
  const turbX =
    Math.sin(elapsedSec * 2.1 + dz * 0.008) * 3.8 + Math.cos(elapsedSec * 4.3 + dx * 0.015) * 2.2;
  const turbZ =
    Math.cos(elapsedSec * 1.9 + dx * 0.008) * 3.8 + Math.sin(elapsedSec * 3.9 + dz * 0.015) * 2.2;

  outWind.x += (swirlX * swirlSpeed + turbX * turbScale) * strength;
  outWind.z += (swirlZ * swirlSpeed + turbZ * turbScale) * strength;
}

function evalHomeStormStrength(
  storm: StormCellState,
  x: number,
  y: number,
  z: number,
): {
  dx: number;
  dz: number;
  dist: number;
  intensity: number;
  altFade: number;
  inRain: boolean;
  inCore: boolean;
} {
  const dx = x - storm.centerX;
  const dz = z - storm.centerZ;
  const dist = Math.hypot(dx, dz);
  const innerStart = storm.coreRadiusM * 0.45;
  const radial = clamp(1 - (dist - innerStart) / Math.max(1, storm.outerRadiusM - innerStart), 0, 1);
  const altFade = clamp((storm.baseAltM + 800 - y) / 280, 0, 1);
  const intensity = radial * altFade;
  return {
    dx,
    dz,
    dist,
    intensity,
    altFade,
    inRain: intensity > 0.12 && y <= storm.baseAltM + 420,
    inCore: dist <= storm.coreRadiusM && y <= storm.baseAltM + 480,
  };
}

function evalCycloneWallStrength(dx: number, dz: number, y: number): {
  dist: number;
  wallStrength: number;
  inEye: boolean;
  inWall: boolean;
} {
  const dist = Math.hypot(dx, dz);
  if (dist >= CYCLONE_OUTER_RADIUS_M || y > CYCLONE_CEILING_M) {
    return { dist, wallStrength: 0, inEye: false, inWall: false };
  }
  const altFade = clamp((CYCLONE_CEILING_M - y) / 550, 0, 1);
  if (dist < CYCLONE_EYEWALL_IN_M) {
    const innerRamp = smoothstep(550, CYCLONE_EYEWALL_IN_M, dist);
    return {
      dist,
      wallStrength: innerRamp * 0.45 * altFade,
      inEye: dist <= 760,
      inWall: false,
    };
  }
  const outerFade = 1 - smoothstep(CYCLONE_EYEWALL_OUT_M, CYCLONE_OUTER_RADIUS_M, dist);
  const peakBand = smoothstep(CYCLONE_EYEWALL_IN_M, CYCLONE_EYEWALL_IN_M + 350, dist);
  const wallStrength = outerFade * (0.45 + 0.55 * peakBand) * altFade;
  return {
    dist,
    wallStrength,
    inEye: false,
    inWall: dist >= CYCLONE_EYEWALL_IN_M && dist <= CYCLONE_EYEWALL_OUT_M && altFade > 0.2,
  };
}

export function stepStormCell(
  storm: StormCellState,
  playerPos: Vector3,
  dt: number,
  outEvents?: StormEvent[],
): void {
  if (!Number.isFinite(dt) || dt <= 0) {
    return;
  }
  if (!storm.active && !storm.offshoreActive) {
    storm.intensityAtPlayer = 0;
    storm.inRain = false;
    storm.inCore = false;
    storm.inCycloneWall = false;
    storm.inCycloneEye = false;
    storm.squallFactor = 0;
    storm.lightningFlash = 0;
    storm.nearMissTimerSec = 0;
    storm.boltActive = false;
    storm.boltTimerSec = 0;
    storm.coreExposureSec = 0;
    storm.pendingThunders.length = 0;
    return;
  }

  let homeIntensity = 0;
  let homeRain = false;
  let homeCore = false;
  if (storm.active) {
    storm.phase += 0.0085 * dt;
    syncStormKinematics(storm);

    const home = evalHomeStormStrength(storm, playerPos.x, playerPos.y, playerPos.z);
    homeIntensity = home.intensity;
    homeRain = home.inRain;
    homeCore = home.inCore;
  }

  let cycloneIntensity = 0;
  let cycloneRain = false;
  let inCycloneWall = false;
  let inCycloneEye = false;
  let squallFactor = 0;
  let squallRain = false;
  let distCyclone = Infinity;

  if (storm.offshoreActive) {
    const cyDx = playerPos.x - storm.cycloneX;
    const cyDz = playerPos.z - storm.cycloneZ;
    const cy = evalCycloneWallStrength(cyDx, cyDz, playerPos.y);
    distCyclone = cy.dist;
    cycloneIntensity = cy.wallStrength;
    inCycloneWall = cy.inWall;
    inCycloneEye = cy.inEye;
    cycloneRain = cycloneIntensity > 0.14 && playerPos.y <= CYCLONE_CEILING_M - 300;

    const originDist = Math.hypot(playerPos.x, playerPos.z);
    const squallAltFade = clamp((CYCLONE_CEILING_M - playerPos.y) / 550, 0, 1);
    squallFactor = smoothstep(SQUALL_START_RADIUS_M, SQUALL_FULL_RADIUS_M, originDist) * squallAltFade;
    squallRain = squallFactor > 0.16 && playerPos.y <= CYCLONE_CEILING_M - 350;
  }

  storm.inCycloneWall = inCycloneWall;
  storm.inCycloneEye = inCycloneEye;
  storm.squallFactor = squallFactor;
  storm.intensityAtPlayer = Math.max(homeIntensity, cycloneIntensity, squallFactor * 0.85);
  storm.inRain = homeRain || cycloneRain || squallRain;
  storm.inCore = homeCore || inCycloneWall;

  if (storm.nearMissTimerSec > 0) {
    storm.nearMissTimerSec = Math.max(0, storm.nearMissTimerSec - dt);
  }
  if (storm.lightningFlash > 0) {
    storm.lightningFlash = Math.max(0, storm.lightningFlash - dt * 2.8);
  }
  if (storm.nearMissTimerSec > 0) {
    // Sustain visible electrical flicker across the full 4s near-miss window
    const strobe = 0.25 + 0.45 * Math.abs(Math.sin(storm.nearMissTimerSec * 19));
    storm.lightningFlash = Math.max(storm.lightningFlash, strobe * clamp(storm.nearMissTimerSec / 1.2, 0.25, 1));
  }
  if (storm.boltActive) {
    storm.boltTimerSec -= dt;
    if (storm.boltTimerSec <= 0) {
      storm.boltActive = false;
      storm.boltTimerSec = 0;
    }
  }

  if (storm.inCore) {
    storm.coreExposureSec += dt;
    if (storm.coreExposureSec >= storm.nextNearMissSec) {
      storm.coreExposureSec = 0;
      storm.boltSeed++;
      storm.nextNearMissSec = 11 + ((storm.boltSeed * 29) % 6);
      storm.nearMissTimerSec = 4.0;
      storm.lightningFlash = 1.0;
      storm.boltActive = true;
      storm.boltTimerSec = 0.42;
      const bx = playerPos.x + 14;
      const bz = playerPos.z - 14;
      storm.boltPos.set(bx, Math.max(0, getTerrainHeight(bx, bz)), bz);
      const hitPos = playerPos.clone();
      storm.pendingThunders.push({
        remainingSec: 0.04,
        distanceM: 35,
        intensity: 1.0,
        position: hitPos,
      });
      outEvents?.push({
        type: 'near-miss',
        position: hitPos.clone(),
        distanceM: 35,
        intensity: 1.0,
      });
    }
  } else {
    storm.coreExposureSec = Math.max(0, storm.coreExposureSec - dt * 0.5);
  }

  const nearCyclone = storm.offshoreActive && distCyclone < CYCLONE_OUTER_RADIUS_M + 1200 && !inCycloneEye;
  const nearSquall = storm.offshoreActive && squallFactor > 0.25;
  if (storm.active || nearCyclone || nearSquall) {
    storm.nextBoltTimer -= dt;
    if (storm.nextBoltTimer <= 0) {
      storm.nextBoltTimer = 5.5 + ((storm.boltSeed * 37) % 55) * 0.1;
      if (nearCyclone) {
        const ang = ((storm.boltSeed * 1.97) % (Math.PI * 2));
        const wallR = (CYCLONE_EYEWALL_IN_M + CYCLONE_EYEWALL_OUT_M) * 0.5;
        triggerLightningStrike(
          storm,
          playerPos,
          outEvents,
          storm.cycloneX + Math.cos(ang) * wallR,
          storm.cycloneZ + Math.sin(ang) * wallR,
          360,
        );
      } else if (
        nearSquall &&
        (!storm.active ||
          Math.hypot(playerPos.x - storm.centerX, playerPos.z - storm.centerZ) > storm.outerRadiusM * 2)
      ) {
        triggerLightningStrike(storm, playerPos, outEvents, playerPos.x + 280, playerPos.z - 280, 620);
      } else {
        triggerLightningStrike(storm, playerPos, outEvents);
      }
    }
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
  if (!storm) {
    return { rainIntensity: 0, fogBoost: 1 };
  }

  let rainIntensity = 0;

  if (storm.active) {
    const home = evalHomeStormStrength(storm, pos.x, pos.y, pos.z);
    if (home.intensity > 0) {
      if (outWind) {
        addSwirlAndTurb(home.dx, home.dz, home.dist, 9.0, 1.0, home.intensity, elapsedSec, outWind);
        const coreFrac = smoothstep(storm.coreRadiusM, storm.coreRadiusM * 0.35, home.dist);
        const outerUp = 2.6 * home.intensity;
        const innerBurst = (-6.2 * coreFrac + Math.sin(elapsedSec * 3.1 + pos.x * 0.01) * 2.4) * home.altFade;
        outWind.y += lerp(outerUp, innerBurst, coreFrac);
      }
      if (home.inRain) {
        rainIntensity = Math.max(rainIntensity, clamp(home.intensity * 1.35, 0, 1));
      }
    }
  }

  if (storm.offshoreActive) {
    const cyDx = pos.x - storm.cycloneX;
    const cyDz = pos.z - storm.cycloneZ;
    const cy = evalCycloneWallStrength(cyDx, cyDz, pos.y);
    if (cy.wallStrength > 0) {
      if (outWind) {
        addSwirlAndTurb(cyDx, cyDz, cy.dist, 16.5, 1.25, cy.wallStrength, elapsedSec, outWind);
        const wallBand =
          smoothstep(CYCLONE_EYEWALL_IN_M * 0.78, CYCLONE_EYEWALL_IN_M + 140, cy.dist) *
          (1 - smoothstep(CYCLONE_EYEWALL_OUT_M - 140, CYCLONE_EYEWALL_OUT_M + 180, cy.dist));
        if (wallBand > 0) {
          outWind.y += (-4.6 + Math.sin(elapsedSec * 3.4 + pos.x * 0.012) * 2.8) * cy.wallStrength * wallBand;
        }
      }
      if (pos.y <= CYCLONE_CEILING_M - 300) {
        rainIntensity = Math.max(rainIntensity, clamp(cy.wallStrength * 1.15, 0, 1));
      }
    }

    const originDist = Math.hypot(pos.x, pos.z);
    if (originDist > SQUALL_START_RADIUS_M && pos.y <= CYCLONE_CEILING_M) {
      const altFade = clamp((CYCLONE_CEILING_M - pos.y) / 550, 0, 1);
      const squall = smoothstep(SQUALL_START_RADIUS_M, SQUALL_FULL_RADIUS_M, originDist) * altFade;
      if (outWind) {
        addSwirlAndTurb(pos.x, pos.z, originDist, 8.0, 1.15, squall, elapsedSec, outWind);
        outWind.y += Math.sin(elapsedSec * 2.9 + pos.x * 0.006) * 2.6 * squall;
      }
      if (pos.y <= CYCLONE_CEILING_M - 350) {
        rainIntensity = Math.max(rainIntensity, clamp(squall * 0.95, 0, 1));
      }
    }
  }

  const fogBoost = 1 + rainIntensity * 3.1;
  return { rainIntensity, fogBoost };
}
