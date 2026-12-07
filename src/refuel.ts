import { Quaternion, Vector3 } from 'three';
import { getAircraftDef } from './aircraft';
import { CARRIER_ID, getRelativeDeckSpeedKt, type CarrierState } from './carrier';
import { clamp, DEG2RAD, GRAVITY, wrapAngleRad } from './math';
import type { FlightState } from './physics';
import { findRunwayAt } from './terrain';
import { needsWeaponsRearm, rearmWeapons, type WeaponSystemState } from './weapons';

export const TANKER_CALLSIGN = 'TEXACO-1';
export const TANKER_ALT_M = 1450;
export const TANKER_SPEED_MPS = 105;
export const TANKER_CENTER_X = 400;
export const TANKER_CENTER_Z = -1000;
export const TANKER_STRAIGHT_LEN = 1800;
export const TANKER_TURN_RADIUS = 1900;
export const TANKER_DROGUE_LOCAL: readonly [number, number, number] = [0, -4.8, 25.0];

const TANKER_ARC_LEN = Math.PI * TANKER_TURN_RADIUS;
const TANKER_PERIMETER = 2 * TANKER_STRAIGHT_LEN + 2 * TANKER_ARC_LEN;
const TANKER_MAX_BANK_RAD = Math.atan((TANKER_SPEED_MPS * TANKER_SPEED_MPS) / (TANKER_TURN_RADIUS * GRAVITY));

export const AAR_APPROACH_RANGE_M = 550;
export const AAR_CONNECT_LAT_M = 14;
export const AAR_CONNECT_VERT_M = 10;
export const AAR_CONNECT_AFT_MIN_M = -6;
export const AAR_CONNECT_AFT_MAX_M = 24;
export const AAR_MAX_HDG_ERR_DEG = 28;
export const AAR_MAX_REL_SPEED_MPS = 24;
export const AAR_TRANSFER_RATE_PER_SEC = 0.16;

export const GROUND_REFUEL_RATE_PER_SEC = 0.28;
export const GROUND_REARM_DELAY_SEC = 1.2;
export const GROUND_SERVICE_MAX_SPEED_KT = 5;
export const LOW_FUEL_WARN_FRAC = 0.2;

export type RefuelMode = 'none' | 'aerial' | 'ground';

export interface TankerState {
  readonly callsign: string;
  readonly position: Vector3;
  readonly velocity: Vector3;
  readonly droguePos: Vector3;
  headingRad: number;
  headingDeg: number;
  pitchRad: number;
  bankRad: number;
  arcS: number;
  elapsedSec: number;
  strobeOn: boolean;
  beaconPulse: number;
}

export type RefuelEvent =
  | { readonly type: 'aar-approach' }
  | { readonly type: 'aar-connect' }
  | { readonly type: 'aar-disconnect' }
  | { readonly type: 'aar-complete' }
  | { readonly type: 'aar-unsupported' }
  | { readonly type: 'ground-service-start'; readonly padId: string }
  | { readonly type: 'ground-rearm-complete'; readonly padId: string }
  | { readonly type: 'ground-service-complete'; readonly padId: string }
  | { readonly type: 'low-fuel' }
  | { readonly type: 'fuel-empty' };

export interface RefuelState {
  readonly tanker: TankerState;
  mode: RefuelMode;
  approaching: boolean;
  drogueDistM: number;
  relLateralM: number;
  relVerticalM: number;
  relAftM: number;
  groundRearmTimerSec: number;
  groundPadId: string | null;
  lowFuelWarned: boolean;
  emptyFuelWarned: boolean;
  approachNotified: boolean;
  unsupportedNotified: boolean;
}

const _up = new Vector3(0, 1, 0);
const _right = new Vector3(1, 0, 0);
const _fwdZ = new Vector3(0, 0, 1);
const _qYaw = new Quaternion();
const _qPitch = new Quaternion();
const _qRoll = new Quaternion();
const _tankerQuat = new Quaternion();
const _acFwd = new Vector3();
const _nosePos = new Vector3();
const _delta = new Vector3();
const _tankerFwdH = new Vector3();
const _tankerRightH = new Vector3();

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Returns the standard fuel status color across HUD gauges and cockpit MFDs. */
export function getFuelColor(fuelFrac: number, isRefueling = false): string {
  if (isRefueling) return '#38bdf8';
  if (fuelFrac <= 0.15) return '#ef4444';
  if (fuelFrac <= 0.3) return '#fbbf24';
  return '#4ade80';
}

function evalRacetrackTurn(
  u: number,
  cx: number,
  turnCz: number,
  sign: -1 | 1,
): { x: number; z: number; dirX: number; dirZ: number; bankRad: number } {
  const theta = u / TANKER_TURN_RADIUS;
  const turnFrac = u / TANKER_ARC_LEN;
  const ease = smoothstep01(0, 0.14, turnFrac) * smoothstep01(1, 0.86, turnFrac);
  return {
    x: cx + sign * TANKER_TURN_RADIUS * Math.cos(theta),
    z: turnCz + sign * TANKER_TURN_RADIUS * Math.sin(theta),
    dirX: -sign * Math.sin(theta),
    dirZ: sign * Math.cos(theta),
    bankRad: TANKER_MAX_BANK_RAD * ease,
  };
}

/** Synchronizes tanker position, velocity, heading, bank, strobe, and boom drogue world position. */
export function syncTankerKinematics(tanker: TankerState): void {
  const s = ((tanker.arcS % TANKER_PERIMETER) + TANKER_PERIMETER) % TANKER_PERIMETER;
  tanker.arcS = s;

  const cx = TANKER_CENTER_X;
  const cz = TANKER_CENTER_Z;
  const L = TANKER_STRAIGHT_LEN;
  const halfL = L * 0.5;
  const R = TANKER_TURN_RADIUS;
  const arc = TANKER_ARC_LEN;

  let x: number;
  let z: number;
  let dirX: number;
  let dirZ: number;
  let bankRad = 0;

  if (s < L) {
    // Leg 0: West straight northbound
    x = cx - R;
    z = cz + halfL - s;
    dirX = 0;
    dirZ = -1;
  } else if (s < L + arc) {
    ({ x, z, dirX, dirZ, bankRad } = evalRacetrackTurn(s - L, cx, cz - halfL, -1));
  } else if (s < 2 * L + arc) {
    // Leg 2: East straight southbound
    x = cx + R;
    z = cz - halfL + (s - (L + arc));
    dirX = 0;
    dirZ = 1;
  } else {
    ({ x, z, dirX, dirZ, bankRad } = evalRacetrackTurn(s - (2 * L + arc), cx, cz + halfL, 1));
  }

  tanker.position.set(x, TANKER_ALT_M, z);
  tanker.velocity.set(dirX * TANKER_SPEED_MPS, 0, dirZ * TANKER_SPEED_MPS);
  tanker.headingRad = Math.atan2(dirX, -dirZ);
  tanker.headingDeg = (((tanker.headingRad * 180) / Math.PI) % 360 + 360) % 360;
  tanker.pitchRad = 0;
  tanker.bankRad = bankRad;

  _qYaw.setFromAxisAngle(_up, -tanker.headingRad);
  _qPitch.setFromAxisAngle(_right, tanker.pitchRad);
  _qRoll.setFromAxisAngle(_fwdZ, -tanker.bankRad);
  _tankerQuat.copy(_qYaw).multiply(_qPitch).multiply(_qRoll);

  tanker.droguePos
    .set(TANKER_DROGUE_LOCAL[0], TANKER_DROGUE_LOCAL[1], TANKER_DROGUE_LOCAL[2])
    .applyQuaternion(_tankerQuat)
    .add(tanker.position);

  const strobeCycle = tanker.elapsedSec % 1.4;
  tanker.strobeOn = strobeCycle < 0.07 || (strobeCycle > 0.16 && strobeCycle < 0.23);
  tanker.beaconPulse = 0.5 + 0.5 * Math.sin(tanker.elapsedSec * 4.2);
}

export function createRefuelState(): RefuelState {
  const tanker: TankerState = {
    callsign: TANKER_CALLSIGN,
    position: new Vector3(),
    velocity: new Vector3(),
    droguePos: new Vector3(),
    headingRad: 0,
    headingDeg: 0,
    pitchRad: 0,
    bankRad: 0,
    arcS: 400,
    elapsedSec: 0,
    strobeOn: false,
    beaconPulse: 0,
  };
  syncTankerKinematics(tanker);

  return {
    tanker,
    mode: 'none',
    approaching: false,
    drogueDistM: Infinity,
    relLateralM: 0,
    relVerticalM: 0,
    relAftM: 0,
    groundRearmTimerSec: 0,
    groundPadId: null,
    lowFuelWarned: false,
    emptyFuelWarned: false,
    approachNotified: false,
    unsupportedNotified: false,
  };
}

export function resetRefuel(refuel: RefuelState): void {
  refuel.tanker.arcS = 400;
  refuel.tanker.elapsedSec = 0;
  syncTankerKinematics(refuel.tanker);
  refuel.mode = 'none';
  refuel.approaching = false;
  refuel.drogueDistM = Infinity;
  refuel.relLateralM = 0;
  refuel.relVerticalM = 0;
  refuel.relAftM = 0;
  refuel.groundRearmTimerSec = 0;
  refuel.groundPadId = null;
  refuel.lowFuelWarned = false;
  refuel.emptyFuelWarned = false;
  refuel.approachNotified = false;
  refuel.unsupportedNotified = false;
}

/** Returns the service pad id ('VLY', 'RDG', or 'CVN') when aircraft is grounded on a valid pad, else null. */
export function isOnServicePad(
  state: FlightState,
  carrier?: CarrierState,
  carrierHostile = false,
): string | null {
  if (!state.onGround || state.crashed || state.pilotless) return null;
  if (state.onCarrier) {
    if (!carrier || carrier.sunk || carrierHostile) return null;
    return CARRIER_ID;
  }
  const rw = findRunwayAt(state.position.x, state.position.z);
  return rw ? rw.id : null;
}

/** Triggers immediate ground refuel & rearm if cleanly stopped on a runway or non-hostile carrier deck. */
export function triggerManualService(
  refuel: RefuelState,
  state: FlightState,
  weapons: WeaponSystemState,
  carrier?: CarrierState,
  events?: RefuelEvent[],
): 'serviced' | 'full' | 'not-landed' {
  const padId = isOnServicePad(state, carrier, weapons.carrierHostile);
  if (
    !padId ||
    weapons.friendlyFirePenalty !== null ||
    getRelativeDeckSpeedKt(state, carrier) >= GROUND_SERVICE_MAX_SPEED_KT
  ) {
    return 'not-landed';
  }

  const needsFuel = state.fuel < 0.999;
  const needsAmmo = needsWeaponsRearm(weapons);
  if (!needsFuel && !needsAmmo) {
    return 'full';
  }

  state.fuel = 1;
  if (needsAmmo) {
    rearmWeapons(weapons, state.aircraftId);
  }
  refuel.mode = 'none';
  refuel.groundRearmTimerSec = 0;
  refuel.groundPadId = padId;
  refuel.lowFuelWarned = false;
  refuel.emptyFuelWarned = false;
  events?.push({ type: 'ground-service-complete', padId });
  return 'serviced';
}

export function stepRefuel(
  refuel: RefuelState,
  state: FlightState,
  weapons: WeaponSystemState,
  dt: number,
  carrier?: CarrierState,
  events?: RefuelEvent[],
): void {
  if (!Number.isFinite(dt) || dt <= 0) return;

  refuel.tanker.elapsedSec += dt;
  refuel.tanker.arcS += TANKER_SPEED_MPS * dt;
  syncTankerKinematics(refuel.tanker);

  // Fuel threshold alerts
  if (state.fuel > 0.3) refuel.lowFuelWarned = false;
  if (state.fuel > 0.05) refuel.emptyFuelWarned = false;

  if (!state.crashed && !state.pilotless) {
    if (state.fuel <= 0 && !refuel.emptyFuelWarned) {
      refuel.emptyFuelWarned = true;
      refuel.lowFuelWarned = true;
      events?.push({ type: 'fuel-empty' });
    } else if (state.fuel > 0 && state.fuel <= LOW_FUEL_WARN_FRAC && !refuel.lowFuelWarned) {
      refuel.lowFuelWarned = true;
      events?.push({ type: 'low-fuel' });
    }
  }

  // 1. Ground service on runway or friendly CVN-71 deck
  const padId = isOnServicePad(state, carrier, weapons.carrierHostile);
  const relDeckKt = getRelativeDeckSpeedKt(state, carrier);
  if (
    padId &&
    weapons.friendlyFirePenalty === null &&
    relDeckKt < GROUND_SERVICE_MAX_SPEED_KT
  ) {
    refuel.approaching = false;
    refuel.drogueDistM = Infinity;
    const needsFuel = state.fuel < 0.999;
    const needsAmmo = needsWeaponsRearm(weapons);
    if (needsFuel || needsAmmo) {
      if (refuel.mode !== 'ground') {
        events?.push({ type: 'ground-service-start', padId });
      }
      refuel.mode = 'ground';
      refuel.groundPadId = padId;
      state.fuel = clamp(state.fuel + GROUND_REFUEL_RATE_PER_SEC * dt, 0, 1);

      if (needsAmmo) {
        refuel.groundRearmTimerSec += dt;
        if (refuel.groundRearmTimerSec >= GROUND_REARM_DELAY_SEC) {
          rearmWeapons(weapons, state.aircraftId);
          events?.push({ type: 'ground-rearm-complete', padId });
        }
      }

      if (state.fuel >= 0.999 && !needsWeaponsRearm(weapons)) {
        state.fuel = 1;
        refuel.mode = 'none';
        refuel.groundRearmTimerSec = 0;
        events?.push({ type: 'ground-service-complete', padId });
      }
      return;
    }

    if (refuel.mode === 'ground') {
      refuel.mode = 'none';
      refuel.groundRearmTimerSec = 0;
    }
    return;
  }

  refuel.groundRearmTimerSec = 0;
  refuel.groundPadId = null;
  if (refuel.mode === 'ground') {
    refuel.mode = 'none';
  }

  // 2. Aerial refueling behind TEXACO-1
  const acDef = getAircraftDef(state.aircraftId);
  if (state.onGround || state.crashed || state.pilotless) {
    if (refuel.mode === 'aerial') {
      events?.push({ type: 'aar-disconnect' });
    }
    refuel.mode = 'none';
    refuel.approaching = false;
    refuel.drogueDistM = Infinity;
    return;
  }

  _acFwd.set(0, 0, -1).applyQuaternion(state.quaternion);
  _nosePos.copy(state.position).addScaledVector(_acFwd, 3.5);
  _delta.copy(_nosePos).sub(refuel.tanker.droguePos);

  const sinH = Math.sin(refuel.tanker.headingRad);
  const cosH = Math.cos(refuel.tanker.headingRad);
  _tankerFwdH.set(sinH, 0, -cosH);
  _tankerRightH.set(cosH, 0, sinH);

  const relAft = -_delta.dot(_tankerFwdH);
  const relLat = _delta.dot(_tankerRightH);
  const relVert = _delta.y;
  const dist = _delta.length();

  refuel.drogueDistM = dist;
  refuel.relAftM = relAft;
  refuel.relLateralM = relLat;
  refuel.relVerticalM = relVert;

  if (!acDef.canAerialRefuel) {
    refuel.mode = 'none';
    refuel.approaching = false;
    if (dist <= 85 && relAft > -10 && state.fuel < 0.98 && !refuel.unsupportedNotified) {
      refuel.unsupportedNotified = true;
      events?.push({ type: 'aar-unsupported' });
    } else if (dist > 260) {
      refuel.unsupportedNotified = false;
    }
    return;
  }

  const wasConnected = refuel.mode === 'aerial';
  const padTol = wasConnected ? 3.5 : 0;
  const hdgErrDeg = Math.abs(wrapAngleRad((state.headingDeg - refuel.tanker.headingDeg) * DEG2RAD)) * (180 / Math.PI);
  const relSpeed = state.velocity.distanceTo(refuel.tanker.velocity);

  const inEnvelope =
    state.fuel < 0.999 &&
    Math.abs(relLat) <= AAR_CONNECT_LAT_M + padTol &&
    Math.abs(relVert) <= AAR_CONNECT_VERT_M + padTol &&
    relAft >= AAR_CONNECT_AFT_MIN_M - padTol &&
    relAft <= AAR_CONNECT_AFT_MAX_M + padTol &&
    hdgErrDeg <= AAR_MAX_HDG_ERR_DEG + (wasConnected ? 6 : 0) &&
    relSpeed <= AAR_MAX_REL_SPEED_MPS + (wasConnected ? 6 : 0);

  if (inEnvelope) {
    if (!wasConnected) {
      events?.push({ type: 'aar-connect' });
    }
    refuel.mode = 'aerial';
    refuel.approaching = false;
    state.fuel = clamp(state.fuel + AAR_TRANSFER_RATE_PER_SEC * dt, 0, 1);
    if (state.fuel >= 0.999) {
      state.fuel = 1;
      refuel.mode = 'none';
      refuel.approachNotified = false;
      events?.push({ type: 'aar-complete' });
    }
    return;
  }

  if (wasConnected) {
    refuel.mode = 'none';
    events?.push({ type: 'aar-disconnect' });
  }

  refuel.approaching =
    state.fuel < 0.995 &&
    dist <= AAR_APPROACH_RANGE_M &&
    relAft > -15 &&
    Math.abs(relLat) <= 180 &&
    Math.abs(relVert) <= 120;

  if (refuel.approaching && !refuel.approachNotified) {
    refuel.approachNotified = true;
    events?.push({ type: 'aar-approach' });
  } else if (dist > AAR_APPROACH_RANGE_M + 150) {
    refuel.approachNotified = false;
  }
}
