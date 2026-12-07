import { Vector3 } from 'three';
import type { AmbientState } from './ambient';
import type { ChuteLandingSurface } from './ejection';
import { DEG2RAD } from './math';
import type { FlightState } from './physics';
import { AIRFIELDS, getTerrainHeight, getTowerPosition } from './terrain';

type StuntKind =
  | 'tower-buzz'
  | 'barrel-roll'
  | 'full-loop'
  | 'inverted-pass'
  | 'wave-skimmer'
  | 'mach-boom'
  | 'wingman-ace'
  | 'chute-bullseye';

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
  if (Math.abs(rate) > minRate) {
    if (tracker[field] !== 0 && Math.sign(rate) !== Math.sign(tracker[field])) {
      tracker[field] = 0;
    }
    tracker[field] += rate * dt;
    if (!tracker.cooldowns.has(kind) && Math.abs(tracker[field]) >= FULL_TURN_RAD) {
      tracker[field] = 0;
      emitStunt(tracker, kind, title, '360°', points, cooldownSec, outEvents);
    }
  } else {
    tracker[field] *= Math.exp(-3 * dt);
  }
}

export function stepStunts(
  tracker: StuntTracker,
  state: FlightState,
  ambient: AmbientState | undefined,
  dt: number,
  outEvents?: StuntEvent[],
): void {
  if (!Number.isFinite(dt) || dt <= 0) return;

  for (const [key, remaining] of tracker.cooldowns) {
    if (remaining <= dt) tracker.cooldowns.delete(key);
    else tracker.cooldowns.set(key, remaining - dt);
  }

  if (state.onGround || state.crashed) {
    tracker.rollAccumRad = 0;
    tracker.pitchAccumRad = 0;
    tracker.invertedSec = 0;
    tracker.skimSec = 0;
    tracker.formationStreakSec = 0;
    tracker.wasSubsonic = true;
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
  } else if (tracker.wasSubsonic && state.mach >= 1.0 && !tracker.cooldowns.has('mach-boom')) {
    tracker.wasSubsonic = false;
    emitStunt(tracker, 'mach-boom', 'MACH BOOM', `M${state.mach.toFixed(2)}`, 200, 12, outEvents);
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
