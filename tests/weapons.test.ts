import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { createAmbientState, resetAmbient, stepAmbient } from '../src/ambient';
import {
  CARRIER_DECK_Y,
  CARRIER_RESPAWN_SEC,
  CARRIER_TARGET_ID,
  createCarrierState,
  stepCarrier,
} from '../src/carrier';
import { createInitialState } from '../src/physics';
import { AIRFIELDS, findRunwayAt, getTerrainHeight } from '../src/terrain';
import {
  clearTargetDesignation,
  createWeaponState,
  cycleTarget,
  deployFlares,
  fireMissile,
  FLARE_COOLDOWN_SEC,
  getActiveMissileCamTarget,
  getLockedTarget,
  hasTargetLineOfSight,
  MAX_ACTIVE_MISSILES,
  MISSILE_COOLDOWN_SEC,
  rearmWeapons,
  resetWeapons,
  selectHudTargetCue,
  stepWeapons,
  syncCarrierTarget,
  toggleTurretMode,
  TURRET_MAX_RANGE_M,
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
    const unlimited = createWeaponState('jet', true);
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

  test('expanded targets stay clear across full orbits; missiles accelerate, coast, and hit targets/terrain', () => {
    const weapons = createWeaponState('jet');
    const drones = weapons.targets.filter((t) => t.kind === 'drone');
    const bandits = weapons.targets.filter((t) => t.kind === 'bandit');
    const barges = weapons.targets.filter((t) => t.kind === 'barge');
    const frigates = weapons.targets.filter((t) => t.kind === 'frigate');
    const radars = weapons.targets.filter((t) => t.kind === 'radar');
    expect(drones.length).toBe(12);
    expect(bandits.length).toBe(6);
    expect(barges.length).toBe(10);
    expect(frigates.length).toBe(6);
    expect(radars.length).toBe(6);

    for (const a of [...drones, ...bandits]) {
      for (let i = 0; i < 32; i++) {
        const p = (i / 32) * Math.PI * 2;
        const x = a.centerX + a.radiusX * Math.cos(p);
        const z = a.centerZ + a.radiusZ * (a.trackType === 'figure8' ? Math.sin(2 * p) : Math.sin(p));
        expect(a.baseY - a.altAmp).toBeGreaterThan(Math.max(0, getTerrainHeight(x, z)) + 150);
      }
    }
    for (const s of [...barges, ...frigates]) {
      for (let i = 0; i < 32; i++) {
        const p = (i / 32) * Math.PI * 2;
        expect(getTerrainHeight(s.centerX + s.radiusX * Math.cos(p), s.centerZ + s.radiusZ * Math.sin(p))).toBeLessThan(-1);
      }
    }
    for (const r of radars) {
      expect(getTerrainHeight(r.centerX, r.centerZ)).toBeGreaterThanOrEqual(20);
      expect(findRunwayAt(r.centerX, r.centerZ)).toBeNull();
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

  test('CVN-71 is targetable, absorbs multi-hit damage/sinks/respawns, and defends with CIWS & Sea Sparrow SAMs', () => {
    const carrier = createCarrierState();
    const weapons = createWeaponState('jet');
    for (const t of weapons.targets) {
      t.alive = false;
      t.respawnTimer = 999;
    }
    syncCarrierTarget(weapons, carrier);
    const cvnTarget = weapons.targets.find((t) => t.id === CARRIER_TARGET_ID)!;
    expect(cvnTarget).toBeDefined();
    expect(cvnTarget.maxHp).toBe(3);

    // Seeker locks CVN-71 normally, skips auto-lock when suppressed (carrier landing)
    const attacker = airborneJet(carrier.position.x, CARRIER_DECK_Y + 80, carrier.position.z + 2400, -240);
    stepWeapons(weapons, attacker, 0.5, undefined, carrier, true);
    expect(weapons.lockedTargetId).toBeNull();
    expect(selectHudTargetCue(weapons, attacker, true)).toBeNull();

    for (let i = 0; i < Math.round(1.5 / DT); i++) {
      stepWeapons(weapons, attacker, DT, undefined, carrier, false);
    }
    expect(weapons.lockedTargetId).toBe(CARRIER_TARGET_ID);
    expect(weapons.lockStrength).toBe(1);
    // CVN-71 must NOT fire or go hostile from radar lock alone until fired upon
    expect(weapons.carrierHostile).toBe(false);
    expect(carrier.alertTimer).toBe(0);
    expect(carrier.ciwsFiring).toBe(false);
    expect(weapons.enemyMissiles.length).toBe(0);

    // Single long-range shot provokes CVN-71 and gets intercepted by Phalanx CIWS
    fireMissile(weapons, attacker);
    let interceptEv: WeaponEvent | undefined;
    let samLaunchEv: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(6 / DT); i++) {
      stepCarrier(carrier, DT);
      const evs = stepWeapons(weapons, attacker, DT, undefined, carrier);
      if (!interceptEv) interceptEv = evs.find((e) => e.type === 'impact' && e.kind === 'intercept');
      if (!samLaunchEv) samLaunchEv = evs.find((e) => e.type === 'launch' && e.hostile);
      if (interceptEv && samLaunchEv) break;
    }
    expect(interceptEv).toBeDefined();
    expect(samLaunchEv).toBeDefined();
    expect(weapons.carrierHostile).toBe(true);
    expect(weapons.missileWarning).toBe(true);
    expect(carrier.hp).toBe(3);

    // Non-evading target gets shot down by defensive Sea Sparrow SAM
    const sittingDuck = airborneJet(carrier.position.x, 360, carrier.position.z + 1800, -100);
    let shotDownEv: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(8 / DT) && !shotDownEv; i++) {
      stepCarrier(carrier, DT);
      const evs = stepWeapons(weapons, sittingDuck, DT, undefined, carrier);
      shotDownEv = evs.find((e) => e.type === 'impact' && e.kind === 'player');
    }
    expect(shotDownEv).toBeDefined();
    expect(sittingDuck.crashed).toBe(true);
    expect(sittingDuck.crashReason).toBe('SHOT DOWN BY CVN-71');
    expect(sittingDuck.onGround).toBe(false);

    // Close-range attacker triggers Phalanx CIWS AA tracer stream
    const ciwsTargetJet = airborneJet(carrier.position.x, CARRIER_DECK_Y + 90, carrier.position.z + 900, -140);
    stepWeapons(weapons, ciwsTargetJet, DT, undefined, carrier);
    expect(weapons.ciwsWarning).toBe(true);
    expect(carrier.ciwsFiring).toBe(true);
    expect(weapons.ciwsTracers.length).toBeGreaterThan(0);

    // Close-range salvo penetrates CIWS, damages & sinks CVN-71, then CVN respawns
    resetWeapons(weapons, 'jet');
    for (const t of weapons.targets) {
      t.alive = false;
      t.respawnTimer = 999;
    }
    const freshCarrier = createCarrierState();
    syncCarrierTarget(weapons, freshCarrier);
    const closeAttacker = airborneJet(freshCarrier.position.x, CARRIER_DECK_Y + 35, freshCarrier.position.z + 520, -260);
    closeAttacker.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -0.04);

    let hits = 0;
    let sunkEvent: WeaponEvent | undefined;
    for (let shot = 0; shot < 6 && !freshCarrier.sunk; shot++) {
      fireMissile(weapons, closeAttacker);
      for (let i = 0; i < Math.round((MISSILE_COOLDOWN_SEC + 0.05) / DT); i++) {
        stepCarrier(freshCarrier, DT);
        const evs = stepWeapons(weapons, closeAttacker, DT, undefined, freshCarrier);
        for (const e of evs) {
          if (e.type === 'impact' && e.kind === 'target' && e.targetKind === 'carrier') {
            hits++;
            if (e.destroyed) sunkEvent = e;
          }
        }
      }
    }
    for (let i = 0; i < Math.round(2.5 / DT) && !freshCarrier.sunk; i++) {
      stepCarrier(freshCarrier, DT);
      const evs = stepWeapons(weapons, closeAttacker, DT, undefined, freshCarrier);
      for (const e of evs) {
        if (e.type === 'impact' && e.kind === 'target' && e.targetKind === 'carrier') {
          hits++;
          if (e.destroyed) sunkEvent = e;
        }
      }
    }

    expect(hits).toBe(3);
    expect(freshCarrier.sunk).toBe(true);
    expect(freshCarrier.hp).toBe(0);
    expect(sunkEvent?.type === 'impact' && sunkEvent.destroyed).toBe(true);
    expect(weapons.kills).toBe(1);

    // Respawns intact after CARRIER_RESPAWN_SEC
    for (let i = 0; i < Math.round((CARRIER_RESPAWN_SEC + 0.5) / 0.1); i++) {
      stepCarrier(freshCarrier, 0.1);
    }
    expect(freshCarrier.sunk).toBe(false);
    expect(freshCarrier.hp).toBe(3);
  });

  test('F-16 flares spoof inbound CVN-71 Sea Sparrow SAMs while Prop has no flares', () => {
    const prop = createInitialState(VLY, 'prop');
    prop.onGround = false;
    const propWeapons = createWeaponState('prop');
    expect(propWeapons.maxFlares).toBe(0);
    expect(deployFlares(propWeapons, prop)).toBe(false);

    // Ground safety, cooldown, dual salvo spawn, and rearm
    const groundedJet = createInitialState(VLY, 'jet');
    const weapons = createWeaponState('jet');
    expect(weapons.maxFlares).toBe(12);
    expect(deployFlares(weapons, groundedJet)).toBe(false);

    for (const t of weapons.targets) {
      t.alive = false;
      t.respawnTimer = 999;
    }
    const carrier = createCarrierState();
    syncCarrierTarget(weapons, carrier);

    // Provoke CVN-71 with a missile shot and wait for defensive Sea Sparrow SAM launch
    const jet = airborneJet(carrier.position.x, 360, carrier.position.z + 1800, -100);
    fireMissile(weapons, jet);
    let samLaunched = false;
    for (let i = 0; i < Math.round(4 / DT) && !samLaunched; i++) {
      stepCarrier(carrier, DT);
      const evs = stepWeapons(weapons, jet, DT, undefined, carrier);
      if (evs.some((e) => e.type === 'launch' && e.hostile)) samLaunched = true;
    }
    expect(samLaunched).toBe(true);
    expect(weapons.missileWarning).toBe(true);

    // Deploy flares: spawns 2 decoys, enforces cooldown, seduces SAM away from jet
    const flareEvents: WeaponEvent[] = [];
    expect(deployFlares(weapons, jet, flareEvents)).toBe(true);
    expect(weapons.flaresRemaining).toBe(11);
    expect(weapons.flares.length).toBe(2);
    expect(flareEvents[0]?.type).toBe('flare-deploy');
    expect(deployFlares(weapons, jet)).toBe(false);

    let seduced = false;
    let decoyHit = false;
    let clearedWarning = false;
    for (let i = 0; i < Math.round(4.5 / DT); i++) {
      stepCarrier(carrier, DT);
      const evs = stepWeapons(weapons, jet, DT, undefined, carrier);
      if (weapons.enemyMissiles.some((m) => m.targetId?.startsWith('flare:'))) seduced = true;
      if (evs.some((e) => e.type === 'impact' && e.kind === 'decoy')) decoyHit = true;
      if (!weapons.missileWarning) clearedWarning = true;
    }
    expect(seduced || decoyHit).toBe(true);
    expect(clearedWarning).toBe(true);
    expect(jet.crashed).toBe(false);
    expect(weapons.missileWarning).toBe(false);

    // Cooldown expires and rearm restores full flare count
    stepWeapons(weapons, jet, FLARE_COOLDOWN_SEC + 0.05);
    expect(deployFlares(weapons, jet)).toBe(true);
    expect(weapons.flaresRemaining).toBe(10);
    rearmWeapons(weapons, 'jet');
    expect(weapons.flaresRemaining).toBe(12);
  });

  test('civilian Prop has no turret; F-16 dorsal turret tracks & fires in manual/auto modes and respects peaceful CVN-71', () => {
    const prop = createInitialState(VLY, 'prop');
    prop.onGround = false;
    prop.velocity.set(0, 0, -55);
    const propWeapons = createWeaponState('prop');
    const propDrone = propWeapons.targets.find((t) => t.kind === 'drone')!;
    prop.position.set(propDrone.position.x - 420, propDrone.position.y - 120, propDrone.position.z + 580);
    expect(propWeapons.maxAmmo).toBe(0);
    expect(fireMissile(propWeapons, prop)).toBeNull();
    expect(cycleTarget(propWeapons, prop)).toBeNull();
    toggleTurretMode(propWeapons);
    const propEvs = stepWeapons(propWeapons, prop, DT, undefined, undefined, false, true);
    expect(propWeapons.turretTargetId).toBeNull();
    expect(propWeapons.turretFiring).toBe(false);
    expect(propEvs.length).toBe(0);
    expect(selectHudTargetCue(propWeapons, prop)).toBeNull();

    // F-16 Jet dorsal turret tracks off-axis target and destroys it in manual burst mode
    const jet = airborneJet(0, 500, 0, -180);
    const weapons = createWeaponState('jet');
    for (const t of weapons.targets) {
      t.alive = false;
      t.respawnTimer = 999;
    }
    const drone = weapons.targets.find((t) => t.kind === 'drone')!;
    drone.alive = true;
    jet.position.set(drone.position.x - 420, drone.position.y - 120, drone.position.z + 580);

    expect(cycleTarget(weapons, jet)?.id).toBe(drone.id);
    expect(drone.position.distanceTo(jet.position)).toBeLessThan(TURRET_MAX_RANGE_M);

    for (let i = 0; i < Math.round(1.0 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    expect(weapons.turretTargetId).toBe(drone.id);
    expect(weapons.turretYaw).toBeGreaterThan(0.25);
    expect(weapons.turretPitch).toBeGreaterThan(0.05);
    expect(weapons.turretFiring).toBe(false);

    const cue = selectHudTargetCue(weapons, jet);
    expect(cue?.target.id).toBe(drone.id);
    expect(cue?.turretTracked).toBe(true);
    expect(cue?.locked).toBe(false);

    let turretShots = 0;
    let killEv: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(5.0 / DT) && drone.alive; i++) {
      const evs = stepWeapons(weapons, jet, DT, undefined, undefined, false, true);
      for (const ev of evs) {
        if (ev.type === 'turret-fire') turretShots++;
        if (ev.type === 'impact' && ev.destroyed && ev.targetKind === 'drone') killEv = ev;
      }
    }
    expect(turretShots).toBeGreaterThan(0);
    expect(drone.alive).toBe(false);
    expect(killEv).toBeDefined();
    expect(weapons.kills).toBe(1);

    // Auto mode stays safe on ground and engages drones automatically once airborne
    const jet2 = createInitialState(VLY, 'jet');
    const jetWeapons = createWeaponState('jet');
    for (const t of jetWeapons.targets) {
      t.alive = false;
      t.respawnTimer = 999;
    }
    const targetB = jetWeapons.targets.find((t) => t.kind === 'drone')!;
    targetB.alive = true;
    jet2.position.set(targetB.position.x, targetB.position.y - 80, targetB.position.z + 700);

    expect(toggleTurretMode(jetWeapons)).toBe('auto');
    stepWeapons(jetWeapons, jet2, 0.5);
    expect(jetWeapons.turretFiring).toBe(false);

    jet2.onGround = false;
    jet2.velocity.set(0, 0, -180);
    for (let i = 0; i < Math.round(5.0 / DT) && targetB.alive; i++) {
      stepWeapons(jetWeapons, jet2, DT);
    }
    expect(targetB.alive).toBe(false);
    expect(jetWeapons.kills).toBe(1);

    // Auto turret does NOT fire unprovoked on peaceful CVN-71; manual turret fire provokes & damages CVN-71
    resetWeapons(jetWeapons, 'jet');
    for (const t of jetWeapons.targets) {
      t.alive = false;
      t.respawnTimer = 999;
    }
    const carrier = createCarrierState();
    syncCarrierTarget(jetWeapons, carrier);
    const shipAttacker = airborneJet(carrier.position.x, CARRIER_DECK_Y + 90, carrier.position.z + 650, -140);
    for (let i = 0; i < Math.round(0.6 / DT); i++) {
      stepCarrier(carrier, DT);
      stepWeapons(jetWeapons, shipAttacker, DT, undefined, carrier, false, false);
    }
    expect(jetWeapons.turretFiring).toBe(false);
    expect(jetWeapons.carrierHostile).toBe(false);

    let bulletHits = 0;
    for (let i = 0; i < Math.round(5.0 / DT) && carrier.hp === 3; i++) {
      stepCarrier(carrier, DT);
      const evs = stepWeapons(jetWeapons, shipAttacker, DT, undefined, carrier, false, true);
      for (const ev of evs) {
        if (ev.type === 'impact' && ev.kind === 'bullet-hit' && ev.targetKind === 'carrier') {
          bulletHits++;
        }
      }
    }
    expect(bulletHits).toBeGreaterThan(0);
    expect(jetWeapons.carrierHostile).toBe(true);
    expect(carrier.hp).toBeLessThan(3);
  });

  test('ambient traffic can be shot down manually by jet turret or unlocked missile, locks out weapons, and stays safe from auto-fire', () => {
    const ambient = createAmbientState();
    const targetTraffic = ambient.traffic[0]; // N172V ga-prop
    const weapons = createWeaponState('jet');
    for (const t of weapons.targets) {
      t.alive = false;
      t.respawnTimer = 999;
    }

    // Put airborne Jet 300m behind N172V pointing straight at it
    const jetShooter = airborneJet(targetTraffic.position.x, targetTraffic.position.y, targetTraffic.position.z + 300, -120);
    const dirToT = new Vector3().copy(targetTraffic.position).sub(jetShooter.position).normalize();
    jetShooter.quaternion.setFromUnitVectors(new Vector3(0, 0, -1), dirToT);
    jetShooter.velocity.copy(dirToT).multiplyScalar(120);

    // TURRET: AUTO must NEVER auto-engage ambient traffic
    toggleTurretMode(weapons);
    for (let i = 0; i < Math.round(1.0 / DT); i++) {
      stepAmbient(ambient, jetShooter, DT);
      stepWeapons(weapons, jetShooter, DT, undefined, undefined, false, false, ambient);
    }
    expect(targetTraffic.alive).toBe(true);
    expect(weapons.turretFiring).toBe(false);
    expect(weapons.friendlyFirePenalty).toBeNull();

    // Manual burst fire (/ or 4) tracks and shoots down ambient traffic without adding combat kills
    jetShooter.position.set(targetTraffic.position.x, targetTraffic.position.y, targetTraffic.position.z + 280);
    dirToT.copy(targetTraffic.position).sub(jetShooter.position).normalize();
    jetShooter.quaternion.setFromUnitVectors(new Vector3(0, 0, -1), dirToT);

    let trafficDownEv: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(4.0 / DT) && targetTraffic.alive; i++) {
      stepAmbient(ambient, jetShooter, DT);
      const evs = stepWeapons(weapons, jetShooter, DT, undefined, undefined, false, true, ambient);
      const hit = evs.find((e) => e.type === 'impact' && e.kind === 'traffic');
      if (hit) trafficDownEv = hit;
    }
    expect(targetTraffic.alive).toBe(false);
    expect(trafficDownEv?.type === 'impact' && trafficDownEv.trafficCallsign).toBe(targetTraffic.callsign);
    expect(weapons.friendlyFirePenalty).toContain(targetTraffic.callsign);
    expect(weapons.kills).toBe(0);

    // Unlocked bore AIM-9 shot downs airliner, locks out further firing, and resets cleanly
    resetAmbient(ambient);
    resetWeapons(weapons, 'jet');
    for (const t of weapons.targets) {
      t.alive = false;
      t.respawnTimer = 999;
    }
    const airliner = ambient.traffic[3]; // A320
    const jet = airborneJet(airliner.position.x, airliner.position.y, airliner.position.z + 750, -240);
    const dirA = new Vector3().copy(airliner.position).sub(jet.position).normalize();
    jet.quaternion.setFromUnitVectors(new Vector3(0, 0, -1), dirA);
    jet.velocity.copy(dirA).multiplyScalar(240);

    stepWeapons(weapons, jet, DT, undefined, undefined, false, false, ambient);
    expect(weapons.lockedTargetId).toBeNull(); // Does not auto-lock civilian traffic
    expect(fireMissile(weapons, jet)).not.toBeNull();

    let missileKillEv: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(5.0 / DT) && airliner.alive; i++) {
      stepAmbient(ambient, jet, DT);
      const evs = stepWeapons(weapons, jet, DT, undefined, undefined, false, false, ambient);
      const hit = evs.find((e) => e.type === 'impact' && e.kind === 'traffic');
      if (hit) missileKillEv = hit;
    }
    expect(airliner.alive).toBe(false);
    expect(missileKillEv?.type === 'impact' && missileKillEv.trafficCallsign).toBe('A320');
    expect(weapons.friendlyFirePenalty).toContain('A320');
    expect(fireMissile(weapons, jet)).toBeNull();

    resetAmbient(ambient);
    resetWeapons(weapons, 'jet');
    expect(airliner.alive).toBe(true);
    expect(weapons.friendlyFirePenalty).toBeNull();
  });

  test('missile cam tracks launched AIM-9 and lingers briefly on impact before releasing', () => {
    const weapons = createWeaponState('jet');
    const jet = airborneJet(0, 500, 0, -220);
    expect(getActiveMissileCamTarget(weapons)).toBeNull();

    const m = fireMissile(weapons, jet)!;
    expect(m).not.toBeNull();
    const inFlight = getActiveMissileCamTarget(weapons);
    expect(inFlight).not.toBeNull();
    expect(inFlight?.lingering).toBe(false);
    expect(inFlight!.camPos.distanceTo(m.position)).toBeGreaterThan(5);

    // Impact ocean/terrain and verify 1.25s post-impact linger then expiry
    m.position.set(0, -1, -2000);
    stepWeapons(weapons, jet, DT);
    const linger = getActiveMissileCamTarget(weapons);
    expect(linger).not.toBeNull();
    expect(linger?.lingering).toBe(true);

    for (let i = 0; i < Math.round(1.5 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    expect(getActiveMissileCamTarget(weapons)).toBeNull();
  });

  test('defaults to finite missiles and gun ammo, stops turret when dry, and restores full loadout on rearm', () => {
    const jetWeapons = createWeaponState('jet');
    expect(jetWeapons.unlimitedAmmo).toBe(false);
    expect(jetWeapons.maxAmmo).toBe(6);
    expect(jetWeapons.ammoRemaining).toBe(6);
    expect(jetWeapons.maxGunAmmo).toBe(180);
    expect(jetWeapons.gunAmmoRemaining).toBe(180);

    const vtolWeapons = createWeaponState('vtol');
    expect(vtolWeapons.maxAmmo).toBe(4);
    expect(vtolWeapons.maxGunAmmo).toBe(150);

    const jet = airborneJet(0, 500, 0, -180);
    for (const t of jetWeapons.targets) {
      t.alive = false;
      t.respawnTimer = 999;
    }

    // Manual turret burst consumes finite gun ammo and stops once 0 rounds remain
    jetWeapons.gunAmmoRemaining = 3;
    let shots = 0;
    for (let i = 0; i < 60; i++) {
      const evs = stepWeapons(jetWeapons, jet, 0.05, undefined, undefined, false, true);
      shots += evs.filter((e) => e.type === 'turret-fire').length;
    }
    expect(shots).toBe(3);
    expect(jetWeapons.gunAmmoRemaining).toBe(0);
    expect(jetWeapons.turretFiring).toBe(false);

    // Auto turret also respects 0 ammo even with an active drone in range
    const drone = jetWeapons.targets.find((t) => t.kind === 'drone')!;
    drone.alive = true;
    jet.position.set(drone.position.x, drone.position.y - 60, drone.position.z + 550);
    toggleTurretMode(jetWeapons);
    for (let i = 0; i < 20; i++) {
      const evs = stepWeapons(jetWeapons, jet, 0.05);
      expect(evs.some((e) => e.type === 'turret-fire')).toBe(false);
    }
    expect(jetWeapons.turretTargetId).toBeNull();

    // Rearming restores missiles, gun ammo, and flares
    fireMissile(jetWeapons, jet);
    expect(jetWeapons.ammoRemaining).toBe(5);
    rearmWeapons(jetWeapons, 'jet');
    expect(jetWeapons.ammoRemaining).toBe(6);
    expect(jetWeapons.gunAmmoRemaining).toBe(180);
    expect(jetWeapons.flaresRemaining).toBe(12);
  });
});
