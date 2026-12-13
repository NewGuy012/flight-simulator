import { Vector3 } from 'three';
import type { AmbientState } from './ambient';
import { CARRIER_DECK_Y, type CarrierState } from './carrier';
import type { ChuteLandingSurface } from './ejection';
import { DEG2RAD, NM_TO_METERS } from './math';
import type { FlightState } from './physics';
import type { StormCellState } from './storm';
import {
  AIRFIELDS,
  getTerrainHeight,
  getTowerPosition,
  isOnArea52Strip,
  isOnOuterIsland,
  VLY_HANGARS,
} from './terrain';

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
  | 'island-hopper'
  | 'carrier-buzz'
  | 'hangar-park';

export interface StuntEvent {
  readonly kind: StuntKind;
  readonly title: string;
  readonly detail: string;
  readonly points: number;
}

interface StuntTracker {
  score: number;
  count: number;
  rollAccumRad: number;
  pitchAccumRad: number;
  rollWindowSec: number;
  rollStreak: number;
  invertedSec: number;
  skimSec: number;
  formationStreakSec: number;
  wasSubsonic: boolean;
  cooldowns: Map<StuntKind, number>;
}

const TOWER_POS = new Vector3(...getTowerPosition(AIRFIELDS[0]));
const FULL_TURN_RAD = 330 * DEG2RAD;
const TOWER_BUZZ_DIST_M = 95;

export function createStuntTracker(): StuntTracker {
  return {
    score: 0,
    count: 0,
    rollAccumRad: 0,
    pitchAccumRad: 0,
    rollWindowSec: 0,
    rollStreak: 0,
    invertedSec: 0,
    skimSec: 0,
    formationStreakSec: 0,
    wasSubsonic: true,
    cooldowns: new Map(),
  };
}

export function resetStuntTracker(tracker: StuntTracker): void {
  tracker.score = 0;
  tracker.count = 0;
  tracker.rollAccumRad = 0;
  tracker.pitchAccumRad = 0;
  tracker.rollWindowSec = 0;
  tracker.rollStreak = 0;
  tracker.invertedSec = 0;
  tracker.skimSec = 0;
  tracker.formationStreakSec = 0;
  tracker.wasSubsonic = true;
  tracker.cooldowns.clear();
}

function emitStunt(
  tracker: StuntTracker,
  kind: StuntKind,
  title: string,
  detail: string,
  points: number,
  cooldownSec: number,
  outEvents?: StuntEvent[],
): void {
  tracker.score += points;
  tracker.count++;
  tracker.cooldowns.set(kind, cooldownSec);
  outEvents?.push({ kind, title, detail, points });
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
  } else {
    tracker[field] *= Math.exp(-3 * dt);
  }
}

export interface StuntStepExtras {
  readonly carrier?: CarrierState;
  readonly storm?: StormCellState;
}

export function stepStunts(
  tracker: StuntTracker,
  state: FlightState,
  ambient: AmbientState | undefined,
  dt: number,
  outEvents?: StuntEvent[],
  extras?: StuntStepExtras,
): void {
  if (!Number.isFinite(dt) || dt <= 0) return;

  for (const [key, remaining] of tracker.cooldowns) {
    if (remaining <= dt) tracker.cooldowns.delete(key);
    else tracker.cooldowns.set(key, remaining - dt);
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
    tracker.wasSubsonic = true;

    if (!state.crashed && state.groundspeedKnots < 4) {
      const px = state.position.x;
      const pz = state.position.z;
      if (!tracker.cooldowns.has('secret-base') && isOnArea52Strip(px, pz)) {
        emitStunt(tracker, 'secret-base', 'SECRET BASE', 'AREA 52', 500, 60, outEvents);
      } else if (!tracker.cooldowns.has('island-hopper') && !isOnArea52Strip(px, pz) && isOnOuterIsland(px, pz)) {
        emitStunt(tracker, 'island-hopper', 'ISLAND HOPPER', 'OUTER ISLE', 350, 45, outEvents);
      } else if (!tracker.cooldowns.has('hangar-park')) {
        for (const h of VLY_HANGARS) {
          if (
            h.openBay &&
            Math.abs(px - h.cx) <= h.width * 0.45 &&
            Math.abs(pz - h.cz) <= h.depth * 0.42 &&
            state.position.y < AIRFIELDS[0].elevation + h.height
          ) {
            emitStunt(tracker, 'hangar-park', 'HANGAR BAY', h.id.toUpperCase(), 150, 30, outEvents);
            break;
          }
        }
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
      supersonic ? 300 : 150,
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
    emitStunt(tracker, 'carrier-buzz', 'CARRIER BUZZ', `${Math.round(state.airspeedKnots)} KT`, 200, 12, outEvents);
  }

  stepSpinAccum(tracker, 'rollAccumRad', state.angularVel.z, 0.35, 'barrel-roll', 'BARREL ROLL', 100, 4, dt, outEvents);
  stepSpinAccum(tracker, 'pitchAccumRad', state.angularVel.x, 0.25, 'full-loop', 'FULL LOOP', 150, 5, dt, outEvents);

  if (Math.abs(state.rollDeg) >= 140 && state.aglFeet < 1000) {
    tracker.invertedSec += dt;
    if (!tracker.cooldowns.has('inverted-pass') && tracker.invertedSec >= 2.5) {
      tracker.invertedSec = 0;
      emitStunt(tracker, 'inverted-pass', 'INVERTED PASS', `${Math.round(state.aglFeet)} FT AGL`, 150, 6, outEvents);
    }
  } else {
    tracker.invertedSec = 0;
  }

  if (getTerrainHeight(state.position.x, state.position.z) <= 0 && state.aglFeet < 45 && state.airspeedKnots >= 90) {
    tracker.skimSec += dt;
    if (!tracker.cooldowns.has('wave-skimmer') && tracker.skimSec >= 3.0) {
      tracker.skimSec = 0;
      emitStunt(
        tracker,
        'wave-skimmer',
        'WAVE SKIMMER',
        `${Math.round(state.aglFeet)} FT · ${Math.round(state.airspeedKnots)} KT`,
        120,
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
      emitStunt(tracker, 'mach-boom', 'MACH BOOM', `M${state.mach.toFixed(2)}`, 200, 12, outEvents);
    }
  }

  if (!tracker.cooldowns.has('stratosphere') && state.altitudeFeet >= 10000) {
    emitStunt(tracker, 'stratosphere', 'STRATOSPHERE', `${Math.round(state.altitudeFeet)} FT`, 300, 60, outEvents);
  }

  const distHomeM = Math.hypot(state.position.x, state.position.z);
  if (!tracker.cooldowns.has('off-the-chart') && distHomeM >= 5.0 * NM_TO_METERS) {
    emitStunt(
      tracker,
      'off-the-chart',
      'OFF THE CHART',
      `${(distHomeM / NM_TO_METERS).toFixed(1)} NM`,
      250,
      60,
      outEvents,
    );
  }

  if (!tracker.cooldowns.has('eye-of-storm') && extras?.storm?.inCycloneEye) {
    emitStunt(tracker, 'eye-of-storm', 'EYE OF THE STORM', 'CALM EYE', 400, 45, outEvents);
  }

  const prox = ambient?.enabled ? ambient.nearestTraffic : null;
  if (prox?.isFormation) {
    tracker.formationStreakSec += dt;
    if (!tracker.cooldowns.has('wingman-ace') && tracker.formationStreakSec >= 10.0) {
      tracker.formationStreakSec = 0;
      emitStunt(tracker, 'wingman-ace', 'WINGMAN ACE', prox.aircraft.callsign, 250, 15, outEvents);
    }
  } else {
    tracker.formationStreakSec = 0;
  }
}

export function recordChuteLandingStunt(
  tracker: StuntTracker,
  surface: ChuteLandingSurface,
  outEvents?: StuntEvent[],
): void {
  if (surface !== 'carrier' && surface !== 'runway') return;
  if (tracker.cooldowns.has('chute-bullseye')) return;
  const isCarrier = surface === 'carrier';
  emitStunt(
    tracker,
    'chute-bullseye',
    'CHUTE BULLSEYE',
    isCarrier ? 'CVN-71 DECK' : 'RUNWAY',
    isCarrier ? 300 : 200,
    8,
    outEvents,
  );
}
