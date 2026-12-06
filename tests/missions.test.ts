import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { createAmbientState } from '../src/ambient';
import { CARRIER_DECK_Y, CARRIER_ID, createCarrierState } from '../src/carrier';
import {
  createMissionRuntime,
  formatDuration,
  formatMissionStepText,
  getMissionById,
  getMissionObjectiveView,
  MISSIONS,
  spawnMissionFlightState,
  stepMission,
} from '../src/missions';
import { stepPhysics } from '../src/physics';
import { AIRFIELDS, getTerrainHeight } from '../src/terrain';
import { createWeaponState, type WeaponEvent } from '../src/weapons';

const DT = 1 / 120;

describe('missions for prop & jet', () => {
  test('provides distinct missions for both prop and jet with safe terrain clearances', () => {
    const propMissions = MISSIONS.filter((m) => m.aircraftId === 'prop');
    const jetMissions = MISSIONS.filter((m) => m.aircraftId === 'jet');
    expect(propMissions.length).toBeGreaterThanOrEqual(3);
    expect(jetMissions.length).toBeGreaterThanOrEqual(3);

    for (const m of MISSIONS) {
      expect(getMissionById(m.id)?.id).toBe(m.id);
      const { state } = spawnMissionFlightState(m);
      const groundY = Math.max(0, getTerrainHeight(state.position.x, state.position.z));
      expect(state.position.y).toBeGreaterThanOrEqual(groundY + 1.0);
      if (m.spawn.airborne) {
        expect(state.onGround).toBe(false);
        expect(state.position.y).toBeGreaterThan(groundY + 50);
      } else {
        expect(state.onGround).toBe(true);
      }

      for (const step of m.steps) {
        if (step.kind === 'gate') {
          const gGround = Math.max(0, getTerrainHeight(step.gate.x, step.gate.z));
          expect(step.gate.y).toBeGreaterThan(gGround + 40);
        }
      }
    }
  });

  test('prop airborne mission flies stably and sweeps through gates to completion', () => {
    const recon = getMissionById('prop-coastal-recon')!;
    const { state, initialThrottle, initialFlaps } = spawnMissionFlightState(recon);
    const weapons = createWeaponState('prop');
    const rt = createMissionRuntime(recon);

    expect(state.onGround).toBe(false);
    expect(state.airspeedKnots).toBeGreaterThan(80);
    expect(initialThrottle).toBeGreaterThan(0.5);
    expect(initialFlaps).toBe(0);

    // Run 1 second of level trimmed flight
    for (let i = 0; i < 120; i++) {
      stepPhysics(state, { pitch: 0, roll: 0, yaw: 0, throttle: initialThrottle, flaps: initialFlaps, brake: false }, DT);
    }
    expect(state.crashed).toBe(false);
    expect(state.stalling).toBe(false);

    // Traverse all 5 gates via swept segment check
    for (let s = 0; s < recon.steps.length; s++) {
      const step = recon.steps[s];
      if (step.kind !== 'gate') continue;
      const obj = getMissionObjectiveView(rt, state, weapons);
      expect(obj?.isGate).toBe(true);
      expect(obj?.label).toBe(step.gate.label);

      const prevX = step.gate.x;
      const prevY = step.gate.y;
      const prevZ = step.gate.z + 250;
      state.position.set(step.gate.x, step.gate.y, step.gate.z - 250);
      const res = stepMission(rt, state, prevX, prevY, prevZ, 0.5, []);
      expect(res.stepAdvanced).toBe(true);
      expect(res.justCompleted).toBe(s === recon.steps.length - 1);
    }

    expect(rt.completed).toBe(true);
    expect(formatMissionStepText(rt)).toBe('MISSION COMPLETE');
    expect(formatDuration(83)).toBe('01:23');
  });

  test('prop landing mission enforces target runway, speed limit, and minimum score', () => {
    const finalMsn = getMissionById('prop-crosswind-final')!;
    const { state } = spawnMissionFlightState(finalMsn);
    const weapons = createWeaponState('prop');
    const rt = createMissionRuntime(finalMsn);
    const vly = AIRFIELDS.find((a) => a.id === 'VLY')!;

    // Pass ILS gate
    const gate = finalMsn.steps[0];
    expect(gate.kind).toBe('gate');
    if (gate.kind === 'gate') {
      state.position.set(gate.gate.x, gate.gate.y, gate.gate.z);
      stepMission(rt, state, gate.gate.x, gate.gate.y, gate.gate.z + 30, 0.2, []);
      expect(rt.stepIndex).toBe(1);
    }

    const landObj = getMissionObjectiveView(rt, state, weapons);
    expect(landObj?.isGate).toBe(false);
    expect(landObj?.label).toContain('VLY');

    // Too fast or low score on runway must not complete yet
    state.onGround = true;
    state.position.set(vly.cx, vly.elevation + 1.35, vly.cz);
    state.groundspeedKnots = 25;
    state.lastTouchdown = {
      fpm: 180,
      airfieldId: 'VLY',
      onRunway: true,
      centerlineErrorM: 2,
      zoneErrorM: 10,
      score: 88,
      grade: 'GREAT',
    };
    stepMission(rt, state, state.position.x, state.position.y, state.position.z, 0.5, []);
    expect(rt.completed).toBe(false);

    // Slowed cleanly with low score (< 50) still blocks completion
    state.groundspeedKnots = 5;
    state.lastTouchdown.score = 35;
    stepMission(rt, state, state.position.x, state.position.y, state.position.z, 0.5, []);
    expect(rt.completed).toBe(false);

    // Passing score + slow on VLY completes mission
    state.lastTouchdown.score = 88;
    const done = stepMission(rt, state, state.position.x, state.position.y, state.position.z, 0.5, []);
    expect(done.justCompleted).toBe(true);
    expect(rt.completed).toBe(true);
    expect(rt.completionScore).toBe(88);
  });

  test('jet kill and Mach canyon missions track kills, Mach 1.0 requirement, and crash safety', () => {
    const intercept = getMissionById('jet-bay-intercept')!;
    const { state: jetState } = spawnMissionFlightState(intercept);
    const weapons = createWeaponState('jet');
    const rtKills = createMissionRuntime(intercept);

    const droneObj = getMissionObjectiveView(rtKills, jetState, weapons);
    expect(droneObj?.label).toContain('DRONE');

    // Barge kills must NOT count toward drone intercept mission
    const bargeHit: WeaponEvent = { type: 'impact', position: new Vector3(0, 0, -2000), kind: 'target', targetKind: 'barge' };
    const droneHit: WeaponEvent = { type: 'impact', position: new Vector3(0, 500, -2000), kind: 'target', targetKind: 'drone' };

    stepMission(rtKills, jetState, jetState.position.x, jetState.position.y, jetState.position.z, 1, [bargeHit]);
    expect(rtKills.stepKills).toBe(0);

    stepMission(rtKills, jetState, jetState.position.x, jetState.position.y, jetState.position.z, 1, [droneHit, droneHit]);
    expect(rtKills.stepKills).toBe(2);
    expect(rtKills.completed).toBe(false);

    const lastRes = stepMission(rtKills, jetState, jetState.position.x, jetState.position.y, jetState.position.z, 1, [droneHit]);
    expect(lastRes.justCompleted).toBe(true);
    expect(rtKills.completed).toBe(true);

    // Mach Canyon Run requires both all 5 gates AND peak Mach >= 1.0
    const canyon = getMissionById('jet-mach-canyon')!;
    const { state: canyonState } = spawnMissionFlightState(canyon);
    const rtCanyon = createMissionRuntime(canyon);
    canyonState.mach = 0.88;

    for (const s of canyon.steps) {
      if (s.kind !== 'gate') continue;
      canyonState.position.set(s.gate.x, s.gate.y, s.gate.z);
      stepMission(rtCanyon, canyonState, s.gate.x, s.gate.y, s.gate.z + 20, 0.2, []);
    }
    expect(rtCanyon.stepIndex).toBe(canyon.steps.length);
    expect(rtCanyon.completed).toBe(false);
    expect(formatMissionStepText(rtCanyon)).toContain('Mach 1.0');

    // Pushing past Mach 1.0 completes the mission
    canyonState.mach = 1.04;
    const machDone = stepMission(rtCanyon, canyonState, canyonState.position.x, canyonState.position.y, canyonState.position.z, 0.1, []);
    expect(machDone.justCompleted).toBe(true);
    expect(rtCanyon.completed).toBe(true);
  });

  test('new thermal soar, viper escort formation, and carrier trap missions advance and complete cleanly', () => {
    const ambient = createAmbientState();
    const carrier = createCarrierState();

    // 1. Thermal Glider (altitude + VLY landing)
    const thermal = getMissionById('prop-thermal-soar')!;
    const { state: propState } = spawnMissionFlightState(thermal);
    const propWeapons = createWeaponState('prop');
    const rtThermal = createMissionRuntime(thermal);
    expect(getMissionObjectiveView(rtThermal, propState, propWeapons, ambient, carrier)?.label).toContain('1750FT');

    propState.altitudeFeet = 1800;
    const climbRes = stepMission(rtThermal, propState, propState.position.x, propState.position.y, propState.position.z, 0.5, [], ambient, carrier);
    expect(climbRes.stepAdvanced).toBe(true);
    expect(rtThermal.stepIndex).toBe(1);

    // 2. Viper Wingman (formation + drone kills)
    const escort = getMissionById('jet-viper-escort')!;
    const { state: escortState } = spawnMissionFlightState(escort);
    const jetWeapons = createWeaponState('jet');
    const rtEscort = createMissionRuntime(escort);
    expect(getMissionObjectiveView(rtEscort, escortState, jetWeapons, ambient, carrier)?.label).toBe('JOIN VIPER-2');

    ambient.nearestTraffic = {
      aircraft: ambient.traffic[4],
      distanceM: 95,
      relAltFt: 10,
      clockPos: 3,
      isFormation: true,
    };
    stepMission(rtEscort, escortState, escortState.position.x, escortState.position.y, escortState.position.z, 8.2, [], ambient, carrier);
    expect(rtEscort.stepIndex).toBe(1);

    // 3. Strait Carrier Trap (barge kills + CVN landing)
    const trap = getMissionById('jet-carrier-trap')!;
    const { state: trapState } = spawnMissionFlightState(trap);
    const rtTrap = createMissionRuntime(trap);
    const bargeHit: WeaponEvent = { type: 'impact', position: new Vector3(0, 0, -2300), kind: 'target', targetKind: 'barge' };
    stepMission(rtTrap, trapState, trapState.position.x, trapState.position.y, trapState.position.z, 0.5, [bargeHit, bargeHit], ambient, carrier);
    expect(rtTrap.stepIndex).toBe(1);
    expect(getMissionObjectiveView(rtTrap, trapState, jetWeapons, ambient, carrier)?.label).toBe(`TRAP ${CARRIER_ID}`);

    trapState.onGround = true;
    trapState.onCarrier = true;
    trapState.position.set(carrier.position.x, CARRIER_DECK_Y + 1.55, carrier.position.z);
    trapState.velocity.copy(carrier.velocity);
    trapState.lastTouchdown = {
      fpm: 320,
      airfieldId: CARRIER_ID,
      onRunway: true,
      centerlineErrorM: 1.5,
      zoneErrorM: 4,
      score: 94,
      carrierWire: 3,
      grade: 'WIRE 3',
    };
    const trapDone = stepMission(rtTrap, trapState, trapState.position.x, trapState.position.y, trapState.position.z, 0.2, [], ambient, carrier);
    expect(trapDone.justCompleted).toBe(true);
    expect(rtTrap.completed).toBe(true);
  });
});
