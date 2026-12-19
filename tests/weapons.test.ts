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
import { AIRFIELDS, findRunwayAt, getTerrainHeight, MONOLITH_POS, MT_PYRE_POS } from '../src/terrain';
import {
  clearTargetDesignation,
  createWeaponState,
  cycleTarget,
  deployFlares,
  fireMissile,
  FLARE_COOLDOWN_SEC,
  getActiveMissileCamTarget,
  getLockedTarget,
  MAX_ACTIVE_FLARES,
  MAX_ACTIVE_MISSILES,
  MISSILE_COOLDOWN_SEC,
  rearmWeapons,
  resetWeapons,
  SEEKER_CONE_DEG,
  selectHudTargetCue,
  stepWeapons,
  syncCarrierTarget,
  toggleTurretMode,
  TURRET_MAX_RANGE_M,
  type WeaponEvent,
  type WeaponSystemState,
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

function disableTargets(weapons: WeaponSystemState, ...keepIds: string[]): void {
  const keep = new Set(keepIds);
  for (const t of weapons.targets) {
    const alive = keep.has(t.id);
    t.alive = alive;
    t.respawnTimer = alive ? 0 : 999;
  }
}

function expectMissileImpact(
  weapons: WeaponSystemState,
  jet: ReturnType<typeof airborneJet>,
  expectedKind: 'ground' | 'water',
): void {
  fireMissile(weapons, jet);
  let hit: WeaponEvent | undefined;
  for (let i = 0; i < Math.round(4 / DT) && !hit; i++) {
    hit = stepWeapons(weapons, jet, DT).find((e) => e.type === 'impact');
  }
  expect(hit?.type === 'impact' && hit.kind).toBe(expectedKind);
}

describe('F-16 weapons & missile system', () => {
  test('prop and pilotless aircraft ignore weapons; F-16/F-35B enforce finite ammo, rails, cap, and rearm', () => {
    const prop = createInitialState(VLY, 'prop');
    prop.onGround = false;
    const propWeapons = createWeaponState('prop');
    expect(propWeapons.maxAmmo).toBe(0);
    expect(propWeapons.targets.every((t) => t.kind === 'radar')).toBe(true);
    expect(propWeapons.targets.some((t) => t.kind === 'radar')).toBe(true);
    expect(fireMissile(propWeapons, prop)).toBeNull();
    expect(deployFlares(propWeapons, prop)).toBe(false);
    expect(cycleTarget(propWeapons, prop)).toBeNull();
    toggleTurretMode(propWeapons);
    expect(stepWeapons(propWeapons, prop, DT, undefined, undefined, false, true).length).toBe(0);
    expect(propWeapons.turretFiring).toBe(false);

    const jet = airborneJet(0, 4000, 0, -180);
    jet.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.7);
    jet.velocity.set(0, 180, -180);
    const w = createWeaponState('jet');
    disableTargets(w);
    const events: WeaponEvent[] = [];
    const first = fireMissile(w, jet, events);
    expect(first?.stationIndex).toBe(0);
    expect(fireMissile(w, jet, events)).toBeNull();

    for (let i = 1; i < MAX_ACTIVE_MISSILES + 1; i++) {
      if (w.ammoRemaining === 0) rearmWeapons(w, 'jet');
      stepWeapons(w, jet, MISSILE_COOLDOWN_SEC + 0.02);
      const fired = fireMissile(w, jet, events);
      if (i < MAX_ACTIVE_MISSILES) {
        expect(fired?.stationIndex).toBe(i % 6);
      } else {
        expect(fired).toBeNull();
      }
    }
    expect(w.missiles.length).toBe(MAX_ACTIVE_MISSILES);

    stepWeapons(w, jet, MISSILE_COOLDOWN_SEC + 0.02);
    expect(fireMissile(w, jet, events)).not.toBeNull();

    const blackbirdWeapons = createWeaponState('blackbird');
    const bb = createInitialState(VLY, 'blackbird');
    bb.onGround = false;
    expect(blackbirdWeapons.targets.every((t) => t.kind === 'radar')).toBe(true);
    expect(fireMissile(blackbirdWeapons, bb)).toBeNull();

    // Weight-on-Wheels (WOW) safety interlock blocks missile launch on ground
    const groundedJet = createInitialState(VLY, 'jet');
    const groundedWeapons = createWeaponState('jet');
    expect(fireMissile(groundedWeapons, groundedJet)).toBeNull();

    // F-35B (4 AIM-9, 150 gun, 12 flares) and F/A-18E (6 AIM-9, 240 gun, 16 flares) full loadouts & rearm
    for (const [id, missiles, gun, flares] of [
      ['vtol', 4, 150, 12],
      ['hornet', 6, 240, 16],
    ] as const) {
      const acState = createInitialState(VLY, id);
      acState.onGround = false;
      acState.position.set(0, 4000, 0);
      acState.velocity.set(0, 0, -180);
      const acWeapons = createWeaponState(id);
      expect([acWeapons.ammoRemaining, acWeapons.gunAmmoRemaining, acWeapons.flaresRemaining]).toEqual([
        missiles,
        gun,
        flares,
      ]);
      for (let station = 0; station < missiles; station++) {
        if (station > 0) stepWeapons(acWeapons, acState, MISSILE_COOLDOWN_SEC + 0.02);
        const m = fireMissile(acWeapons, acState);
        expect(m?.stationIndex).toBe(station);
        expect(acWeapons.ammoMask[station]).toBe(false);
      }
      expect(acWeapons.ammoRemaining).toBe(0);
      stepWeapons(acWeapons, acState, MISSILE_COOLDOWN_SEC + 0.05);
      expect(fireMissile(acWeapons, acState)).toBeNull();
      rearmWeapons(acWeapons, id);
      expect(acWeapons.ammoRemaining).toBe(missiles);
      expect(acWeapons.ammoMask.every(Boolean)).toBe(true);
    }

    const finite = createWeaponState('jet');

    // Pilotless ejected jet cannot fire missiles, deploy flares, cycle targets, or fire dorsal turret
    jet.pilotless = true;
    const drone = finite.targets.find((t) => t.kind === 'drone')!;
    disableTargets(finite, drone.id);
    jet.position.set(drone.position.x, drone.position.y - 60, drone.position.z + 400);
    expect(fireMissile(finite, jet)).toBeNull();
    expect(deployFlares(finite, jet)).toBe(false);
    expect(cycleTarget(finite, jet)).toBeNull();
    toggleTurretMode(finite);
    expect(stepWeapons(finite, jet, 0.1, undefined, undefined, false, true).length).toBe(0);
    expect(finite.turretFiring).toBe(false);
  });

  test('expanded targets stay clear across live stepWeapons orbits; missiles accelerate, coast, and hit targets/terrain', () => {
    const weapons = createWeaponState('jet');
    const airTargets = weapons.targets.filter((t) => t.kind === 'drone' || t.kind === 'bandit');
    const seaTargets = weapons.targets.filter((t) => t.kind === 'barge' || t.kind === 'frigate');
    const radars = weapons.targets.filter((t) => t.kind === 'radar');
    expect(airTargets.length).toBeGreaterThan(0);
    expect(seaTargets.length).toBeGreaterThan(0);
    expect(radars.length).toBeGreaterThan(0);

    const observer = airborneJet(0, 5000, 0, -250);
    let minAirClearance = Infinity;
    let maxShipTerrain = -Infinity;
    for (let i = 0; i < 64; i++) {
      stepWeapons(weapons, observer, 1.0);
      for (const a of airTargets) {
        if (!a.alive) continue;
        minAirClearance = Math.min(
          minAirClearance,
          a.position.y - Math.max(0, getTerrainHeight(a.position.x, a.position.z)),
        );
      }
      for (const s of seaTargets) {
        if (!s.alive) continue;
        maxShipTerrain = Math.max(maxShipTerrain, getTerrainHeight(s.position.x, s.position.z));
      }
    }
    expect(minAirClearance).toBeGreaterThan(150);
    expect(maxShipTerrain).toBeLessThan(-1);

    for (const r of radars) {
      expect(getTerrainHeight(r.centerX, r.centerZ)).toBeGreaterThanOrEqual(20);
      expect(findRunwayAt(r.centerX, r.centerZ)).toBeNull();
    }

    const highJet = airborneJet(0, 3000, 0, -250);
    disableTargets(weapons);
    const m = fireMissile(weapons, highJet)!;
    for (let i = 0; i < Math.round(4.5 / DT); i++) stepWeapons(weapons, highJet, DT);
    const burnoutSpeed = m.velocity.length();
    expect(burnoutSpeed).toBeGreaterThan(560);
    for (let i = 0; i < Math.round(2.5 / DT); i++) stepWeapons(weapons, highJet, DT);
    expect(m.velocity.length()).toBeLessThan(burnoutSpeed - 40);

    resetWeapons(weapons, 'jet');
    disableTargets(weapons);
    const overLand = airborneJet(0, 420, 0, -220);
    overLand.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -0.55);
    overLand.velocity.set(0, -140, -190);
    expectMissileImpact(weapons, overLand, 'ground');

    const overWater = airborneJet(0, 380, -2400, -220);
    overWater.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), -0.6);
    overWater.velocity.set(0, -140, -190);
    expectMissileImpact(weapons, overWater, 'water');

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

    // Exact 12-deg cone boundary locks inside cone and rejects outside cone
    resetWeapons(weapons, 'jet');
    const d1 = weapons.targets.find((t) => t.id === 'drone-1')!;
    disableTargets(weapons, 'drone-1', 'drone-2');
    const coneRange = 1800;
    const insideOff = coneRange * Math.tan((SEEKER_CONE_DEG - 1) * (Math.PI / 180));
    const insideConeJet = airborneJet(d1.position.x + insideOff, d1.position.y, d1.position.z + coneRange, -240);
    for (let i = 0; i < Math.round(0.6 / DT); i++) stepWeapons(weapons, insideConeJet, DT);
    expect(weapons.lockedTargetId).toBe('drone-1');

    resetWeapons(weapons, 'jet');
    disableTargets(weapons, 'drone-1');
    const d1Reset = weapons.targets.find((t) => t.id === 'drone-1')!;
    const outsideOff = coneRange * Math.tan((SEEKER_CONE_DEG + 1.5) * (Math.PI / 180));
    const outsideConeJet = airborneJet(
      d1Reset.position.x + outsideOff,
      d1Reset.position.y,
      d1Reset.position.z + coneRange,
      -240,
    );
    for (let i = 0; i < Math.round(0.6 / DT); i++) stepWeapons(weapons, outsideConeJet, DT);
    expect(weapons.lockedTargetId).toBeNull();

    // Ground safety & terrain occlusion
    resetWeapons(weapons, 'jet');
    const d1b = weapons.targets.find((t) => t.id === 'drone-1')!;
    const barge1 = weapons.targets.find((t) => t.id === 'barge-1')!;
    disableTargets(weapons, 'drone-1', 'drone-2');

    const onRunway = createInitialState(VLY, 'jet');
    onRunway.position.set(d1b.position.x, 12 + 1.55, d1b.position.z + 1800);
    for (let i = 0; i < Math.round(0.6 / DT); i++) stepWeapons(weapons, onRunway, DT);
    expect(weapons.lockedTargetId).toBeNull();
    expect(selectHudTargetCue(weapons, onRunway)).toBeNull();

    d1b.alive = false;
    d1b.respawnTimer = 999;
    barge1.alive = true;
    barge1.respawnTimer = 0;
    const occluded = airborneJet(barge1.position.x, 22, 450, -240);
    for (let i = 0; i < Math.round(0.6 / DT); i++) stepWeapons(weapons, occluded, DT);
    expect(weapons.lockedTargetId).toBeNull();

    // Manual target cycling & off-boresight cue
    resetWeapons(weapons, 'jet');
    disableTargets(weapons, 'drone-1', 'drone-2');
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
    disableTargets(weapons);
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

    // Close-range attacker triggers Phalanx CIWS AA tracer stream; opening or out-of-range target stays silent
    const outRangeJet = airborneJet(carrier.position.x, CARRIER_DECK_Y + 90, carrier.position.z + 1650, 220);
    stepWeapons(weapons, outRangeJet, DT, undefined, carrier);
    expect(carrier.ciwsFiring).toBe(false);

    const ciwsTargetJet = airborneJet(carrier.position.x, CARRIER_DECK_Y + 90, carrier.position.z + 900, -140);
    stepWeapons(weapons, ciwsTargetJet, DT, undefined, carrier);
    expect(weapons.ciwsWarning).toBe(true);
    expect(carrier.ciwsFiring).toBe(true);
    expect(weapons.ciwsTracers.length).toBeGreaterThan(0);

    // Terrain occlusion across Mt. Pyre blocks CIWS AA line-of-sight unconditionally
    const occludedCarrier = createCarrierState();
    occludedCarrier.position.set(MT_PYRE_POS.x - 600, 0, MT_PYRE_POS.z);
    weapons.carrierHostile = true;
    const mountainBlockedJet = airborneJet(MT_PYRE_POS.x + 600, 220, MT_PYRE_POS.z, -120);
    stepWeapons(weapons, mountainBlockedJet, DT, undefined, occludedCarrier);
    expect(occludedCarrier.ciwsFiring).toBe(false);

    // Close-range salvo penetrates CIWS, damages & sinks CVN-71, then CVN respawns
    resetWeapons(weapons, 'jet');
    disableTargets(weapons);
    const freshCarrier = createCarrierState();
    syncCarrierTarget(weapons, freshCarrier);
    const closeAttacker = airborneJet(
      freshCarrier.position.x,
      CARRIER_DECK_Y + 35,
      freshCarrier.position.z + 520,
      -260,
    );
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

  test('F-16 flares spoof inbound CVN-71 Sea Sparrow SAMs', () => {
    // Ground safety, cooldown, dual salvo spawn, and rearm
    const groundedJet = createInitialState(VLY, 'jet');
    const weapons = createWeaponState('jet');
    expect(deployFlares(weapons, groundedJet)).toBe(false);

    disableTargets(weapons);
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

  test('F-16 dorsal turret leads moving targets, fires in manual/auto modes, and respects peaceful CVN-71', () => {
    // F-16 Jet dorsal turret tracks & leads fast-moving target and destroys it in manual burst mode
    const jet = airborneJet(0, 500, 0, -180);
    const weapons = createWeaponState('jet');
    const bandit = weapons.targets.find((t) => t.kind === 'bandit')!;
    disableTargets(weapons, bandit.id);
    jet.position.set(bandit.position.x, bandit.position.y - 60, bandit.position.z + 520);
    jet.velocity.set(0, 0, 0);

    expect(cycleTarget(weapons, jet)?.id).toBe(bandit.id);
    for (let i = 0; i < Math.round(0.8 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    const rawHoriz = Math.hypot(bandit.position.x - jet.position.x, bandit.position.z - jet.position.z);
    const rawDirX = (bandit.position.x - jet.position.x) / rawHoriz;
    const rawDirZ = (bandit.position.z - jet.position.z) / rawHoriz;
    const leadDotVel =
      (Math.sin(weapons.turretYaw) - rawDirX) * bandit.velocity.x +
      (-Math.cos(weapons.turretYaw) - rawDirZ) * bandit.velocity.z;
    expect(weapons.turretTargetId).toBe(bandit.id);
    expect(leadDotVel).toBeGreaterThan(0.05);

    // Unreachable rapidly receding target (leadT > TURRET_BULLET_LIFE_SEC) must not waste turret ammo
    const farWeapons = createWeaponState('jet');
    const fleeing = farWeapons.targets.find((t) => t.kind === 'bandit')!;
    disableTargets(farWeapons, fleeing.id);
    const shooter = airborneJet(fleeing.position.x, fleeing.position.y - 40, fleeing.position.z + 1500, 680);
    farWeapons.designatedTargetId = fleeing.id;
    toggleTurretMode(farWeapons);
    stepWeapons(farWeapons, shooter, 0.02);
    expect(farWeapons.turretFiring).toBe(false);
    expect(farWeapons.playerBullets.length).toBe(0);

    resetWeapons(weapons, 'jet');
    const drone = weapons.targets.find((t) => t.kind === 'drone')!;
    disableTargets(weapons, drone.id);
    jet.position.set(drone.position.x - 420, drone.position.y - 120, drone.position.z + 580);
    jet.velocity.set(0, 0, -180);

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
    const targetB = jetWeapons.targets.find((t) => t.kind === 'drone')!;
    disableTargets(jetWeapons, targetB.id);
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
    disableTargets(jetWeapons);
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
    const targetTraffic = ambient.traffic.find((t) => t.callsign === 'JANET-52')!;
    const weapons = createWeaponState('jet');
    disableTargets(weapons);

    // Put airborne Jet 260m behind JANET-52 pointing straight at it
    const jetShooter = airborneJet(
      targetTraffic.position.x,
      targetTraffic.position.y,
      targetTraffic.position.z + 260,
      -180,
    );
    const dirToT = new Vector3().copy(targetTraffic.position).sub(jetShooter.position).normalize();
    jetShooter.quaternion.setFromUnitVectors(new Vector3(0, 0, -1), dirToT);
    jetShooter.velocity.copy(dirToT).multiplyScalar(180);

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
    let trafficDownEv: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(4.0 / DT) && targetTraffic.alive; i++) {
      stepAmbient(ambient, jetShooter, DT);
      dirToT.copy(targetTraffic.position).sub(jetShooter.position).normalize();
      jetShooter.quaternion.setFromUnitVectors(new Vector3(0, 0, -1), dirToT);
      jetShooter.velocity.copy(dirToT).multiplyScalar(180);
      jetShooter.position.copy(targetTraffic.position).addScaledVector(dirToT, -220);
      const evs = stepWeapons(weapons, jetShooter, DT, undefined, undefined, false, true, ambient);
      const hit = evs.find((e) => e.type === 'impact' && e.kind === 'traffic');
      if (hit) trafficDownEv = hit;
    }
    expect(targetTraffic.alive).toBe(false);
    expect(trafficDownEv?.type === 'impact' && trafficDownEv.trafficCallsign).toBe(targetTraffic.callsign);
    expect(weapons.friendlyFirePenalty).toContain(targetTraffic.callsign);
    expect(weapons.kills).toBe(0);

    // Unlocked bore AIM-9 shoots down JANET-52, locks out further firing, and resets cleanly
    resetAmbient(ambient);
    resetWeapons(weapons, 'jet');
    disableTargets(weapons);
    const airliner = ambient.traffic.find((t) => t.callsign === 'JANET-52')!;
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
    expect(missileKillEv?.type === 'impact' && missileKillEv.trafficCallsign).toBe('JANET-52');
    expect(weapons.friendlyFirePenalty).toContain('JANET-52');
    expect(fireMissile(weapons, jet)).toBeNull();

    resetAmbient(ambient);
    resetWeapons(weapons, 'jet');
    expect(airliner.alive).toBe(true);
    expect(weapons.friendlyFirePenalty).toBeNull();

    // Active airportTraffic (PACIFIC 412) is also safe from TURRET: AUTO and triggers friendly-fire when manually shot down
    disableTargets(weapons);
    const pacific = ambient.airportTraffic.find((t) => t.callsign === 'PACIFIC 412')!;
    toggleTurretMode(weapons); // auto
    const autoShooter = airborneJet(pacific.position.x - 280, pacific.position.y, pacific.position.z + 160, -140);
    const dirP = new Vector3().copy(pacific.position).sub(autoShooter.position).normalize();
    autoShooter.quaternion.setFromUnitVectors(new Vector3(0, 0, -1), dirP);
    stepWeapons(weapons, autoShooter, DT, undefined, undefined, false, false, ambient);
    expect(weapons.turretFiring).toBe(false);
    expect(pacific.alive).toBe(true);

    toggleTurretMode(weapons); // back to manual
    autoShooter.velocity.copy(dirP).multiplyScalar(140);
    for (let i = 0; i < Math.round(4.0 / DT) && pacific.alive; i++) {
      stepAmbient(ambient, autoShooter, DT);
      dirP.copy(pacific.position).sub(autoShooter.position).normalize();
      autoShooter.quaternion.setFromUnitVectors(new Vector3(0, 0, -1), dirP);
      autoShooter.velocity.copy(dirP).multiplyScalar(140);
      autoShooter.position.copy(pacific.position).addScaledVector(dirP, -220);
      stepWeapons(weapons, autoShooter, DT, undefined, undefined, false, true, ambient);
    }
    expect(pacific.alive).toBe(false);
    expect(weapons.friendlyFirePenalty).toContain('PACIFIC 412');
  });

  test('missile cam tracks launched AIM-9, and turret enforces finite gun ammo before full rearm', () => {
    const weapons = createWeaponState('jet');
    const jet = airborneJet(0, 500, 0, -220);
    expect(getActiveMissileCamTarget(weapons)).toBeNull();

    const m = fireMissile(weapons, jet)!;
    expect(m).not.toBeNull();
    const inFlight = getActiveMissileCamTarget(weapons);
    expect(inFlight).not.toBeNull();
    expect(inFlight?.lingering).toBe(false);
    expect(inFlight!.camPos.distanceTo(m.position)).toBeGreaterThan(5);

    m.position.set(0, -1, -2000);
    stepWeapons(weapons, jet, DT);
    const linger = getActiveMissileCamTarget(weapons);
    expect(linger).not.toBeNull();
    expect(linger?.lingering).toBe(true);

    // Launching a second missile immediately switches missile cam out of linger onto the live missile
    stepWeapons(weapons, jet, MISSILE_COOLDOWN_SEC + 0.02);
    const m2 = fireMissile(weapons, jet)!;
    expect(m2).not.toBeNull();
    const switchedCam = getActiveMissileCamTarget(weapons);
    expect(switchedCam).not.toBeNull();
    expect(switchedCam?.lingering).toBe(false);

    m2.position.set(0, -1, -2000);
    for (let i = 0; i < Math.round(1.5 / DT); i++) {
      stepWeapons(weapons, jet, DT);
    }
    expect(getActiveMissileCamTarget(weapons)).toBeNull();

    // Finite gun ammo stops both manual and auto turret fire, then rearm restores full loadout
    resetWeapons(weapons, 'jet');
    disableTargets(weapons);
    weapons.gunAmmoRemaining = 3;
    let shots = 0;
    for (let i = 0; i < 60; i++) {
      shots += stepWeapons(weapons, jet, 0.05, undefined, undefined, false, true).filter(
        (e) => e.type === 'turret-fire',
      ).length;
    }
    expect(shots).toBe(3);
    expect(weapons.gunAmmoRemaining).toBe(0);
    expect(weapons.turretFiring).toBe(false);

    const drone = weapons.targets.find((t) => t.kind === 'drone')!;
    drone.alive = true;
    jet.position.set(drone.position.x, drone.position.y - 60, drone.position.z + 550);
    toggleTurretMode(weapons);
    let firedWhenDry = false;
    for (let i = 0; i < 20; i++) {
      if (stepWeapons(weapons, jet, 0.05).some((e) => e.type === 'turret-fire')) firedWhenDry = true;
    }
    expect(firedWhenDry).toBe(false);
    expect(weapons.turretTargetId).toBeNull();

    fireMissile(weapons, jet);
    expect(weapons.ammoRemaining).toBe(5);
    rearmWeapons(weapons, 'jet');
    expect([weapons.ammoRemaining, weapons.gunAmmoRemaining, weapons.flaresRemaining]).toEqual([6, 180, 12]);
  });

  test('missiles deflect off Area 52 Monolith and trigger Mt. Pyre volcanic eruption impact', () => {
    const jet = airborneJet(MONOLITH_POS.x, MONOLITH_POS.y + 4, MONOLITH_POS.z + 240, -220);
    const weapons = createWeaponState('jet');
    disableTargets(weapons);

    const mMono = fireMissile(weapons, jet)!;
    expect(mMono).not.toBeNull();
    mMono.age = 0.2;
    mMono.position.set(MONOLITH_POS.x, MONOLITH_POS.y, MONOLITH_POS.z + 10);
    mMono.velocity.set(0, 0, -400);
    const monoEvents = stepWeapons(weapons, jet, 0.05);
    expect(monoEvents.some((e) => e.type === 'impact' && e.kind === 'intercept' && e.special === 'monolith')).toBe(
      true,
    );

    stepWeapons(weapons, jet, MISSILE_COOLDOWN_SEC + 0.05);
    jet.position.set(MT_PYRE_POS.x, 450, MT_PYRE_POS.z);
    const mVolc = fireMissile(weapons, jet)!;
    mVolc.age = 0.2;
    const craterY = getTerrainHeight(MT_PYRE_POS.x, MT_PYRE_POS.z);
    mVolc.position.set(MT_PYRE_POS.x, craterY + 2, MT_PYRE_POS.z);
    mVolc.velocity.set(0, -180, 0);
    const volcEvents = stepWeapons(weapons, jet, 0.05);
    expect(volcEvents.some((e) => e.type === 'impact' && e.kind === 'ground' && e.special === 'volcano')).toBe(true);
  });

  test('evasive bandits deploy decoy flares and initiate defensive break when AIM-9 closes < 1,400 m', () => {
    const weapons = createWeaponState('jet');
    const bandit = weapons.targets.find((t) => t.kind === 'bandit')!;
    disableTargets(weapons, bandit.id);
    expect(bandit.flaresLeft).toBe(2);

    const jet = airborneJet(bandit.position.x, bandit.position.y, bandit.position.z + 900, -260);
    const m = fireMissile(weapons, jet)!;
    expect(m).not.toBeNull();
    m.targetId = bandit.id;
    m.position.set(bandit.position.x, bandit.position.y, bandit.position.z + 800);
    m.velocity.set(0, 0, -450);

    const evs = stepWeapons(weapons, jet, 0.05);
    expect(evs.some((e) => e.type === 'flare-deploy')).toBe(true);
    expect(bandit.flaresLeft).toBe(1);
    expect(bandit.evadeTimerSec).toBeGreaterThan(4.0);
    expect(weapons.flares.length).toBe(3);
    stepWeapons(weapons, jet, 0.05);
    expect(m.targetId).toBe(bandit.id);
    stepWeapons(weapons, jet, 0.05);
    expect(m.targetId?.startsWith('flare:')).toBe(true);

    // Spoofed AIM-9 tracks decoy flare to proximity burst and spares bandit
    let decoyImpact: WeaponEvent | undefined;
    for (let i = 0; i < Math.round(3 / DT) && !decoyImpact; i++) {
      decoyImpact = stepWeapons(weapons, jet, DT).find((e) => e.type === 'impact' && e.kind === 'decoy');
    }
    expect(decoyImpact?.type === 'impact' && decoyImpact.enemyDecoy).toBe(true);
    expect(bandit.alive).toBe(true);

    // Cooling/stale rear bandit flares must not spoof a newly launched AIM-9
    weapons.nextMissileId = 1; // eligible under m.id % 5 < 2
    const freshM = fireMissile(weapons, jet)!;
    expect(freshM).not.toBeNull();
    freshM.targetId = bandit.id;
    freshM.position.set(bandit.position.x, bandit.position.y, bandit.position.z + 800);
    freshM.velocity.set(0, 0, -450);
    weapons.flares.length = 0;
    weapons.flares.push({
      id: 999,
      position: new Vector3(bandit.position.x, bandit.position.y, bandit.position.z + 1000),
      velocity: new Vector3(0, 0, 0),
      age: 2.6,
      life: 3.2,
      active: true,
      decoyTargetId: bandit.id,
    });
    stepWeapons(weapons, jet, 0.05);
    expect(freshM.targetId).toBe(bandit.id);
  });

  test('enforces flare cap eviction, clears dead designated targets while Winchester, and applies CIWS 4-hit shootdown + decay', () => {
    const jet = airborneJet(0, 600, 0, -220);
    const weapons = createWeaponState('jet');
    weapons.flaresRemaining = 40;
    let firstFlareId: number | null = null;
    for (let i = 0; i < MAX_ACTIVE_FLARES; i++) {
      weapons.flareCooldown = 0;
      expect(deployFlares(weapons, jet)).toBe(true);
      if (firstFlareId === null) firstFlareId = weapons.flares[0].id;
    }
    expect(weapons.flares.length).toBe(MAX_ACTIVE_FLARES);
    expect(weapons.flares.some((f) => f.id === firstFlareId)).toBe(false);

    // Winchester aircraft still clears dead designatedTargetId when target is destroyed externally
    const target = weapons.targets.find((t) => t.kind === 'drone')!;
    weapons.designatedTargetId = target.id;
    weapons.ammoRemaining = 0;
    weapons.ammoMask.fill(false);
    target.alive = false;
    target.respawnTimer = 60;
    stepWeapons(weapons, jet, 0.05);
    expect(weapons.designatedTargetId).toBeNull();

    // Hostile CVN-71 CIWS flak decays after 3.5 s without hits and downs the player on the 4th hit
    const carrier = createCarrierState();
    carrier.alertTimer = 40;
    const w = createWeaponState('jet');
    const targetJet = airborneJet(carrier.position.x + 2600, 320, carrier.position.z, 0);
    const spawnDirectTracer = () => {
      w.ciwsTracers.push({
        position: targetJet.position.clone().add(new Vector3(0, 0, 4)),
        velocity: new Vector3(0, 0, -900),
        age: 0,
        life: 1.0,
        active: true,
      });
    };
    spawnDirectTracer();
    spawnDirectTracer();
    stepWeapons(w, targetJet, DT, undefined, carrier);
    expect(w.playerFlakHits).toBe(2);
    expect(targetJet.crashed).toBe(false);

    // Clear of incoming fire for > 3.5 s resets flak hit counter to 0
    for (let i = 0; i < 40; i++) stepWeapons(w, targetJet, 0.1, undefined, carrier);
    expect(w.playerFlakHits).toBe(0);

    // Four fresh direct CIWS hits shoot down the aircraft
    let shootdownEvents: WeaponEvent[] = [];
    for (let hit = 1; hit <= 4; hit++) {
      spawnDirectTracer();
      shootdownEvents = stepWeapons(w, targetJet, DT, undefined, carrier);
    }
    expect(targetJet.crashed).toBe(true);
    expect(targetJet.crashReason).toBe('SHOT DOWN BY CVN-71');
    expect(shootdownEvents.some((e) => e.type === 'impact' && e.kind === 'player')).toBe(true);
  });
});
