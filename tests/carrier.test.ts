import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { getAircraftDef } from '../src/aircraft';
import {
  CARRIER_DECK_Y,
  CARRIER_ID,
  carrierToAirfieldDef,
  computeMeatballOffset,
  createCarrierState,
  detectCarrierWire,
  getCarrierLocalCoords,
  isOnCarrierDeck,
  stepCarrier,
} from '../src/carrier';
import { createInitialState, stepPhysics } from '../src/physics';
import { getTerrainHeight } from '../src/terrain';
import { createInitialTargets } from '../src/weapons';

describe('CVN-71 moving aircraft carrier', () => {
  test('cruises deep open water clear of islands and naval barges across full orbit', () => {
    const carrier = createCarrierState();
    const barges = createInitialTargets().filter((t) => t.kind === 'barge');

    for (let i = 0; i < 200; i++) {
      stepCarrier(carrier, 1.0);
      expect(getTerrainHeight(carrier.position.x, carrier.position.z)).toBeLessThan(-5);
      for (const b of barges) {
        const dist = Math.hypot(carrier.position.x - b.centerX, carrier.position.z - b.centerZ);
        expect(dist).toBeGreaterThan(280);
      }
    }
  });

  test('catches arresting Wire 3, arrests aircraft cleanly to deck velocity, and detects bolters', () => {
    const carrier = createCarrierState();
    const jetDef = getAircraftDef('jet');

    // Align jet just above Wire 3 (-58m along deck) descending gently along carrier heading
    const sinH = Math.sin(carrier.headingRad);
    const cosH = Math.cos(carrier.headingRad);
    const jet = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    jet.onGround = false;
    jet.onCarrier = false;
    jet.position.set(
      carrier.position.x + -62 * sinH,
      CARRIER_DECK_Y + jetDef.gearHeight + 0.04,
      carrier.position.z - -62 * cosH,
    );
    jet.velocity.set(sinH * 65, -3.5, -cosH * 65);

    const idleInput = { pitch: 0, roll: 0, yaw: 0, throttle: 0.0, flaps: 0, brake: false, trim: 0 };
    for (let i = 0; i < 10 && !jet.onGround; i++) {
      stepPhysics(jet, idleInput, 1 / 60, { carrier });
    }

    expect(jet.onGround).toBe(true);
    expect(jet.onCarrier).toBe(true);
    expect(jet.crashed).toBe(false);
    expect(jet.arrestingWire).toBe(3);
    expect(jet.lastTouchdown?.airfieldId).toBe(CARRIER_ID);
    expect(jet.lastTouchdown?.grade).toBe('WIRE 3');
    expect(jet.lastTouchdown?.score).toBeGreaterThanOrEqual(85);

    // Step 3 seconds — arresting cable brings relative speed to ~0 without sliding off deck
    for (let i = 0; i < 360; i++) {
      stepCarrier(carrier, 1 / 120);
      stepPhysics(jet, idleInput, 1 / 120, { carrier });
    }
    expect(jet.onCarrier).toBe(true);
    expect(jet.arrestingWire).toBeNull();
    const relSpd = Math.hypot(jet.velocity.x - carrier.velocity.x, jet.velocity.z - carrier.velocity.z);
    expect(relSpd).toBeLessThan(2);

    // Touchdown forward of Wire 4 reports BOLTER
    expect(detectCarrierWire(-10)).toBeNull();
    const bolterJet = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    bolterJet.onGround = false;
    bolterJet.position.set(
      carrier.position.x + 10 * sinH,
      CARRIER_DECK_Y + jetDef.gearHeight + 0.04,
      carrier.position.z - 10 * cosH,
    );
    bolterJet.velocity.set(sinH * 65, -3.5, -cosH * 65);
    for (let i = 0; i < 10 && !bolterJet.onGround; i++) {
      stepPhysics(bolterJet, idleInput, 1 / 60, { carrier });
    }
    expect(bolterJet.lastTouchdown?.grade).toBe('BOLTER');
  });

  test('advects parked aircraft with deck and catapult launches cleanly off bow', () => {
    const carrier = createCarrierState();
    const jetDef = getAircraftDef('jet');
    const jet = createInitialState(carrierToAirfieldDef(carrier), jetDef);
    jet.position.y = CARRIER_DECK_Y + jetDef.gearHeight;
    jet.velocity.copy(carrier.velocity);
    jet.onCarrier = true;

    const startPos = jet.position.clone();
    const parkedInput = { pitch: 0, roll: 0, yaw: 0, throttle: 0, flaps: 0, brake: true, trim: 0 };
    for (let i = 0; i < 120; i++) {
      stepCarrier(carrier, 1 / 120);
      stepPhysics(jet, parkedInput, 1 / 120, { carrier });
    }
    expect(jet.onCarrier).toBe(true);
    expect(jet.position.distanceTo(startPos)).toBeGreaterThan(4);
    expect(isOnCarrierDeck(jet.position.x, jet.position.z, carrier)).toBe(true);

    // Arm catapult (full throttle + brake held)
    const armInput = { pitch: 0, roll: 0, yaw: 0, throttle: 1, flaps: 1, brake: true, trim: 0 };
    stepCarrier(carrier, 1 / 120);
    stepPhysics(jet, armInput, 1 / 120, { carrier });
    expect(jet.catapultArmed).toBe(true);

    // Release brake -> catapult fires and accelerates jet cleanly off bow
    const launchInput = { pitch: 0.2, roll: 0, yaw: 0, throttle: 1, flaps: 1, brake: false, trim: 0 };
    for (let i = 0; i < 360; i++) {
      stepCarrier(carrier, 1 / 120);
      stepPhysics(jet, launchInput, 1 / 120, { carrier });
    }
    expect(jet.crashed).toBe(false);
    expect(jet.onGround).toBe(false);
    expect(jet.airspeedKnots).toBeGreaterThan(150);
  });

  test('computes Fresnel optical meatball glideslope error cleanly', () => {
    const carrier = createCarrierState();
    const sinH = Math.sin(carrier.headingRad);
    const cosH = Math.cos(carrier.headingRad);
    const gearH = getAircraftDef('jet').gearHeight;

    // 1000m astern of Wire 3 (-58m) -> along = -1058m
    const distAstern = 1000;
    const along = -58 - distAstern;
    const bx = carrier.position.x + along * sinH;
    const bz = carrier.position.z - along * cosH;

    // Exact 3.5 deg glideslope
    const idealAlt = CARRIER_DECK_Y + gearH + Math.tan((3.5 * Math.PI) / 180) * distAstern;
    const onSlope = computeMeatballOffset(bx, idealAlt, bz, gearH, carrier);
    expect(onSlope.visible).toBe(true);
    expect(Math.abs(onSlope.errorNorm)).toBeLessThan(0.05);

    const tooHigh = computeMeatballOffset(bx, idealAlt + 40, bz, gearH, carrier);
    expect(tooHigh.errorNorm).toBeGreaterThan(0.8);

    const tooLow = computeMeatballOffset(bx, idealAlt - 30, bz, gearH, carrier);
    expect(tooLow.errorNorm).toBeLessThan(-0.7);

    // Verify local coord roundtrip
    const local = getCarrierLocalCoords(bx, bz, carrier);
    expect(local.along).toBeCloseTo(along, 1);
    expect(local.lateral).toBeCloseTo(0, 1);
  });
});
