import { Vector3, Quaternion } from 'three';
import {
  AIRCRAFT,
  getAircraftDef,
  isArmedAircraft,
  isJetClass,
  isWaterBomberCapable,
  resolveDefaultDepartureIndex,
} from './aircraft';
import {
  commandViperWingman,
  createAmbientState,
  resetAmbient,
  sampleWakeTurbulence,
  stepAmbient,
  triggerUfoFlyby,
  type AmbientEvent,
} from './ambient';
import { createAudio } from './audio';
import { SMOKE_PALETTES } from './effects';
import {
  CARRIER_DECK_Y,
  CARRIER_ID,
  carrierToAirfieldDef,
  computeMeatballOffset,
  createCarrierState,
  getCarrierDeckVelocity,
  resetCarrier,
  setCarrierPhase,
  stepCarrier,
  syncCarrierAirfieldDef,
} from './carrier';
import { createFlightController, deadzone, type GamepadInput } from './controls';
import {
  armOrTriggerEject,
  createEjectionState,
  deployChuteEarly,
  resetEjection,
  stepEjection,
  type EjectionEvent,
} from './ejection';
import {
  createFailureState,
  dischargeFireBottle,
  hasActiveFailure,
  resetFailures,
  stepFailures,
  triggerFailure,
  type FailureEvent,
  type FailureKind,
} from './failures';
import {
  createFirefightingState,
  resetFirefighting,
  stepFirefighting,
  triggerWaterDrop,
  type FirefightingEvent,
} from './firefighting';
import {
  computeGhostSplitSec,
  createGhostRecorder,
  createTrailRecorder,
  finalizeGhostTrack,
  loadMissionGhosts,
  recordGhostFrame,
  recordTrailPoint,
  resetGhostRecorder,
  resetTrail,
  sampleGhostTrack,
  saveMissionGhosts,
  type GhostTrack,
} from './ghost';
import { createHud, type TargetHudCue, type WaypointHudCue } from './hud';
import { computeLiveSolarPhase, createLandmarkState, resetLandmarkState, stepLandmarksAndThreads } from './landmarks';
import { loadLogbook, recordDiscovery, saveLogbook } from './logbook';
import type { MapLiveData, MapWaypoint } from './mapChart';
import { clamp, computeBearingDeg, moveToward, NM_TO_METERS } from './math';
import { DEFAULT_MINIMAP_RANGE_IDX, MINIMAP_RANGES_NM, type MinimapOrient } from './minimap';
import {
  createMissionRuntime,
  getMissionById,
  getMissionObjectiveView,
  MISSIONS,
  parseMissionRecordsJson,
  spawnMissionFlightState,
  stepMission,
  type MissionRuntime,
} from './missions';
import { createInitialState, stepPhysics, syncTelemetry, type FlightState } from './physics';
import {
  createRadioState,
  getActiveRadioLine,
  pushRadioCall,
  queueRadioSequence,
  resetRadio,
  stepRadioQueue,
} from './radio';
import { createRefuelState, resetRefuel, stepRefuel, triggerManualService, type RefuelEvent } from './refuel';
import {
  advanceReplay,
  clearReplay,
  createReplayRecorder,
  recordReplayFrame,
  sampleReplayState,
  scrubReplay,
  startReplay,
  stepReplaySpeed,
  stopReplay,
  toggleReplayPause,
} from './replay';
import { createStormCellState, resetStormCell, sampleStormWindAndFog, stepStormCell, type StormEvent } from './storm';
import {
  awardCustomStunt,
  createStuntTracker,
  recordChuteLandingStunt,
  resetStuntTracker,
  stepStunts,
  type StuntEvent,
} from './stunts';
import {
  AIRFIELDS,
  AREA_52_POS,
  AREA_52_RESTRICTED_RADIUS_M,
  AREA_52_SILO_POS,
  getActiveRunwayEnd,
  getAirfieldAirportId,
} from './terrain';
import {
  clearTargetDesignation,
  createWeaponState,
  cycleTarget,
  deployFlares,
  fireMissile,
  getActiveMissileCamTarget,
  resetWeapons,
  selectHudTargetCue,
  stepWeapons,
  syncCarrierTarget,
  toggleTurretMode,
  type TargetKind,
  type WeaponEvent,
} from './weapons';
import { sampleLocalWind, sampleMagneticAnomaly, WEATHER_PRESETS } from './weather';
import {
  copyPoseSnapshot,
  createPoseSnapshot,
  createWorld,
  interpolateFlightPose,
  parseGraphicsQuality,
  type CameraMode,
  type GraphicsQuality,
  type ProjectedScreenPoint,
  type TimeOfDay,
} from './world';
import { createWorldLifeState, resetWorldLife, stepWorldLife, type WorldLifeEvent } from './worldLife';

const TARGET_KILL_CALLOUTS: Record<Exclude<TargetKind, 'carrier'>, string> = {
  drone: 'Fox-2 splash, target drone down!',
  bandit: 'Splash one! Aggressor bandit destroyed!',
  barge: 'Direct hit on naval barge!',
  frigate: 'Splash warship! Patrol frigate sunk!',
  radar: 'Shack! Coastal radar site destroyed!',
};

const FIXED_DT = 1 / 120;
const MAX_FRAME_DT = 0.05;

const CAMERA_MODES: readonly CameraMode[] = ['chase', 'cockpit', 'tower'];
const TIME_MODES: readonly TimeOfDay[] = ['day', 'sunset', 'night', 'live'];
const DEPARTURE_CYCLE = [0, 2, 1, AIRFIELDS.length] as const;

const PREVENT_DEFAULT_CODES = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'Slash',
  'Backspace',
  'PageUp',
  'PageDown',
  'Tab',
  'F1',
  'F2',
]);

const NON_MAC_CTRL_SAFE_CODES = new Set(['KeyM', 'Backslash']);
const MISSION_RECORDS_KEY = 'flight-sim-mission-records';
const GRAPHICS_QUALITY_KEY = 'flight-sim-graphics-quality';
const IS_MAC_PLATFORM =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

function readStorageItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage restriction errors
  }
}

function loadMissionRecords(): Record<string, number> {
  return parseMissionRecordsJson(readStorageItem(MISSION_RECORDS_KEY));
}

function saveMissionRecords(records: Record<string, number>): void {
  writeStorageItem(MISSION_RECORDS_KEY, JSON.stringify(records));
}

function loadGraphicsQuality(): GraphicsQuality {
  return parseGraphicsQuality(readStorageItem(GRAPHICS_QUALITY_KEY));
}

function saveGraphicsQuality(quality: GraphicsQuality): void {
  writeStorageItem(GRAPHICS_QUALITY_KEY, quality);
}

function isLiveNightPhase(phase: number): boolean {
  return phase >= 0.54 && phase <= 0.88;
}

function main(): void {
  const canvasEl = document.getElementById('sim-canvas');
  if (!(canvasEl instanceof HTMLCanvasElement)) throw new Error('Missing #sim-canvas');
  const canvas = canvasEl;
  const loadingEl = document.getElementById('hud-loading');
  const loadingStatusEl = document.getElementById('hud-loading-status');

  const ac = new AbortController();
  let disposed = false;
  let bootRafId = 0;
  let rafId = 0;
  let loadingFadeTimer = 0;
  let disposeRuntime: (() => void) | null = null;

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(bootRafId);
    cancelAnimationFrame(rafId);
    window.clearTimeout(loadingFadeTimer);
    ac.abort();
    disposeRuntime?.();
  }

  window.addEventListener('pagehide', cleanup, { signal: ac.signal });
  if (import.meta.hot) {
    import.meta.hot.dispose(cleanup);
  }

  function initSim(): void {
    if (disposed) return;
    const world = createWorld(canvas);
    const audio = createAudio();
    disposeRuntime = () => {
      world.dispose();
      audio.dispose();
    };
    const controller = createFlightController();

    let aircraftIdx = 0;
    let state = createInitialState(AIRFIELDS[0], AIRCRAFT[aircraftIdx]);
    let previewState = createInitialState(AIRFIELDS[0], AIRCRAFT[0]);
    const weapons = createWeaponState(AIRCRAFT[aircraftIdx].id);
    const previewWeapons = createWeaponState(AIRCRAFT[0].id);
    const ambient = createAmbientState();
    const carrier = createCarrierState();
    syncCarrierTarget(weapons, carrier);
    syncCarrierTarget(previewWeapons, carrier);
    const carrierAirfield = carrierToAirfieldDef(carrier);
    const stunts = createStuntTracker();
    const radio = createRadioState();
    const eject = createEjectionState();
    const failures = createFailureState(false);
    const firefighting = createFirefightingState(false);
    const refuel = createRefuelState();
    const storm = createStormCellState(false);
    const previewStorm = createStormCellState(false);
    const ghostRec = createGhostRecorder();
    const trail = createTrailRecorder();
    const replay = createReplayRecorder();
    const replayState = createInitialState(AIRFIELDS[0], AIRCRAFT[0]);
    const replayCarrier = createCarrierState();
    const prevPose = createPoseSnapshot(state);
    const interpState = createInitialState(AIRFIELDS[0], AIRCRAFT[aircraftIdx]);
    const projTargetPos = new Vector3();
    let lastTime: number | null = null;
    let accumulator = 0;
    let preReplayCamIdx = 0;
    const localWind = new Vector3();
    const camPosBuf = new Vector3();
    const toCamBuf = new Vector3();
    const ghostPos = new Vector3();
    const ghostQuat = new Quaternion();
    const missileCamBuf = { camPos: new Vector3(), lookAt: new Vector3() };
    let simElapsedSec = 0;
    let lastThermalStrength = 0;
    let smokeEnabled = false;
    let smokePaletteIdx = 0;
    let emergPanelOpen = false;
    let ghostEnabled = false;
    let missileCamEnabled = false;
    let wasMissileCamActive = false;
    let lastBirdAudioMs = 0;
    let prevFrameOnGround = true;
    let prevFrameOnCarrier = false;
    let prevCatapultTimer = 0;
    let pendingFireworksOrigin: Vector3 | null = null;
    let cameraIdx = 0;
    let timeIdx = 0;
    let windIdx = 0;
    let preStormWindIdx = 0;
    let airfieldIdx = 0;
    let quality: GraphicsQuality = loadGraphicsQuality();
    let minimapVisible = true;
    let minimapRangeIdx = DEFAULT_MINIMAP_RANGE_IDX;
    let minimapOrient: MinimapOrient = 'heading';
    let cleanView = false;
    let paused = false;
    let pausedBeforeModal = false;
    let activeMission: MissionRuntime | null = null;
    let customWaypoint: MapWaypoint | null = null;
    const missionRecords = loadMissionRecords();
    const missionGhosts = loadMissionGhosts();
    const logbook = loadLogbook();
    const landmarks = createLandmarkState();
    const worldLife = createWorldLifeState();
    let solarOffsetPhase = 0;
    let squawkCode = '1200';
    let squawkEntry = '1200';
    let squawkPanelOpen = false;
    let volcanoEruptTimerSec = 0;
    let monolithAwakeTimerSec = 0;
    let siloOpenTimerSec = 0;
    let siloOpenFrac = 0;
    let pendingWakeCallsign: string | null = null;
    let blackbirdPreviewUnlocked = false;
    let snapNextCamera = true;
    let prevPadMask = 0;
    let compassGlitchTimerSec = 0;
    let hangarSolarElapsedSec = 0;
    const hangar = {
      open: true,
      initialLaunch: true,
      selectedIdx: 0,
      airfieldIdx: 0,
      timeIdx: 0,
      windIdx: 0,
      autoRotate: true,
      resumePaused: false,
    };
    let glitchElapsedSec = 0;
    let announcedCessnaHigh = false;
    let announcedSpeedCheck = false;
    let announcedCycloneWall = false;
    let announcedSquall = false;
    let announcedBermuda = false;

    const keys = new Set<string>();
    const pendingWeaponEvents: WeaponEvent[] = [];
    const stepWeaponEvents: WeaponEvent[] = [];
    const wakeSample = { intensity: 0, rollTorque: 0, senderCallsign: null as string | null };
    const renderStormEnv = { rainIntensity: 0, fogBoost: 1 };
    let wasHangarOpenInHud = true;
    const pendingAmbientEvents: AmbientEvent[] = [];
    const pendingWorldAmbientEvents: AmbientEvent[] = [];
    const pendingStuntEvents: StuntEvent[] = [];
    const pendingEjectionEvents: EjectionEvent[] = [];
    const pendingFireEvents: FirefightingEvent[] = [];
    const pendingRefuelEvents: RefuelEvent[] = [];
    const pendingStormEvents: StormEvent[] = [];
    const pendingWorldLifeEvents: WorldLifeEvent[] = [];
    const pendingEffectWorldLifeEvents: WorldLifeEvent[] = [];
    const pendingFailureEvents: FailureEvent[] = [];
    const physicsStepEnv = {
      wind: localWind,
      carrier,
      ambient,
      extraMassKg: 0,
      extraDragN: 0,
      failures,
      wakeRollTorque: 0 as number | undefined,
      wakeIntensity: 0 as number | undefined,
    };
    const ejectionStepEnv = { wind: localWind, carrier, targets: weapons.targets };
    const landmarkStepOpts = {
      squawkCode: '1200',
      fogActive: false,
      stunts: undefined as typeof stunts | undefined,
      stuntEvents: pendingStuntEvents,
      onFoghorn: () => audio.playFoghorn(),
    };
    const worldLifeStepOpts = {
      eject,
      firefighting,
      activeMission: false,
      isNight: false,
      stunts: undefined as typeof stunts | undefined,
      stuntEvents: pendingStuntEvents,
    };
    const stuntStepExtras = {
      carrier,
      storm,
      isNight: false,
      area52Cleared: false,
      targets: weapons.targets,
    };
    const targetScreen: ProjectedScreenPoint = { x: 0, y: 0, visible: false, inFront: false };
    const targetCue: TargetHudCue = {
      kind: 'drone',
      distNm: 0,
      locked: false,
      lockStrength: 0,
      designated: false,
      turretTracked: false,
      screen: targetScreen,
    };
    const waypointWorldPos = new Vector3();
    const waypointScreen: ProjectedScreenPoint = { x: 0, y: 0, visible: false, inFront: false };
    const waypointCue: WaypointHudCue = {
      label: 'VLY 36',
      distNm: 0,
      bearingDeg: 0,
      screen: waypointScreen,
    };

    type ModalKind = 'mission' | 'logbook' | 'map';

    function getCurrentTargetAirfield() {
      return airfieldIdx >= AIRFIELDS.length
        ? syncCarrierAirfieldDef(carrier, carrierAirfield)
        : AIRFIELDS[airfieldIdx];
    }

    function buildMapLiveData(): MapLiveData {
      return {
        targetAirfield: getCurrentTargetAirfield(),
        customWaypoint,
        logbook,
        carrier,
        refuel,
        storm,
        ambient,
        worldLife,
        firefighting,
        trail,
        ghostTrack: activeMission ? (missionGhosts[activeMission.mission.id] ?? null) : null,
        missionObjective: activeMission
          ? getMissionObjectiveView(activeMission, state, weapons, ambient, carrier, firefighting)
          : null,
      };
    }

    function getOpenModal(): ModalKind | null {
      if (hud.isMissionModalOpen()) return 'mission';
      if (hud.isLogbookModalOpen()) return 'logbook';
      if (hud.isMapModalOpen()) return 'map';
      return null;
    }

    function setActiveModal(next: ModalKind | null): void {
      const cur = getOpenModal();
      if (next === cur) return;
      if (next !== null && replay.active) exitReplay(false);

      if (cur === 'mission') hud.setMissionModalOpen(false, activeMission?.mission.id ?? null, missionRecords);
      else if (cur === 'logbook') hud.setLogbookModalOpen(false, logbook);
      else if (cur === 'map') hud.setMapModalOpen(false);

      if (next === null) {
        paused = pausedBeforeModal;
        return;
      }

      if (cur === null) pausedBeforeModal = paused;
      paused = true;
      if (next === 'mission') hud.setMissionModalOpen(true, activeMission?.mission.id ?? null, missionRecords);
      else if (next === 'logbook') hud.setLogbookModalOpen(true, logbook);
      else hud.setMapModalOpen(true, state, buildMapLiveData());
    }

    const isArea52Cleared = (): boolean => squawkCode === '0051' || state.aircraftId === 'blackbird';
    const isArea52Intruder = (s: FlightState): boolean =>
      !isArea52Cleared() &&
      s.altitudeFeet < 4500 &&
      Math.hypot(s.position.x - AREA_52_POS.x, s.position.z - AREA_52_POS.z) <= AREA_52_RESTRICTED_RADIUS_M;

    function applySquawk(code: string): void {
      squawkCode = code;
      squawkEntry = code;
      radio.commsLost = code === '7600';
      const now = performance.now();
      const saySquawk = (sender: string, text: string, cat = 'sqk') => {
        if (pushRadioCall(radio, cat, sender, text, now, 1200)) audio.playRadioSquelch();
      };
      if (code === '7700') {
        audio.playCautionChime();
        saySquawk('VLY APP', 'Squawk 7700 acknowledged — priority vector cleared, runway lights full strobe!');
      } else if (code === '7600') {
        saySquawk('SQUAWK', 'Transponder 7600 NORDO — radio lost, watch Valley Tower Aldis light gun!');
      } else if (code === '0051') {
        blackbirdPreviewUnlocked = true;
        audio.playMonolithHum();
        triggerUfoFlyby(ambient, state);
        const nearA52 =
          Math.hypot(state.position.x - AREA_52_POS.x, state.position.z - AREA_52_POS.z) <=
          AREA_52_RESTRICTED_RADIUS_M * 1.4;
        saySquawk(
          'AREA 52',
          nearA52
            ? 'Clearance 0051 verified — Area 52 tactical lights hot & ramp open for service!'
            : 'Clearance 0051 verified — anomalous traffic overhead & X-52 Blackbird hangar unlocked (J)!',
        );
      } else if (code === '1986') {
        const sunsetIdx = TIME_MODES.indexOf('sunset');
        if (sunsetIdx >= 0) timeIdx = sunsetIdx;
        deployFlares(weapons, state, pendingWeaponEvents);
        saySquawk('VIPER-2', 'Talk to me, Goose.');
      } else {
        saySquawk('VLY APP', `Squawk ${code} radar contact.`);
      }
    }

    const hud = createHud(
      {
        onSelectMission(missionId) {
          audio.unlock();
          startMission(missionId);
        },
        onSelectAirfield(airfieldId) {
          customWaypoint = null;
          if (airfieldId === CARRIER_ID) {
            airfieldIdx = AIRFIELDS.length;
          } else {
            const found = AIRFIELDS.findIndex((a) => a.id === airfieldId);
            if (found >= 0) airfieldIdx = found;
          }
        },
        onPinWaypoint(wp) {
          customWaypoint = wp;
        },
        onClearWaypoint() {
          customWaypoint = null;
        },
        onSelectHangarAircraft(idx) {
          audio.unlock();
          selectHangarAircraft(idx);
        },
      },
      ac.signal,
    );

    function resetSimulationSubsystems(throttle = 0, flaps = 0, nozzleTargetDeg = 0): void {
      resetWeapons(weapons, state.aircraftId);
      syncCarrierTarget(weapons, carrier);
      resetAmbient(ambient);
      resetStuntTracker(stunts);
      resetRadio(radio);
      resetEjection(eject);
      resetRefuel(refuel);
      resetLandmarkState(landmarks);
      resetWorldLife(worldLife);
      resetStormCell(storm, Boolean(WEATHER_PRESETS[windIdx]?.hasStormCell), true);
      resetGhostRecorder(ghostRec);
      resetTrail(trail);
      if (replay.active) exitReplay(true);
      clearReplay(replay);
      wasMissileCamActive = false;
      prevFrameOnGround = state.onGround;
      prevFrameOnCarrier = state.onCarrier;
      prevCatapultTimer = 0;
      pendingFireworksOrigin = null;
      volcanoEruptTimerSec = 0;
      monolithAwakeTimerSec = 0;
      siloOpenTimerSec = 0;
      siloOpenFrac = 0;
      pendingWakeCallsign = null;
      squawkPanelOpen = false;
      emergPanelOpen = false;
      squawkCode = '1200';
      squawkEntry = '1200';
      compassGlitchTimerSec = 0;
      glitchElapsedSec = 0;
      announcedCessnaHigh = false;
      announcedSpeedCheck = false;
      announcedCycloneWall = false;
      announcedSquall = false;
      announcedBermuda = false;
      pendingWeaponEvents.length = 0;
      pendingAmbientEvents.length = 0;
      pendingWorldAmbientEvents.length = 0;
      pendingStuntEvents.length = 0;
      pendingEjectionEvents.length = 0;
      pendingFireEvents.length = 0;
      pendingRefuelEvents.length = 0;
      pendingStormEvents.length = 0;
      pendingWorldLifeEvents.length = 0;
      pendingEffectWorldLifeEvents.length = 0;
      pendingFailureEvents.length = 0;
      controller.reset({ throttle, flaps, nozzleTargetDeg });
      audio.reset();
      hud.reset();
      world.resetEffects();
      world.resetCameraLook(true);
      copyPoseSnapshot(state, prevPose);
      accumulator = 0;
      paused = false;
      pausedBeforeModal = false;
      snapNextCamera = true;
    }

    function startMission(missionId: string): void {
      const m = getMissionById(missionId);
      if (!m) {
        exitToFreeFlight();
        return;
      }
      const foundAc = AIRCRAFT.findIndex((a) => a.id === m.aircraftId);
      aircraftIdx = foundAc >= 0 ? foundAc : 0;
      const foundTod = TIME_MODES.indexOf(m.timeOfDay);
      timeIdx = foundTod >= 0 ? foundTod : 0;
      windIdx = clamp(m.windIndex, 0, WEATHER_PRESETS.length - 1);

      resetCarrier(carrier);
      const spawned = spawnMissionFlightState(m, carrier);
      state = spawned.state;
      const foundAf = AIRFIELDS.findIndex((a) => a.id === spawned.targetAirfield.id);
      airfieldIdx = m.targetAirfieldId === CARRIER_ID ? AIRFIELDS.length : foundAf >= 0 ? foundAf : 0;

      ambient.enabled = true;
      const isFireMission = Boolean(m.fireIds || m.initialWaterLoadFrac !== undefined);
      resetFirefighting(firefighting, {
        active: isFireMission,
        initialLoadFrac: m.initialWaterLoadFrac ?? 0,
        fireIds: m.fireIds,
      });
      resetSimulationSubsystems(spawned.initialThrottle, spawned.initialFlaps, spawned.initialNozzleDeg);
      resetFailures(failures, {
        initialFailures: m.initialFailures,
        currentFlaps: spawned.initialFlaps,
        randomEnabled: false,
      });
      if (hasActiveFailure(failures)) {
        pendingFailureEvents.push({
          type: 'triggered',
          message: `EMERGENCY · ${m.title.toUpperCase()} — Execute failure checklist!`,
        });
      }
      activeMission = createMissionRuntime(m);
      customWaypoint = null;
      hangar.open = false;
      hangar.initialLaunch = false;
      wasHangarOpenInHud = false;
      hud.setHangarView({ open: false });
      setActiveModal(null);
    }

    function exitToFreeFlight(): void {
      activeMission = null;
      hangar.open = false;
      hangar.initialLaunch = false;
      resetFirefighting(firefighting, { active: false });
      resetFailures(failures);
      paused = false;
      pausedBeforeModal = false;
      setActiveModal(null);
      resetFlight();
    }

    function createSpawnState(
      targetAirfieldIdx: number,
      acDef: (typeof AIRCRAFT)[number],
    ): { spawned: FlightState; nozzleDeg: number } {
      const nozzleDeg = acDef.vtolMaxNozzleDeg > 0 && targetAirfieldIdx >= AIRFIELDS.length ? 45 : 0;
      if (targetAirfieldIdx >= AIRFIELDS.length) {
        const next = createInitialState(syncCarrierAirfieldDef(carrier, carrierAirfield), acDef);
        next.position.y = CARRIER_DECK_Y + acDef.gearHeight;
        getCarrierDeckVelocity(next.position.x, next.position.z, carrier, next.velocity);
        next.onCarrier = true;
        next.nozzleDeg = nozzleDeg;
        syncTelemetry(next, undefined, carrier);
        return { spawned: next, nozzleDeg };
      }
      return { spawned: createInitialState(AIRFIELDS[targetAirfieldIdx], acDef), nozzleDeg };
    }

    function resetFlight(): void {
      if (activeMission) {
        startMission(activeMission.mission.id);
        return;
      }
      const acDef = AIRCRAFT[aircraftIdx];
      resetCarrier(carrier);
      resetFirefighting(firefighting, {
        active: isWaterBomberCapable(acDef.id) && firefighting.active,
        initialLoadFrac: isWaterBomberCapable(acDef.id) && firefighting.active ? 1 : 0,
      });
      const { spawned, nozzleDeg } = createSpawnState(airfieldIdx, acDef);
      state = spawned;
      resetSimulationSubsystems(0, 0, nozzleDeg);
      resetFailures(failures);
    }

    function exitReplay(snapCamera: boolean): void {
      stopReplay(replay);
      cameraIdx = preReplayCamIdx;
      if (snapCamera) snapNextCamera = true;
    }

    function isAircraftUnlocked(idx: number): boolean {
      const def = AIRCRAFT[idx];
      return !def.secret || logbook.area52Unlocked || blackbirdPreviewUnlocked;
    }

    function getUnlockedAircraftMask(): number {
      let mask = 0;
      for (let i = 0; i < AIRCRAFT.length; i++) {
        if (isAircraftUnlocked(i)) mask |= 1 << i;
      }
      return mask;
    }

    function getAirfieldShortLabel(afIdx: number): string {
      if (afIdx >= AIRFIELDS.length) return 'CVN-71';
      const af = AIRFIELDS[afIdx];
      const active = getActiveRunwayEnd(af.cx, af.cz, af.headingDeg, af);
      return `${getAirfieldAirportId(af)} ${active.runwayNumber}`;
    }

    function syncHangarPreview(resetLook = false): void {
      const unlocked = isAircraftUnlocked(hangar.selectedIdx);
      const previewAc = unlocked ? AIRCRAFT[hangar.selectedIdx] : AIRCRAFT[0];
      previewState = createSpawnState(hangar.airfieldIdx, previewAc).spawned;
      resetWeapons(previewWeapons, previewAc.id);
      syncCarrierTarget(previewWeapons, carrier);
      resetStormCell(previewStorm, Boolean(WEATHER_PRESETS[hangar.windIdx]?.hasStormCell), true);
      if (resetLook) world.resetCameraLook(true);
      snapNextCamera = true;
    }

    function selectHangarAircraft(idx: number): void {
      const count = AIRCRAFT.length;
      hangar.selectedIdx = ((idx % count) + count) % count;
      if (isAircraftUnlocked(hangar.selectedIdx)) {
        hangar.airfieldIdx = resolveDefaultDepartureIndex(
          AIRCRAFT[hangar.selectedIdx],
          hangar.airfieldIdx,
          AIRFIELDS.length,
        );
      }
      syncHangarPreview(true);
    }

    function openHangar(initialLaunch = false): void {
      if (replay.active) exitReplay(false);
      if (getOpenModal() !== null) setActiveModal(null);
      if (hud.isHelpOpen()) hud.toggleHelp();
      squawkPanelOpen = false;
      emergPanelOpen = false;
      keys.clear();
      if (!hangar.open && !initialLaunch) hangar.resumePaused = paused;
      hangar.open = true;
      hangar.initialLaunch = initialLaunch;
      hangar.selectedIdx = aircraftIdx;
      hangar.airfieldIdx = airfieldIdx;
      hangar.timeIdx = timeIdx;
      hangar.windIdx = windIdx;
      if (!initialLaunch) paused = true;
      syncHangarPreview(true);
    }

    function launchFromHangar(): void {
      if (!hangar.open || !isAircraftUnlocked(hangar.selectedIdx)) return;
      aircraftIdx = hangar.selectedIdx;
      airfieldIdx = hangar.airfieldIdx;
      timeIdx = hangar.timeIdx;
      windIdx = hangar.windIdx;
      preStormWindIdx = windIdx === STORM_PRESET_IDX ? 0 : windIdx;
      activeMission = null;
      hangar.open = false;
      hangar.initialLaunch = false;
      resetFirefighting(firefighting, { active: false });
      resetFlight();
    }

    function resumeFromHangar(): void {
      if (!hangar.open || hangar.initialLaunch) return;
      hangar.open = false;
      paused = hangar.resumePaused;
      world.resetCameraLook(true);
      snapNextCamera = true;
    }

    function cycleAircraft(): void {
      activeMission = null;
      for (let step = 1; step <= AIRCRAFT.length; step++) {
        const candidate = (aircraftIdx + step) % AIRCRAFT.length;
        if (isAircraftUnlocked(candidate)) {
          aircraftIdx = candidate;
          break;
        }
      }
      airfieldIdx = resolveDefaultDepartureIndex(AIRCRAFT[aircraftIdx], airfieldIdx, AIRFIELDS.length);
      resetFlight();
    }

    function startNextMission(): void {
      if (!activeMission) {
        startMission(MISSIONS[0].id);
        return;
      }
      const curIdx = MISSIONS.findIndex((m) => m.id === activeMission!.mission.id);
      const nextMission = MISSIONS[(curIdx + 1) % MISSIONS.length];
      startMission(nextMission.id);
    }

    function toggleGraphicsQuality(): void {
      quality = quality === 'simple' ? 'advanced' : 'simple';
      saveGraphicsQuality(quality);
    }

    function setCameraModeIndex(idx: number): void {
      cameraIdx = ((idx % CAMERA_MODES.length) + CAMERA_MODES.length) % CAMERA_MODES.length;
      world.resetCameraLook(true);
      snapNextCamera = true;
    }

    function cycleCamera(): void {
      setCameraModeIndex(cameraIdx + 1);
    }

    function togglePause(): void {
      if (replay.active) {
        toggleReplayPause(replay);
        return;
      }
      if (getOpenModal() !== null) return;
      paused = !paused;
    }

    function triggerFireMissile(): void {
      if (paused || replay.active || state.crashed || state.pilotless) return;
      if (isWaterBomberCapable(state.aircraftId) && firefighting.active) {
        triggerWaterDrop(firefighting, state, pendingFireEvents);
        return;
      }
      fireMissile(weapons, state, pendingWeaponEvents);
    }

    function toggleOrTriggerWaterOps(): void {
      if (paused || replay.active || state.crashed || state.pilotless || !isWaterBomberCapable(state.aircraftId))
        return;
      if (!firefighting.active) {
        resetFirefighting(firefighting, { active: true, initialLoadFrac: 1 });
        if (
          pushRadioCall(
            radio,
            'fire-ops',
            'VLY OPS',
            'Wildfires reported! Drop with Space/8, skim ocean to refill!',
            performance.now(),
            2500,
          )
        ) {
          audio.playRadioSquelch();
        }
        return;
      }
      if (firefighting.tankLoadFrac > 0.05 && !state.onGround) {
        triggerWaterDrop(firefighting, state, pendingFireEvents);
      } else if (!activeMission) {
        resetFirefighting(firefighting, { active: false });
        if (worldLife.dispatch?.kind === 'spot-fire') worldLife.dispatch = null;
      }
    }

    function triggerDeployFlares(): void {
      if (paused || replay.active || state.crashed || state.pilotless) return;
      deployFlares(weapons, state, pendingWeaponEvents);
    }

    function triggerEject(): void {
      if (paused || replay.active || state.crashed || state.pilotless || hud.isMissionModalOpen()) return;
      const res = armOrTriggerEject(eject, state, performance.now(), false, pendingEjectionEvents);
      if (res === 'ejected') {
        world.resetCameraLook(true);
        snapNextCamera = true;
      }
    }

    function bindHudButton(id: string, onClick: (e: MouseEvent) => void): void {
      const el = document.getElementById(id);
      if (!(el instanceof HTMLButtonElement)) return;
      el.addEventListener(
        'click',
        (e) => {
          el.blur();
          onClick(e);
        },
        { signal: ac.signal },
      );
    }

    const STORM_PRESET_IDX = WEATHER_PRESETS.findIndex((p) => Boolean(p.hasStormCell));
    function toggleStormMode(): void {
      audio.unlock();
      if (STORM_PRESET_IDX < 0) return;
      if (windIdx === STORM_PRESET_IDX) {
        windIdx = preStormWindIdx === STORM_PRESET_IDX ? 0 : preStormWindIdx;
        resetStormCell(storm, false, true);
      } else {
        preStormWindIdx = windIdx;
        windIdx = STORM_PRESET_IDX;
        resetStormCell(storm, true, true);
      }
    }

    function toggleDrillFailure(kind: FailureKind): void {
      audio.unlock();
      triggerFailure(failures, kind, state.flaps, pendingFailureEvents);
    }

    function toggleSquawkPanel(): void {
      audio.unlock();
      squawkPanelOpen = !squawkPanelOpen;
      if (squawkPanelOpen) {
        squawkEntry = '';
        emergPanelOpen = false;
      }
    }

    function toggleEmergPanel(): void {
      audio.unlock();
      emergPanelOpen = !emergPanelOpen;
      if (emergPanelOpen) squawkPanelOpen = false;
    }

    function computeNextTimeIdx(curIdx: number, shiftHeld: boolean): number {
      const liveIdx = TIME_MODES.indexOf('live');
      const nextIdx = shiftHeld ? (curIdx === liveIdx ? 0 : liveIdx) : (curIdx + 1) % TIME_MODES.length;
      if (TIME_MODES[nextIdx] === 'live' && curIdx !== liveIdx) {
        const prev = TIME_MODES[curIdx];
        solarOffsetPhase = prev === 'sunset' ? 0.48 : prev === 'night' ? 0.7 : 0.18;
      }
      return nextIdx;
    }

    function cycleNextDeparture(curIdx: number): number {
      const pos = DEPARTURE_CYCLE.indexOf(curIdx);
      return DEPARTURE_CYCLE[(pos + 1) % DEPARTURE_CYCLE.length];
    }

    function cycleHangarDeparture(): void {
      hangar.airfieldIdx = cycleNextDeparture(hangar.airfieldIdx);
      syncHangarPreview(true);
    }

    function cycleHangarWeather(): void {
      hangar.windIdx = (hangar.windIdx + 1) % WEATHER_PRESETS.length;
      resetStormCell(previewStorm, Boolean(WEATHER_PRESETS[hangar.windIdx]?.hasStormCell), true);
    }

    function cycleTimeOfDay(shiftHeld: boolean): void {
      timeIdx = computeNextTimeIdx(timeIdx, shiftHeld);
    }

    function toggleOrCycleSmoke(shiftHeld: boolean): void {
      if (shiftHeld) {
        smokePaletteIdx = (smokePaletteIdx + 1) % SMOKE_PALETTES.length;
        smokeEnabled = true;
      } else {
        smokeEnabled = !smokeEnabled;
      }
    }

    function cycleNozzleInput(): void {
      if (!paused && !replay.active && !state.crashed && !state.pilotless) {
        controller.cycleNozzlePreset(AIRCRAFT[aircraftIdx].vtolMaxNozzleDeg);
      }
    }

    function handleTargetModeAction(shiftHeld: boolean): boolean {
      if (
        paused ||
        !isArmedAircraft(state.aircraftId) ||
        state.crashed ||
        state.pilotless ||
        replay.active ||
        weapons.friendlyFirePenalty !== null
      ) {
        return false;
      }
      if (shiftHeld) clearTargetDesignation(weapons);
      else cycleTarget(weapons, state);
      return true;
    }

    for (const [id, onClick] of [
      [
        'hud-aircraft',
        () => {
          audio.unlock();
          openHangar(false);
        },
      ],
      [
        'hud-hangar-airfield',
        () => {
          audio.unlock();
          cycleHangarDeparture();
        },
      ],
      [
        'hud-hangar-tod',
        (e: MouseEvent) => {
          audio.unlock();
          hangar.timeIdx = computeNextTimeIdx(hangar.timeIdx, e.shiftKey);
        },
      ],
      [
        'hud-hangar-weather',
        () => {
          audio.unlock();
          cycleHangarWeather();
        },
      ],
      [
        'hud-hangar-orbit',
        () => {
          audio.unlock();
          hangar.autoRotate = !hangar.autoRotate;
        },
      ],
      [
        'hud-hangar-sfx',
        () => {
          audio.toggleMute();
        },
      ],
      [
        'hud-hangar-missions',
        () => {
          audio.unlock();
          setActiveModal('mission');
        },
      ],
      [
        'hud-hangar-resume',
        () => {
          audio.unlock();
          resumeFromHangar();
        },
      ],
      [
        'hud-hangar-start',
        () => {
          audio.unlock();
          launchFromHangar();
        },
      ],
      ['hud-mission', () => setActiveModal(hud.isMissionModalOpen() ? null : 'mission')],
      ['hud-logbook', () => setActiveModal(hud.isLogbookModalOpen() ? null : 'logbook')],
      ['hud-logbook-close', () => setActiveModal(null)],
      ['hud-map', () => setActiveModal(hud.isMapModalOpen() ? null : 'map')],
      ['hud-map-close', () => setActiveModal(null)],
      ['hud-squawk', toggleSquawkPanel],
      [
        'hud-squawk-close',
        () => {
          squawkPanelOpen = false;
        },
      ],
      ['hud-mission-close', () => setActiveModal(null)],
      ['hud-mission-free', exitToFreeFlight],
      ['hud-mission-retry', resetFlight],
      ['hud-mission-exit', exitToFreeFlight],
      ['hud-mission-replay', resetFlight],
      ['hud-mission-to-free', exitToFreeFlight],
      ['hud-mission-next', startNextMission],
      ['hud-fail-retry', resetFlight],
      ['hud-fail-to-free', exitToFreeFlight],
      ['hud-cam', cycleCamera],
      ['hud-tod', (e: MouseEvent) => cycleTimeOfDay(e.shiftKey)],
      ['hud-storm', toggleStormMode],
      ['hud-sfx', () => audio.toggleMute()],
      ['hud-gfx', toggleGraphicsQuality],
      [
        'hud-traffic',
        () => {
          ambient.enabled = !ambient.enabled;
        },
      ],
      ['hud-smoke', (e: MouseEvent) => toggleOrCycleSmoke(e.shiftKey)],
      [
        'hud-water',
        () => {
          audio.unlock();
          toggleOrTriggerWaterOps();
        },
      ],
      ['hud-nozzle', cycleNozzleInput],
      [
        'hud-ghost',
        () => {
          ghostEnabled = !ghostEnabled;
        },
      ],
      [
        'hud-mcam',
        () => {
          missileCamEnabled = !missileCamEnabled;
        },
      ],
      [
        'hud-eject',
        () => {
          audio.unlock();
          triggerEject();
        },
      ],
      ['hud-emerg', toggleEmergPanel],
      [
        'hud-emerg-close',
        () => {
          emergPanelOpen = false;
        },
      ],
      [
        'hud-fire-bottle',
        () => {
          if (paused || replay.active || state.crashed || state.pilotless) return;
          audio.unlock();
          const res = dischargeFireBottle(failures, state.throttle, pendingFailureEvents);
          if (res === 'extinguished') audio.playFireBottle();
        },
      ],
      [
        'hud-fail-birds',
        () => {
          audio.unlock();
          failures.randomEnabled = !failures.randomEnabled;
          if (failures.randomEnabled) ambient.enabled = true;
        },
      ],
      ['hud-fail-engout', () => toggleDrillFailure('engineOut')],
      ['hud-fail-fire', () => toggleDrillFailure('engineFire')],
      ['hud-fail-gear', () => toggleDrillFailure('gearJam')],
      ['hud-fail-flaps', () => toggleDrillFailure('flapJam')],
      ['hud-fail-hyd', () => toggleDrillFailure('hydraulicsDegraded')],
      [
        'hud-fail-clear',
        () => {
          resetFailures(failures, { randomEnabled: false });
          pendingFailureEvents.push({ type: 'cleared', message: 'All emergency failures cleared.' });
        },
      ],
      [
        'hud-clean',
        () => {
          cleanView = !cleanView;
        },
      ],
      [
        'hud-restore',
        () => {
          cleanView = false;
        },
      ],
      ['hud-pause', togglePause],
      ['hud-help-btn', () => hud.toggleHelp()],
      [
        'hud-flares',
        () => {
          audio.unlock();
          triggerDeployFlares();
        },
      ],
      [
        'hud-target-mode',
        (e: MouseEvent) => {
          handleTargetModeAction(e.shiftKey);
        },
      ],
      [
        'hud-turret-mode',
        () => {
          if (
            paused ||
            !isArmedAircraft(state.aircraftId) ||
            state.crashed ||
            state.pilotless ||
            replay.active ||
            weapons.friendlyFirePenalty !== null
          )
            return;
          toggleTurretMode(weapons);
        },
      ],
      [
        'hud-minimap-orient',
        () => {
          minimapOrient = minimapOrient === 'heading' ? 'north' : 'heading';
        },
      ],
      [
        'hud-minimap-zoom',
        () => {
          minimapRangeIdx = (minimapRangeIdx + 1) % MINIMAP_RANGES_NM.length;
        },
      ],
      ['hud-minimap-expand', () => setActiveModal('map')],
    ] as readonly [string, (e: MouseEvent) => void][]) {
      bindHudButton(id, onClick);
    }

    document.getElementById('hud-minimap-canvas')?.addEventListener(
      'click',
      () => {
        audio.unlock();
        setActiveModal('map');
      },
      { signal: ac.signal },
    );

    document.getElementById('hud-squawk-keys')?.addEventListener(
      'click',
      (e) => {
        const btn = (e.target as Element | null)?.closest('button');
        if (!(btn instanceof HTMLButtonElement)) return;
        audio.unlock();
        const preset = btn.dataset.sqkPreset;
        const digit = btn.dataset.sqkDigit;
        const action = btn.dataset.sqkAction;
        if (preset) {
          applySquawk(preset);
          squawkPanelOpen = false;
        } else if (action === 'clr') {
          squawkEntry = '';
        } else if (digit && digit.length === 1) {
          squawkEntry = (squawkEntry + digit).slice(0, 4);
          audio.playMorsePing();
          if (squawkEntry.length === 4) {
            applySquawk(squawkEntry);
            squawkPanelOpen = false;
          }
        }
        btn.blur();
      },
      { signal: ac.signal },
    );

    window.addEventListener('pointerdown', () => audio.unlock(), { signal: ac.signal });

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.metaKey || e.code === 'MetaLeft' || e.code === 'MetaRight') {
          keys.clear();
          return;
        }
        if (e.altKey) return;
        audio.unlock();

        const openModal = getOpenModal();
        if (openModal !== null) {
          if (e.code === 'Tab') {
            if (hud.cycleModalFocus(e.shiftKey)) e.preventDefault();
            return;
          }
          if (
            openModal === 'map' &&
            (e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'ArrowUp' || e.code === 'ArrowDown')
          ) {
            e.preventDefault();
          }
          if (e.repeat) return;
          if (e.ctrlKey && !IS_MAC_PLATFORM && !NON_MAC_CTRL_SAFE_CODES.has(e.code)) return;
          if (e.code === 'Escape') {
            setActiveModal(null);
          } else if (openModal === 'mission' && e.code === 'KeyO') {
            setActiveModal(null);
          } else if (openModal === 'logbook' && e.code === 'F2') {
            setActiveModal(null);
          } else if (openModal === 'map') {
            if (e.code === 'KeyG' && !e.shiftKey) setActiveModal(null);
            else if (e.code === 'Equal' || e.code === 'NumpadAdd') hud.zoomMap(0.75);
            else if (e.code === 'Minus' || e.code === 'NumpadSubtract') hud.zoomMap(1.33);
            else if (e.code === 'ArrowLeft') hud.panMap(-80, 0);
            else if (e.code === 'ArrowRight') hud.panMap(80, 0);
            else if (e.code === 'ArrowUp') hud.panMap(0, -80);
            else if (e.code === 'ArrowDown') hud.panMap(0, 80);
            else if (e.code === 'KeyC') hud.centerMapOnAircraft(state);
          }
          if (e.ctrlKey) e.preventDefault();
          return;
        }

        if (!hangar.open) {
          if (PREVENT_DEFAULT_CODES.has(e.code) || (!replay.active && e.code === 'Enter')) {
            e.preventDefault();
          }
          keys.add(e.code);
        }

        if (replay.active) {
          if (e.code === 'ArrowLeft') {
            scrubReplay(replay, -0.75);
            return;
          }
          if (e.code === 'ArrowRight') {
            scrubReplay(replay, 0.75);
            return;
          }
        }

        if (e.repeat) return;
        if (e.ctrlKey && !IS_MAC_PLATFORM && !NON_MAC_CTRL_SAFE_CODES.has(e.code)) return;

        if (replay.active) {
          if (e.code === 'Space') {
            toggleReplayPause(replay);
            return;
          }
          if (e.code === 'Comma') {
            stepReplaySpeed(replay, -1);
            return;
          }
          if (e.code === 'Period') {
            stepReplaySpeed(replay, 1);
            return;
          }
        }

        if (hangar.open) {
          let hangarHandled = true;
          switch (e.code) {
            case 'ArrowUp':
            case 'ArrowLeft':
              selectHangarAircraft(hangar.selectedIdx - 1);
              break;
            case 'ArrowDown':
            case 'ArrowRight':
              selectHangarAircraft(hangar.selectedIdx + 1);
              break;
            case 'Enter':
            case 'Space':
              if (e.target instanceof HTMLButtonElement) {
                if (e.code === 'Space') e.target.click();
              } else {
                launchFromHangar();
              }
              break;
            case 'Escape':
              resumeFromHangar();
              break;
            case 'KeyN':
              cycleHangarDeparture();
              break;
            case 'KeyT':
              hangar.timeIdx = computeNextTimeIdx(hangar.timeIdx, e.shiftKey);
              break;
            case 'KeyV':
              cycleHangarWeather();
              break;
            case 'KeyC':
              hangar.autoRotate = !hangar.autoRotate;
              break;
            case 'KeyM':
              audio.toggleMute();
              break;
            case 'KeyK':
              toggleGraphicsQuality();
              break;
            case 'KeyO':
              setActiveModal('mission');
              break;
            case 'F2':
              setActiveModal('logbook');
              break;
            default:
              hangarHandled = false;
              break;
          }
          if (hangarHandled && (PREVENT_DEFAULT_CODES.has(e.code) || e.ctrlKey)) e.preventDefault();
          return;
        }

        let handled = true;
        switch (e.code) {
          case 'Space':
            if (eject.phase === 'rocket') {
              deployChuteEarly(eject, pendingEjectionEvents);
              break;
            }
            triggerFireMissile();
            break;
          case 'Enter':
            triggerFireMissile();
            break;
          case 'Digit0':
            triggerEject();
            break;
          case 'Digit6':
            missileCamEnabled = !missileCamEnabled;
            break;
          case 'Digit7':
            ghostEnabled = !ghostEnabled;
            break;
          case 'Digit8':
            toggleOrTriggerWaterOps();
            break;
          case 'Digit9':
            cycleNozzleInput();
            break;
          case 'Digit5':
          case 'Period':
            triggerDeployFlares();
            break;
          case 'Tab':
            handled = handleTargetModeAction(e.shiftKey);
            break;
          case 'Backspace':
            if (!paused && !state.crashed && !state.pilotless && !replay.active) {
              const res = triggerManualService(refuel, state, weapons, carrier, pendingRefuelEvents, isArea52Cleared());
              if (res === 'not-landed') {
                const onUnClearedA52 =
                  state.onGround &&
                  !isArea52Cleared() &&
                  Math.hypot(state.position.x - AREA_52_POS.x, state.position.z - AREA_52_POS.z) <= 320;
                if (
                  pushRadioCall(
                    radio,
                    'service-deny',
                    onUnClearedA52 ? 'AREA 52 GND' : 'CREW CHIEF',
                    onUnClearedA52
                      ? 'Clearance 0051 required — refueling denied!'
                      : 'Land cleanly on runway or CVN-71 to refuel & reload!',
                    performance.now(),
                    3500,
                  )
                ) {
                  audio.playRadioSquelch();
                }
              }
            }
            break;
          case 'KeyF':
            controller.toggleFlaps();
            break;
          case 'KeyL':
            controller.toggleAssist();
            break;
          case 'KeyC':
            cycleCamera();
            break;
          case 'Digit1':
            setCameraModeIndex(0);
            break;
          case 'Digit2':
            setCameraModeIndex(1);
            break;
          case 'Digit3':
            setCameraModeIndex(2);
            break;
          case 'KeyJ':
            cycleAircraft();
            break;
          case 'KeyT':
            cycleTimeOfDay(e.shiftKey);
            break;
          case 'KeyV': {
            windIdx = (windIdx + 1) % WEATHER_PRESETS.length;
            if (WEATHER_PRESETS[windIdx]?.hasStormCell) {
              resetStormCell(storm, true, true);
            } else {
              preStormWindIdx = windIdx;
              resetStormCell(storm, false, true);
            }
            break;
          }
          case 'KeyU':
            if (e.shiftKey) {
              commandViperWingman(ambient, state, weapons.targets, pendingAmbientEvents);
            } else {
              ambient.enabled = !ambient.enabled;
            }
            break;
          case 'KeyY':
            toggleOrCycleSmoke(e.shiftKey);
            break;
          case 'KeyN': {
            customWaypoint = null;
            airfieldIdx = cycleNextDeparture(airfieldIdx);
            break;
          }
          case 'KeyK':
            toggleGraphicsQuality();
            break;
          case 'KeyG':
            if (e.shiftKey) {
              minimapVisible = !minimapVisible;
            } else {
              setActiveModal('map');
            }
            break;
          case 'F1':
            cleanView = !cleanView;
            break;
          case 'F2':
            setActiveModal('logbook');
            break;
          case 'KeyM':
            audio.toggleMute();
            break;
          case 'Backslash':
            controller.resetTrim();
            break;
          case 'KeyP':
            togglePause();
            break;
          case 'KeyI':
            if (replay.active) {
              exitReplay(true);
            } else if (getOpenModal() === null && startReplay(replay)) {
              preReplayCamIdx = cameraIdx;
              cameraIdx = 2; // Start replay in cinematic Flyby/Tower view
              snapNextCamera = true;
            }
            break;
          case 'Backquote':
            toggleEmergPanel();
            break;
          case 'KeyO':
            setActiveModal('mission');
            break;
          case 'Escape':
            if (replay.active) {
              exitReplay(true);
            } else if (getOpenModal() !== null) {
              setActiveModal(null);
            } else if (squawkPanelOpen) {
              squawkPanelOpen = false;
            } else if (emergPanelOpen) {
              emergPanelOpen = false;
            } else if (hud.isHelpOpen()) {
              hud.toggleHelp();
            } else {
              togglePause();
            }
            break;
          case 'KeyH':
            hud.toggleHelp();
            break;
          case 'KeyR':
            resetFlight();
            break;
          default:
            handled = false;
            break;
        }
        if (handled && e.ctrlKey) e.preventDefault();
      },
      { signal: ac.signal },
    );

    window.addEventListener(
      'keyup',
      (e) => {
        if (e.code === 'MetaLeft' || e.code === 'MetaRight') keys.clear();
        else keys.delete(e.code);
      },
      { signal: ac.signal },
    );
    window.addEventListener('blur', () => keys.clear(), { signal: ac.signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) keys.clear();
      },
      { signal: ac.signal },
    );
    window.addEventListener('resize', () => world.resize(window.innerWidth, window.innerHeight), { signal: ac.signal });

    const gamepadButtonActions: readonly [number, () => void][] = [
      [1, () => controller.toggleFlaps()],
      [2, cycleAircraft],
      [3, cycleCamera],
      [4, triggerDeployFlares],
      [5, triggerFireMissile],
    ];

    function sampleGamepad(): GamepadInput | undefined {
      const pads = navigator.getGamepads?.();
      let pad: Gamepad | null = null;
      if (pads) {
        for (let i = 0; i < pads.length; i++) {
          const candidate = pads[i];
          if (candidate && candidate.connected) {
            pad = candidate;
            break;
          }
        }
      }
      if (!pad) {
        prevPadMask = 0;
        return undefined;
      }

      for (const [btnIdx, onPress] of gamepadButtonActions) {
        const bit = 1 << btnIdx;
        const down = Boolean(pad.buttons[btnIdx]?.pressed);
        if (down && (prevPadMask & bit) === 0) onPress();
        prevPadMask = down ? prevPadMask | bit : prevPadMask & ~bit;
      }

      return {
        roll: deadzone(pad.axes[0] ?? 0),
        pitch: deadzone(pad.axes[1] ?? 0),
        yaw: deadzone(pad.axes[2] ?? 0),
        throttleUp: pad.buttons[7]?.value ?? 0,
        throttleDown: pad.buttons[6]?.value ?? 0,
        brake: Boolean(pad.buttons[0]?.pressed),
      };
    }

    function renderFrame(now: number, frameDt: number): void {
      if (hangar.open) {
        hangarSolarElapsedSec += frameDt;
        const hangarTimeOfDay = TIME_MODES[hangar.timeIdx];
        const hangarSolarPhase = computeLiveSolarPhase(
          hangar.initialLaunch ? hangarSolarElapsedSec : simElapsedSec,
          solarOffsetPhase,
        );
        const hangarLiveIsNight = isLiveNightPhase(hangarSolarPhase);
        const hangarTimeLabel =
          hangarTimeOfDay === 'live' ? (hangarLiveIsNight ? 'LIVE ☾' : 'LIVE ☀') : hangarTimeOfDay.toUpperCase();
        const hangarWeather = WEATHER_PRESETS[hangar.windIdx];
        const hangarTargetAf =
          hangar.airfieldIdx >= AIRFIELDS.length
            ? syncCarrierAirfieldDef(carrier, carrierAirfield)
            : AIRFIELDS[hangar.airfieldIdx];
        world.update(previewState, 'chase', frameDt, {
          timeOfDay: hangarTimeOfDay,
          solarPhase: hangarSolarPhase,
          landmarks,
          snapCamera: snapNextCamera,
          weapons: previewWeapons,
          carrier,
          storm: previewStorm,
          fogScale: hangarWeather.fogScale,
          cloudDropM: hangarWeather.cloudDropM,
          showThermals: hangarWeather.thermalPeakMps > 0,
          windVector: hangarWeather.baseWind,
          quality,
          targetAirfield: hangarTargetAf,
          nowMs: now,
          showcaseMode: true,
          showcaseAutoRotate: hangar.autoRotate,
          hideAircraft: !isAircraftUnlocked(hangar.selectedIdx),
        });
        snapNextCamera = false;
        audio.update(previewState, true, 0, previewWeapons);
        wasHangarOpenInHud = true;
        hud.setHangarView({
          open: true,
          initialLaunch: hangar.initialLaunch,
          selectedIdx: hangar.selectedIdx,
          unlockedMask: getUnlockedAircraftMask(),
          airfieldLabel: getAirfieldShortLabel(hangar.airfieldIdx),
          timeLabel: hangarTimeLabel,
          weatherLabel: hangarWeather.label,
          autoRotate: hangar.autoRotate,
          muted: audio.isMuted(),
          quality,
        });
        return;
      }

      if (wasHangarOpenInHud) {
        wasHangarOpenInHud = false;
        hud.setHangarView({ open: false });
      }

      const cameraMode = CAMERA_MODES[cameraIdx];
      const timeOfDay = TIME_MODES[timeIdx];
      const weatherPreset = WEATHER_PRESETS[windIdx];
      const targetAirfield = getCurrentTargetAirfield();

      const activeStep =
        activeMission && !activeMission.completed ? activeMission.mission.steps[activeMission.stepIndex] : undefined;
      const suppressCarrierAutoLock =
        (activeStep?.kind === 'land' && activeStep.airfieldIds.includes(CARRIER_ID)) || state.flaps >= 0.5;

      if (!paused && !replay.active) {
        const padInput = sampleGamepad();
        const turretFireHeld = keys.has('Slash') || keys.has('Digit4');
        accumulator += frameDt;
        while (accumulator >= FIXED_DT) {
          copyPoseSnapshot(state, prevPose);
          simElapsedSec += FIXED_DT;
          const prevX = state.position.x;
          const prevY = state.position.y;
          const prevZ = state.position.z;
          const sortieFailed = Boolean(activeMission?.failed || weapons.friendlyFirePenalty);
          stepCarrier(carrier, FIXED_DT);
          storm.active = Boolean(weatherPreset.hasStormCell);
          storm.offshoreActive = true;
          stepStormCell(
            storm,
            state.position,
            FIXED_DT,
            pendingStormEvents,
            !state.crashed && !state.pilotless && !state.onGround,
          );
          compassGlitchTimerSec = Math.max(0, compassGlitchTimerSec - FIXED_DT);
          volcanoEruptTimerSec = Math.max(0, volcanoEruptTimerSec - FIXED_DT);
          monolithAwakeTimerSec = Math.max(0, monolithAwakeTimerSec - FIXED_DT);
          siloOpenTimerSec = Math.max(0, siloOpenTimerSec - FIXED_DT);
          siloOpenFrac = moveToward(siloOpenFrac, siloOpenTimerSec > 0 ? 1 : 0, FIXED_DT * 0.65);
          const area52ClearedNow = isArea52Cleared();
          glitchElapsedSec += FIXED_DT;
          lastThermalStrength = sampleLocalWind(
            weatherPreset,
            simElapsedSec,
            state.position,
            ambient,
            localWind,
            firefighting,
            storm,
            volcanoEruptTimerSec > 0,
          );
          controller.step(state, keys, FIXED_DT, padInput);
          const wake =
            !state.onGround && !state.crashed && !state.pilotless
              ? sampleWakeTurbulence(ambient, refuel, state.position, wakeSample)
              : null;
          if (wake?.senderCallsign) pendingWakeCallsign = wake.senderCallsign;
          physicsStepEnv.extraMassKg = firefighting.extraMassKg;
          physicsStepEnv.extraDragN = firefighting.extraDragN;
          physicsStepEnv.wakeRollTorque = wake?.rollTorque;
          physicsStepEnv.wakeIntensity = wake?.intensity;
          stepPhysics(state, controller.input, FIXED_DT, physicsStepEnv);
          stepFailures(failures, state, FIXED_DT, ambient, pendingFailureEvents);
          stepFirefighting(firefighting, state, FIXED_DT, localWind, pendingFireEvents, carrier);
          if (eject.phase !== 'none') {
            stepEjection(eject, state, keys, FIXED_DT, ejectionStepEnv, pendingEjectionEvents);
          }
          stepRefuel(refuel, state, weapons, FIXED_DT, carrier, pendingRefuelEvents, area52ClearedNow);
          recordReplayFrame(replay, state, smokeEnabled, carrier.phase, FIXED_DT);
          recordTrailPoint(trail, state, FIXED_DT);
          if (activeMission && !activeMission.completed && !activeMission.failed) {
            recordGhostFrame(ghostRec, state, FIXED_DT);
          }
          const stepEvents = stepWeapons(
            weapons,
            state,
            FIXED_DT,
            localWind,
            carrier,
            suppressCarrierAutoLock,
            turretFireHeld && !sortieFailed && !state.pilotless,
            ambient,
            stepWeaponEvents,
          );
          let stepBlastPos: Vector3 | null = null;
          for (const ev of stepEvents) {
            pendingWeaponEvents.push(ev);
            if (ev.type === 'impact') stepBlastPos = ev.position;
          }
          const livePhaseNow = computeLiveSolarPhase(simElapsedSec, solarOffsetPhase);
          const isNightNow = timeOfDay === 'night' || (timeOfDay === 'live' && isLiveNightPhase(livePhaseNow));
          const ambEventStart = pendingAmbientEvents.length;
          stepAmbient(ambient, state, FIXED_DT, pendingAmbientEvents, stepBlastPos, smokeEnabled, weapons.targets);
          for (let ei = ambEventStart; ei < pendingAmbientEvents.length; ei++) {
            const aev = pendingAmbientEvents[ei];
            if (aev.type === 'wingman-kill') {
              weapons.kills++;
              const wev: WeaponEvent = {
                type: 'impact',
                position: aev.position,
                kind: 'target',
                targetKind: aev.targetKind,
                destroyed: true,
              };
              stepEvents.push(wev);
              pendingWeaponEvents.push(wev);
            }
          }
          const activeStunts = !sortieFailed && !state.pilotless ? stunts : undefined;
          landmarkStepOpts.squawkCode = squawkCode;
          landmarkStepOpts.fogActive = weatherPreset.fogScale > 1.5;
          landmarkStepOpts.stunts = activeStunts;
          stepLandmarksAndThreads(landmarks, state, FIXED_DT, landmarkStepOpts);
          worldLifeStepOpts.activeMission = Boolean(activeMission);
          worldLifeStepOpts.isNight = isNightNow;
          worldLifeStepOpts.stunts = activeStunts;
          stepWorldLife(worldLife, state, FIXED_DT, worldLifeStepOpts, pendingWorldLifeEvents);
          if (activeStunts) {
            stuntStepExtras.isNight = isNightNow;
            stuntStepExtras.area52Cleared = area52ClearedNow;
            stepStunts(stunts, state, ambient, FIXED_DT, pendingStuntEvents, stuntStepExtras);
          }
          if (activeMission && !activeMission.completed && !activeMission.failed) {
            const mRes = stepMission(
              activeMission,
              state,
              prevX,
              prevY,
              prevZ,
              FIXED_DT,
              stepEvents,
              ambient,
              carrier,
              firefighting,
              failures,
            );
            if (mRes.justCompleted && activeMission.completionTimeSec !== null) {
              const mId = activeMission.mission.id;
              const prevBest = missionRecords[mId];
              const isNewBest = prevBest === undefined || activeMission.completionTimeSec < prevBest;
              if (isNewBest) {
                missionRecords[mId] = activeMission.completionTimeSec;
                saveMissionRecords(missionRecords);
              }
              if (isNewBest || !missionGhosts[mId]) {
                missionGhosts[mId] = finalizeGhostTrack(ghostRec, mId, state, activeMission.completionTimeSec);
                saveMissionGhosts(missionGhosts, mId);
              }
              pendingFireworksOrigin = state.onCarrier
                ? carrier.position.clone()
                : new Vector3(targetAirfield.cx, targetAirfield.elevation, targetAirfield.cz);
            }
          }
          accumulator -= FIXED_DT;
        }
      }

      const sayRadio = (cat: string, sender: string, text: string, cdMs = 8000): void => {
        if (pushRadioCall(radio, cat, sender, text, now, cdMs)) {
          audio.playRadioSquelch();
        }
      };
      if (stepRadioQueue(radio, now)) {
        audio.playRadioSquelch();
      }

      const canAwardStunt = !activeMission?.failed && weapons.friendlyFirePenalty === null && !state.pilotless;
      for (const ev of pendingWeaponEvents) {
        if (ev.type === 'launch') {
          audio.playMissileLaunch();
          if (ev.hostile) {
            sayRadio('rwr', 'AIR BOSS', 'CVN-71 defensive Sea Sparrow away — Phalanx active!', 6500);
          }
        } else if (ev.type === 'turret-fire') {
          audio.playTurretShot();
        } else if (ev.type === 'flare-deploy') {
          audio.playFlarePop();
        } else if (ev.type === 'impact') {
          if (ev.special === 'monolith') {
            monolithAwakeTimerSec = 10;
            audio.playMonolithHum();
            sayRadio(
              'monolith',
              'AREA 52',
              'Unknown electromagnetic shield absorbed missile impact — pull clear!',
              8000,
            );
            continue;
          }
          if (ev.special === 'volcano') {
            volcanoEruptTimerSec = 60;
            if (canAwardStunt) {
              awardCustomStunt(
                stunts,
                'volcano-eruption',
                'WAKE THE GIANT',
                'MT. PYRE ERUPTION',
                60,
                pendingStuntEvents,
              );
            }
            sayRadio(
              'volcano',
              'SEISMIC OPS',
              'Mt. Pyre caldera eruption triggered — extreme thermal updrafts active!',
              12000,
            );
          }
          if (ev.kind !== 'bullet-hit' || ev.destroyed) {
            audio.playExplosion(ev.position.distanceTo(state.position), ev.kind === 'water');
          }
          if (ev.kind === 'intercept') {
            sayRadio('intercept', 'AWACS', 'CVN-71 Phalanx CIWS intercepted inbound missile!', 4000);
          } else if (ev.kind === 'decoy') {
            sayRadio(
              'decoy',
              'AWACS',
              ev.enemyDecoy ? 'Bandit popped flares — AIM-9 decoyed!' : 'Flares out — hostile SAM decoyed!',
              3500,
            );
          } else if (ev.kind === 'player') {
            sayRadio('mayday', 'AWACS', 'Mayday! Aircraft hit by CVN-71 air defenses!', 4000);
          } else if (ev.kind === 'traffic') {
            sayRadio(
              'mayday',
              'AIRSPACE CTRL',
              `MAYDAY — Friendly fire! You downed ${ev.trafficCallsign ?? 'civilian traffic'}! Press R to retry!`,
              1500,
            );
          } else if (ev.kind === 'bullet-hit' && ev.trafficCallsign && !ev.destroyed) {
            sayRadio('friendly-warn', 'ATC', `Check fire! Friendly traffic ${ev.trafficCallsign} taking rounds!`, 4000);
          } else if ((ev.kind === 'target' || (ev.kind === 'bullet-hit' && ev.destroyed)) && ev.targetKind) {
            if (ev.targetKind === 'carrier') {
              if (ev.destroyed) {
                sayRadio('kill', 'AWACS', 'Direct hit — Carrier CVN-71 sunk!', 1800);
              } else {
                const pct = Math.round(((ev.hpRemaining ?? 0) / Math.max(1, ev.maxHp ?? 3)) * 100);
                sayRadio('kill', 'AWACS', `Direct hit on CVN-71! Hull integrity ${pct}%`, 1200);
              }
            } else {
              sayRadio('kill', 'AWACS', TARGET_KILL_CALLOUTS[ev.targetKind], 5000);
            }
          }
        }
      }
      if (pendingWakeCallsign) {
        sayRadio('wake', 'VLY APP', `Caution wake turbulence — heavy ${pendingWakeCallsign} ahead!`, 12000);
        pendingWakeCallsign = null;
      }
      if (pendingAmbientEvents.length > 0) {
        const nearVly = Math.hypot(state.position.x, state.position.z) <= 5556;
        for (const ev of pendingAmbientEvents) {
          if (ev.type === 'flock-scatter') {
            if (now - lastBirdAudioMs >= 3000) {
              audio.playBirdScatter();
              lastBirdAudioMs = now;
            }
            sayRadio('birds', 'VLY TWR', 'Caution, bird activity along shoreline', 18000);
          } else if (ev.type === 'ai-touchdown') {
            pendingWorldAmbientEvents.push(ev);
          } else if (ev.type === 'ufo-sighting') {
            sayRadio('ufo', 'AWACS', "Fast mover at 12 o'clock — Mach 4.2?! Disregard... weather balloon.", 25000);
          } else if (ev.type === 'atc-chatter' && (nearVly || ev.sender === 'VIPER-2')) {
            if (
              pushRadioCall(radio, 'atc-chatter', ev.sender, ev.text, now, ev.urgent ? 2500 : 7500, 4200, !ev.urgent)
            ) {
              audio.playRadioSquelch();
            }
          }
        }
        pendingAmbientEvents.length = 0;
      }
      let stormHitNote: string | null = null;
      if (pendingStormEvents.length > 0) {
        for (const ev of pendingStormEvents) {
          if (ev.type === 'thunder') {
            audio.playThunder(ev.distanceM, ev.intensity);
          } else if (ev.type === 'lightning' && ev.distanceM < 1800) {
            sayRadio('storm', 'VLY APP', 'Severe thunderstorm cell active — wind shear & lightning!', 18000);
          } else if (ev.type === 'near-miss' && !state.crashed && !state.pilotless && !state.onGround) {
            audio.playThunder(30, 1.0);
            compassGlitchTimerSec = 4.0;
            if (!failures.hydraulicsDegraded) {
              triggerFailure(failures, 'hydraulicsDegraded', state.flaps, pendingFailureEvents, true);
              stormHitNote = 'LIGHTNING STRIKE — 4s static glitch & HYD LOW! Recover in EMERG (`)';
            } else if (!failures.engineFire && failures.fireBottlesRemaining > 0) {
              triggerFailure(failures, 'engineFire', state.flaps, pendingFailureEvents, true);
              stormHitNote = 'LIGHTNING STRIKE — ENGINE FIRE! Cut throttle (Z) & pull Fire Bottle!';
            } else {
              stormHitNote = 'LIGHTNING STRIKE — 4s compass/radio static glitch!';
            }
          }
        }
        pendingStormEvents.length = 0;
      }
      if (pendingFailureEvents.length > 0) {
        for (const ev of pendingFailureEvents) {
          if (ev.type === 'belly-landing') {
            audio.playBellyScrape();
            sayRadio('emerg', 'VLY TWR', ev.message, 3500);
          } else if (ev.type === 'fire-extinguished') {
            sayRadio('emerg', 'PILOT', ev.message, 2500);
          } else if (ev.type === 'bird-strike' || ev.type === 'fire-seized' || ev.type === 'triggered') {
            audio.playCautionChime();
            sayRadio('emerg', 'WARN', ev.message, 2000);
          } else if (ev.type === 'cleared') {
            sayRadio('emerg', 'SYS', ev.message, 1500);
          }
        }
        pendingFailureEvents.length = 0;
      }
      if (stormHitNote) {
        sayRadio('storm-hit', 'WARN', stormHitNote, 3000);
      }
      if (pendingFireEvents.length > 0) {
        for (const ev of pendingFireEvents) {
          if (ev.type === 'scoop-start') {
            sayRadio('scoop', 'VLY OPS', 'Skimming water — tank filling!', 5000);
          } else if (ev.type === 'tank-full') {
            sayRadio('tank-full', 'VLY OPS', 'Water tank 100% full — pull up!', 5000);
          } else if (ev.type === 'drop-start') {
            audio.playWaterDrop();
          } else if (ev.type === 'fire-extinguished') {
            audio.playFireExtinguished();
            sayRadio('fire-out', 'VLY OPS', `${ev.fireLabel ?? 'Wildfire'} extinguished!`, 3000);
          } else if (ev.type === 'volcano-steam') {
            audio.playWaterDrop();
            if (canAwardStunt) {
              awardCustomStunt(stunts, 'volcano-steam', 'GEOTHERMAL STEAM', 'MT. PYRE CRATER', 15, pendingStuntEvents);
            }
            sayRadio('vsteam', 'VLY OPS', 'Well... you made an awful lot of steam in that crater!', 8000);
          } else if (ev.type === 'tower-wash') {
            audio.playWaterDrop();
            if (canAwardStunt) {
              awardCustomStunt(stunts, 'window-wash', 'UNSOLICITED WASH', 'VLY TOWER', 15, pendingStuntEvents);
            }
            sayRadio('twash', 'VLY TWR', 'Thanks for washing the windows... we did not ask for this.', 8000);
          } else if (ev.type === 'carrier-wash') {
            audio.playWaterDrop();
            if (canAwardStunt) {
              awardCustomStunt(stunts, 'window-wash', 'UNSOLICITED WASH', 'CVN-71 PRI-FLY', 15, pendingStuntEvents);
            }
            sayRadio('cwash', 'AIR BOSS', 'Who just dumped seawater on Pri-Fly?! I have my eyes on you!', 8000);
          }
        }
      }
      if (pendingRefuelEvents.length > 0) {
        for (const ev of pendingRefuelEvents) {
          if (ev.type === 'low-fuel') {
            audio.playCautionChime();
            sayRadio(
              'low-fuel',
              'WARN',
              getAircraftDef(state.aircraftId).canAerialRefuel
                ? 'Bingo fuel! Land at VLY/RDG/CVN or rendezvous with TEXACO-1 at 4,800 ft!'
                : 'Low fuel warning! Land at Valley Intl or Ridge Strip to refuel!',
              10000,
            );
          } else if (ev.type === 'fuel-empty') {
            audio.playCautionChime();
            sayRadio('fuel-empty', 'WARN', 'FUEL EXHAUSTED — Engine flameout! Pitch for best glide!', 6000);
          } else if (ev.type === 'aar-approach') {
            sayRadio('aar', 'TEXACO-1', 'Pre-contact — stabilize behind boom & match 205 kt!', 9000);
          } else if (ev.type === 'aar-connect') {
            audio.playRefuelConnect();
            sayRadio('aar', 'TEXACO-1', 'Contact! Transferring fuel — hold formation!', 3500);
          } else if (ev.type === 'aar-disconnect') {
            sayRadio('aar', 'TEXACO-1', 'Breakaway — boom disconnected!', 3000);
          } else if (ev.type === 'aar-complete') {
            audio.playRefuelComplete();
            sayRadio('aar', 'TEXACO-1', 'Transfer complete — 100% fuel, cleared off left wing!', 4000);
          } else if (ev.type === 'aar-unsupported') {
            sayRadio(
              'aar',
              'TEXACO-1',
              `Negative, ${getAircraftDef(state.aircraftId).hudLabel} not AAR-equipped — land at airfield for fuel!`,
              9000,
            );
          } else if (ev.type === 'ground-service-start') {
            sayRadio('service', `${ev.padId} GND`, 'Ground crew connected — refueling & servicing aircraft...', 4000);
          } else if (ev.type === 'ground-rearm-complete') {
            sayRadio('rearm', `${ev.padId} GND`, 'Ordnance & countermeasures reloaded!', 2500);
          } else if (ev.type === 'ground-service-complete') {
            audio.playRefuelComplete();
            sayRadio('service-done', `${ev.padId} GND`, '100% fuel & ordnance ready — cleared for departure!', 4000);
          }
        }
        pendingRefuelEvents.length = 0;
      }
      if (pendingEjectionEvents.length > 0) {
        for (const ev of pendingEjectionEvents) {
          if (ev.type === 'armed') {
            sayRadio('eject-arm', 'WARN', 'Ejection handle armed — press 0 or EJECT again!', 1400);
          } else if (ev.type === 'canopy-jettison') {
            audio.playCanopyBlow();
            sayRadio('eject', 'PILOT', 'Ejecting! Ejecting!', 2000);
          } else if (ev.type === 'rocket-ignite') {
            audio.playEjectRocket();
          } else if (ev.type === 'chute-deploy') {
            audio.playChuteOpen();
            sayRadio('chute', 'AIR BOSS', 'Good chute! Steer with A/D, flare with S!', 3000);
          } else if (ev.type === 'pilot-landed' && ev.surface) {
            recordChuteLandingStunt(stunts, ev.surface, pendingStuntEvents, ev.position, weapons.targets);
            const sarLine =
              ev.surface === 'carrier'
                ? 'Pilot safe on CVN-71 deck!'
                : ev.surface === 'frigate'
                  ? 'Pilot safe on frigate deck!'
                  : ev.surface === 'water'
                    ? 'Splashdown in strait — SAR helo inbound!'
                    : 'Pilot safe on ground — rescue team en route!';
            sayRadio('sar', 'SAR', sarLine, 3000);
          } else if (ev.type === 'aircraft-impact') {
            audio.playExplosion(ev.position.distanceTo(eject.pilotPos), Boolean(ev.isWater));
          }
        }
        pendingEjectionEvents.length = 0;
      }
      if (pendingWorldLifeEvents.length > 0) {
        for (const ev of pendingWorldLifeEvents) {
          if (ev.type === 'whale-breach') {
            pendingEffectWorldLifeEvents.push(ev);
            if (ev.nearby) audio.playWhaleSong();
          } else if (ev.type === 'distress-flare') {
            pendingEffectWorldLifeEvents.push(ev);
            audio.playFlarePop();
          } else if (ev.type === 'dispatch-started') {
            const msg =
              ev.kind === 'spot-fire'
                ? 'Dispatch: Spot brushfire reported SE bay — tank loaded!'
                : ev.kind === 'distress-flare'
                  ? 'USCG: Sailboat sighting red flares South Bay — fly low to mark!'
                  : 'VLY TWR: Hot-air balloon festival launching East Ridge!';
            sayRadio('dispatch', 'USCG', msg, 8000);
          } else if (ev.type === 'dispatch-completed') {
            audio.playStuntChime();
            sayRadio('dispatch-done', 'USCG', `Dispatch cleared (${ev.label}) — great assist!`, 5000);
          } else if (ev.type === 'sar-inbound') {
            sayRadio('sar-in', 'RESCUE 65', 'Coast Guard 65 inbound on your PLB beacon — hold tight!', 4000);
          } else if (ev.type === 'sar-hoisting') {
            sayRadio('sar-hoist', 'RESCUE 65', 'Direct overhead, lowering rescue basket!', 4000);
          } else if (ev.type === 'sar-rescued') {
            audio.playStuntChime();
            sayRadio('sar-ok', 'RESCUE 65', 'Pilot hoisted safely aboard — ready for next sortie (R)!', 8000);
          } else if (ev.type === 'sleigh-cameo') {
            sayRadio(
              'sleigh',
              'VLY APP',
              'Traffic... uh, sleigh at 1,500 ft with a red nose beacon? Happy holidays!',
              25000,
            );
          }
        }
        pendingWorldLifeEvents.length = 0;
      }
      if (pendingStuntEvents.length > 0) {
        const wasArea52Unlocked = logbook.area52Unlocked;
        let logbookChanged = false;
        for (const ev of pendingStuntEvents) {
          const res = recordDiscovery(logbook, ev.kind, ev.points, ev.combo ?? 1);
          if (res.unlockedNew || ev.points > 0) logbookChanged = true;
          hud.showStunt(ev, now);
          if (ev.kind === 'mach-boom') {
            audio.playSonicBoom();
          } else if (ev.kind === 'polaroid') {
            audio.playCameraShutter();
          } else if (ev.kind === 'monolith-contact') {
            audio.playMonolithHum();
            monolithAwakeTimerSec = 10;
            triggerUfoFlyby(ambient, state, true);
          } else if (ev.kind === 'hangar-52') {
            audio.playMonolithHum();
          } else if (ev.kind === 'sub-level-4') {
            audio.playMonolithHum();
            siloOpenTimerSec = 14;
            triggerUfoFlyby(ambient, state, true, {
              x: AREA_52_SILO_POS.x,
              y: AREA_52_POS.elevation + 2,
              z: AREA_52_SILO_POS.z,
            });
          } else {
            audio.playStuntChime();
          }
          if (ev.kind === 'hangar-park') {
            sayRadio('hpark', 'VLY GND', `Nice parking — ${ev.detail} is yours!`, 12000);
          } else if (ev.kind === 'barrel-roll' && ev.detail === 'TRIPLE!') {
            sayRadio('roll3', 'VIPER-2', 'Do a barrel roll!', 12000);
          } else if (ev.kind === 'tower-buzz') {
            const buzzText =
              stunts.towerBuzzCount >= 3
                ? 'Possible pilot deviation — advise ready to copy phone number 555-0199!'
                : stunts.towerBuzzCount === 2
                  ? 'Second low pass — I have a number for you to copy when you land!'
                  : 'Negative Ghost Rider, the pattern is full!';
            sayRadio('buzz', 'VLY TWR', buzzText, 6000);
          } else if (ev.kind === 'carrier-buzz') {
            sayRadio('cbuzz', 'AIR BOSS', 'Somebody just spilled my coffee in Pri-Fly!', 10000);
          } else if (ev.kind === 'secret-base') {
            sayRadio(
              'a52',
              'AREA 52 TWR',
              isArea52Cleared()
                ? 'Clearance verified — ramp open for JP-8 & ordnance service.'
                : 'You did not see this runway. Refueling denied — depart!',
              15000,
            );
          } else if (ev.kind === 'hangar-52') {
            sayRadio('h52', 'HANGAR 52', 'Unmarked test hull confirmed — keep this bay off your log.', 14000);
          } else if (ev.kind === 'sub-level-4') {
            sayRadio('silo4', 'SUB-LEVEL 4', 'Blast doors unsealed — unknown craft ascending from shaft!', 15000);
          } else if (ev.kind === 'janet-escort') {
            sayRadio(
              'janet',
              'JANET-52',
              'Unlisted shuttle cleared straight-in for Area 52 — maintain separation.',
              12000,
            );
          } else if (ev.kind === 'island-hopper') {
            sayRadio('isle', 'VLY APP', 'Nice bush landing out in the archipelago!', 12000);
          } else if (ev.kind === 'eye-of-storm') {
            sayRadio('eye', 'AWACS', 'You punched through the eyewall — welcome to the calm eye!', 15000);
          } else if (ev.kind === 'stratosphere') {
            sayRadio('space', 'SPACE CTR', 'Above 10,000 ft — entering high-altitude jet stream!', 18000);
          } else if (ev.kind === 'off-the-chart') {
            sayRadio('chart', 'AWACS', 'You flew off the chart — oceanic squall line ahead!', 18000);
          } else if (ev.kind === 'volcano-diver') {
            sayRadio(
              'vdiver',
              'SEISMIC OPS',
              'Caldera temperatures climbing — watch your paintwork down there!',
              12000,
            );
          } else if (ev.kind === 'polaroid') {
            sayRadio('polaroid', 'VIPER-2', 'Communicating! You kept up foreign relations!', 12000);
          } else if (ev.kind === 'c172-trap') {
            sayRadio('c172trap', 'AIR BOSS', 'Wait... did a Skyhawk just catch the 3-wire?! Drinks are on me!', 15000);
          } else if (ev.kind === 'triangle-survivor') {
            sayRadio('bermuda-ok', 'VLY APP', 'Radar skin-paint restored — welcome back from the Triangle!', 12000);
          } else if (ev.kind === 'monolith-contact') {
            sayRadio('monolith', 'MONOLITH', 'My God... it is full of stars.', 15000);
          } else if (ev.kind === 'bridge-thread') {
            sayRadio('bthread', 'VLY TWR', 'Traffic cleared under East Strait Bridge span — showoff!', 12000);
          } else if (ev.kind === 'arch-thread') {
            sayRadio('athread', 'RDG OPS', 'Clean needle-thread through the Ridge Sea Arch!', 12000);
          } else if (ev.kind === 'hangar-thread') {
            sayRadio('hthread', 'OUTPOST', 'Barnstorming the abandoned dirigible bay — wild pass!', 12000);
          }
        }
        if (logbookChanged) saveLogbook(logbook);
        if (!wasArea52Unlocked && logbook.area52Unlocked) {
          queueRadioSequence(
            radio,
            'x52-unlock',
            [
              {
                sender: 'AREA 52 HANGAR',
                text: 'Classified X-52 Blackbird unlocked — press J to cycle aircraft!',
                delayMs: 2800,
                durationMs: 5500,
              },
            ],
            now,
            15000,
          );
        }
        pendingStuntEvents.length = 0;
      }

      const bermudaFrac = sampleMagneticAnomaly(state.position.x, state.position.z);
      if (!paused && !replay.active && !state.crashed && !state.pilotless) {
        if (state.catapultTimer > 0 && prevCatapultTimer <= 0) {
          audio.playCatapultLaunch();
        }
        prevCatapultTimer = state.catapultTimer;
        if (prevFrameOnGround && !state.onGround) {
          if (prevFrameOnCarrier) {
            sayRadio('takeoff', 'AIR BOSS', 'Good cat shot — clear the bow!', 6000);
          } else if (new Date().getHours() < 4) {
            sayRadio('takeoff', 'VLY TWR', 'Burning the midnight oil — cleared into the quiet dark.', 8000);
          } else {
            sayRadio('takeoff', 'VLY TWR', `Airborne — winds ${weatherPreset.label}, fly safe`, 8000);
          }
        } else if (!prevFrameOnGround && state.onGround && state.lastTouchdown) {
          const td = state.lastTouchdown;
          if (td.airfieldId === CARRIER_ID) {
            if (td.grade === 'BOLTER') {
              sayRadio('trap', 'LSO', 'Bolter, bolter! Full power, go around!', 5000);
            } else if (td.score >= 98) {
              sayRadio('trap', 'LSO', `${td.grade} (${td.score}/100) — textbook pass, frame that HUD!`, 5000);
              if (!pendingFireworksOrigin) pendingFireworksOrigin = carrier.position.clone();
            } else {
              sayRadio('trap', 'LSO', `${td.grade}! Nice trap (${td.score}/100)`, 5000);
            }
          } else if (td.grade === 'WATER OK') {
            sayRadio(
              'land',
              'COAST GUARD',
              td.score >= 92
                ? `Clean water touchdown (${td.score}/100), ${td.fpm} FPM!`
                : `Water landing ${td.fpm} FPM — floats holding!`,
              6000,
            );
          } else if (td.onRunway) {
            sayRadio(
              'land',
              `${td.airfieldId ?? 'VLY'} TWR`,
              td.score >= 98
                ? `Butter (${td.score}/100), ${td.fpm} FPM — pure aviation poetry!`
                : `Touchdown ${td.grade}, ${td.fpm} FPM`,
              6000,
            );
            if (td.score >= 98 && !pendingFireworksOrigin) {
              pendingFireworksOrigin = state.position.clone();
            }
          }
        }
        if (!state.onGround) {
          const gearH = AIRCRAFT[aircraftIdx].gearHeight;
          const mb = computeMeatballOffset(state.position.x, state.position.y, state.position.z, gearH, carrier);
          if (mb.visible && state.position.distanceTo(carrier.position) < 2200) {
            sayRadio('ball', 'LSO', 'Paddles contact — call the ball', 25000);
          }
          const prox = ambient.enabled ? ambient.nearestTraffic : null;
          if (prox && !prox.isFormation && prox.distanceM < 1200) {
            const altH = Math.round(prox.relAltFt / 100);
            const altTxt = altH === 0 ? 'same altitude' : `${altH > 0 ? '+' : '-'}${Math.abs(altH) * 100} ft`;
            sayRadio('tfc', 'VLY APP', `Traffic ${prox.clockPos} o'clock, ${altTxt}`, 20000);
          }
          if (!announcedCessnaHigh && !isJetClass(state.aircraftId) && state.altitudeFeet >= 6500) {
            announcedCessnaHigh = true;
            sayRadio(
              'cessna-hi',
              'CABIN',
              state.aircraftId === 'float'
                ? 'Unpressurized Beaver above 6,500 ft — bush-pilot heater at max!'
                : 'Unpressurized Cessna above 6,500 ft — oxygen optional, bravery required!',
              25000,
            );
          }
          if (!announcedSpeedCheck && state.mach >= 1.15 && state.altitudeFeet >= 7500) {
            announcedSpeedCheck = true;
            const seq =
              state.mach >= 2.8
                ? [
                    {
                      sender: 'PACIFIC 412',
                      text: 'LA Center, verify our groundspeed across the strait?',
                      delayMs: 0,
                      durationMs: 3200,
                    },
                    {
                      sender: 'LA CTR',
                      text: 'Pacific 412, showing 462 kt over the deck.',
                      delayMs: 3200,
                      durationMs: 3000,
                    },
                    {
                      sender: 'LA CTR',
                      text: `VIPER-1, I show you at Mach ${state.mach.toFixed(2)} — you win the frequency.`,
                      delayMs: 6400,
                      durationMs: 4400,
                    },
                  ]
                : [
                    {
                      sender: 'N172V',
                      text: 'LA Center, Cessna 172 request groundspeed check?',
                      delayMs: 0,
                      durationMs: 3200,
                    },
                    {
                      sender: 'LA CTR',
                      text: 'November 172V, I show you at 92 knots across the water.',
                      delayMs: 3200,
                      durationMs: 3000,
                    },
                    {
                      sender: 'LA CTR',
                      text: `Viper-1, groundspeed checks Mach ${state.mach.toFixed(2)} — everything looks great up there.`,
                      delayMs: 6400,
                      durationMs: 4200,
                    },
                  ];
            if (queueRadioSequence(radio, 'spdchk', seq, now, 30000)) {
              audio.playRadioSquelch();
            }
          }
          if (!announcedCycloneWall && storm.inCycloneWall) {
            announcedCycloneWall = true;
            sayRadio('cyclone', 'AWACS', 'Caution: Tropical cyclone eyewall — extreme shear & lightning!', 20000);
          }
          if (!announcedSquall && storm.squallFactor >= 0.35) {
            announcedSquall = true;
            sayRadio('squall', 'VLY APP', 'Oceanic squall line ahead — suggest vector back to Valley Intl!', 20000);
          }
          if (!announcedBermuda && bermudaFrac >= 0.25) {
            announcedBermuda = true;
            sayRadio('bermuda', 'UNIDENTIFIED', '4... 8... 15... 16... 23... 42... magnetic anomaly detected.', 25000);
          }
          if (isArea52Intruder(state)) {
            const area52DistM = Math.hypot(state.position.x - AREA_52_POS.x, state.position.z - AREA_52_POS.z);
            if (area52DistM <= 520) {
              if (
                pushRadioCall(
                  radio,
                  'a52-warn-2',
                  'AREA 52 TWR',
                  'Unidentified aircraft inside Area 52 perimeter — squawk 0051 or depart immediately!',
                  now,
                  18000,
                )
              ) {
                audio.playCautionChime();
                audio.playRadioSquelch();
              }
            } else if (
              pushRadioCall(
                radio,
                'a52-warn-1',
                'AREA 52 SEC',
                'Entering Restricted Airspace R-4808N — turn clear or squawk 0051!',
                now,
                20000,
              )
            ) {
              audio.playCautionChime();
              audio.playRadioSquelch();
            }
          }
        }
      } else {
        prevCatapultTimer = 0;
      }
      prevFrameOnGround = state.onGround;
      prevFrameOnCarrier = state.onCarrier;

      const missionObjective = activeMission
        ? getMissionObjectiveView(activeMission, state, weapons, ambient, carrier, firefighting)
        : null;
      const activeRwy = getActiveRunwayEnd(state.position.x, state.position.z, state.headingDeg, targetAirfield);

      let wpLabel: string;
      let wpBrg: number;
      let wpDistNm: number;
      if (missionObjective) {
        waypointWorldPos.set(missionObjective.x, missionObjective.y, missionObjective.z);
        wpLabel = missionObjective.label;
        wpBrg = missionObjective.bearingDeg;
        wpDistNm = missionObjective.distNm;
      } else if (customWaypoint) {
        waypointWorldPos.set(customWaypoint.x, customWaypoint.y, customWaypoint.z);
        wpLabel = customWaypoint.label;
        wpBrg = computeBearingDeg(state.position.x, state.position.z, waypointWorldPos.x, waypointWorldPos.z);
        wpDistNm =
          Math.hypot(waypointWorldPos.x - state.position.x, waypointWorldPos.z - state.position.z) / NM_TO_METERS;
      } else {
        waypointWorldPos.set(targetAirfield.cx, targetAirfield.elevation + 26, targetAirfield.cz);
        wpBrg = computeBearingDeg(state.position.x, state.position.z, waypointWorldPos.x, waypointWorldPos.z);
        wpLabel = `${getAirfieldAirportId(targetAirfield)} ${activeRwy.runwayNumber}`;
        wpDistNm =
          Math.hypot(waypointWorldPos.x - state.position.x, waypointWorldPos.z - state.position.z) / NM_TO_METERS;
      }

      let renderState: typeof state;
      let renderCarrier = carrier;
      let renderSmoke = smokeEnabled;
      let renderLagSec = 0;
      let overrideCamPos: Vector3 | null = null;
      let overrideCamLookAt: Vector3 | null = null;
      let missileCamActive = false;
      let replayInfo: { elapsedSec: number; durationSec: number; speed: number; paused: boolean } | null = null;

      if (replay.active) {
        advanceReplay(replay, frameDt);
        const sample = sampleReplayState(replay, replay.playbackSec, replayState);
        setCarrierPhase(replayCarrier, sample.carrierPhase);
        renderState = replayState;
        renderCarrier = replayCarrier;
        renderSmoke = sample.smokeEnabled;
        overrideCamPos = cameraMode === 'tower' ? replay.flybyCamPos : null;
        replayInfo = {
          elapsedSec: replay.playbackSec,
          durationSec: replay.durationSec,
          speed: replay.playbackSpeed,
          paused: replay.playbackPaused,
        };
      } else {
        const alpha = clamp(accumulator / FIXED_DT, 0, 1);
        renderLagSec = paused ? 0 : accumulator - FIXED_DT;
        interpolateFlightPose(prevPose, state, alpha, interpState);
        renderState = interpState;

        if (missileCamEnabled && eject.phase === 'none') {
          const mCam = getActiveMissileCamTarget(weapons, missileCamBuf);
          if (mCam) {
            if (!mCam.lingering && renderLagSec !== 0 && weapons.trackedMissileId !== null) {
              const tracked = weapons.missiles.find((m) => m.active && m.id === weapons.trackedMissileId);
              if (tracked) {
                missileCamBuf.camPos.addScaledVector(tracked.velocity, renderLagSec);
                missileCamBuf.lookAt.addScaledVector(tracked.velocity, renderLagSec);
              }
            }
            overrideCamPos = mCam.camPos;
            overrideCamLookAt = mCam.lookAt;
            missileCamActive = true;
          }
        }
      }
      if (wasMissileCamActive && !missileCamActive) {
        snapNextCamera = true;
      }
      wasMissileCamActive = missileCamActive;

      const activeGhostTrack: GhostTrack | null =
        !replay.active && activeMission ? (missionGhosts[activeMission.mission.id] ?? null) : null;
      let ghostSample: {
        active: boolean;
        aircraftId: typeof state.aircraftId;
        position: Vector3;
        quaternion: Quaternion;
      } | null = null;
      let ghostSplitSec: number | null = null;
      if (activeGhostTrack && activeMission) {
        const gRes = sampleGhostTrack(activeGhostTrack, activeMission.elapsedSec, ghostPos, ghostQuat);
        if (gRes.active) {
          ghostSample = {
            active: true,
            aircraftId: activeGhostTrack.aircraftId,
            position: ghostPos,
            quaternion: ghostQuat,
          };
        }
        ghostSplitSec = computeGhostSplitSec(activeGhostTrack, state.position, activeMission.elapsedSec);
      }

      if (pendingFireworksOrigin) {
        world.triggerFireworks(pendingFireworksOrigin, 5);
        for (let i = 0; i < 5; i++) {
          audio.playFireworkPop(1.05 + i * 0.19);
        }
        pendingFireworksOrigin = null;
      }

      const solarPhaseNow = computeLiveSolarPhase(simElapsedSec, solarOffsetPhase);
      const liveIsNight = isLiveNightPhase(solarPhaseNow);
      const activeDt = (replay.active ? replay.playbackPaused : paused) ? 0 : frameDt;
      const stormEnv = sampleStormWindAndFog(storm, renderState.position, simElapsedSec, undefined, renderStormEnv);
      world.update(renderState, cameraMode, activeDt, {
        input: replay.active ? undefined : controller.input,
        timeOfDay,
        solarPhase: solarPhaseNow,
        landmarks,
        worldLife: replay.active ? undefined : worldLife,
        worldLifeEvents: replay.active ? undefined : pendingEffectWorldLifeEvents,
        snapCamera: snapNextCamera,
        weapons,
        weaponEvents: pendingWeaponEvents,
        ambient,
        ambientEvents: pendingWorldAmbientEvents,
        carrier: renderCarrier,
        eject: replay.active ? undefined : eject,
        firefighting: replay.active ? undefined : firefighting,
        fireEvents: replay.active ? undefined : pendingFireEvents,
        refuel: replay.active ? undefined : refuel,
        storm: replay.active ? undefined : storm,
        failures: replay.active ? undefined : failures,
        smokeEnabled: renderSmoke,
        smokePalette: SMOKE_PALETTES[smokePaletteIdx],
        fogScale: weatherPreset.fogScale * (replay.active ? 1 : stormEnv.fogBoost),
        cloudDropM: weatherPreset.cloudDropM,
        showThermals: weatherPreset.thermalPeakMps > 0,
        overrideCamPos,
        overrideCamLookAt,
        ghostSample,
        ghostTrack: activeGhostTrack,
        trail: replay.active ? null : trail,
        showGhost: ghostEnabled && !replay.active,
        windVector: localWind,
        quality,
        targetAirfield,
        missionObjective,
        nowMs: now,
        renderLagSec,
        volcanoErupting: volcanoEruptTimerSec > 0,
        monolithAwake: monolithAwakeTimerSec > 0,
        area52Cleared: isArea52Cleared(),
        area52Intruder: isArea52Intruder(renderState),
        siloOpenFrac,
        squawkEmergency: squawkCode === '7700',
        towerAlert: stunts.towerAlertTimerSec > 0,
        waypoint: {
          label: wpLabel,
          x: waypointWorldPos.x,
          z: waypointWorldPos.z,
          distNm: wpDistNm,
        },
      });
      pendingWeaponEvents.length = 0;
      pendingWorldAmbientEvents.length = 0;
      pendingWorldLifeEvents.length = 0;
      pendingEffectWorldLifeEvents.length = 0;
      pendingFireEvents.length = 0;
      snapNextCamera = false;

      const selection = selectHudTargetCue(weapons, renderState, suppressCarrierAutoLock);
      let cueToPass: TargetHudCue | null = null;
      if (selection) {
        projTargetPos.copy(selection.target.position).addScaledVector(selection.target.velocity, renderLagSec);
        world.projectToScreen(projTargetPos, targetScreen);
        targetCue.kind = selection.target.kind;
        targetCue.distNm = projTargetPos.distanceTo(renderState.position) / NM_TO_METERS;
        targetCue.locked = selection.locked;
        targetCue.lockStrength = selection.lockStrength;
        targetCue.designated = selection.designated;
        targetCue.turretTracked = selection.turretTracked;
        targetCue.hp = selection.target.hp;
        targetCue.maxHp = selection.target.maxHp;
        cueToPass = targetCue;
      }

      world.projectToScreen(waypointWorldPos, waypointScreen);
      waypointCue.label = wpLabel;
      waypointCue.distNm = wpDistNm;
      waypointCue.bearingDeg = wpBrg;

      let dopplerFactor = 1.0;
      if (cameraMode === 'tower' && !paused) {
        world.getCameraPosition(camPosBuf);
        toCamBuf.copy(camPosBuf).sub(renderState.position);
        const camDist = toCamBuf.length();
        if (camDist > 5) {
          const radialVel = renderState.velocity.dot(toCamBuf) / camDist;
          dopplerFactor = clamp(343 / Math.max(120, 343 - radialVel), 0.58, 1.5);
        }
      }

      audio.update(
        renderState,
        paused || replay.active,
        activeDt,
        weapons,
        replay.active ? undefined : eject,
        replay.active ? undefined : firefighting,
        replay.active ? undefined : storm,
        cameraMode === 'cockpit' && eject.phase === 'none',
        replay.active ? undefined : failures,
        dopplerFactor,
      );
      const glitchActive = !replay.active && compassGlitchTimerSec > 0;
      const compassJitterDeg = replay.active
        ? 0
        : bermudaFrac * Math.sin(glitchElapsedSec * 2.1) * 26 +
          (glitchActive ? Math.sin(glitchElapsedSec * 29) * 34 * clamp(compassGlitchTimerSec / 1.5, 0.25, 1) : 0);
      hud.update(renderState, {
        cameraMode,
        timeOfDay,
        quality,
        targetAirfield,
        windLabel: storm.inCore
          ? `${weatherPreset.label} ⚡`
          : storm.inCycloneEye
            ? 'CYCLONE EYE'
            : storm.squallFactor > 0.2
              ? `${weatherPreset.label} ~`
              : lastThermalStrength > 0.25
                ? `${weatherPreset.label} ▲`
                : weatherPreset.label,
        muted: audio.isMuted(),
        paused,
        brake: controller.input.brake,
        controlMode: controller.getControlMode(),
        weapons,
        ambient,
        carrier: renderCarrier,
        eject: replay.active ? undefined : eject,
        firefighting: replay.active ? undefined : firefighting,
        refuel: replay.active ? undefined : refuel,
        storm: replay.active ? undefined : storm,
        failures: replay.active ? undefined : failures,
        emergPanelOpen: !replay.active && emergPanelOpen,
        smokeEnabled: renderSmoke,
        smokePalette: SMOKE_PALETTES[smokePaletteIdx],
        ghostEnabled,
        missileCamEnabled,
        missileCamActive,
        ghostSplitSec,
        ghostMinimap: activeGhostTrack
          ? {
              active: Boolean(ghostSample?.active),
              x: ghostPos.x,
              z: ghostPos.z,
              track: activeGhostTrack,
            }
          : null,
        radioText: replay.active ? null : getActiveRadioLine(radio, now),
        radioStaticActive: glitchActive || radio.commsLost,
        compassJitterDeg,
        replayInfo,
        targetCue: cueToPass,
        waypointCue,
        mission: activeMission,
        missionObjective,
        customWaypoint,
        trail: replay.active ? null : trail,
        logbook,
        minimapVisible,
        minimapRangeNm: MINIMAP_RANGES_NM[minimapRangeIdx],
        minimapOrient,
        cleanView,
        nowMs: now,
        logbookCount: logbook.unlockedIds.size,
        squawkCode,
        squawkEntry,
        squawkPanelOpen: !replay.active && squawkPanelOpen,
        liveIsNight,
        worldLife: replay.active ? undefined : worldLife,
      });
    }

    function frame(now: number): void {
      if (disposed) return;
      const frameDt = lastTime === null ? 0 : Math.max(0, Math.min(MAX_FRAME_DT, (now - lastTime) / 1000));
      lastTime = now;
      renderFrame(now, frameDt);
      rafId = requestAnimationFrame(frame);
    }

    if (loadingStatusEl) loadingStatusEl.textContent = 'PREPARING RUNWAY SHOWCASE...';
    syncHangarPreview(true);
    renderFrame(performance.now(), 0);
    if (loadingEl) {
      loadingEl.classList.add('loaded');
      const hideSplash = () => {
        loadingEl.hidden = true;
      };
      loadingEl.addEventListener('transitionend', hideSplash, { once: true, signal: ac.signal });
      loadingFadeTimer = window.setTimeout(hideSplash, 420);
    }
    lastTime = performance.now();
    rafId = requestAnimationFrame(frame);
  }

  bootRafId = requestAnimationFrame(() => {
    if (disposed) return;
    try {
      initSim();
    } catch (err) {
      console.error('Flight Simulator failed to initialize:', err);
      if (loadingStatusEl) {
        loadingStatusEl.textContent = 'WEBGL INITIALIZATION FAILED — ENABLE HARDWARE ACCELERATION & RELOAD';
      }
    }
  });
}

main();
