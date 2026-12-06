import { Vector3 } from 'three';
import { clamp, RAD2DEG } from './math';
import type { AirfieldDef } from './terrain';

export const CARRIER_ID = 'CVN';
export const CARRIER_LENGTH = 260;
export const CARRIER_WIDTH = 48;
export const CARRIER_DECK_Y = 18;
export const CARRIER_WIRES_ALONG = [-86, -72, -58, -44] as const;

export interface CarrierState {
  readonly position: Vector3; // Hull waterline center (y = 0)
  readonly velocity: Vector3; // Deck world velocity (m/s)
  headingRad: number; // 0 = North (-Z), pi/2 = East (+X)
  headingDeg: number;
  phase: number;
  radarAngle: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly angularSpeed: number;
}

export interface MeatballView {
  readonly visible: boolean;
  readonly errorNorm: number; // -1 (low/red) .. 0 (on 3.5 deg slope) .. +1 (high)
}

function syncCarrierKinematics(c: CarrierState): void {
  const cosP = Math.cos(c.phase);
  const sinP = Math.sin(c.phase);
  const x = c.centerX + c.radiusX * cosP;
  const z = c.centerZ + c.radiusZ * sinP;
  const vx = -c.radiusX * c.angularSpeed * sinP;
  const vz = c.radiusZ * c.angularSpeed * cosP;

  c.position.set(x, 0, z);
  c.velocity.set(vx, 0, vz);
  c.headingRad = Math.atan2(vx, -vz);
  let deg = c.headingRad * RAD2DEG;
  if (deg < 0) deg += 360;
  c.headingDeg = deg;
}

/** Creates the steaming CVN-71 aircraft carrier cruising deep water in North Valley Bay. */
export function createCarrierState(): CarrierState {
  const c: CarrierState = {
    position: new Vector3(),
    velocity: new Vector3(),
    headingRad: 0,
    headingDeg: 0,
    phase: 0.4,
    radarAngle: 0,
    centerX: 0,
    centerZ: -2500,
    radiusX: 240,
    radiusZ: 170,
    angularSpeed: 0.032,
  };
  syncCarrierKinematics(c);
  return c;
}

export function resetCarrier(carrier: CarrierState): void {
  carrier.phase = 0.4;
  carrier.radarAngle = 0;
  syncCarrierKinematics(carrier);
}

export function stepCarrier(carrier: CarrierState, dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  carrier.phase += carrier.angularSpeed * dt;
  carrier.radarAngle += 1.8 * dt;
  syncCarrierKinematics(carrier);
}

export function setCarrierPhase(carrier: CarrierState, phase: number): void {
  carrier.phase = phase;
  syncCarrierKinematics(carrier);
}

/** Projects world (x, z) into deck coordinates (+along toward bow, +lateral starboard). */
export function getCarrierLocalCoords(
  x: number,
  z: number,
  carrier: CarrierState,
): { along: number; lateral: number } {
  const sinH = Math.sin(carrier.headingRad);
  const cosH = Math.cos(carrier.headingRad);
  const dx = x - carrier.position.x;
  const dz = z - carrier.position.z;
  return {
    along: dx * sinH - dz * cosH,
    lateral: dx * cosH + dz * sinH,
  };
}

export function isOnCarrierDeck(x: number, z: number, carrier: CarrierState): boolean {
  const { along, lateral } = getCarrierLocalCoords(x, z, carrier);
  return Math.abs(along) <= CARRIER_LENGTH / 2 && Math.abs(lateral) <= CARRIER_WIDTH / 2;
}

/** Returns caught arresting wire 1..4 for a deck touchdown along-coordinate, or null. */
export function detectCarrierWire(along: number): 1 | 2 | 3 | 4 | null {
  if (along < -96 || along > -34) return null;
  let bestWire: 1 | 2 | 3 | 4 = 3;
  let bestDist = Infinity;
  for (let i = 0; i < CARRIER_WIRES_ALONG.length; i++) {
    const d = Math.abs(along - CARRIER_WIRES_ALONG[i]);
    if (d < bestDist) {
      bestDist = d;
      bestWire = (i + 1) as 1 | 2 | 3 | 4;
    }
  }
  return bestWire;
}

/** Computes Fresnel Lens ("Meatball") optical glideslope error for stern approaches. */
export function computeMeatballOffset(
  acX: number,
  acY: number,
  acZ: number,
  gearHeight: number,
  carrier: CarrierState,
): MeatballView {
  const { along, lateral } = getCarrierLocalCoords(acX, acZ, carrier);
  const distBehindAim = -58 - along; // Aiming at Wire 3 (-58m)
  if (distBehindAim < 10 || distBehindAim > 3600 || Math.abs(lateral) > 950) {
    return { visible: false, errorNorm: 0 };
  }
  const heightAboveDeck = Math.max(0, acY - gearHeight - CARRIER_DECK_Y);
  const slopeDeg = Math.atan2(heightAboveDeck, distBehindAim) * RAD2DEG;
  const errorNorm = clamp((slopeDeg - 3.5) / 1.5, -1, 1);
  return { visible: true, errorNorm };
}

/** Projects moving carrier state into an AirfieldDef for unified ILS, HUD, and waypoint navigation. */
export function carrierToAirfieldDef(carrier: CarrierState): AirfieldDef {
  return {
    id: CARRIER_ID,
    name: 'CVN-71 Carrier',
    cx: carrier.position.x,
    cz: carrier.position.z,
    width: CARRIER_WIDTH,
    length: CARRIER_LENGTH,
    elevation: CARRIER_DECK_Y,
    headingDeg: carrier.headingDeg,
    startAlong: -10,
    hasTower: false,
  };
}
