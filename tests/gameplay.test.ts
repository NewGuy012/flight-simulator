import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { createAmbientState, resetAmbient, stepAmbient, type AmbientEvent } from '../src/ambient';
import { CARRIER_DECK_Y, CARRIER_ID, createCarrierState } from '../src/carrier';
import { RAD2DEG } from '../src/math';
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
import { createInitialState, stepPhysics } from '../src/physics';
import { createRadioState, getActiveRadioLine, pushRadioCall, resetRadio } from '../src/radio';
import {
  clearReplay,
  createReplayRecorder,
  recordReplayFrame,
  REPLAY_MAX_FRAMES,
  sampleReplayState,
  startReplay,
  stopReplay,
} from '../src/replay';
import { createStuntTracker, resetStuntTracker, stepStunts, type StuntEvent } from '../src/stunts';
import { AIRFIELDS, findRunwayAt, getTerrainHeight } from '../src/terrain';
import { createWeaponState, type WeaponEvent } from '../src/weapons';

const DT = 1 / 120;
const [VLY] = AIRFIELDS;

describe('missions', () => {
  test('spawns prop & jet missions safely with accurate airborne AGL and sweeps gates/landings', () => {
    expect(MISSIONS.filter((m) => m.aircraftId === 'prop').length).toBeGreaterThanOrEqual(3);
    expect(MISSIONS.filter((m) => m.aircraftId === 'jet').length).toBeGreaterThanOrEqual(3);

    for (const m of MISSIONS) {
      const { state } = spawnMissionFlightState(m);
      const groundY = Math.max(0, getTerrainHeight(state.position.x, state.position.z));
      expect(state.position.y).toBeGreaterThanOrEqual(groundY + 1.0);
      if (m.spawn.airborne) {
        expect(state.onGround).toBe(false);
        expect(state.aglFeet).toBeGreaterThan(100);
      }
      for (const step of m.steps) {
        if (step.kind === 'gate') {
          expect(step.gate.y).toBeGreaterThan(Math.max(0, getTerrainHeight(step.gate.x, step.gate.z)) + 40);
        }
      }
    }

    const recon = getMissionById('prop-coastal-recon')!;
    const { state, initialThrottle, initialFlaps } = spawnMissionFlightState(recon);
    const propWeapons = createWeaponState('prop');
    const rt = createMissionRuntime(recon);
    for (let i = 0; i < 120; i++) {
      stepPhysics(state, { pitch: 0, roll: 0, yaw: 0, throttle: initialThrottle, flaps: initialFlaps, brake: false }, DT);
    }
    expect(state.crashed).toBe(false);
    expect(state.stalling).toBe(false);

    for (let s = 0; s < recon.steps.length; s++) {
      const step = recon.steps[s];
      if (step.kind !== 'gate') continue;
      expect(getMissionObjectiveView(rt, state, propWeapons)?.label).toBe(step.gate.label);
      state.position.set(step.gate.x, step.gate.y, step.gate.z - 250);
      const res = stepMission(rt, state, step.gate.x, step.gate.y, step.gate.z + 250, 0.5, []);
      expect(res.stepAdvanced).toBe(true);
      expect(res.justCompleted).toBe(s === recon.steps.length - 1);
    }
    expect(rt.completed).toBe(true);
    expect(formatMissionStepText(rt)).toBe('MISSION COMPLETE');
    expect(formatDuration(83)).toBe('01:23');
  });

  test('enforces landing speed/score, kills, Mach 1.0, thermal climb, escort, and carrier trap', () => {
    const finalMsn = getMissionById('prop-crosswind-final')!;
    const { state: fState } = spawnMissionFlightState(finalMsn);
    const propWeapons = createWeaponState('prop');
    const rtFinal = createMissionRuntime(finalMsn);
    const g = finalMsn.steps[0];
    if (g.kind === 'gate') {
      fState.position.set(g.gate.x, g.gate.y, g.gate.z);
      stepMission(rtFinal, fState, g.gate.x, g.gate.y, g.gate.z + 30, 0.2, []);
    }
    expect(getMissionObjectiveView(rtFinal, fState, propWeapons)?.label).toContain('VLY');
    fState.onGround = true;
    fState.position.set(VLY.cx, VLY.elevation + 1.35, VLY.cz);
    fState.groundspeedKnots = 5;
    fState.lastTouchdown = { fpm: 180, airfieldId: 'VLY', onRunway: true, centerlineErrorM: 2, zoneErrorM: 10, score: 35, grade: 'GREAT' };
    stepMission(rtFinal, fState, fState.position.x, fState.position.y, fState.position.z, 0.5, []);
    expect(rtFinal.completed).toBe(false);
    fState.lastTouchdown.score = 88;
    expect(stepMission(rtFinal, fState, fState.position.x, fState.position.y, fState.position.z, 0.5, []).justCompleted).toBe(true);

    // Kills + Mach gate
    const canyon = getMissionById('jet-mach-canyon')!;
    const { state: cState } = spawnMissionFlightState(canyon);
    const rtCanyon = createMissionRuntime(canyon);
    cState.mach = 0.88;
    for (const s of canyon.steps) {
      if (s.kind !== 'gate') continue;
      cState.position.set(s.gate.x, s.gate.y, s.gate.z);
      stepMission(rtCanyon, cState, s.gate.x, s.gate.y, s.gate.z + 20, 0.2, []);
    }
    expect(rtCanyon.completed).toBe(false);
    expect(formatMissionStepText(rtCanyon)).toContain('Mach 1.0');
    cState.mach = 1.04;
    expect(stepMission(rtCanyon, cState, cState.position.x, cState.position.y, cState.position.z, 0.1, []).justCompleted).toBe(true);

    // Thermal + Escort + Carrier trap
    const ambient = createAmbientState();
    const carrier = createCarrierState();
    const jetWeapons = createWeaponState('jet');

    const thermal = getMissionById('prop-thermal-soar')!;
    const { state: tState } = spawnMissionFlightState(thermal);
    const rtThermal = createMissionRuntime(thermal);
    tState.altitudeFeet = 1800;
    expect(stepMission(rtThermal, tState, tState.position.x, tState.position.y, tState.position.z, 0.5, [], ambient, carrier).stepAdvanced).toBe(true);

    const escort = getMissionById('jet-viper-escort')!;
    const { state: eState } = spawnMissionFlightState(escort);
    const rtEscort = createMissionRuntime(escort);
    ambient.nearestTraffic = { aircraft: ambient.traffic[4], distanceM: 95, relAltFt: 10, clockPos: 3, isFormation: true };
    stepMission(rtEscort, eState, eState.position.x, eState.position.y, eState.position.z, 8.2, [], ambient, carrier);
    expect(rtEscort.stepIndex).toBe(1);

    const trap = getMissionById('jet-carrier-trap')!;
    const { state: trapState } = spawnMissionFlightState(trap);
    const rtTrap = createMissionRuntime(trap);
    const bargeHit: WeaponEvent = { type: 'impact', position: new Vector3(0, 0, -2300), kind: 'target', targetKind: 'barge' };
    stepMission(rtTrap, trapState, trapState.position.x, trapState.position.y, trapState.position.z, 0.5, [bargeHit, bargeHit], ambient, carrier);
    expect(getMissionObjectiveView(rtTrap, trapState, jetWeapons, ambient, carrier)?.label).toBe(`TRAP ${CARRIER_ID}`);
    trapState.onGround = true;
    trapState.onCarrier = true;
    trapState.position.set(carrier.position.x, CARRIER_DECK_Y + 1.55, carrier.position.z);
    trapState.velocity.copy(carrier.velocity);
    trapState.lastTouchdown = { fpm: 320, airfieldId: CARRIER_ID, onRunway: true, centerlineErrorM: 1.5, zoneErrorM: 4, score: 94, carrierWire: 3, grade: 'WIRE 3' };
    expect(stepMission(rtTrap, trapState, trapState.position.x, trapState.position.y, trapState.position.z, 0.2, [], ambient, carrier).justCompleted).toBe(true);

    // New SEAD/Bandit & Carrier Strike missions (non-lethal carrier hit doesn't complete sink step)
    const strike = getMissionById('jet-carrier-strike')!;
    const { state: strikeState } = spawnMissionFlightState(strike);
    const rtStrike = createMissionRuntime(strike);
    const frigHit: WeaponEvent = { type: 'impact', position: new Vector3(0, 0, -3450), kind: 'target', targetKind: 'frigate', destroyed: true };
    stepMission(rtStrike, strikeState, strikeState.position.x, strikeState.position.y, strikeState.position.z, 0.5, [frigHit, frigHit], ambient, carrier);
    expect(rtStrike.stepIndex).toBe(1);
    const cvnScratch: WeaponEvent = { type: 'impact', position: new Vector3(0, 18, -2500), kind: 'target', targetKind: 'carrier', destroyed: false, hpRemaining: 2, maxHp: 3 };
    stepMission(rtStrike, strikeState, strikeState.position.x, strikeState.position.y, strikeState.position.z, 0.5, [cvnScratch], ambient, carrier);
    expect(rtStrike.completed).toBe(false);
    const cvnSink: WeaponEvent = { type: 'impact', position: new Vector3(0, 18, -2500), kind: 'target', targetKind: 'carrier', destroyed: true, hpRemaining: 0, maxHp: 3 };
    expect(stepMission(rtStrike, strikeState, strikeState.position.x, strikeState.position.y, strikeState.position.z, 0.5, [cvnSink], ambient, carrier).justCompleted).toBe(true);

    // Shooting down ambient traffic fails the mission immediately and blocks completion
    const hop = getMissionById('prop-island-hop')!;
    const { state: hopState } = spawnMissionFlightState(hop);
    const rtHop = createMissionRuntime(hop);
    const tfcKill: WeaponEvent = {
      type: 'impact',
      position: new Vector3(0, 420, -200),
      kind: 'traffic',
      trafficCallsign: 'N172V',
      trafficKind: 'ga-prop',
      destroyed: true,
    };
    const failRes = stepMission(rtHop, hopState, hopState.position.x, hopState.position.y, hopState.position.z, 0.2, [tfcKill], ambient, carrier);
    expect(failRes.justFailed).toBe(true);
    expect(rtHop.failed).toBe(true);
    expect(rtHop.failReason).toContain('N172V');
    expect(formatMissionStepText(rtHop)).toContain('FAILED');
    expect(getMissionObjectiveView(rtHop, hopState, jetWeapons, ambient, carrier)).toBeNull();
    expect(stepMission(rtHop, hopState, hopState.position.x, hopState.position.y, hopState.position.z, 0.5, [], ambient, carrier).justCompleted).toBe(false);
    expect(rtHop.completed).toBe(false);
  });
});

describe('ambient traffic, flocks, stunts, replay, and radio', () => {
  test('ambient traffic & flocks orbit safely, bank, strobe, scatter, and compute formation TCAS', () => {
    const ambient = createAmbientState();
    const player = createInitialState(VLY, 'prop');
    for (let i = 0; i < 140; i++) {
      stepAmbient(ambient, player, 1.5);
      for (const t of ambient.traffic) {
        expect(t.position.y).toBeGreaterThan(Math.max(0, getTerrainHeight(t.position.x, t.position.z)) + 75);
      }
      for (const b of ambient.flocks[0].birds) {
        expect(b.position.y).toBeGreaterThanOrEqual(Math.max(0, getTerrainHeight(b.position.x, b.position.z)) + 13);
      }
    }
    expect(findRunwayAt(ambient.flocks[0].center.x, ambient.flocks[0].center.z)).toBeNull();

    // Bank & strobe pulse
    const cw = ambient.traffic.find((t) => t.angularSpeed > 0)!;
    const ccw = ambient.traffic.find((t) => t.angularSpeed < 0)!;
    expect(cw.bankRad).toBeGreaterThan(0);
    expect(ccw.bankRad).toBeLessThan(0);

    // Flock scatter + cooldown
    const flock = ambient.flocks[0];
    const baseSpread = flock.birds.reduce((a, b) => a + b.position.distanceTo(flock.center), 0) / flock.birds.length;
    const jet = createInitialState(VLY, 'jet');
    jet.onGround = false;
    jet.position.copy(flock.center).add(new Vector3(45, 5, 0));
    const events: AmbientEvent[] = [];
    stepAmbient(ambient, jet, 0.05, events);
    expect(events.length).toBe(1);
    jet.position.add(new Vector3(0, 0, -600));
    for (let i = 0; i < 22; i++) stepAmbient(ambient, jet, 0.05, events);
    const scattered = flock.birds.reduce((a, b) => a + b.position.distanceTo(flock.center), 0) / flock.birds.length;
    expect(scattered).toBeGreaterThan(baseSpread * 1.35);
    expect(events.length).toBe(1);

    // Explosion shockwave scatter & formation
    const blastFlock = ambient.flocks[2];
    stepAmbient(ambient, jet, 0.05, events, blastFlock.center.clone().add(new Vector3(200, 0, 0)));
    expect(blastFlock.scatterTimer).toBeGreaterThan(2.0);

    resetAmbient(ambient);
    const lead = ambient.traffic[4];
    jet.headingDeg = ((lead.headingRad * RAD2DEG) % 360 + 360) % 360;
    jet.position.set(lead.position.x - Math.cos(lead.headingRad) * 120, lead.position.y - 10, lead.position.z - Math.sin(lead.headingRad) * 120);
    stepAmbient(ambient, jet, 0.02);
    expect(ambient.nearestTraffic?.isFormation).toBe(true);
    expect(ambient.nearestTraffic?.clockPos).toBe(3);

    resetAmbient(ambient);
    expect(ambient.formationTimeSec).toBe(0);
    expect(ambient.flocksStartled).toBe(0);
  });

  test('aerobatics stunt detector tracks all 7 maneuvers and respects cooldowns', () => {
    const tracker = createStuntTracker();
    const ambient = createAmbientState();
    const jet = createInitialState(VLY, 'jet');
    jet.onGround = false;
    jet.aglFeet = 600;
    jet.mach = 0.42;
    const events: StuntEvent[] = [];

    jet.position.set(62, 55, 160);
    jet.airspeedKnots = 320;
    stepStunts(tracker, jet, ambient, 0.05, events);
    stepStunts(tracker, jet, ambient, 0.05, events);
    expect(events.map((e) => e.kind)).toEqual(['tower-buzz']);

    jet.position.set(0, 500, -1200);
    jet.angularVel.set(0, 0, 3.0);
    for (let i = 0; i < 40; i++) stepStunts(tracker, jet, ambient, 0.05, events);
    jet.angularVel.set(2.5, 0, 0);
    for (let i = 0; i < 50; i++) stepStunts(tracker, jet, ambient, 0.05, events);
    jet.rollDeg = 175;
    jet.aglFeet = 350;
    for (let i = 0; i < 30; i++) stepStunts(tracker, jet, ambient, 0.1, events);
    jet.rollDeg = 0;
    jet.position.set(-2200, 10, -2200);
    jet.aglFeet = 22;
    jet.airspeedKnots = 160;
    for (let i = 0; i < 35; i++) stepStunts(tracker, jet, ambient, 0.1, events);
    jet.mach = 0.9;
    stepStunts(tracker, jet, ambient, 0.1, events);
    jet.mach = 1.04;
    stepStunts(tracker, jet, ambient, 0.1, events);
    ambient.nearestTraffic = { aircraft: ambient.traffic[4], distanceM: 90, relAltFt: 20, clockPos: 3, isFormation: true };
    for (let i = 0; i < 105; i++) stepStunts(tracker, jet, ambient, 0.1, events);

    const kinds = new Set(events.map((e) => e.kind));
    expect(kinds.size).toBe(7);
    resetStuntTracker(tracker);
    expect(tracker.score).toBe(0);
  });

  test('replay recorder wraps 450 frames, interpolates headings across 360/0, and radio throttles cooldowns', () => {
    const rec = createReplayRecorder();
    expect(startReplay(rec)).toBe(false);

    const live = createInitialState(VLY, 'jet');
    live.onGround = false;
    for (let i = 0; i < 18 * 60; i++) {
      const t = i / 60;
      live.position.set(t * 10, 220 + t * 2, -t * 100);
      live.headingDeg = i >= 18 * 60 - 30 ? 10 : 350;
      recordReplayFrame(rec, live, t > 10, 0.4 + t * 0.03, 1 / 60);
    }
    expect(rec.count).toBe(REPLAY_MAX_FRAMES);
    expect(startReplay(rec)).toBe(true);
    expect(rec.flybyCamPos.y).toBeGreaterThanOrEqual(Math.max(0, getTerrainHeight(rec.flybyCamPos.x, rec.flybyCamPos.z)) + 5);

    const out = createInitialState(VLY, 'prop');
    const s0 = sampleReplayState(rec, 0, out);
    const x0 = out.position.x;
    const sEnd = sampleReplayState(rec, rec.durationSec, out);
    expect(out.aircraftId).toBe('jet');
    expect(out.position.x).toBeGreaterThan(x0);
    expect(sEnd.carrierPhase).toBeGreaterThan(s0.carrierPhase);
    expect(sEnd.smokeEnabled).toBe(true);

    stopReplay(rec);
    clearReplay(rec);
    expect(rec.count).toBe(0);

    // Shortest-arc heading wrap across 350 -> 10 passes through 0/360 rather than 180
    live.headingDeg = 350;
    recordReplayFrame(rec, live, false, 0.4, 0.1);
    live.headingDeg = 10;
    recordReplayFrame(rec, live, false, 0.4, 0.1);
    startReplay(rec);
    sampleReplayState(rec, rec.durationSec * 0.5, out);
    expect(out.headingDeg < 15 || out.headingDeg > 345).toBe(true);

    // Radio throttling
    const radio = createRadioState();
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Pattern full!', 1000, 10000, 4000)).toBe(true);
    expect(getActiveRadioLine(radio, 2000)).toBe('VLY TWR: Pattern full!');
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Again!', 3000, 10000, 4000)).toBe(false);
    expect(getActiveRadioLine(radio, 6000)).toBeNull();
    resetRadio(radio);
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Cleared', 4000)).toBe(true);
  });
});
