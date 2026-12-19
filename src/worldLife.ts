import { Vector3 } from 'three';
import { isWaterBomberCapable } from './aircraft';
import type { EjectionState } from './ejection';
import { resetFirefighting, type FirefightingState } from './firefighting';
import { clamp, wrapAngleRad } from './math';
import type { FlightState } from './physics';
import { awardCustomStunt, type StuntEvent, type StuntTracker } from './stunts';
import { getTerrainHeight, isOnPavedSurface, sampleAlpineWater } from './terrain';

interface VesselState {
  readonly kind: 'ferry' | 'freighter' | 'sailboat' | 'cruise' | 'trawler' | 'tug';
  readonly cx: number;
  readonly cz: number;
  readonly rx: number;
  readonly rz: number;
  readonly angularSpeed: number;
  phase: number;
  readonly position: Vector3;
  headingRad: number;
}

interface BalloonState {
  readonly cx: number;
  readonly cz: number;
  readonly baseAltM: number;
  readonly colorHex: number;
  readonly festivalOnly: boolean;
  phase: number;
  readonly position: Vector3;
  groundY: number;
  burnerActive: boolean;
  active: boolean;
}

interface WhalePodState {
  readonly x: number;
  readonly z: number;
  phase: 'submerged' | 'breaching';
  timerSec: number;
  breachFrac: number;
  readonly breachDurationSec: number;
  readonly cooldownSec: number;
  readonly headingRad: number;
  breachPeakEmitted: boolean;
}

interface SarHeloState {
  phase: 'dormant' | 'inbound' | 'hovering' | 'hoisting' | 'rescued';
  readonly position: Vector3;
  headingRad: number;
  rotorPhase: number;
  hoverTimerSec: number;
  hoistTimerSec: number;
  hoistFrac: number;
}

interface SleighCameoState {
  active: boolean;
  emittedThisNight: boolean;
  readonly position: Vector3;
  timerSec: number;
}

interface FreeFlightDispatch {
  readonly kind: 'distress-flare' | 'spot-fire' | 'balloon-festival';
  readonly label: string;
  readonly position: Vector3;
  timerSec: number;
  flareAccSec: number;
}

export type WorldLifeEvent =
  | { readonly type: 'whale-breach'; readonly position: Vector3; readonly nearby: boolean }
  | { readonly type: 'distress-flare'; readonly position: Vector3 }
  | { readonly type: 'dispatch-started'; readonly kind: FreeFlightDispatch['kind']; readonly label: string }
  | { readonly type: 'dispatch-completed'; readonly kind: FreeFlightDispatch['kind']; readonly label: string }
  | { readonly type: 'sar-inbound' }
  | { readonly type: 'sar-hoisting' }
  | { readonly type: 'sar-rescued' }
  | { readonly type: 'sleigh-cameo' };

interface EagleState {
  readonly cx: number;
  readonly cz: number;
  readonly radiusM: number;
  readonly clearanceM: number;
  readonly angularSpeed: number;
  readonly isBald: boolean;
  phase: number;
  readonly position: Vector3;
  groundY: number;
  headingRad: number;
  bankRad: number;
  flapAngleRad: number;
}

interface GooseState {
  readonly flockIdx: number;
  readonly rank: number;
  readonly slotDepth: number;
  readonly slotSide: number;
  readonly cx: number;
  readonly cz: number;
  readonly rx: number;
  readonly rz: number;
  readonly clearanceM: number;
  readonly angularSpeed: number;
  readonly basePhase: number;
  phase: number;
  readonly position: Vector3;
  groundY: number;
  headingRad: number;
  bankRad: number;
  flapAngleRad: number;
}

interface ElkState {
  readonly homeX: number;
  readonly homeZ: number;
  readonly radiusM: number;
  readonly isStag: boolean;
  readonly basePhase: number;
  readonly baseStridePhase: number;
  phase: number;
  alertSec: number;
  fleeHeadingRad: number;
  readonly position: Vector3;
  headingRad: number;
  stridePhase: number;
}

interface GroundedRoamAnimal {
  readonly homeX: number;
  readonly homeZ: number;
  readonly spanM: number;
  readonly basePhase: number;
  readonly baseStridePhase: number;
  phase: number;
  alertSec: number;
  fleeHeadingRad: number;
  rearFrac: number;
  readonly position: Vector3;
  headingRad: number;
  stridePhase: number;
}

export interface WorldLifeState {
  elapsedSec: number;
  vessels: VesselState[];
  balloons: BalloonState[];
  whales: WhalePodState[];
  eagles: EagleState[];
  geese: GooseState[];
  elk: ElkState[];
  goats: GroundedRoamAnimal[];
  bears: GroundedRoamAnimal[];
  wolves: GroundedRoamAnimal[];
  sar: SarHeloState;
  sleigh: SleighCameoState;
  dispatch: FreeFlightDispatch | null;
  dispatchCooldownSec: number;
  balloonFestivalTimerSec: number;
  wildlifeGroundAccSec: number;
  wildlifeAirGroundAccSec: number;
}

const CURRENT_MONTH_ZERO_INDEXED = new Date().getMonth();

const VESSEL_SPECS: readonly {
  kind: VesselState['kind'];
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  speed: number;
  phase: number;
}[] = [
  { kind: 'ferry', cx: 2020, cz: 220, rx: 110, rz: 950, speed: 0.016, phase: 0.4 },
  { kind: 'freighter', cx: 1400, cz: 2100, rx: 900, rz: 380, speed: -0.011, phase: 1.9 },
  { kind: 'sailboat', cx: 350, cz: 1950, rx: 320, rz: 160, speed: 0.024, phase: 0.8 },
  { kind: 'sailboat', cx: -1450, cz: 1650, rx: 320, rz: 220, speed: -0.022, phase: 3.6 },
  { kind: 'cruise', cx: -800, cz: 2950, rx: 900, rz: 230, speed: 0.009, phase: 1.1 },
  { kind: 'trawler', cx: -2450, cz: -450, rx: 280, rz: 700, speed: -0.018, phase: 2.5 },
  { kind: 'trawler', cx: 1350, cz: -2950, rx: 420, rz: 220, speed: 0.019, phase: 0.7 },
  { kind: 'tug', cx: 1020, cz: 1880, rx: 380, rz: 140, speed: -0.026, phase: 3.1 },
];

const BALLOON_SPECS: readonly [number, number, number, number, boolean][] = [
  [-1180, 120, 235, 0xf59e0b, false],
  [-680, -1020, 240, 0xef4444, false],
  [2120, -2180, 220, 0x10b981, false],
  [650, -350, 200, 0xf97316, true],
  [820, -180, 245, 0x22d3ee, true],
  [520, -510, 230, 0xfacc15, true],
  [740, -640, 265, 0x4ade80, true],
];

export const WHALE_POD_SPOTS: readonly { readonly x: number; readonly z: number; readonly headingRad: number }[] = [
  { x: -1700, z: -1800, headingRad: 0.65 },
  { x: 1650, z: 1550, headingRad: -2.1 },
];

// [cx, cz, radiusM, clearanceM, angularSpeed, phase, isBald]
const EAGLE_SPECS: readonly [number, number, number, number, number, number, boolean][] = [
  [-720, -480, 175, 95, 0.22, 0.2, true],
  [-720, -480, 145, 118, 0.25, 2.4, false],
  [-720, -480, 210, 82, 0.19, 4.3, true],
  [-760, 680, 185, 110, -0.21, 0.8, true],
  [-760, 680, 150, 132, -0.24, 3.1, false],
  [-760, 680, 220, 92, -0.18, 5.0, false],
  [2280, -2380, 165, 88, 0.23, 1.4, true],
  [2280, -2380, 195, 112, 0.2, 4.1, false],
  [960, 480, 190, 98, 0.21, 0.6, true],
  [960, 480, 155, 122, 0.24, 3.7, false],
  [585, -1080, 175, 92, -0.22, 1.2, true],
  [585, -1080, 205, 114, -0.19, 4.5, false],
  [1480, -760, 210, 108, 0.2, 0.9, true],
  [1480, -760, 170, 134, 0.23, 3.3, false],
  [2480, -1420, 185, 96, -0.21, 2.1, true],
  [2480, -1420, 150, 120, -0.25, 5.2, false],
];

// Migrating V-formation geese flights: [cx, cz, rx, rz, clearanceM, speed, count, basePhase]
const GOOSE_FLOCK_SPECS: readonly [number, number, number, number, number, number, number, number][] = [
  [-190, 0, 520, 1050, 185, 0.052, 9, 0.4],
  [1860, -1460, 680, 580, 210, -0.048, 7, 2.2],
  [-780, 220, 540, 660, 195, 0.056, 7, 4.1],
];

const ELK_HERD_SPECS: readonly [number, number, number, number][] = [
  [-480, 560, 58, 5],
  [-595, 735, 52, 5],
  [-430, -940, 55, 4],
  [780, 320, 56, 5],
  [1940, -1840, 52, 4],
  [2680, -1580, 58, 5],
];

const GOAT_BAND_SPECS: readonly [number, number, number, number][] = [
  [-880, -680, 42, 4],
  [720, -1120, 44, 4],
  [980, 740, 44, 4],
  [2280, -2420, 40, 4],
];

const BEAR_SPECS: readonly [number, number, number][] = [
  [-620, 680, 22],
  [-915, 960, 18],
  [625, -1025, 20],
  [-1085, 1020, 18],
  [440, -1340, 20],
  [2020, -2220, 22],
  [2840, -2060, 20],
];

const WOLF_PACK_SPECS: readonly [number, number, number, number][] = [
  [-960, 120, 65, 5],
  [1020, -240, 62, 4],
  [2560, -2380, 64, 4],
];

export const WILDLIFE_CLEARING_ZONES: readonly { readonly x: number; readonly z: number; readonly radiusM: number }[] =
  [
    ...ELK_HERD_SPECS.map(([x, z, radiusM]) => ({ x, z, radiusM: radiusM + 34 })),
    ...WOLF_PACK_SPECS.map(([x, z, radiusM]) => ({ x, z, radiusM: radiusM + 28 })),
  ];

function syncEaglePose(e: EagleState, elapsed: number, sampleGround: boolean): void {
  const x = e.cx + Math.cos(e.phase) * e.radiusM;
  const z = e.cz + Math.sin(e.phase) * e.radiusM;
  const vx = -Math.sin(e.phase) * e.radiusM * e.angularSpeed;
  const vz = Math.cos(e.phase) * e.radiusM * e.angularSpeed;
  if (sampleGround) e.groundY = Math.max(0, getTerrainHeight(x, z));
  e.position.set(x, e.groundY + e.clearanceM + Math.sin(e.phase * 2) * 14, z);
  e.headingRad = wrapAngleRad(Math.atan2(vx, -vz));
  e.bankRad = Math.sign(e.angularSpeed) * 0.34;
  // Mostly majestic thermal glide with periodic slow wingbeats
  const beatWindow = Math.sin(elapsed * 0.65 + e.phase) > 0.55 ? 1 : 0.08;
  e.flapAngleRad = Math.sin(elapsed * 7.2 + e.phase * 3) * 0.38 * beatWindow + 0.08;
}

const _gooseLeader = { lx: 0, lz: 0, fwdX: 0, fwdZ: -1, rightX: 1, rightZ: 0, headingRad: 0, bankRad: 0 };

function evalGooseLeader(g: GooseState): void {
  const cosP = Math.cos(g.phase);
  const sinP = Math.sin(g.phase);
  _gooseLeader.lx = g.cx + cosP * g.rx;
  _gooseLeader.lz = g.cz + sinP * g.rz;
  const vx = -sinP * g.rx * g.angularSpeed;
  const vz = cosP * g.rz * g.angularSpeed;
  const speed = Math.max(1e-4, Math.hypot(vx, vz));
  _gooseLeader.fwdX = vx / speed;
  _gooseLeader.fwdZ = vz / speed;
  _gooseLeader.rightX = -_gooseLeader.fwdZ;
  _gooseLeader.rightZ = _gooseLeader.fwdX;
  _gooseLeader.headingRad = wrapAngleRad(Math.atan2(vx, -vz));
  _gooseLeader.bankRad = Math.sign(g.angularSpeed) * 0.14;
}

function syncGooseFromLeader(g: GooseState, elapsed: number, sampleGround: boolean): void {
  const x =
    _gooseLeader.lx - _gooseLeader.fwdX * (g.slotDepth * 13) + _gooseLeader.rightX * (g.slotSide * g.slotDepth * 9.5);
  const z =
    _gooseLeader.lz - _gooseLeader.fwdZ * (g.slotDepth * 13) + _gooseLeader.rightZ * (g.slotSide * g.slotDepth * 9.5);
  if (sampleGround) g.groundY = Math.max(0, getTerrainHeight(x, z));
  g.position.set(x, g.groundY + g.clearanceM + Math.sin(elapsed * 0.9 + g.rank * 0.5) * 2.4, z);
  g.headingRad = _gooseLeader.headingRad;
  g.bankRad = _gooseLeader.bankRad;
  g.flapAngleRad = Math.sin(elapsed * 8.4 + g.rank * 0.48 + g.flockIdx) * 0.46;
}

function syncGeeseFlocks(geese: readonly GooseState[], elapsed: number, sampleGround: boolean, dt = 0): void {
  let prevFlock = -1;
  for (let i = 0; i < geese.length; i++) {
    const g = geese[i];
    if (dt !== 0) g.phase = wrapAngleRad(g.phase + g.angularSpeed * dt);
    if (g.flockIdx !== prevFlock) {
      prevFlock = g.flockIdx;
      evalGooseLeader(g);
    }
    syncGooseFromLeader(g, elapsed, sampleGround);
  }
}

function advanceGroundedRoam(
  animal: { position: Vector3; headingRad: number; phase: number },
  homeX: number,
  homeZ: number,
  spanM: number,
  fleeFrac: number,
  fleeHeadingRad: number,
): void {
  const prevX = animal.position.x;
  const prevY = animal.position.y;
  const prevZ = animal.position.z;
  const hdg = syncGroundedRoam(homeX, homeZ, spanM, animal.phase, fleeFrac, fleeHeadingRad, animal.position);
  if (
    isOnPavedSurface(animal.position.x, animal.position.z) ||
    sampleAlpineWater(animal.position.x, animal.position.z) !== null
  ) {
    animal.position.set(prevX, prevY, prevZ);
  } else {
    animal.headingRad = hdg;
  }
}

function updateAlertAndAdvance(
  animal: {
    position: Vector3;
    alertSec: number;
    fleeHeadingRad: number;
    phase: number;
    stridePhase: number;
    headingRad: number;
  },
  homeX: number,
  homeZ: number,
  span: number,
  alertRadiusM: number,
  alertDurSec: number,
  calmSpeed: number,
  alertSpeed: number,
  calmStride: number,
  alertStride: number,
  state: FlightState,
  dt: number,
): void {
  const dxAc = animal.position.x - state.position.x;
  const dyAc = animal.position.y - state.position.y;
  const dzAc = animal.position.z - state.position.z;
  if (!state.crashed && dxAc * dxAc + dyAc * dyAc + dzAc * dzAc < alertRadiusM * alertRadiusM) {
    animal.alertSec = alertDurSec;
    animal.fleeHeadingRad = wrapAngleRad(Math.atan2(dxAc, -dzAc));
  } else if (animal.alertSec > 0) {
    animal.alertSec = Math.max(0, animal.alertSec - dt);
  }
  const alerted = animal.alertSec > 0;
  animal.phase += dt * (alerted ? alertSpeed : calmSpeed);
  animal.stridePhase += dt * (alerted ? alertStride : calmStride);
  advanceGroundedRoam(animal, homeX, homeZ, span, clamp(animal.alertSec / alertDurSec, 0, 1), animal.fleeHeadingRad);
}

function syncGroundedRoam(
  homeX: number,
  homeZ: number,
  span: number,
  phase: number,
  alertFrac: number,
  fleeHeadingRad: number,
  outPos: Vector3,
): number {
  const ox = Math.cos(phase) * span + Math.sin(phase * 1.7) * span * 0.35;
  const oz = Math.sin(phase * 0.85) * span + Math.cos(phase * 1.4) * span * 0.35;
  const dx = -Math.sin(phase) * span + Math.cos(phase * 1.7) * span * 0.6;
  const dz = Math.cos(phase * 0.85) * span * 0.85 - Math.sin(phase * 1.4) * span * 0.5;
  let x = homeX + ox;
  let z = homeZ + oz;
  if (alertFrac > 0.01) {
    x += Math.sin(fleeHeadingRad) * alertFrac * 24;
    z -= Math.cos(fleeHeadingRad) * alertFrac * 24;
  }
  const y = Math.max(0.5, getTerrainHeight(x, z));
  outPos.set(x, y, z);
  return alertFrac > 0.25 ? fleeHeadingRad : wrapAngleRad(Math.atan2(dx, -dz));
}

function syncVesselPose(v: VesselState): void {
  const x = v.cx + Math.cos(v.phase) * v.rx;
  const z = v.cz + Math.sin(v.phase) * v.rz;
  const vx = -Math.sin(v.phase) * v.rx * v.angularSpeed;
  const vz = Math.cos(v.phase) * v.rz * v.angularSpeed;
  v.position.set(x, 0.2, z);
  v.headingRad = wrapAngleRad(Math.atan2(vx, -vz));
}

function syncBalloonPose(b: BalloonState, sampleGround: boolean): void {
  const x = b.cx + Math.sin(b.phase * 0.6) * 110;
  const z = b.cz + Math.cos(b.phase * 0.45) * 90;
  const bob = Math.sin(b.phase * 1.4) * 18;
  if (sampleGround) b.groundY = Math.max(0, getTerrainHeight(x, z));
  b.position.set(x, Math.max(b.groundY + 70, b.baseAltM + bob), z);
  b.burnerActive = Math.cos(b.phase * 1.4) > 0.2;
}

const _sarDelta = new Vector3();

export function createWorldLifeState(): WorldLifeState {
  const vessels: VesselState[] = VESSEL_SPECS.map((s) => {
    const v: VesselState = {
      kind: s.kind,
      cx: s.cx,
      cz: s.cz,
      rx: s.rx,
      rz: s.rz,
      angularSpeed: s.speed,
      phase: s.phase,
      position: new Vector3(),
      headingRad: 0,
    };
    syncVesselPose(v);
    return v;
  });

  const balloons: BalloonState[] = BALLOON_SPECS.map(([cx, cz, baseAltM, colorHex, festivalOnly], i) => {
    const groundY = Math.max(0, getTerrainHeight(cx, cz));
    const b: BalloonState = {
      cx,
      cz,
      baseAltM: Math.max(groundY + 85, baseAltM),
      colorHex,
      festivalOnly,
      phase: i * 1.15,
      position: new Vector3(),
      groundY,
      burnerActive: false,
      active: !festivalOnly,
    };
    syncBalloonPose(b, true);
    return b;
  });

  const eagles: EagleState[] = EAGLE_SPECS.map(([cx, cz, radiusM, clearanceM, angularSpeed, phase, isBald]) => {
    const e: EagleState = {
      cx,
      cz,
      radiusM,
      clearanceM,
      angularSpeed,
      isBald,
      phase,
      position: new Vector3(),
      groundY: 0,
      headingRad: 0,
      bankRad: 0,
      flapAngleRad: 0.1,
    };
    syncEaglePose(e, 0, true);
    return e;
  });

  const geese: GooseState[] = [];
  GOOSE_FLOCK_SPECS.forEach(([cx, cz, rx, rz, clearanceM, angularSpeed, count, basePhase], flockIdx) => {
    for (let rank = 0; rank < count; rank++) {
      const slotDepth = Math.ceil(rank / 2);
      const slotSide = rank === 0 ? 0 : rank % 2 === 1 ? -1 : 1;
      const g: GooseState = {
        flockIdx,
        rank,
        slotDepth,
        slotSide,
        cx,
        cz,
        rx,
        rz,
        clearanceM,
        angularSpeed,
        basePhase,
        phase: basePhase,
        position: new Vector3(),
        groundY: 0,
        headingRad: 0,
        bankRad: 0,
        flapAngleRad: 0,
      };
      geese.push(g);
    }
  });
  syncGeeseFlocks(geese, 0, true);

  const elk: ElkState[] = [];
  ELK_HERD_SPECS.forEach(([hx, hz, radiusM, count], herdIdx) => {
    for (let i = 0; i < count; i++) {
      const phase = herdIdx * 2.1 + (i / count) * Math.PI * 2;
      const item: ElkState = {
        homeX: hx + Math.cos(i * 1.9) * (radiusM * 0.45),
        homeZ: hz + Math.sin(i * 1.9) * (radiusM * 0.45),
        radiusM: 18 + (i % 3) * 7,
        isStag: i === 0,
        basePhase: phase,
        baseStridePhase: i * 1.3,
        phase,
        alertSec: 0,
        fleeHeadingRad: 0,
        position: new Vector3(),
        headingRad: 0,
        stridePhase: i * 1.3,
      };
      item.headingRad = syncGroundedRoam(item.homeX, item.homeZ, item.radiusM, item.phase, 0, 0, item.position);
      elk.push(item);
    }
  });

  const goats: GroundedRoamAnimal[] = [];
  GOAT_BAND_SPECS.forEach(([hx, hz, spanM, count], bandIdx) => {
    for (let i = 0; i < count; i++) {
      const phase = bandIdx * 1.7 + i * 1.5;
      const g: GroundedRoamAnimal = {
        homeX: hx + (i - 1.5) * 14,
        homeZ: hz + (i % 2 === 0 ? -10 : 12),
        spanM: spanM * 0.45,
        basePhase: phase,
        baseStridePhase: i * 1.1,
        phase,
        alertSec: 0,
        fleeHeadingRad: 0,
        rearFrac: 0,
        position: new Vector3(),
        headingRad: 0,
        stridePhase: i * 1.1,
      };
      g.headingRad = syncGroundedRoam(g.homeX, g.homeZ, g.spanM, g.phase, 0, 0, g.position);
      goats.push(g);
    }
  });

  const bears: GroundedRoamAnimal[] = BEAR_SPECS.map(([hx, hz, spanM], i) => {
    const basePhase = i * 2.2;
    const baseStridePhase = i * 0.9;
    const b: GroundedRoamAnimal = {
      homeX: hx,
      homeZ: hz,
      spanM,
      basePhase,
      baseStridePhase,
      phase: basePhase,
      alertSec: 0,
      fleeHeadingRad: 0,
      rearFrac: 0,
      position: new Vector3(),
      headingRad: 0,
      stridePhase: baseStridePhase,
    };
    b.headingRad = syncGroundedRoam(b.homeX, b.homeZ, b.spanM, b.phase, 0, 0, b.position);
    return b;
  });

  const wolves: GroundedRoamAnimal[] = [];
  WOLF_PACK_SPECS.forEach(([hx, hz, spanM, count], packIdx) => {
    for (let i = 0; i < count; i++) {
      const basePhase = packIdx * 1.9 + i * 0.24;
      const w: GroundedRoamAnimal = {
        homeX: hx + (i % 2 === 0 ? -6 : 6),
        homeZ: hz + (i - 1.5) * 5,
        spanM: spanM * 0.65,
        basePhase,
        baseStridePhase: i * 1.05,
        phase: basePhase,
        alertSec: 0,
        fleeHeadingRad: 0,
        rearFrac: 0,
        position: new Vector3(),
        headingRad: 0,
        stridePhase: i * 1.05,
      };
      w.headingRad = syncGroundedRoam(w.homeX, w.homeZ, w.spanM, w.phase, 0, 0, w.position);
      wolves.push(w);
    }
  });

  return {
    elapsedSec: 0,
    vessels,
    balloons,
    whales: WHALE_POD_SPOTS.map((spot, i) => ({
      x: spot.x,
      z: spot.z,
      phase: 'submerged' as const,
      timerSec: i === 0 ? 8 : 21,
      breachFrac: 0,
      breachDurationSec: 3.8,
      cooldownSec: i === 0 ? 32 : 38,
      headingRad: spot.headingRad,
      breachPeakEmitted: false,
    })),
    eagles,
    geese,
    elk,
    goats,
    bears,
    wolves,
    sar: {
      phase: 'dormant',
      position: new Vector3(),
      headingRad: 0,
      rotorPhase: 0,
      hoverTimerSec: 0,
      hoistTimerSec: 0,
      hoistFrac: 0,
    },
    sleigh: {
      active: false,
      emittedThisNight: false,
      position: new Vector3(),
      timerSec: 0,
    },
    dispatch: null,
    dispatchCooldownSec: 65,
    balloonFestivalTimerSec: 0,
    wildlifeGroundAccSec: 0,
    wildlifeAirGroundAccSec: 0,
  };
}

export function resetWorldLife(wl: WorldLifeState): void {
  wl.elapsedSec = 0;
  wl.wildlifeGroundAccSec = 0;
  wl.wildlifeAirGroundAccSec = 0;
  for (let i = 0; i < wl.vessels.length; i++) {
    wl.vessels[i].phase = VESSEL_SPECS[i].phase;
    syncVesselPose(wl.vessels[i]);
  }
  for (let i = 0; i < wl.balloons.length; i++) {
    const b = wl.balloons[i];
    b.phase = i * 1.15;
    b.active = !b.festivalOnly;
    syncBalloonPose(b, true);
  }
  for (let i = 0; i < wl.whales.length; i++) {
    const w = wl.whales[i];
    w.phase = 'submerged';
    w.timerSec = i === 0 ? 8 : 21;
    w.breachFrac = 0;
    w.breachPeakEmitted = false;
  }
  for (let i = 0; i < wl.eagles.length; i++) {
    wl.eagles[i].phase = EAGLE_SPECS[i][5];
    syncEaglePose(wl.eagles[i], 0, true);
  }
  for (let i = 0; i < wl.geese.length; i++) {
    wl.geese[i].phase = wl.geese[i].basePhase;
  }
  syncGeeseFlocks(wl.geese, 0, true);
  for (let i = 0; i < wl.elk.length; i++) {
    const e = wl.elk[i];
    e.phase = e.basePhase;
    e.stridePhase = e.baseStridePhase;
    e.alertSec = 0;
    e.fleeHeadingRad = 0;
    e.headingRad = syncGroundedRoam(e.homeX, e.homeZ, e.radiusM, e.phase, 0, 0, e.position);
  }
  for (let gIdx = 0; gIdx < 3; gIdx++) {
    const list = gIdx === 0 ? wl.goats : gIdx === 1 ? wl.bears : wl.wolves;
    for (let i = 0; i < list.length; i++) {
      const animal = list[i];
      animal.phase = animal.basePhase;
      animal.stridePhase = animal.baseStridePhase;
      animal.alertSec = 0;
      animal.fleeHeadingRad = 0;
      animal.rearFrac = 0;
      animal.headingRad = syncGroundedRoam(
        animal.homeX,
        animal.homeZ,
        animal.spanM,
        animal.phase,
        0,
        0,
        animal.position,
      );
    }
  }
  wl.sar.phase = 'dormant';
  wl.sar.position.set(0, 0, 0);
  wl.sar.headingRad = 0;
  wl.sar.rotorPhase = 0;
  wl.sar.hoverTimerSec = 0;
  wl.sar.hoistTimerSec = 0;
  wl.sar.hoistFrac = 0;
  wl.sleigh.active = false;
  wl.sleigh.emittedThisNight = false;
  wl.sleigh.position.set(0, 0, 0);
  wl.sleigh.timerSec = 0;
  wl.dispatch = null;
  wl.dispatchCooldownSec = 65;
  wl.balloonFestivalTimerSec = 0;
}

function clearActiveDispatch(wl: WorldLifeState, firefighting?: FirefightingState): void {
  if (wl.dispatch?.kind === 'spot-fire' && firefighting?.active) {
    resetFirefighting(firefighting, { active: false });
  }
  if (wl.dispatch?.kind === 'balloon-festival') {
    wl.balloonFestivalTimerSec = 0;
  }
  wl.dispatch = null;
}

export function stepWorldLife(
  wl: WorldLifeState,
  state: FlightState,
  dt: number,
  opts: {
    eject?: EjectionState;
    firefighting?: FirefightingState;
    activeMission: boolean;
    isNight: boolean;
    monthZeroIndexed?: number;
    stunts?: StuntTracker;
    stuntEvents?: StuntEvent[];
  },
  outEvents?: WorldLifeEvent[],
): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  wl.elapsedSec += dt;

  // 1. Vessels along deep coastal shipping channels
  for (const v of wl.vessels) {
    v.phase = wrapAngleRad(v.phase + v.angularSpeed * dt);
    syncVesselPose(v);
  }

  // 2. Hot-air balloons drifting gently (refresh terrain floor at 10 Hz, orbit smoothly every tick)
  wl.wildlifeAirGroundAccSec += dt;
  const sampleAirGround = wl.wildlifeAirGroundAccSec >= 0.1;
  if (sampleAirGround) wl.wildlifeAirGroundAccSec = 0;

  if (wl.balloonFestivalTimerSec > 0) {
    wl.balloonFestivalTimerSec = Math.max(0, wl.balloonFestivalTimerSec - dt);
  }
  for (let i = 0; i < wl.balloons.length; i++) {
    const b = wl.balloons[i];
    b.active = !b.festivalOnly || wl.balloonFestivalTimerSec > 0;
    if (!b.active) continue;
    b.phase += dt * 0.25;
    syncBalloonPose(b, sampleAirGround);
  }

  // 3. Breaching Humpback Whales
  for (const w of wl.whales) {
    if (w.phase === 'submerged') {
      w.timerSec -= dt;
      if (w.timerSec <= 0) {
        w.phase = 'breaching';
        w.timerSec = 0;
        w.breachFrac = 0;
        w.breachPeakEmitted = false;
      }
    } else {
      w.timerSec += dt;
      w.breachFrac = clamp(w.timerSec / w.breachDurationSec, 0, 1);
      if (!w.breachPeakEmitted && w.breachFrac >= 0.35) {
        w.breachPeakEmitted = true;
        const nearby = Math.hypot(state.position.x - w.x, state.position.z - w.z) <= 2200;
        outEvents?.push({ type: 'whale-breach', position: new Vector3(w.x, 1, w.z), nearby });
      }
      if (w.timerSec >= w.breachDurationSec) {
        w.phase = 'submerged';
        w.timerSec = w.cooldownSec;
        w.breachFrac = 0;
      }
    }

    if (
      w.phase === 'breaching' &&
      opts.stunts &&
      !state.onGround &&
      !state.crashed &&
      !state.pilotless &&
      state.airspeedKnots <= 190 &&
      state.altitudeFeet <= 900 &&
      Math.hypot(state.position.x - w.x, state.position.z - w.z) <= 550
    ) {
      awardCustomStunt(opts.stunts, 'whale-watcher', 'WHALE WATCHER', 'STRAIT POD', 30, opts.stuntEvents);
    }
  }

  // 3b. Alpine Wildlife: Soaring Eagles & V-Geese (smooth orbit every tick, 10 Hz terrain floor); Grounded herds @ 20 Hz
  for (let i = 0; i < wl.eagles.length; i++) {
    const e = wl.eagles[i];
    e.phase = wrapAngleRad(e.phase + e.angularSpeed * dt);
    syncEaglePose(e, wl.elapsedSec, sampleAirGround);
  }
  syncGeeseFlocks(wl.geese, wl.elapsedSec, sampleAirGround, dt);

  wl.wildlifeGroundAccSec += dt;
  if (wl.wildlifeGroundAccSec >= 0.05) {
    const gDt = wl.wildlifeGroundAccSec;
    wl.wildlifeGroundAccSec = 0;
    for (let i = 0; i < wl.elk.length; i++) {
      const k = wl.elk[i];
      updateAlertAndAdvance(k, k.homeX, k.homeZ, k.radiusM, 235, 4.5, 0.085, 0.34, 2.6, 9.8, state, gDt);
    }
    for (let i = 0; i < wl.goats.length; i++) {
      const g = wl.goats[i];
      updateAlertAndAdvance(g, g.homeX, g.homeZ, g.spanM, 190, 3.5, 0.095, 0.32, 3.0, 9.5, state, gDt);
    }
    for (let i = 0; i < wl.wolves.length; i++) {
      const w = wl.wolves[i];
      updateAlertAndAdvance(w, w.homeX, w.homeZ, w.spanM, 210, 4.0, 0.135, 0.38, 4.4, 11.5, state, gDt);
    }
    for (let i = 0; i < wl.bears.length; i++) {
      const b = wl.bears[i];
      const dxAc = b.position.x - state.position.x;
      const dyAc = b.position.y - state.position.y;
      const dzAc = b.position.z - state.position.z;
      if (!state.crashed && dxAc * dxAc + dyAc * dyAc + dzAc * dzAc < 180 * 180) {
        b.alertSec = 3.2;
        b.headingRad = wrapAngleRad(Math.atan2(-dxAc, dzAc));
      } else if (b.alertSec > 0) {
        b.alertSec = Math.max(0, b.alertSec - gDt);
      }
      b.rearFrac = clamp(b.rearFrac + (b.alertSec > 0.25 ? 1 : -1) * gDt * 2.8, 0, 1);
      if (b.rearFrac < 0.2) {
        b.phase += gDt * 0.065;
        b.stridePhase += gDt * 2.2;
        advanceGroundedRoam(b, b.homeX, b.homeZ, b.spanM, 0, 0);
      }
    }
  }

  // 4. Coast Guard SAR Rescue Helicopter
  const eject = opts.eject;
  if (!eject || eject.phase === 'none') {
    wl.sar.phase = 'dormant';
    wl.sar.hoistFrac = 0;
  } else {
    wl.sar.rotorPhase = (wl.sar.rotorPhase + dt * 28) % (Math.PI * 2);
    if (wl.sar.phase === 'dormant' && eject.phase === 'landed') {
      wl.sar.phase = 'inbound';
      const sx = eject.pilotPos.x + 620;
      const sz = eject.pilotPos.z + 580;
      const minStartY = Math.max(0, getTerrainHeight(sx, sz)) + 25;
      wl.sar.position.set(sx, Math.max(minStartY, eject.pilotPos.y + 85), sz);
      wl.sar.hoverTimerSec = 0;
      wl.sar.hoistTimerSec = 0;
      wl.sar.hoistFrac = 0;
      outEvents?.push({ type: 'sar-inbound' });
    } else if (wl.sar.phase === 'inbound') {
      const targetY = eject.pilotPos.y + 18;
      const dx = eject.pilotPos.x - wl.sar.position.x;
      const dy = targetY - wl.sar.position.y;
      const dz = eject.pilotPos.z - wl.sar.position.z;
      const dist = Math.hypot(dx, dy, dz);
      wl.sar.headingRad = wrapAngleRad(Math.atan2(dx, -dz));
      if (dist <= 8) {
        wl.sar.phase = 'hovering';
        wl.sar.hoverTimerSec = 1.4;
      } else {
        const speed = dist > 120 ? 64 : Math.max(12, dist * 0.75);
        _sarDelta.set(dx, dy, dz).divideScalar(dist);
        wl.sar.position.addScaledVector(_sarDelta, Math.min(dist, speed * dt));
        const minClearY = Math.max(0, getTerrainHeight(wl.sar.position.x, wl.sar.position.z)) + 16;
        if (wl.sar.position.y < minClearY) wl.sar.position.y = minClearY;
      }
    } else if (wl.sar.phase === 'hovering') {
      wl.sar.position.set(eject.pilotPos.x, eject.pilotPos.y + 18, eject.pilotPos.z);
      wl.sar.hoverTimerSec -= dt;
      if (wl.sar.hoverTimerSec <= 0) {
        wl.sar.phase = 'hoisting';
        wl.sar.hoistTimerSec = 0;
        outEvents?.push({ type: 'sar-hoisting' });
      }
    } else if (wl.sar.phase === 'hoisting') {
      wl.sar.position.set(eject.pilotPos.x, eject.pilotPos.y + 18, eject.pilotPos.z);
      wl.sar.hoistTimerSec += dt;
      wl.sar.hoistFrac = Math.sin(clamp(wl.sar.hoistTimerSec / 4.0, 0, 1) * Math.PI);
      if (wl.sar.hoistTimerSec >= 4.0) {
        wl.sar.phase = 'rescued';
        wl.sar.hoistFrac = 0;
        outEvents?.push({ type: 'sar-rescued' });
      }
    } else if (wl.sar.phase === 'rescued') {
      // Bank gently away after pickup
      wl.sar.position.x += Math.sin(wl.sar.headingRad) * 28 * dt;
      wl.sar.position.y += 6 * dt;
      wl.sar.position.z -= Math.cos(wl.sar.headingRad) * 28 * dt;
      const minDepY = Math.max(0, getTerrainHeight(wl.sar.position.x, wl.sar.position.z)) + 20;
      if (wl.sar.position.y < minDepY) wl.sar.position.y = minDepY;
    }
  }

  // 5. December night sleigh cameo
  const month = opts.monthZeroIndexed ?? CURRENT_MONTH_ZERO_INDEXED;
  if (month === 11 && opts.isNight) {
    if (!wl.sleigh.active && !wl.sleigh.emittedThisNight && !state.onGround && !state.crashed) {
      wl.sleigh.active = true;
      wl.sleigh.emittedThisNight = true;
      wl.sleigh.timerSec = 18;
      wl.sleigh.position.set(state.position.x - 1400, Math.max(420, state.position.y + 140), state.position.z - 650);
      outEvents?.push({ type: 'sleigh-cameo' });
    } else if (wl.sleigh.active) {
      wl.sleigh.timerSec -= dt;
      wl.sleigh.position.x += 175 * dt;
      wl.sleigh.position.y += Math.sin(wl.elapsedSec * 2.2) * 5 * dt;
      if (wl.sleigh.timerSec <= 0) {
        wl.sleigh.active = false;
      }
    }
  } else {
    wl.sleigh.active = false;
    if (!opts.isNight) wl.sleigh.emittedThisNight = false;
  }

  // 6. Spontaneous Free-Flight Dispatches
  if (opts.activeMission || state.crashed || state.pilotless) {
    clearActiveDispatch(wl, opts.firefighting);
    return;
  }

  if (wl.dispatch) {
    wl.dispatch.timerSec -= dt;
    const completeDispatch = (clearFire = false): void => {
      const { kind, label } = wl.dispatch!;
      if (clearFire) clearActiveDispatch(wl, opts.firefighting);
      else wl.dispatch = null;
      wl.dispatchCooldownSec = 95;
      outEvents?.push({ type: 'dispatch-completed', kind, label });
    };
    if (wl.dispatch.kind === 'distress-flare') {
      const sail = wl.vessels[2];
      wl.dispatch.position.copy(sail.position);
      wl.dispatch.flareAccSec += dt;
      if (wl.dispatch.flareAccSec >= 6.0) {
        wl.dispatch.flareAccSec = 0;
        outEvents?.push({ type: 'distress-flare', position: sail.position.clone() });
      }
      if (
        !state.onGround &&
        Math.hypot(state.position.x - sail.position.x, state.position.z - sail.position.z) <= 360
      ) {
        completeDispatch();
        return;
      }
    } else if (wl.dispatch.kind === 'spot-fire') {
      if (!opts.firefighting?.active) {
        wl.dispatch = null;
        return;
      }
      if (opts.firefighting.extinguishedCount >= 1) {
        completeDispatch(true);
        return;
      }
    } else if (wl.dispatch.kind === 'balloon-festival') {
      if (
        !state.onGround &&
        Math.hypot(state.position.x - wl.dispatch.position.x, state.position.z - wl.dispatch.position.z) <= 650
      ) {
        completeDispatch();
        return;
      }
    }

    if (wl.dispatch && wl.dispatch.timerSec <= 0) {
      clearActiveDispatch(wl, opts.firefighting);
      wl.dispatchCooldownSec = 85;
    }
    return;
  }

  if (!state.onGround) {
    wl.dispatchCooldownSec -= dt;
    if (wl.dispatchCooldownSec <= 0) {
      wl.dispatchCooldownSec = 110;
      const roll = Math.abs(Math.sin(wl.elapsedSec * 1.73));
      if (isWaterBomberCapable(state.aircraftId) && roll < 0.45 && opts.firefighting && !opts.firefighting.active) {
        resetFirefighting(opts.firefighting, { active: true, initialLoadFrac: 1, fireIds: ['fire-vly-south'] });
        const f = opts.firefighting.fires[0];
        wl.dispatch = {
          kind: 'spot-fire',
          label: 'SPOT BRUSHFIRE',
          position: new Vector3(f ? f.x : 560, f ? f.y : 20, f ? f.z : 720),
          timerSec: 120,
          flareAccSec: 0,
        };
      } else if (roll < 0.72) {
        const sail = wl.vessels[2];
        wl.dispatch = {
          kind: 'distress-flare',
          label: 'SAILBOAT DISTRESS',
          position: sail.position.clone(),
          timerSec: 105,
          flareAccSec: 5.5,
        };
      } else {
        wl.balloonFestivalTimerSec = 95;
        wl.dispatch = {
          kind: 'balloon-festival',
          label: 'BALLOON FESTIVAL',
          position: new Vector3(680, 230, -400),
          timerSec: 95,
          flareAccSec: 0,
        };
      }
      outEvents?.push({ type: 'dispatch-started', kind: wl.dispatch.kind, label: wl.dispatch.label });
    }
  }
}
