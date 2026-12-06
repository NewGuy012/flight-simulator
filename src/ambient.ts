import { Vector3 } from 'three';
import { clamp, DEG2RAD, RAD2DEG } from './math';
import type { FlightState } from './physics';
import { getTerrainHeight } from './terrain';

export type TrafficKind = 'ga-prop' | 'twin-prop' | 'airliner' | 'patrol-jet';
export type BirdKind = 'gull' | 'hawk';

export const BIRD_SCATTER_RADIUS_M = 175;
export const BIRD_EXPLOSION_SCATTER_RADIUS_M = 450;
export const TRAFFIC_ADVISORY_RANGE_M = 1852; // 1.0 NM
export const TRAFFIC_FORMATION_DIST_M = 260;
export const TRAFFIC_FORMATION_ALT_FT = 350;
export const TRAFFIC_FORMATION_HDG_DEG = 35;

const M_TO_FEET = 3.28084;
const GRAVITY = 9.81;

export interface TrafficAircraft {
  readonly id: string;
  readonly callsign: string;
  readonly kind: TrafficKind;
  readonly position: Vector3;
  readonly velocity: Vector3;
  headingRad: number;
  pitchRad: number;
  bankRad: number;
  speedMps: number;
  phase: number;
  readonly basePhase: number;
  readonly trackType: 'ellipse' | 'figure8';
  readonly centerX: number;
  readonly centerZ: number;
  readonly baseAlt: number;
  readonly altAmp: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly angularSpeed: number;
  readonly liveryHex: number;
  readonly accentHex: number;
  readonly hasContrail: boolean;
  strobeOn: boolean;
  beaconPulse: number;
  propAngle: number;
  contrailAcc: number;
}

export interface BirdEntity {
  readonly flockId: string;
  readonly index: number;
  readonly kind: BirdKind;
  readonly position: Vector3;
  readonly velocity: Vector3;
  headingRad: number;
  pitchRad: number;
  bankRad: number;
  flapPhase: number;
  readonly baseFlapFreq: number;
  flapAngleRad: number;
  readonly scale: number;
  readonly radialFrac: number;
  readonly phaseOffset: number;
  readonly altOffset: number;
  readonly scatterDirAngle: number;
  readonly soarBias: number;
}

export interface BirdFlock {
  readonly id: string;
  readonly kind: BirdKind;
  readonly center: Vector3;
  readonly baseX: number;
  readonly baseZ: number;
  readonly clearanceM: number;
  readonly orbitRadius: number;
  readonly orbitSpeed: number;
  readonly basePhase: number;
  phase: number;
  scatterTimer: number;
  scatterCooldown: number;
  readonly scatterOrigin: Vector3;
  readonly birds: BirdEntity[];
}

export interface TrafficProximity {
  readonly aircraft: TrafficAircraft;
  readonly distanceM: number;
  readonly relAltFt: number;
  readonly clockPos: number;
  readonly isFormation: boolean;
}

export interface AmbientEvent {
  readonly type: 'flock-scatter';
  readonly position: Vector3;
  readonly kind: BirdKind;
}

export interface AmbientState {
  enabled: boolean;
  elapsedSec: number;
  traffic: TrafficAircraft[];
  flocks: BirdFlock[];
  nearestTraffic: TrafficProximity | null;
  formationTimeSec: number;
  flocksStartled: number;
}

interface TrafficSpec {
  id: string;
  callsign: string;
  kind: TrafficKind;
  trackType: 'ellipse' | 'figure8';
  centerX: number;
  centerZ: number;
  baseAlt: number;
  altAmp: number;
  radiusX: number;
  radiusZ: number;
  angularSpeed: number;
  phase: number;
  liveryHex: number;
  accentHex: number;
  hasContrail: boolean;
}

interface FlockSpec {
  id: string;
  kind: BirdKind;
  baseX: number;
  baseZ: number;
  clearanceM: number;
  orbitRadius: number;
  orbitSpeed: number;
  phase: number;
  count: number;
}

const TRAFFIC_SPECS: readonly TrafficSpec[] = [
  {
    id: 'tfc-skyhawk-vly',
    callsign: 'N172V',
    kind: 'ga-prop',
    trackType: 'ellipse',
    centerX: -320,
    centerZ: -200,
    baseAlt: 420,
    altAmp: 26,
    radiusX: 1450,
    radiusZ: 1650,
    angularSpeed: 0.032,
    phase: 0.6,
    liveryHex: 0xf8fafc,
    accentHex: 0x0284c7,
    hasContrail: false,
  },
  {
    id: 'tfc-skyhawk-rdg',
    callsign: 'N418R',
    kind: 'ga-prop',
    trackType: 'ellipse',
    centerX: 2350,
    centerZ: -1850,
    baseAlt: 340,
    altAmp: 22,
    radiusX: 980,
    radiusZ: 850,
    angularSpeed: -0.052,
    phase: 2.2,
    liveryHex: 0xfef3c7,
    accentHex: 0xd97706,
    hasContrail: false,
  },
  {
    id: 'tfc-commuter',
    callsign: 'C208X',
    kind: 'twin-prop',
    trackType: 'figure8',
    centerX: 1180,
    centerZ: -950,
    baseAlt: 560,
    altAmp: 35,
    radiusX: 1480,
    radiusZ: 960,
    angularSpeed: 0.046,
    phase: 1.0,
    liveryHex: 0xe2e8f0,
    accentHex: 0x0d9488,
    hasContrail: false,
  },
  {
    id: 'tfc-airliner',
    callsign: 'A320',
    kind: 'airliner',
    trackType: 'ellipse',
    centerX: 600,
    centerZ: -650,
    baseAlt: 1150,
    altAmp: 30,
    radiusX: 2900,
    radiusZ: 2350,
    angularSpeed: 0.066,
    phase: 3.8,
    liveryHex: 0xf8fafc,
    accentHex: 0x2563eb,
    hasContrail: true,
  },
  {
    id: 'tfc-patrol',
    callsign: 'VIPER-2',
    kind: 'patrol-jet',
    trackType: 'ellipse',
    centerX: 350,
    centerZ: -1650,
    baseAlt: 780,
    altAmp: 65,
    radiusX: 1800,
    radiusZ: 1250,
    angularSpeed: -0.105,
    phase: 4.9,
    liveryHex: 0x64748b,
    accentHex: 0xf59e0b,
    hasContrail: true,
  },
];

const FLOCK_SPECS: readonly FlockSpec[] = [
  {
    id: 'gull-vly-north',
    kind: 'gull',
    baseX: -360,
    baseZ: -1380,
    clearanceM: 48,
    orbitRadius: 190,
    orbitSpeed: 0.085,
    phase: 0.4,
    count: 8,
  },
  {
    id: 'gull-vly-south',
    kind: 'gull',
    baseX: 340,
    baseZ: 1320,
    clearanceM: 42,
    orbitRadius: 210,
    orbitSpeed: -0.078,
    phase: 2.0,
    count: 8,
  },
  {
    id: 'gull-strait',
    kind: 'gull',
    baseX: 1320,
    baseZ: -1250,
    clearanceM: 38,
    orbitRadius: 220,
    orbitSpeed: 0.082,
    phase: 3.5,
    count: 8,
  },
  {
    id: 'gull-rdg-coast',
    kind: 'gull',
    baseX: 1720,
    baseZ: -1820,
    clearanceM: 52,
    orbitRadius: 170,
    orbitSpeed: -0.09,
    phase: 5.1,
    count: 8,
  },
  {
    id: 'hawk-vly-west',
    kind: 'hawk',
    baseX: -880,
    baseZ: -320,
    clearanceM: 95,
    orbitRadius: 240,
    orbitSpeed: 0.068,
    phase: 1.2,
    count: 8,
  },
  {
    id: 'hawk-vly-east',
    kind: 'hawk',
    baseX: 840,
    baseZ: 260,
    clearanceM: 88,
    orbitRadius: 220,
    orbitSpeed: -0.072,
    phase: 4.3,
    count: 8,
  },
  {
    id: 'hawk-rdg-hills',
    kind: 'hawk',
    baseX: 2620,
    baseZ: -1350,
    clearanceM: 92,
    orbitRadius: 210,
    orbitSpeed: 0.074,
    phase: 2.7,
    count: 8,
  },
];

function evalTrafficTrack(
  t: TrafficAircraft,
  phase: number,
  outPos: Vector3,
  outVel: Vector3,
  outAcc: Vector3,
): void {
  const w = t.angularSpeed;
  if (t.trackType === 'figure8') {
    const s1 = Math.sin(phase);
    const c1 = Math.cos(phase);
    const s2 = Math.sin(phase * 2);
    const c2 = Math.cos(phase * 2);
    outPos.set(
      t.centerX + t.radiusX * s1,
      t.baseAlt + t.altAmp * Math.sin(phase * 2 + 0.5),
      t.centerZ + t.radiusZ * 0.65 * s2,
    );
    outVel.set(
      t.radiusX * w * c1,
      t.altAmp * 2 * w * Math.cos(phase * 2 + 0.5),
      t.radiusZ * 1.3 * w * c2,
    );
    outAcc.set(
      -t.radiusX * w * w * s1,
      -t.altAmp * 4 * w * w * Math.sin(phase * 2 + 0.5),
      -t.radiusZ * 2.6 * w * w * s2,
    );
  } else {
    const c = Math.cos(phase);
    const s = Math.sin(phase);
    const s2 = Math.sin(phase * 2);
    const c2 = Math.cos(phase * 2);
    outPos.set(
      t.centerX + t.radiusX * c,
      t.baseAlt + t.altAmp * s2,
      t.centerZ + t.radiusZ * s,
    );
    outVel.set(
      -t.radiusX * w * s,
      t.altAmp * 2 * w * c2,
      t.radiusZ * w * c,
    );
    outAcc.set(
      -t.radiusX * w * w * c,
      -t.altAmp * 4 * w * w * s2,
      -t.radiusZ * w * w * s,
    );
  }
}

const _tmpAcc = new Vector3();
const _tmpBirdPrev = new Vector3();

function syncTrafficKinematics(t: TrafficAircraft, elapsedSec: number): void {
  evalTrafficTrack(t, t.phase, t.position, t.velocity, _tmpAcc);
  const floorAlt = Math.max(0, getTerrainHeight(t.position.x, t.position.z)) + 85;
  if (t.position.y < floorAlt) {
    t.position.y = floorAlt;
  }

  const horizSq = t.velocity.x * t.velocity.x + t.velocity.z * t.velocity.z;
  const horizSpeed = Math.sqrt(horizSq);
  t.speedMps = t.velocity.length();
  t.headingRad = Math.atan2(t.velocity.x, -t.velocity.z);
  t.pitchRad = horizSpeed > 1 ? Math.atan2(t.velocity.y, horizSpeed) : 0;

  // Signed lateral centripetal acceleration -> realistic right-hand bank angle
  const latAccel = horizSq > 1 ? (t.velocity.x * _tmpAcc.z - t.velocity.z * _tmpAcc.x) / horizSpeed : 0;
  t.bankRad = clamp(Math.atan(latAccel / GRAVITY), -0.68, 0.68);

  // Double-flash white strobe cycle (~1.4s period) + smooth red beacon pulse
  const strobeCycle = (elapsedSec + t.basePhase * 0.21) % 1.4;
  t.strobeOn = strobeCycle < 0.07 || (strobeCycle > 0.16 && strobeCycle < 0.23);
  t.beaconPulse = 0.5 + 0.5 * Math.sin(elapsedSec * 4.4 + t.basePhase);
}

function syncFlockCenter(flock: BirdFlock): void {
  const cx = flock.baseX + flock.orbitRadius * Math.cos(flock.phase);
  const cz = flock.baseZ + flock.orbitRadius * 0.78 * Math.sin(flock.phase);
  const groundY = Math.max(0, getTerrainHeight(cx, cz));
  const cy = groundY + flock.clearanceM + 10 * Math.sin(flock.phase * 2);
  flock.center.set(cx, cy, cz);
}

function syncBirdKinematics(flock: BirdFlock, b: BirdEntity, dt: number, elapsedSec: number): void {
  _tmpBirdPrev.copy(b.position);

  const wobble = elapsedSec * (b.kind === 'gull' ? 1.15 : 0.75) + b.phaseOffset;
  const radiusScale = 14 + b.radialFrac * 24;
  let ox = Math.cos(wobble) * radiusScale;
  let oz = Math.sin(wobble * 1.15) * radiusScale;
  let oy = b.altOffset + Math.sin(wobble * 1.6) * 3.5;

  const scared = flock.scatterTimer > 0;
  if (scared) {
    const scatterFrac = clamp(flock.scatterTimer / 2.6, 0, 1);
    const burst = Math.sin(scatterFrac * Math.PI) * 48;
    const dx = flock.center.x - flock.scatterOrigin.x;
    const dz = flock.center.z - flock.scatterOrigin.z;
    const awayBase = Math.hypot(dx, dz) > 0.5 ? Math.atan2(dz, dx) : b.scatterDirAngle;
    const spreadAng = awayBase + (b.index - 3.5) * 0.42;
    ox += Math.cos(spreadAng) * burst;
    oz += Math.sin(spreadAng) * burst;
    oy += Math.sin(scatterFrac * Math.PI) * (10 + b.index * 1.8);
  }

  const targetX = flock.center.x + ox;
  const targetZ = flock.center.z + oz;
  const floorY = Math.max(0, getTerrainHeight(targetX, targetZ)) + 14;
  const targetY = Math.max(floorY, flock.center.y + oy);

  if (dt > 0) {
    const followAlpha = 1 - Math.exp(-(scared ? 7.5 : 3.8) * dt);
    b.position.x += (targetX - b.position.x) * followAlpha;
    b.position.y += (targetY - b.position.y) * followAlpha;
    b.position.z += (targetZ - b.position.z) * followAlpha;
    b.velocity.set(
      (b.position.x - _tmpBirdPrev.x) / dt,
      (b.position.y - _tmpBirdPrev.y) / dt,
      (b.position.z - _tmpBirdPrev.z) / dt,
    );
  } else {
    b.position.set(targetX, targetY, targetZ);
    b.velocity.set(0, 0, -10);
  }

  const horizSpeed = Math.hypot(b.velocity.x, b.velocity.z);
  if (horizSpeed > 0.4) {
    b.headingRad = Math.atan2(b.velocity.x, -b.velocity.z);
    b.pitchRad = clamp(Math.atan2(b.velocity.y, horizSpeed), -0.55, 0.55);
  }

  const orbitSign = flock.orbitSpeed >= 0 ? 1 : -1;
  b.bankRad = clamp(
    orbitSign * 0.26 + Math.cos(wobble) * 0.16 + (scared ? Math.sin(elapsedSec * 9 + b.index) * 0.35 : 0),
    -0.75,
    0.75,
  );

  // Alternate brisk wingbeats with soaring glides (rapid beating when startled)
  const flapRate = scared ? b.baseFlapFreq * 1.85 : b.baseFlapFreq;
  b.flapPhase += flapRate * Math.PI * 2 * Math.max(0, dt);
  const soarCycle = Math.sin(elapsedSec * 0.85 + b.soarBias);
  const flapAmp = scared ? 0.68 : soarCycle > 0.15 ? 0.08 : 0.48;
  const glideDihedral = soarCycle > 0.15 && !scared ? 0.14 : 0.05;
  b.flapAngleRad = glideDihedral + Math.sin(b.flapPhase) * flapAmp;
}

/** Creates initial ambient air traffic and bird flocks across Valley and Ridge islands. */
export function createAmbientState(): AmbientState {
  const traffic: TrafficAircraft[] = TRAFFIC_SPECS.map((spec) => {
    const t: TrafficAircraft = {
      id: spec.id,
      callsign: spec.callsign,
      kind: spec.kind,
      position: new Vector3(),
      velocity: new Vector3(),
      headingRad: 0,
      pitchRad: 0,
      bankRad: 0,
      speedMps: 0,
      phase: spec.phase,
      basePhase: spec.phase,
      trackType: spec.trackType,
      centerX: spec.centerX,
      centerZ: spec.centerZ,
      baseAlt: spec.baseAlt,
      altAmp: spec.altAmp,
      radiusX: spec.radiusX,
      radiusZ: spec.radiusZ,
      angularSpeed: spec.angularSpeed,
      liveryHex: spec.liveryHex,
      accentHex: spec.accentHex,
      hasContrail: spec.hasContrail,
      strobeOn: false,
      beaconPulse: 0,
      propAngle: spec.phase,
      contrailAcc: 0,
    };
    syncTrafficKinematics(t, 0);
    return t;
  });

  const flocks: BirdFlock[] = FLOCK_SPECS.map((spec) => {
    const flock: BirdFlock = {
      id: spec.id,
      kind: spec.kind,
      center: new Vector3(),
      baseX: spec.baseX,
      baseZ: spec.baseZ,
      clearanceM: spec.clearanceM,
      orbitRadius: spec.orbitRadius,
      orbitSpeed: spec.orbitSpeed,
      basePhase: spec.phase,
      phase: spec.phase,
      scatterTimer: 0,
      scatterCooldown: 0,
      scatterOrigin: new Vector3(),
      birds: [],
    };
    syncFlockCenter(flock);
    for (let i = 0; i < spec.count; i++) {
      const bird: BirdEntity = {
        flockId: spec.id,
        index: i,
        kind: spec.kind,
        position: new Vector3(),
        velocity: new Vector3(),
        headingRad: 0,
        pitchRad: 0,
        bankRad: 0,
        flapPhase: i * 0.85 + spec.phase,
        baseFlapFreq: spec.kind === 'gull' ? 3.2 + (i % 3) * 0.35 : 2.3 + (i % 3) * 0.25,
        flapAngleRad: 0,
        scale: spec.kind === 'gull' ? 0.95 + (i % 3) * 0.1 : 1.18 + (i % 3) * 0.12,
        radialFrac: 0.25 + ((i * 37) % 10) / 13,
        phaseOffset: (i / spec.count) * Math.PI * 2 + spec.phase,
        altOffset: ((i % 4) - 1.5) * 3.2,
        scatterDirAngle: (i / spec.count) * Math.PI * 2,
        soarBias: i * 1.1 + spec.phase,
      };
      syncBirdKinematics(flock, bird, 0, 0);
      flock.birds.push(bird);
    }
    return flock;
  });

  return {
    enabled: true,
    elapsedSec: 0,
    traffic,
    flocks,
    nearestTraffic: null,
    formationTimeSec: 0,
    flocksStartled: 0,
  };
}

/** Resets ambient traffic phases, flock scatter states, and proximity counters. */
export function resetAmbient(ambient: AmbientState): void {
  ambient.elapsedSec = 0;
  ambient.nearestTraffic = null;
  ambient.formationTimeSec = 0;
  ambient.flocksStartled = 0;

  for (const t of ambient.traffic) {
    t.phase = t.basePhase;
    t.contrailAcc = 0;
    syncTrafficKinematics(t, 0);
  }
  for (const flock of ambient.flocks) {
    flock.phase = flock.basePhase;
    flock.scatterTimer = 0;
    flock.scatterCooldown = 0;
    syncFlockCenter(flock);
    for (const bird of flock.birds) {
      syncBirdKinematics(flock, bird, 0, 0);
    }
  }
}

function distSq(a: Vector3, b: Vector3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

function normalizeHeadingDeltaDeg(aDeg: number, bDeg: number): number {
  const diff = Math.abs((((aDeg - bDeg) % 360) + 540) % 360 - 180);
  return diff;
}

function computeClockPosition(acHeadingDeg: number, bearingDeg: number): number {
  const rel = (((bearingDeg - acHeadingDeg) % 360) + 360) % 360;
  const clock = Math.round(rel / 30) % 12;
  return clock === 0 ? 12 : clock;
}

/**
 * Advances ambient air traffic and bird flocks, checks startle reactions, and
 * tracks nearest traffic advisory / formation flight status relative to the player.
 */
export function stepAmbient(
  ambient: AmbientState,
  state: FlightState,
  dt: number,
  outEvents?: AmbientEvent[],
  shockwavePos?: Vector3 | null,
): void {
  if (!ambient.enabled) {
    ambient.nearestTraffic = null;
    return;
  }

  const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
  ambient.elapsedSec += safeDt;

  let bestTraffic: TrafficAircraft | null = null;
  let bestDistSq = Infinity;

  for (const t of ambient.traffic) {
    t.phase += t.angularSpeed * safeDt;
    t.propAngle += (t.kind === 'twin-prop' ? 42 : 34) * safeDt;
    syncTrafficKinematics(t, ambient.elapsedSec);

    const dx = t.position.x - state.position.x;
    const dy = t.position.y - state.position.y;
    const dz = t.position.z - state.position.z;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestTraffic = t;
    }
  }

  if (bestTraffic) {
    const distanceM = Math.sqrt(bestDistSq);
    const relAltFt = (bestTraffic.position.y - state.position.y) * M_TO_FEET;
    const dx = bestTraffic.position.x - state.position.x;
    const dz = bestTraffic.position.z - state.position.z;
    let bearingDeg = Math.atan2(dx, -dz) * RAD2DEG;
    if (bearingDeg < 0) bearingDeg += 360;

    let trafficHdgDeg = bestTraffic.headingRad * RAD2DEG;
    if (trafficHdgDeg < 0) trafficHdgDeg += 360;
    const hdgDiff = normalizeHeadingDeltaDeg(state.headingDeg, trafficHdgDeg);

    const isFormation =
      !state.onGround &&
      !state.crashed &&
      distanceM <= TRAFFIC_FORMATION_DIST_M &&
      Math.abs(relAltFt) <= TRAFFIC_FORMATION_ALT_FT &&
      hdgDiff <= TRAFFIC_FORMATION_HDG_DEG;

    if (isFormation && safeDt > 0) {
      ambient.formationTimeSec += safeDt;
    }

    ambient.nearestTraffic = {
      aircraft: bestTraffic,
      distanceM,
      relAltFt,
      clockPos: computeClockPosition(state.headingDeg, bearingDeg),
      isFormation,
    };
  } else {
    ambient.nearestTraffic = null;
  }

  // Update bird flocks & check startle triggers from low passes or nearby explosions
  const playerRadiusSq = BIRD_SCATTER_RADIUS_M * BIRD_SCATTER_RADIUS_M;
  const blastRadiusSq = BIRD_EXPLOSION_SCATTER_RADIUS_M * BIRD_EXPLOSION_SCATTER_RADIUS_M;

  for (const flock of ambient.flocks) {
    flock.phase += flock.orbitSpeed * safeDt;
    flock.scatterTimer = Math.max(0, flock.scatterTimer - safeDt);
    flock.scatterCooldown = Math.max(0, flock.scatterCooldown - safeDt);
    syncFlockCenter(flock);

    const playerNear =
      !state.crashed && distSq(flock.center, state.position) <= playerRadiusSq;
    const blastNear =
      shockwavePos != null && distSq(flock.center, shockwavePos) <= blastRadiusSq;

    if ((playerNear || blastNear) && flock.scatterCooldown <= 0) {
      flock.scatterTimer = 2.6;
      flock.scatterCooldown = 6.0;
      flock.scatterOrigin.copy(blastNear && shockwavePos ? shockwavePos : state.position);
      ambient.flocksStartled++;
      outEvents?.push({
        type: 'flock-scatter',
        position: flock.center.clone(),
        kind: flock.kind,
      });
    }

    for (const bird of flock.birds) {
      syncBirdKinematics(flock, bird, safeDt, ambient.elapsedSec);
    }
  }
}
