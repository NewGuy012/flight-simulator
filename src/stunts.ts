import { Vector3 } from 'three';
import { isWaterBomberCapable } from './aircraft';
import type { AmbientState } from './ambient';
import { CARRIER_DECK_Y, CARRIER_ID, getRelativeDeckSpeedKt, type CarrierState } from './carrier';
import { sampleElevatedHelipadAt } from './civilization';
import type { ChuteLandingSurface } from './ejection';
import { getDiscoveryPoints } from './logbook';
import { DEG2RAD, NM_TO_METERS } from './math';
import type { FlightState } from './physics';
import type { StormCellState } from './storm';
import {
  AIRFIELDS,
  AREA_52_SILO_POS,
  getTerrainHeight,
  getTowerPosition,
  isInsideHangar52,
  isOnArea52Strip,
  isOnOuterIsland,
  isOnPavedSurface,
  MONOLITH_POS,
  MT_PYRE_POS,
  VLY_HANGARS,
} from './terrain';
import type { TargetEntity } from './weapons';
import { sampleMagneticAnomaly } from './weather';

type StuntKind =
  | 'tower-buzz'
  | 'barrel-roll'
  | 'full-loop'
  | 'inverted-pass'
  | 'wave-skimmer'
  | 'mach-boom'
  | 'wingman-ace'
  | 'chute-bullseye'
  | 'stratosphere'
  | 'off-the-chart'
  | 'eye-of-storm'
  | 'secret-base'
  | 'hangar-52'
  | 'sub-level-4'
  | 'janet-escort'
  | 'island-hopper'
  | 'carrier-buzz'
  | 'hangar-park'
  | 'volcano-diver'
  | 'volcano-steam'
  | 'volcano-eruption'
  | 'polaroid'
  | 'c172-trap'
  | 'window-wash'
  | 'triangle-survivor'
  | 'monolith-contact'
  | 'bridge-thread'
  | 'arch-thread'
  | 'hangar-thread'
  | 'whale-watcher'
  | 'dam-skim'
  | 'rig-touchdown'
  | 'skyline-pad';

export interface StuntEvent {
  readonly kind: StuntKind;
  readonly title: string;
  readonly detail: string;
  readonly points: number;
  readonly combo?: number;
}

export interface StuntTracker {
  score: number;
  comboCount: number;
  comboTimerSec: number;
  towerBuzzCount: number;
  towerAlertTimerSec: number;
  bermudaPeakFrac: number;
  rollAccumRad: number;
  pitchAccumRad: number;
  rollWindowSec: number;
  rollStreak: number;
  invertedSec: number;
  skimSec: number;
  formationStreakSec: number;
  janetFormationSec: number;
  siloHoverSec: number;
  wasSubsonic: boolean;
  cooldowns: Map<StuntKind, number>;
}

const TOWER_POS = new Vector3(...getTowerPosition(AIRFIELDS[0]));
const FULL_TURN_RAD = 330 * DEG2RAD;
const TOWER_BUZZ_DIST_M = 95;
const COMBO_WINDOW_SEC = 15;

export function createStuntTracker(): StuntTracker {
  return {
    score: 0,
    comboCount: 0,
    comboTimerSec: 0,
    towerBuzzCount: 0,
    towerAlertTimerSec: 0,
    bermudaPeakFrac: 0,
    rollAccumRad: 0,
    pitchAccumRad: 0,
    rollWindowSec: 0,
    rollStreak: 0,
    invertedSec: 0,
    skimSec: 0,
    formationStreakSec: 0,
    janetFormationSec: 0,
    siloHoverSec: 0,
    wasSubsonic: true,
    cooldowns: new Map(),
  };
}

export function resetStuntTracker(tracker: StuntTracker): void {
  tracker.score = 0;
  tracker.comboCount = 0;
  tracker.comboTimerSec = 0;
  tracker.towerBuzzCount = 0;
  tracker.towerAlertTimerSec = 0;
  tracker.bermudaPeakFrac = 0;
  tracker.rollAccumRad = 0;
  tracker.pitchAccumRad = 0;
  tracker.rollWindowSec = 0;
  tracker.rollStreak = 0;
  tracker.invertedSec = 0;
  tracker.skimSec = 0;
  tracker.formationStreakSec = 0;
  tracker.janetFormationSec = 0;
  tracker.siloHoverSec = 0;
  tracker.wasSubsonic = true;
  tracker.cooldowns.clear();
}

function emitStunt(
  tracker: StuntTracker,
  kind: StuntKind,
  title: string,
  detail: string,
  basePoints: number,
  cooldownSec: number,
  outEvents?: StuntEvent[],
): void {
  tracker.comboCount = tracker.comboTimerSec > 0 ? Math.min(5, tracker.comboCount + 1) : 1;
  tracker.comboTimerSec = COMBO_WINDOW_SEC;
  const points = basePoints * tracker.comboCount;
  tracker.score += points;
  tracker.cooldowns.set(kind, cooldownSec);
  if (kind === 'tower-buzz') {
    tracker.towerBuzzCount++;
    if (tracker.towerBuzzCount >= 3) tracker.towerAlertTimerSec = 12;
  }
  outEvents?.push({ kind, title, detail, points, combo: tracker.comboCount });
}

export function awardCustomStunt(
  tracker: StuntTracker,
  kind: StuntKind,
  title: string,
  detail: string,
  cooldownSec: number,
  outEvents?: StuntEvent[],
  basePoints = getDiscoveryPoints(kind),
): boolean {
  if (tracker.cooldowns.has(kind)) return false;
  emitStunt(tracker, kind, title, detail, basePoints, cooldownSec, outEvents);
  return true;
}

function stepSpinAccum(
  tracker: StuntTracker,
  field: 'rollAccumRad' | 'pitchAccumRad',
  rate: number,
  minRate: number,
  kind: StuntKind,
  title: string,
  points: number,
  cooldownSec: number,
  dt: number,
  outEvents?: StuntEvent[],
): void {
  if (tracker.cooldowns.has(kind)) {
    tracker[field] = 0;
    return;
  }
  if (Math.abs(rate) > minRate) {
    if (tracker[field] !== 0 && Math.sign(rate) !== Math.sign(tracker[field])) {
      tracker[field] = 0;
    }
    tracker[field] += rate * dt;
    if (Math.abs(tracker[field]) >= FULL_TURN_RAD) {
      tracker[field] = 0;
      let detail = '360°';
      if (kind === 'barrel-roll') {
        tracker.rollStreak = tracker.rollWindowSec > 0 ? tracker.rollStreak + 1 : 1;
        tracker.rollWindowSec = 18;
        if (tracker.rollStreak >= 3) {
          detail = 'TRIPLE!';
          tracker.rollStreak = 0;
        }
      }
      emitStunt(tracker, kind, title, detail, points, cooldownSec, outEvents);
    }
  } else if (tracker[field] !== 0) {
    tracker[field] *= Math.exp(-3 * dt);
    if (Math.abs(tracker[field]) < 1e-4) tracker[field] = 0;
  }
}

interface StuntStepExtras {
  readonly carrier?: CarrierState;
  readonly storm?: StormCellState;
  readonly isNight?: boolean;
  readonly area52Cleared?: boolean;
  readonly targets?: readonly TargetEntity[];
}

export function stepStunts(
  tracker: StuntTracker,
  state: FlightState,
  ambient: AmbientState | undefined,
  dt: number,
  outEvents?: StuntEvent[],
  extras?: StuntStepExtras,
): void {
  if (!Number.isFinite(dt) || dt <= 0 || state.pilotless) return;

  for (const [key, remaining] of tracker.cooldowns) {
    if (remaining <= dt) tracker.cooldowns.delete(key);
    else tracker.cooldowns.set(key, remaining - dt);
  }
  if (tracker.comboTimerSec > 0) {
    tracker.comboTimerSec = Math.max(0, tracker.comboTimerSec - dt);
    if (tracker.comboTimerSec === 0) tracker.comboCount = 0;
  }
  if (tracker.towerAlertTimerSec > 0) {
    tracker.towerAlertTimerSec = Math.max(0, tracker.towerAlertTimerSec - dt);
  }
  if (tracker.rollWindowSec > 0) {
    tracker.rollWindowSec = Math.max(0, tracker.rollWindowSec - dt);
    if (tracker.rollWindowSec === 0) tracker.rollStreak = 0;
  }

  if (state.onGround || state.crashed) {
    tracker.rollAccumRad = 0;
    tracker.pitchAccumRad = 0;
    tracker.invertedSec = 0;
    tracker.skimSec = 0;
    tracker.formationStreakSec = 0;
    tracker.janetFormationSec = 0;
    tracker.siloHoverSec = 0;
    tracker.wasSubsonic = true;

    if (
      !state.crashed &&
      state.onCarrier &&
      isWaterBomberCapable(state.aircraftId) &&
      !tracker.cooldowns.has('c172-trap') &&
      (state.arrestingWire !== null ||
        (getRelativeDeckSpeedKt(state, extras?.carrier) < 4 &&
          state.lastTouchdown?.airfieldId === CARRIER_ID &&
          state.lastTouchdown.grade !== 'BOLTER'))
    ) {
      emitStunt(
        tracker,
        'c172-trap',
        'IMPOSSIBLE TRAP',
        state.aircraftId === 'float' ? 'BEAVER ON CVN-71' : 'C172 ON CVN-71',
        getDiscoveryPoints('c172-trap'),
        60,
        outEvents,
      );
    }

    if (!state.crashed && state.groundspeedKnots < 4) {
      const px = state.position.x;
      const pz = state.position.z;
      const pad = sampleElevatedHelipadAt(px, pz, state.position.y);
      if (pad && state.groundspeedKnots < 2.5) {
        if (pad.id === 'offshore-rig' && !tracker.cooldowns.has('rig-touchdown')) {
          emitStunt(
            tracker,
            'rig-touchdown',
            'RIG TOUCHDOWN',
            pad.label,
            getDiscoveryPoints('rig-touchdown'),
            60,
            outEvents,
          );
        } else if (pad.id === 'skyline-tower' && !tracker.cooldowns.has('skyline-pad')) {
          emitStunt(tracker, 'skyline-pad', 'SKYLINE PAD', pad.label, getDiscoveryPoints('skyline-pad'), 60, outEvents);
        }
      }
      if (!tracker.cooldowns.has('secret-base') && isOnArea52Strip(px, pz)) {
        emitStunt(tracker, 'secret-base', 'SECRET BASE', 'AREA 52', getDiscoveryPoints('secret-base'), 60, outEvents);
      } else if (!tracker.cooldowns.has('hangar-52') && isInsideHangar52(px, state.position.y, pz)) {
        emitStunt(tracker, 'hangar-52', 'BLACK PROJECT', 'HANGAR 52', getDiscoveryPoints('hangar-52'), 60, outEvents);
      } else if (!tracker.cooldowns.has('island-hopper') && isOnOuterIsland(px, pz) && !isOnPavedSurface(px, pz)) {
        emitStunt(
          tracker,
          'island-hopper',
          'ISLAND HOPPER',
          'OUTER ISLE',
          getDiscoveryPoints('island-hopper'),
          45,
          outEvents,
        );
      } else if (!tracker.cooldowns.has('hangar-park')) {
        for (const h of VLY_HANGARS) {
          if (
            h.openBay &&
            Math.abs(px - h.cx) <= h.width * 0.45 &&
            Math.abs(pz - h.cz) <= h.depth * 0.42 &&
            state.position.y < AIRFIELDS[0].elevation + h.height
          ) {
            emitStunt(
              tracker,
              'hangar-park',
              'HANGAR BAY',
              h.id.toUpperCase(),
              getDiscoveryPoints('hangar-park'),
              30,
              outEvents,
            );
            break;
          }
        }
      }
      if (
        extras?.area52Cleared &&
        !tracker.cooldowns.has('sub-level-4') &&
        Math.hypot(px - AREA_52_SILO_POS.x, pz - AREA_52_SILO_POS.z) <= 26
      ) {
        emitStunt(
          tracker,
          'sub-level-4',
          'SUB-LEVEL 4',
          'SILO CLEARANCE 0051',
          getDiscoveryPoints('sub-level-4'),
          60,
          outEvents,
        );
      }
      if (
        extras?.isNight &&
        !tracker.cooldowns.has('monolith-contact') &&
        Math.hypot(px - MONOLITH_POS.x, pz - MONOLITH_POS.z) <= 55
      ) {
        emitStunt(
          tracker,
          'monolith-contact',
          'FULL OF STARS',
          'MONOLITH',
          getDiscoveryPoints('monolith-contact'),
          60,
          outEvents,
        );
      }
    }
    return;
  }

  if (
    !tracker.cooldowns.has('tower-buzz') &&
    state.airspeedKnots >= 120 &&
    state.position.distanceTo(TOWER_POS) <= TOWER_BUZZ_DIST_M
  ) {
    const supersonic = state.mach >= 0.95;
    emitStunt(
      tracker,
      'tower-buzz',
      supersonic ? 'SUPERSONIC BUZZ' : 'TOWER BUZZ',
      `${Math.round(state.airspeedKnots)} KT`,
      supersonic ? 300 : getDiscoveryPoints('tower-buzz'),
      10,
      outEvents,
    );
  }

  const carrier = extras?.carrier;
  if (
    carrier &&
    !carrier.sunk &&
    !tracker.cooldowns.has('carrier-buzz') &&
    state.airspeedKnots >= 260 &&
    state.position.y >= CARRIER_DECK_Y &&
    state.position.y <= CARRIER_DECK_Y + 35 &&
    Math.hypot(state.position.x - carrier.position.x, state.position.z - carrier.position.z) <= 65
  ) {
    emitStunt(
      tracker,
      'carrier-buzz',
      'CARRIER BUZZ',
      `${Math.round(state.airspeedKnots)} KT`,
      getDiscoveryPoints('carrier-buzz'),
      12,
      outEvents,
    );
  }

  stepSpinAccum(
    tracker,
    'rollAccumRad',
    state.angularVel.z,
    0.35,
    'barrel-roll',
    'BARREL ROLL',
    getDiscoveryPoints('barrel-roll'),
    4,
    dt,
    outEvents,
  );
  stepSpinAccum(
    tracker,
    'pitchAccumRad',
    state.angularVel.x,
    0.25,
    'full-loop',
    'FULL LOOP',
    getDiscoveryPoints('full-loop'),
    5,
    dt,
    outEvents,
  );

  if (Math.abs(state.rollDeg) >= 140 && state.aglFeet < 1000) {
    tracker.invertedSec += dt;
    if (!tracker.cooldowns.has('inverted-pass') && tracker.invertedSec >= 2.5) {
      tracker.invertedSec = 0;
      emitStunt(
        tracker,
        'inverted-pass',
        'INVERTED PASS',
        `${Math.round(state.aglFeet)} FT AGL`,
        getDiscoveryPoints('inverted-pass'),
        6,
        outEvents,
      );
    }
  } else {
    tracker.invertedSec = 0;
  }

  if (state.aglFeet < 45 && state.airspeedKnots >= 90 && getTerrainHeight(state.position.x, state.position.z) <= 0) {
    tracker.skimSec += dt;
    if (!tracker.cooldowns.has('wave-skimmer') && tracker.skimSec >= 3.0) {
      tracker.skimSec = 0;
      emitStunt(
        tracker,
        'wave-skimmer',
        'WAVE SKIMMER',
        `${Math.round(state.aglFeet)} FT · ${Math.round(state.airspeedKnots)} KT`,
        getDiscoveryPoints('wave-skimmer'),
        8,
        outEvents,
      );
    }
  } else {
    tracker.skimSec = 0;
  }

  if (state.mach < 0.96) {
    tracker.wasSubsonic = true;
  } else if (tracker.wasSubsonic && state.mach >= 1.0) {
    tracker.wasSubsonic = false;
    if (!tracker.cooldowns.has('mach-boom')) {
      emitStunt(
        tracker,
        'mach-boom',
        'MACH BOOM',
        `M${state.mach.toFixed(2)}`,
        getDiscoveryPoints('mach-boom'),
        12,
        outEvents,
      );
    }
  }

  if (!tracker.cooldowns.has('stratosphere') && state.altitudeFeet >= 10000) {
    emitStunt(
      tracker,
      'stratosphere',
      'STRATOSPHERE',
      `${Math.round(state.altitudeFeet)} FT`,
      getDiscoveryPoints('stratosphere'),
      60,
      outEvents,
    );
  }

  const distHomeM = Math.hypot(state.position.x, state.position.z);
  if (!tracker.cooldowns.has('off-the-chart') && distHomeM >= 5.0 * NM_TO_METERS) {
    emitStunt(
      tracker,
      'off-the-chart',
      'OFF THE CHART',
      `${(distHomeM / NM_TO_METERS).toFixed(1)} NM`,
      getDiscoveryPoints('off-the-chart'),
      60,
      outEvents,
    );
  }

  if (!tracker.cooldowns.has('eye-of-storm') && extras?.storm?.inCycloneEye) {
    emitStunt(
      tracker,
      'eye-of-storm',
      'EYE OF THE STORM',
      'CALM EYE',
      getDiscoveryPoints('eye-of-storm'),
      45,
      outEvents,
    );
  }

  const prox = ambient?.enabled ? ambient.nearestTraffic : null;
  if (prox?.isFormation) {
    tracker.formationStreakSec += dt;
    if (!tracker.cooldowns.has('wingman-ace') && tracker.formationStreakSec >= 10.0) {
      tracker.formationStreakSec = 0;
      emitStunt(
        tracker,
        'wingman-ace',
        'WINGMAN ACE',
        prox.aircraft.callsign,
        getDiscoveryPoints('wingman-ace'),
        15,
        outEvents,
      );
    }
    if (prox.aircraft.callsign === 'JANET-52') {
      tracker.janetFormationSec += dt;
      if (!tracker.cooldowns.has('janet-escort') && tracker.janetFormationSec >= 5.0) {
        tracker.janetFormationSec = 0;
        emitStunt(
          tracker,
          'janet-escort',
          'JANET ESCORT',
          'JANET-52',
          getDiscoveryPoints('janet-escort'),
          45,
          outEvents,
        );
      }
    } else {
      tracker.janetFormationSec = 0;
    }
  } else {
    tracker.formationStreakSec = 0;
    tracker.janetFormationSec = 0;
  }

  if (
    state.aircraftId === 'vtol' &&
    state.airspeedKnots < 45 &&
    state.aglFeet < 220 &&
    Math.hypot(state.position.x - AREA_52_SILO_POS.x, state.position.z - AREA_52_SILO_POS.z) <= 32
  ) {
    tracker.siloHoverSec += dt;
    if (!tracker.cooldowns.has('sub-level-4') && tracker.siloHoverSec >= 1.2) {
      tracker.siloHoverSec = 0;
      emitStunt(
        tracker,
        'sub-level-4',
        'SUB-LEVEL 4',
        'VTOL SILO BREACH',
        getDiscoveryPoints('sub-level-4'),
        60,
        outEvents,
      );
    }
  } else {
    tracker.siloHoverSec = 0;
  }

  if (
    !tracker.cooldowns.has('volcano-diver') &&
    Math.hypot(state.position.x - MT_PYRE_POS.x, state.position.z - MT_PYRE_POS.z) <= MT_PYRE_POS.craterRadius * 0.9 &&
    state.position.y <= 340
  ) {
    emitStunt(tracker, 'volcano-diver', 'CRATER DIVER', 'MT. PYRE', getDiscoveryPoints('volcano-diver'), 30, outEvents);
  }

  if (!tracker.cooldowns.has('polaroid') && Math.abs(state.rollDeg) >= 140) {
    let photoLabel: string | null = null;
    if (ambient?.enabled) {
      const viper = ambient.traffic.find((t) => t.alive && t.callsign === 'VIPER-2');
      if (viper && state.position.y > viper.position.y - 8 && state.position.distanceTo(viper.position) <= 65) {
        photoLabel = 'VIPER-2';
      }
    }
    if (!photoLabel && extras?.targets) {
      for (const t of extras.targets) {
        if (
          t.alive &&
          t.kind === 'bandit' &&
          state.position.y > t.position.y - 8 &&
          state.position.distanceTo(t.position) <= 65
        ) {
          photoLabel = 'BANDIT';
          break;
        }
      }
    }
    if (photoLabel) {
      emitStunt(tracker, 'polaroid', 'FOREIGN RELATIONS', photoLabel, getDiscoveryPoints('polaroid'), 30, outEvents);
    }
  }

  const bermudaFrac = sampleMagneticAnomaly(state.position.x, state.position.z);
  if (bermudaFrac > tracker.bermudaPeakFrac) {
    tracker.bermudaPeakFrac = bermudaFrac;
  } else if (tracker.bermudaPeakFrac >= 0.75 && bermudaFrac < 0.08) {
    tracker.bermudaPeakFrac = 0;
    if (!tracker.cooldowns.has('triangle-survivor')) {
      emitStunt(
        tracker,
        'triangle-survivor',
        'SIGNAL SURVIVOR',
        'BERMUDA EXIT',
        getDiscoveryPoints('triangle-survivor'),
        60,
        outEvents,
      );
    }
  }
}

export function recordChuteLandingStunt(
  tracker: StuntTracker,
  surface: ChuteLandingSurface,
  outEvents?: StuntEvent[],
  landingPos?: Vector3,
  targets?: readonly TargetEntity[],
): void {
  if (tracker.cooldowns.has('chute-bullseye')) return;
  let detail: string | null = null;
  let points = getDiscoveryPoints('chute-bullseye');

  if (
    landingPos &&
    Math.hypot(landingPos.x - TOWER_POS.x, landingPos.z - TOWER_POS.z) <= 12 &&
    landingPos.y >= AIRFIELDS[0].elevation + 24
  ) {
    detail = 'TOWER ROOF';
    points = 400;
  } else if (landingPos) {
    const pad = sampleElevatedHelipadAt(landingPos.x, landingPos.z, landingPos.y);
    if (pad) {
      detail = pad.detail;
      points = 450;
    }
  }
  if (
    !detail &&
    (surface === 'frigate' ||
      (landingPos &&
        targets?.some(
          (t) =>
            t.kind === 'frigate' &&
            t.alive &&
            Math.hypot(landingPos.x - t.position.x, landingPos.z - t.position.z) <= 26,
        )))
  ) {
    detail = 'FRIGATE DECK';
    points = 450;
  } else if (!detail && landingPos) {
    const pyreR = Math.hypot(landingPos.x - MT_PYRE_POS.x, landingPos.z - MT_PYRE_POS.z);
    if (pyreR >= 160 && pyreR <= 255 && getTerrainHeight(landingPos.x, landingPos.z) >= 360) {
      detail = 'VOLCANO RIM';
      points = 450;
    }
  }

  if (!detail && surface === 'carrier') {
    detail = 'CVN-71 DECK';
  } else if (!detail && surface === 'runway') {
    detail = 'RUNWAY';
    points = 200;
  }

  if (!detail) return;
  emitStunt(tracker, 'chute-bullseye', 'CHUTE BULLSEYE', detail, points, 8, outEvents);
}
