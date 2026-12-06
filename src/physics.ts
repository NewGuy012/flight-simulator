import { Quaternion, Vector3 } from 'three';
import { DEFAULT_AIRCRAFT, getAircraftDef, type AircraftDef, type AircraftId } from './aircraft';
import { clamp, RAD2DEG } from './math';
import {
  AIRFIELDS,
  findRunwayAt,
  getAimOffset,
  getAirfieldSpawn,
  getLocalRunwayCoords,
  getTerrainHeight,
  type AirfieldDef,
} from './terrain';

export interface ControlInput {
  pitch: number;    // -1 (nose down) .. +1 (nose up)
  roll: number;     // -1 (bank left) .. +1 (bank right)
  yaw: number;      // -1 (yaw left)  .. +1 (yaw right)
  throttle: number; // 0 .. 1
  flaps: number;    // 0 (up) .. 1 (landing flaps)
  brake: boolean;
  trim?: number;    // -1 (nose down) .. +1 (nose up)
}

export interface PhysicsEnv {
  wind?: Vector3;   // world wind vector in m/s
}

export interface TouchdownReport {
  fpm: number;
  airfieldId: string | null;
  onRunway: boolean;
  centerlineErrorM: number;
  zoneErrorM: number;
  score: number;
  grade: 'BUTTER' | 'GREAT' | 'GOOD' | 'HARD' | 'OFF-RUNWAY';
}

export interface FlightState {
  aircraftId: AircraftId;
  position: Vector3;
  velocity: Vector3;
  quaternion: Quaternion;
  angularVel: Vector3; // local rad/s (x: pitch, y: yaw, z: roll)
  throttle: number;
  flaps: number;
  trim: number;
  onGround: boolean;
  stalling: boolean;
  crashed: boolean;
  afterburner: boolean;
  airbrake: boolean;
  lastTouchdown: TouchdownReport | null;
  airspeedKnots: number;
  groundspeedKnots: number;
  mach: number;
  gForce: number;
  altitudeFeet: number;
  aglFeet: number;
  vsiFpm: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  aoaDeg: number;
}

const GRAVITY = 9.81;
const SEA_LEVEL_RHO = 1.225; // kg/m^3
const SCALE_HEIGHT = 8500; // m
export const GEAR_HEIGHT = DEFAULT_AIRCRAFT.gearHeight; // default prop CG-to-wheel height (m)
const MAX_SAFE_ROLL_DEG = 42;
const MIN_SAFE_PITCH_DEG = -18;
const MAX_SAFE_PITCH_DEG = 45;

const MPS_TO_KNOTS = 1.943844;
const M_TO_FEET = 3.28084;
const MPS_TO_FPM = 196.8504;

// Single-threaded scratch vectors/quaternions
const _qInv = new Quaternion();
const _dq = new Quaternion();
const _fwd = new Vector3();
const _right = new Vector3();
const _up = new Vector3();
const _vAirWorld = new Vector3();
const _vLocal = new Vector3();
const _vHat = new Vector3();
const _liftDir = new Vector3();
const _sideDir = new Vector3();
const _force = new Vector3();
const _accel = new Vector3();
const _angAccel = new Vector3();

function setBodyAxes(q: Quaternion): void {
  _fwd.set(0, 0, -1).applyQuaternion(q);
  _right.set(1, 0, 0).applyQuaternion(q);
  _up.set(0, 1, 0).applyQuaternion(q);
}

function getPitchRad(): number {
  return Math.asin(clamp(_fwd.y, -1, 1));
}

function getRollRad(): number {
  return Math.atan2(-_right.y, _up.y);
}

function getSpeedOfSound(altitudeM: number): number {
  return 340.3 - 0.004 * clamp(altitudeM, 0, 11000);
}

/** Returns true when roll or pitch exceeds safe ground-contact attitude limits. */
function isUnsafeAttitude(q: Quaternion): boolean {
  setBodyAxes(q);
  const pitchDeg = getPitchRad() * RAD2DEG;
  const rollDeg = getRollRad() * RAD2DEG;
  return Math.abs(rollDeg) > MAX_SAFE_ROLL_DEG || pitchDeg < MIN_SAFE_PITCH_DEG || pitchDeg > MAX_SAFE_PITCH_DEG;
}

function crashAircraft(state: FlightState, y: number): void {
  state.position.y = y;
  state.onGround = true;
  state.crashed = true;
  state.afterburner = false;
  state.airbrake = false;
  state.gForce = 1;
  state.lastTouchdown = null;
  state.velocity.set(0, 0, 0);
  state.angularVel.set(0, 0, 0);
}

function liftCoefficient(
  alpha: number,
  flaps: number,
  aircraft: AircraftDef,
): { cl: number; stalling: boolean } {
  const absAlpha = Math.abs(alpha);
  const flapBoost = flaps * aircraft.clFlaps;
  if (absAlpha <= aircraft.stallAoaRad) {
    return { cl: aircraft.cl0 + aircraft.clAlpha * alpha + flapBoost, stalling: false };
  }
  const sign = alpha >= 0 ? 1 : -1;
  const excess = absAlpha - aircraft.stallAoaRad;
  const peak = aircraft.cl0 + aircraft.clAlpha * aircraft.stallAoaRad * sign + flapBoost;
  const falloff = Math.max(aircraft.stallMinFactor, 1 - excess * aircraft.stallFalloffRate);
  return { cl: peak * falloff, stalling: true };
}

function buildTouchdownReport(x: number, z: number, fpm: number): TouchdownReport {
  const af = findRunwayAt(x, z);
  if (!af) {
    return {
      fpm,
      airfieldId: null,
      onRunway: false,
      centerlineErrorM: 0,
      zoneErrorM: 0,
      score: Math.round(clamp(50 - Math.max(0, fpm - 100) * 0.08, 0, 50)),
      grade: 'OFF-RUNWAY',
    };
  }

  const { lateral, along } = getLocalRunwayCoords(x, z, af);
  const centerlineErrorM = Math.abs(lateral);
  const aimOffset = getAimOffset(af);
  const zoneErrorM = Math.min(Math.abs(along + aimOffset), Math.abs(along - aimOffset));

  const fpmPenalty = Math.max(0, fpm - 60) * 0.08;
  const clPenalty = centerlineErrorM * 1.6;
  const zonePenalty = Math.max(0, zoneErrorM - 60) * 0.05;
  const score = Math.round(clamp(100 - fpmPenalty - clPenalty - zonePenalty, 0, 100));

  let grade: TouchdownReport['grade'] = 'HARD';
  if (fpm < 150 && score >= 85) grade = 'BUTTER';
  else if (score >= 75) grade = 'GREAT';
  else if (fpm < 450) grade = 'GOOD';

  return { fpm, airfieldId: af.id, onRunway: true, centerlineErrorM, zoneErrorM, score, grade };
}

function updateTelemetry(state: FlightState, wind?: Vector3): void {
  const aircraft = getAircraftDef(state.aircraftId);
  setBodyAxes(state.quaternion);
  _qInv.copy(state.quaternion).invert();

  _vAirWorld.copy(state.velocity);
  if (wind) _vAirWorld.sub(wind);
  _vLocal.copy(_vAirWorld).applyQuaternion(_qInv);

  const airspeed = _vAirWorld.length();
  const vFwd = -_vLocal.z;
  const groundY = Math.max(0, getTerrainHeight(state.position.x, state.position.z));

  state.airspeedKnots = airspeed * MPS_TO_KNOTS;
  state.groundspeedKnots = Math.hypot(state.velocity.x, state.velocity.z) * MPS_TO_KNOTS;
  state.mach = airspeed / getSpeedOfSound(state.position.y);
  state.altitudeFeet = state.position.y * M_TO_FEET;
  state.aglFeet = Math.max(0, (state.position.y - aircraft.gearHeight - groundY) * M_TO_FEET);
  state.vsiFpm = state.velocity.y * MPS_TO_FPM;

  let heading = Math.atan2(_fwd.x, -_fwd.z) * RAD2DEG;
  if (heading < 0) heading += 360;
  state.headingDeg = heading;

  state.pitchDeg = getPitchRad() * RAD2DEG;
  state.rollDeg = getRollRad() * RAD2DEG;
  state.aoaDeg = airspeed > 2 ? Math.atan2(-_vLocal.y, Math.max(0.5, vFwd)) * RAD2DEG : 0;
}

export function createInitialState(
  airfield: AirfieldDef = AIRFIELDS[0],
  aircraft: AircraftDef | AircraftId = DEFAULT_AIRCRAFT,
): FlightState {
  const ac = typeof aircraft === 'string' ? getAircraftDef(aircraft) : aircraft;
  const spawn = getAirfieldSpawn(airfield);
  const quaternion = new Quaternion();
  if (spawn.headingRad !== 0) {
    quaternion.setFromAxisAngle(_up.set(0, 1, 0), -spawn.headingRad);
  }
  const state: FlightState = {
    aircraftId: ac.id,
    position: new Vector3(spawn.x, spawn.y + ac.gearHeight, spawn.z),
    velocity: new Vector3(0, 0, 0),
    quaternion,
    angularVel: new Vector3(0, 0, 0),
    throttle: 0,
    flaps: 0,
    trim: 0,
    onGround: true,
    stalling: false,
    crashed: false,
    afterburner: false,
    airbrake: false,
    lastTouchdown: null,
    airspeedKnots: 0,
    groundspeedKnots: 0,
    mach: 0,
    gForce: 1,
    altitudeFeet: 0,
    aglFeet: 0,
    vsiFpm: 0,
    headingDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    aoaDeg: 0,
  };
  updateTelemetry(state);
  return state;
}

export function stepPhysics(
  state: FlightState,
  input: ControlInput,
  dt: number,
  env?: PhysicsEnv,
): void {
  const wind = env?.wind;
  if (!Number.isFinite(dt) || dt <= 0 || state.crashed) {
    updateTelemetry(state, wind);
    return;
  }

  const aircraft = getAircraftDef(state.aircraftId);
  const weight = aircraft.mass * GRAVITY;

  state.throttle = clamp(input.throttle, 0, 1);
  state.flaps = clamp(input.flaps, 0, 1);
  state.trim = clamp(input.trim ?? 0, -1, 1);

  setBodyAxes(state.quaternion);
  _qInv.copy(state.quaternion).invert();

  _vAirWorld.copy(state.velocity);
  if (wind) _vAirWorld.sub(wind);
  _vLocal.copy(_vAirWorld).applyQuaternion(_qInv);

  const airspeed = _vAirWorld.length();
  const vFwd = -_vLocal.z;
  const rho = SEA_LEVEL_RHO * Math.exp(-Math.max(0, state.position.y) / SCALE_HEIGHT);
  const qDyn = 0.5 * rho * airspeed * airspeed;
  const mach = airspeed / getSpeedOfSound(state.position.y);

  const alpha = airspeed > 1.5 ? Math.atan2(-_vLocal.y, Math.max(0.5, vFwd)) : 0;
  const beta = airspeed > 1.5 ? Math.atan2(_vLocal.x, Math.max(0.5, vFwd)) : 0;

  // Ground effect within ~1 wingspan of surface
  const surfaceY = Math.max(0, getTerrainHeight(state.position.x, state.position.z));
  const aglMeters = Math.max(0, state.position.y - (surfaceY + aircraft.gearHeight));
  const ge = !state.onGround && aglMeters < aircraft.groundEffectSpan ? 1 - aglMeters / aircraft.groundEffectSpan : 0;
  const geLiftScale = 1 + 0.14 * ge * ge;
  const geInducedScale = 1 - 0.25 * ge * ge;

  const { cl, stalling } = liftCoefficient(alpha, state.flaps, aircraft);
  state.stalling = !state.onGround && airspeed > 5 && stalling;

  const stallDrag = state.stalling
    ? aircraft.stallDragCoeff * Math.pow(Math.abs(alpha) - aircraft.stallAoaRad, 1.5)
    : 0;
  const waveDrag =
    aircraft.waveDragCoeff > 0 && mach > aircraft.waveDragMachStart
      ? aircraft.waveDragCoeff * Math.min(1.8, (mach - aircraft.waveDragMachStart) / 0.35)
      : 0;
  const airbrakeActive = !state.onGround && input.brake && aircraft.cdAirbrake > 0;
  state.airbrake = airbrakeActive;

  const cd =
    aircraft.cd0 +
    state.flaps * aircraft.cdFlaps +
    (airbrakeActive ? aircraft.cdAirbrake : 0) +
    aircraft.inducedK * cl * cl * geInducedScale +
    stallDrag +
    waveDrag;

  _force.set(0, -weight, 0);

  let baseThrust: number;
  if (aircraft.afterburnerThrust > 0) {
    const dryFrac = clamp(state.throttle / aircraft.afterburnerThreshold, 0, 1);
    const abFrac = clamp(
      (state.throttle - aircraft.afterburnerThreshold) / (1 - aircraft.afterburnerThreshold),
      0,
      1,
    );
    state.afterburner = abFrac > 0.01;
    baseThrust = dryFrac * aircraft.maxThrust + abFrac * aircraft.afterburnerThrust;
  } else {
    state.afterburner = false;
    baseThrust = state.throttle * aircraft.maxThrust;
  }

  const speedFactor = clamp(
    1 - aircraft.thrustSpeedFalloff * (vFwd / aircraft.thrustSpeedRef),
    aircraft.thrustFactorMin,
    aircraft.thrustFactorMax,
  );
  const altFactor =
    aircraft.thrustAltitudeExp > 0 ? Math.pow(rho / SEA_LEVEL_RHO, aircraft.thrustAltitudeExp) : 1;
  const thrustMag = baseThrust * speedFactor * altFactor;
  _force.addScaledVector(_fwd, thrustMag);

  if (airspeed > 0.2) {
    _vHat.copy(_vAirWorld).divideScalar(airspeed);
    _liftDir.crossVectors(_right, _vHat);
    if (_liftDir.lengthSq() > 1e-6) _liftDir.normalize();
    else _liftDir.copy(_up);

    _force.addScaledVector(_liftDir, qDyn * aircraft.wingArea * cl * geLiftScale);
    _force.addScaledVector(_vHat, -(qDyn * aircraft.wingArea * cd));

    _sideDir.crossVectors(_vHat, _liftDir).normalize();
    _force.addScaledVector(_sideDir, -qDyn * aircraft.wingArea * aircraft.sideForceCoeff * beta);
  }

  // Normal load factor (G-force along aircraft body +Y axis)
  if (state.onGround) {
    state.gForce = 1;
  } else {
    const feltNormal = _force.x * _up.x + (_force.y + weight) * _up.y + _force.z * _up.z;
    state.gForce = feltNormal / weight;
  }

  // Rotational torques in local aircraft frame
  const airFactor = clamp(qDyn / aircraft.qDynRef, 0, 1);
  const ctrlAuth = clamp(0.1 + 1.15 * airFactor, 0.1, 1.35);
  const rollRad = getRollRad();

  if (state.onGround) {
    const groundSpeed = Math.hypot(state.velocity.x, state.velocity.z);
    const pitchRad = getPitchRad();
    const elevAuthority = clamp((vFwd - aircraft.groundElevSpeedStart) / aircraft.groundElevSpeedSpan, 0, 1);
    let pitchTorque =
      input.pitch * aircraft.groundPitchTorque * elevAuthority -
      6.0 * (pitchRad - 0.01) -
      6.5 * state.angularVel.x;
    if (pitchRad > aircraft.groundMaxPitchRad && pitchTorque > 0) {
      pitchTorque = -4.0 * (pitchRad - aircraft.groundMaxPitchRad);
    }
    if (pitchRad < -0.04 && pitchTorque < 0) pitchTorque = -8.0 * (pitchRad + 0.04);

    const rollTorque = 18.0 * rollRad - 8.5 * state.angularVel.z;
    const steerInput = clamp(input.yaw + input.roll * 0.65, -1, 1);
    const steerAuthority = clamp(groundSpeed / 8, 0, 1.2);
    const yawTorque = -steerInput * 1.25 * steerAuthority - 6.0 * state.angularVel.y;

    _angAccel.set(pitchTorque, yawTorque, rollTorque);
  } else {
    const alphaTrim = aircraft.alphaTrimBase + state.trim * aircraft.alphaTrimSpan;
    const damp = 0.25 + 0.75 * airFactor;
    const gPitchScale =
      aircraft.maxG !== null
        ? clamp(
            (aircraft.maxG * weight) / Math.max(1, qDyn * aircraft.wingArea * aircraft.clAlpha * 0.52),
            0.14,
            1,
          )
        : 1;

    const pitchTorque =
      input.pitch * aircraft.pitchAuth * gPitchScale * ctrlAuth -
      aircraft.pitchStab * (alpha - alphaTrim) * airFactor -
      aircraft.pitchDamp * state.angularVel.x * damp;

    // Positive dihedral (+sin(rollRad)) gently restores wings toward level
    const rollTorque =
      -input.roll * aircraft.rollAuth * ctrlAuth +
      aircraft.dihedral * Math.sin(rollRad) * airFactor -
      aircraft.rollDamp * state.angularVel.z * damp;

    const yawTorque =
      -input.yaw * aircraft.yawAuth * ctrlAuth -
      aircraft.yawStab * beta * airFactor -
      aircraft.bankYawCoupling * Math.sin(rollRad) * airFactor -
      aircraft.yawDamp * state.angularVel.y * damp;

    _angAccel.set(pitchTorque, yawTorque, rollTorque);
  }

  state.angularVel.addScaledVector(_angAccel, dt);
  const angSpeed = state.angularVel.length();
  if (angSpeed > 1e-6) {
    const axis = _vHat.copy(state.angularVel).divideScalar(angSpeed);
    _dq.setFromAxisAngle(axis, angSpeed * dt);
    state.quaternion.multiply(_dq).normalize();
  }

  _accel.copy(_force).divideScalar(aircraft.mass);

  if (state.onGround) {
    const onRunway = findRunwayAt(state.position.x, state.position.z) !== null;
    const mu = (onRunway ? 0.022 : 0.09) + (input.brake ? aircraft.brakeMu : 0);
    const normalForce = Math.max(0, -_force.y);
    const horizSpeed = Math.hypot(state.velocity.x, state.velocity.z);

    if (horizSpeed > 0.01) {
      const decel = (mu * normalForce) / aircraft.mass;
      const dv = Math.min(horizSpeed, decel * dt);
      const scale = (horizSpeed - dv) / horizSpeed;
      state.velocity.x *= scale;
      state.velocity.z *= scale;
    } else if (thrustMag < mu * normalForce) {
      state.velocity.x = 0;
      state.velocity.z = 0;
    }

    // Damp lateral tire slip in local X
    _qInv.copy(state.quaternion).invert();
    _vLocal.copy(state.velocity).applyQuaternion(_qInv);
    _vLocal.x *= Math.exp(-12 * dt);
    state.velocity.copy(_vLocal).applyQuaternion(state.quaternion);

    state.velocity.x += _accel.x * dt;
    state.velocity.z += _accel.z * dt;

    const lifting = _accel.y > 0.15 || state.velocity.y > 0;
    state.velocity.y = lifting ? Math.max(0, state.velocity.y) + _accel.y * dt : 0;
    state.position.addScaledVector(state.velocity, dt);

    const nextTerrainY = getTerrainHeight(state.position.x, state.position.z);
    const nextMinY = Math.max(0, nextTerrainY) + aircraft.gearHeight;
    if (isUnsafeAttitude(state.quaternion)) {
      crashAircraft(state, nextMinY);
    } else if (lifting && state.position.y > nextMinY + 0.02) {
      state.onGround = false;
    } else if (nextTerrainY < 0) {
      crashAircraft(state, aircraft.gearHeight);
    } else if (!lifting || state.position.y < nextMinY) {
      state.position.y = nextMinY;
      state.velocity.y = 0;
    }
  } else {
    state.velocity.addScaledVector(_accel, dt);
    state.position.addScaledVector(state.velocity, dt);

    const nextTerrainY = getTerrainHeight(state.position.x, state.position.z);
    const nextMinY = Math.max(0, nextTerrainY) + aircraft.gearHeight;

    if (state.position.y <= nextMinY) {
      const descentMps = Math.max(0, -state.velocity.y);
      const fpm = Math.round(descentMps * MPS_TO_FPM);
      const crashed =
        nextTerrainY < 0 || descentMps > aircraft.maxSafeDescentMps || isUnsafeAttitude(state.quaternion);

      if (crashed) {
        crashAircraft(state, nextMinY);
      } else {
        state.position.y = nextMinY;
        state.onGround = true;
        state.airbrake = false;
        state.velocity.y = 0;
        state.lastTouchdown = buildTouchdownReport(state.position.x, state.position.z, fpm);
      }
    }
  }

  updateTelemetry(state, wind);
}
