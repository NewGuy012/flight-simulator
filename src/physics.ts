import { Quaternion, Vector3 } from 'three';
import { computeThrottleSplit, DEFAULT_AIRCRAFT, getAircraftDef, type AircraftDef, type AircraftId } from './aircraft';
import { getAmbientTrafficCollision, type AmbientState } from './ambient';
import {
  CARRIER_DECK_Y,
  CARRIER_ID,
  detectCarrierWire,
  getCarrierDeckVelocity,
  getCarrierHitboxCollision,
  getCarrierLocalCoords,
  getCarrierYawRateRad,
  isOnCarrierDeck,
  type CarrierState,
} from './carrier';
import {
  clamp,
  clampFinite,
  DEG2RAD,
  GRAVITY,
  lerp,
  M_TO_FEET,
  moveToward,
  MPS_TO_FPM,
  MPS_TO_KNOTS,
  normalizeDeg,
  RAD2DEG,
} from './math';
import type { FailureState } from './failures';
import { sampleElevatedHelipadAt, type ElevatedHelipadSpec } from './civilization';
import { getLandmarkCollision } from './landmarks';
import {
  AIRFIELDS,
  findRunwayAt,
  getAirfieldAirportId,
  getAirfieldStructureCollision,
  getAimOffset,
  getAirfieldSpawn,
  getLocalRunwayCoords,
  getTerrainHeight,
  isOnPavedSurface,
  sampleAlpineWater,
  type AirfieldDef,
} from './terrain';

export interface ControlInput {
  pitch: number; // -1 (nose down) .. +1 (nose up)
  roll: number; // -1 (bank left) .. +1 (bank right)
  yaw: number; // -1 (yaw left)  .. +1 (yaw right)
  throttle: number; // 0 .. 1
  flaps: number; // 0 (up) .. 1 (landing flaps)
  brake: boolean;
  trim?: number; // -1 (nose down) .. +1 (nose up)
  nozzleTargetDeg?: number; // 0 (aft) .. 90 (downward hover)
}

export interface PhysicsEnv {
  wind?: Vector3; // world wind vector in m/s
  carrier?: CarrierState;
  ambient?: AmbientState;
  extraMassKg?: number;
  extraDragN?: number;
  failures?: FailureState;
  wakeRollTorque?: number;
  wakeIntensity?: number;
}

interface TouchdownReport {
  fpm: number;
  airfieldId: string | null;
  onRunway: boolean;
  centerlineErrorM: number;
  score: number;
  grade:
    | 'BUTTER'
    | 'GREAT'
    | 'GOOD'
    | 'HARD'
    | 'OFF-RUNWAY'
    | 'WIRE 1'
    | 'WIRE 2'
    | 'WIRE 3'
    | 'WIRE 4'
    | 'BOLTER'
    | 'VTOL TRAP'
    | 'VTOL OK'
    | 'WATER OK'
    | 'BELLY SAFE';
}

export interface FlightState {
  aircraftId: AircraftId;
  position: Vector3;
  velocity: Vector3;
  quaternion: Quaternion;
  angularVel: Vector3; // local rad/s (x: pitch, y: yaw, z: roll)
  throttle: number;
  fuel: number; // 0 (empty) .. 1 (full)
  flaps: number;
  trim: number;
  nozzleDeg?: number;
  onGround: boolean;
  onCarrier: boolean;
  arrestingWire: number | null;
  catapultArmed: boolean;
  catapultTimer: number;
  stalling: boolean;
  crashed: boolean;
  crashReason: string | null;
  pilotless?: boolean;
  afterburner: boolean;
  airbrake: boolean;
  gStrain?: number;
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

const SEA_LEVEL_RHO = 1.225; // kg/m^3
const SCALE_HEIGHT = 8500; // m
const MAX_SAFE_ROLL_DEG = 42;
const MIN_SAFE_PITCH_DEG = -18;
const MAX_SAFE_PITCH_DEG = 45;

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
const _deckVel = new Vector3();
const WORLD_UP = new Vector3(0, 1, 0);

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

const _obstacleOpts = { padXZ: 0, padY: 0, gearHeight: 0 };
const _liftOut = { cl: 0, stalling: false };
const _throttleOut = { dryFrac: 0, abFrac: 0 };
const _islandHitOpts = { padXZ: 0.6, gearHeight: 0, includeIsland: true, includeDeck: false, includeHull: false };
const _shipHitOpts = {
  padXZ: 0.35,
  gearHeight: 0,
  includeIsland: false,
  includeDeck: true,
  includeHull: true,
  deckTopMaxY: CARRIER_DECK_Y,
};

function findWorldObstacleOrTrafficHit(
  prevX: number,
  prevY: number,
  prevZ: number,
  state: FlightState,
  padXZ: number,
  padY: number,
  gearHeight: number,
  ambient: AmbientState | undefined,
  includeAmbient: boolean,
): { hitY: number; reason: string } | null {
  _obstacleOpts.padXZ = padXZ;
  _obstacleOpts.padY = padY;
  _obstacleOpts.gearHeight = gearHeight;
  const structureHit = getAirfieldStructureCollision(
    prevX,
    prevY,
    prevZ,
    state.position.x,
    state.position.y,
    state.position.z,
    _obstacleOpts,
  );
  if (structureHit) return structureHit;
  const landmarkHit = getLandmarkCollision(
    prevX,
    prevY,
    prevZ,
    state.position.x,
    state.position.y,
    state.position.z,
    _obstacleOpts,
  );
  if (landmarkHit) return landmarkHit;
  if (!includeAmbient || !ambient?.enabled) return null;
  return getAmbientTrafficCollision(
    prevX,
    prevY,
    prevZ,
    state.position.x,
    state.position.y,
    state.position.z,
    ambient,
    gearHeight + 1.0,
  );
}

function isUnsafeAttitude(q: Quaternion): boolean {
  setBodyAxes(q);
  const pitchDeg = getPitchRad() * RAD2DEG;
  const rollDeg = getRollRad() * RAD2DEG;
  return Math.abs(rollDeg) > MAX_SAFE_ROLL_DEG || pitchDeg < MIN_SAFE_PITCH_DEG || pitchDeg > MAX_SAFE_PITCH_DEG;
}

export function crashAircraft(
  state: FlightState,
  y: number,
  reason: string | null = null,
  keepAirborne = false,
  keepOnCarrier = false,
): void {
  state.crashed = true;
  state.crashReason = reason ?? state.crashReason ?? null;
  state.onCarrier = keepOnCarrier;
  state.arrestingWire = null;
  state.catapultArmed = false;
  state.catapultTimer = 0;
  state.afterburner = false;
  state.airbrake = false;
  state.stalling = false;
  state.gForce = 1;
  state.gStrain = 0;
  state.lastTouchdown = null;
  if (keepAirborne) {
    state.onGround = false;
    return;
  }
  state.position.y = y;
  state.onGround = true;
  state.velocity.set(0, 0, 0);
  state.angularVel.set(0, 0, 0);
}

function liftCoefficient(
  alpha: number,
  flaps: number,
  aircraft: AircraftDef,
  out: { cl: number; stalling: boolean },
): void {
  const absAlpha = Math.abs(alpha);
  const flapBoost = flaps * aircraft.clFlaps;
  if (absAlpha <= aircraft.stallAoaRad) {
    out.cl = aircraft.cl0 + aircraft.clAlpha * alpha + flapBoost;
    out.stalling = false;
    return;
  }
  const sign = alpha >= 0 ? 1 : -1;
  const excess = absAlpha - aircraft.stallAoaRad;
  const peak = aircraft.cl0 + aircraft.clAlpha * aircraft.stallAoaRad * sign + flapBoost;
  const falloff = Math.max(aircraft.stallMinFactor, 1 - excess * aircraft.stallFalloffRate);
  out.cl = peak * falloff;
  out.stalling = true;
}

function buildTouchdownReport(
  x: number,
  z: number,
  fpm: number,
  isVtolLanding = false,
  isBellySafe = false,
  isWaterLanding = false,
): TouchdownReport {
  const af = findRunwayAt(x, z);
  if (!af) {
    const baseScore = isWaterLanding ? 92 : isBellySafe || isVtolLanding ? 72 : 50;
    return {
      fpm,
      airfieldId: null,
      onRunway: false,
      centerlineErrorM: 0,
      score: Math.round(clamp(baseScore - Math.max(0, fpm - 100) * 0.08, 0, 100)),
      grade: isWaterLanding ? 'WATER OK' : isBellySafe ? 'BELLY SAFE' : isVtolLanding ? 'VTOL OK' : 'OFF-RUNWAY',
    };
  }

  const { lateral, along } = getLocalRunwayCoords(x, z, af);
  const centerlineErrorM = Math.abs(lateral);
  const aimOffset = getAimOffset(af);
  const zoneErrorM = isVtolLanding ? 0 : Math.min(Math.abs(along + aimOffset), Math.abs(along - aimOffset));

  const fpmPenalty = Math.max(0, fpm - 60) * 0.08;
  const clPenalty = centerlineErrorM * 1.6;
  const zonePenalty = Math.max(0, zoneErrorM - 60) * 0.05;
  const score = Math.round(clamp(100 - fpmPenalty - clPenalty - zonePenalty, 0, 100));

  let grade: TouchdownReport['grade'] = 'HARD';
  if (isBellySafe) grade = 'BELLY SAFE';
  else if (isVtolLanding && score >= 65) grade = 'VTOL OK';
  else if (fpm < 150 && score >= 85) grade = 'BUTTER';
  else if (score >= 75) grade = 'GREAT';
  else if (fpm < 450) grade = 'GOOD';

  return { fpm, airfieldId: getAirfieldAirportId(af), onRunway: true, centerlineErrorM, score, grade };
}

function buildCarrierTouchdownReport(
  along: number,
  lateral: number,
  fpm: number,
  wire: 1 | 2 | 3 | 4 | null,
  isVtolLanding = false,
  isBellySafe = false,
): TouchdownReport {
  const centerlineErrorM = Math.abs(lateral);
  const fpmPenalty = Math.max(0, fpm - 500) * 0.03;
  const clPenalty = centerlineErrorM * 1.8;

  if (isBellySafe) {
    const score = Math.round(clamp(92 - fpmPenalty * 2 - clPenalty * 0.7, 50, 96));
    return {
      fpm,
      airfieldId: CARRIER_ID,
      onRunway: true,
      centerlineErrorM,
      score,
      grade: 'BELLY SAFE',
    };
  }

  if (isVtolLanding) {
    const score = Math.round(Math.max(65, 100 - fpmPenalty - clPenalty * 0.5));
    return {
      fpm,
      airfieldId: CARRIER_ID,
      onRunway: true,
      centerlineErrorM,
      score,
      grade: 'VTOL TRAP',
    };
  }

  if (wire !== null) {
    const wirePenalty = Math.abs(wire - 3) * 5;
    const score = Math.round(Math.max(0, 100 - fpmPenalty - clPenalty - wirePenalty));
    const grade = `WIRE ${wire}` as TouchdownReport['grade'];
    return {
      fpm,
      airfieldId: CARRIER_ID,
      onRunway: true,
      centerlineErrorM,
      score,
      grade,
    };
  }

  const bolter = along > -34;
  const score = Math.round(clamp((bolter ? 55 : 72) - clPenalty - fpmPenalty, 0, 75));
  return {
    fpm,
    airfieldId: CARRIER_ID,
    onRunway: true,
    centerlineErrorM,
    score,
    grade: bolter ? 'BOLTER' : 'GOOD',
  };
}

function resolveSurfaceTouchdown(
  state: FlightState,
  aircraft: AircraftDef,
  minY: number,
  failures: FailureState | undefined,
  onPavedSurface: boolean,
  hardCrash: boolean,
  maxDescent: number,
  crashMsg: string | null,
  carrier?: CarrierState,
  onWater = false,
  helipad?: ElevatedHelipadSpec,
): void {
  const descentMps = Math.max(0, -state.velocity.y);
  const fpm = Math.round(descentMps * MPS_TO_FPM);
  const gearJammed = Boolean(failures?.gearJam) && !onWater;
  const unsafeAttitude = isUnsafeAttitude(state.quaternion);
  const bellySafe =
    gearJammed && onPavedSurface && !unsafeAttitude && Math.abs(getRollRad()) <= 12 * DEG2RAD && descentMps <= 3.8;
  const crashed = gearJammed ? !bellySafe : hardCrash || descentMps > maxDescent || unsafeAttitude;

  if (crashed) {
    crashAircraft(state, minY, crashMsg);
    return;
  }

  state.position.y = minY;
  state.onGround = true;
  state.onCarrier = Boolean(carrier);
  state.airbrake = false;
  state.stalling = false;
  state.velocity.y = 0;

  let relSpd: number;
  if (carrier) {
    getCarrierDeckVelocity(state.position.x, state.position.z, carrier, _deckVel);
    relSpd = Math.hypot(state.velocity.x - _deckVel.x, state.velocity.z - _deckVel.z);
  } else {
    relSpd = Math.hypot(state.velocity.x, state.velocity.z);
  }
  const isVtolLanding = aircraft.vtolMaxNozzleDeg > 0 && (state.nozzleDeg ?? 0) >= 40 && relSpd < 22;

  if (carrier) {
    const local = getCarrierLocalCoords(state.position.x, state.position.z, carrier);
    const wire = isVtolLanding || bellySafe ? null : detectCarrierWire(local.along);
    state.arrestingWire = wire;
    state.lastTouchdown = buildCarrierTouchdownReport(local.along, local.lateral, fpm, wire, isVtolLanding, bellySafe);
  } else if (helipad) {
    const centerErr = Math.round(Math.hypot(state.position.x - helipad.x, state.position.z - helipad.z) * 10) / 10;
    const fpmPenalty = Math.max(0, (fpm - 160) / 18);
    const clPenalty = Math.min(25, centerErr * 1.4);
    const score = Math.round(clamp(100 - fpmPenalty - clPenalty, 45, 100));
    state.lastTouchdown = {
      fpm,
      airfieldId: helipad.id,
      onRunway: true,
      centerlineErrorM: centerErr,
      score,
      grade: bellySafe ? 'BELLY SAFE' : isVtolLanding ? 'VTOL OK' : fpm <= 160 ? 'BUTTER' : 'GREAT',
    };
  } else {
    state.lastTouchdown = buildTouchdownReport(
      state.position.x,
      state.position.z,
      fpm,
      isVtolLanding,
      bellySafe,
      Boolean(aircraft.canWaterLand && onWater),
    );
  }
}

export function getSurfaceHeight(
  x: number,
  z: number,
  y: number,
  onCarrier: boolean,
  carrier?: CarrierState,
  gearHeight = 0,
  knownTerrainY?: number,
): number {
  const onDeck =
    carrier !== undefined && !carrier.sunk && isOnCarrierDeck(x, z, carrier) && (onCarrier || y >= CARRIER_DECK_Y - 2);
  if (onDeck) return CARRIER_DECK_Y;
  const pad = sampleElevatedHelipadAt(x, z, y, gearHeight);
  const rawTerrainY = knownTerrainY !== undefined ? knownTerrainY : getTerrainHeight(x, z);
  const alpineY = sampleAlpineWater(x, z);
  const terrainY = alpineY !== null ? Math.max(0, rawTerrainY, alpineY) : Math.max(0, rawTerrainY);
  return pad ? Math.max(terrainY, pad.y) : terrainY;
}

export function syncTelemetry(
  state: FlightState,
  wind?: Vector3,
  carrier?: CarrierState,
  knownTerrainY?: number,
): void {
  const aircraft = getAircraftDef(state.aircraftId);
  setBodyAxes(state.quaternion);
  _qInv.copy(state.quaternion).invert();

  _vAirWorld.copy(state.velocity);
  if (wind) _vAirWorld.sub(wind);
  _vLocal.copy(_vAirWorld).applyQuaternion(_qInv);

  const airspeed = _vAirWorld.length();
  const vFwd = -_vLocal.z;
  const groundY = getSurfaceHeight(
    state.position.x,
    state.position.z,
    state.position.y,
    state.onCarrier,
    carrier,
    aircraft.gearHeight,
    knownTerrainY,
  );

  state.airspeedKnots = airspeed * MPS_TO_KNOTS;
  state.groundspeedKnots = Math.hypot(state.velocity.x, state.velocity.z) * MPS_TO_KNOTS;
  state.mach = airspeed / getSpeedOfSound(state.position.y);
  state.altitudeFeet = state.position.y * M_TO_FEET;
  state.aglFeet = Math.max(0, (state.position.y - aircraft.gearHeight - groundY) * M_TO_FEET);
  state.vsiFpm = state.velocity.y * MPS_TO_FPM;
  state.headingDeg = normalizeDeg(Math.atan2(_fwd.x, -_fwd.z) * RAD2DEG);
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
    quaternion.setFromAxisAngle(WORLD_UP, -spawn.headingRad);
  }
  const state: FlightState = {
    aircraftId: ac.id,
    position: new Vector3(spawn.x, spawn.y + ac.gearHeight, spawn.z),
    velocity: new Vector3(0, 0, 0),
    quaternion,
    angularVel: new Vector3(0, 0, 0),
    throttle: 0,
    fuel: 1,
    flaps: 0,
    trim: 0,
    nozzleDeg: 0,
    onGround: true,
    onCarrier: false,
    arrestingWire: null,
    catapultArmed: false,
    catapultTimer: 0,
    stalling: false,
    crashed: false,
    crashReason: null,
    pilotless: false,
    afterburner: false,
    airbrake: false,
    gStrain: 0,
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
  syncTelemetry(state);
  return state;
}

function applyCarrierDeckYaw(state: FlightState, yawRate: number, dt: number): void {
  if (yawRate === 0) return;
  _dq.setFromAxisAngle(WORLD_UP, -yawRate * dt);
  _dq.multiply(state.quaternion);
  state.quaternion.copy(_dq).normalize();
}

export function stepPhysics(state: FlightState, input: ControlInput, dt: number, env?: PhysicsEnv): void {
  const wind = env?.wind;
  const carrier = env?.carrier;
  if (!Number.isFinite(dt) || dt <= 0) {
    syncTelemetry(state, wind, carrier);
    return;
  }
  if (state.crashed) {
    const aircraft = getAircraftDef(state.aircraftId);
    if (!state.onGround) {
      const prevX = state.position.x;
      const prevY = state.position.y;
      const prevZ = state.position.z;
      state.velocity.y -= GRAVITY * dt;
      state.velocity.multiplyScalar(Math.exp(-0.18 * dt));
      state.position.addScaledVector(state.velocity, dt);
      _dq.setFromAxisAngle(_vHat.set(0.35, 0.12, 0.92).normalize(), 1.6 * dt);
      state.quaternion.multiply(_dq).normalize();

      const deckTopY = CARRIER_DECK_Y + aircraft.gearHeight;
      if (carrier && !carrier.sunk && prevY >= deckTopY - 0.35) {
        const hit = getCarrierHitboxCollision(
          prevX,
          prevY,
          prevZ,
          state.position.x,
          state.position.y,
          state.position.z,
          carrier,
          {
            padXZ: 0.4,
            gearHeight: aircraft.gearHeight,
            includeIsland: false,
            includeDeck: true,
            includeHull: false,
            deckTopMaxY: deckTopY,
          },
        );
        if (hit && isOnCarrierDeck(state.position.x, state.position.z, carrier)) {
          crashAircraft(state, deckTopY, state.crashReason ?? 'CRASHED INTO CVN-71', false, true);
          syncTelemetry(state, wind, carrier);
          return;
        }
      }
      const structureHit = findWorldObstacleOrTrafficHit(
        prevX,
        prevY,
        prevZ,
        state,
        0.8,
        0.3,
        aircraft.gearHeight,
        undefined,
        false,
      );
      if (structureHit) {
        crashAircraft(state, structureHit.hitY);
        syncTelemetry(state, wind, carrier);
        return;
      }
      const nextMinY = Math.max(0, getTerrainHeight(state.position.x, state.position.z)) + aircraft.gearHeight;
      if (state.position.y <= nextMinY) {
        crashAircraft(state, nextMinY);
      }
    } else if (carrier && state.onCarrier) {
      if (!carrier.sunk && isOnCarrierDeck(state.position.x, state.position.z, carrier)) {
        getCarrierDeckVelocity(state.position.x, state.position.z, carrier, _deckVel);
        state.position.addScaledVector(_deckVel, dt);
        applyCarrierDeckYaw(state, getCarrierYawRateRad(carrier), dt);
      } else {
        state.onCarrier = false;
        state.onGround = false;
      }
    }
    syncTelemetry(state, wind, carrier);
    return;
  }

  const aircraft = getAircraftDef(state.aircraftId);
  const failures = env?.failures;
  state.fuel = clampFinite(state.fuel, 0, 1, 0);
  const dryMass = Math.max(aircraft.mass * 0.5, aircraft.mass - aircraft.fuelCapacityKg);
  const fuelMass = state.fuel * aircraft.fuelCapacityKg;
  const extraMassKg = Number.isFinite(env?.extraMassKg) ? Math.max(0, env!.extraMassKg!) : 0;
  const totalMass = dryMass + fuelMass + extraMassKg;
  const weight = totalMass * GRAVITY;
  const pilotOut = Boolean(state.pilotless);
  const effPitch = pilotOut ? 0 : clampFinite(input.pitch, -1, 1, 0);
  const effRoll = pilotOut ? 0 : clampFinite(input.roll, -1, 1, 0);
  const effYaw = pilotOut ? 0 : clampFinite(input.yaw, -1, 1, 0);
  const effBrake = pilotOut ? false : Boolean(input.brake);

  state.throttle = pilotOut ? clampFinite(state.throttle, 0, 1, 0) : clampFinite(input.throttle, 0, 1, 0);
  state.flaps = failures?.flapJam
    ? clampFinite(failures.jammedFlapValue, 0, 1, 0)
    : pilotOut
      ? clampFinite(state.flaps, 0, 1, 0)
      : clampFinite(input.flaps, 0, 1, 0);
  state.trim = pilotOut ? -0.45 : clampFinite(input.trim ?? 0, -1, 1, 0);

  if (aircraft.vtolMaxNozzleDeg > 0) {
    const curNoz = clampFinite(state.nozzleDeg ?? 0, 0, aircraft.vtolMaxNozzleDeg, 0);
    const targetNoz = pilotOut
      ? curNoz
      : clampFinite(input.nozzleTargetDeg ?? curNoz, 0, aircraft.vtolMaxNozzleDeg, curNoz);
    state.nozzleDeg = moveToward(curNoz, targetNoz, 38 * dt);
  } else {
    state.nozzleDeg = 0;
  }
  const nozRad = (state.nozzleDeg ?? 0) * DEG2RAD;
  const sinN = Math.sin(nozRad);
  const cosN = Math.cos(nozRad);
  const vtolBlend = aircraft.vtolMaxNozzleDeg > 0 ? clamp(sinN, 0, 1) : 0;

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

  // Ground effect within ~1 wingspan of surface (terrain or carrier deck)
  const surfaceY = getSurfaceHeight(
    state.position.x,
    state.position.z,
    state.position.y,
    state.onCarrier,
    carrier,
    aircraft.gearHeight,
  );
  const aglMeters = Math.max(0, state.position.y - (surfaceY + aircraft.gearHeight));
  const ge = !state.onGround && aglMeters < aircraft.groundEffectSpan ? 1 - aglMeters / aircraft.groundEffectSpan : 0;
  const geLiftScale = 1 + 0.14 * ge * ge;
  const geInducedScale = 1 - 0.25 * ge * ge;

  const hoverBlend = vtolBlend * clamp(1 - airspeed / 72, 0, 1);
  liftCoefficient(alpha, state.flaps, aircraft, _liftOut);
  const cl = _liftOut.cl;
  const stalling = _liftOut.stalling;
  state.stalling = !state.onGround && airspeed > 5 && stalling && hoverBlend < 0.45;

  const stallDrag = state.stalling
    ? aircraft.stallDragCoeff * Math.pow(Math.abs(alpha) - aircraft.stallAoaRad, 1.5)
    : 0;
  const waveDrag =
    aircraft.waveDragCoeff > 0 && mach > aircraft.waveDragMachStart
      ? aircraft.waveDragCoeff * Math.min(1.8, (mach - aircraft.waveDragMachStart) / 0.35)
      : 0;
  const airbrakeActive = !state.onGround && effBrake && aircraft.cdAirbrake > 0;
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
  const engineOut = Boolean(failures?.engineOut) || state.fuel <= 0;
  if (engineOut) {
    state.afterburner = false;
    baseThrust = 0;
  } else {
    computeThrottleSplit(aircraft, state.throttle, _throttleOut);
    const { dryFrac, abFrac } = _throttleOut;
    state.afterburner = aircraft.afterburnerThrust > 0 && abFrac > 0.01;
    baseThrust = dryFrac * aircraft.maxThrust + abFrac * aircraft.afterburnerThrust;
    if (vtolBlend > 0 && aircraft.vtolHoverThrust > 0) {
      const hoverThrust = dryFrac * aircraft.vtolHoverThrust + abFrac * 18000;
      baseThrust = lerp(baseThrust, hoverThrust, vtolBlend);
    }
    if (aircraft.fuelCapacityKg > 0) {
      const burnRate =
        aircraft.fuelBurnIdleKgPerSec +
        dryFrac * (aircraft.fuelBurnMaxDryKgPerSec - aircraft.fuelBurnIdleKgPerSec) +
        abFrac * aircraft.fuelBurnAbKgPerSec;
      state.fuel = clamp(state.fuel - (burnRate * dt) / aircraft.fuelCapacityKg, 0, 1);
    }
  }

  const rawSpeedFactor = clamp(
    1 - aircraft.thrustSpeedFalloff * (vFwd / aircraft.thrustSpeedRef),
    aircraft.thrustFactorMin,
    aircraft.thrustFactorMax,
  );
  const speedFactor = lerp(rawSpeedFactor, 1, vtolBlend);
  const altFactor = aircraft.thrustAltitudeExp > 0 ? Math.pow(rho / SEA_LEVEL_RHO, aircraft.thrustAltitudeExp) : 1;
  const thrustMag = baseThrust * speedFactor * altFactor;
  _force.addScaledVector(_fwd, thrustMag * cosN);
  if (vtolBlend > 0) {
    _force.addScaledVector(_up, thrustMag * sinN);
    if (!state.onGround && hoverBlend > 0.25) {
      _force.y -= 0.48 * hoverBlend * totalMass * state.velocity.y;
    }
  }

  // Carrier deck catapult launch assist
  if (state.onGround && state.onCarrier && carrier && !carrier.sunk) {
    getCarrierDeckVelocity(state.position.x, state.position.z, carrier, _deckVel);
    const relSpd = Math.hypot(state.velocity.x - _deckVel.x, state.velocity.z - _deckVel.z);
    if (state.arrestingWire === null && effBrake && state.throttle >= 0.85 && relSpd < 4) {
      state.catapultArmed = true;
    } else if (state.catapultArmed && !effBrake) {
      state.catapultArmed = false;
      state.catapultTimer = 2.4;
    } else if (state.throttle < 0.5) {
      state.catapultArmed = false;
    }
  } else {
    state.catapultArmed = false;
  }
  if (state.catapultTimer > 0) {
    state.catapultTimer = Math.max(0, state.catapultTimer - dt);
    const catAccel = aircraft.afterburnerThrust > 0 ? 36 : 16;
    _force.addScaledVector(_fwd, totalMass * catAccel);
  }

  if (airspeed > 0.2) {
    _vHat.copy(_vAirWorld).divideScalar(airspeed);
    _liftDir.crossVectors(_right, _vHat);
    if (_liftDir.lengthSq() > 1e-6) _liftDir.normalize();
    else _liftDir.copy(_up);

    _force.addScaledVector(_liftDir, qDyn * aircraft.wingArea * cl * geLiftScale);
    const extraDrag = Number.isFinite(env?.extraDragN) ? Math.max(0, env!.extraDragN!) : 0;
    _force.addScaledVector(_vHat, -(qDyn * aircraft.wingArea * cd + extraDrag));

    _sideDir.crossVectors(_vHat, _liftDir).normalize();
    _force.addScaledVector(_sideDir, -qDyn * aircraft.wingArea * aircraft.sideForceCoeff * beta);
  }

  // Normal load factor (G-force along aircraft body +Y axis) & pilot G-strain [-1..+1]
  if (state.onGround) {
    state.gForce = 1;
    state.gStrain = moveToward(state.gStrain ?? 0, 0, 2.4 * dt);
  } else {
    state.gForce = (_force.dot(_up) + weight * _up.y) / weight;
    const prevStrain = clampFinite(state.gStrain ?? 0, -1, 1, 0);
    if (state.gForce > 5.2) {
      const rate = clamp((state.gForce - 5.2) / 3.8, 0.1, 1.3) * 0.42;
      state.gStrain = clamp(prevStrain + rate * dt, -1, 1);
    } else if (state.gForce < -1.8) {
      const rate = clamp((-1.8 - state.gForce) / 2.2, 0.1, 1.3) * 0.52;
      state.gStrain = clamp(prevStrain - rate * dt, -1, 1);
    } else {
      state.gStrain = moveToward(prevStrain, 0, 0.95 * dt);
    }
  }

  // Rotational torques in local aircraft frame
  const airFactor = clamp(qDyn / aircraft.qDynRef, 0, 1);
  const hydScale = failures?.hydraulicsDegraded ? 0.52 : 1;
  const rcsHydScale = failures?.hydraulicsDegraded ? 0.65 : 1;
  const ctrlAuth = clamp(0.1 + 1.15 * airFactor, 0.1, 1.35) * hydScale;
  const rollRad = getRollRad();

  const onDeck = state.onGround && state.onCarrier && carrier !== undefined && !carrier.sunk;
  const carrierYawRate = onDeck ? getCarrierYawRateRad(carrier) : 0;
  if (onDeck) {
    getCarrierDeckVelocity(state.position.x, state.position.z, carrier, _deckVel);
  } else {
    _deckVel.set(0, 0, 0);
  }
  const refVx = _deckVel.x;
  const refVz = _deckVel.z;

  if (state.onGround) {
    const surfaceSpeed = Math.hypot(state.velocity.x - refVx, state.velocity.z - refVz);
    const pitchRad = getPitchRad();
    const aeroElevAuthority = clamp((vFwd - aircraft.groundElevSpeedStart) / aircraft.groundElevSpeedSpan, 0, 1);
    const elevAuthority = Math.max(aeroElevAuthority, vtolBlend * 0.72);
    let pitchTorque =
      effPitch * aircraft.groundPitchTorque * elevAuthority - 6.0 * (pitchRad - 0.01) - 6.5 * state.angularVel.x;
    if (pitchRad > aircraft.groundMaxPitchRad && pitchTorque > 0) {
      pitchTorque = -4.0 * (pitchRad - aircraft.groundMaxPitchRad);
    }
    if (pitchRad < -0.04 && pitchTorque < 0) pitchTorque = -8.0 * (pitchRad + 0.04);

    const rollTorque = 18.0 * rollRad - 8.5 * state.angularVel.z;
    const steerInput = clamp(effYaw + effRoll * 0.65, -1, 1);
    const steerAuthority = clamp(surfaceSpeed / 8, 0, 1.2);
    const yawTorque = -steerInput * 1.25 * steerAuthority - 6.0 * state.angularVel.y;

    _angAccel.set(pitchTorque, yawTorque, rollTorque);
  } else {
    const alphaTrim = aircraft.alphaTrimBase + state.trim * aircraft.alphaTrimSpan;
    const damp = 0.25 + 0.75 * airFactor;
    const gPitchScale =
      aircraft.maxG !== null
        ? clamp((aircraft.maxG * weight) / Math.max(1, qDyn * aircraft.wingArea * aircraft.clAlpha * 0.52), 0.14, 1)
        : 1;

    const pitchTorque =
      effPitch * aircraft.pitchAuth * gPitchScale * ctrlAuth -
      aircraft.pitchStab * (alpha - alphaTrim) * airFactor -
      aircraft.pitchDamp * state.angularVel.x * damp +
      hoverBlend * (effPitch * aircraft.vtolRcsPitchAuth * rcsHydScale - 3.6 * state.angularVel.x) -
      (pilotOut ? 0.35 * airFactor : 0);

    const wakeRoll = Number.isFinite(env?.wakeRollTorque) ? env!.wakeRollTorque! : 0;
    // Positive dihedral (+sin(rollRad)) gently restores wings toward level
    const rollTorque =
      -effRoll * aircraft.rollAuth * ctrlAuth +
      aircraft.dihedral * Math.sin(rollRad) * airFactor -
      aircraft.rollDamp * state.angularVel.z * damp +
      hoverBlend *
        (-effRoll * aircraft.vtolRcsRollAuth * rcsHydScale + 0.55 * Math.sin(rollRad) - 3.8 * state.angularVel.z) +
      (failures?.hydraulicsDegraded ? 0.085 * airFactor : 0) +
      wakeRoll * airFactor +
      (pilotOut ? 0.28 * airFactor : 0);

    const wakeInt = Number.isFinite(env?.wakeIntensity) ? Math.max(0, env!.wakeIntensity!) : 0;
    if (wakeInt > 0) {
      state.velocity.y -= wakeInt * 3.8 * dt;
    }

    const yawTorque =
      -effYaw * aircraft.yawAuth * ctrlAuth -
      aircraft.yawStab * beta * airFactor -
      aircraft.bankYawCoupling * Math.sin(rollRad) * airFactor -
      aircraft.yawDamp * state.angularVel.y * damp +
      hoverBlend * (-effYaw * aircraft.vtolRcsYawAuth * rcsHydScale - 3.4 * state.angularVel.y);

    _angAccel.set(pitchTorque, yawTorque, rollTorque);
  }

  state.angularVel.addScaledVector(_angAccel, dt);
  const angSpeed = state.angularVel.length();
  if (angSpeed > 1e-6) {
    const axis = _vHat.copy(state.angularVel).divideScalar(angSpeed);
    _dq.setFromAxisAngle(axis, angSpeed * dt);
    state.quaternion.multiply(_dq).normalize();
  }
  if (onDeck) applyCarrierDeckYaw(state, carrierYawRate, dt);

  _accel.copy(_force).divideScalar(totalMass);

  if (state.onGround) {
    let relVx = state.velocity.x - refVx;
    let relVz = state.velocity.z - refVz;
    const relSpeed = Math.hypot(relVx, relVz);

    const padBefore = !onDeck
      ? sampleElevatedHelipadAt(state.position.x, state.position.z, state.position.y, aircraft.gearHeight)
      : null;
    const onWaterNow =
      !onDeck &&
      !padBefore &&
      Boolean(aircraft.canWaterLand) &&
      getTerrainHeight(state.position.x, state.position.z) < 0;
    const onRunway = onDeck || padBefore !== null || isOnPavedSurface(state.position.x, state.position.z);
    const bellySlide = Boolean(failures?.gearJam && !onWaterNow);
    const mu = bellySlide ? 0.42 : (onRunway ? 0.022 : onWaterNow ? 0.045 : 0.09) + (effBrake ? aircraft.brakeMu : 0);
    const normalForce = Math.max(0, -_force.y);
    const wireDecel = onDeck && state.arrestingWire !== null ? 28 : 0;

    let postFrictionSpeed = 0;
    if (relSpeed > 0.01) {
      const decel = (mu * normalForce) / totalMass + wireDecel;
      const dv = Math.min(relSpeed, decel * dt);
      postFrictionSpeed = relSpeed - dv;
      const scale = postFrictionSpeed / relSpeed;
      relVx *= scale;
      relVz *= scale;
      if (onDeck && state.arrestingWire !== null && postFrictionSpeed < 1.2) {
        state.arrestingWire = null;
      }
    } else if (onDeck) {
      state.arrestingWire = null;
    }

    const breakaway = thrustMag * cosN >= mu * normalForce || state.catapultTimer > 0;
    if (!breakaway && postFrictionSpeed <= 0.01) {
      relVx = 0;
      relVz = 0;
    }

    if (onDeck && state.catapultArmed) {
      // Catapult holdback bar locks aircraft to deck until brake is released
      relVx = 0;
      relVz = 0;
    } else if (postFrictionSpeed > 0.01 || breakaway) {
      // Damp lateral tire slip in body X relative to surface
      _qInv.copy(state.quaternion).invert();
      _vLocal.set(relVx, 0, relVz).applyQuaternion(_qInv);
      _vLocal.x *= Math.exp(-12 * dt);
      _vLocal.applyQuaternion(state.quaternion);
      relVx = _vLocal.x + _accel.x * dt;
      relVz = _vLocal.z + _accel.z * dt;
    }

    if (onDeck && carrierYawRate !== 0 && (relVx !== 0 || relVz !== 0)) {
      const dH = carrierYawRate * dt;
      const cosD = Math.cos(dH);
      const sinD = Math.sin(dH);
      const rotVx = relVx * cosD - relVz * sinD;
      const rotVz = relVx * sinD + relVz * cosD;
      relVx = rotVx;
      relVz = rotVz;
    }

    const prevX = state.position.x;
    const prevY = state.position.y;
    const prevZ = state.position.z;
    state.velocity.x = refVx + relVx;
    state.velocity.z = refVz + relVz;
    const lifting = _accel.y > 0.15 || state.velocity.y > 0;
    state.velocity.y = lifting ? Math.max(0, state.velocity.y) + _accel.y * dt : 0;
    state.position.addScaledVector(state.velocity, dt);

    const stillOnDeck = onDeck && isOnCarrierDeck(state.position.x, state.position.z, carrier);
    const padAfter =
      padBefore && Math.hypot(state.position.x - padBefore.x, state.position.z - padBefore.z) <= padBefore.radiusM
        ? padBefore
        : null;
    const rolledOffPad = padBefore !== null && padAfter === null;
    let sampledTerrainY: number | undefined;
    const nextTerrainY = onDeck
      ? CARRIER_DECK_Y
      : padAfter
        ? padAfter.y
        : (sampledTerrainY = getTerrainHeight(state.position.x, state.position.z));
    const nextMinY =
      (onDeck ? CARRIER_DECK_Y : padAfter ? padAfter.y : Math.max(0, nextTerrainY)) + aircraft.gearHeight;
    _islandHitOpts.gearHeight = aircraft.gearHeight;
    const deckObstacleHit = onDeck
      ? getCarrierHitboxCollision(
          prevX,
          prevY,
          prevZ,
          state.position.x,
          state.position.y,
          state.position.z,
          carrier,
          _islandHitOpts,
        )
      : null;
    const worldHit = deckObstacleHit
      ? null
      : findWorldObstacleOrTrafficHit(prevX, prevY, prevZ, state, 1.2, 0.3, aircraft.gearHeight, env?.ambient, !onDeck);

    if (deckObstacleHit) {
      crashAircraft(state, state.position.y, 'CRASHED INTO CVN-71', false, true);
    } else if (worldHit) {
      crashAircraft(state, state.position.y, worldHit.reason);
    } else if (isUnsafeAttitude(state.quaternion)) {
      crashAircraft(state, nextMinY, onDeck ? 'CRASHED INTO CVN-71' : null, false, onDeck);
    } else if (
      (state.onCarrier && !onDeck) ||
      (onDeck && !stillOnDeck) ||
      rolledOffPad ||
      (!onDeck && state.position.y > nextMinY + 0.5) ||
      (lifting && state.position.y > nextMinY + 0.02)
    ) {
      state.onGround = false;
      state.onCarrier = false;
      state.arrestingWire = null;
      state.catapultArmed = false;
      state.catapultTimer = 0;
    } else if (!onDeck && !padAfter && nextTerrainY < 0 && !aircraft.canWaterLand) {
      crashAircraft(state, aircraft.gearHeight);
    } else if (!lifting || state.position.y < nextMinY) {
      state.position.y = nextMinY;
      state.velocity.y = 0;
    }
    syncTelemetry(state, wind, carrier, sampledTerrainY);
    return;
  } else {
    const prevX = state.position.x;
    const prevY = state.position.y;
    const prevZ = state.position.z;
    state.velocity.addScaledVector(_accel, dt);
    state.position.addScaledVector(state.velocity, dt);

    const deckMinY = CARRIER_DECK_Y + aircraft.gearHeight;
    const prevWheelY = prevY - aircraft.gearHeight;
    const activeCarrier = carrier && !carrier.sunk ? carrier : undefined;

    _islandHitOpts.gearHeight = aircraft.gearHeight;
    const islandHit = activeCarrier
      ? getCarrierHitboxCollision(
          prevX,
          prevY,
          prevZ,
          state.position.x,
          state.position.y,
          state.position.z,
          activeCarrier,
          _islandHitOpts,
        )
      : null;

    let sampledTerrainY: number | undefined;
    if (islandHit) {
      state.velocity.multiplyScalar(0.25);
      crashAircraft(state, islandHit.hitY, 'CRASHED INTO CVN-71', true);
    } else if (
      activeCarrier &&
      prevWheelY >= CARRIER_DECK_Y - 0.35 &&
      state.position.y <= deckMinY &&
      isOnCarrierDeck(state.position.x, state.position.z, activeCarrier)
    ) {
      resolveSurfaceTouchdown(
        state,
        aircraft,
        deckMinY,
        failures,
        true,
        false,
        aircraft.maxSafeDescentMps + 2.0,
        failures?.gearJam ? 'GEAR-UP CRASH ON CVN-71' : 'CRASHED INTO CVN-71',
        activeCarrier,
      );
    } else {
      _shipHitOpts.gearHeight = aircraft.gearHeight;
      _shipHitOpts.deckTopMaxY =
        prevWheelY < CARRIER_DECK_Y - 0.35 ? CARRIER_DECK_Y + aircraft.gearHeight - 0.35 : CARRIER_DECK_Y;
      const shipHit = activeCarrier
        ? getCarrierHitboxCollision(
            prevX,
            prevY,
            prevZ,
            state.position.x,
            state.position.y,
            state.position.z,
            activeCarrier,
            _shipHitOpts,
          )
        : null;

      if (shipHit) {
        state.velocity.multiplyScalar(0.25);
        crashAircraft(state, shipHit.hitY, 'CRASHED INTO CVN-71', true);
      } else {
        const worldHit = findWorldObstacleOrTrafficHit(
          prevX,
          prevY,
          prevZ,
          state,
          1.35,
          0.35,
          aircraft.gearHeight,
          env?.ambient,
          true,
        );
        if (worldHit) {
          crashAircraft(state, worldHit.hitY, worldHit.reason);
        } else {
          const helipad = sampleElevatedHelipadAt(state.position.x, state.position.z, prevY, aircraft.gearHeight);
          if (helipad && prevWheelY >= helipad.y - 0.45 && state.position.y <= helipad.y + aircraft.gearHeight) {
            resolveSurfaceTouchdown(
              state,
              aircraft,
              helipad.y + aircraft.gearHeight,
              failures,
              true,
              false,
              aircraft.maxSafeDescentMps + 1.5,
              failures?.gearJam ? 'GEAR-UP CRASH ON HELIPAD' : helipad.crashReason,
              undefined,
              false,
              helipad,
            );
          } else {
            const nextTerrainY = getTerrainHeight(state.position.x, state.position.z);
            const nextAlpineWaterY = sampleAlpineWater(state.position.x, state.position.z);
            sampledTerrainY = nextTerrainY;
            const nextGroundY =
              nextAlpineWaterY !== null ? Math.max(0, nextTerrainY, nextAlpineWaterY) : Math.max(0, nextTerrainY);
            const nextMinY = nextGroundY + aircraft.gearHeight;

            if (state.position.y <= nextMinY) {
              const onWaterTouch = nextTerrainY < 0 || (nextAlpineWaterY !== null && nextAlpineWaterY >= nextTerrainY);
              const canFloatWater = onWaterTouch && Boolean(aircraft.canWaterLand);
              const onPavedRunway = !onWaterTouch && isOnPavedSurface(state.position.x, state.position.z);
              resolveSurfaceTouchdown(
                state,
                aircraft,
                nextMinY,
                failures,
                onPavedRunway,
                onWaterTouch && !canFloatWater,
                canFloatWater ? aircraft.maxSafeDescentMps + 1.0 : aircraft.maxSafeDescentMps,
                failures?.gearJam && !onWaterTouch ? 'GEAR-UP CRASH LANDING' : null,
                undefined,
                onWaterTouch,
              );
            }
          }
        }
      }
    }
    syncTelemetry(state, wind, carrier, sampledTerrainY);
  }
}
