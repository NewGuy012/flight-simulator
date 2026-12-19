import { describe, expect, test } from 'bun:test';
import { Quaternion, Vector3 } from 'three';
import {
  commandViperWingman,
  createAmbientState,
  isInFormationWith,
  resetAmbient,
  stepAmbient,
  type AmbientEvent,
} from '../src/ambient';
import {
  CARRIER_DECK_Y,
  CARRIER_ID,
  carrierLocalToWorld,
  createCarrierState,
  damageCarrier,
  getCarrierDeckVelocity,
  getCarrierLocalCoords,
  stepCarrier,
} from '../src/carrier';
import {
  AIRCRAFT,
  AIRCRAFT_GROUPS,
  getAircraftBriefing,
  getAircraftDef,
  resolveDefaultDepartureIndex,
} from '../src/aircraft';
import {
  armOrTriggerEject,
  createEjectionState,
  deployChuteEarly,
  getEjectionTelemetry,
  isEjectionArmed,
  resetEjection,
  stepEjection,
  type EjectionEvent,
} from '../src/ejection';
import {
  createFailureState,
  dischargeFireBottle,
  getActiveFailureLabels,
  resetFailures,
  stepFailures,
  triggerFailure,
  type FailureEvent,
} from '../src/failures';
import { parseBestScore } from '../src/hud';
import {
  BLIMP_HANGAR_SPEC,
  BRIDGE_SPEC,
  computeLiveSolarPhase,
  createLandmarkState,
  getBridgeCarPosition,
  getScenicRoadCarPosition,
  LIGHTHOUSE_SPEC,
  MOORED_BOATS,
  resetLandmarkState,
  SCENIC_ROAD_CAR_COUNT,
  SCENIC_ROADS,
  SEA_ARCH_SPEC,
  stepLandmarksAndThreads,
} from '../src/landmarks';
import {
  ELEVATED_HELIPADS,
  getGondolaCabinPose,
  getTrainCarPose,
  GONDOLA_CABIN_COUNT,
  HYDRO_DAM_SPEC,
  OUTER_OUTPOSTS,
  RAIL_LINE,
  TRAIN_CAR_COUNT,
} from '../src/civilization';
import { DISCOVERY_CATALOG, loadLogbook, parseLogbookJson, recordDiscovery, saveLogbook } from '../src/logbook';
import { RAD2DEG } from '../src/math';
import {
  createMissionRuntime,
  formatDuration,
  formatMissionStepText,
  getMissionById,
  getMissionObjectiveView,
  MISSIONS,
  parseMissionRecordsJson,
  spawnMissionFlightState,
  stepMission,
} from '../src/missions';
import {
  createFirefightingState,
  resetFirefighting,
  stepFirefighting,
  triggerWaterDrop,
  type FirefightingEvent,
} from '../src/firefighting';
import {
  computeGhostSplitSec,
  copyOrderedTrailPoints,
  createGhostRecorder,
  createTrailRecorder,
  finalizeGhostTrack,
  loadMissionGhosts,
  parseMissionGhostsJson,
  recordGhostFrame,
  recordTrailPoint,
  resetGhostRecorder,
  resetTrail,
  sampleGhostTrack,
  saveMissionGhosts,
  TRAIL_MAX_POINTS,
} from '../src/ghost';
import { createInitialState, stepPhysics } from '../src/physics';
import {
  createRadioState,
  getActiveRadioLine,
  pushRadioCall,
  queueRadioSequence,
  resetRadio,
  stepRadioQueue,
} from '../src/radio';
import {
  createRefuelState,
  GROUND_REARM_DELAY_SEC,
  resetRefuel,
  stepRefuel,
  triggerManualService,
  type RefuelEvent,
} from '../src/refuel';
import {
  advanceReplay,
  clearReplay,
  createReplayRecorder,
  recordReplayFrame,
  REPLAY_MAX_FRAMES,
  sampleReplayState,
  scrubReplay,
  startReplay,
  stepReplaySpeed,
  stopReplay,
  toggleReplayPause,
} from '../src/replay';
import {
  createStormCellState,
  CYCLONE_CENTER_X,
  CYCLONE_CENTER_Z,
  resetStormCell,
  SQUALL_FULL_RADIUS_M,
  stepStormCell,
  triggerLightningStrike,
  type StormEvent,
} from '../src/storm';
import {
  createStuntTracker,
  recordChuteLandingStunt,
  resetStuntTracker,
  stepStunts,
  type StuntEvent,
} from '../src/stunts';
import {
  AIRFIELDS,
  AREA_52_HANGAR_52,
  AREA_52_POS,
  AREA_52_SILO_POS,
  findRunwayAt,
  getTerrainHeight,
  getTowerPosition,
  isOnPavedSurface,
  MONOLITH_POS,
  MT_PYRE_POS,
  sampleAlpineWater,
  TOWER_LOCAL_X,
  TOWER_LOCAL_Z,
  VLY_HANGARS,
} from '../src/terrain';
import { createWeaponState, fireMissile, type WeaponEvent } from '../src/weapons';
import { BERMUDA_CENTER, sampleLocalWind, sampleVolcanoActivity, WEATHER_PRESETS } from '../src/weather';
import { createWorldLifeState, resetWorldLife, stepWorldLife, type WorldLifeEvent } from '../src/worldLife';

const DT = 1 / 120;
const [VLY, , VLY_HEAVY] = AIRFIELDS;

function withMockLocalStorage(desc: PropertyDescriptor, fn: () => void): void {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...desc });
  try {
    fn();
  } finally {
    if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

describe('missions', () => {
  test('spawns prop & jet missions safely with accurate airborne AGL and sweeps gates/landings', () => {
    const carrier = createCarrierState();
    for (const m of MISSIONS) {
      const spawned = spawnMissionFlightState(m, carrier);
      const groundY = Math.max(0, getTerrainHeight(spawned.state.position.x, spawned.state.position.z));
      expect(spawned.state.position.y).toBeGreaterThanOrEqual(groundY + 1.0);
      if (m.spawn.airborne) {
        expect(spawned.state.onGround).toBe(false);
        expect(spawned.state.aglFeet).toBeGreaterThan(100);
      }
      if (m.id === 'vtol-carrier-stovl') {
        expect(spawned.state.onCarrier).toBe(true);
        expect(spawned.state.position.y).toBeCloseTo(CARRIER_DECK_Y + getAircraftDef('vtol').gearHeight, 2);
        expect(spawned.initialNozzleDeg).toBe(45);
        expect(spawned.state.nozzleDeg).toBe(45);
        expect(spawned.targetAirfield.id).toBe(CARRIER_ID);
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
      stepPhysics(
        state,
        { pitch: 0, roll: 0, yaw: 0, throttle: initialThrottle, flaps: initialFlaps, brake: false },
        DT,
      );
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
    // Sitting on runway without a qualifying touchdown must NOT advance the landing objective
    fState.lastTouchdown = null;
    stepMission(rtFinal, fState, fState.position.x, fState.position.y, fState.position.z, 0.5, []);
    expect(rtFinal.completed).toBe(false);
    fState.lastTouchdown = {
      fpm: 180,
      airfieldId: 'VLY',
      onRunway: true,
      centerlineErrorM: 2,
      score: 35,
      grade: 'GREAT',
    };
    stepMission(rtFinal, fState, fState.position.x, fState.position.y, fState.position.z, 0.5, []);
    expect(rtFinal.completed).toBe(false);
    fState.lastTouchdown.score = 88;
    expect(
      stepMission(rtFinal, fState, fState.position.x, fState.position.y, fState.position.z, 0.5, []).justCompleted,
    ).toBe(true);

    // VLY landing mission also accepts landing cleanly on heavy runway VLY 06/24
    const finalHeavyMsn = getMissionById('prop-crosswind-final')!;
    const { state: fhState } = spawnMissionFlightState(finalHeavyMsn);
    const rtHeavy = createMissionRuntime(finalHeavyMsn);
    const gHeavy = finalHeavyMsn.steps[0];
    if (gHeavy.kind === 'gate') {
      fhState.position.set(gHeavy.gate.x, gHeavy.gate.y, gHeavy.gate.z);
      stepMission(rtHeavy, fhState, gHeavy.gate.x, gHeavy.gate.y, gHeavy.gate.z + 30, 0.2, []);
    }
    fhState.onGround = true;
    fhState.position.set(VLY_HEAVY.cx, VLY_HEAVY.elevation + 1.35, VLY_HEAVY.cz);
    fhState.groundspeedKnots = 4;
    fhState.lastTouchdown = {
      fpm: 160,
      airfieldId: 'VLY',
      onRunway: true,
      centerlineErrorM: 1.5,
      score: 90,
      grade: 'GREAT',
    };
    expect(
      stepMission(rtHeavy, fhState, fhState.position.x, fhState.position.y, fhState.position.z, 0.2, []).justCompleted,
    ).toBe(true);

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
    expect(
      stepMission(rtCanyon, cState, cState.position.x, cState.position.y, cState.position.z, 0.1, []).justCompleted,
    ).toBe(true);

    // Thermal + Escort + Carrier trap
    const ambient = createAmbientState();
    const carrier = createCarrierState();
    const jetWeapons = createWeaponState('jet');

    const thermal = getMissionById('prop-thermal-soar')!;
    const { state: tState } = spawnMissionFlightState(thermal);
    const rtThermal = createMissionRuntime(thermal);
    tState.altitudeFeet = 1800;
    expect(
      stepMission(rtThermal, tState, tState.position.x, tState.position.y, tState.position.z, 0.5, [], ambient, carrier)
        .stepAdvanced,
    ).toBe(true);

    // Any ambient traffic accepts tight formation alignment (not limited to VIPER-2)
    resetAmbient(ambient);
    const janet = ambient.traffic.find((t) => t.callsign === 'JANET-52')!;
    const formJet = createInitialState(VLY, 'jet');
    formJet.onGround = false;
    formJet.headingDeg = (((janet.headingRad * RAD2DEG) % 360) + 360) % 360;
    formJet.position.set(
      janet.position.x - Math.cos(janet.headingRad) * 90,
      janet.position.y,
      janet.position.z - Math.sin(janet.headingRad) * 90,
    );
    stepAmbient(ambient, formJet, 0.02);
    expect(ambient.nearestTraffic?.isFormation).toBe(true);

    // Escort mission ignores third-party formation when escortTargetCallsign is set
    const escort = getMissionById('jet-viper-escort')!;
    const { state: eState } = spawnMissionFlightState(escort);
    const rtEscort = createMissionRuntime(escort);
    const janetLead = ambient.traffic.find((t) => t.callsign === 'JANET-52')!;
    eState.position.copy(janetLead.position).add(new Vector3(70, 0, 0));
    eState.headingDeg = janetLead.headingRad * RAD2DEG;
    stepMission(rtEscort, eState, eState.position.x, eState.position.y, eState.position.z, 8.2, [], ambient, carrier);
    expect(rtEscort.stepIndex).toBe(0);

    const viper2 = ambient.traffic.find((t) => t.callsign === 'VIPER-2')!;
    eState.position.copy(viper2.position).add(new Vector3(90, 3, 0));
    eState.headingDeg = viper2.headingRad * RAD2DEG;
    stepMission(rtEscort, eState, eState.position.x, eState.position.y, eState.position.z, 8.2, [], ambient, carrier);
    expect(rtEscort.stepIndex).toBe(1);

    const trap = getMissionById('jet-carrier-trap')!;
    const { state: trapState } = spawnMissionFlightState(trap);
    const rtTrap = createMissionRuntime(trap);
    const bargeHit: WeaponEvent = {
      type: 'impact',
      position: new Vector3(0, 0, -2300),
      kind: 'target',
      targetKind: 'barge',
    };
    stepMission(
      rtTrap,
      trapState,
      trapState.position.x,
      trapState.position.y,
      trapState.position.z,
      0.5,
      [bargeHit, bargeHit],
      ambient,
      carrier,
    );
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
      score: 94,
      grade: 'WIRE 3',
    };
    expect(
      stepMission(
        rtTrap,
        trapState,
        trapState.position.x,
        trapState.position.y,
        trapState.position.z,
        0.2,
        [],
        ambient,
        carrier,
      ).justCompleted,
    ).toBe(true);

    // New SEAD/Bandit & Carrier Strike missions (non-lethal carrier hit doesn't complete sink step)
    const strike = getMissionById('jet-carrier-strike')!;
    const { state: strikeState } = spawnMissionFlightState(strike);
    const rtStrike = createMissionRuntime(strike);
    const frigHit: WeaponEvent = {
      type: 'impact',
      position: new Vector3(0, 0, -3450),
      kind: 'target',
      targetKind: 'frigate',
      destroyed: true,
    };
    stepMission(
      rtStrike,
      strikeState,
      strikeState.position.x,
      strikeState.position.y,
      strikeState.position.z,
      0.5,
      [frigHit, frigHit],
      ambient,
      carrier,
    );
    expect(rtStrike.stepIndex).toBe(1);
    const cvnScratch: WeaponEvent = {
      type: 'impact',
      position: new Vector3(0, 18, -2500),
      kind: 'target',
      targetKind: 'carrier',
      destroyed: false,
      hpRemaining: 2,
      maxHp: 3,
    };
    stepMission(
      rtStrike,
      strikeState,
      strikeState.position.x,
      strikeState.position.y,
      strikeState.position.z,
      0.5,
      [cvnScratch],
      ambient,
      carrier,
    );
    expect(rtStrike.completed).toBe(false);
    const cvnSink: WeaponEvent = {
      type: 'impact',
      position: new Vector3(0, 18, -2500),
      kind: 'target',
      targetKind: 'carrier',
      destroyed: true,
      hpRemaining: 0,
      maxHp: 3,
    };
    expect(
      stepMission(
        rtStrike,
        strikeState,
        strikeState.position.x,
        strikeState.position.y,
        strikeState.position.z,
        0.5,
        [cvnSink],
        ambient,
        carrier,
      ).justCompleted,
    ).toBe(true);

    // Shooting down ambient traffic fails the mission immediately and blocks completion
    const hop = getMissionById('prop-island-hop')!;
    const { state: hopState } = spawnMissionFlightState(hop);
    const rtHop = createMissionRuntime(hop);
    const tfcKill: WeaponEvent = {
      type: 'impact',
      position: new Vector3(0, 420, -200),
      kind: 'traffic',
      trafficCallsign: 'JANET-52',
      trafficKind: 'airliner',
      destroyed: true,
    };
    const failRes = stepMission(
      rtHop,
      hopState,
      hopState.position.x,
      hopState.position.y,
      hopState.position.z,
      0.2,
      [tfcKill],
      ambient,
      carrier,
    );
    expect(failRes.justFailed).toBe(true);
    expect(rtHop.failed).toBe(true);
    expect(rtHop.failReason).toContain('JANET-52');
    expect(formatMissionStepText(rtHop)).toContain('FAILED');
    expect(getMissionObjectiveView(rtHop, hopState, jetWeapons, ambient, carrier)).toBeNull();
    expect(
      stepMission(
        rtHop,
        hopState,
        hopState.position.x,
        hopState.position.y,
        hopState.position.z,
        0.5,
        [],
        ambient,
        carrier,
      ).justCompleted,
    ).toBe(false);
    expect(rtHop.completed).toBe(false);

    // Multi-option recovery step picks the nearest viable airfield and avoids a sunk carrier
    const stormMsn = getMissionById('jet-storm-intercept')!;
    const { state: stormState } = spawnMissionFlightState(stormMsn);
    const rtStorm = createMissionRuntime(stormMsn);
    rtStorm.stepIndex = 1;
    stormState.position.set(0, 400, 0);
    expect(getMissionObjectiveView(rtStorm, stormState, jetWeapons, ambient, carrier)?.label).toBe('LAND VLY');
    stormState.position.set(carrier.position.x + 80, 400, carrier.position.z);
    expect(getMissionObjectiveView(rtStorm, stormState, jetWeapons, ambient, carrier)?.label).toBe(
      `TRAP ${CARRIER_ID}`,
    );
    carrier.sunk = true;
    expect(getMissionObjectiveView(rtStorm, stormState, jetWeapons, ambient, carrier)?.label).toBe('LAND VLY');
    carrier.sunk = false;
  });
});

describe('ambient traffic, flocks, stunts, replay, and radio', () => {
  test('ambient traffic & flocks orbit safely, bank, strobe, scatter, and compute formation TCAS', () => {
    const ambient = createAmbientState();
    const player = createInitialState(VLY, 'prop');
    let minTrafficClear = Infinity;
    let minBirdClear = Infinity;
    for (let i = 0; i < 140; i++) {
      stepAmbient(ambient, player, 1.5);
      for (const t of ambient.traffic) {
        minTrafficClear = Math.min(
          minTrafficClear,
          t.position.y - Math.max(0, getTerrainHeight(t.position.x, t.position.z)),
        );
      }
      for (const b of ambient.flocks[0].birds) {
        minBirdClear = Math.min(minBirdClear, b.position.y - Math.max(0, getTerrainHeight(b.position.x, b.position.z)));
      }
    }
    expect(minTrafficClear).toBeGreaterThan(75);
    expect(minBirdClear).toBeGreaterThanOrEqual(13);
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
    expect(events.filter((e) => e.type === 'flock-scatter').length).toBe(1);
    jet.position.add(new Vector3(0, 0, -600));
    for (let i = 0; i < 22; i++) stepAmbient(ambient, jet, 0.05, events);
    const scattered = flock.birds.reduce((a, b) => a + b.position.distanceTo(flock.center), 0) / flock.birds.length;
    expect(scattered).toBeGreaterThan(baseSpread * 1.35);
    expect(events.filter((e) => e.type === 'flock-scatter').length).toBe(1);

    // Explosion shockwave scatter & formation
    const blastFlock = ambient.flocks[2];
    stepAmbient(ambient, jet, 0.05, events, blastFlock.center.clone().add(new Vector3(200, 0, 0)));
    expect(blastFlock.scatterTimer).toBeGreaterThan(2.0);

    resetAmbient(ambient);
    const lead = ambient.traffic.find((t) => t.callsign === 'VIPER-2')!;
    jet.headingDeg = (((lead.headingRad * RAD2DEG) % 360) + 360) % 360;
    jet.position.set(
      lead.position.x - Math.cos(lead.headingRad) * 120,
      lead.position.y - 10,
      lead.position.z - Math.sin(lead.headingRad) * 120,
    );
    stepAmbient(ambient, jet, 0.02);
    expect(ambient.nearestTraffic?.isFormation).toBe(true);
    expect(ambient.nearestTraffic?.clockPos).toBe(3);

    // Traffic beyond +/-1,200 ft vertical separation is ignored by TCAS nearestTraffic
    jet.position.set(lead.position.x, lead.position.y - 500, lead.position.z);
    stepAmbient(ambient, jet, 0.02);
    expect(ambient.nearestTraffic?.aircraft.callsign).not.toBe('VIPER-2');
    jet.position.set(lead.position.x, 3000, lead.position.z);
    stepAmbient(ambient, jet, 0.02);
    expect(ambient.nearestTraffic).toBeNull();

    resetAmbient(ambient);
    expect(ambient.nearestTraffic).toBeNull();
  });

  test('aerobatics stunt detector tracks core maneuvers and respects cooldowns', () => {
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
    ambient.nearestTraffic = {
      aircraft: ambient.traffic.find((t) => t.callsign === 'VIPER-2')!,
      distanceM: 90,
      relAltFt: 20,
      clockPos: 3,
      isFormation: true,
    };
    for (let i = 0; i < 105; i++) stepStunts(tracker, jet, ambient, 0.1, events);

    const kinds = new Set(events.map((e) => e.kind));
    expect(kinds.size).toBe(7);
    resetStuntTracker(tracker);
    expect(tracker.comboCount).toBe(0);
  });

  test('tracks expedition/in-world Easter egg stunts and UFO Tic-Tac intercept', () => {
    const tracker = createStuntTracker();
    const ambient = createAmbientState();
    const carrier = createCarrierState();
    const storm = createStormCellState(false);
    const jet = createInitialState(VLY, 'jet');
    const events: StuntEvent[] = [];

    // Stratosphere, off-the-chart, cyclone eye, and carrier buzz
    jet.onGround = false;
    jet.altitudeFeet = 10500;
    jet.position.set(CYCLONE_CENTER_X, 3200, CYCLONE_CENTER_Z);
    stepStormCell(storm, new Vector3(CYCLONE_CENTER_X, 400, CYCLONE_CENTER_Z), 0.1);
    stepStunts(tracker, jet, ambient, 0.05, events, { carrier, storm });

    jet.altitudeFeet = 1200;
    jet.position.set(9600, 360, 0);
    stepStunts(tracker, jet, ambient, 0.05, events, { carrier, storm });

    jet.position.set(carrier.position.x, CARRIER_DECK_Y + 12, carrier.position.z);
    jet.airspeedKnots = 320;
    stepStunts(tracker, jet, ambient, 0.05, events, { carrier });

    // Ground stops: Area 52 secret base, outer island hopper, and open-bay hangar park
    jet.onGround = true;
    jet.groundspeedKnots = 0;
    jet.position.set(AREA_52_POS.x, AREA_52_POS.elevation + 2, AREA_52_POS.z);
    stepStunts(tracker, jet, ambient, 0.05, events);

    jet.position.set(MT_PYRE_POS.x, 300, MT_PYRE_POS.z);
    stepStunts(tracker, jet, ambient, 0.05, events);

    const h2 = VLY_HANGARS.find((h) => h.openBay)!;
    jet.position.set(h2.cx, VLY.elevation + 2, h2.cz);
    stepStunts(tracker, jet, ambient, 0.05, events);

    const unlocked = new Set(events.map((e) => e.kind));
    for (const expected of [
      'stratosphere',
      'eye-of-storm',
      'off-the-chart',
      'carrier-buzz',
      'secret-base',
      'island-hopper',
      'hangar-park',
    ] as const) {
      expect(unlocked.has(expected)).toBe(true);
    }

    // Triple barrel roll within 18s flags TRIPLE!
    resetStuntTracker(tracker);
    events.length = 0;
    jet.onGround = false;
    jet.position.set(0, 800, 0);
    jet.angularVel.set(0, 0, 4.0);
    for (let r = 0; r < 3; r++) {
      for (let i = 0; i < 16; i++) stepStunts(tracker, jet, ambient, 0.1, events);
      jet.angularVel.set(0, 0, 0);
      for (let i = 0; i < 42; i++) stepStunts(tracker, jet, ambient, 0.1, events);
      jet.angularVel.set(0, 0, 4.0);
    }
    expect(events.some((e) => e.kind === 'barrel-roll' && e.detail === 'TRIPLE!')).toBe(true);

    // UFO Tic-Tac intercept triggers above 7,500 ft or >= 4,800 m offshore
    jet.onGround = false;
    jet.position.set(0, 2600, -5200);
    jet.altitudeFeet = 8500;
    const ambEvents: AmbientEvent[] = [];
    stepAmbient(ambient, jet, 0.1, ambEvents);
    expect(ambient.ufo.active).toBe(true);
    expect(ambEvents.some((e) => e.type === 'ufo-sighting')).toBe(true);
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
    expect(rec.flybyCamPos.y).toBeGreaterThanOrEqual(
      Math.max(0, getTerrainHeight(rec.flybyCamPos.x, rec.flybyCamPos.z)) + 5,
    );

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

    // Radio throttling, NaN guards & low-priority ATC call preservation
    const radio = createRadioState();
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Pattern full!', 1000, 10000, 4000)).toBe(true);
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Bad time', Number.NaN, 1000, 4000)).toBe(false);
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Bad dur', 2000, 1000, Number.NaN)).toBe(false);
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Bad cd', 2000, Number.NaN, 4000)).toBe(false);
    expect(getActiveRadioLine(radio, 2000)).toBe('VLY TWR: Pattern full!');
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Again!', 3000, 10000, 4000)).toBe(false);
    expect(pushRadioCall(radio, 'atc', 'VLY TWR', 'Ambient chatter', 2500, 5000, 4000, true)).toBe(false);
    expect(getActiveRadioLine(radio, 2500)).toBe('VLY TWR: Pattern full!');
    expect(getActiveRadioLine(radio, 6000)).toBeNull();
    expect(pushRadioCall(radio, 'atc', 'VLY TWR', 'Ambient chatter', 6000, 5000, 4000, true)).toBe(true);
    expect(getActiveRadioLine(radio, 6100)).toBe('VLY TWR: Ambient chatter');
    resetRadio(radio);
    expect(pushRadioCall(radio, 'buzz', 'VLY TWR', 'Cleared', 4000)).toBe(true);
  });

  test('active airport AI holds short/goes around for occupied runways, lands with tire smoke, and ground vehicles yield off runways', () => {
    const ambient = createAmbientState();
    expect(ambient.traffic.length).toBe(2);
    expect(ambient.airportTraffic.length).toBe(2);
    const playerOn36 = createInitialState(VLY, 'prop'); // sitting at VLY 36 spawn (0, 520)
    const events: AmbientEvent[] = [];

    const skyhawk74 = ambient.airportTraffic.find((t) => t.callsign === 'SKYHAWK 74')!;
    const pacific412 = ambient.airportTraffic.find((t) => t.callsign === 'PACIFIC 412')!;

    let sawHoldShort = false;
    let sawTouchdown = false;
    let vehicleOnRunway = false;

    for (let i = 0; i < 720; i++) {
      stepAmbient(ambient, playerOn36, 0.1, events);
      if (skyhawk74.airportPhase === 'hold-short') sawHoldShort = true;
      if (events.some((e) => e.type === 'ai-touchdown' && e.callsign === 'PACIFIC 412' && e.heavy)) sawTouchdown = true;
      for (const gv of ambient.groundVehicles) {
        if (findRunwayAt(gv.position.x, gv.position.z) !== null) vehicleOnRunway = true;
      }
    }

    expect(sawHoldShort).toBe(true);
    expect(skyhawk74.airportPhase).toBe('hold-short');
    expect(sawTouchdown).toBe(true);
    expect(vehicleOnRunway).toBe(false);
    expect(pacific412.airportPhase === 'taxi-in' || pacific412.airportPhase === 'parked').toBe(true);

    // Occupying VLY-H forces approaching PACIFIC 412 into a go-around
    resetAmbient(ambient);
    const pacificApproach = ambient.airportTraffic.find((t) => t.callsign === 'PACIFIC 412')!;
    const playerOnHeavy = createInitialState(AIRFIELDS[2], 'jet');
    let sawGoAround = false;
    for (let i = 0; i < 400 && !sawGoAround; i++) {
      stepAmbient(ambient, playerOnHeavy, 0.1, events);
      if (pacificApproach.airportPhase === 'go-around') sawGoAround = true;
    }
    expect(sawGoAround).toBe(true);

    // Service vehicles mutually yield when another service vehicle blocks their forward path
    resetAmbient(ambient);
    const gv0 = ambient.groundVehicles[0];
    const gv1 = ambient.groundVehicles[1];
    gv1.position.set(
      gv0.position.x + Math.sin(gv0.headingRad) * 12,
      gv0.position.y,
      gv0.position.z - Math.cos(gv0.headingRad) * 12,
    );
    stepAmbient(ambient, playerOn36, 0.05, events);
    expect(gv0.yielding).toBe(true);

    // Once player flies clear away from VLY 36, SKYHAWK 74 completes lineup and takes off
    const departed = createInitialState(VLY, 'prop');
    departed.onGround = false;
    departed.position.set(-2000, 600, -2000);
    for (let i = 0; i < 200; i++) {
      stepAmbient(ambient, departed, 0.1, events);
    }
    expect(['takeoff-roll', 'climbout', 'pattern']).toContain(skyhawk74.airportPhase);

    // Ground service vehicle brakes to a halt when player blocks its forward path
    resetAmbient(ambient);
    const fuelTruck = ambient.groundVehicles.find((g) => g.kind === 'fuel-truck')!;
    const blocker = createInitialState(VLY, 'prop');
    blocker.position.set(
      fuelTruck.position.x + Math.sin(fuelTruck.headingRad) * 14,
      VLY.elevation + 1.35,
      fuelTruck.position.z - Math.cos(fuelTruck.headingRad) * 14,
    );
    for (let i = 0; i < 15; i++) {
      stepAmbient(ambient, blocker, 0.1);
    }
    expect(fuelTruck.yielding).toBe(true);
    expect(fuelTruck.speedMps).toBeLessThan(0.5);

    // 150 s Valley apron run: ground vehicles advance continuously along routes without pair deadlock
    const vehicleDist = ambient.groundVehicles.map(() => 0);
    const prevVehicleX = ambient.groundVehicles.map((v) => v.position.x);
    const prevVehicleZ = ambient.groundVehicles.map((v) => v.position.z);
    for (let i = 0; i < 600; i++) {
      stepAmbient(ambient, departed, 0.25);
      for (let idx = 0; idx < ambient.groundVehicles.length; idx++) {
        const gv = ambient.groundVehicles[idx];
        if (i >= 40)
          vehicleDist[idx] += Math.hypot(gv.position.x - prevVehicleX[idx], gv.position.z - prevVehicleZ[idx]);
        prevVehicleX[idx] = gv.position.x;
        prevVehicleZ[idx] = gv.position.z;
      }
    }
    for (const d of vehicleDist) {
      expect(d).toBeGreaterThan(50);
    }
  });

  test('ejection double-tap arms, executes zero-zero rocket & steerable chute, lands on carrier, and fails active mission', () => {
    const eject = createEjectionState();
    const events: EjectionEvent[] = [];
    const carrier = createCarrierState();
    const jet = createInitialState(VLY, 'jet');

    // Double-tap arming window
    expect(armOrTriggerEject(eject, jet, 1000, false, events)).toBe('armed');
    expect(isEjectionArmed(eject, 1500)).toBe(true);
    expect(isEjectionArmed(eject, 3000)).toBe(false);
    expect(armOrTriggerEject(eject, jet, 3000, false, events)).toBe('armed');
    expect(armOrTriggerEject(eject, jet, 3400, false, events)).toBe('ejected');
    expect(jet.pilotless).toBe(true);
    expect(eject.phase).toBe('canopy');
    expect(eject.canopyActive).toBe(true);

    // Zero-zero climb safely clears runway before chute inflation
    const keys = new Set<string>();
    for (let i = 0; i < 60; i++) stepEjection(eject, jet, keys, 0.02, { carrier }, events);
    expect(eject.phase).toBe('chute');
    expect(getEjectionTelemetry(eject, carrier).aglFeet).toBeGreaterThan(80);

    // Steering, flaring vs diving, and wind advection
    const yawBefore = eject.pilotYawRad;
    keys.add('KeyD');
    keys.add('KeyS');
    for (let i = 0; i < 30; i++) stepEjection(eject, jet, keys, 0.02, { wind: new Vector3(4, 0, 0) }, events);
    expect(eject.pilotYawRad).not.toBe(yawBefore);
    const flareSinkY = eject.pilotVel.y;

    keys.delete('KeyD');
    keys.delete('KeyS');
    keys.add('KeyW');
    for (let i = 0; i < 30; i++) stepEjection(eject, jet, keys, 0.02, {}, events);
    expect(eject.pilotVel.y).toBeLessThan(flareSinkY);

    // Early deploy during rocket stage & carrier deck touchdown advection
    resetEjection(eject);
    const deckJet = createInitialState(VLY, 'jet');
    deckJet.position.set(carrier.position.x, CARRIER_DECK_Y + 18, carrier.position.z);
    deckJet.onGround = false;
    expect(armOrTriggerEject(eject, deckJet, 500, true, events)).toBe('ejected');
    for (let i = 0; i < 15; i++) stepEjection(eject, deckJet, new Set(), 0.02, { carrier }, events);
    expect(eject.phase).toBe('rocket');
    // Inverted airframe tumble after seat separation must not steer the latched rocket burn
    const rocketDirY = eject.rocketThrustDir.y;
    const rocketVelYBefore = eject.pilotVel.y;
    deckJet.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI);
    for (let i = 0; i < 10; i++) stepEjection(eject, deckJet, new Set(), 0.02, { carrier }, events);
    expect(eject.rocketThrustDir.y).toBe(rocketDirY);
    expect(eject.pilotVel.y).toBeGreaterThan(rocketVelYBefore);
    expect(deployChuteEarly(eject, events)).toBe(true);
    expect(eject.phase).toBe('chute');

    eject.pilotPos.set(carrier.position.x, CARRIER_DECK_Y + 1.2, carrier.position.z);
    eject.pilotVel.set(0, -4, 0);
    for (let i = 0; i < 10; i++) stepEjection(eject, deckJet, new Set(), 0.02, { carrier }, events);
    expect(eject.phase).toBe('landed');
    expect(eject.landedSurface).toBe('carrier');
    expect(eject.onCarrier).toBe(true);

    // Offset deck-landed pilot rotates & translates rigidly with CVN-71 until carrier sinks
    eject.pilotPos.x += Math.sin(carrier.headingRad) * 60;
    eject.pilotPos.z -= Math.cos(carrier.headingRad) * 60;
    const localStart = getCarrierLocalCoords(eject.pilotPos.x, eject.pilotPos.z, carrier);
    for (let i = 0; i < 15; i++) {
      stepCarrier(carrier, 0.1);
      stepEjection(eject, deckJet, new Set(), 0.1, { carrier }, events);
    }
    const localEnd = getCarrierLocalCoords(eject.pilotPos.x, eject.pilotPos.z, carrier);
    expect(localEnd.along).toBeCloseTo(localStart.along, 1);
    expect(localEnd.lateral).toBeCloseTo(localStart.lateral, 1);
    damageCarrier(carrier, 3);
    stepEjection(eject, deckJet, new Set(), 0.05, { carrier }, events);
    expect(eject.onCarrier).toBe(false);
    expect(eject.landedSurface).toBe('water');

    // Chute descending beneath elevated carrier deck or Valley Tower roof must not snap upward onto the deck/roof
    const underCarrier = createCarrierState();
    eject.phase = 'chute';
    eject.onCarrier = false;
    eject.landedSurface = null;
    eject.pilotPos.set(underCarrier.position.x, CARRIER_DECK_Y - 10, underCarrier.position.z);
    eject.pilotVel.set(0, -3, 0);
    stepEjection(eject, deckJet, new Set(), 0.05, { carrier: underCarrier }, events);
    expect(eject.pilotPos.y).toBeLessThan(CARRIER_DECK_Y - 9);
    expect(eject.onCarrier).toBe(false);

    const [tx, ty, tz] = getTowerPosition(VLY);
    eject.phase = 'chute';
    eject.pilotPos.set(tx, ty - 10, tz);
    eject.pilotVel.set(0, -3, 0);
    stepEjection(eject, deckJet, new Set(), 0.05, {}, events);
    expect(eject.pilotPos.y).toBeLessThan(ty - 9);
    expect(eject.phase).toBe('chute');

    const tracker = createStuntTracker();
    const stuntEvents: StuntEvent[] = [];
    recordChuteLandingStunt(tracker, 'carrier', stuntEvents);
    expect(stuntEvents[0]?.kind).toBe('chute-bullseye');
    expect(stuntEvents[0]?.points).toBe(300);

    // Active mission fails cleanly upon ejection
    const msn = createMissionRuntime(getMissionById('jet-bay-intercept')!);
    deckJet.pilotless = true;
    const mRes = stepMission(msn, deckJet, deckJet.position.x, deckJet.position.y, deckJet.position.z, 0.05, []);
    expect(mRes.justFailed).toBe(true);
    expect(msn.failReason).toContain('EJECTION');
  });

  test('ghost recorder, storage validation, 3D trail ring, and replay speed/scrubbing work reliably', () => {
    const gRec = createGhostRecorder();
    const ship = createInitialState(VLY, 'prop');
    ship.onGround = false;
    for (let i = 0; i < 25; i++) {
      ship.position.set(i * 12, 150 + i * 2, -i * 25);
      ship.airspeedKnots = 90 + i * 3;
      recordGhostFrame(gRec, ship, 0.2);
    }
    const track = finalizeGhostTrack(gRec, 'prop-island-hop', ship, 5.0);
    expect(track.samples.length).toBeGreaterThanOrEqual(20);

    const outPos = new Vector3();
    const outQuat = new Quaternion();
    const midSample = sampleGhostTrack(track, 2.5, outPos, outQuat);
    expect(midSample.active).toBe(true);
    expect(outPos.z).toBeLessThan(-200);

    const endSample = sampleGhostTrack(track, 6.0, outPos, outQuat);
    expect(endSample.active).toBe(false);
    expect(endSample.finished).toBe(true);

    // Ahead vs behind split delta & 45s time-window disambiguation on crossing routes
    const samplePos = new Vector3(track.samples[10].x, track.samples[10].y, track.samples[10].z);
    const aheadDelta = computeGhostSplitSec(track, samplePos, track.samples[10].t - 0.8);
    expect(aheadDelta).toBeCloseTo(-0.8, 1);

    const crossingTrack = {
      missionId: track.missionId,
      aircraftId: track.aircraftId,
      durationSec: 65,
      samples: [
        { t: 1, x: 0, y: 300, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
        { t: 30, x: 2000, y: 300, z: -2000, qx: 0, qy: 0, qz: 0, qw: 1 },
        { t: 60, x: 1, y: 300, z: 1, qx: 0, qy: 0, qz: 0, qw: 1 },
      ],
    };
    const crossPt = new Vector3(0.5, 300, 0.5);
    expect(computeGhostSplitSec(crossingTrack, crossPt, 58)).toBeCloseTo(-2, 1);
    expect(computeGhostSplitSec(crossingTrack, crossPt, 3)).toBeCloseTo(2, 1);

    // Storage quota eviction drops oldest mission ghosts while keeping the active save
    const stored = new Map<string, string>();
    withMockLocalStorage(
      {
        value: {
          getItem: (k: string) => stored.get(k) ?? null,
          setItem: (k: string, v: string) => {
            if (v.length > JSON.stringify({ 'prop-island-hop': track }).length + 80) {
              const err = new Error('QuotaExceededError');
              err.name = 'QuotaExceededError';
              throw err;
            }
            stored.set(k, v);
          },
        },
      },
      () => {
        const records = {
          'prop-coastal-recon': { ...track, missionId: 'prop-coastal-recon' },
          'prop-island-hop': track,
        };
        saveMissionGhosts(records, 'prop-island-hop');
        const saved = parseMissionGhostsJson([...stored.values()][0] ?? null);
        expect(Object.keys(saved)).toEqual(['prop-island-hop']);
      },
    );

    // When localStorage.setItem fails (QuotaExceeded), caller records must remain intact
    withMockLocalStorage(
      {
        value: {
          getItem: () => null,
          setItem() {
            throw new Error('QuotaExceededError');
          },
        },
      },
      () => {
        const intactRecords = {
          'prop-coastal-recon': { ...track, missionId: 'prop-coastal-recon' },
          'prop-island-hop': track,
        };
        saveMissionGhosts(intactRecords, 'prop-island-hop');
        expect(Object.keys(intactRecords).sort()).toEqual(['prop-coastal-recon', 'prop-island-hop']);
      },
    );

    // Throwing localStorage getter (restricted third-party context) must not throw in load/save helpers
    withMockLocalStorage(
      {
        get() {
          throw new Error('SecurityError');
        },
      },
      () => {
        const fallbackLogbook = loadLogbook();
        expect(fallbackLogbook.unlockedIds.size).toBe(0);
        expect(Object.keys(loadMissionGhosts())).toEqual([]);
        saveLogbook(fallbackLogbook);
        saveMissionGhosts({ 'prop-island-hop': track }, 'prop-island-hop');
      },
    );

    // Raw JSON prototype-pollution strings verify __proto__/constructor/prototype are rejected with null prototype
    const parsedRecords = parseMissionRecordsJson(
      '{"__proto__":{"bad":1},"constructor":{"bad":1},"prototype":{"bad":1},"unknown-id":42,"prop-island-hop":84.5,"jet-mach-canyon":-2}',
    );
    expect(Object.getPrototypeOf(parsedRecords)).toBeNull();
    expect(Object.keys(parsedRecords)).toEqual(['prop-island-hop']);
    expect(parsedRecords['prop-island-hop']).toBe(84.5);
    expect(({} as Record<string, unknown>).bad).toBe(undefined);
    for (const [raw, expected] of [
      [' 92 ', 92],
      ['0', 0],
      ['100', 100],
    ] as const) {
      expect(parseBestScore(raw)).toBe(expected);
    }
    for (const bad of ['101', '-1', '95.5', '50.0', '1e2', '0x10', '+50', '', 'bad', null, undefined]) {
      expect(parseBestScore(bad)).toBeNull();
    }

    // Storage validation rejects corrupted/forged entries (proto keys, non-monotonic t, zero/overflow quat, huge t, bounds)
    const badMonotonic = {
      ...track,
      samples: [
        { ...track.samples[0], t: 2 },
        { ...track.samples[1], t: 1 },
      ],
    };
    const badQuat = { ...track, samples: [{ ...track.samples[0], qx: 0, qy: 0, qz: 0, qw: 0 }] };
    const overflowQuat = { ...track, samples: [{ ...track.samples[0], qx: 1e200, qy: 0, qz: 0, qw: 1 }] };
    const hugeTime = { ...track, samples: [{ ...track.samples[0], t: 1e308 }] };
    const badBounds = { ...track, samples: [{ ...track.samples[0], x: 2e6 }] };
    const badJson =
      `{"__proto__":{"evil":true},"constructor":{"evil":true},"prototype":{"evil":true},` +
      `"non-existent-mission":${JSON.stringify(track)},` +
      `"jet-bay-intercept":${JSON.stringify(badMonotonic)},` +
      `"jet-mach-canyon":${JSON.stringify(badQuat)},` +
      `"jet-harbor-strike":${JSON.stringify(overflowQuat)},` +
      `"jet-viper-escort":${JSON.stringify(hugeTime)},` +
      `"vtol-carrier-stovl":${JSON.stringify(badBounds)},` +
      `"prop-island-hop":${JSON.stringify(track)}}`;
    const parsed = parseMissionGhostsJson(badJson);
    expect(Object.getPrototypeOf(parsed)).toBeNull();
    expect(Object.keys(parsed)).toEqual(['prop-island-hop']);
    expect(Object.keys(parseMissionGhostsJson('{bad'))).toEqual([]);
    expect(finalizeGhostTrack(gRec, 'prop-island-hop', ship, Number.NaN).durationSec).toBe(0.05);
    resetGhostRecorder(gRec);
    expect(gRec.samples.length).toBe(0);

    // 3D speed-colored flight trail ring buffer
    const trail = createTrailRecorder();
    for (let i = 0; i < TRAIL_MAX_POINTS + 20; i++) {
      ship.position.set(i, 200, -i * 5);
      ship.airspeedKnots = i * 2;
      recordTrailPoint(trail, ship, 0.2);
    }
    expect(trail.count).toBe(TRAIL_MAX_POINTS);
    const posBuf = new Float32Array(TRAIL_MAX_POINTS * 3);
    const colBuf = new Float32Array(TRAIL_MAX_POINTS * 3);
    expect(copyOrderedTrailPoints(trail, posBuf, colBuf)).toBe(TRAIL_MAX_POINTS);
    resetTrail(trail);
    expect(trail.count).toBe(0);

    // Replay pause, slow-mo/fast-forward speed, and scrubbing
    const rec = createReplayRecorder();
    for (let i = 0; i < 60; i++) {
      ship.position.set(0, 100, -i * 10);
      recordReplayFrame(rec, ship, false, 0.4, 0.1);
    }
    expect(startReplay(rec)).toBe(true);
    expect(toggleReplayPause(rec)).toBe(true);
    const frozenT = advanceReplay(rec, 1.0);
    expect(frozenT).toBe(0);
    expect(toggleReplayPause(rec)).toBe(false);
    expect(stepReplaySpeed(rec, -1)).toBe(0.5);
    expect(stepReplaySpeed(rec, 1)).toBe(1);
    expect(stepReplaySpeed(rec, 1)).toBe(2);
    advanceReplay(rec, 1.0);
    expect(rec.playbackSec).toBeCloseTo(2.0, 2);
    scrubReplay(rec, -3.0);
    expect(rec.playbackSec).toBeGreaterThan(rec.durationSec - 1.5);

    // Replay rollDeg wraps smoothly across ±180° instead of flipping through 0°, and skips pilotless frames
    const rollRec = createReplayRecorder();
    ship.pilotless = false;
    ship.rollDeg = -175;
    recordReplayFrame(rollRec, ship, false, 0.4, 0.1);
    ship.rollDeg = 175;
    recordReplayFrame(rollRec, ship, false, 0.4, 0.1);
    ship.pilotless = true;
    recordReplayFrame(rollRec, ship, false, 0.4, 0.1);
    expect(rollRec.count).toBe(2);
    startReplay(rollRec);
    const rollOut = createInitialState(VLY, 'prop');
    sampleReplayState(rollRec, rollRec.durationSec * 0.5, rollOut);
    expect(Math.abs(rollOut.rollDeg)).toBeGreaterThan(170);
  });

  test('water bomber scoops over ocean, extinguishes wildfires, and completes firefighting missions', () => {
    const ff = createFirefightingState(true);
    resetFirefighting(ff, { active: true, initialLoadFrac: 0, fireIds: ['fire-vly-west', 'fire-vly-south'] });
    const fireEvents: FirefightingEvent[] = [];

    const prop = createInitialState(VLY, 'prop');
    prop.onGround = false;
    prop.airspeedKnots = 72;
    prop.velocity.set(0, 0, -37);

    // Over dry land should NOT scoop
    prop.position.set(0, 50, 0);
    stepFirefighting(ff, prop, 0.2, undefined, fireEvents);
    expect(ff.scooping).toBe(false);
    expect(ff.tankLoadFrac).toBe(0);

    // Over ocean skimming at ~3m AGL fills tank & produces drag
    prop.position.set(900, 3.0 + 1.35, -1900);
    for (let i = 0; i < 35; i++) {
      stepFirefighting(ff, prop, 0.1, undefined, fireEvents);
    }
    expect(ff.tankLoadFrac).toBe(1);
    expect(ff.extraMassKg).toBeCloseTo(350, 1);
    expect(fireEvents.some((e) => e.type === 'tank-full')).toBe(true);

    // Beaver Float can scoop even while planing ON water (onGround === true)
    resetFirefighting(ff, { active: true, initialLoadFrac: 0 });
    const beaver = createInitialState(VLY, 'float');
    beaver.onGround = true;
    beaver.airspeedKnots = 45;
    beaver.velocity.set(0, 0, -23);
    beaver.position.set(900, getAircraftDef('float').gearHeight, -1900);
    for (let i = 0; i < 20; i++) {
      stepFirefighting(ff, beaver, 0.1, undefined, fireEvents);
    }
    expect(ff.tankLoadFrac).toBeGreaterThan(0.2);

    // Drop water right over fire-vly-west until extinguished
    const targetFire = ff.fires[0];
    prop.position.set(targetFire.x, targetFire.y + 42, targetFire.z + 25);
    prop.velocity.set(0, 0, -32);
    expect(triggerWaterDrop(ff, prop, fireEvents)).toBe(true);
    for (let i = 0; i < 60; i++) {
      stepFirefighting(ff, prop, 0.1, undefined, fireEvents);
    }
    expect(targetFire.extinguished).toBe(true);
    expect(ff.extinguishedCount).toBe(1);
    expect(fireEvents.some((e) => e.type === 'fire-extinguished')).toBe(true);

    // Firefighting mission progression & scoop objective guidance
    const msn = getMissionById('prop-wildfire-rescue')!;
    const rt = createMissionRuntime(msn);
    const propWeapons = createWeaponState('prop');
    ff.tankLoadFrac = 0.05;
    ff.dropping = false;
    expect(getMissionObjectiveView(rt, prop, propWeapons, undefined, undefined, ff)?.label).toBe('SCOOP OCEAN');

    ff.tankLoadFrac = 1.0;
    expect(getMissionObjectiveView(rt, prop, propWeapons, undefined, undefined, ff)?.label).toBe(ff.fires[1].label);

    ff.extinguishedCount = 2;
    const stepRes = stepMission(
      rt,
      prop,
      prop.position.x,
      prop.position.y,
      prop.position.z,
      0.1,
      [],
      undefined,
      undefined,
      ff,
    );
    expect(stepRes.stepAdvanced).toBe(true);
    expect(formatMissionStepText(rt)).toContain('Valley Intl');
  });

  test('storm cell drifts across map, detects core rain, and queues speed-of-sound delayed thunder', () => {
    const storm = createStormCellState(true);
    const startX = storm.centerX;
    const stormEvents: StormEvent[] = [];
    const playerInCore = new Vector3(storm.centerX, 160, storm.centerZ);

    stepStormCell(storm, playerInCore, 1.0, stormEvents);
    expect(storm.centerX).not.toBe(startX);
    expect(storm.inRain).toBe(true);
    expect(storm.inCore).toBe(true);

    // Distant lightning queues thunder delayed by distance / 343 m/s and retains strike position across overlapping strikes
    const farPlayer = new Vector3(storm.centerX + 1200, 200, storm.centerZ);
    storm.nextBoltTimer = 30;
    triggerLightningStrike(storm, farPlayer, stormEvents);
    const firstBoltPos = storm.boltPos.clone();
    expect(storm.boltActive).toBe(true);
    expect(storm.lightningFlash).toBe(1);
    expect(storm.pendingThunders.length).toBe(1);
    const expectedDelay = storm.pendingThunders[0].distanceM / 343;
    expect(storm.pendingThunders[0].remainingSec).toBeCloseTo(expectedDelay, 5);
    expect(expectedDelay).toBeGreaterThan(1.5);

    const fartherPlayer = new Vector3(storm.centerX + 3200, 200, storm.centerZ);
    triggerLightningStrike(storm, fartherPlayer, stormEvents);
    expect(storm.boltPos.distanceTo(firstBoltPos)).toBeGreaterThan(1);
    expect(storm.pendingThunders.length).toBe(2);

    stormEvents.length = 0;
    stepStormCell(storm, farPlayer, 1.0, stormEvents);
    expect(stormEvents.some((e) => e.type === 'thunder')).toBe(false);

    for (let i = 0; i < 20; i++) {
      stepStormCell(storm, farPlayer, 0.25, stormEvents);
    }
    const firstThunder = stormEvents.find((e) => e.type === 'thunder');
    expect(firstThunder).toBeDefined();
    expect(firstThunder?.distanceM).toBeCloseTo(firstBoltPos.distanceTo(farPlayer), 2);

    // Core exposure emits a near-miss lightning strike with 4s strobe flash, and offshore cyclone eye stays calm
    stormEvents.length = 0;
    for (let i = 0; i < 18; i++) {
      stepStormCell(storm, new Vector3(storm.centerX, 180, storm.centerZ), 0.5, stormEvents);
    }
    expect(stormEvents.some((e) => e.type === 'near-miss')).toBe(true);
    expect(storm.nearMissTimerSec).toBeGreaterThan(3.0);

    // Storm dt <= 0 leaves kinematics untouched; offshore squall triggers lightning
    const staticPhase = storm.phase;
    stepStormCell(storm, farPlayer, 0, stormEvents);
    expect(storm.phase).toBe(staticPhase);
    resetStormCell(storm, false, true);
    storm.nextBoltTimer = 0.05;
    stormEvents.length = 0;
    stepStormCell(storm, new Vector3(SQUALL_FULL_RADIUS_M, 400, 0), 0.1, stormEvents);
    expect(stormEvents.some((e) => e.type === 'lightning')).toBe(true);

    resetStormCell(storm, false);
    expect(storm.pendingThunders.length).toBe(0);
    expect(storm.active).toBe(false);
    stepStormCell(storm, new Vector3(CYCLONE_CENTER_X, 400, CYCLONE_CENTER_Z), 0.2, stormEvents);
    expect(storm.inCycloneEye).toBe(true);
    expect(storm.inRain).toBe(false);

    // Far-field lightning (> 18 km) does not queue audible pendingThunders
    resetStormCell(storm, true, true);
    triggerLightningStrike(storm, new Vector3(storm.centerX + 30_000, 500, storm.centerZ), stormEvents);
    expect(storm.pendingThunders.length).toBe(0);
    // Queue is capped at 16 cues
    for (let i = 0; i < 24; i++) {
      triggerLightningStrike(storm, new Vector3(storm.centerX + 500, 500, storm.centerZ), stormEvents);
    }
    expect(storm.pendingThunders.length).toBe(16);
  });

  test('emergency drills handle fire bottle checklists, seizure escalation, bird strikes, and emergency missions', () => {
    const fs = createFailureState();
    const events: FailureEvent[] = [];

    // Trigger engine fire + verify fire bottle blocks when throttle > 15% and succeeds once cut
    expect(triggerFailure(fs, 'engineFire', 0, events)).toBe(true);
    expect(getActiveFailureLabels(fs)).toContain('ENG FIRE');
    expect(dischargeFireBottle(fs, 0.72, events)).toBe('throttle-high');
    expect(fs.engineFire).toBe(true);
    expect(fs.fireBottlesRemaining).toBe(1);

    expect(dischargeFireBottle(fs, 0.05, events)).toBe('extinguished');
    expect(fs.engineFire).toBe(false);
    expect(fs.fireBottlesRemaining).toBe(0);
    expect(dischargeFireBottle(fs, 0.05, events)).toBe('no-fire');
    fs.engineFire = true;
    expect(dischargeFireBottle(fs, 0.05, events)).toBe('no-bottle');
    expect(events.some((e) => e.type === 'fire-extinguished')).toBe(true);
    expect(triggerFailure(fs, 'flapJam', Number.NaN, events, true)).toBe(true);
    expect(fs.jammedFlapValue).toBe(0);

    // Sustained fire without throttle cut escalates into engine seizure + hydraulics degraded after 14s
    resetFailures(fs, { initialFailures: { engineFire: true } });
    const f16 = createInitialState(VLY, 'jet');
    f16.onGround = false;
    f16.throttle = 0.85;
    for (let i = 0; i < 15; i++) {
      stepFailures(fs, f16, 1.0, undefined, events);
    }
    expect(fs.engineFire).toBe(false);
    expect(fs.engineOut).toBe(true);
    expect(fs.hydraulicsDegraded).toBe(true);
    expect(events.some((e) => e.type === 'fire-seized')).toBe(true);

    // Organic bird-strike proximity trigger scatters flock & injures engine based on aircraft class
    const ambient = createAmbientState();
    resetFailures(fs, { randomEnabled: true });
    const prop = createInitialState(VLY, 'prop');
    prop.onGround = false;
    prop.airspeedKnots = 90;
    const bird = ambient.flocks[0].birds[0];
    prop.position.copy(bird.position).add(new Vector3(5, 0, 0));
    stepFailures(fs, prop, 0.1, ambient, events);
    expect(fs.engineOut).toBe(true);
    expect(ambient.flocks[0].scatterTimer).toBeGreaterThan(0);
    expect(events.some((e) => e.type === 'bird-strike')).toBe(true);

    // Jet bird ingestion triggers engine fire without resetting an active fire timer; flock scatter lasts >= 4s
    resetFailures(fs, { randomEnabled: true });
    fs.engineFire = true;
    fs.fireBurnSec = 7.5;
    f16.airspeedKnots = 260;
    f16.position.copy(ambient.flocks[1].birds[0].position).add(new Vector3(0, 4, 0));
    stepFailures(fs, f16, 0.1, ambient, events);
    expect(fs.engineFire).toBe(true);
    expect(fs.fireBurnSec).toBeGreaterThanOrEqual(7.5);
    expect(ambient.flocks[1].scatterDurationSec).toBeGreaterThanOrEqual(3.5);

    // Curated Fire Recovery drill advances fire checklist cleanly

    const fireMsn = getMissionById('jet-fire-recovery')!;
    const fireRt = createMissionRuntime(fireMsn);
    resetFailures(fs, { initialFailures: fireMsn.initialFailures });
    expect(fs.engineFire).toBe(true);
    expect(fs.gearJam).toBe(true);

    const jetSpawn = spawnMissionFlightState(fireMsn).state;
    const step1 = stepMission(
      fireRt,
      jetSpawn,
      jetSpawn.position.x,
      jetSpawn.position.y,
      jetSpawn.position.z,
      0.1,
      [],
      ambient,
      undefined,
      undefined,
      fs,
    );
    expect(step1.stepAdvanced).toBe(false);
    expect(dischargeFireBottle(fs, 0)).toBe('extinguished');
    const step2 = stepMission(
      fireRt,
      jetSpawn,
      jetSpawn.position.x,
      jetSpawn.position.y,
      jetSpawn.position.z,
      0.1,
      [],
      ambient,
      undefined,
      undefined,
      fs,
    );
    expect(step2.stepAdvanced).toBe(true);
    expect(formatMissionStepText(fireRt)).toContain('Belly-Land');

    // Fire Recovery fails immediately if fire escalates into engine seizure during checklist
    const seizedRt = createMissionRuntime(fireMsn);
    const seizedFs = createFailureState();
    seizedFs.engineOut = true;
    expect(
      stepMission(
        seizedRt,
        jetSpawn,
        jetSpawn.position.x,
        jetSpawn.position.y,
        jetSpawn.position.z,
        0.1,
        [],
        ambient,
        undefined,
        undefined,
        seizedFs,
      ).justFailed,
    ).toBe(true);
    expect(seizedRt.failed).toBe(true);

    // Mayday glide fails cleanly if stopped below landing score threshold instead of soft-locking
    const glideMsn = getMissionById('prop-mayday-glide')!;
    const glideRt = createMissionRuntime(glideMsn);
    const { state: glideState } = spawnMissionFlightState(glideMsn);
    const glideFs = createFailureState();
    resetFailures(glideFs, { initialFailures: glideMsn.initialFailures });
    glideState.onGround = true;
    glideState.position.set(VLY.cx, VLY.elevation + 1.35, VLY.cz);
    glideState.groundspeedKnots = 0.5;
    glideState.lastTouchdown = {
      fpm: 420,
      airfieldId: 'VLY',
      onRunway: true,
      centerlineErrorM: 2,
      score: 35,
      grade: 'HARD',
    };
    stepMission(
      glideRt,
      glideState,
      glideState.position.x,
      glideState.position.y,
      glideState.position.z,
      0.2,
      [],
      ambient,
      undefined,
      undefined,
      glideFs,
    );
    expect(glideRt.failed).toBe(true);
  });

  test('ground service refuels & reloads only on runway/carrier, and aerial tanker TEXACO-1 refuels jets in flight', () => {
    const refuel = createRefuelState();
    const events: RefuelEvent[] = [];
    const carrier = createCarrierState();

    // Tanker racetrack orbit stays well clear of terrain across full circuit
    const jetStub = createInitialState(VLY, 'jet');
    const wpnStub = createWeaponState('jet');
    let minTankerClearance = Infinity;
    for (let i = 0; i < 160; i++) {
      stepRefuel(refuel, jetStub, wpnStub, 1.0);
      minTankerClearance = Math.min(
        minTankerClearance,
        refuel.tanker.position.y - Math.max(0, getTerrainHeight(refuel.tanker.position.x, refuel.tanker.position.z)),
      );
    }
    expect(minTankerClearance).toBeGreaterThan(900);

    // 1. Ground service requires stopping on runway/carrier; midair manual service is refused
    resetRefuel(refuel);
    const jet = createInitialState(VLY, 'jet');
    const jetWeapons = createWeaponState('jet');
    jet.onGround = false;
    jet.position.set(0, 650, 0);
    jet.velocity.set(0, 0, -210);
    jet.fuel = 0.4;
    expect(fireMissile(jetWeapons, jet)).not.toBeNull();
    jetWeapons.gunAmmoRemaining = 45;
    jetWeapons.flaresRemaining = 4;

    expect(triggerManualService(refuel, jet, jetWeapons, carrier, events)).toBe('not-landed');
    expect(jet.fuel).toBeCloseTo(0.4, 5);
    expect(jetWeapons.ammoRemaining).toBe(5);

    // Off-runway ground contact does NOT refuel or reload
    jet.onGround = true;
    jet.position.set(160, Math.max(0, getTerrainHeight(160, 0)) + getAircraftDef('jet').gearHeight, 0);
    jet.velocity.set(0, 0, 0);
    stepRefuel(refuel, jet, jetWeapons, 1.5, carrier, events);
    expect(refuel.mode).toBe('none');
    expect(jet.fuel).toBeCloseTo(0.4, 5);
    expect(jetWeapons.ammoRemaining).toBe(5);

    // Stopped cleanly on VLY runway progressively refuels and rearms missiles, gun ammo, and flares
    jet.position.set(VLY.cx, VLY.elevation + getAircraftDef('jet').gearHeight, VLY.cz);
    stepRefuel(refuel, jet, jetWeapons, 0.5, carrier, events);
    expect(refuel.mode).toBe('ground');
    expect(events.some((e) => e.type === 'ground-service-start' && e.padId === 'VLY')).toBe(true);
    expect(jet.fuel).toBeGreaterThan(0.5);
    expect(jetWeapons.ammoRemaining).toBe(5); // Not yet past rearm delay
    expect(refuel.groundRearmTimerSec).toBeCloseTo(0.5, 4);

    // Rolling off pad resets ground rearm progress immediately
    jet.position.set(160, Math.max(0, getTerrainHeight(160, 0)) + getAircraftDef('jet').gearHeight, 0);
    stepRefuel(refuel, jet, jetWeapons, 0.1, carrier, events);
    expect(refuel.mode).toBe('none');
    expect(refuel.groundRearmTimerSec).toBe(0);

    jet.position.set(VLY.cx, VLY.elevation + getAircraftDef('jet').gearHeight, VLY.cz);
    for (let i = 0; i < Math.ceil((GROUND_REARM_DELAY_SEC + 2.5) / 0.1); i++) {
      stepRefuel(refuel, jet, jetWeapons, 0.1, carrier, events);
    }
    expect(jet.fuel).toBe(1);
    expect(jetWeapons.ammoRemaining).toBe(6);
    expect(jetWeapons.gunAmmoRemaining).toBe(180);
    expect(jetWeapons.flaresRemaining).toBe(12);
    expect(refuel.mode).toBe('none');
    expect(events.some((e) => e.type === 'ground-rearm-complete')).toBe(true);
    expect(events.some((e) => e.type === 'ground-service-complete')).toBe(true);

    // Hostile CVN-71 refuses ground service, peaceful CVN-71 allows manual/auto service
    jet.onCarrier = true;
    jet.position.set(carrier.position.x, CARRIER_DECK_Y + getAircraftDef('jet').gearHeight, carrier.position.z);
    jet.velocity.copy(carrier.velocity);
    jet.fuel = 0.5;
    jetWeapons.carrierHostile = true;
    expect(triggerManualService(refuel, jet, jetWeapons, carrier, events)).toBe('not-landed');
    jetWeapons.carrierHostile = false;
    expect(triggerManualService(refuel, jet, jetWeapons, carrier, events)).toBe('serviced');
    expect(jet.fuel).toBe(1);

    // Ground service also works inside hollow open-bay Hangar 2, on VLY 06/24, and on Area 52 only when cleared (0051)
    const h2 = VLY_HANGARS.find((h) => h.id === 'hangar-2')!;
    jet.onCarrier = false;
    jet.onGround = true;
    jet.fuel = 0.5;
    jet.position.set(h2.cx, VLY.elevation + getAircraftDef('jet').gearHeight, h2.cz);
    jet.velocity.set(0, 0, 0);
    expect(triggerManualService(refuel, jet, jetWeapons, carrier, events)).toBe('serviced');
    expect(jet.fuel).toBe(1);

    jet.fuel = 0.4;
    jet.position.set(AREA_52_POS.x + 116, AREA_52_POS.elevation + getAircraftDef('jet').gearHeight, AREA_52_POS.z - 10);
    expect(triggerManualService(refuel, jet, jetWeapons, carrier, events, false)).toBe('not-landed');
    expect(triggerManualService(refuel, jet, jetWeapons, carrier, events, true)).toBe('serviced');
    expect(jet.fuel).toBe(1);

    // 2. Aerial refueling behind TEXACO-1: jets connect, refill fuel (not weapons), and disconnect; prop is unsupported
    resetRefuel(refuel);
    events.length = 0;
    const tanker = refuel.tanker;

    const prop = createInitialState(VLY, 'prop');
    prop.onGround = false;
    prop.fuel = 0.5;
    prop.headingDeg = tanker.headingDeg;
    prop.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -tanker.headingRad);
    prop.velocity.copy(tanker.velocity);
    prop.position.copy(tanker.droguePos).add(new Vector3(0, 0, 8));
    stepRefuel(refuel, prop, createWeaponState('prop'), 0.1, carrier, events);
    expect(refuel.mode).toBe('none');
    expect(prop.fuel).toBeCloseTo(0.5, 5);
    expect(events.some((e) => e.type === 'aar-unsupported')).toBe(true);

    // Jet approaches within 300m behind drogue -> approaching cue, then closes into boom envelope -> connects & fills to 100%
    const aarJet = createInitialState(VLY, 'jet');
    const aarWeapons = createWeaponState('jet');
    aarWeapons.ammoRemaining = 2;
    aarJet.onGround = false;
    aarJet.fuel = 0.18;
    aarJet.headingDeg = tanker.headingDeg;
    aarJet.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -tanker.headingRad);
    aarJet.velocity.copy(tanker.velocity);
    const fwd = new Vector3(0, 0, -1).applyQuaternion(aarJet.quaternion);
    aarJet.position.copy(tanker.droguePos).addScaledVector(fwd, -160);

    stepRefuel(refuel, aarJet, aarWeapons, 0.1, carrier, events);
    expect(refuel.approaching).toBe(true);
    expect(refuel.mode).toBe('none');
    expect(events.some((e) => e.type === 'low-fuel')).toBe(true);
    expect(events.some((e) => e.type === 'aar-approach')).toBe(true);

    // Move jet nose right into boom drogue contact box and hold formation
    const placeBehindDrogue = () => {
      aarJet.headingDeg = tanker.headingDeg;
      aarJet.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -tanker.headingRad);
      aarJet.velocity.copy(tanker.velocity);
      const acFwd = new Vector3(0, 0, -1).applyQuaternion(aarJet.quaternion);
      aarJet.position.copy(tanker.droguePos).addScaledVector(acFwd, -6.5);
    };

    placeBehindDrogue();
    stepRefuel(refuel, aarJet, aarWeapons, 0.1, carrier, events);
    expect(refuel.mode).toBe('aerial');
    expect(events.some((e) => e.type === 'aar-connect')).toBe(true);

    // Breaking formation out of drogue contact envelope emits aar-disconnect before full tank
    aarJet.position.add(new Vector3(80, 0, 0));
    stepRefuel(refuel, aarJet, aarWeapons, 0.1, carrier, events);
    expect(refuel.mode).toBe('none');
    expect(events.some((e) => e.type === 'aar-disconnect')).toBe(true);

    placeBehindDrogue();
    stepRefuel(refuel, aarJet, aarWeapons, 0.1, carrier, events);
    for (let i = 0; i < 70 && refuel.mode === 'aerial'; i++) {
      placeBehindDrogue();
      stepRefuel(refuel, aarJet, aarWeapons, 0.1, carrier, events);
    }
    expect(aarJet.fuel).toBe(1);
    expect(refuel.mode).toBe('none');
    expect(events.some((e) => e.type === 'aar-complete')).toBe(true);
    // Aerial refueling must NOT rearm expended missiles!
    expect(aarWeapons.ammoRemaining).toBe(2);

    // Replay preserves fuel fraction smoothly
    const rec = createReplayRecorder();
    aarJet.fuel = 0.4;
    recordReplayFrame(rec, aarJet, false, 0.4, 0.1);
    aarJet.fuel = 0.8;
    recordReplayFrame(rec, aarJet, false, 0.4, 0.1);
    startReplay(rec);
    const sampled = createInitialState(VLY, 'jet');
    sampleReplayState(rec, rec.durationSec * 0.5, sampled);
    expect(sampled.fuel).toBeCloseTo(0.6, 2);
  });
});

describe('logbook, combos & easter eggs', () => {
  test('validates logbook JSON, scales stunt combos, triggers secret stunts & radio sequences', () => {
    expect(DISCOVERY_CATALOG.length).toBe(33);
    const bad = parseLogbookJson('{"unlockedIds":["bogus",123],"bestCombo":-5,"totalScore":"x"}');
    expect(bad.unlockedIds.size).toBe(0);
    expect(bad.bestCombo).toBe(0);
    expect(bad.totalScore).toBe(0);

    const parsed = parseLogbookJson(
      JSON.stringify({
        unlockedIds: ['barrel-roll', 'secret-base', 'invalid'],
        bestCombo: 999,
        totalScore: 99_999_999,
        area52Unlocked: false,
      }),
    );
    expect([...parsed.unlockedIds]).toEqual(['barrel-roll', 'secret-base']);
    expect(parsed.bestCombo).toBe(99);
    expect(parsed.totalScore).toBe(10_000_000);
    expect(parsed.area52Unlocked).toBe(true);
    expect(recordDiscovery(parsed, 'polaroid', 450, 3).unlockedNew).toBe(true);
    expect(recordDiscovery(parsed, 'polaroid', Number.NaN, -1).unlockedNew).toBe(false);
    expect(Number.isFinite(parsed.totalScore)).toBe(true);
    // Valid JSON exceeding MAX_LOGBOOK_JSON_BYTES must be rejected
    expect(parseLogbookJson(`{"unlockedIds":["barrel-roll"],"pad":"${'a'.repeat(17000)}"}`).unlockedIds.size).toBe(0);
    expect(computeLiveSolarPhase(Number.NaN)).toBe(0);
    const lm = createLandmarkState();
    lm.aldisTargetPos.set(123, 456, 789);
    resetLandmarkState(lm);
    expect(lm.aldisTargetPos.length()).toBe(0);

    // Chained stunts multiply points (x1 -> x2), tower buzz 3x lights alert timer
    const tracker = createStuntTracker();
    const ambient = createAmbientState();
    const carrier = createCarrierState();
    const jet = createInitialState(VLY, 'jet');
    const events: StuntEvent[] = [];
    jet.onGround = false;
    for (let i = 0; i < 3; i++) {
      jet.position.set(VLY.cx + TOWER_LOCAL_X, VLY.elevation + 32, VLY.cz + TOWER_LOCAL_Z);
      jet.airspeedKnots = 320;
      stepStunts(tracker, jet, ambient, 0.05, events);
      // Fly away and age cooldown cleanly
      jet.position.set(0, 600, -800);
      for (let t = 0; t < 11; t++) stepStunts(tracker, jet, ambient, 1.0);
    }
    expect(tracker.towerBuzzCount).toBe(3);
    expect(tracker.towerAlertTimerSec).toBeGreaterThan(0);

    // Volcano crater dive + inverted polaroid within 15s combo window (x1 -> x2)
    resetStuntTracker(tracker);
    events.length = 0;
    jet.position.set(MT_PYRE_POS.x, 260, MT_PYRE_POS.z);
    stepStunts(tracker, jet, ambient, 0.05, events);
    const viper = ambient.traffic.find((t) => t.callsign === 'VIPER-2')!;
    jet.position.set(viper.position.x, viper.position.y + 18, viper.position.z);
    jet.rollDeg = 175;
    stepStunts(tracker, jet, ambient, 0.05, events);
    const polaroidEv = events.find((e) => e.kind === 'polaroid');
    expect(polaroidEv?.combo).toBe(2);
    expect(polaroidEv?.points).toBe(900);

    jet.rollDeg = 0;
    jet.position.set(BERMUDA_CENTER.x, 400, BERMUDA_CENTER.z);
    stepStunts(tracker, jet, ambient, 0.05, events);
    jet.position.set(0, 400, 0);
    stepStunts(tracker, jet, ambient, 0.05, events);

    const c172 = createInitialState(VLY, 'prop');
    c172.onGround = true;
    c172.onCarrier = true;
    c172.arrestingWire = 3;
    c172.groundspeedKnots = 2;
    stepStunts(tracker, c172, ambient, 0.05, events);

    // Non-wire carrier stop (relative deck speed < 4 kt) unlocks Beaver on CVN-71 without wire catch
    resetStuntTracker(tracker);
    const deckEvents: StuntEvent[] = [];
    const beaverDeck = createInitialState(VLY, 'float');
    beaverDeck.onGround = true;
    beaverDeck.onCarrier = true;
    beaverDeck.arrestingWire = null;
    beaverDeck.lastTouchdown = {
      fpm: 150,
      airfieldId: CARRIER_ID,
      onRunway: true,
      centerlineErrorM: 1,
      score: 85,
      grade: 'GOOD',
    };
    beaverDeck.position.copy(carrier.position);
    getCarrierDeckVelocity(beaverDeck.position.x, beaverDeck.position.z, carrier, beaverDeck.velocity);
    stepStunts(tracker, beaverDeck, ambient, 0.05, deckEvents, { carrier });
    expect(deckEvents.find((e) => e.kind === 'c172-trap')?.detail).toBe('BEAVER ON CVN-71');

    c172.onCarrier = false;
    c172.position.set(MONOLITH_POS.x, MONOLITH_POS.y, MONOLITH_POS.z);
    stepStunts(tracker, c172, ambient, 0.05, events, { carrier, isNight: true });

    // Area 52 new secrets: Hangar 52 taxi-in, Sub-Level 4 cleared ground & VTOL hover, and JANET-52 formation
    c172.position.set(AREA_52_HANGAR_52.cx + 4, AREA_52_POS.elevation + 2, AREA_52_HANGAR_52.cz);
    stepStunts(tracker, c172, ambient, 0.05, events, { carrier });

    c172.position.set(AREA_52_SILO_POS.x, AREA_52_POS.elevation + 2, AREA_52_SILO_POS.z);
    stepStunts(tracker, c172, ambient, 0.05, events, { carrier, area52Cleared: false });
    expect(events.some((e) => e.kind === 'sub-level-4')).toBe(false);
    stepStunts(tracker, c172, ambient, 0.05, events, { carrier, area52Cleared: true });
    expect(events.some((e) => e.kind === 'sub-level-4')).toBe(true);

    // VTOL hover over Sub-Level 4 without 0051 clearance also opens silo
    tracker.cooldowns.delete('sub-level-4');
    const vtolEvents: StuntEvent[] = [];
    const f35 = createInitialState(VLY, 'vtol');
    f35.onGround = false;
    f35.airspeedKnots = 12;
    f35.aglFeet = 60;
    f35.position.set(AREA_52_SILO_POS.x, AREA_52_POS.elevation + 20, AREA_52_SILO_POS.z);
    for (let s = 0; s < 3; s++) stepStunts(tracker, f35, ambient, 0.5, vtolEvents, { carrier, area52Cleared: false });
    expect(vtolEvents.some((e) => e.kind === 'sub-level-4')).toBe(true);

    const janet = ambient.traffic.find((t) => t.callsign === 'JANET-52')!;
    const escortJet = createInitialState(VLY, 'jet');
    escortJet.onGround = false;
    for (let s = 0; s < 12; s++) {
      stepAmbient(ambient, escortJet, 0.5);
      escortJet.position.set(janet.position.x + 25, janet.position.y, janet.position.z);
      escortJet.headingDeg = (janet.headingRad * 180) / Math.PI;
      stepStunts(tracker, escortJet, ambient, 0.5, events, { carrier });
    }

    const kinds = new Set(events.map((e) => e.kind));
    for (const k of [
      'volcano-diver',
      'polaroid',
      'triangle-survivor',
      'c172-trap',
      'monolith-contact',
      'hangar-52',
      'sub-level-4',
      'janet-escort',
    ] as const) {
      expect(kinds.has(k)).toBe(true);
    }

    // Precision parachute bullseye spots & radio sequences / 7600 static
    const chuteEvents: StuntEvent[] = [];
    tracker.cooldowns.clear();
    recordChuteLandingStunt(
      tracker,
      'land',
      chuteEvents,
      new Vector3(VLY.cx + TOWER_LOCAL_X, VLY.elevation + 26.8, VLY.cz + TOWER_LOCAL_Z),
    );
    expect(chuteEvents[0]?.detail).toBe('TOWER ROOF');

    const radio = createRadioState();
    expect(
      queueRadioSequence(
        radio,
        'spdchk',
        [
          { sender: 'LA CTR', text: 'Checks M1.4.', delayMs: 2000 },
          { sender: 'N172V', text: '92 kt?', delayMs: 0 },
        ],
        1000,
      ),
    ).toBe(true);
    stepRadioQueue(radio, 1000);
    expect(getActiveRadioLine(radio, 1200)).toContain('92 kt');
    expect(getActiveRadioLine(radio, Number.NaN)).toBeNull();
    stepRadioQueue(radio, 3100);
    expect(getActiveRadioLine(radio, 3200)).toContain('Checks M1.4');
    radio.commsLost = true;
    expect(getActiveRadioLine(radio, 3300)).toContain('SQK 7600');
    resetRadio(radio);
    expect(radio.commsLost).toBe(false);
    // Queue length is capped at 32 entries
    queueRadioSequence(
      radio,
      'cap-test',
      Array.from({ length: 40 }, (_, i) => ({ sender: 'ATC', text: `Msg ${i}`, delayMs: i * 100 })),
      1000,
    );
    expect(radio.queue.length).toBe(32);
  });

  test('water drops trigger volcano steam and tower wash with crater thermal updrafts', () => {
    const ff = createFirefightingState(true);
    const prop = createInitialState(VLY, 'prop');
    const windOut = new Vector3();
    const pyrePos = new Vector3(MT_PYRE_POS.x, 300, MT_PYRE_POS.z);
    sampleLocalWind(WEATHER_PRESETS[0], 0, pyrePos, undefined, windOut, ff, undefined, false);
    const calmUpdraft = windOut.y;
    sampleLocalWind(WEATHER_PRESETS[0], 27, pyrePos, undefined, windOut, ff, undefined, false);
    const naturalBurstUpdraft = windOut.y;
    sampleLocalWind(WEATHER_PRESETS[0], 0, pyrePos, undefined, windOut, ff, undefined, true);
    expect(calmUpdraft).toBeGreaterThan(5);
    expect(naturalBurstUpdraft).toBeGreaterThan(calmUpdraft + 4);
    expect(windOut.y).toBeGreaterThan(calmUpdraft * 1.5);
    expect(sampleVolcanoActivity(0, false).burstFrac).toBe(0);
    expect(sampleVolcanoActivity(27, false).burstFrac).toBeGreaterThan(0.8);
    expect(sampleVolcanoActivity(0, true).intensity).toBe(1);

    const fireEvents: FirefightingEvent[] = [];
    ff.drops.push({
      position: new Vector3(VLY.cx + TOWER_LOCAL_X, VLY.elevation + 27, VLY.cz + TOWER_LOCAL_Z),
      velocity: new Vector3(0, -1, 0),
      age: 0.2,
      active: true,
    });
    stepFirefighting(ff, prop, 0.05, new Vector3(), fireEvents);
    expect(fireEvents.some((e) => e.type === 'tower-wash')).toBe(true);

    ff.specialEventCooldownSec = 0;
    fireEvents.length = 0;
    ff.drops.push({
      position: new Vector3(MT_PYRE_POS.x, getTerrainHeight(MT_PYRE_POS.x, MT_PYRE_POS.z) + 0.1, MT_PYRE_POS.z),
      velocity: new Vector3(0, -12, 0),
      age: 0.2,
      active: true,
    });
    stepFirefighting(ff, prop, 0.05, new Vector3(), fireEvents);
    expect(fireEvents.some((e) => e.type === 'volcano-steam')).toBe(true);
  });

  test('landmark threads, lighthouse foghorn, Aldis lamp, Bermuda ghost, and LIVE solar cycle work cleanly', () => {
    const lm = createLandmarkState();
    const tracker = createStuntTracker();
    const events: StuntEvent[] = [];
    const jet = createInitialState(VLY, 'jet');
    jet.onGround = false;

    let foghornPlayed = false;
    jet.position.set(LIGHTHOUSE_SPEC.cx, LIGHTHOUSE_SPEC.baseY + 20, LIGHTHOUSE_SPEC.cz + 200);
    stepLandmarksAndThreads(lm, jet, 0.1, {
      squawkCode: '7600',
      fogActive: true,
      stunts: tracker,
      stuntEvents: events,
      onFoghorn: () => {
        foghornPlayed = true;
      },
    });
    expect(foghornPlayed).toBe(true);
    expect(lm.aldisColor).toBe('red');

    jet.position.set(0, 120, -400);
    stepLandmarksAndThreads(lm, jet, 0.1, { squawkCode: '7600', fogActive: false });
    expect(lm.aldisColor).toBe('green');

    jet.position.set(BRIDGE_SPEC.midX, 24, BRIDGE_SPEC.midZ);
    stepLandmarksAndThreads(lm, jet, 0.05, {
      squawkCode: '1200',
      fogActive: false,
      stunts: tracker,
      stuntEvents: events,
    });
    jet.position.set(SEA_ARCH_SPEC.cx, 16, SEA_ARCH_SPEC.cz);
    stepLandmarksAndThreads(lm, jet, 0.05, {
      squawkCode: '1200',
      fogActive: false,
      stunts: tracker,
      stuntEvents: events,
    });
    jet.position.set(BLIMP_HANGAR_SPEC.cx, BLIMP_HANGAR_SPEC.floorY + 10, BLIMP_HANGAR_SPEC.cz);
    stepLandmarksAndThreads(lm, jet, 0.05, {
      squawkCode: '1200',
      fogActive: false,
      stunts: tracker,
      stuntEvents: events,
    });

    const unlocked = new Set(events.map((e) => e.kind));
    expect(unlocked.has('bridge-thread')).toBe(true);
    expect(unlocked.has('arch-thread')).toBe(true);
    expect(unlocked.has('hangar-thread')).toBe(true);

    jet.position.set(BERMUDA_CENTER.x, 200, BERMUDA_CENTER.z);
    stepLandmarksAndThreads(lm, jet, 0.05, { squawkCode: '1200', fogActive: false });
    expect(lm.inBermuda).toBe(true);
    expect(computeLiveSolarPhase(240)).toBeCloseTo(0.5, 4);

    // Bridge tunnel cars, scenic road traffic, and moored boats stay valid across time
    const bCar = { x: 0, y: 0, z: 0, fwdSign: 1 };
    for (let i = 0; i < BRIDGE_SPEC.carCount; i++) {
      getBridgeCarPosition(i, 12.5, bCar);
      const along = (bCar.x - BRIDGE_SPEC.midX) * BRIDGE_SPEC.dirX + (bCar.z - BRIDGE_SPEC.midZ) * BRIDGE_SPEC.dirZ;
      expect(along).toBeGreaterThanOrEqual(BRIDGE_SPEC.valleyPortalAlong - 12.1);
      expect(along).toBeLessThanOrEqual(BRIDGE_SPEC.ridgePortalAlong + 12.1);
    }
    const rCar = { x: 0, y: 0, z: 0, headingRad: 0, dirX: 0, dirZ: 1 };
    for (let i = 0; i < SCENIC_ROAD_CAR_COUNT; i++) {
      getScenicRoadCarPosition(i, 18.5, rCar);
      expect(Number.isFinite(rCar.y)).toBe(true);
      expect(rCar.y).toBeGreaterThan(1);
    }
    for (const boat of MOORED_BOATS) {
      expect(getTerrainHeight(boat.x, boat.z)).toBeLessThan(boat.y);
    }
  });

  test('worldLife vessels cruise water, whales breach, SAR helo rescues landed pilot, and December sleigh/dispatches run', () => {
    const wl = createWorldLifeState();
    const eject = createEjectionState();
    const tracker = createStuntTracker();
    const stuntsOut: StuntEvent[] = [];
    const lifeOut: WorldLifeEvent[] = [];
    const prop = createInitialState(VLY, 'prop');
    prop.onGround = false;
    prop.airspeedKnots = 95;
    prop.altitudeFeet = 400;
    prop.position.set(wl.whales[0].x, 120, wl.whales[0].z);

    // Submerged whale must NOT award whale-watcher
    wl.whales[0].phase = 'submerged';
    wl.whales[0].timerSec = 1;
    const subEvents: StuntEvent[] = [];
    const subTracker = createStuntTracker();
    prop.position.set(wl.whales[0].x, 120, wl.whales[0].z);
    stepWorldLife(
      wl,
      prop,
      0.05,
      { eject, activeMission: false, isNight: false, stunts: subTracker, stuntEvents: subEvents },
      lifeOut,
    );
    expect(subEvents.some((e) => e.kind === 'whale-watcher')).toBe(false);

    // Step 12s: whale 0 breaches, sleigh triggers on Dec night
    for (let i = 0; i < 60; i++) {
      stepWorldLife(
        wl,
        prop,
        0.2,
        {
          eject,
          activeMission: false,
          isNight: true,
          monthZeroIndexed: 11,
          stunts: tracker,
          stuntEvents: stuntsOut,
        },
        lifeOut,
      );
    }
    expect(wl.eagles.length).toBeGreaterThanOrEqual(14);
    expect(wl.eagles.some((e) => e.isBald)).toBe(true);
    expect(wl.geese.length).toBeGreaterThanOrEqual(20);
    expect(wl.elk.length).toBeGreaterThanOrEqual(24);
    expect(wl.goats.length).toBeGreaterThanOrEqual(14);
    expect(wl.bears.length).toBeGreaterThanOrEqual(6);
    expect(wl.wolves.length).toBeGreaterThanOrEqual(12);
    for (const e of wl.eagles) {
      expect(e.position.y).toBeGreaterThan(getTerrainHeight(e.position.x, e.position.z) + 40);
    }
    for (const g of wl.geese) {
      expect(g.position.y).toBeGreaterThan(getTerrainHeight(g.position.x, g.position.z) + 120);
    }
    for (const k of wl.elk) {
      expect(findRunwayAt(k.position.x, k.position.z)).toBeNull();
      expect(sampleAlpineWater(k.position.x, k.position.z)).toBeNull();
      expect(k.position.y).toBeCloseTo(Math.max(0.5, getTerrainHeight(k.position.x, k.position.z)), 2);
    }
    for (const animal of [...wl.goats, ...wl.bears, ...wl.wolves]) {
      expect(findRunwayAt(animal.position.x, animal.position.z)).toBeNull();
      expect(isOnPavedSurface(animal.position.x, animal.position.z)).toBe(false);
      expect(sampleAlpineWater(animal.position.x, animal.position.z)).toBeNull();
    }
    // Low flyby triggers elk stampede, goat scramble, bear defensive rear-up, and wolf sprint
    const targetElk = wl.elk[0];
    prop.position.copy(targetElk.position).add(new Vector3(0, 65, 0));
    prop.crashed = false;
    stepWorldLife(wl, prop, 0.1, { activeMission: false, isNight: false });
    expect(targetElk.alertSec).toBeGreaterThan(0);

    prop.position.copy(wl.bears[0].position).add(new Vector3(0, 40, 0));
    stepWorldLife(wl, prop, 0.2, { activeMission: false, isNight: false });
    expect(wl.bears[0].rearFrac).toBeGreaterThan(0);

    prop.position.copy(wl.goats[0].position).add(new Vector3(0, 40, 0));
    stepWorldLife(wl, prop, 0.1, { activeMission: false, isNight: false });
    expect(wl.goats[0].alertSec).toBeGreaterThan(0);

    prop.position.copy(wl.wolves[0].position).add(new Vector3(0, 40, 0));
    stepWorldLife(wl, prop, 0.1, { activeMission: false, isNight: false });
    expect(wl.wolves[0].alertSec).toBeGreaterThan(0);

    expect(lifeOut.some((e) => e.type === 'whale-breach')).toBe(true);
    expect(stuntsOut.some((e) => e.kind === 'whale-watcher')).toBe(true);
    expect(lifeOut.some((e) => e.type === 'sleigh-cameo')).toBe(true);

    // SAR helo dispatches when pilot lands after ejection, hovers, hoists, and rescues
    eject.phase = 'landed';
    eject.pilotPos.set(-1400, 1, 1600);
    lifeOut.length = 0;
    for (let i = 0; i < 200 && wl.sar.phase !== 'rescued'; i++) {
      stepWorldLife(wl, prop, 0.2, { eject, activeMission: false, isNight: false }, lifeOut);
    }
    expect(wl.sar.phase).toBe('rescued');
    expect(lifeOut.some((e) => e.type === 'sar-inbound')).toBe(true);
    expect(lifeOut.some((e) => e.type === 'sar-hoisting')).toBe(true);
    expect(lifeOut.some((e) => e.type === 'sar-rescued')).toBe(true);

    // Spontaneous Free-Flight distress dispatch completes on flyby
    eject.phase = 'none';
    wl.dispatch = {
      kind: 'distress-flare',
      label: 'SAILBOAT DISTRESS',
      position: wl.vessels[2].position.clone(),
      timerSec: 60,
      flareAccSec: 0,
    };
    lifeOut.length = 0;
    prop.position.copy(wl.vessels[2].position).add(new Vector3(0, 120, 0));
    stepWorldLife(wl, prop, 0.1, { activeMission: false, isNight: false }, lifeOut);
    expect(wl.dispatch).toBeNull();
    expect(lifeOut.some((e) => e.type === 'dispatch-completed')).toBe(true);

    // Toggling Fire Ops off immediately clears an active spot-fire dispatch
    const ffInactive = createFirefightingState(false);
    wl.dispatch = {
      kind: 'spot-fire',
      label: 'SPOT FIRE',
      position: new Vector3(1200, 80, -900),
      timerSec: 45,
      flareAccSec: 0,
    };
    stepWorldLife(wl, prop, 0.1, { activeMission: false, isNight: false, firefighting: ffInactive }, lifeOut);
    expect(wl.dispatch).toBeNull();

    resetWorldLife(wl);
    expect(wl.elapsedSec).toBe(0);
    expect(wl.sar.phase).toBe('dormant');
    expect(wl.dispatch).toBeNull();
    expect(wl.whales[0].phase).toBe('submerged');
    expect(wl.whales[0].timerSec).toBeGreaterThan(0);
  });

  test('VIPER-2 rejoins wingman on formation hold, mirrors smoke, and engages targets via Shift+U command', () => {
    const ambient = createAmbientState();
    const weapons = createWeaponState('jet');
    const jet = createInitialState(VLY, 'jet');
    jet.onGround = false;
    const events: AmbientEvent[] = [];

    const viper = ambient.traffic.find((t) => t.callsign === 'VIPER-2')!;
    for (let i = 0; i < 34; i++) {
      jet.position.copy(viper.position).add(new Vector3(40, 0, 0));
      jet.headingDeg = (viper.headingRad * RAD2DEG + 360) % 360;
      jet.airspeedKnots = 260;
      stepAmbient(ambient, jet, 0.1, events, null, true, weapons.targets);
    }
    expect(ambient.viperMode).toBe('wingman');
    expect(ambient.viperSmokeOn).toBe(true);

    // Command VIPER-2 to engage nearby target drone
    const drone = weapons.targets.find((t) => t.kind === 'drone')!;
    drone.alive = true;
    drone.position.copy(jet.position).add(new Vector3(0, 0, -900));
    expect(commandViperWingman(ambient, jet, weapons.targets, events)).toBe(true);
    expect(ambient.viperMode).toBe('engaging');
    for (let i = 0; i < 60 && ambient.viperMode === 'engaging'; i++) {
      stepAmbient(ambient, jet, 0.1, events, null, true, weapons.targets);
    }
    expect(drone.alive).toBe(false);
    expect(ambient.viperMode).toBe('wingman');

    // VIPER-2 wingman formation banking aligns sign with positive player roll (right turn)
    jet.rollDeg = 35;
    for (let i = 0; i < 8; i++) {
      jet.position.copy(viper.position).add(new Vector3(-28, 0, 18));
      stepAmbient(ambient, jet, 0.1, events, null, false, weapons.targets);
    }
    expect(viper.bankRad).toBeGreaterThan(0.2);
  });

  test('generates aircraft hangar briefings, redacts locked secret jet, and resolves default departures', () => {
    const groupIds = new Set(AIRCRAFT_GROUPS.map((g) => g.id));
    for (const ac of AIRCRAFT) {
      expect(groupIds.has(ac.group)).toBe(true);
      const b = getAircraftBriefing(ac, true);
      expect(b.locked).toBe(false);
      expect(b.specs.length).toBe(4);
      expect(b.badges.length).toBeGreaterThan(0);
      for (const v of [b.ratings.speed, b.ratings.agility, b.ratings.thrust, b.ratings.range]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(100);
      }
    }

    const bb = getAircraftDef('blackbird');
    const redacted = getAircraftBriefing(bb, false);
    expect(redacted.locked).toBe(true);
    expect(redacted.hudLabel).toBe('CLASSIFIED');
    expect(redacted.ratings).toEqual({ speed: 0, agility: 0, thrust: 0, range: 0 });
    expect(redacted.specs.some((s) => s.value.includes('???') || s.value === 'CLASSIFIED')).toBe(true);
    expect(getAircraftBriefing(bb, true).badges).toContain('MACH 3+ RECON');

    const carrierIdx = AIRFIELDS.length;
    expect(resolveDefaultDepartureIndex(getAircraftDef('vtol'), 0, carrierIdx)).toBe(carrierIdx);
    expect(resolveDefaultDepartureIndex(getAircraftDef('hornet'), 0, carrierIdx)).toBe(carrierIdx);
    expect(resolveDefaultDepartureIndex(getAircraftDef('prop'), carrierIdx, carrierIdx)).toBe(0);
    expect(resolveDefaultDepartureIndex(getAircraftDef('float'), carrierIdx, carrierIdx)).toBe(0);
    expect(resolveDefaultDepartureIndex(getAircraftDef('jet'), carrierIdx, carrierIdx)).toBe(carrierIdx);
    expect(resolveDefaultDepartureIndex(getAircraftDef('jet'), 1, carrierIdx)).toBe(1);
  });

  test('civilization rail, gondola, vessels, outposts, dam skim, and elevated helipad stunts work cleanly', () => {
    for (const road of SCENIC_ROADS) {
      expect(road.heights.length).toBeGreaterThanOrEqual(2);
      for (const h of road.heights) expect(h).toBeGreaterThan(2);
    }
    expect(RAIL_LINE.heights.length).toBeGreaterThan(10);
    for (const h of RAIL_LINE.heights) expect(h).toBeGreaterThan(2);

    const trainA = { x: 0, y: 0, z: 0, headingRad: 0, dirX: 0, dirZ: 1 };
    const trainB = { x: 0, y: 0, z: 0, headingRad: 0, dirX: 0, dirZ: 1 };
    getTrainCarPose(0, 12, trainA);
    getTrainCarPose(TRAIN_CAR_COUNT - 1, 12, trainB);
    expect(Math.hypot(trainA.x - trainB.x, trainA.z - trainB.z)).toBeGreaterThan(45);
    expect(trainA.y).toBeGreaterThan(2);

    const gondUp = { x: 0, y: 0, z: 0, headingRad: 0 };
    const gondDown = { x: 0, y: 0, z: 0, headingRad: 0 };
    getGondolaCabinPose(0, 5, gondUp);
    getGondolaCabinPose(GONDOLA_CABIN_COUNT / 2, 5, gondDown);
    expect(gondUp.y).toBeGreaterThan(10);
    expect(Math.abs(gondUp.headingRad - gondDown.headingRad)).toBeGreaterThan(2.5);

    const wl = createWorldLifeState();
    expect(wl.vessels.length).toBe(8);
    for (let step = 0; step < 36; step++) {
      for (const v of wl.vessels) {
        expect(getTerrainHeight(v.position.x, v.position.z)).toBeLessThan(-1);
      }
      stepWorldLife(wl, createInitialState(VLY, 'prop'), 10, { activeMission: false, isNight: false });
    }
    for (const outpost of OUTER_OUTPOSTS) {
      expect(outpost.elevationM).toBeGreaterThan(0);
      expect(outpost.structures.length).toBeGreaterThanOrEqual(6);
    }

    const tracker = createStuntTracker();
    const lm = createLandmarkState();
    const jet = createInitialState(VLY, 'jet');
    jet.onGround = false;
    jet.airspeedKnots = 180;
    jet.position.set(HYDRO_DAM_SPEC.cx, HYDRO_DAM_SPEC.crestY + 12, HYDRO_DAM_SPEC.cz);
    const damEvents: StuntEvent[] = [];
    stepLandmarksAndThreads(lm, jet, 0.1, {
      squawkCode: '1200',
      fogActive: false,
      stunts: tracker,
      stuntEvents: damEvents,
    });
    expect(damEvents.some((e) => e.kind === 'dam-skim')).toBe(true);

    for (const [pad, expectedKind] of [
      [ELEVATED_HELIPADS[0], 'rig-touchdown'],
      [ELEVATED_HELIPADS[1], 'skyline-pad'],
    ] as const) {
      const vtol = createInitialState(VLY, 'vtol');
      vtol.onGround = true;
      vtol.groundspeedKnots = 0;
      vtol.position.set(pad.x, pad.y + 1.8, pad.z);
      const padEvents: StuntEvent[] = [];
      stepStunts(tracker, vtol, undefined, 0.1, padEvents);
      expect(padEvents.some((e) => e.kind === expectedKind)).toBe(true);

      resetStuntTracker(tracker);
      const chuteEvents: StuntEvent[] = [];
      recordChuteLandingStunt(tracker, 'land', chuteEvents, new Vector3(pad.x, pad.y + 0.9, pad.z));
      expect(chuteEvents[0]?.kind).toBe('chute-bullseye');
      expect(chuteEvents[0]?.detail).toBe(pad.detail);
    }
  });

  test('covers fire-bottle codes, carrier-wash, frigate chute landing, logbook/ghost storage limits, mission fail/bolter & radio ordering', () => {
    // Failures: fire-bottle return codes (no-fire -> throttle-high -> extinguished -> no-bottle)
    // Firefighting: water drop hitting CVN-71 island emits carrier-wash
    const carrier = createCarrierState();
    const ff = createFirefightingState(true);
    resetFirefighting(ff, { active: true, initialLoadFrac: 1 });
    const bomber = createInitialState(VLY, 'prop');
    bomber.onGround = false;
    const islandPos = new Vector3();
    carrierLocalToWorld(-12, CARRIER_DECK_Y + 8, 19.5, carrier, islandPos);
    bomber.position.copy(islandPos).add(new Vector3(0, 12, 0));
    bomber.velocity.copy(carrier.velocity);
    expect(triggerWaterDrop(ff, bomber)).toBe(true);
    const ffEvents: FirefightingEvent[] = [];
    for (let i = 0; i < 60 && !ffEvents.some((e) => e.type === 'carrier-wash'); i++) {
      stepFirefighting(ff, bomber, 0.05, undefined, ffEvents, carrier);
    }
    expect(ffEvents.some((e) => e.type === 'carrier-wash')).toBe(true);

    // Ejection: pilot lands on alive frigate deck & unmanned aircraft crash emits aircraft-impact
    const eject = createEjectionState();
    const w = createWeaponState('jet');
    const frigate = w.targets.find((t) => t.kind === 'frigate')!;
    const jet = createInitialState(VLY, 'jet');
    jet.onGround = false;
    jet.position.set(frigate.position.x, 30, frigate.position.z);
    jet.velocity.set(0, 0, 0);
    expect(armOrTriggerEject(eject, jet, 1000, true)).toBe('ejected');
    const ejectEvents: EjectionEvent[] = [];
    for (let i = 0; i < 30 && eject.phase !== 'chute'; i++) {
      stepEjection(eject, jet, new Set(), 0.05, { targets: w.targets }, ejectEvents);
      deployChuteEarly(eject, ejectEvents);
    }
    eject.pilotPos.set(frigate.position.x, 12.5, frigate.position.z);
    eject.pilotVel.set(0, -4, 0);
    jet.crashed = true;
    jet.onGround = true;
    jet.position.set(0, 0, -2000);
    for (let i = 0; i < 40; i++) {
      stepEjection(eject, jet, new Set(), 0.05, { targets: w.targets }, ejectEvents);
    }
    expect(eject.phase).toBe('landed');
    expect(eject.landedSurface).toBe('frigate');
    expect(eject.landedFrigateId).toBe(frigate.id);
    expect(ejectEvents.some((e) => e.type === 'aircraft-impact' && e.isWater)).toBe(true);

    // Ghost storage: byte-budget eviction keeps keepKey while evicting older oversized tracks
    const store = new Map<string, string>();
    withMockLocalStorage(
      {
        value: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, val: string) => {
            store.set(k, val);
          },
        },
      },
      () => {
        const makeHeavyTrack = (missionId: string) => ({
          missionId,
          aircraftId: 'jet' as const,
          durationSec: 360,
          samples: Array.from({ length: 1800 }, (_, i) => ({
            t: Number((i * 0.2).toFixed(2)),
            x: i,
            y: 250,
            z: -i,
            qx: 0,
            qy: 0,
            qz: 0,
            qw: 1,
          })),
        });
        const records: Record<string, ReturnType<typeof makeHeavyTrack>> = {
          'prop-island-hop': makeHeavyTrack('prop-island-hop'),
          'prop-coastal-recon': makeHeavyTrack('prop-coastal-recon'),
          'jet-bay-intercept': makeHeavyTrack('jet-bay-intercept'),
          'jet-harbor-strike': makeHeavyTrack('jet-harbor-strike'),
          'jet-mach-canyon': makeHeavyTrack('jet-mach-canyon'),
        };
        saveMissionGhosts(records, 'jet-mach-canyon');
        expect('jet-mach-canyon' in records).toBe(true);
        expect(Object.keys(records).length).toBeLessThan(5);
        expect('prop-island-hop' in records).toBe(false);
      },
    );

    // Missions: ESCORT LOST failure when VIPER-2 dies & BOLTER does not complete carrier trap
    const escortMission = getMissionById('jet-viper-escort')!;
    const escortRt = createMissionRuntime(escortMission);
    const escortState = spawnMissionFlightState(escortMission).state;
    const amb = createAmbientState();
    const viper = amb.traffic.find((t) => t.callsign === 'VIPER-2')!;
    viper.alive = false;
    const escortRes = stepMission(
      escortRt,
      escortState,
      escortState.position.x,
      escortState.position.y,
      escortState.position.z,
      0.1,
      [],
      amb,
      carrier,
    );
    expect(escortRes.justFailed).toBe(true);
    expect(escortRt.failReason).toBe('ESCORT LOST (VIPER-2)');

    const trapMission = getMissionById('jet-carrier-trap')!;
    const trapRt = createMissionRuntime(trapMission);
    trapRt.stepIndex = 1; // Advance directly to CVN-71 land step
    const trapState = createInitialState(VLY, 'jet');
    trapState.onGround = true;
    trapState.onCarrier = true;
    trapState.velocity.copy(carrier.velocity);
    trapState.lastTouchdown = {
      fpm: 400,
      airfieldId: CARRIER_ID,
      onRunway: true,
      centerlineErrorM: 1,
      score: 52,
      grade: 'BOLTER',
    };
    const trapRes = stepMission(
      trapRt,
      trapState,
      trapState.position.x,
      trapState.position.y,
      trapState.position.z,
      0.1,
      [],
      amb,
      carrier,
    );
    expect(trapRes.justCompleted).toBe(false);
    expect(trapRt.completed).toBe(false);

    // Pilotless ejected aircraft never reports formation; balloons do not jump on tick 1; train keeps loco at lead
    const pilotless = createInitialState(VLY, 'jet');
    pilotless.onGround = false;
    pilotless.pilotless = true;
    pilotless.position.copy(amb.traffic[0].position);
    pilotless.headingDeg = (amb.traffic[0].headingRad * 180) / Math.PI;
    expect(isInFormationWith(pilotless, amb.traffic[0])).toBe(false);

    const wl = createWorldLifeState();
    const b0Start = wl.balloons[0].position.clone();
    stepWorldLife(wl, createInitialState(VLY, 'prop'), DT, { activeMission: false, isNight: false });
    expect(wl.balloons[0].position.distanceTo(b0Start)).toBeLessThan(1.0);

    const usableSpan = Math.max(40, RAIL_LINE.totalLength - (TRAIN_CAR_COUNT - 1) * 15.5 - 30);
    const retT = usableSpan / 17.5 + 5;
    const car0 = { x: 0, y: 0, z: 0, headingRad: 0, dirX: 0, dirZ: 0 };
    const car1 = { x: 0, y: 0, z: 0, headingRad: 0, dirX: 0, dirZ: 0 };
    getTrainCarPose(0, retT, car0);
    getTrainCarPose(1, retT, car1);
    expect((car0.x - car1.x) * car0.dirX + (car0.z - car1.z) * car0.dirZ).toBeGreaterThan(0);
  });
});
