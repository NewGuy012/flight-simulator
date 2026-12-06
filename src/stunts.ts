import { Vector3 } from 'three';
import type { AmbientState } from './ambient';
import { DEG2RAD } from './math';
import type { FlightState } from './physics';
import { AIRFIELDS, getTerrainHeight } from './terrain';

export type StuntKind =
  | 'tower-buzz'
  | 'barrel-roll'
  | 'full-loop'
  | 'inverted-pass'
  | 'wave-skimmer'
  | 'mach-boom'
  | 'wingman-ace';

export interface StuntEvent {
  readonly kind: StuntKind;
  readonly title: string;
  readonly detail: string;
  readonly points: number;
}

export interface StuntTracker {
  score: number;
  count: number;
  rollAccumRad: number;
  pitchAccumRad: number;
  invertedSec: number;
  skimSec: number;
  formationStreakSec: number;
  wasSubsonic: boolean;
  cooldowns: Record<StuntKind, number>;
}

const VLY = AIRFIELDS[0];
const TOWER_POS = new Vector3(VLY.cx + 62, VLY.elevation + 27, VLY.cz + 160);
const FULL_TURN_RAD = 330 * DEG2RAD;
const TOWER_BUZZ_DIST_M = 95;

function makeCooldowns(): Record<StuntKind, number> {
  return {
    'tower-buzz': 0,
    'barrel-roll': 0,
    'full-loop': 0,
    'inverted-pass': 0,
    'wave-skimmer': 0,
    'mach-boom': 0,
    'wingman-ace': 0,
  };
}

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
    cooldowns: makeCooldowns(),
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
  tracker.cooldowns = makeCooldowns();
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
  tracker.cooldowns[kind] = cooldownSec;
  outEvents?.push({ kind, title, detail, points });
}

export function stepStunts(
  tracker: StuntTracker,
  state: FlightState,
  ambient: AmbientState | undefined,
  dt: number,
  outEvents?: StuntEvent[],
): void {
  if (!Number.isFinite(dt) || dt <= 0) return;

  for (const key of Object.keys(tracker.cooldowns) as StuntKind[]) {
    tracker.cooldowns[key] = Math.max(0, tracker.cooldowns[key] - dt);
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

  // 1. Tower Buzz (VLY Control Tower)
  if (
    tracker.cooldowns['tower-buzz'] <= 0 &&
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

  // 2. Barrel / Aileron Roll (330+ deg continuous roll)
  if (Math.abs(state.angularVel.z) > 0.35) {
    if (tracker.rollAccumRad !== 0 && Math.sign(state.angularVel.z) !== Math.sign(tracker.rollAccumRad)) {
      tracker.rollAccumRad = 0;
    }
    tracker.rollAccumRad += state.angularVel.z * dt;
    if (tracker.cooldowns['barrel-roll'] <= 0 && Math.abs(tracker.rollAccumRad) >= FULL_TURN_RAD) {
      tracker.rollAccumRad = 0;
      emitStunt(tracker, 'barrel-roll', 'BARREL ROLL', '360°', 100, 4, outEvents);
    }
  } else {
    tracker.rollAccumRad *= Math.exp(-3 * dt);
  }

  // 3. Full Loop (330+ deg continuous pitch)
  if (Math.abs(state.angularVel.x) > 0.25) {
    if (tracker.pitchAccumRad !== 0 && Math.sign(state.angularVel.x) !== Math.sign(tracker.pitchAccumRad)) {
      tracker.pitchAccumRad = 0;
    }
    tracker.pitchAccumRad += state.angularVel.x * dt;
    if (tracker.cooldowns['full-loop'] <= 0 && Math.abs(tracker.pitchAccumRad) >= FULL_TURN_RAD) {
      tracker.pitchAccumRad = 0;
      emitStunt(tracker, 'full-loop', 'FULL LOOP', '360°', 150, 5, outEvents);
    }
  } else {
    tracker.pitchAccumRad *= Math.exp(-3 * dt);
  }

  // 4. Low-Altitude Inverted Pass
  if (Math.abs(state.rollDeg) >= 140 && state.aglFeet < 1000) {
    tracker.invertedSec += dt;
    if (tracker.cooldowns['inverted-pass'] <= 0 && tracker.invertedSec >= 2.5) {
      tracker.invertedSec = 0;
      emitStunt(
        tracker,
        'inverted-pass',
        'INVERTED PASS',
        `${Math.round(state.aglFeet)} FT AGL`,
        150,
        6,
        outEvents,
      );
    }
  } else {
    tracker.invertedSec = 0;
  }

  // 5. Wave Skimmer (low & fast over ocean)
  if (
    getTerrainHeight(state.position.x, state.position.z) <= 0 &&
    state.aglFeet < 45 &&
    state.airspeedKnots >= 90
  ) {
    tracker.skimSec += dt;
    if (tracker.cooldowns['wave-skimmer'] <= 0 && tracker.skimSec >= 3.0) {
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

  // 6. Mach Boom transition
  if (state.mach < 0.96) {
    tracker.wasSubsonic = true;
  } else if (tracker.wasSubsonic && state.mach >= 1.0 && tracker.cooldowns['mach-boom'] <= 0) {
    tracker.wasSubsonic = false;
    emitStunt(tracker, 'mach-boom', 'MACH BOOM', `M${state.mach.toFixed(2)}`, 200, 12, outEvents);
  }

  // 7. Wingman Ace (10s continuous formation flight)
  const prox = ambient?.enabled ? ambient.nearestTraffic : null;
  if (prox?.isFormation) {
    tracker.formationStreakSec += dt;
    if (tracker.cooldowns['wingman-ace'] <= 0 && tracker.formationStreakSec >= 10.0) {
      tracker.formationStreakSec = 0;
      emitStunt(tracker, 'wingman-ace', 'WINGMAN ACE', prox.aircraft.callsign, 250, 15, outEvents);
    }
  } else {
    tracker.formationStreakSec = 0;
  }
}
