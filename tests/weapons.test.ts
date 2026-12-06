import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { createInitialState } from '../src/physics';
import { AIRFIELDS, getTerrainHeight } from '../src/terrain';
import {
  clearTargetDesignation,
  createWeaponState,
  cycleTarget,
  fireMissile,
  getLockedTarget,
  hasTargetLineOfSight,
  MAX_ACTIVE_MISSILES,
  MISSILE_COOLDOWN_SEC,
  rearmWeapons,
  resetWeapons,
  selectHudTargetCue,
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
  test('prop ignores fire requests; F-16 cycles rails, enforces active cap, and supports finite rearm', () => {
    const prop = createInitialState(VLY, 'prop');
    const propWeapons = createWeaponState('prop');
    expect(propWeapons.maxAmmo).toBe(0);
    expect(fireMissile(propWeapons, prop)).toBeNull();

    const jet = airborneJet(0, 4000, 0, -180);
    jet.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.7);
    jet.velocity.set(0, 180, -180);
    const unlimited = createWeaponState('jet');
    for (const t of unlimited.targets) t.alive = false;
    const events: WeaponEvent[] = [];
    const first = fireMissile(unlimited, jet, events);
    expect(first?.stationIndex).toBe(0);
    expect(fireMissile(unlimited, jet, events)).toBeNull();

    for (let i = 1; i < MAX_ACTIVE_MISSILES + 1; i++) {
      stepWeapons(unlimited, jet, MISSILE_COOLDOWN_SEC + 0.02);
      const fired = fireMissile(unlimited, jet, events);
      if (i < MAX_ACTIVE_MISSILES) {
        expect(fired?.stationIndex).toBe(i % 6);
      } else {
        expect(fired).toBeNull();
      }
    }
    expect(unlimited.missiles.length).toBe(MAX_ACTIVE_MISSILES);

    // Once earliest missile reaches max age (18s), a new slot opens
    stepWeapons(unlimited, jet, MISSILE_COOLDOWN_SEC + 0.02);
    expect(fireMissile(unlimited, jet, events)).not.toBeNull();

    const finite = createWeaponState('jet', false);
    for (let station = 0; station < 6; station++) {
      if (station > 0) stepWeapons(finite, jet, MISSILE_COOLDOWN_SEC + 0.02);
      const m = fireMissile(finite, jet);
      expect(m?.stationIndex).toBe(station);
      expect(finite.ammoMask[station]).toBe(false);
    }
    expect(finite.ammoRemaining).toBe(0);
    stepWeapons(finite, jet, MISSILE_COOLDOWN_SEC + 0.05);
    expect(fireMissile(finite, jet)).toBeNull();
    rearmWeapons(finite, 'jet');
    expect(finite.ammoRemaining).toBe(6);
    expect(finite.ammoMask.every(Boolean)).toBe(true);
  });

  test('drones and barges stay clear across full orbits; missiles accelerate, coast, and hit targets/terrain', () => {
    const weapons = createWeaponState('jet');
    const drones = weapons.targets.filter((t) => t.kind === 'drone');
    const barges = weapons.targets.filter((t) => t.kind === 'barge');
    expect(drones.length).toBe(8);
    expect(barges.length).toBe(6);

    for (const d of drones) {
      for (let i = 0; i < 16; i++) {
        const p = (i / 16) * Math.PI * 2;
        expect(d.baseY - 35).toBeGreaterThan(getTerrainHeight(d.centerX + d.radiusX * Math.cos(p), d.centerZ + d.radiusZ * Math.sin(p)) + 150);
      }
    }
    for (const b of barges) {
      for (let i = 0; i < 16; i++) {
        const p = (i / 16) * Math.PI * 2;
        expect(getTerrainHeight(b.centerX + b.radiusX * Math.cos(p), b.centerZ + b.radiusZ * Math.sin(p))).toBeLessThan(-1);
      }
    }

    // Rocket burn & coast drag
    const highJet = airborneJet(0, 3000, 0, -250);
    for (const t of weapons.targets) t.alive = false;
    const m = fireMissile(weapons, highJet)!;
    for (let i = 0; i < Math.round(4.5 / DT); i++) stepWeapons(weapons, highJet, DT);
    const burnoutSpeed = m.velocity.length();
    expect(burnoutSpeed).toBeGreaterThan(560);
    for (let i = 0; i < Math.round(2.5 / DT); i++) stepWeapons(weapons, highJet, DT);
    expect(m.velocity.length()).toBeLessThan(burnoutSpeed - 40);

    // Ground & water impact events + reset
    resetWeapons(weapons, 'jet');
    for (const t of weapons.targets) t.alive = false;
    const overLand = airborneJet(0, 420, 0, -220);
    overLand.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -0.55);
    overLand.velocity.set(0, -140, -190);
    fireMissile(weapons, overLand);
    let groundHit: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(4 / DT) && !groundHit; i++) {
      groundHit = stepWeapons(weapons, overLand, DT).find((e) => e.type === 'impact');
    }
    expect(groundHit?.type === 'impact' && groundHit.kind).toBe('ground');

    const overWater = airborneJet(0, 380, -2400, -220);
    overWater.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -0.6);
    overWater.velocity.set(0, -140, -190);
    fireMissile(weapons, overWater);
    let waterHit: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(4 / DT) && !waterHit; i++) {
      waterHit = stepWeapons(weapons, overWater, DT).find((e) => e.type === 'impact');
    }
    expect(waterHit?.type === 'impact' && waterHit.kind).toBe('water');

    resetWeapons(weapons, 'jet');
    expect(weapons.missiles.length).toBe(0);
    expect(weapons.kills).toBe(0);
    expect(weapons.designatedTargetId).toBeNull();
  });

  test('seeker locks forward target, scores PN hit, enforces safety/cone/LOS, and cycles targets', () => {
    const weapons = createWeaponState('jet');
    const drone1 = weapons.targets.find((t) => t.id === 'drone-1')!;
    const jet = airborneJet(drone1.position.x + 280, drone1.position.y + 40, drone1.position.z + 1750, -240);

    for (let i = 0; i < Math.round(0.6 / DT); i++) stepWeapons(weapons, jet, DT);
    expect(weapons.lockedTargetId).toBe('drone-1');
    expect(weapons.lockStrength).toBe(1);
    expect(getLockedTarget(weapons)?.id).toBe('drone-1');

    const guided = fireMissile(weapons, jet);
    expect(guided?.targetId).toBe('drone-1');
    let hitEvent: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(8 / DT) && !hitEvent; i++) {
      hitEvent = stepWeapons(weapons, jet, DT).find((e) => e.type === 'impact');
    }
    expect(hitEvent?.type === 'impact' && hitEvent.kind).toBe('target');
    expect(weapons.kills).toBe(1);
    expect(drone1.alive).toBe(false);

    for (let i = 0; i < Math.round(11 / DT); i++) stepWeapons(weapons, jet, DT);
    expect(drone1.alive).toBe(true);

    // Ground safety, 12-deg cone, and terrain occlusion
    resetWeapons(weapons, 'jet');
    const d1 = weapons.targets.find((t) => t.id === 'drone-1')!;
    const barge1 = weapons.targets.find((t) => t.id === 'barge-1')!;
    for (const t of weapons.targets) {
      const keep = t.id === 'drone-1' || t.id === 'drone-2';
      t.alive = keep;
      t.respawnTimer = keep ? 0 : 999;
    }

    const onRunway = createInitialState(VLY, 'jet');
    onRunway.position.set(d1.position.x, 12 + 1.55, d1.position.z + 1800);
    for (let i = 0; i < Math.round(0.6 / DT); i++) stepWeapons(weapons, onRunway, DT);
    expect(weapons.lockedTargetId).toBeNull();
    expect(selectHudTargetCue(weapons, onRunway)).toBeNull();

    d1.alive = false;
    d1.respawnTimer = 999;
    barge1.alive = true;
    barge1.respawnTimer = 0;
    const occluded = airborneJet(barge1.position.x, 22, 450, -240);
    expect(hasTargetLineOfSight(occluded.position, barge1.position)).toBe(false);
    for (let i = 0; i < Math.round(0.6 / DT); i++) stepWeapons(weapons, occluded, DT);
    expect(weapons.lockedTargetId).toBeNull();

    // Manual target cycling & off-boresight cue
    resetWeapons(weapons, 'jet');
    for (const t of weapons.targets) {
      const keep = t.id === 'drone-1' || t.id === 'drone-2';
      t.alive = keep;
      t.respawnTimer = keep ? 0 : 999;
    }
    const cycleJet = airborneJet(750, 540, 1200, -240);
    for (let i = 0; i < Math.round(0.6 / DT); i++) stepWeapons(weapons, cycleJet, DT);
    expect(weapons.lockedTargetId).toBe('drone-1');
    expect(cycleTarget(weapons, cycleJet)?.id).toBe('drone-2');
    for (let i = 0; i < Math.round(0.6 / DT); i++) stepWeapons(weapons, cycleJet, DT);
    expect(weapons.lockedTargetId).toBe('drone-2');
    expect(cycleTarget(weapons, cycleJet)?.id).toBe('drone-1');
    expect(cycleTarget(weapons, cycleJet)).toBeNull();
    clearTargetDesignation(weapons);

    weapons.designatedTargetId = 'drone-2';
    const passed = airborneJet(750, 540, -1500, -240);
    stepWeapons(weapons, passed, DT);
    const cue = selectHudTargetCue(weapons, passed);
    expect(cue?.target.id).toBe('drone-2');
    expect(cue?.designated).toBe(true);
    expect(cue?.locked).toBe(false);
  });
});
