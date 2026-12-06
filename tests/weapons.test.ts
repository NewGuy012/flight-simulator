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
  test('propeller aircraft carries no missiles and ignores fire requests', () => {
    const prop = createInitialState(VLY, 'prop');
    const weapons = createWeaponState('prop');
    expect(weapons.maxAmmo).toBe(0);
    expect(weapons.ammoRemaining).toBe(0);

    const events: WeaponEvent[] = [];
    expect(fireMissile(weapons, prop, events)).toBeNull();
    expect(events.length).toBe(0);
  });

  test('F-16 fires unlimited missiles with cooldown cycling across all 6 hardpoint rails', () => {
    const jet = airborneJet();
    const weapons = createWeaponState('jet');
    expect(weapons.unlimitedAmmo).toBe(true);
    expect(weapons.maxAmmo).toBe(6);
    expect(weapons.ammoRemaining).toBe(6);

    const events: WeaponEvent[] = [];
    const first = fireMissile(weapons, jet, events);
    expect(first).not.toBeNull();
    expect(first!.stationIndex).toBe(0);
    expect(weapons.ammoRemaining).toBe(6);
    expect(weapons.ammoMask.every(Boolean)).toBe(true);
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('launch');

    // Cooldown prevents instant double-fire
    expect(fireMissile(weapons, jet, events)).toBeNull();

    // Can keep firing beyond 6 rails without running out of ammo
    for (let i = 1; i < 10; i++) {
      stepWeapons(weapons, jet, MISSILE_COOLDOWN_SEC + 0.02);
      const next = fireMissile(weapons, jet, events);
      expect(next).not.toBeNull();
      expect(next!.stationIndex).toBe(i % 6);
    }
    expect(weapons.ammoRemaining).toBe(6);
    expect(weapons.missiles.length).toBe(10);
  });

  test('finite ammo mode tracks empty rails and rearms cleanly', () => {
    const jet = airborneJet();
    const weapons = createWeaponState('jet', false);
    expect(weapons.unlimitedAmmo).toBe(false);
    expect(weapons.ammoRemaining).toBe(6);

    for (let station = 0; station < 6; station++) {
      if (station > 0) stepWeapons(weapons, jet, MISSILE_COOLDOWN_SEC + 0.02);
      const m = fireMissile(weapons, jet);
      expect(m?.stationIndex).toBe(station);
      expect(weapons.ammoMask[station]).toBe(false);
    }

    expect(weapons.ammoRemaining).toBe(0);
    stepWeapons(weapons, jet, MISSILE_COOLDOWN_SEC + 0.05);
    expect(fireMissile(weapons, jet)).toBeNull();

    rearmWeapons(weapons, 'jet');
    expect(weapons.ammoRemaining).toBe(6);
    expect(weapons.ammoMask.every(Boolean)).toBe(true);
  });

  test('targets spawn safely: 8 drones aloft and 6 barges over open ocean across orbits', () => {
    const weapons = createWeaponState('jet');
    const drones = weapons.targets.filter((t) => t.kind === 'drone');
    const barges = weapons.targets.filter((t) => t.kind === 'barge');
    expect(drones.length).toBe(8);
    expect(barges.length).toBe(6);

    for (const d of drones) {
      expect(d.position.y).toBeGreaterThan(350);
      for (let i = 0; i < 16; i++) {
        const p = (i / 16) * Math.PI * 2;
        const x = d.centerX + d.radiusX * Math.cos(p);
        const z = d.centerZ + d.radiusZ * Math.sin(p);
        expect(d.baseY - 35).toBeGreaterThan(getTerrainHeight(x, z) + 150);
      }
    }
    for (const b of barges) {
      expect(b.position.y).toBe(0);
      for (let i = 0; i < 16; i++) {
        const p = (i / 16) * Math.PI * 2;
        const x = b.centerX + b.radiusX * Math.cos(p);
        const z = b.centerZ + b.radiusZ * Math.sin(p);
        expect(getTerrainHeight(x, z)).toBeLessThan(-1);
      }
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
    expect(weapons.designatedTargetId).toBeNull();
  });

  test('seeker stays safe on ground, enforces 12-deg cone, and checks terrain line-of-sight', () => {
    const weapons = createWeaponState('jet');
    const drone = weapons.targets.find((t) => t.id === 'drone-1')!;
    const barge = weapons.targets.find((t) => t.id === 'barge-1')!;

    // Disable other targets cleanly for deterministic isolation
    for (const t of weapons.targets) {
      if (t.id !== 'drone-1') {
        t.alive = false;
        t.respawnTimer = 999;
      }
    }

    // On ground (onGround = true) even directly aligned behind drone-1: must not lock or show HUD cue
    const onRunway = createInitialState(VLY, 'jet');
    onRunway.position.set(drone.position.x, 12 + 1.55, drone.position.z + 1800);
    for (let i = 0; i < Math.round(0.6 / DT); i++) {
      stepWeapons(weapons, onRunway, DT);
    }
    expect(weapons.lockedTargetId).toBeNull();
    expect(weapons.lockStrength).toBe(0);
    expect(selectHudTargetCue(weapons, onRunway)).toBeNull();

    // Airborne but target is ~20 deg off-boresight: outside 12-deg seeker cone
    const wideAngleJet = airborneJet(drone.position.x + 650, drone.position.y, drone.position.z + 1800, -240);
    for (let i = 0; i < Math.round(0.6 / DT); i++) {
      stepWeapons(weapons, wideAngleJet, DT);
    }
    expect(weapons.lockedTargetId).toBeNull();

    // Terrain occlusion: place jet low south of Valley ridge looking north at barge-1 behind terrain
    drone.alive = false;
    drone.respawnTimer = 999;
    barge.alive = true;
    barge.respawnTimer = 0;
    const ridgeY = getTerrainHeight(barge.position.x, -450);
    expect(ridgeY).toBeGreaterThan(30);
    const occludedJet = airborneJet(barge.position.x, 22, 450, -240);
    expect(hasTargetLineOfSight(occludedJet.position, barge.position)).toBe(false);

    for (let i = 0; i < Math.round(0.6 / DT); i++) {
      stepWeapons(weapons, occludedJet, DT);
    }
    expect(weapons.lockedTargetId).toBeNull();
  });

  test('manual target cycling locks only designated target and wraps cleanly back to auto', () => {
    const weapons = createWeaponState('jet');
    for (const t of weapons.targets) {
      const keep = t.id === 'drone-1' || t.id === 'drone-2';
      t.alive = keep;
      t.respawnTimer = keep ? 0 : 999;
    }

    // Both drone-1 (~1.5 deg off nose, 3.2 km) and drone-2 (~4 deg off nose, 1.9 km) are in the 12-deg cone
    const jet = airborneJet(750, 540, 1200, -240);

    // Auto mode locks whichever target is closest to boresight (drone-1)
    for (let i = 0; i < Math.round(0.6 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    expect(weapons.lockedTargetId).toBe('drone-1');

    // Cycling skips already-locked drone-1 and designates drone-2
    const firstPick = cycleTarget(weapons, jet);
    expect(firstPick?.id).toBe('drone-2');
    expect(weapons.designatedTargetId).toBe('drone-2');

    // Seeker now locks ONLY drone-2 even though drone-1 is closer to nose
    for (let i = 0; i < Math.round(0.6 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    expect(weapons.lockedTargetId).toBe('drone-2');

    // Cycling advances to remaining alive target then wraps back to AUTO (null)
    const secondPick = cycleTarget(weapons, jet);
    expect(secondPick?.id).toBe('drone-1');
    const wrapped = cycleTarget(weapons, jet);
    expect(wrapped).toBeNull();
    expect(weapons.designatedTargetId).toBeNull();

    cycleTarget(weapons, jet);
    expect(weapons.designatedTargetId).not.toBeNull();
    clearTargetDesignation(weapons);
    expect(weapons.designatedTargetId).toBeNull();

    // Off-boresight designated target (drone-2 behind jet) remains surfaced on HUD cue
    weapons.designatedTargetId = 'drone-2';
    const passedJet = airborneJet(750, 540, -1500, -240);
    stepWeapons(weapons, passedJet, DT);
    const cue = selectHudTargetCue(weapons, passedJet);
    expect(cue?.target.id).toBe('drone-2');
    expect(cue?.designated).toBe(true);
    expect(cue?.locked).toBe(false);
  });
});
