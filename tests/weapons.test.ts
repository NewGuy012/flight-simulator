import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { createInitialState } from '../src/physics';
import { AIRFIELDS, getTerrainHeight } from '../src/terrain';
import {
  createWeaponState,
  fireMissile,
  getLockedTarget,
  MISSILE_COOLDOWN_SEC,
  rearmWeapons,
  resetWeapons,
  stepWeapons,
  type WeaponEvent,
} from '../src/weapons';

const DT = 1 / 120;
const [VLY] = AIRFIELDS;

function airborneJet(x = 0, y = 800, z = 0, vz = -240) {
  const state = createInitialState(VLY, 'jet');
  state.onGround = false;
  state.position.set(x, y, z);
  state.velocity.set(0, 0, vz);
  return state;
}

describe('F-16 weapons & missile system', () => {
  test('propeller aircraft carries no missiles and ignores fire requests', () => {
    const prop = createInitialState(VLY, 'prop');
    const weapons = createWeaponState('prop');
    expect(weapons.maxAmmo).toBe(0);
    expect(weapons.ammoRemaining).toBe(0);

    const events: WeaponEvent[] = [];
    expect(fireMissile(weapons, prop, events)).toBeNull();
    expect(events.length).toBe(0);
  });

  test('F-16 fires 6 hardpoint missiles with cooldown, tracks empty rails, and rearms cleanly', () => {
    const jet = airborneJet();
    const weapons = createWeaponState('jet');
    expect(weapons.maxAmmo).toBe(6);
    expect(weapons.ammoRemaining).toBe(6);

    const events: WeaponEvent[] = [];
    const first = fireMissile(weapons, jet, events);
    expect(first).not.toBeNull();
    expect(first!.stationIndex).toBe(0);
    expect(weapons.ammoMask[0]).toBe(false);
    expect(weapons.ammoRemaining).toBe(5);
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('launch');

    // Cooldown prevents instant double-fire
    expect(fireMissile(weapons, jet, events)).toBeNull();

    for (let station = 1; station < 6; station++) {
      stepWeapons(weapons, jet, MISSILE_COOLDOWN_SEC + 0.02);
      const next = fireMissile(weapons, jet, events);
      expect(next).not.toBeNull();
      expect(next!.stationIndex).toBe(station);
      expect(weapons.ammoMask[station]).toBe(false);
    }

    expect(weapons.ammoRemaining).toBe(0);
    stepWeapons(weapons, jet, MISSILE_COOLDOWN_SEC + 0.05);
    expect(fireMissile(weapons, jet, events)).toBeNull();

    rearmWeapons(weapons, 'jet');
    expect(weapons.ammoRemaining).toBe(6);
    expect(weapons.ammoMask.every(Boolean)).toBe(true);
  });

  test('targets spawn safely: drones aloft and barges over open ocean', () => {
    const weapons = createWeaponState('jet');
    const drones = weapons.targets.filter((t) => t.kind === 'drone');
    const barges = weapons.targets.filter((t) => t.kind === 'barge');
    expect(drones.length).toBe(3);
    expect(barges.length).toBe(3);

    for (const d of drones) {
      expect(d.position.y).toBeGreaterThan(350);
    }
    for (const b of barges) {
      expect(b.position.y).toBe(0);
      expect(getTerrainHeight(b.position.x, b.position.z)).toBeLessThan(-1);
    }
  });

  test('missile inherits jet velocity, accelerates under rocket burn, and coasts after burnout', () => {
    const jet = airborneJet(0, 3000, 0, -250);
    const weapons = createWeaponState('jet');
    const m = fireMissile(weapons, jet);
    expect(m).not.toBeNull();
    expect(m!.velocity.z).toBeLessThan(-260);

    // Clear all targets so missile flies unguided
    for (const t of weapons.targets) t.alive = false;

    for (let i = 0; i < Math.round(4.5 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    const speedAtBurnout = m!.velocity.length();
    expect(speedAtBurnout).toBeGreaterThan(560);
    expect(m!.burnRemaining).toBe(0);

    for (let i = 0; i < Math.round(2.5 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    expect(m!.velocity.length()).toBeLessThan(speedAtBurnout - 40);
  });

  test('IR seeker acquires forward target drone and proportional navigation scores a direct hit', () => {
    const weapons = createWeaponState('jet');
    const target = weapons.targets.find((t) => t.id === 'drone-1')!;
    // Position jet 1800m behind drone-1 facing slightly off-boresight (~10 deg)
    const jet = airborneJet(target.position.x + 280, target.position.y + 40, target.position.z + 1750, -240);

    for (let i = 0; i < Math.round(0.6 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    expect(weapons.lockedTargetId).toBe('drone-1');
    expect(weapons.lockStrength).toBe(1);
    expect(getLockedTarget(weapons)?.id).toBe('drone-1');

    const launchEvents: WeaponEvent[] = [];
    const m = fireMissile(weapons, jet, launchEvents);
    expect(m?.targetId).toBe('drone-1');

    let hitEvent: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(8 / DT); i++) {
      const evs = stepWeapons(weapons, jet, DT);
      const found = evs.find((e) => e.type === 'impact');
      if (found) {
        hitEvent = found;
        break;
      }
    }

    expect(hitEvent).toBeDefined();
    expect(hitEvent?.type).toBe('impact');
    if (hitEvent?.type === 'impact') {
      expect(hitEvent.kind).toBe('target');
      expect(hitEvent.targetKind).toBe('drone');
    }
    expect(weapons.kills).toBe(1);
    expect(target.alive).toBe(false);

    // Drone respawns after its timer expires
    for (let i = 0; i < Math.round(11 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    expect(target.alive).toBe(true);
  });

  test('unguided missiles emit ground and water impact events and reset clears active flight state', () => {
    const weapons = createWeaponState('jet');
    for (const t of weapons.targets) t.alive = false;

    // Aim downward at Valley island terrain
    const overLand = airborneJet(0, 420, 0, -220);
    overLand.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -0.55);
    overLand.velocity.set(0, -140, -190);
    fireMissile(weapons, overLand);

    let groundHit: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(4 / DT); i++) {
      const evs = stepWeapons(weapons, overLand, DT);
      const hit = evs.find((e) => e.type === 'impact');
      if (hit) {
        groundHit = hit;
        break;
      }
    }
    expect(groundHit?.type).toBe('impact');
    if (groundHit?.type === 'impact') {
      expect(groundHit.kind).toBe('ground');
    }

    // Aim downward over open ocean south of VLY
    const overWater = airborneJet(0, 380, -2400, -220);
    overWater.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -0.6);
    overWater.velocity.set(0, -140, -190);
    fireMissile(weapons, overWater);

    let waterHit: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(4 / DT); i++) {
      const evs = stepWeapons(weapons, overWater, DT);
      const hit = evs.find((e) => e.type === 'impact');
      if (hit) {
        waterHit = hit;
        break;
      }
    }
    expect(waterHit?.type).toBe('impact');
    if (waterHit?.type === 'impact') {
      expect(waterHit.kind).toBe('water');
      expect(waterHit.position.y).toBe(0);
    }

    fireMissile(weapons, overLand);
    expect(weapons.missiles.length).toBe(1);
    resetWeapons(weapons, 'jet');
    expect(weapons.missiles.length).toBe(0);
    expect(weapons.ammoRemaining).toBe(6);
    expect(weapons.kills).toBe(0);
  });
});
