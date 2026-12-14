import { isJetClass } from './aircraft';
import type { AmbientState } from './ambient';
import { clamp } from './math';
import type { FlightState } from './physics';

export type FailureKind =
  | 'engineOut'
  | 'engineFire'
  | 'flapJam'
  | 'gearJam'
  | 'hydraulicsDegraded';

export interface FailureEvent {
  readonly type:
    | 'triggered'
    | 'cleared'
    | 'bird-strike'
    | 'fire-extinguished'
    | 'fire-seized'
    | 'belly-landing';
  readonly message: string;
}

export interface FailureState {
  randomEnabled: boolean;
  engineOut: boolean;
  engineFire: boolean;
  fireBurnSec: number;
  fireBottlesRemaining: number;
  flapJam: boolean;
  jammedFlapValue: number;
  gearJam: boolean;
  hydraulicsDegraded: boolean;
  birdStrikeCooldownSec: number;
  wasBellySliding: boolean;
}

const FIRE_SEIZURE_SEC = 14;
const BIRD_STRIKE_RADIUS_M = 22;
const BIRD_STRIKE_RADIUS_SQ = BIRD_STRIKE_RADIUS_M * BIRD_STRIKE_RADIUS_M;
const BIRD_STRIKE_MIN_SPEED_KT = 55;
const BIRD_STRIKE_COOLDOWN_SEC = 18;
export const FIRE_CUT_THROTTLE_MAX = 0.15;

export function createFailureState(randomEnabled = false): FailureState {
  return {
    randomEnabled,
    engineOut: false,
    engineFire: false,
    fireBurnSec: 0,
    fireBottlesRemaining: 1,
    flapJam: false,
    jammedFlapValue: 0,
    gearJam: false,
    hydraulicsDegraded: false,
    birdStrikeCooldownSec: 0,
    wasBellySliding: false,
  };
}

export function resetFailures(
  fs: FailureState,
  opts?: {
    randomEnabled?: boolean;
    initialFailures?: Partial<Record<FailureKind, boolean>>;
    currentFlaps?: number;
  },
): void {
  if (opts?.randomEnabled !== undefined) {
    fs.randomEnabled = opts.randomEnabled;
  }
  const init = opts?.initialFailures;
  fs.engineOut = Boolean(init?.engineOut);
  fs.engineFire = Boolean(init?.engineFire);
  fs.fireBurnSec = 0;
  fs.fireBottlesRemaining = 1;
  fs.flapJam = Boolean(init?.flapJam);
  fs.jammedFlapValue = fs.flapJam ? clamp(opts?.currentFlaps ?? 0, 0, 1) : 0;
  fs.gearJam = Boolean(init?.gearJam);
  fs.hydraulicsDegraded = Boolean(init?.hydraulicsDegraded);
  fs.birdStrikeCooldownSec = 0;
  fs.wasBellySliding = false;
}

export function hasActiveFailure(fs: FailureState): boolean {
  return fs.engineOut || fs.engineFire || fs.flapJam || fs.gearJam || fs.hydraulicsDegraded;
}

export function getActiveFailureLabels(fs: FailureState): string[] {
  const labels: string[] = [];
  if (fs.engineFire) labels.push('ENG FIRE');
  if (fs.engineOut) labels.push('ENG OUT');
  if (fs.gearJam) labels.push('GEAR JAM');
  if (fs.flapJam) labels.push('FLAP JAM');
  if (fs.hydraulicsDegraded) labels.push('HYD LOW');
  return labels;
}

const FAILURE_TRIGGER_MESSAGES: Record<FailureKind, string> = {
  engineOut: 'ENGINE FAILURE — Zero thrust! Maintain best glide speed and pick a field!',
  engineFire: 'ENGINE FIRE — Cut throttle (Z) below 15% and pull Fire Bottle!',
  flapJam: 'FLAP JAM — Flaps locked at current setting; expect higher approach speed!',
  gearJam: 'LANDING GEAR JAM — Prepare for gear-up belly landing on paved runway!',
  hydraulicsDegraded: 'HYDRAULICS DEGRADED — Reduced flight control authority & slight roll drift!',
};

const FAILURE_CLEAR_LABELS: Record<FailureKind, string> = {
  engineOut: 'Engine failure',
  engineFire: 'Engine fire',
  flapJam: 'Flap jam',
  gearJam: 'Landing gear jam',
  hydraulicsDegraded: 'Hydraulics degraded',
};

export function triggerFailure(
  fs: FailureState,
  kind: FailureKind,
  currentFlaps = 0,
  outEvents?: FailureEvent[],
  forceState?: boolean,
): boolean {
  const next = forceState ?? !fs[kind];
  if (next === fs[kind]) return next;

  fs[kind] = next;
  if (kind === 'engineFire') {
    fs.fireBurnSec = 0;
  } else if (kind === 'flapJam') {
    fs.jammedFlapValue = next ? clamp(currentFlaps, 0, 1) : 0;
  }

  outEvents?.push({
    type: next ? 'triggered' : 'cleared',
    message: next ? FAILURE_TRIGGER_MESSAGES[kind] : `${FAILURE_CLEAR_LABELS[kind]} cleared.`,
  });
  return next;
}

export function dischargeFireBottle(
  fs: FailureState,
  throttle: number,
  outEvents?: FailureEvent[],
): 'extinguished' | 'throttle-high' | 'no-bottle' | 'no-fire' {
  if (!fs.engineFire) return 'no-fire';
  if (fs.fireBottlesRemaining <= 0) return 'no-bottle';
  if (!Number.isFinite(throttle) || throttle > FIRE_CUT_THROTTLE_MAX) {
    outEvents?.push({
      type: 'triggered',
      message: 'FIRE BOTTLE BLOCKED — Cut throttle below 15% (hold Z) before discharging!',
    });
    return 'throttle-high';
  }

  fs.fireBottlesRemaining = Math.max(0, fs.fireBottlesRemaining - 1);
  fs.engineFire = false;
  fs.fireBurnSec = 0;
  outEvents?.push({
    type: 'fire-extinguished',
    message: 'Halon Fire Bottle discharged — engine fire extinguished!',
  });
  return 'extinguished';
}

export function stepFailures(
  fs: FailureState,
  state: FlightState,
  dt: number,
  ambient?: AmbientState,
  outEvents?: FailureEvent[],
): void {
  if (!Number.isFinite(dt) || dt <= 0 || state.crashed || state.pilotless) return;

  if (fs.birdStrikeCooldownSec > 0) {
    fs.birdStrikeCooldownSec = Math.max(0, fs.birdStrikeCooldownSec - dt);
  }

  if (fs.engineFire) {
    const rate = state.throttle > FIRE_CUT_THROTTLE_MAX ? 1.0 : 0.35;
    fs.fireBurnSec += dt * rate;
    if (fs.fireBurnSec >= FIRE_SEIZURE_SEC) {
      fs.engineFire = false;
      fs.fireBurnSec = 0;
      fs.engineOut = true;
      fs.hydraulicsDegraded = true;
      outEvents?.push({
        type: 'fire-seized',
        message: 'ENGINE SEIZED — Sustained fire destroyed engine & degraded hydraulics!',
      });
    }
  }

  // Organic bird-strike proximity hazard when enabled & flying through active flocks
  if (
    fs.randomEnabled &&
    ambient?.enabled &&
    fs.birdStrikeCooldownSec <= 0 &&
    !state.onGround &&
    state.airspeedKnots >= BIRD_STRIKE_MIN_SPEED_KT
  ) {
    let struckFlockIdx = -1;
    for (let fi = 0; fi < ambient.flocks.length; fi++) {
      const flock = ambient.flocks[fi];
      for (const b of flock.birds) {
        const dx = b.position.x - state.position.x;
        const dy = b.position.y - state.position.y;
        const dz = b.position.z - state.position.z;
        if (dx * dx + dy * dy + dz * dz <= BIRD_STRIKE_RADIUS_SQ) {
          struckFlockIdx = fi;
          break;
        }
      }
      if (struckFlockIdx >= 0) break;
    }

    if (struckFlockIdx >= 0) {
      fs.birdStrikeCooldownSec = BIRD_STRIKE_COOLDOWN_SEC;
      const flock = ambient.flocks[struckFlockIdx];
      flock.scatterTimer = Math.max(flock.scatterTimer, 3.8);
      flock.scatterDurationSec = Math.max(flock.scatterDurationSec, flock.scatterTimer);
      flock.scatterOrigin.copy(state.position);
      const isJet = isJetClass(state.aircraftId);
      const failure: FailureKind = isJet ? 'engineFire' : 'engineOut';
      const alreadyFailed = fs[failure] || (isJet && fs.engineOut);
      if (!alreadyFailed) {
        fs[failure] = true;
        if (failure === 'engineFire') fs.fireBurnSec = 0;
        outEvents?.push({
          type: 'bird-strike',
          message: isJet
            ? 'MAYDAY! Bird ingestion caused ENGINE FIRE — cut throttle & pull Fire Bottle!'
            : 'MAYDAY! Bird strike caused ENGINE FAILURE — pitch for best glide!',
        });
      }
    }
  }

  const bellyActive =
    fs.gearJam &&
    state.onGround &&
    state.lastTouchdown?.grade === 'BELLY SAFE';
  if (bellyActive && !fs.wasBellySliding) {
    fs.wasBellySliding = true;
    outEvents?.push({
      type: 'belly-landing',
      message: state.onCarrier
        ? 'GEAR-UP BELLY LANDING — Fuselage sliding safely on CVN-71 deck!'
        : 'GEAR-UP BELLY LANDING — Fuselage sliding safely down runway!',
    });
  } else if (!state.onGround) {
    fs.wasBellySliding = false;
  }
}
