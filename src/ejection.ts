import { Quaternion, Vector3 } from 'three';
import { getAircraftDef } from './aircraft';
import {
  CARRIER_DECK_Y,
  getCarrierDeckVelocity,
  getCarrierYawRateRad,
  isOnCarrierDeck,
  type CarrierState,
} from './carrier';
import { clamp, DEG2RAD, GRAVITY, M_TO_FEET, MPS_TO_FPM, wrapAngleRad } from './math';
import { sampleElevatedHelipadAt } from './civilization';
import type { FlightState } from './physics';
import { AIRFIELDS, findRunwayAt, getTerrainHeight, getTowerPosition } from './terrain';
import type { TargetEntity } from './weapons';

type EjectionPhase = 'none' | 'canopy' | 'rocket' | 'chute' | 'landed';
export type ChuteLandingSurface = 'runway' | 'carrier' | 'frigate' | 'land' | 'water';

const FRIGATE_DECK_Y = 4.7;
const TOWER_POS = getTowerPosition(AIRFIELDS[0]);

const EJECT_ARM_WINDOW_MS = 1500;
const CANOPY_STAGE_SEC = 0.18;
const ROCKET_STAGE_SEC = 1.05;
const EJECT_EARLY_DEPLOY_SEC = 0.35;
const CHUTE_INFLATE_SEC = 0.45;
const CHUTE_TURN_RATE_RAD = 1.55;

const _up = new Vector3(0, 1, 0);
const _localVec = new Vector3();
const _spinAxis = new Vector3();
const _dq = new Quaternion();

export interface EjectionEvent {
  readonly type:
    | 'armed'
    | 'canopy-jettison'
    | 'rocket-ignite'
    | 'chute-deploy'
    | 'pilot-landed'
    | 'aircraft-impact';
  readonly position: Vector3;
  readonly surface?: ChuteLandingSurface;
  readonly isWater?: boolean;
}

export interface EjectionState {
  phase: EjectionPhase;
  armUntilMs: number;
  timerSec: number;
  pilotPos: Vector3;
  pilotVel: Vector3;
  pilotYawRad: number;
  pilotPitchRad: number;
  pilotRollRad: number;
  chuteDeployFrac: number;
  canopyActive: boolean;
  canopyPos: Vector3;
  canopyVel: Vector3;
  canopyQuat: Quaternion;
  canopySpin: Vector3;
  seatActive: boolean;
  seatPos: Vector3;
  seatVel: Vector3;
  seatQuat: Quaternion;
  readonly rocketThrustDir: Vector3;
  onCarrier: boolean;
  landedFrigateId: string | null;
  landedSurface: ChuteLandingSurface | null;
  aircraftImpacted: boolean;
}

interface EjectionTelemetry {
  readonly aglFeet: number;
  readonly fpm: number;
}

export function createEjectionState(): EjectionState {
  return {
    phase: 'none',
    armUntilMs: 0,
    timerSec: 0,
    pilotPos: new Vector3(),
    pilotVel: new Vector3(),
    pilotYawRad: 0,
    pilotPitchRad: 0,
    pilotRollRad: 0,
    chuteDeployFrac: 0,
    canopyActive: false,
    canopyPos: new Vector3(),
    canopyVel: new Vector3(),
    canopyQuat: new Quaternion(),
    canopySpin: new Vector3(),
    seatActive: false,
    seatPos: new Vector3(),
    seatVel: new Vector3(),
    seatQuat: new Quaternion(),
    rocketThrustDir: new Vector3(0, 1, 0),
    onCarrier: false,
    landedFrigateId: null,
    landedSurface: null,
    aircraftImpacted: false,
  };
}

export function resetEjection(eject: EjectionState): void {
  eject.phase = 'none';
  eject.armUntilMs = 0;
  eject.timerSec = 0;
  eject.pilotPos.set(0, 0, 0);
  eject.pilotVel.set(0, 0, 0);
  eject.pilotYawRad = 0;
  eject.pilotPitchRad = 0;
  eject.pilotRollRad = 0;
  eject.chuteDeployFrac = 0;
  eject.canopyActive = false;
  eject.seatActive = false;
  eject.rocketThrustDir.set(0, 1, 0);
  eject.onCarrier = false;
  eject.landedFrigateId = null;
  eject.landedSurface = null;
  eject.aircraftImpacted = false;
}

export function isEjectionArmed(eject: EjectionState, nowMs: number): boolean {
  return eject.phase === 'none' && eject.armUntilMs > 0 && nowMs < eject.armUntilMs;
}

export function armOrTriggerEject(
  eject: EjectionState,
  state: FlightState,
  nowMs: number,
  forceImmediate = false,
  outEvents?: EjectionEvent[],
): 'none' | 'armed' | 'ejected' {
  if (eject.phase !== 'none' || state.crashed || state.pilotless) return 'none';

  if (!forceImmediate && !isEjectionArmed(eject, nowMs)) {
    eject.armUntilMs = nowMs + EJECT_ARM_WINDOW_MS;
    outEvents?.push({ type: 'armed', position: state.position.clone() });
    return 'armed';
  }

  const acDef = getAircraftDef(state.aircraftId);
  const [ex, ey, ez] = acDef.cockpitEye;

  eject.phase = 'canopy';
  eject.armUntilMs = 0;
  eject.timerSec = 0;
  eject.chuteDeployFrac = 0;
  eject.onCarrier = false;
  eject.landedFrigateId = null;
  eject.landedSurface = null;
  eject.aircraftImpacted = false;

  eject.pilotPos.set(ex, ey, ez).applyQuaternion(state.quaternion).add(state.position);
  eject.pilotVel.copy(state.velocity);
  eject.pilotYawRad = state.headingDeg * DEG2RAD;
  eject.pilotPitchRad = 0;
  eject.pilotRollRad = 0;

  // Jettison canopy upward and aft away from the cockpit
  eject.canopyActive = true;
  eject.canopyPos.copy(eject.pilotPos);
  _localVec.set(0, 0.35, 0).applyQuaternion(state.quaternion);
  eject.canopyPos.add(_localVec);

  _localVec.set(0, 10.5, 8.0).applyQuaternion(state.quaternion);
  eject.canopyVel.copy(state.velocity).add(_localVec);
  eject.canopyQuat.copy(state.quaternion);
  eject.canopySpin.set(-5.2, 1.4, 2.6);

  eject.seatActive = false;
  state.pilotless = true;

  outEvents?.push({ type: 'canopy-jettison', position: eject.canopyPos.clone() });
  return 'ejected';
}

export function deployChuteEarly(eject: EjectionState, outEvents?: EjectionEvent[]): boolean {
  if (eject.phase !== 'rocket' || eject.timerSec < EJECT_EARLY_DEPLOY_SEC) return false;
  transitionToChute(eject, outEvents);
  return true;
}

function transitionToChute(eject: EjectionState, outEvents?: EjectionEvent[]): void {
  eject.phase = 'chute';
  eject.chuteDeployFrac = 0;
  eject.seatActive = true;
  eject.seatPos.copy(eject.pilotPos);
  eject.seatVel.copy(eject.pilotVel);
  eject.seatVel.y -= 3.5;
  eject.seatQuat.setFromAxisAngle(_up, -eject.pilotYawRad);
  outEvents?.push({ type: 'chute-deploy', position: eject.pilotPos.clone() });
}

function stepDebrisBody(
  pos: Vector3,
  vel: Vector3,
  quat: Quaternion,
  spin: Vector3,
  dragRate: number,
  dt: number,
  carrier?: CarrierState,
): boolean {
  vel.y -= GRAVITY * dt;
  vel.multiplyScalar(Math.exp(-dragRate * dt));
  pos.addScaledVector(vel, dt);

  const spinMag = spin.length();
  if (spinMag > 1e-4) {
    _spinAxis.copy(spin).divideScalar(spinMag);
    _dq.setFromAxisAngle(_spinAxis, spinMag * dt);
    quat.multiply(_dq).normalize();
  }

  const deckY = carrier && isOnCarrierDeck(pos.x, pos.z, carrier) ? CARRIER_DECK_Y : -Infinity;
  const pad = sampleElevatedHelipadAt(pos.x, pos.z, pos.y);
  const surfaceY = Math.max(0, getTerrainHeight(pos.x, pos.z), deckY, pad ? pad.y : -Infinity);
  return pos.y > surfaceY + 0.15;
}

function findAliveFrigateAt(
  x: number,
  z: number,
  targets?: readonly TargetEntity[],
): TargetEntity | null {
  if (!targets) return null;
  for (const t of targets) {
    if (t.kind === 'frigate' && t.alive && Math.hypot(x - t.position.x, z - t.position.z) <= 26) {
      return t;
    }
  }
  return null;
}

function getPilotSurfaceInfo(
  x: number,
  y: number,
  z: number,
  carrier?: CarrierState,
  targets?: readonly TargetEntity[],
): { overCarrier: boolean; frigate: TargetEntity | null; onHelipad: boolean; terrainY: number; groundY: number } {
  const overCarrier = carrier !== undefined && y >= CARRIER_DECK_Y - 1.0 && isOnCarrierDeck(x, z, carrier);
  const rawFrigate = overCarrier ? null : findAliveFrigateAt(x, z, targets);
  const frigate = rawFrigate && y >= FRIGATE_DECK_Y - 1.0 ? rawFrigate : null;
  const pad = overCarrier || frigate ? null : sampleElevatedHelipadAt(x, z, y);
  const terrainY = getTerrainHeight(x, z);
  const towerRoofY = TOWER_POS[1] - 0.2;
  const onTowerRoof = y >= towerRoofY - 1.0 && Math.abs(x - TOWER_POS[0]) <= 6.2 && Math.abs(z - TOWER_POS[2]) <= 6.2;
  const roofY = onTowerRoof ? towerRoofY : 0;
  const groundY = overCarrier
    ? Math.max(CARRIER_DECK_Y, terrainY)
    : frigate
      ? Math.max(FRIGATE_DECK_Y, terrainY)
      : Math.max(0, terrainY, roofY, pad ? pad.y : 0);
  return { overCarrier, frigate, onHelipad: pad !== null, terrainY, groundY };
}

export function stepEjection(
  eject: EjectionState,
  state: FlightState,
  keys: ReadonlySet<string>,
  dt: number,
  env?: { wind?: Vector3; carrier?: CarrierState; targets?: readonly TargetEntity[] },
  outEvents?: EjectionEvent[],
): void {
  if (eject.phase === 'none' || !Number.isFinite(dt) || dt <= 0) return;

  const carrier = env?.carrier;
  const wind = env?.wind;
  const targets = env?.targets;

  if (state.crashed && !eject.aircraftImpacted) {
    eject.aircraftImpacted = true;
    const terrainY = getTerrainHeight(state.position.x, state.position.z);
    const onDeck =
      state.onCarrier ||
      (carrier !== undefined &&
        isOnCarrierDeck(state.position.x, state.position.z, carrier) &&
        state.position.y >= CARRIER_DECK_Y - 1);
    const isWater = state.onGround && terrainY <= 0 && !onDeck;
    outEvents?.push({
      type: 'aircraft-impact',
      position: state.position.clone(),
      isWater,
    });
  }

  if (eject.canopyActive) {
    eject.canopyActive = stepDebrisBody(
      eject.canopyPos,
      eject.canopyVel,
      eject.canopyQuat,
      eject.canopySpin,
      0.55,
      dt,
      carrier,
    );
  }
  if (eject.seatActive) {
    _localVec.set(2.4, 0.8, -1.5);
    eject.seatActive = stepDebrisBody(
      eject.seatPos,
      eject.seatVel,
      eject.seatQuat,
      _localVec,
      0.32,
      dt,
      carrier,
    );
  }

  eject.timerSec += dt;

  if (eject.phase === 'canopy') {
    const acDef = getAircraftDef(state.aircraftId);
    const [ex, ey, ez] = acDef.cockpitEye;
    eject.pilotPos.set(ex, ey, ez).applyQuaternion(state.quaternion).add(state.position);
    eject.pilotVel.copy(state.velocity);
    eject.pilotYawRad = state.headingDeg * DEG2RAD;
    if (eject.timerSec >= CANOPY_STAGE_SEC) {
      eject.phase = 'rocket';
      _localVec.set(0, 14, 0).applyQuaternion(state.quaternion);
      eject.pilotVel.add(_localVec);
      // Latch rocket thrust direction at separation so tumbling airframe cannot steer detached seat
      _localVec.set(0, 1, 0).applyQuaternion(state.quaternion);
      eject.rocketThrustDir.set(_localVec.x * 0.55, Math.max(0.45, _localVec.y * 0.55 + 0.45), _localVec.z * 0.55);
      if (eject.rocketThrustDir.lengthSq() > 1e-4) eject.rocketThrustDir.normalize();
      else eject.rocketThrustDir.set(0, 1, 0);
      outEvents?.push({ type: 'rocket-ignite', position: eject.pilotPos.clone() });
    }
    return;
  }

  if (eject.phase === 'rocket') {
    eject.pilotVel.addScaledVector(eject.rocketThrustDir, 112 * dt);
    eject.pilotVel.y -= GRAVITY * dt;
    eject.pilotVel.multiplyScalar(Math.exp(-0.75 * dt));
    eject.pilotPos.addScaledVector(eject.pilotVel, dt);
    const floorY = getPilotSurfaceInfo(eject.pilotPos.x, eject.pilotPos.y, eject.pilotPos.z, carrier, targets).groundY + 0.9;
    if (eject.pilotPos.y < floorY) {
      eject.pilotPos.y = floorY;
      eject.pilotVel.y = Math.max(0, eject.pilotVel.y);
    }
    eject.pilotPitchRad = clamp(eject.pilotVel.y * 0.015, -0.35, 0.45);

    if (eject.timerSec >= ROCKET_STAGE_SEC) {
      transitionToChute(eject, outEvents);
    }
    return;
  }

  if (eject.phase === 'chute') {
    eject.chuteDeployFrac = clamp(eject.chuteDeployFrac + dt / CHUTE_INFLATE_SEC, 0, 1);

    const turnCmd =
      (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
      (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const flareHeld = keys.has('KeyS') || keys.has('ArrowDown');
    const diveHeld = keys.has('KeyW') || keys.has('ArrowUp');

    eject.pilotYawRad = wrapAngleRad(eject.pilotYawRad + turnCmd * CHUTE_TURN_RATE_RAD * dt);

    const targetRoll = turnCmd * (22 * DEG2RAD);
    const targetPitch = diveHeld ? -14 * DEG2RAD : flareHeld ? 12 * DEG2RAD : 0;
    const attAlpha = 1 - Math.exp(-6 * dt);
    eject.pilotRollRad += (targetRoll - eject.pilotRollRad) * attAlpha;
    eject.pilotPitchRad += (targetPitch - eject.pilotPitchRad) * attAlpha;

    const glideSpeed = diveHeld ? 13.5 : flareHeld ? 4.2 : 9.0;
    const sinkRate = diveHeld ? 6.4 : flareHeld ? 2.0 : 4.2;

    const fwdX = Math.sin(eject.pilotYawRad);
    const fwdZ = -Math.cos(eject.pilotYawRad);
    const wx = wind?.x ?? 0;
    const wy = wind?.y ?? 0;
    const wz = wind?.z ?? 0;

    const velAlpha = 1 - Math.exp(-(1.2 + 2.8 * eject.chuteDeployFrac) * dt);
    eject.pilotVel.x += (fwdX * glideSpeed + wx - eject.pilotVel.x) * velAlpha;
    eject.pilotVel.z += (fwdZ * glideSpeed + wz - eject.pilotVel.z) * velAlpha;
    eject.pilotVel.y += (-sinkRate + wy - eject.pilotVel.y) * velAlpha;
    eject.pilotPos.addScaledVector(eject.pilotVel, dt);

    const { overCarrier, frigate, onHelipad, terrainY, groundY } = getPilotSurfaceInfo(
      eject.pilotPos.x,
      eject.pilotPos.y,
      eject.pilotPos.z,
      carrier,
      targets,
    );

    if (eject.pilotPos.y <= groundY + 0.9) {
      eject.pilotPos.y = groundY + 0.9;
      eject.phase = 'landed';
      eject.pilotPitchRad = 0;
      eject.pilotRollRad = 0;

      let surface: ChuteLandingSurface;
      if (overCarrier && carrier) {
        surface = 'carrier';
        eject.onCarrier = true;
        eject.landedFrigateId = null;
        getCarrierDeckVelocity(eject.pilotPos.x, eject.pilotPos.z, carrier, eject.pilotVel);
      } else if (frigate) {
        surface = 'frigate';
        eject.onCarrier = false;
        eject.landedFrigateId = frigate.id;
        eject.pilotVel.copy(frigate.velocity);
      } else if (terrainY <= 0 && !onHelipad) {
        surface = 'water';
        eject.onCarrier = false;
        eject.landedFrigateId = null;
        eject.pilotVel.set(0, 0, 0);
      } else if (findRunwayAt(eject.pilotPos.x, eject.pilotPos.z) !== null) {
        surface = 'runway';
        eject.onCarrier = false;
        eject.landedFrigateId = null;
        eject.pilotVel.set(0, 0, 0);
      } else {
        surface = 'land';
        eject.onCarrier = false;
        eject.landedFrigateId = null;
        eject.pilotVel.set(0, 0, 0);
      }

      eject.landedSurface = surface;
      outEvents?.push({
        type: 'pilot-landed',
        position: eject.pilotPos.clone(),
        surface,
        isWater: surface === 'water',
      });
    }
    return;
  }

  // Landed state: stay deck-locked (translate + rotate) if riding CVN-71 or a frigate
  if (eject.phase === 'landed' && eject.onCarrier && carrier) {
    if (carrier.sunk) {
      eject.onCarrier = false;
      eject.landedSurface = 'water';
      eject.pilotPos.y = 0.9;
      eject.pilotVel.set(0, 0, 0);
    } else {
      getCarrierDeckVelocity(eject.pilotPos.x, eject.pilotPos.z, carrier, eject.pilotVel);
      eject.pilotPos.addScaledVector(eject.pilotVel, dt);
      eject.pilotYawRad = wrapAngleRad(eject.pilotYawRad + getCarrierYawRateRad(carrier) * dt);
    }
  } else if (eject.phase === 'landed' && eject.landedFrigateId) {
    const frigate = targets?.find((t) => t.id === eject.landedFrigateId && t.alive);
    if (!frigate) {
      eject.landedFrigateId = null;
      eject.landedSurface = 'water';
      eject.pilotPos.y = 0.9;
      eject.pilotVel.set(0, 0, 0);
    } else {
      eject.pilotVel.copy(frigate.velocity);
      eject.pilotPos.addScaledVector(frigate.velocity, dt);
    }
  }
}

export function getEjectionTelemetry(
  eject: EjectionState,
  carrier?: CarrierState,
  targets?: readonly TargetEntity[],
): EjectionTelemetry {
  const { groundY } = getPilotSurfaceInfo(eject.pilotPos.x, eject.pilotPos.y, eject.pilotPos.z, carrier, targets);
  const surfaceY = eject.onCarrier ? CARRIER_DECK_Y : groundY;
  const aglMeters = Math.max(0, eject.pilotPos.y - 0.9 - surfaceY);
  const fpm = Math.round(eject.pilotVel.y * MPS_TO_FPM);
  return {
    aglFeet: aglMeters * M_TO_FEET,
    fpm,
  };
}
