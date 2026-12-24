import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { getAircraftDef, isJetClass, type AircraftId } from './aircraft';
import type { AmbientEvent, AmbientState } from './ambient';
import { createAirportVisuals } from './airportVisuals';
import { createAmbientVisuals } from './ambientVisuals';
import { CARRIER_DECK_Y, CARRIER_ID, carrierLocalToWorld, type CarrierState } from './carrier';
import { createCarrierVisuals } from './carrierVisuals';
import type { EjectionState } from './ejection';
import type { FailureState } from './failures';
import type { FirefightingEvent, FirefightingState } from './firefighting';
import { WILDFIRE_SPECS } from './firefighting';
import {
  copyOrderedTrailPoints,
  GHOST_MAX_SAMPLES,
  TRAIL_MAX_POINTS,
  type GhostTrack,
  type TrailRecorder,
} from './ghost';
import {
  createJetCockpit,
  createPropCockpit,
  createVtolCockpit,
  type CockpitInterior,
  type CockpitWaypointInfo,
} from './cockpit';
import { createEffectsManager, createSidewinderGeometries, type SmokePalette } from './effects';
import {
  addWingtipNavLights,
  applyControlSurfaces,
  createBlackbirdModel,
  createHingedBox,
  createHornetModel,
  createJetModel,
  createLandingLight,
  createVtolModel,
  type AircraftVisual,
} from './jetVisuals';
import {
  clamp,
  createRng,
  DEG2RAD,
  distPointToSegmentSq,
  lerp,
  normalizeDeg,
  RAD2DEG,
  smoothstep,
  wrapAngleRad,
  wrapCoord,
  wrapDeltaDeg,
} from './math';
import {
  addBox,
  addHaloPointsCloud,
  addInstancedAtPoints,
  addMesh,
  buildRunwayDeckAndMarkings,
  createExtrudedShape,
  createNavLightMaterials,
  createSharedCraftGeometries,
  disposeObjectTree,
  makeHaloMat,
  makeHaloPointsMat,
} from './meshUtils';
import { getSurfaceHeight, type ControlInput, type FlightState } from './physics';
import type { RefuelState } from './refuel';
import { createRefuelVisuals } from './refuelVisuals';
import { isNearCivilizationStructure } from './civilization';
import { createCivilizationVisuals } from './civilizationVisuals';
import { createLandmarkVisuals } from './landmarkVisuals';
import {
  applyAircraftMaterialPatch,
  applyBoundedSkyRadiance,
  applyWorldMaterialPatch,
  createAtmosphericPostMaterial,
  createCumulusCloudMaterial,
  createDepthFxBlurMaterial,
  createDepthFxShaderMaterial,
  createMountainWaterMaterial,
  createNightSkyExtras,
  createOceanRadialGeometry,
  createOceanShader,
  createRainVirgaMaterial,
  createSceneAoCompositeMaterial,
  createStormCloudMaterial,
  createWorldAtmosphereUniforms,
  enhanceScatterMaterial,
  enhanceTerrainMaterial,
  FALLBACK_DEPTH_TEX,
  type WorldAtmosphereUniforms,
} from './shaders';
import {
  AIRFIELDS,
  ALPINE_CREEKS,
  ALPINE_TARNS,
  BRIDGE_ANCHOR_SPEC,
  getAirfieldAirportId,
  getAimOffset,
  getArea52DesertMask,
  getLocalRunwayCoords,
  getNearestAirfield,
  getRunwayNumber,
  getTerrainHeight,
  getTowerPosition,
  isOnPavedSurface,
  MT_PYRE_POS,
  sampleAlpineWater,
  samplePavedVergeMask,
  TOWER_LOCAL_X,
  TOWER_LOCAL_Z,
  WORLD_SIZE,
  type AirfieldDef,
} from './terrain';
import {
  BLIMP_HANGAR_SPEC,
  CIVILIZATION_TOWERS,
  HARBOR_STRUCTURES,
  LIGHTHOUSE_SPEC,
  OUTPOST_STRUCTURES,
  SCENIC_ROADS,
  type LandmarkState,
} from './landmarks';
import { createProceduralTextures } from './textures';
import type { MissionObjectiveView } from './missions';
import type { StormCellState } from './storm';
import type { WeaponEvent, WeaponSystemState } from './weapons';
import { WILDLIFE_CLEARING_ZONES, type WorldLifeEvent, type WorldLifeState } from './worldLife';
import { createWorldLifeVisuals } from './worldLifeVisuals';
import { sampleVolcanoActivity } from './weather';

export type CameraMode = 'chase' | 'cockpit' | 'tower';
type StaticTimeOfDay = 'day' | 'sunset' | 'night';
export type TimeOfDay = StaticTimeOfDay | 'live';
export type GraphicsQuality = 'simple' | 'advanced';

const DEFAULT_GRAPHICS_QUALITY: GraphicsQuality = 'simple';

export function parseGraphicsQuality(raw: string | null): GraphicsQuality {
  return raw === 'advanced' ? 'advanced' : DEFAULT_GRAPHICS_QUALITY;
}

interface QualityRenderConfig {
  pixelRatio: number;
  shadows: boolean;
  bloom: boolean;
  useOceanShader: boolean;
  denseClouds: boolean;
}

export function getQualityRenderConfig(quality: GraphicsQuality, devicePixelRatio = 1): QualityRenderConfig {
  const safeDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  if (quality === 'simple') {
    return {
      pixelRatio: 1,
      shadows: false,
      bloom: false,
      useOceanShader: false,
      denseClouds: false,
    };
  }
  return {
    pixelRatio: Math.min(safeDpr, 2),
    shadows: true,
    bloom: true,
    useOceanShader: true,
    denseClouds: true,
  };
}

export interface ProjectedScreenPoint {
  x: number; // viewport CSS pixels from left
  y: number; // viewport CSS pixels from top
  visible: boolean; // in front of camera and inside viewport
  inFront: boolean;
}

interface WorldUpdateOptions {
  input?: ControlInput;
  timeOfDay?: TimeOfDay;
  solarPhase?: number;
  landmarks?: LandmarkState;
  worldLife?: WorldLifeState;
  worldLifeEvents?: readonly WorldLifeEvent[];
  snapCamera?: boolean;
  weapons?: WeaponSystemState;
  weaponEvents?: readonly WeaponEvent[];
  ambient?: AmbientState;
  ambientEvents?: readonly AmbientEvent[];
  carrier?: CarrierState;
  eject?: EjectionState;
  firefighting?: FirefightingState;
  fireEvents?: readonly FirefightingEvent[];
  refuel?: RefuelState;
  storm?: StormCellState;
  failures?: FailureState;
  smokeEnabled?: boolean;
  smokePalette?: SmokePalette;
  fogScale?: number;
  cloudDropM?: number;
  showThermals?: boolean;
  overrideCamPos?: THREE.Vector3 | null;
  overrideCamLookAt?: THREE.Vector3 | null;
  ghostSample?: {
    active: boolean;
    aircraftId: AircraftId;
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
  } | null;
  ghostTrack?: GhostTrack | null;
  trail?: TrailRecorder | null;
  showGhost?: boolean;
  windVector?: THREE.Vector3;
  quality?: GraphicsQuality;
  targetAirfield?: AirfieldDef;
  waypoint?: CockpitWaypointInfo;
  missionObjective?: MissionObjectiveView | null;
  nowMs?: number;
  renderLagSec?: number;
  volcanoErupting?: boolean;
  monolithAwake?: boolean;
  area52Cleared?: boolean;
  area52Intruder?: boolean;
  siloOpenFrac?: number;
  squawkEmergency?: boolean;
  towerAlert?: boolean;
  showcaseMode?: boolean;
  showcaseAutoRotate?: boolean;
  hideAircraft?: boolean;
}

interface WorldView {
  update(state: FlightState, cameraMode: CameraMode, dt: number, opts?: WorldUpdateOptions): void;
  resetCameraLook(immediate?: boolean): void;
  resetEffects(): void;
  triggerFireworks(origin: THREE.Vector3, count?: number): void;
  getCameraPosition(out: THREE.Vector3): THREE.Vector3;
  projectToScreen(worldPos: THREE.Vector3, out: ProjectedScreenPoint): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

type PapiLightState = 'white' | 'red' | 'off';

interface CameraLookState {
  yaw: number; // rad (+ = look right)
  pitch: number; // rad (+ = look up)
  chaseZoom: number; // 0.65..2.0
  towerZoom: number; // 0.35..2.0
  recentering: boolean;
}

interface TowerCameraTarget {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly airfieldId: string | null;
  readonly onCarrier: boolean;
}

interface PoseSnapshot {
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  altitudeFeet: number;
  aglFeet: number;
}

export function createPoseSnapshot(src: FlightState): PoseSnapshot {
  return {
    position: src.position.clone(),
    quaternion: src.quaternion.clone(),
    headingDeg: src.headingDeg,
    pitchDeg: src.pitchDeg,
    rollDeg: src.rollDeg,
    altitudeFeet: src.altitudeFeet,
    aglFeet: src.aglFeet,
  };
}

export function copyPoseSnapshot(src: FlightState, out: PoseSnapshot): void {
  out.position.copy(src.position);
  out.quaternion.copy(src.quaternion);
  out.headingDeg = src.headingDeg;
  out.pitchDeg = src.pitchDeg;
  out.rollDeg = src.rollDeg;
  out.altitudeFeet = src.altitudeFeet;
  out.aglFeet = src.aglFeet;
}

/** Interpolates player FlightState pose/telemetry between prev and curr into pre-allocated out. */
export function interpolateFlightPose(prev: PoseSnapshot, curr: FlightState, alpha: number, out: FlightState): void {
  const t = clamp(alpha, 0, 1);
  const outPos = out.position;
  const outVel = out.velocity;
  const outQuat = out.quaternion;
  const outAng = out.angularVel;
  Object.assign(out, curr);
  out.position = outPos;
  out.velocity = outVel;
  out.quaternion = outQuat;
  out.angularVel = outAng;
  outPos.copy(prev.position).lerp(curr.position, t);
  outQuat.slerpQuaternions(prev.quaternion, curr.quaternion, t);
  out.headingDeg = normalizeDeg(prev.headingDeg + wrapDeltaDeg(prev.headingDeg, curr.headingDeg) * t);
  out.pitchDeg = lerp(prev.pitchDeg, curr.pitchDeg, t);
  out.rollDeg = wrapDeltaDeg(0, prev.rollDeg + wrapDeltaDeg(prev.rollDeg, curr.rollDeg) * t);
  out.altitudeFeet = lerp(prev.altitudeFeet, curr.altitudeFeet, t);
  out.aglFeet = lerp(prev.aglFeet, curr.aglFeet, t);
  outVel.copy(curr.velocity);
  outAng.copy(curr.angularVel);
}

const TERRAIN_SEGS = 220;
const TERRAIN_GRID = TERRAIN_SEGS + 1;
const TERRAIN_CELL = WORLD_SIZE / TERRAIN_SEGS;
const SHADOW_EXTENT_TIERS = [95, 165, 250, 340, 420] as const;
const SHADOW_MAP_SIZE = 2048;

function encodeTerrainHeightByte(heightM: number): number {
  if (!Number.isFinite(heightM)) return 0;
  return clamp(Math.round(((heightM + 12) / 16) * 255), 0, 255);
}

/** Encodes full terrain elevation [-16, +624] m for GPU mountain self-shadowing. */
export function encodeTerrainElevationByte(heightM: number): number {
  if (!Number.isFinite(heightM)) return 0;
  return clamp(Math.round(((heightM + 16) / 640) * 255), 0, 255);
}

/** Encodes Laplacian terrain cavity/ridge AO [0.68, 1.08] into RGBA heightfield .b channel. */
export function encodeTerrainCavityByte(heightM: number, avgNeighborM: number): number {
  if (!Number.isFinite(heightM) || !Number.isFinite(avgNeighborM)) return 204;
  const ao = clamp(1.0 - (avgNeighborM - heightM) * 0.055, 0.68, 1.08);
  return clamp(Math.round(((ao - 0.68) / 0.4) * 255), 0, 255);
}

function computeAdaptiveShadowExtent(aglMeters: number): number {
  if (!Number.isFinite(aglMeters) || aglMeters <= 35) return SHADOW_EXTENT_TIERS[0];
  if (aglMeters <= 95) return SHADOW_EXTENT_TIERS[1];
  if (aglMeters <= 185) return SHADOW_EXTENT_TIERS[2];
  if (aglMeters <= 310) return SHADOW_EXTENT_TIERS[3];
  return SHADOW_EXTENT_TIERS[4];
}
const PAPI_THRESHOLDS = [2.5, 2.83, 3.17, 3.5] as const;

const PAPI_COLORS: Record<PapiLightState, number> = {
  white: 0xffffff,
  red: 0xef4444,
  off: 0x1e293b,
};

const CHASE_BASE_ELEV = Math.atan2(3.1, 11.2);
const CHASE_MIN_ELEV = -0.35;
const CHASE_MAX_ELEV = 1.15;
const CHASE_MIN_PITCH = CHASE_BASE_ELEV - CHASE_MAX_ELEV;
const CHASE_MAX_PITCH = CHASE_BASE_ELEV - CHASE_MIN_ELEV;
const CHASE_MIN_ZOOM = 0.65;
const CHASE_MAX_ZOOM = 2.0;

const TOWER_MIN_ZOOM = 0.35;
const TOWER_MAX_ZOOM = 2.0;
const TOWER_MIN_AUTO_FOV = 9;
const TOWER_MIN_FOV = 4;
const TOWER_MAX_FOV = 80;
const TOWER_ZOOM_TARGET_RADIUS_M = 240;

const COCKPIT_MAX_YAW = 115 * DEG2RAD;
const COCKPIT_MIN_PITCH = -35 * DEG2RAD;
const COCKPIT_MAX_PITCH = 55 * DEG2RAD;
const LOOK_SENSITIVITY = 0.0055;
const SHOWCASE_DEFAULT_YAW = 2.35;
const SHOWCASE_ORBIT_RAD_PER_SEC = 0.05;
const _towerCarrierTmp = new THREE.Vector3();

const PAPI_OFF: readonly PapiLightState[] = ['off', 'off', 'off', 'off'];

// ICAO PAPI order (outer-left -> inner-right from pilot perspective), 'off' past aiming point
export function computePapiLights(
  heightAboveM: number,
  approachDistM: number,
  out?: PapiLightState[],
): readonly PapiLightState[] {
  if (approachDistM <= 0) {
    if (out) {
      for (let i = 0; i < 4; i++) out[i] = 'off';
      return out;
    }
    return PAPI_OFF;
  }
  const angleDeg = Math.atan2(Math.max(0, heightAboveM), Math.max(20, approachDistM)) * RAD2DEG;
  const target = out ?? new Array<PapiLightState>(4);
  for (let i = 0; i < 4; i++) {
    target[i] = angleDeg > PAPI_THRESHOLDS[i] ? 'white' : 'red';
  }
  return target;
}

/** Computes telephoto Tower Cam FOV from distance and manual scroll-zoom multiplier. */
export function computeTowerFov(distM: number, zoom = 1, baseFov = 65): number {
  const autoFov = clamp(
    2 * RAD2DEG * Math.atan(TOWER_ZOOM_TARGET_RADIUS_M / Math.max(200, distM)),
    TOWER_MIN_AUTO_FOV,
    baseFov,
  );
  return clamp(autoFov * zoom, TOWER_MIN_FOV, TOWER_MAX_FOV);
}

/** Resolves the active Tower Cam position (airfield tower or CVN-71 Pri-Fly when active). */
export function resolveTowerCameraTarget(
  targetPos: THREE.Vector3,
  onCarrierNow: boolean,
  carrier?: CarrierState,
  targetAirfield?: AirfieldDef,
): TowerCameraTarget {
  const nearestAf = getNearestAirfield(targetPos.x, targetPos.z);
  const afDistSq =
    (targetPos.x - nearestAf.cx) * (targetPos.x - nearestAf.cx) +
    (targetPos.z - nearestAf.cz) * (targetPos.z - nearestAf.cz);
  if (carrier && !carrier.sunk) {
    const carrierDistSq =
      (targetPos.x - carrier.position.x) * (targetPos.x - carrier.position.x) +
      (targetPos.z - carrier.position.z) * (targetPos.z - carrier.position.z);
    if (onCarrierNow || (targetAirfield?.id === CARRIER_ID && carrierDistSq < afDistSq)) {
      carrierLocalToWorld(-4, CARRIER_DECK_Y + 15.5, 19.5, carrier, _towerCarrierTmp);
      return {
        x: _towerCarrierTmp.x,
        y: _towerCarrierTmp.y,
        z: _towerCarrierTmp.z,
        airfieldId: null,
        onCarrier: true,
      };
    }
  }
  const [tx, ty, tz] = getTowerPosition(nearestAf);
  return { x: tx, y: ty, z: tz, airfieldId: getAirfieldAirportId(nearestAf), onCarrier: false };
}

export function createCameraLookState(): CameraLookState {
  return { yaw: 0, pitch: 0, chaseZoom: 1, towerZoom: 1, recentering: false };
}

export function applyFreeLookDrag(look: CameraLookState, mode: CameraMode, dx: number, dy: number): void {
  if (mode === 'tower' || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
  look.recentering = false;
  look.yaw += dx * LOOK_SENSITIVITY;
  look.pitch -= dy * LOOK_SENSITIVITY;

  if (mode === 'cockpit') {
    look.yaw = clamp(look.yaw, -COCKPIT_MAX_YAW, COCKPIT_MAX_YAW);
    look.pitch = clamp(look.pitch, COCKPIT_MIN_PITCH, COCKPIT_MAX_PITCH);
  } else {
    look.yaw = wrapAngleRad(look.yaw);
    look.pitch = clamp(look.pitch, CHASE_MIN_PITCH, CHASE_MAX_PITCH);
  }
}

function applyZoomMultiplier(zoom: number, deltaY: number, minZoom: number, maxZoom: number): number {
  if (!Number.isFinite(deltaY)) return zoom;
  return clamp(zoom * Math.exp(deltaY * 0.0012), minZoom, maxZoom);
}

export function applyChaseZoom(look: CameraLookState, deltaY: number): void {
  look.recentering = false;
  look.chaseZoom = applyZoomMultiplier(look.chaseZoom, deltaY, CHASE_MIN_ZOOM, CHASE_MAX_ZOOM);
}

/** Adjusts Tower Cam zoom multiplier via scroll wheel while keeping tracking active. */
export function applyTowerZoom(look: CameraLookState, deltaY: number): void {
  look.recentering = false;
  look.towerZoom = applyZoomMultiplier(look.towerZoom, deltaY, TOWER_MIN_ZOOM, TOWER_MAX_ZOOM);
}

export function recenterFreeLook(look: CameraLookState, immediate = false): void {
  if (immediate) {
    look.yaw = 0;
    look.pitch = 0;
    look.chaseZoom = 1;
    look.towerZoom = 1;
    look.recentering = false;
    return;
  }
  look.recentering = true;
}

export function stepCameraLook(look: CameraLookState, dt: number): void {
  if (!look.recentering || !Number.isFinite(dt) || dt <= 0) return;
  const alpha = 1 - Math.exp(-10 * dt);
  look.yaw *= 1 - alpha;
  look.pitch *= 1 - alpha;
  look.chaseZoom += (1 - look.chaseZoom) * alpha;
  look.towerZoom += (1 - look.towerZoom) * alpha;
  if (
    Math.abs(look.yaw) < 1e-3 &&
    Math.abs(look.pitch) < 1e-3 &&
    Math.abs(look.chaseZoom - 1) < 1e-3 &&
    Math.abs(look.towerZoom - 1) < 1e-3
  ) {
    recenterFreeLook(look, true);
  }
}

interface AirfieldVisual {
  def: AirfieldDef;
  primaryPapiMats: THREE.MeshBasicMaterial[];
  reciprocalPapiMats: THREE.MeshBasicMaterial[];
  primaryPapiHalos: THREE.SpriteMaterial[];
  reciprocalPapiHalos: THREE.SpriteMaterial[];
  windsockPivot: THREE.Group;
  windsockCone: THREE.Mesh;
  rabbitStrobes: THREE.MeshBasicMaterial[];
  towerGroup: THREE.Group | null;
  beaconGroup: THREE.Group | null;
}

interface TimePreset {
  skySunDir: [number, number, number];
  lightDir: [number, number, number];
  exposure: number;
  turbidity: number;
  rayleigh: number;
  mieCoefficient: number;
  mieDirectionalG: number;
  cloudCoverage: number;
  cloudDensity: number;
  showSunDisc: number;
  fog: number;
  fogDensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  sunColor: number;
  sunIntensity: number;
  envIntensity: number;
  oceanDeep: number;
  oceanShallow: number;
  oceanSky: number;
  oceanHorizon: number;
  antiSunHorizon: number;
  oceanGlitter: number;
  cloudTop: number;
  cloudMid: number;
  cloudBase: number;
  cloudOpacity: number;
  landingLight: number;
  windowGlow: number;
  runwayGlowBoost: number;
  haloOpacity: number;
}

const TIME_PRESETS: Record<StaticTimeOfDay, TimePreset> = {
  day: {
    skySunDir: [0.64, 0.62, 0.45],
    lightDir: [0.64, 0.62, 0.45],
    exposure: 0.9,
    turbidity: 1.55,
    rayleigh: 1.72,
    mieCoefficient: 0.0007,
    mieDirectionalG: 0.74,
    cloudCoverage: 0.36,
    cloudDensity: 0.4,
    showSunDisc: 1,
    fog: 0x8bb8d8,
    fogDensity: 0.000125,
    hemiSky: 0xc2e2fa,
    hemiGround: 0x3b4432,
    hemiIntensity: 0.56,
    sunColor: 0xfff5e4,
    sunIntensity: 2.35,
    envIntensity: 0.64,
    oceanDeep: 0x072b45,
    oceanShallow: 0x115776,
    oceanSky: 0x3b80bc,
    oceanHorizon: 0xa6cbe3,
    antiSunHorizon: 0x7aa4ca,
    oceanGlitter: 0.82,
    cloudTop: 0xf4f6f9,
    cloudMid: 0xd5dfe8,
    cloudBase: 0x879cb0,
    cloudOpacity: 0.78,
    landingLight: 0,
    windowGlow: 0.05,
    runwayGlowBoost: 0.0,
    haloOpacity: 0.12,
  },
  sunset: {
    skySunDir: [-0.86, 0.095, -0.35],
    lightDir: [-0.86, 0.16, -0.35],
    exposure: 1.02,
    turbidity: 6.2,
    rayleigh: 2.4,
    mieCoefficient: 0.0062,
    mieDirectionalG: 0.84,
    cloudCoverage: 0.42,
    cloudDensity: 0.44,
    showSunDisc: 1,
    fog: 0xb87658,
    fogDensity: 0.00028,
    hemiSky: 0xffb380,
    hemiGround: 0x2d2326,
    hemiIntensity: 0.58,
    sunColor: 0xff8a3c,
    sunIntensity: 2.2,
    envIntensity: 0.74,
    oceanDeep: 0x0e2438,
    oceanShallow: 0x244e64,
    oceanSky: 0x5c4d6e,
    oceanHorizon: 0xe28a58,
    antiSunHorizon: 0x465278,
    oceanGlitter: 1.4,
    cloudTop: 0xffc694,
    cloudMid: 0xcc7b68,
    cloudBase: 0x4c4866,
    cloudOpacity: 0.76,
    landingLight: 1.4,
    windowGlow: 1.8,
    runwayGlowBoost: 1.8,
    haloOpacity: 0.68,
  },
  night: {
    skySunDir: [-0.4, -0.22, -0.5],
    lightDir: [-0.4, 0.72, -0.5],
    exposure: 1.24,
    turbidity: 2.0,
    rayleigh: 0.6,
    mieCoefficient: 0.003,
    mieDirectionalG: 0.75,
    cloudCoverage: 0.18,
    cloudDensity: 0.28,
    showSunDisc: 0,
    fog: 0x070d1a,
    fogDensity: 0.00036,
    hemiSky: 0x1e2d48,
    hemiGround: 0x090f1d,
    hemiIntensity: 0.52,
    sunColor: 0x93c5fd,
    sunIntensity: 0.74,
    envIntensity: 0.62,
    oceanDeep: 0x040d18,
    oceanShallow: 0x0a2138,
    oceanSky: 0x0b162a,
    oceanHorizon: 0x111f38,
    antiSunHorizon: 0x081020,
    oceanGlitter: 0.45,
    cloudTop: 0x475569,
    cloudMid: 0x273549,
    cloudBase: 0x141d2e,
    cloudOpacity: 0.48,
    landingLight: 4.8,
    windowGlow: 2.8,
    runwayGlowBoost: 2.5,
    haloOpacity: 0.78,
  },
};

const _blendA = new THREE.Color();
const _blendB = new THREE.Color();

function blendColorHex(a: number, b: number, t: number): number {
  return _blendA.setHex(a).lerp(_blendB.setHex(b), t).getHex();
}

function resolveSolarSpan(phase: number): {
  a: StaticTimeOfDay;
  b: StaticTimeOfDay;
  t: number;
  dominant: StaticTimeOfDay;
  duskNightFrac: number;
} {
  const p = ((phase % 1) + 1) % 1;
  if (p < 0.34) return { a: 'day', b: 'day', t: 0, dominant: 'day', duskNightFrac: 0 };
  if (p < 0.5) {
    const t = (p - 0.34) / 0.16;
    return { a: 'day', b: 'sunset', t, dominant: t < 0.5 ? 'day' : 'sunset', duskNightFrac: t * 0.65 };
  }
  if (p < 0.6) {
    const t = (p - 0.5) / 0.1;
    return { a: 'sunset', b: 'night', t, dominant: t < 0.5 ? 'sunset' : 'night', duskNightFrac: 0.65 + t * 0.35 };
  }
  if (p < 0.84) return { a: 'night', b: 'night', t: 0, dominant: 'night', duskNightFrac: 1 };
  if (p < 0.93) {
    const t = (p - 0.84) / 0.09;
    return { a: 'night', b: 'sunset', t, dominant: t < 0.5 ? 'night' : 'sunset', duskNightFrac: 1 - t * 0.35 };
  }
  const t = (p - 0.93) / 0.07;
  return { a: 'sunset', b: 'day', t, dominant: t < 0.5 ? 'sunset' : 'day', duskNightFrac: 0.65 * (1 - t) };
}

const _terrTargetCol = new THREE.Color();

function setElevationColor(y: number, x: number, z: number, normalY: number, color: THREE.Color): void {
  const nMacro = 0.5 + 0.5 * Math.sin(x * 0.0048 + 0.7) * Math.cos(z * 0.0045 - 0.4);
  const nMid = 0.5 + 0.5 * Math.sin(x * 0.022 - z * 0.019 + 1.3);
  const slope = 1 - clamp(normalY, 0, 1);
  const pyreDist = Math.hypot(x - MT_PYRE_POS.x, z - MT_PYRE_POS.z);

  if (pyreDist < MT_PYRE_POS.outerRadius && y > 18) {
    color.setHex(0x284e2b);
    color.lerp(_terrTargetCol.setHex(0x334155), smoothstep(42, 108, y));
    if (pyreDist < MT_PYRE_POS.craterRadius && y < 285) {
      color.lerp(_terrTargetCol.setHex(0x9a3412), 1 - smoothstep(230, 285, y));
      color.lerp(_terrTargetCol.setHex(0xf97316), 1 - smoothstep(145, 210, y));
    } else if (pyreDist >= 175 && pyreDist < 620 && y > 70) {
      const ang = Math.atan2(z - MT_PYRE_POS.z, x - MT_PYRE_POS.x) + (nMacro - 0.5) * 0.65;
      const chan = Math.pow(Math.max(0, Math.sin(ang * 4 + 0.5)), 12);
      const river = chan * (1 - smoothstep(290, 385, y)) * smoothstep(70, 145, y);
      color.lerp(_terrTargetCol.setHex(0xea580c), clamp(river * 0.85, 0, 1));
    }
  } else {
    const hVar = y + (nMacro - 0.5) * 24 + (nMid - 0.5) * 8;
    color.setHex(0xb39f76);
    const meadowBlend = smoothstep(1.2, 6.8, y + (nMid - 0.5) * 2.5);
    color.lerp(_terrTargetCol.setHex(0x416e3a), meadowBlend);
    color.lerp(_terrTargetCol.setHex(0x325c2f), meadowBlend * nMacro * 0.65);
    color.lerp(_terrTargetCol.setHex(0x1f4322), smoothstep(28, 84, hVar));
    color.lerp(_terrTargetCol.setHex(0x616958), smoothstep(195, 258, hVar));

    const cliffMix = smoothstep(0.14, 0.36, slope) * smoothstep(24.0, 82.0, y);
    color.lerp(_terrTargetCol.setHex(0x767a80), cliffMix);

    const snowAlt = smoothstep(255, 320, hVar) * (1 - smoothstep(0.18, 0.4, slope));
    color.lerp(_terrTargetCol.setHex(0xe5eef6), snowAlt);

    const a52Mask = getArea52DesertMask(x, z);
    if (a52Mask > 0.001) {
      _terrTargetCol.setHex(0x8d7956);
      color.lerp(_terrTargetCol, a52Mask * (1 - smoothstep(19.5, 29, y)));
      _terrTargetCol.setHex(0x745435);
      color.lerp(_terrTargetCol, a52Mask * smoothstep(19.5, 29, y));
    }

    const wet = 1 - smoothstep(0, 1.7, y);
    color.multiplyScalar(lerp(1, 0.64, wet));
  }
  color.multiplyScalar(0.9 + 0.14 * nMacro + 0.06 * nMid);
}

function createSimpleSkyDome(): {
  mesh: THREE.Mesh;
  setColors(zenithHex: number | THREE.Color, horizonHex: number | THREE.Color, nadirHex: number | THREE.Color): void;
} {
  const geo = new THREE.SphereGeometry(4600, 16, 12);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  geo.setAttribute('color', colAttr);

  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;

  const cZenith = new THREE.Color();
  const cHorizon = new THREE.Color();
  const cNadir = new THREE.Color();
  const cTmp = new THREE.Color();

  function setColors(
    zenithHex: number | THREE.Color,
    horizonHex: number | THREE.Color,
    nadirHex: number | THREE.Color,
  ): void {
    if (typeof zenithHex === 'number') cZenith.setHex(zenithHex);
    else cZenith.copy(zenithHex);
    if (typeof horizonHex === 'number') cHorizon.setHex(horizonHex);
    else cHorizon.copy(horizonHex);
    if (typeof nadirHex === 'number') cNadir.setHex(nadirHex);
    else cNadir.copy(nadirHex);
    for (let i = 0; i < pos.count; i++) {
      const ny = clamp(pos.getY(i) / 4600, -1, 1);
      if (ny >= 0) {
        cTmp.copy(cHorizon).lerp(cZenith, Math.pow(ny, 0.55));
      } else {
        cTmp.copy(cHorizon).lerp(cNadir, Math.pow(-ny, 0.65));
      }
      colors[i * 3] = cTmp.r;
      colors[i * 3 + 1] = cTmp.g;
      colors[i * 3 + 2] = cTmp.b;
    }
    colAttr.needsUpdate = true;
  }

  setColors(0x2e78be, 0x9ac8e4, 0x456278);

  return {
    mesh,
    setColors,
  };
}

function computeTerrainGridNormal(
  heights: ArrayLike<number>,
  grid: number,
  cellSize: number,
  ix: number,
  iy: number,
  outNormals: Float32Array,
  outOffset: number,
): void {
  const row = iy * grid;
  const hx =
    ix === 0
      ? (heights[row + 1] - heights[row]) / cellSize
      : ix === grid - 1
        ? (heights[row + grid - 1] - heights[row + grid - 2]) / cellSize
        : (heights[row + ix + 1] - heights[row + ix - 1]) / (2 * cellSize);
  const hz =
    iy === 0
      ? (heights[grid + ix] - heights[ix]) / cellSize
      : iy === grid - 1
        ? (heights[iy * grid + ix] - heights[(iy - 1) * grid + ix]) / cellSize
        : (heights[(iy + 1) * grid + ix] - heights[(iy - 1) * grid + ix]) / (2 * cellSize);
  const invLen = 1 / Math.hypot(hx, 1, hz);
  outNormals[outOffset] = -hx * invLen;
  outNormals[outOffset + 1] = invLen;
  outNormals[outOffset + 2] = -hz * invLen;
}

/** Shifts existing terrain grid cells in-place and updates exposed strips + border normals & biome colors. */
export function updateTerrainGrid(
  heights: Float32Array,
  colors: Float32Array | null,
  normals: Float32Array,
  localXZ: Float32Array,
  grid: number,
  cellSize: number,
  dxCells: number,
  dzCells: number,
  anchorX: number,
  anchorZ: number,
  tmpColor: THREE.Color,
  heightBytes?: Uint8Array,
): void {
  const evalHeight = (idx: number): void => {
    const wx = anchorX + localXZ[idx * 2];
    const wz = anchorZ + localXZ[idx * 2 + 1];
    const y = getTerrainHeight(wx, wz);
    heights[idx] = y;
    if (heightBytes) heightBytes[idx] = encodeTerrainHeightByte(y);
  };

  const evalColor = (idx: number): void => {
    if (!colors) return;
    const cOff = idx * 3;
    const wx = anchorX + localXZ[idx * 2];
    const wz = anchorZ + localXZ[idx * 2 + 1];
    setElevationColor(heights[idx], wx, wz, normals[cOff + 1], tmpColor);
    colors[cOff] = tmpColor.r;
    colors[cOff + 1] = tmpColor.g;
    colors[cOff + 2] = tmpColor.b;
  };

  const recomputeVertex = (ix: number, iy: number): void => {
    const idx = iy * grid + ix;
    computeTerrainGridNormal(heights, grid, cellSize, ix, iy, normals, idx * 3);
    if (colors) evalColor(idx);
  };

  if (Math.abs(dxCells) >= grid || Math.abs(dzCells) >= grid) {
    for (let i = 0; i < grid * grid; i++) evalHeight(i);
    for (let iy = 0; iy < grid; iy++) {
      for (let ix = 0; ix < grid; ix++) recomputeVertex(ix, iy);
    }
    return;
  }
  if (dxCells === 0 && dzCells === 0) return;

  const xKeepMin = Math.max(0, -dxCells);
  const xKeepMax = Math.min(grid - 1, grid - 1 - dxCells);
  const yKeepMin = Math.max(0, -dzCells);
  const yKeepMax = Math.min(grid - 1, grid - 1 - dzCells);
  const forward = dzCells > 0 || (dzCells === 0 && dxCells > 0);
  const yStep = forward ? 1 : -1;
  const xStep = forward ? 1 : -1;
  const yStart = forward ? yKeepMin : yKeepMax;
  const yEnd = forward ? yKeepMax : yKeepMin;
  const xStart = forward ? xKeepMin : xKeepMax;
  const xEnd = forward ? xKeepMax : xKeepMin;

  for (let iy = yStart; forward ? iy <= yEnd : iy >= yEnd; iy += yStep) {
    const dstRow = iy * grid;
    const srcRow = (iy + dzCells) * grid;
    for (let ix = xStart; forward ? ix <= xEnd : ix >= xEnd; ix += xStep) {
      const dstIdx = dstRow + ix;
      const srcIdx = srcRow + ix + dxCells;
      heights[dstIdx] = heights[srcIdx];
      if (heightBytes) heightBytes[dstIdx] = heightBytes[srcIdx];
      const dst3 = dstIdx * 3;
      const src3 = srcIdx * 3;
      if (colors) {
        colors[dst3] = colors[src3];
        colors[dst3 + 1] = colors[src3 + 1];
        colors[dst3 + 2] = colors[src3 + 2];
      }
      normals[dst3] = normals[src3];
      normals[dst3 + 1] = normals[src3 + 1];
      normals[dst3 + 2] = normals[src3 + 2];
    }
  }

  for (let iy = 0; iy < yKeepMin; iy++) {
    for (let ix = 0; ix < grid; ix++) evalHeight(iy * grid + ix);
  }
  for (let iy = yKeepMax + 1; iy < grid; iy++) {
    for (let ix = 0; ix < grid; ix++) evalHeight(iy * grid + ix);
  }
  for (let iy = yKeepMin; iy <= yKeepMax; iy++) {
    const row = iy * grid;
    for (let ix = 0; ix < xKeepMin; ix++) evalHeight(row + ix);
    for (let ix = xKeepMax + 1; ix < grid; ix++) evalHeight(row + ix);
  }

  const recomputeRow = (iy: number): void => {
    for (let ix = 0; ix < grid; ix++) recomputeVertex(ix, iy);
  };
  for (let iy = 0; iy <= yKeepMin; iy++) recomputeRow(iy);
  for (let iy = Math.max(yKeepMin + 1, yKeepMax); iy < grid; iy++) recomputeRow(iy);
  for (let iy = yKeepMin + 1; iy < yKeepMax; iy++) {
    for (let ix = 0; ix <= xKeepMin; ix++) recomputeVertex(ix, iy);
    for (let ix = Math.max(xKeepMin + 1, xKeepMax); ix < grid; ix++) recomputeVertex(ix, iy);
  }
}

function createTerrainUpdater(
  terrainDetail: THREE.Texture,
  atmo: WorldAtmosphereUniforms,
): {
  mesh: THREE.Mesh;
  heightTexture: THREE.DataTexture;
  getAnchorX(): number;
  getAnchorZ(): number;
  recenterIfNeeded(x: number, z: number): boolean;
  setSimpleMode(simple: boolean): void;
  dispose(): void;
} {
  const geom = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, TERRAIN_SEGS, TERRAIN_SEGS);
  geom.rotateX(-Math.PI / 2);

  const pos = geom.attributes.position;
  const localXZ = new Float32Array(pos.count * 2);
  const heights = new Float32Array(pos.count);
  const heightBytes = new Uint8Array(pos.count);
  const heightRgbaBytes = new Uint8Array(pos.count * 4);
  const colors = new Float32Array(pos.count * 3);
  const normals = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    localXZ[i * 2] = pos.getX(i);
    localXZ[i * 2 + 1] = pos.getZ(i);
  }
  const colAttr = new THREE.BufferAttribute(colors, 3);
  const normAttr = new THREE.BufferAttribute(normals, 3);
  geom.setAttribute('color', colAttr);
  geom.setAttribute('normal', normAttr);

  const heightTexture = new THREE.DataTexture(
    heightRgbaBytes,
    TERRAIN_GRID,
    TERRAIN_GRID,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  heightTexture.minFilter = THREE.LinearFilter;
  heightTexture.magFilter = THREE.LinearFilter;
  heightTexture.wrapS = THREE.ClampToEdgeWrapping;
  heightTexture.wrapT = THREE.ClampToEdgeWrapping;

  const simpleMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    map: terrainDetail,
  });
  const advancedMat = new THREE.MeshStandardMaterial({
    roughness: 0.9,
    metalness: 0.0,
    envMapIntensity: 0.55,
  });
  enhanceTerrainMaterial(advancedMat, atmo);

  const mesh = new THREE.Mesh(geom, simpleMat);
  mesh.receiveShadow = false;

  const tmpColor = new THREE.Color();
  const posArr = pos.array as Float32Array;
  let anchorX = 0;
  let anchorZ = 0;
  let simpleMode = true;
  let colorsDirty = false;
  let heightTexDirty = true;
  const detailRepeat = terrainDetail.repeat.x || 56;
  const TERRAIN_RECENTER_DIST = TERRAIN_CELL * 3;

  function syncColorsFull(): void {
    for (let i = 0; i < heights.length; i++) {
      const cOff = i * 3;
      setElevationColor(
        heights[i],
        anchorX + localXZ[i * 2],
        anchorZ + localXZ[i * 2 + 1],
        normals[cOff + 1],
        tmpColor,
      );
      colors[cOff] = tmpColor.r;
      colors[cOff + 1] = tmpColor.g;
      colors[cOff + 2] = tmpColor.b;
    }
    colAttr.needsUpdate = true;
    colorsDirty = false;
  }

  function packHeightRgba(): void {
    const maxIdx = TERRAIN_GRID - 1;
    for (let iy = 0; iy < TERRAIN_GRID; iy++) {
      const row = iy * TERRAIN_GRID;
      const rowU = Math.max(0, iy - 1) * TERRAIN_GRID;
      const rowD = Math.min(maxIdx, iy + 1) * TERRAIN_GRID;
      for (let ix = 0; ix < TERRAIN_GRID; ix++) {
        const i = row + ix;
        const h = heights[i];
        const hAvg =
          0.25 *
          (heights[row + Math.max(0, ix - 1)] +
            heights[row + Math.min(maxIdx, ix + 1)] +
            heights[rowU + ix] +
            heights[rowD + ix]);
        const o = i * 4;
        heightRgbaBytes[o] = encodeTerrainHeightByte(h);
        heightRgbaBytes[o + 1] = encodeTerrainElevationByte(h);
        heightRgbaBytes[o + 2] = encodeTerrainCavityByte(h, hAvg);
        heightRgbaBytes[o + 3] = clamp(
          Math.round(samplePavedVergeMask(anchorX + localXZ[i * 2], anchorZ + localXZ[i * 2 + 1]) * 255),
          0,
          255,
        );
      }
    }
    heightTexture.needsUpdate = true;
    heightTexDirty = false;
  }

  function applyAnchor(ax: number, az: number, dxCells: number, dzCells: number): void {
    anchorX = ax;
    anchorZ = az;
    mesh.position.set(ax, 0, az);
    terrainDetail.offset.set(
      ((((ax * detailRepeat) / WORLD_SIZE) % 1) + 1) % 1,
      ((((-az * detailRepeat) / WORLD_SIZE) % 1) + 1) % 1,
    );
    updateTerrainGrid(
      heights,
      simpleMode ? colors : null,
      normals,
      localXZ,
      TERRAIN_GRID,
      TERRAIN_CELL,
      dxCells,
      dzCells,
      ax,
      az,
      tmpColor,
      simpleMode ? undefined : heightBytes,
    );
    for (let i = 0; i < heights.length; i++) {
      posArr[i * 3 + 1] = heights[i];
    }
    pos.needsUpdate = true;
    normAttr.needsUpdate = true;
    if (simpleMode) {
      colAttr.needsUpdate = true;
      colorsDirty = false;
      heightTexDirty = true;
    } else {
      colorsDirty = true;
      packHeightRgba();
    }
  }

  applyAnchor(0, 0, TERRAIN_GRID, TERRAIN_GRID);

  return {
    mesh,
    heightTexture,
    getAnchorX: () => anchorX,
    getAnchorZ: () => anchorZ,
    recenterIfNeeded(x: number, z: number): boolean {
      if (Math.abs(x - anchorX) >= TERRAIN_RECENTER_DIST || Math.abs(z - anchorZ) >= TERRAIN_RECENTER_DIST) {
        const nextAx = Math.round(x / TERRAIN_CELL) * TERRAIN_CELL;
        const nextAz = Math.round(z / TERRAIN_CELL) * TERRAIN_CELL;
        const dxCells = Math.round((nextAx - anchorX) / TERRAIN_CELL);
        const dzCells = Math.round((nextAz - anchorZ) / TERRAIN_CELL);
        if (dxCells !== 0 || dzCells !== 0) {
          applyAnchor(nextAx, nextAz, dxCells, dzCells);
          return true;
        }
      }
      return false;
    },
    setSimpleMode(simple: boolean): void {
      simpleMode = simple;
      mesh.material = simple ? simpleMat : advancedMat;
      mesh.receiveShadow = !simple;
      if (simple && colorsDirty) syncColorsFull();
      if (!simple && heightTexDirty) packHeightRgba();
    },
    dispose(): void {
      geom.dispose();
      simpleMat.dispose();
      advancedMat.dispose();
      heightTexture.dispose();
    },
  };
}

function estimateTerrainSlope(x: number, z: number): number {
  const hx = (getTerrainHeight(x + 6, z) - getTerrainHeight(x - 6, z)) / 12;
  const hz = (getTerrainHeight(x, z + 6) - getTerrainHeight(x, z - 6)) / 12;
  return 1 - 1 / Math.hypot(hx, 1, hz);
}

/** Deterministic Pacific Northwest forest zoning, wildlife clearings, timberline, and wildfire scorch. */
function computeForestEcology(
  x: number,
  z: number,
  y: number,
  slope: number,
): {
  grove: number;
  clearingFactor: number;
  snowlineLimit: number;
  aboveSnowline: boolean;
  steepTallCliff: boolean;
  steepKrummCliff: boolean;
  snowDustFrac: number;
  fireBoost: number;
  scorchFrac: number;
} {
  const n1 =
    Math.sin(x * 0.0031 + Math.cos(z * 0.0024) * 1.3 + 0.5) * Math.cos(z * 0.0029 - Math.sin(x * 0.0021) * 1.1 - 0.7);
  const n2 = Math.sin((x + z) * 0.0074 + 1.2) * Math.cos((x - z) * 0.0068 - 0.4);
  const grove = clamp(0.62 + 0.28 * n1 + 0.16 * n2, 0.18, 1.0);

  let clearingFactor = 1.0;
  for (const zone of WILDLIFE_CLEARING_ZONES) {
    const d = Math.hypot(x - zone.x, z - zone.z);
    if (d < zone.radiusM) {
      clearingFactor = Math.min(clearingFactor, smoothstep(zone.radiusM * 0.45, zone.radiusM, d));
    }
  }

  let fireBoost = 1.0;
  let scorchFrac = 0.0;
  for (const wf of WILDFIRE_SPECS) {
    const d = Math.hypot(x - wf.x, z - wf.z);
    if (d < 190) {
      fireBoost = Math.max(fireBoost, 1 + (1 - smoothstep(45, 190, d)) * 0.85);
    }
    if (d < wf.maxRadiusM * 0.92) {
      scorchFrac = Math.max(scorchFrac, 1 - smoothstep(22, 72, d));
    }
  }

  const snowlineLimit = 248 + n1 * 14 + n2 * 6;
  return {
    grove,
    clearingFactor,
    snowlineLimit,
    aboveSnowline: y > snowlineLimit,
    steepTallCliff: slope > 0.28,
    steepKrummCliff: slope > 0.34,
    snowDustFrac: smoothstep(192, 248, y),
    fireBoost,
    scorchFrac,
  };
}

function isClearGroundSpot(x: number, z: number): boolean {
  if (isOnPavedSurface(x, z) || sampleAlpineWater(x, z) !== null) return false;
  for (const af of AIRFIELDS) {
    const { lateral, along } = getLocalRunwayCoords(x, z, af);
    const inRunway = Math.abs(lateral) < af.width * 0.5 + 28 && Math.abs(along) < af.length * 0.5 + 115;
    const inHeavyCorridor = af.id === 'VLY-H' && Math.abs(lateral) < 62 && Math.abs(along) < af.length * 0.5 + 620;
    const [tx, , tz] = getTowerPosition(af);
    const inTower = af.hasTower
      ? lateral > 42 && lateral < 96 && along > -220 && along < -125
      : af.id === 'RDG'
        ? Math.hypot(x - af.cx, z - af.cz) < 95
        : Math.hypot(x - tx, z - tz) < 18;
    if (inRunway || inHeavyCorridor || inTower) return false;
  }
  // Keep VLY hangars, terminal, fuel farm, radar, and taxi aprons clear with 18 m safety buffer
  if (x >= 26 && x <= 395 && z >= 75 && z <= 475) return false;
  if (x >= 165 && x <= 425 && z >= -510 && z <= -180) return false;
  if (Math.hypot(x - LIGHTHOUSE_SPEC.cx, z - LIGHTHOUSE_SPEC.cz) < 28) return false;
  if (Math.hypot(x - MT_PYRE_POS.x, z - MT_PYRE_POS.z) < 540) return false;
  if (getArea52DesertMask(x, z) > 0.08) return false;
  if (Math.hypot(x - BLIMP_HANGAR_SPEC.cx, z - BLIMP_HANGAR_SPEC.cz) < 88) return false;

  // Keep bridge tunnel portal approaches and overburden hoods clear of trees
  if (x > 1450 && x < 2360 && z > -1260 && z < -240) {
    const dx = x - BRIDGE_ANCHOR_SPEC.midX;
    const dz = z - BRIDGE_ANCHOR_SPEC.midZ;
    const lat = Math.abs(dx * BRIDGE_ANCHOR_SPEC.normX + dz * BRIDGE_ANCHOR_SPEC.normZ);
    if (lat < 30) {
      const along = dx * BRIDGE_ANCHOR_SPEC.dirX + dz * BRIDGE_ANCHOR_SPEC.dirZ;
      if ((along > -480 && along < -395) || (along > 342 && along < 424)) return false;
    }
  }

  for (const hs of HARBOR_STRUCTURES) {
    if (Math.hypot(x - hs.x, z - hs.z) < 16) return false;
  }
  for (const os of OUTPOST_STRUCTURES) {
    if (Math.hypot(x - os.x, z - os.z) < 14) return false;
  }
  for (const tw of CIVILIZATION_TOWERS) {
    if (Math.hypot(x - tw.x, z - tw.z) < 22) return false;
  }
  for (const road of SCENIC_ROADS) {
    for (let i = 0; i < road.points.length - 1; i++) {
      const [ax, az] = road.points[i];
      const [bx, bz] = road.points[i + 1];
      if (distPointToSegmentSq(x, 0, z, ax, 0, az, bx, 0, bz) < 121) return false;
    }
  }
  if (isNearCivilizationStructure(x, z)) return false;
  return true;
}

interface MeshAccumulator {
  pos: number[];
  col: number[];
  idx: number[];
}

function appendBlobCluster(
  acc: MeshAccumulator,
  blobs: readonly (readonly [number, number, number, number, number, number, number])[],
  jagged: number,
): void {
  const octVerts = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ] as const;
  const octTris = [
    [0, 2, 4],
    [4, 2, 1],
    [1, 2, 5],
    [5, 2, 0],
    [4, 3, 0],
    [1, 3, 4],
    [5, 3, 1],
    [0, 3, 5],
  ] as const;
  for (const [cx, cy, cz, sx, sy, sz, shade] of blobs) {
    const start = acc.pos.length / 3;
    for (let v = 0; v < octVerts.length; v++) {
      const [vx, vy, vz] = octVerts[v];
      const k = 1 + jagged * ((((v * 17 + Math.round((cx + cz) * 19)) % 7) - 3) / 6);
      acc.pos.push(cx + vx * sx * k, cy + vy * sy * k, cz + vz * sz * k);
      const b = clamp(shade * (vy > 0 ? 1.06 : vy < 0 ? 0.72 : 0.92), 0.45, 1.15);
      acc.col.push(b, b, b);
    }
    for (const [a, b, c] of octTris) {
      acc.idx.push(start + a, start + b, start + c);
    }
  }
}

function finalizeCustomGeo(acc: MeshAccumulator): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(acc.col, 3));
  geo.setIndex(acc.idx);
  geo.computeVertexNormals();
  return geo;
}

/** Appends an irregular drooping star-fluted conifer bough tier with natural inner-to-tip AO. */
function appendFlutedBoughLayer(
  acc: MeshAccumulator,
  yBase: number,
  radius: number,
  height: number,
  points: number,
  ox: number,
  oz: number,
  twistRad: number,
  droop: number,
  colInner: number,
  colOuter: number,
  colTip: number,
): void {
  const segs = points * 2;
  const baseIdx = acc.pos.length / 3;
  const tipIdx = baseIdx + segs;
  for (let i = 0; i < segs; i++) {
    const a = twistRad + (i / segs) * Math.PI * 2;
    const isOuter = i % 2 === 0;
    const jitter = 0.86 + 0.24 * (((i * 37 + Math.round(yBase * 10)) % 7) / 6);
    const r = radius * (isOuter ? 1.08 : 0.62) * jitter;
    const yOff = isOuter ? -droop * jitter : droop * 0.28;
    acc.pos.push(ox + Math.cos(a) * r, yBase + yOff, oz + Math.sin(a) * r);
    const c = isOuter ? colOuter : colInner;
    acc.col.push(c, c, c);
  }
  acc.pos.push(ox, yBase + height, oz);
  acc.col.push(colTip, colTip, colTip);
  for (let i = 0; i < segs; i++) {
    const next = (i + 1) % segs;
    acc.idx.push(baseIdx + next, baseIdx + i, tipIdx);
  }
}

function createDouglasFirCrownGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], col: [], idx: [] };
  appendFlutedBoughLayer(acc, 0.25, 3.3, 4.0, 5, 0.0, 0.0, 0.0, 0.68, 0.34, 0.56, 0.84);
  appendFlutedBoughLayer(acc, 2.55, 2.7, 3.85, 5, 0.08, -0.06, 0.62, 0.58, 0.42, 0.66, 0.94);
  appendFlutedBoughLayer(acc, 4.85, 1.98, 3.7, 5, -0.06, 0.06, 1.24, 0.46, 0.5, 0.76, 1.02);
  appendFlutedBoughLayer(acc, 7.0, 1.25, 3.55, 4, 0.03, 0.02, 0.4, 0.34, 0.6, 0.86, 1.1);
  return finalizeCustomGeo(acc);
}

function createAlpineSpruceCrownGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], col: [], idx: [] };
  appendFlutedBoughLayer(acc, 0.2, 2.4, 4.15, 5, 0.0, 0.0, 0.2, 0.72, 0.32, 0.54, 0.82);
  appendFlutedBoughLayer(acc, 2.75, 1.95, 4.0, 5, 0.05, -0.04, 0.85, 0.6, 0.4, 0.64, 0.92);
  appendFlutedBoughLayer(acc, 5.25, 1.42, 3.8, 5, -0.04, 0.04, 1.48, 0.48, 0.5, 0.76, 1.0);
  appendFlutedBoughLayer(acc, 7.65, 0.88, 3.65, 4, 0.02, -0.02, 0.55, 0.32, 0.62, 0.88, 1.12);
  return finalizeCustomGeo(acc);
}

function createKrummholzGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], col: [], idx: [] };
  appendBlobCluster(
    acc,
    [
      [0.0, 1.0, 0.0, 1.65, 1.15, 1.45, 0.86],
      [-1.05, 0.65, 0.45, 1.15, 0.82, 1.05, 0.8],
      [1.1, 1.35, -0.35, 1.25, 0.95, 1.1, 0.96],
      [0.35, 2.05, 0.25, 0.92, 0.85, 0.88, 1.06],
    ],
    0.26,
  );
  return finalizeCustomGeo(acc);
}

function createBroadCrownGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], col: [], idx: [] };
  appendBlobCluster(
    acc,
    [
      [0.0, 0.2, 0.0, 2.45, 2.05, 2.35, 0.92],
      [-1.25, -0.25, 0.75, 1.65, 1.35, 1.6, 0.84],
      [1.2, -0.1, -0.75, 1.7, 1.45, 1.55, 0.96],
      [0.15, 1.3, 0.2, 1.55, 1.28, 1.5, 1.06],
      [-0.5, 0.45, -1.05, 1.35, 1.2, 1.35, 0.88],
      [0.75, 0.55, 0.95, 1.4, 1.22, 1.35, 0.98],
    ],
    0.19,
  );
  return finalizeCustomGeo(acc);
}

function createBushGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], col: [], idx: [] };
  appendBlobCluster(
    acc,
    [
      [0.0, 0.52, 0.0, 1.35, 0.82, 1.3, 0.92],
      [-0.78, 0.38, 0.48, 0.95, 0.65, 0.92, 0.82],
      [0.78, 0.42, -0.38, 0.98, 0.68, 0.95, 0.96],
      [-0.28, 0.45, -0.72, 0.88, 0.6, 0.88, 0.88],
    ],
    0.26,
  );
  return finalizeCustomGeo(acc);
}

function createCragRockGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], col: [], idx: [] };
  appendBlobCluster(
    acc,
    [
      [0.0, 0.25, 0.0, 1.55, 1.12, 1.38, 0.95],
      [0.62, 0.0, 0.4, 0.92, 0.72, 0.88, 0.86],
      [-0.52, 0.05, -0.35, 0.78, 0.62, 0.75, 0.9],
    ],
    0.48,
  );
  return finalizeCustomGeo(acc);
}

function shuffleInPlace<T>(items: T[], rand: () => number): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
}

function createGroundScatter(atmo: WorldAtmosphereUniforms): {
  group: THREE.Group;
  setSimpleMode(simple: boolean): void;
  setTerrainAnchor(ax: number, az: number): void;
  setShadowFocus(cx: number, cz: number, extent: number): void;
  dispose(): void;
} {
  const group = new THREE.Group();
  const rand = createRng(1337);
  type ConiferItem = { x: number; y: number; z: number; scale: number; snowDust: number; scorch: number };
  type BroadItem = { x: number; y: number; z: number; scale: number; squash: number; scorch: number };
  type BushItem = { x: number; y: number; z: number; scale: number; alpine: boolean; scorch: number };
  type BoulderItem = {
    x: number;
    y: number;
    z: number;
    sx: number;
    sy: number;
    sz: number;
    yaw: number;
    pitch: number;
  };

  const firs: ConiferItem[] = [];
  const spruces: ConiferItem[] = [];
  const krummholz: ConiferItem[] = [];
  const broadleaf: BroadItem[] = [];
  const bushes: BushItem[] = [];
  const boulders: BoulderItem[] = [];

  const boxes = [
    {
      cx: 0,
      cz: 0,
      rx: 1750,
      rz: 1750,
      fir: 4600,
      spruce: 5200,
      krumm: 1200,
      broad: 1600,
      bush: 2500,
      rock: 800,
      isOuter: false,
    },
    {
      cx: AIRFIELDS[1].cx,
      cz: AIRFIELDS[1].cz,
      rx: 1000,
      rz: 950,
      fir: 1800,
      spruce: 2100,
      krumm: 450,
      broad: 600,
      bush: 950,
      rock: 320,
      isOuter: false,
    },
    {
      cx: 0,
      cz: 0,
      rx: 4600,
      rz: 4600,
      fir: 1900,
      spruce: 2000,
      krumm: 400,
      broad: 500,
      bush: 800,
      rock: 380,
      isOuter: true,
    },
  ];

  for (const box of boxes) {
    let fPlaced = 0;
    let sPlaced = 0;
    let kPlaced = 0;
    let bPlaced = 0;
    let uPlaced = 0;
    let rPlaced = 0;
    let attempts = 0;
    const maxAttempts = (box.fir + box.spruce + box.krumm + box.broad + box.bush + box.rock) * 10;
    while (
      (fPlaced < box.fir ||
        sPlaced < box.spruce ||
        kPlaced < box.krumm ||
        bPlaced < box.broad ||
        uPlaced < box.bush ||
        rPlaced < box.rock) &&
      attempts < maxAttempts
    ) {
      attempts++;
      const x = box.cx + (rand() - 0.5) * 2 * box.rx;
      const z = box.cz + (rand() - 0.5) * 2 * box.rz;
      if (box.isOuter && Math.hypot(x, z) < 2900) continue;
      const y = getTerrainHeight(x, z);
      if (y < 0.6) continue;
      if (!isClearGroundSpot(x, z)) continue;

      const slope = estimateTerrainSlope(x, z);
      const eco = computeForestEcology(x, z, y, slope);

      if (rPlaced < box.rock && ((y < 5.0 && slope < 0.32) || (y > 135 && y < 480 && slope > 0.14))) {
        const rockBig = y > 180 ? 1.55 : 1.0;
        boulders.push({
          x,
          y,
          z,
          sx: (0.9 + rand() * 1.45) * rockBig,
          sy: (0.55 + rand() * 0.85) * rockBig,
          sz: (0.85 + rand() * 1.3) * rockBig,
          yaw: rand() * Math.PI * 2,
          pitch: (rand() - 0.5) * 0.55,
        });
        rPlaced++;
        continue;
      }

      if (eco.aboveSnowline) {
        if (kPlaced < box.krumm && !eco.steepKrummCliff && y <= eco.snowlineLimit + 10 && rand() < 0.25) {
          krummholz.push({ x, y, z, scale: 0.9 + rand() * 0.65, snowDust: 0.85, scorch: eco.scorchFrac });
          kPlaced++;
        }
        continue;
      }

      // Krummholz & alpine heather belt right along subalpine timberline
      if (kPlaced < box.krumm && y >= 186 && !eco.steepKrummCliff && rand() < 0.26 * eco.clearingFactor) {
        krummholz.push({ x, y, z, scale: 0.95 + rand() * 0.72, snowDust: eco.snowDustFrac, scorch: eco.scorchFrac });
        kPlaced++;
        continue;
      }

      if (rand() > eco.grove * eco.clearingFactor * eco.fireBoost) continue;

      if (uPlaced < box.bush && y >= 2.8 && y <= eco.snowlineLimit - 2 && slope < 0.32 && rand() < 0.28) {
        bushes.push({ x, y, z, scale: 0.8 + rand() * 0.75, alpine: y > 185, scorch: eco.scorchFrac });
        uPlaced++;
      } else if (bPlaced < box.broad && y >= 3.0 && y <= 112 && slope < 0.24 && rand() < 0.28) {
        broadleaf.push({ x, y, z, scale: 1.05 + rand() * 0.72, squash: 0.78 + rand() * 0.26, scorch: eco.scorchFrac });
        bPlaced++;
      } else if (!eco.steepTallCliff && y >= 4.5) {
        const spruceBias = smoothstep(55, 195, y);
        const altScale = lerp(1.06, 0.74, smoothstep(145, eco.snowlineLimit, y));
        if (sPlaced < box.spruce && (fPlaced >= box.fir || rand() < 0.35 + 0.55 * spruceBias)) {
          spruces.push({
            x,
            y,
            z,
            scale: (1.15 + rand() * 0.8) * altScale,
            snowDust: eco.snowDustFrac,
            scorch: eco.scorchFrac,
          });
          sPlaced++;
        } else if (fPlaced < box.fir) {
          firs.push({
            x,
            y,
            z,
            scale: (1.22 + rand() * 0.84) * altScale,
            snowDust: eco.snowDustFrac * 0.5,
            scorch: eco.scorchFrac,
          });
          fPlaced++;
        }
      }
    }
  }

  // Lush riparian alder, Douglas fir, fern & mossy boulder corridors hugging alpine tarns & creeks
  const tryPlaceRiparian = (rx: number, rz: number, preferBush: boolean): void => {
    if (!isClearGroundSpot(rx, rz)) return;
    const ry = getTerrainHeight(rx, rz);
    if (ry < 1.2 || ry > 225) return;
    const slope = estimateTerrainSlope(rx, rz);
    if (slope > 0.33) return;
    if (preferBush) {
      bushes.push({ x: rx, y: ry, z: rz, scale: 0.88 + rand() * 0.72, alpine: ry > 185, scorch: 0 });
    } else if (ry < 138 && rand() < 0.52) {
      broadleaf.push({ x: rx, y: ry, z: rz, scale: 1.05 + rand() * 0.65, squash: 0.8 + rand() * 0.22, scorch: 0 });
    } else if (slope < 0.28) {
      firs.push({
        x: rx,
        y: ry,
        z: rz,
        scale: 1.15 + rand() * 0.7,
        snowDust: smoothstep(192, 248, ry) * 0.4,
        scorch: 0,
      });
    }
  };

  for (const tarn of ALPINE_TARNS) {
    for (let i = 0; i < 480; i++) {
      const a = rand() * Math.PI * 2;
      const d = 1.08 + rand() * 0.72;
      const rx = tarn.cx + Math.cos(a) * tarn.rx * d;
      const rz = tarn.cz + Math.sin(a) * tarn.rz * d;
      if (i % 6 === 0 && isClearGroundSpot(rx, rz)) {
        const ry = getTerrainHeight(rx, rz);
        if (ry > 1.2) {
          boulders.push({
            x: rx,
            y: ry,
            z: rz,
            sx: 0.9 + rand() * 1.3,
            sy: 0.55 + rand() * 0.75,
            sz: 0.85 + rand() * 1.2,
            yaw: rand() * Math.PI * 2,
            pitch: (rand() - 0.5) * 0.35,
          });
        }
      } else {
        tryPlaceRiparian(rx, rz, i % 2 === 0);
      }
    }
  }

  for (const creek of ALPINE_CREEKS) {
    for (let s = 0; s < creek.points.length - 1; s++) {
      const [ax, az] = creek.points[s];
      const [bx, bz] = creek.points[s + 1];
      for (let k = 0; k < 22; k++) {
        const t = rand();
        const side = rand() < 0.5 ? -1 : 1;
        const dist = creek.widthM * (0.72 + rand() * 2.2);
        const rx = lerp(ax, bx, t) + side * dist * 0.75 + (rand() - 0.5) * 6;
        const rz = lerp(az, bz, t) - side * dist * 0.65 + (rand() - 0.5) * 6;
        if (k < 6 && isClearGroundSpot(rx, rz)) {
          const ry = getTerrainHeight(rx, rz);
          if (ry >= 1.2) {
            boulders.push({
              x: rx,
              y: ry,
              z: rz,
              sx: 1.0 + rand() * 1.4,
              sy: 0.65 + rand() * 0.85,
              sz: 0.95 + rand() * 1.3,
              yaw: rand() * Math.PI * 2,
              pitch: (rand() - 0.5) * 0.4,
            });
          }
        } else {
          tryPlaceRiparian(rx, rz, k % 2 === 0);
        }
      }
    }
  }

  // Dense timber perimeter & scorched trees immediately framing all 3 wildfire zones
  for (const wf of WILDFIRE_SPECS) {
    for (let k = 0; k < 180; k++) {
      const a = rand() * Math.PI * 2;
      const r = 24 + rand() * 160;
      const wx = wf.x + Math.cos(a) * r;
      const wz = wf.z + Math.sin(a) * r;
      if (!isClearGroundSpot(wx, wz)) continue;
      const wy = getTerrainHeight(wx, wz);
      if (wy < 2.0 || wy > 235) continue;
      const slope = estimateTerrainSlope(wx, wz);
      const eco = computeForestEcology(wx, wz, wy, slope);
      if (eco.steepTallCliff) continue;
      if (k % 3 === 0) {
        bushes.push({ x: wx, y: wy, z: wz, scale: 0.85 + rand() * 0.7, alpine: false, scorch: eco.scorchFrac });
      } else {
        spruces.push({ x: wx, y: wy, z: wz, scale: 1.25 + rand() * 0.75, snowDust: 0, scorch: eco.scorchFrac });
      }
    }
  }

  // Deterministically shuffle each species so Simple quality keeps balanced forest across ALL islands
  shuffleInPlace(firs, rand);
  shuffleInPlace(spruces, rand);
  shuffleInPlace(krummholz, rand);
  shuffleInPlace(broadleaf, rand);
  shuffleInPlace(bushes, rand);
  shuffleInPlace(boulders, rand);

  const firTrunkGeo = new THREE.CylinderGeometry(0.28, 0.54, 5.4, 6);
  const spruceTrunkGeo = new THREE.CylinderGeometry(0.22, 0.44, 5.0, 6);
  const broadTrunkGeo = new THREE.CylinderGeometry(0.24, 0.42, 3.6, 6);
  const firCrownGeo = createDouglasFirCrownGeo();
  const spruceCrownGeo = createAlpineSpruceCrownGeo();
  const krummGeo = createKrummholzGeo();
  const broadCrownGeo = createBroadCrownGeo();
  const bushGeo = createBushGeo();
  const rockGeo = createCragRockGeo();

  const trunkSimpleMat = new THREE.MeshLambertMaterial({ color: 0x4b2f1b });
  const trunkAdvMat = new THREE.MeshStandardMaterial({ color: 0x4b2f1b, roughness: 0.94, metalness: 0 });
  const foliageSimpleMat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  const foliageAdvMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.88,
    metalness: 0,
  });
  const rockSimpleMat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, flatShading: true });
  const rockAdvMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.04,
  });

  enhanceScatterMaterial(trunkSimpleMat, atmo, 'scatter-trunk-simple-v3', { advanced: false });
  enhanceScatterMaterial(trunkAdvMat, atmo, 'scatter-trunk-adv-v3', { advanced: true });
  enhanceScatterMaterial(foliageSimpleMat, atmo, 'scatter-foliage-simple-v3', { advanced: false, isFoliage: true });
  enhanceScatterMaterial(foliageAdvMat, atmo, 'scatter-foliage-adv-v3', { advanced: true, isFoliage: true });
  enhanceScatterMaterial(rockSimpleMat, atmo, 'scatter-rock-simple-v3', { advanced: false });
  enhanceScatterMaterial(rockAdvMat, atmo, 'scatter-rock-adv-v3', { advanced: true });

  // Partition scatter into a 6x6 spatial tile grid so frustum culling skips off-screen tiles
  // and Advanced shadow passes only rasterize the 1-2 tiles overlapping the shadow frustum.
  const TILE_N = 6;
  const TILE_MIN = -4650;
  const TILE_SPAN = 9300;
  const TILE_SIZE = TILE_SPAN / TILE_N;
  const tileKey = (x: number, z: number): number => {
    const tx = clamp(Math.floor((x - TILE_MIN) / TILE_SIZE), 0, TILE_N - 1);
    const tz = clamp(Math.floor((z - TILE_MIN) / TILE_SIZE), 0, TILE_N - 1);
    return tz * TILE_N + tx;
  };

  interface ScatterTileBucket {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    firs: ConiferItem[];
    spruces: ConiferItem[];
    krummholz: ConiferItem[];
    broadleaf: BroadItem[];
    bushes: BushItem[];
    boulders: BoulderItem[];
  }

  const buckets: ScatterTileBucket[] = Array.from({ length: TILE_N * TILE_N }, (_, idx) => {
    const tx = idx % TILE_N;
    const tz = Math.floor(idx / TILE_N);
    return {
      minX: TILE_MIN + tx * TILE_SIZE,
      maxX: TILE_MIN + (tx + 1) * TILE_SIZE,
      minZ: TILE_MIN + tz * TILE_SIZE,
      maxZ: TILE_MIN + (tz + 1) * TILE_SIZE,
      firs: [],
      spruces: [],
      krummholz: [],
      broadleaf: [],
      bushes: [],
      boulders: [],
    };
  });
  for (const item of firs) buckets[tileKey(item.x, item.z)].firs.push(item);
  for (const item of spruces) buckets[tileKey(item.x, item.z)].spruces.push(item);
  for (const item of krummholz) buckets[tileKey(item.x, item.z)].krummholz.push(item);
  for (const item of broadleaf) buckets[tileKey(item.x, item.z)].broadleaf.push(item);
  for (const item of bushes) buckets[tileKey(item.x, item.z)].bushes.push(item);
  for (const item of boulders) buckets[tileKey(item.x, item.z)].boulders.push(item);

  // Desaturated natural Pacific Northwest conifer, alder, heather & granite palettes
  const firPalette = [0x1c3121, 0x243b26, 0x2a422b, 0x182b1c, 0x314a30];
  const sprucePalette = [0x1d3428, 0x243f31, 0x2b4837, 0x182d23, 0x304d3c];
  const krummPalette = [0x2c422c, 0x374c33, 0x415337];
  const broadPalette = [0x3f5e32, 0x4c6b37, 0x36522b, 0x5c7238, 0x6c6e35];
  const bushPalette = [0x344e2b, 0x445d33, 0x516639, 0x2c4324];
  const heatherPalette = [0x5d5e3b, 0x6d6643, 0x4b5535];
  const rockPalette = [0x5d636c, 0x6d6862, 0x53504c, 0x7b8088];
  const dummy = new THREE.Object3D();
  const c = new THREE.Color();
  const frostColor = new THREE.Color(0xdbe6ef);
  const scorchColor = new THREE.Color(0x211914);
  const simpleFrac = 0.45;

  interface ScatterTileRuntime {
    readonly tileGroup: THREE.Group;
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
    readonly trunks: { mesh: THREE.InstancedMesh; fullCount: number }[];
    readonly foliages: { mesh: THREE.InstancedMesh; fullCount: number; castsShadow: boolean }[];
    readonly rocks: { mesh: THREE.InstancedMesh; fullCount: number }[];
    readonly shadowCasters: THREE.InstancedMesh[];
  }

  const allMeshes: THREE.InstancedMesh[] = [];
  const tiles: ScatterTileRuntime[] = [];

  const finalizeInstanced = (im: THREE.InstancedMesh, parent: THREE.Group): void => {
    im.castShadow = false;
    im.receiveShadow = false;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    parent.add(im);
    allMeshes.push(im);
  };

  const buildConiferPair = (
    items: readonly ConiferItem[],
    trunkGeo: THREE.BufferGeometry,
    crownGeo: THREE.BufferGeometry,
    palette: readonly number[],
    trunkHalfH: number,
    crownOffset: number,
    frostWeight: number,
    yawStep: number,
    tile: ScatterTileRuntime,
  ): void => {
    if (items.length === 0) return;
    const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkSimpleMat, items.length);
    const crownMesh = new THREE.InstancedMesh(crownGeo, foliageSimpleMat, items.length);
    for (let i = 0; i < items.length; i++) {
      const t = items[i];
      const yaw = (i * yawStep) % (Math.PI * 2);
      dummy.position.set(t.x, t.y + trunkHalfH * t.scale, t.z);
      dummy.scale.setScalar(t.scale);
      dummy.rotation.set(0, yaw, 0);
      dummy.updateMatrix();
      trunkMesh.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x, t.y + crownOffset * t.scale, t.z);
      dummy.updateMatrix();
      crownMesh.setMatrixAt(i, dummy.matrix);

      c.setHex(palette[i % palette.length]).multiplyScalar(0.86 + 0.28 * (((i * 37) % 10) / 10));
      if (t.snowDust > 0.01) c.lerp(frostColor, t.snowDust * frostWeight);
      if (t.scorch > 0.01) c.lerp(scorchColor, t.scorch * 0.88);
      crownMesh.setColorAt(i, c);
    }
    finalizeInstanced(trunkMesh, tile.tileGroup);
    finalizeInstanced(crownMesh, tile.tileGroup);
    tile.trunks.push({ mesh: trunkMesh, fullCount: items.length });
    tile.foliages.push({ mesh: crownMesh, fullCount: items.length, castsShadow: true });
    tile.shadowCasters.push(crownMesh);
  };

  for (const bkt of buckets) {
    const total =
      bkt.firs.length +
      bkt.spruces.length +
      bkt.krummholz.length +
      bkt.broadleaf.length +
      bkt.bushes.length +
      bkt.boulders.length;
    if (total === 0) continue;

    const tileGroup = new THREE.Group();
    const tile: ScatterTileRuntime = {
      tileGroup,
      minX: bkt.minX,
      maxX: bkt.maxX,
      minZ: bkt.minZ,
      maxZ: bkt.maxZ,
      trunks: [],
      foliages: [],
      rocks: [],
      shadowCasters: [],
    };

    buildConiferPair(bkt.firs, firTrunkGeo, firCrownGeo, firPalette, 2.5, 3.8, 0.34, 1.7, tile);
    buildConiferPair(bkt.spruces, spruceTrunkGeo, spruceCrownGeo, sprucePalette, 2.35, 3.6, 0.48, 2.1, tile);

    if (bkt.krummholz.length > 0) {
      const m = new THREE.InstancedMesh(krummGeo, foliageSimpleMat, bkt.krummholz.length);
      for (let i = 0; i < bkt.krummholz.length; i++) {
        const k = bkt.krummholz[i];
        dummy.position.set(k.x, k.y - 0.1 * k.scale, k.z);
        dummy.scale.set(k.scale * 1.12, k.scale * 0.92, k.scale * 1.05);
        dummy.rotation.set(((i % 3) - 1) * 0.08, (i * 2.5) % (Math.PI * 2), 0);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);

        c.setHex(krummPalette[i % krummPalette.length]).multiplyScalar(0.88 + 0.22 * (((i * 31) % 10) / 10));
        if (k.snowDust > 0.01) c.lerp(frostColor, k.snowDust * 0.65);
        if (k.scorch > 0.01) c.lerp(scorchColor, k.scorch * 0.88);
        m.setColorAt(i, c);
      }
      finalizeInstanced(m, tileGroup);
      tile.foliages.push({ mesh: m, fullCount: bkt.krummholz.length, castsShadow: false });
    }

    if (bkt.broadleaf.length > 0) {
      const tMesh = new THREE.InstancedMesh(broadTrunkGeo, trunkSimpleMat, bkt.broadleaf.length);
      const cMesh = new THREE.InstancedMesh(broadCrownGeo, foliageSimpleMat, bkt.broadleaf.length);
      for (let i = 0; i < bkt.broadleaf.length; i++) {
        const t = bkt.broadleaf[i];
        const yaw = (i * 2.3) % (Math.PI * 2);
        dummy.position.set(t.x, t.y + 1.7 * t.scale, t.z);
        dummy.scale.set(t.scale * 0.9, t.scale, t.scale * 0.9);
        dummy.rotation.set(0, yaw, 0);
        dummy.updateMatrix();
        tMesh.setMatrixAt(i, dummy.matrix);

        dummy.position.set(t.x, t.y + 4.45 * t.scale, t.z);
        dummy.scale.set(t.scale * 1.08, t.scale * t.squash, t.scale * 1.04);
        dummy.updateMatrix();
        cMesh.setMatrixAt(i, dummy.matrix);

        c.setHex(broadPalette[i % broadPalette.length]).multiplyScalar(0.88 + 0.24 * (((i * 29) % 10) / 10));
        if (t.scorch > 0.01) c.lerp(scorchColor, t.scorch * 0.85);
        cMesh.setColorAt(i, c);
      }
      finalizeInstanced(tMesh, tileGroup);
      finalizeInstanced(cMesh, tileGroup);
      tile.trunks.push({ mesh: tMesh, fullCount: bkt.broadleaf.length });
      tile.foliages.push({ mesh: cMesh, fullCount: bkt.broadleaf.length, castsShadow: true });
      tile.shadowCasters.push(cMesh);
    }

    if (bkt.bushes.length > 0) {
      const m = new THREE.InstancedMesh(bushGeo, foliageSimpleMat, bkt.bushes.length);
      for (let i = 0; i < bkt.bushes.length; i++) {
        const u = bkt.bushes[i];
        dummy.position.set(u.x, u.y - 0.1 * u.scale, u.z);
        dummy.scale.set(u.scale * 1.18, u.scale * 0.86, u.scale * 1.18);
        dummy.rotation.set(0, (i * 2.9) % (Math.PI * 2), 0);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);

        const pal = u.alpine ? heatherPalette : bushPalette;
        c.setHex(pal[i % pal.length]).multiplyScalar(0.86 + 0.24 * (((i * 23) % 10) / 10));
        if (u.scorch > 0.01) c.lerp(scorchColor, u.scorch * 0.82);
        m.setColorAt(i, c);
      }
      finalizeInstanced(m, tileGroup);
      tile.foliages.push({ mesh: m, fullCount: bkt.bushes.length, castsShadow: false });
    }

    if (bkt.boulders.length > 0) {
      const m = new THREE.InstancedMesh(rockGeo, rockSimpleMat, bkt.boulders.length);
      for (let i = 0; i < bkt.boulders.length; i++) {
        const b = bkt.boulders[i];
        dummy.position.set(b.x, b.y + b.sy * 0.25, b.z);
        dummy.scale.set(b.sx, b.sy, b.sz);
        dummy.rotation.set(b.pitch, b.yaw, 0);
        dummy.updateMatrix();
        m.setMatrixAt(i, dummy.matrix);

        c.setHex(rockPalette[i % rockPalette.length]).multiplyScalar(0.84 + 0.28 * (((i * 19) % 10) / 10));
        m.setColorAt(i, c);
      }
      finalizeInstanced(m, tileGroup);
      tile.rocks.push({ mesh: m, fullCount: bkt.boulders.length });
    }

    group.add(tileGroup);
    tiles.push(tile);
  }

  let isSimpleScatter = true;
  const applySimpleCounts = (simple: boolean): void => {
    for (let ti = 0; ti < tiles.length; ti++) {
      const tile = tiles[ti];
      for (const e of tile.trunks) e.mesh.count = simple ? Math.floor(e.fullCount * simpleFrac) : e.fullCount;
      for (const e of tile.foliages) e.mesh.count = simple ? Math.floor(e.fullCount * simpleFrac) : e.fullCount;
      for (const e of tile.rocks) e.mesh.count = simple ? Math.floor(e.fullCount * simpleFrac) : e.fullCount;
    }
  };
  applySimpleCounts(true);

  return {
    group,
    setSimpleMode(simple: boolean): void {
      isSimpleScatter = simple;
      applySimpleCounts(simple);
      const tMat = simple ? trunkSimpleMat : trunkAdvMat;
      const fMat = simple ? foliageSimpleMat : foliageAdvMat;
      const rMat = simple ? rockSimpleMat : rockAdvMat;
      for (let ti = 0; ti < tiles.length; ti++) {
        const tile = tiles[ti];
        for (const e of tile.trunks) e.mesh.material = tMat;
        for (const e of tile.foliages) {
          e.mesh.material = fMat;
          e.mesh.receiveShadow = !simple;
        }
        for (const e of tile.rocks) {
          e.mesh.material = rMat;
          e.mesh.receiveShadow = !simple;
        }
        if (simple) {
          for (const sc of tile.shadowCasters) sc.castShadow = false;
        }
      }
    },
    setTerrainAnchor(ax: number, az: number): void {
      const halfSpan = 2180;
      for (let ti = 0; ti < tiles.length; ti++) {
        const tile = tiles[ti];
        tile.tileGroup.visible =
          tile.maxX >= ax - halfSpan &&
          tile.minX <= ax + halfSpan &&
          tile.maxZ >= az - halfSpan &&
          tile.minZ <= az + halfSpan;
      }
    },
    setShadowFocus(cx: number, cz: number, extent: number): void {
      if (isSimpleScatter) return;
      const pad = extent + 45;
      for (let ti = 0; ti < tiles.length; ti++) {
        const tile = tiles[ti];
        const inShadow =
          tile.tileGroup.visible &&
          tile.maxX >= cx - pad &&
          tile.minX <= cx + pad &&
          tile.maxZ >= cz - pad &&
          tile.minZ <= cz + pad;
        for (let si = 0; si < tile.shadowCasters.length; si++) {
          tile.shadowCasters[si].castShadow = inShadow;
        }
      }
    },
    dispose(): void {
      for (const m of allMeshes) m.dispose();
      firTrunkGeo.dispose();
      spruceTrunkGeo.dispose();
      broadTrunkGeo.dispose();
      firCrownGeo.dispose();
      spruceCrownGeo.dispose();
      krummGeo.dispose();
      broadCrownGeo.dispose();
      bushGeo.dispose();
      rockGeo.dispose();
      trunkSimpleMat.dispose();
      trunkAdvMat.dispose();
      foliageSimpleMat.dispose();
      foliageAdvMat.dispose();
      rockSimpleMat.dispose();
      rockAdvMat.dispose();
    },
  };
}

function createAlpineWaterFeatures(atmo: WorldAtmosphereUniforms): {
  group: THREE.Group;
  material: THREE.ShaderMaterial;
  setSimpleMode(simple: boolean): void;
  setTerrainAnchor(ax: number, az: number): void;
  dispose(): void;
} {
  const group = new THREE.Group();
  const material = createMountainWaterMaterial(atmo);
  const simpleMat = new THREE.MeshLambertMaterial({ color: 0x1a7f8a, side: THREE.DoubleSide });
  const geos: THREE.BufferGeometry[] = [];
  const meshes: THREE.Mesh[] = [];

  for (const tarn of ALPINE_TARNS) {
    const segs = 32;
    const pos: number[] = [0, 0, 0];
    const norm: number[] = [0, 1, 0];
    const uv: number[] = [0.5, 0.5];
    const slope: number[] = [0];
    const idx: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      pos.push(ca * tarn.rx * 0.94, 0, sa * tarn.rz * 0.94);
      norm.push(0, 1, 0);
      uv.push(0.5 + ca * 0.5, 0.5 + sa * 0.5);
      slope.push(0);
      if (i > 0) idx.push(0, i + 1, i);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('aFlowSlope', new THREE.Float32BufferAttribute(slope, 1));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, simpleMat);
    mesh.position.set(tarn.cx, tarn.waterY, tarn.cz);
    group.add(mesh);
    geos.push(geo);
    meshes.push(mesh);
  }

  for (const creek of ALPINE_CREEKS) {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const slopeAttr: number[] = [];
    const idx: number[] = [];
    const pts = creek.points;
    let totalDist = 0;
    let ringIdx = 0;
    const subSteps = 4;

    for (let s = 0; s < pts.length - 1; s++) {
      const [ax, az, ay] = pts[s];
      const [bx, bz, by] = pts[s + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const dy = by - ay;
      const horizLen = Math.max(0.1, Math.hypot(dx, dz));
      const rx = -dz / horizLen;
      const rz = dx / horizLen;
      const segSlope = clamp(Math.abs(dy / horizLen) / 0.55, 0.12, 1.0);
      const halfW = creek.widthM * (0.48 + segSlope * 0.12);
      const segLen3d = Math.hypot(horizLen, dy);

      const stepsThis = s === pts.length - 2 ? subSteps : subSteps - 1;
      for (let k = 0; k <= stepsThis; k++) {
        const t = k / subSteps;
        const wx = lerp(ax, bx, t);
        const wz = lerp(az, bz, t);
        const wy = lerp(ay, by, t);
        const slope = segSlope;
        const vDist = totalDist + segLen3d * t;
        // Tilt normal upstream on waterfalls for crisp sunlit cascades
        const ny = horizLen / Math.max(0.1, segLen3d);
        const nFwd = -dy / Math.max(0.1, segLen3d);
        const nx = (dx / horizLen) * nFwd;
        const nz = (dz / horizLen) * nFwd;

        pos.push(wx - rx * halfW, wy, wz - rz * halfW, wx + rx * halfW, wy, wz + rz * halfW);
        norm.push(nx, ny, nz, nx, ny, nz);
        uv.push(0, vDist * 0.08, 1, vDist * 0.08);
        slopeAttr.push(slope, slope);
        if (ringIdx > 0) {
          const prev = (ringIdx - 1) * 2;
          const cur = ringIdx * 2;
          idx.push(prev, prev + 1, cur, prev + 1, cur + 1, cur);
        }
        ringIdx++;
      }
      totalDist += segLen3d;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('aFlowSlope', new THREE.Float32BufferAttribute(slopeAttr, 1));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, simpleMat);
    group.add(mesh);
    geos.push(geo);
    meshes.push(mesh);
  }

  return {
    group,
    material,
    setSimpleMode(simple: boolean): void {
      const m = simple ? simpleMat : material;
      for (let i = 0; i < meshes.length; i++) meshes[i].material = m;
    },
    setTerrainAnchor(ax: number, az: number): void {
      group.visible = Math.abs(ax) < 2500 && Math.abs(az) < 2500;
    },
    dispose(): void {
      for (const g of geos) g.dispose();
      material.dispose();
      simpleMat.dispose();
    },
  };
}

function createAirfieldGroup(
  af: AirfieldDef,
  textures: ReturnType<typeof createProceduralTextures>,
  windowMat: THREE.MeshStandardMaterial,
  edgeLightMaterials: { white: THREE.MeshBasicMaterial; green: THREE.MeshBasicMaterial; red: THREE.MeshBasicMaterial },
  haloMaterials: { white: THREE.PointsMaterial; green: THREE.PointsMaterial; red: THREE.PointsMaterial },
): { group: THREE.Group; visual: AirfieldVisual } {
  const group = new THREE.Group();
  group.position.set(af.cx, af.elevation, af.cz);
  group.rotation.y = -af.headingDeg * DEG2RAD;

  const isPrimaryVly = af.id === 'VLY';
  const aimZ = getAimOffset(af);
  buildRunwayDeckAndMarkings(
    group,
    af.width,
    af.length,
    aimZ,
    getRunwayNumber(af.headingDeg),
    getRunwayNumber((af.headingDeg + 180) % 360),
    textures,
    {
      layerBase: isPrimaryVly ? 0.07 : 0,
      polyOffsetBase: isPrimaryVly ? -3 : -1,
    },
  );

  const edgeGeo = new THREE.BoxGeometry(0.6, 0.42, 0.6);
  const sinAf = Math.sin(af.headingDeg * DEG2RAD);
  const cosAf = Math.cos(af.headingDeg * DEG2RAD);
  const insideOtherRunway = (lx: number, lz: number): boolean => {
    const wx = af.cx + lx * cosAf - lz * sinAf;
    const wz = af.cz + lx * sinAf + lz * cosAf;
    for (const other of AIRFIELDS) {
      if (other.id === af.id) continue;
      const loc = getLocalRunwayCoords(wx, wz, other);
      if (Math.abs(loc.lateral) <= other.width * 0.5 + 2.5 && Math.abs(loc.along) <= other.length * 0.5 + 2.5) {
        return true;
      }
    }
    return false;
  };

  const whiteEdgeBoxes: [number, number, number][] = [];
  const greenEdgeBoxes: [number, number, number][] = [];
  const redEdgeBoxes: [number, number, number][] = [];
  const whiteHaloPts: number[] = [];
  const greenHaloPts: number[] = [];
  const redHaloPts: number[] = [];

  for (let z = -af.length / 2; z <= af.length / 2; z += 80) {
    for (const side of [-1, 1]) {
      const lx = side * (af.width / 2 + 1);
      if (insideOtherRunway(lx, z)) continue;
      whiteEdgeBoxes.push([lx, 0.25, z]);
      whiteHaloPts.push(lx, 0.45, z);
    }
  }
  for (let x = -af.width / 2; x <= af.width / 2; x += 6) {
    greenEdgeBoxes.push([x, 0.3, af.length / 2 + 1]);
    greenHaloPts.push(x, 0.48, af.length / 2 + 1);
    redEdgeBoxes.push([x, 0.3, -af.length / 2 - 1]);
    redHaloPts.push(x, 0.48, -af.length / 2 - 1);
  }
  addInstancedAtPoints(group, edgeGeo, edgeLightMaterials.white, whiteEdgeBoxes, false);
  addInstancedAtPoints(group, edgeGeo, edgeLightMaterials.green, greenEdgeBoxes, false);
  addInstancedAtPoints(group, edgeGeo, edgeLightMaterials.red, redEdgeBoxes, false);
  addHaloPointsCloud(group, whiteHaloPts, haloMaterials.white);
  addHaloPointsCloud(group, greenHaloPts, haloMaterials.green);
  addHaloPointsCloud(group, redHaloPts, haloMaterials.red);

  // Dual-end ICAO PAPI bars on pilot's left of each aiming point + glow halos
  const papiGeo = new THREE.BoxGeometry(1.6, 1.0, 1.4);
  const primaryPapiMats: THREE.MeshBasicMaterial[] = [];
  const reciprocalPapiMats: THREE.MeshBasicMaterial[] = [];
  const primaryPapiHalos: THREE.SpriteMaterial[] = [];
  const reciprocalPapiHalos: THREE.SpriteMaterial[] = [];
  for (const [sign, zPos, initColor, mats, halos] of [
    [-1, aimZ, PAPI_COLORS.red, primaryPapiMats, primaryPapiHalos],
    [1, -aimZ, PAPI_COLORS.off, reciprocalPapiMats, reciprocalPapiHalos],
  ] as const) {
    for (let i = 0; i < 4; i++) {
      const px = sign * (af.width / 2 + 6.5 + (3 - i) * 3.4);
      const mat = new THREE.MeshBasicMaterial({ color: initColor });
      addMesh(group, papiGeo, mat, px, 0.55, zPos);
      mats.push(mat);

      const hMat = makeHaloMat(textures.glowHalo, initColor, 0.75);
      const halo = new THREE.Sprite(hMat);
      halo.position.set(px, 0.7, zPos);
      halo.scale.setScalar(5.5);
      group.add(halo);
      halos.push(hMat);
    }
  }

  // ALSF approach light crossbars & sequenced "rabbit" lead-in strobes on Valley Intl thresholds
  const rabbitStrobes: THREE.MeshBasicMaterial[] = [];
  if (af.airportId === 'VLY') {
    const alsfPostMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.75 });
    const alsfBarGeo = new THREE.BoxGeometry(7.2, 0.22, 0.24);
    const alsfLegGeo = new THREE.BoxGeometry(0.18, 6.0, 0.18);
    const alsfBulbGeo = new THREE.BoxGeometry(0.4, 0.32, 0.4);
    const rabbitGeo = new THREE.SphereGeometry(0.36, 8, 6);
    for (let i = 0; i < 5; i++) {
      const az = af.length / 2 + 26 + i * 26;
      addMesh(group, alsfBarGeo, alsfPostMat, 0, 0.45, az, false, false);
      addMesh(group, alsfLegGeo, alsfPostMat, -2.6, -2.5, az, false, false);
      addMesh(group, alsfLegGeo, alsfPostMat, 2.6, -2.5, az, false, false);
      for (const bx of [-3.2, -1.6, 1.6, 3.2] as const) {
        addMesh(group, alsfBulbGeo, edgeLightMaterials.white, bx, 0.68, az);
      }
      const rMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      addMesh(group, rabbitGeo, rMat, 0, 0.72, az);
      rabbitStrobes.push(rMat);
    }
  }

  // FAA orange/white banded windsock near runway midfield edge
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.5, metalness: 0.5 });
  const sockMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.65, metalness: 0.05 });
  const sockBandMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.62, metalness: 0.05 });
  const wsX = -(af.width / 2 + 12);
  const wsZ = -80;
  addMesh(group, new THREE.CylinderGeometry(0.08, 0.1, 4.5, 8), poleMat, wsX, 2.25, wsZ, true, false);
  const windsockPivot = new THREE.Group();
  windsockPivot.position.set(wsX, 4.4, wsZ);
  const sockGeo = new THREE.ConeGeometry(0.38, 2.2, 10, 1, true);
  sockGeo.rotateX(Math.PI / 2);
  sockGeo.translate(0, 0, 1.1);
  const windsockCone = new THREE.Mesh(sockGeo, sockMat);
  windsockCone.castShadow = true;
  const bandGeo1 = new THREE.CylinderGeometry(0.28, 0.34, 0.38, 10, 1, true);
  bandGeo1.rotateX(Math.PI / 2);
  const sockBand1 = new THREE.Mesh(bandGeo1, sockBandMat);
  sockBand1.position.z = 0.62;
  const bandGeo2 = new THREE.CylinderGeometry(0.14, 0.21, 0.38, 10, 1, true);
  bandGeo2.rotateX(Math.PI / 2);
  const sockBand2 = new THREE.Mesh(bandGeo2, sockBandMat);
  sockBand2.position.z = 1.46;
  windsockCone.add(sockBand1, sockBand2);
  windsockPivot.add(windsockCone);
  group.add(windsockPivot);

  let towerGroup: THREE.Group | null = null;
  let beaconGroup: THREE.Group | null = null;
  if (af.hasTower) {
    const towerMat = new THREE.MeshStandardMaterial({ color: 0xd8dee9, roughness: 0.7, metalness: 0.1 });
    const towerRibMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.58, metalness: 0.38 });
    const hangarMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.55, metalness: 0.4 });
    towerGroup = new THREE.Group();
    // Flared architectural pedestal + steel vertical structural ribs within TOWER_FIELD_STRUCTURES box
    addBox(towerGroup, 6, 22, 6, towerMat, TOWER_LOCAL_X, 11, TOWER_LOCAL_Z, true, true);
    const ribGeo = new THREE.BoxGeometry(0.55, 22, 0.55);
    for (const [rx, rz] of [
      [-2.85, -2.85],
      [2.85, -2.85],
      [-2.85, 2.85],
      [2.85, 2.85],
    ] as const) {
      addMesh(towerGroup, ribGeo, towerRibMat, TOWER_LOCAL_X + rx, 11, TOWER_LOCAL_Z + rz, true, true);
    }
    addMesh(
      towerGroup,
      new THREE.CylinderGeometry(5.0, 4.1, 1.3, 12),
      towerRibMat,
      TOWER_LOCAL_X,
      21.4,
      TOWER_LOCAL_Z,
      true,
      true,
    );
    addMesh(
      towerGroup,
      new THREE.CylinderGeometry(5.45, 4.4, 3.8, 12),
      windowMat,
      TOWER_LOCAL_X,
      24.0,
      TOWER_LOCAL_Z,
      true,
      false,
    );
    // Slim radial window mullions & flared slate roof + rooftop antenna
    const mullionGeo = new THREE.BoxGeometry(0.18, 3.85, 0.22);
    for (let m = 0; m < 6; m++) {
      const a = (m / 6) * Math.PI * 2;
      const mul = addMesh(
        towerGroup,
        mullionGeo,
        hangarMat,
        TOWER_LOCAL_X + Math.sin(a) * 4.95,
        24.0,
        TOWER_LOCAL_Z + Math.cos(a) * 4.95,
      );
      mul.rotation.y = a;
    }
    addMesh(
      towerGroup,
      new THREE.CylinderGeometry(5.95, 5.55, 0.65, 12),
      hangarMat,
      TOWER_LOCAL_X,
      26.2,
      TOWER_LOCAL_Z,
      true,
      true,
    );
    addBox(towerGroup, 1.8, 0.6, 1.8, towerRibMat, TOWER_LOCAL_X + 2.2, 26.8, TOWER_LOCAL_Z - 1.5, true, true);
    group.add(towerGroup);

    // Rotating dual-lens green/white airport beacon
    beaconGroup = new THREE.Group();
    beaconGroup.position.set(TOWER_LOCAL_X, 27.3, TOWER_LOCAL_Z);
    const greenLens = new THREE.MeshBasicMaterial({ color: 0x22c55e });
    greenLens.color.setRGB(0.6, 3.0, 1.1);
    const whiteLens = new THREE.MeshBasicMaterial({ color: 0xffffff });
    whiteLens.color.setRGB(3.0, 3.0, 2.6);
    addMesh(beaconGroup, new THREE.SphereGeometry(0.32, 8, 8), greenLens, 0, 0, 0.5);
    addMesh(beaconGroup, new THREE.SphereGeometry(0.32, 8, 8), whiteLens, 0, 0, -0.5);
    towerGroup.add(beaconGroup);
  }

  return {
    group,
    visual: {
      def: af,
      primaryPapiMats,
      reciprocalPapiMats,
      primaryPapiHalos,
      reciprocalPapiHalos,
      windsockPivot,
      windsockCone,
      rabbitStrobes,
      towerGroup,
      beaconGroup,
    },
  };
}

function createClouds(
  cloudPuff: THREE.CanvasTexture,
  atmo: WorldAtmosphereUniforms,
): {
  group: THREE.Group;
  material: THREE.ShaderMaterial;
  setSimpleMode(simple: boolean): void;
  setSoftDepth(
    depthTex: THREE.Texture | null,
    near: number,
    far: number,
    bufW: number,
    bufH: number,
    enabled: boolean,
  ): void;
  update(focusX: number, focusZ: number, camX?: number, camY?: number, camZ?: number): void;
  dispose(): void;
} {
  const group = new THREE.Group();
  const CLUSTER_COUNT = 64;
  const PUFFS_PER_CLUSTER = 8;
  const TOTAL_PUFFS = CLUSTER_COUNT * PUFFS_PER_CLUSTER;
  const WRAP_SPAN = 4200;

  const puffGeo = new THREE.PlaneGeometry(2, 2);
  const puffData = new Float32Array(TOTAL_PUFFS * 2);
  const puffAttr = new THREE.InstancedBufferAttribute(puffData, 2);
  puffGeo.setAttribute('aPuffData', puffAttr);

  const material = createCumulusCloudMaterial(cloudPuff, atmo);
  const mesh = new THREE.InstancedMesh(puffGeo, material, TOTAL_PUFFS);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;

  interface PuffLocal {
    dx: number;
    dy: number;
    dz: number;
    sx: number;
    sy: number;
    rot: number;
    layer: number;
  }
  interface CloudCluster {
    x: number;
    y: number;
    z: number;
    puffs: PuffLocal[];
  }

  const clusters: CloudCluster[] = [];
  const rand = createRng(42);
  const dummy = new THREE.Object3D();

  // Sculpted flat-condensation-base, towering-dome cumulus clusters across two altitude layers
  for (let c = 0; c < CLUSTER_COUNT; c++) {
    const isTower = c % 4 === 0;
    const baseAlt = c % 3 === 0 ? 520 + rand() * 140 : 680 + rand() * 260;
    const cl: CloudCluster = {
      x: (rand() - 0.5) * WRAP_SPAN,
      y: baseAlt,
      z: (rand() - 0.5) * WRAP_SPAN,
      puffs: [],
    };
    const sizeScale = isTower ? 1.32 : 1.0 + rand() * 0.25;
    for (let p = 0; p < PUFFS_PER_CLUSTER; p++) {
      const isBase = p < 4;
      const angle = ((p % 4) / 4) * Math.PI * 2 + rand() * 0.9;
      const rad = isBase ? (p === 0 ? 0 : 38 + rand() * 44) : 10 + rand() * 34;
      const dx = Math.cos(angle) * rad * sizeScale;
      const dz = Math.sin(angle) * rad * 0.85 * sizeScale;
      const dy = isBase ? (rand() - 0.45) * 14 : 18 + (p - 4) * (isTower ? 22 : 11) + rand() * (isTower ? 18 : 10);
      const sx = (isBase ? 92 + rand() * 44 : 62 + rand() * 46) * 0.5 * sizeScale;
      const sy = (isBase ? 34 + rand() * 18 : 38 + rand() * 30) * 0.5 * sizeScale;
      const layerMax = isTower ? 96 : 62;
      cl.puffs.push({
        dx,
        dy,
        dz,
        sx,
        sy,
        rot: (rand() - 0.5) * 0.65,
        layer: clamp((dy + 8) / layerMax, 0, 1),
      });
    }
    clusters.push(cl);
  }

  const clusterOrder = Array.from({ length: CLUSTER_COUNT }, (_, i) => i);
  const clusterDistSq = new Float32Array(CLUSTER_COUNT);
  const SIMPLE_PUFFS = 40;
  let isSimpleMode = true;
  let dirtyAll = true;
  mesh.count = SIMPLE_PUFFS;
  (material.uniforms.uSimple.value as number) = 1;
  group.add(mesh);

  const writeClusterSlots = (cl: CloudCluster, slotStart: number, limitPuffs: number): void => {
    for (let p = 0; p < limitPuffs; p++) {
      const pf = cl.puffs[p];
      const slot = slotStart + p;
      dummy.position.set(cl.x + pf.dx, cl.y + pf.dy, cl.z + pf.dz);
      dummy.scale.set(pf.sx, pf.sy, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(slot, dummy.matrix);
      const o = slot * 2;
      puffData[o] = pf.rot;
      puffData[o + 1] = pf.layer;
    }
  };

  for (let c = 0; c < CLUSTER_COUNT; c++) {
    writeClusterSlots(clusters[c], c, 1);
  }
  mesh.instanceMatrix.needsUpdate = true;
  puffAttr.needsUpdate = true;

  return {
    group,
    material,
    setSimpleMode(simple: boolean): void {
      if (isSimpleMode === simple) return;
      isSimpleMode = simple;
      mesh.count = simple ? SIMPLE_PUFFS : TOTAL_PUFFS;
      (material.uniforms.uSimple.value as number) = simple ? 1 : 0;
      dirtyAll = true;
    },
    setSoftDepth(depthTex, near, far, bufW, bufH, enabled): void {
      material.uniforms.uDepthTex.value = depthTex ?? FALLBACK_DEPTH_TEX;
      (material.uniforms.uNear.value as number) = near;
      (material.uniforms.uFar.value as number) = far;
      (material.uniforms.uInvRes.value as THREE.Vector2).set(1 / Math.max(1, bufW), 1 / Math.max(1, bufH));
      (material.uniforms.uSoftDepthEnabled.value as number) = enabled ? 1 : 0;
      material.depthTest = !enabled;
      mesh.layers.set(enabled ? 1 : 0);
    },
    update(focusX: number, focusZ: number, camX = focusX, camY = 120, camZ = focusZ): void {
      let wrapped = false;
      for (let c = 0; c < CLUSTER_COUNT; c++) {
        const cl = clusters[c];
        const nx = wrapCoord(cl.x, focusX, WRAP_SPAN);
        const nz = wrapCoord(cl.z, focusZ, WRAP_SPAN);
        if (nx !== cl.x || nz !== cl.z) {
          cl.x = nx;
          cl.z = nz;
          wrapped = true;
        }
        if (!isSimpleMode) {
          const dx = cl.x - camX;
          const dy = cl.y + group.position.y - camY;
          const dz = cl.z - camZ;
          clusterDistSq[c] = dx * dx + dy * dy + dz * dz;
        }
      }
      if (isSimpleMode) {
        if (dirtyAll || wrapped) {
          for (let c = 0; c < SIMPLE_PUFFS; c++) writeClusterSlots(clusters[c], c, 1);
          mesh.instanceMatrix.needsUpdate = true;
          puffAttr.needsUpdate = true;
          dirtyAll = false;
        }
        return;
      }
      // Zero-allocation insertion sort back-to-front (farthest first) for artifact-free alpha blending
      let orderChanged = false;
      for (let i = 1; i < CLUSTER_COUNT; i++) {
        const key = clusterOrder[i];
        const keyDist = clusterDistSq[key];
        let j = i - 1;
        while (j >= 0 && clusterDistSq[clusterOrder[j]] < keyDist) {
          clusterOrder[j + 1] = clusterOrder[j];
          j--;
          orderChanged = true;
        }
        clusterOrder[j + 1] = key;
      }
      if (dirtyAll || wrapped || orderChanged) {
        for (let i = 0; i < CLUSTER_COUNT; i++) {
          writeClusterSlots(clusters[clusterOrder[i]], i * PUFFS_PER_CLUSTER, PUFFS_PER_CLUSTER);
        }
        mesh.instanceMatrix.needsUpdate = true;
        puffAttr.needsUpdate = true;
        dirtyAll = false;
      }
    },
    dispose(): void {
      mesh.dispose();
      puffGeo.dispose();
      material.dispose();
    },
  };
}

interface HighWingPropSpec {
  bodyHex: number;
  accentHex: number;
  ctrlHex: number;
  ctrlMetal: number;
  spinnerHex: number;
  spinnerRough: number;
  spinnerMetal: number;
  cowl: readonly [number, number, number, number, number, number, number];
  cowlStripe: readonly [number, number, number, number, number];
  cabin: readonly [number, number, number, number, number];
  windshield: readonly [number, number, number, number, number, number];
  tailCone: readonly [number, number, number, number, number];
  wing: readonly [number, number, number, number, number];
  wingStripe: readonly [number, number, number, number];
  flap: readonly [number, number, number, number, number];
  aileron: readonly [number, number, number, number, number];
  nav: readonly [number, number, number];
  strobe: readonly [number, number, number];
  vStab: readonly [number, number, number, number, number];
  rudder: readonly [number, number, number, number, number, number];
  hStab: readonly [number, number, number, number, number];
  elev: readonly [number, number, number, number];
  floats: boolean;
  propZ: number;
  spinnerR: number;
  spinnerL: number;
  bladeLen: number;
  bladeW: number;
  crossBlade: boolean;
  landingX: number;
  landingZ: number;
  cockpitY: number;
}

const PROP_MODEL_SPEC: HighWingPropSpec = {
  bodyHex: 0xf8fafc,
  accentHex: 0xdc2626,
  ctrlHex: 0xe2e8f0,
  ctrlMetal: 0.18,
  spinnerHex: 0xe2e8f0,
  spinnerRough: 0.18,
  spinnerMetal: 0.9,
  cowl: [0.94, -2.45, -1.05, 0.13, 0.25, -0.34, -0.43],
  cowlStripe: [0.96, 0.14, 1.38, -0.09, -1.75],
  cabin: [1.05, 0.98, 2.0, 0.07, -0.05],
  windshield: [0.94, 0.32, 0.54, 0.42, -0.88, -0.58],
  tailCone: [0.2, 0.48, 2.4, 0.04, 2.1],
  wing: [10.4, 0.14, 1.35, 0.69, -0.03],
  wingStripe: [10.42, 0.15, 0.22, -0.56],
  flap: [1.6, 0.34, 1.65, 0.67, 0.64],
  aileron: [2.1, 0.3, 3.9, 0.67, 0.64],
  nav: [5.2, 0.69, -0.18],
  strobe: [0.075, 1.34, 3.15],
  vStab: [0.1, 1.25, 0.72, 0.68, 2.75],
  rudder: [0.08, 1.18, 0.36, 0.68, 3.11, 0.18],
  hStab: [3.2, 0.1, 0.56, 0.16, 2.78],
  elev: [3.1, 0.3, 0.16, 3.06],
  floats: false,
  propZ: -2.52,
  spinnerR: 0.18,
  spinnerL: 0.34,
  bladeLen: 1.9,
  bladeW: 0.11,
  crossBlade: false,
  landingX: -0.1,
  landingZ: -2.3,
  cockpitY: 0,
};

const FLOAT_MODEL_SPEC: HighWingPropSpec = {
  bodyHex: 0xfacc15,
  accentHex: 0x15803d,
  ctrlHex: 0xcbd5e1,
  ctrlMetal: 0.78,
  spinnerHex: 0xcbd5e1,
  spinnerRough: 0.3,
  spinnerMetal: 0.78,
  cowl: [1.02, -2.52, -1.04, 0.16, 0.29, -0.36, -0.44],
  cowlStripe: [1.04, 0.16, 1.46, -0.07, -1.78],
  cabin: [1.14, 1.06, 2.2, 0.09, -0.05],
  windshield: [1.0, 0.32, 0.54, 0.46, -0.9, -0.58],
  tailCone: [0.22, 0.52, 2.6, 0.05, 2.2],
  wing: [11.8, 0.15, 1.48, 0.75, -0.03],
  wingStripe: [11.82, 0.16, 0.24, -0.63],
  flap: [1.9, 0.36, 1.9, 0.73, 0.7],
  aileron: [2.3, 0.32, 4.4, 0.73, 0.7],
  nav: [5.9, 0.75, -0.18],
  strobe: [0.08, 1.44, 3.35],
  vStab: [0.11, 1.32, 0.76, 0.72, 2.9],
  rudder: [0.08, 1.24, 0.38, 0.72, 3.28, 0.19],
  hStab: [3.5, 0.11, 0.58, 0.18, 2.95],
  elev: [3.4, 0.32, 0.18, 3.24],
  floats: true,
  propZ: -2.58,
  spinnerR: 0.2,
  spinnerL: 0.38,
  bladeLen: 2.05,
  bladeW: 0.12,
  crossBlade: true,
  landingX: -0.1,
  landingZ: -2.4,
  cockpitY: 0.04,
};

function createHighWingPropModel(
  textures: ReturnType<typeof createProceduralTextures>,
  navMats: ReturnType<typeof createNavLightMaterials>,
  spec: HighWingPropSpec,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];

  const body = new THREE.MeshStandardMaterial({
    color: spec.bodyHex,
    roughness: 0.42,
    metalness: 0.14,
    map: textures.aircraftPanelAlbedo,
    normalMap: textures.aircraftPanelNormal,
    normalScale: new THREE.Vector2(0.42, 0.42),
    roughnessMap: textures.aircraftPanelRoughness,
    envMapIntensity: 1.08,
  });
  const accent = new THREE.MeshStandardMaterial({ color: spec.accentHex, roughness: 0.42, metalness: 0.14 });
  const surfaceMat = new THREE.MeshStandardMaterial({ color: spec.ctrlHex, roughness: 0.4, metalness: spec.ctrlMetal });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.65 });
  const spinnerMat = new THREE.MeshStandardMaterial({
    color: spec.spinnerHex,
    roughness: spec.spinnerRough,
    metalness: spec.spinnerMetal,
    envMapIntensity: 1.25,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x334155,
    roughness: 0.08,
    clearcoat: 1.0,
    envMapIntensity: 1.4,
    transparent: true,
    opacity: 0.58,
  });

  const [cw, czF, czB, ctF, ctB, cbF, cbB] = spec.cowl;
  const cowlGeo = createExtrudedShape(
    [
      [czF, cbF],
      [czF, ctF],
      [czB, ctB],
      [czB, cbB],
    ],
    cw,
    'vertical',
  );
  addMesh(root, cowlGeo, body, 0, 0, 0, true, true);
  addBox(
    root,
    spec.cowlStripe[0],
    spec.cowlStripe[1],
    spec.cowlStripe[2],
    accent,
    0,
    spec.cowlStripe[3],
    spec.cowlStripe[4],
    true,
    true,
  );

  cabinHideable.push(
    addBox(root, spec.cabin[0], spec.cabin[1], spec.cabin[2], body, 0, spec.cabin[3], spec.cabin[4], true, true),
  );
  const windshield = addBox(
    root,
    spec.windshield[0],
    spec.windshield[1],
    spec.windshield[2],
    glass,
    0,
    spec.windshield[3],
    spec.windshield[4],
  );
  windshield.rotation.x = spec.windshield[5];
  cabinHideable.push(windshield);

  const tailCone = addMesh(
    root,
    new THREE.CylinderGeometry(spec.tailCone[0], spec.tailCone[1], spec.tailCone[2], 10),
    body,
    0,
    spec.tailCone[3],
    spec.tailCone[4],
    true,
    true,
  );
  tailCone.rotation.x = Math.PI / 2;
  cabinHideable.push(tailCone);

  addBox(root, spec.wing[0], spec.wing[1], spec.wing[2], body, 0, spec.wing[3], spec.wing[4], true, true);
  addBox(root, spec.wingStripe[0], spec.wingStripe[1], spec.wingStripe[2], accent, 0, spec.wing[3], spec.wingStripe[3]);

  const leftFlap = createHingedBox(
    root,
    spec.flap[0],
    0.08,
    spec.flap[1],
    -spec.flap[2],
    spec.flap[3],
    spec.flap[4],
    accent,
  );
  const rightFlap = createHingedBox(
    root,
    spec.flap[0],
    0.08,
    spec.flap[1],
    spec.flap[2],
    spec.flap[3],
    spec.flap[4],
    accent,
  );
  const leftAileron = createHingedBox(
    root,
    spec.aileron[0],
    0.08,
    spec.aileron[1],
    -spec.aileron[2],
    spec.aileron[3],
    spec.aileron[4],
    surfaceMat,
  );
  const rightAileron = createHingedBox(
    root,
    spec.aileron[0],
    0.08,
    spec.aileron[1],
    spec.aileron[2],
    spec.aileron[3],
    spec.aileron[4],
    surfaceMat,
  );

  addWingtipNavLights(root, spec.nav[0], spec.nav[1], spec.nav[2], navMats);
  const tailStrobe = addMesh(
    root,
    new THREE.SphereGeometry(spec.strobe[0], 8, 8),
    navMats.strobeMat,
    0,
    spec.strobe[1],
    spec.strobe[2],
  );

  addBox(root, spec.vStab[0], spec.vStab[1], spec.vStab[2], accent, 0, spec.vStab[3], spec.vStab[4], true, true);
  const rudder = new THREE.Group();
  rudder.position.set(0, spec.rudder[3], spec.rudder[4]);
  addBox(rudder, spec.rudder[0], spec.rudder[1], spec.rudder[2], body, 0, 0, spec.rudder[5], true, true);
  root.add(rudder);

  addBox(root, spec.hStab[0], spec.hStab[1], spec.hStab[2], body, 0, spec.hStab[3], spec.hStab[4], true, true);
  const elevator = createHingedBox(root, spec.elev[0], 0.08, spec.elev[1], 0, spec.elev[2], spec.elev[3], surfaceMat);

  if (spec.floats) {
    const floatH = -1.46;
    const floatHullGeo = new THREE.BoxGeometry(0.54, 0.56, 5.2);
    const floatBowGeo = new THREE.ConeGeometry(0.28, 0.9, 6);
    floatBowGeo.rotateX(-Math.PI / 2);
    const floatDeckGeo = new THREE.BoxGeometry(0.56, 0.08, 5.22);
    const floatStrutGeo = new THREE.BoxGeometry(0.08, 1.15, 0.08);
    const floatCrossGeo = new THREE.BoxGeometry(2.35, 0.07, 0.1);
    for (const side of [-1, 1] as const) {
      const fx = side * 1.12;
      addMesh(root, floatHullGeo, surfaceMat, fx, floatH, -0.25, true, true);
      addMesh(root, floatBowGeo, surfaceMat, fx, floatH + 0.04, -3.28);
      addMesh(root, floatDeckGeo, accent, fx, floatH + 0.25, -0.25);
      addMesh(root, floatStrutGeo, dark, fx * 0.85, -0.78, -1.1);
      addMesh(root, floatStrutGeo, dark, fx * 0.85, -0.78, 0.55);
    }
    addMesh(root, floatCrossGeo, dark, 0, floatH + 0.22, -1.1);
    addMesh(root, floatCrossGeo, dark, 0, floatH + 0.22, 0.55);
  } else {
    const propGearH = getAircraftDef('prop').gearHeight;
    const strutGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.95, 8);
    const wheelGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.14, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    for (const [x, z] of [
      [0, -1.75],
      [-0.95, 0.15],
      [0.95, 0.15],
    ] as const) {
      addMesh(root, strutGeo, dark, x, -0.75, z, true, false);
      addMesh(root, wheelGeo, dark, x, -propGearH + 0.22, z, true, false);
    }
  }

  const propeller = new THREE.Group();
  propeller.position.set(0, -0.02, spec.propZ);
  const spinner = addMesh(
    propeller,
    new THREE.ConeGeometry(spec.spinnerR, spec.spinnerL, 12),
    spinnerMat,
    0,
    0,
    0,
    true,
    false,
  );
  spinner.rotation.x = -Math.PI / 2;
  addBox(propeller, spec.bladeLen, spec.bladeW, 0.04, dark, 0, 0, 0.02, true, false);
  if (spec.crossBlade) {
    addBox(propeller, spec.bladeW, spec.bladeLen, 0.04, dark, 0, 0, 0.02);
  }
  root.add(propeller);

  const landingLight = createLandingLight(root, spec.landingX, spec.landingZ, 240, -2.8, -36);

  return {
    root,
    cabinHideable,
    canopyMesh: windshield,
    cockpitKind: 'prop',
    cockpitOffset: [0, spec.cockpitY, 0],
    landingLight,
    updateVisuals(state, input, dt, elapsed, _weapons, _inCockpit, failures): void {
      const propRps = state.crashed
        ? 0
        : failures?.engineOut || state.fuel <= 0
          ? Math.max(0.2, state.airspeedKnots * 0.03)
          : 4 + state.throttle * 34;
      propeller.rotation.z += propRps * Math.PI * 2 * dt;
      tailStrobe.visible = !state.crashed && elapsed % 1.4 < 0.09;
      applyControlSurfaces(
        leftFlap,
        rightFlap,
        leftAileron,
        rightAileron,
        elevator,
        state.flaps,
        input?.roll ?? 0,
        input?.pitch ?? 0,
        0.55,
        0.42,
        0.42,
      );
      rudder.rotation.y = (input?.yaw ?? 0) * 0.4;
    },
  };
}

function createEjectionVisuals(scene: THREE.Scene): {
  update(eject: EjectionState | undefined, elapsed: number, pilotInHelmetCam: boolean): void;
} {
  const group = new THREE.Group();
  scene.add(group);

  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: 0x3b6380,
    roughness: 0.08,
    metalness: 0.1,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.68,
  });
  const canopy = addMesh(group, new THREE.SphereGeometry(0.55, 14, 10), canopyMat, 0, 0, 0, true, false);
  canopy.scale.set(0.9, 0.72, 2.4);
  canopy.visible = false;

  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.7 });
  const pullMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.4, metalness: 0.2 });
  const suitMat = new THREE.MeshStandardMaterial({ color: 0x4d5d47, roughness: 0.75, metalness: 0.08 });
  const helmetMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.25, metalness: 0.2 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.1, metalness: 0.8 });
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xffaa33,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  flameMat.color.setRGB(5.5, 2.4, 0.5);

  function buildSeat(parent: THREE.Object3D, withFlame: boolean): THREE.Mesh | null {
    addBox(parent, 0.46, 0.08, 0.48, darkMetal, 0, -0.32, 0.04, true, false);
    addBox(parent, 0.46, 0.85, 0.1, darkMetal, 0, 0.08, 0.25, true, false);
    addBox(parent, 0.34, 0.28, 0.16, pullMat, 0, 0.58, 0.22, true, false);
    addBox(parent, 0.16, 0.05, 0.06, pullMat, 0, -0.27, -0.2);
    if (!withFlame) return null;
    const cone = addMesh(parent, new THREE.ConeGeometry(0.16, 0.95, 8), flameMat, 0, -0.82, 0.12);
    cone.rotation.x = Math.PI;
    return cone;
  }

  const detachedSeat = new THREE.Group();
  detachedSeat.visible = false;
  buildSeat(detachedSeat, false);
  group.add(detachedSeat);

  const pilotGroup = new THREE.Group();
  pilotGroup.visible = false;
  group.add(pilotGroup);

  const pilotSeat = new THREE.Group();
  const rocketFlame = buildSeat(pilotSeat, true);
  pilotGroup.add(pilotSeat);

  const pilotBody = new THREE.Group();
  addBox(pilotBody, 0.34, 0.48, 0.22, suitMat, 0, 0.06, 0.04, true, false);
  addBox(pilotBody, 0.14, 0.42, 0.14, suitMat, -0.1, -0.34, -0.14, true, false);
  addBox(pilotBody, 0.14, 0.42, 0.14, suitMat, 0.1, -0.34, -0.14, true, false);
  addBox(pilotBody, 0.11, 0.38, 0.11, suitMat, -0.22, 0.24, -0.02, true, false);
  addBox(pilotBody, 0.11, 0.38, 0.11, suitMat, 0.22, 0.24, -0.02, true, false);
  addMesh(pilotBody, new THREE.SphereGeometry(0.14, 10, 8), helmetMat, 0, 0.44, 0.0, true, false);
  addBox(pilotBody, 0.18, 0.08, 0.12, visorMat, 0, 0.44, -0.1);
  pilotGroup.add(pilotBody);

  // Ram-air parafoil canopy + 8 suspension cords
  const chuteGroup = new THREE.Group();
  chuteGroup.position.set(0, 0.35, 0);
  chuteGroup.visible = false;
  pilotGroup.add(chuteGroup);

  const orangeMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.65, side: THREE.DoubleSide });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.6, side: THREE.DoubleSide });
  const cordMat = new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.72 });

  const cellGeo = new THREE.BoxGeometry(0.92, 0.14, 2.25);
  const cells = 7;
  const cordPoints: number[] = [];
  for (let i = 0; i < cells; i++) {
    const offset = i - (cells - 1) * 0.5;
    const x = offset * 0.88;
    const arcY = 4.6 - offset * offset * 0.095;
    const cell = addMesh(chuteGroup, cellGeo, i % 2 === 0 ? orangeMat : whiteMat, x, arcY, 0, true, false);
    cell.rotation.z = -offset * 0.11;
    if (i === 0 || i === 2 || i === 4 || i === 6) {
      const shoulderX = offset < 0 ? -0.18 : 0.18;
      cordPoints.push(shoulderX, 0.05, 0, x, arcY - 0.06, -0.82);
      cordPoints.push(shoulderX, 0.05, 0, x, arcY - 0.06, 0.82);
    }
  }
  const cordGeo = new THREE.BufferGeometry();
  cordGeo.setAttribute('position', new THREE.Float32BufferAttribute(cordPoints, 3));
  chuteGroup.add(new THREE.LineSegments(cordGeo, cordMat));

  return {
    update(eject, elapsed, pilotInHelmetCam): void {
      if (!eject || eject.phase === 'none') {
        canopy.visible = false;
        detachedSeat.visible = false;
        pilotGroup.visible = false;
        return;
      }

      canopy.visible = eject.canopyActive;
      if (eject.canopyActive) {
        canopy.position.copy(eject.canopyPos);
        canopy.quaternion.copy(eject.canopyQuat);
      }

      detachedSeat.visible = eject.seatActive;
      if (eject.seatActive) {
        detachedSeat.position.copy(eject.seatPos);
        detachedSeat.quaternion.copy(eject.seatQuat);
      }

      pilotGroup.visible = true;
      pilotGroup.position.copy(eject.pilotPos);
      pilotGroup.rotation.set(eject.pilotPitchRad, -eject.pilotYawRad, -eject.pilotRollRad, 'YXZ');

      pilotBody.visible = !pilotInHelmetCam;
      pilotSeat.visible = eject.phase === 'canopy' || eject.phase === 'rocket';
      if (rocketFlame) {
        rocketFlame.visible = eject.phase === 'rocket';
        const flicker = 0.85 + 0.25 * Math.sin(elapsed * 90);
        rocketFlame.scale.set(1, flicker, 1);
      }

      const showChute = eject.phase === 'chute';
      chuteGroup.visible = showChute;
      if (showChute) {
        const s = 0.35 + 0.65 * eject.chuteDeployFrac;
        chuteGroup.scale.set(s, s, 0.25 + 0.75 * eject.chuteDeployFrac);
      }
    },
  };
}

export function createWorld(canvas: HTMLCanvasElement): WorldView {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'default' });
  let viewportW = Math.max(1, window.innerWidth);
  let viewportH = Math.max(1, window.innerHeight);
  let activeQuality: GraphicsQuality = DEFAULT_GRAPHICS_QUALITY;
  const initCfg = getQualityRenderConfig(activeQuality, window.devicePixelRatio || 1);

  renderer.setPixelRatio(initCfg.pixelRatio);
  renderer.setSize(viewportW, viewportH);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = initCfg.shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const fog = new THREE.FogExp2(0x9ac8e4, 0.00024);
  scene.fog = fog;

  const baseFov = 65;
  const camera = new THREE.PerspectiveCamera(baseFov, viewportW / viewportH, 0.85, 6200);

  // Shared atmosphere/heightfield/wetness uniform bundle driving terrain, ocean, clouds, forests & world haze
  const atmo = createWorldAtmosphereUniforms();
  const patchedWorldMats = new WeakSet<THREE.Material>();
  const patchedAircraftMats = new WeakSet<THREE.Material>();

  // Direct WebGL2 depth-resolved Advanced pipeline (no duplicate 4x MSAA EffectComposer buffer).
  interface AdvancedPipeline {
    bufW: number;
    bufH: number;
    sceneTarget: THREE.WebGLRenderTarget;
    depthTexture: THREE.DepthTexture;
    compositeTarget: THREE.WebGLRenderTarget;
    aoShaftsTarget: THREE.WebGLRenderTarget;
    aoShaftsBlurTarget: THREE.WebGLRenderTarget;
    depthFxMat: THREE.ShaderMaterial;
    depthFxBlurMat: THREE.ShaderMaterial;
    aoCompositeMat: THREE.ShaderMaterial;
    bloomPass: UnrealBloomPass;
    atmosphericMat: THREE.ShaderMaterial;
    fsQuad: FullScreenQuad;
    sky: Sky;
    pmremGenerator: THREE.PMREMGenerator;
    pmremScene: THREE.Scene;
    pmremSky: Sky;
    pmremGroundMat: THREE.MeshBasicMaterial;
    dynamicEnvRT: THREE.WebGLRenderTarget | null;
    lastEnvPhase: number;
    lastEnvStorm: number;
    lastEnvBucket: StaticTimeOfDay | '';
    lastEnvRefreshMs: number;
  }
  let adv: AdvancedPipeline | null = null;

  function allocateSceneTarget(
    bufW: number,
    bufH: number,
  ): {
    depthTexture: THREE.DepthTexture;
    sceneTarget: THREE.WebGLRenderTarget;
  } {
    const depthTexture = new THREE.DepthTexture(bufW, bufH, THREE.UnsignedIntType, THREE.DepthFormat);
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;
    const sceneTarget = new THREE.WebGLRenderTarget(bufW, bufH, {
      type: THREE.HalfFloatType,
      samples: 4,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture,
      resolveDepthBuffer: true,
      storeMultisampledDepthBuffer: true,
    });
    return { depthTexture, sceneTarget };
  }

  function resizeAdvancedTargets(pipeline: AdvancedPipeline, pr: number): void {
    const bufW = Math.max(1, Math.round(viewportW * pr));
    const bufH = Math.max(1, Math.round(viewportH * pr));
    const halfW = Math.max(1, Math.round(viewportW * 0.5));
    const halfH = Math.max(1, Math.round(viewportH * 0.5));
    if (pipeline.bufW !== bufW || pipeline.bufH !== bufH) {
      pipeline.sceneTarget.dispose();
      const next = allocateSceneTarget(bufW, bufH);
      pipeline.depthTexture = next.depthTexture;
      pipeline.sceneTarget = next.sceneTarget;
      pipeline.compositeTarget.setSize(bufW, bufH);
      pipeline.bufW = bufW;
      pipeline.bufH = bufH;
    }
    pipeline.aoShaftsTarget.setSize(halfW, halfH);
    pipeline.aoShaftsBlurTarget.setSize(halfW, halfH);
    (pipeline.depthFxMat.uniforms.uTexelSize.value as THREE.Vector2).set(1 / halfW, 1 / halfH);
    (pipeline.depthFxBlurMat.uniforms.uTexelSize.value as THREE.Vector2).set(1 / halfW, 1 / halfH);
    pipeline.bloomPass.setSize(viewportW, viewportH);
  }

  function patchWorldMaterialsForAdvanced(root: THREE.Object3D = scene): void {
    const skip = new Set<THREE.Object3D>([
      terrain.mesh,
      scatter.group,
      ocean,
      clouds.group,
      alpineWater.group,
      nightSky.group,
      simpleSky.mesh,
      ...aircraftModelValues.map((m) => m.root),
      ...cockpitValues.map((c) => c.group),
    ]);
    const walk = (obj: THREE.Object3D): void => {
      if (skip.has(obj)) return;
      const mesh = obj as { material?: THREE.Material | THREE.Material[] };
      const rawMat = mesh.material;
      if (rawMat) {
        const list = Array.isArray(rawMat) ? rawMat : [rawMat];
        for (const m of list) {
          if (m instanceof THREE.MeshStandardMaterial && !m.transparent && !patchedWorldMats.has(m)) {
            patchedWorldMats.add(m);
            const patchMode = m.name === 'city-building' ? 'building' : m.name === 'wet-surface' ? 'wet' : 'default';
            const cacheKey =
              patchMode === 'building' ? 'world-building-v2' : patchMode === 'wet' ? 'world-wet-v2' : 'world-adv-v2';
            applyWorldMaterialPatch(m, atmo, cacheKey, patchMode);
            m.needsUpdate = true;
          }
        }
      }
      const children = (obj as unknown as { children?: THREE.Object3D[] }).children;
      if (children) {
        for (let i = 0; i < children.length; i++) walk(children[i]);
      }
    };
    walk(root);
    if (root !== scene) return;
    const cockpitSet = new Set<THREE.Object3D>(cockpitValues.map((c) => c.group));
    const walkAircraft = (obj: THREE.Object3D): void => {
      if (cockpitSet.has(obj)) return;
      const mesh = obj as { material?: THREE.Material | THREE.Material[] };
      const rawMat = mesh.material;
      if (rawMat) {
        const list = Array.isArray(rawMat) ? rawMat : [rawMat];
        for (const m of list) {
          if (m instanceof THREE.MeshStandardMaterial && !m.transparent && !patchedAircraftMats.has(m)) {
            patchedAircraftMats.add(m);
            applyAircraftMaterialPatch(m, atmo, 'aircraft-adv-v1');
            m.needsUpdate = true;
          }
        }
      }
      const children = (obj as unknown as { children?: THREE.Object3D[] }).children;
      if (children) {
        for (let i = 0; i < children.length; i++) walkAircraft(children[i]);
      }
    };
    for (const ac of aircraftModelValues) walkAircraft(ac.root);
  }

  function ensureAdvancedPipeline(): AdvancedPipeline {
    if (adv) return adv;
    const pr = getQualityRenderConfig('advanced', window.devicePixelRatio || 1).pixelRatio;
    const bufW = Math.max(1, Math.round(viewportW * pr));
    const bufH = Math.max(1, Math.round(viewportH * pr));
    const halfW = Math.max(1, Math.round(viewportW * 0.5));
    const halfH = Math.max(1, Math.round(viewportH * 0.5));

    const { depthTexture, sceneTarget } = allocateSceneTarget(bufW, bufH);
    const compositeTarget = new THREE.WebGLRenderTarget(bufW, bufH, {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      stencilBuffer: false,
    });
    const aoShaftsTarget = new THREE.WebGLRenderTarget(halfW, halfH, { depthBuffer: false, stencilBuffer: false });
    aoShaftsTarget.texture.minFilter = THREE.LinearFilter;
    aoShaftsTarget.texture.magFilter = THREE.LinearFilter;
    const aoShaftsBlurTarget = new THREE.WebGLRenderTarget(halfW, halfH, { depthBuffer: false, stencilBuffer: false });
    aoShaftsBlurTarget.texture.minFilter = THREE.LinearFilter;
    aoShaftsBlurTarget.texture.magFilter = THREE.LinearFilter;

    const depthFxMat = createDepthFxShaderMaterial();
    (depthFxMat.uniforms.uTexelSize.value as THREE.Vector2).set(1 / halfW, 1 / halfH);
    const depthFxBlurMat = createDepthFxBlurMaterial();
    (depthFxBlurMat.uniforms.uTexelSize.value as THREE.Vector2).set(1 / halfW, 1 / halfH);
    const aoCompositeMat = createSceneAoCompositeMaterial();
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(viewportW, viewportH), 0.15, 0.34, 1.65);
    bloomPass.renderToScreen = false;
    bloomPass.setSize(viewportW, viewportH);
    const atmosphericMat = createAtmosphericPostMaterial();
    const fsQuad = new FullScreenQuad(null);

    const sky = new Sky();
    applyBoundedSkyRadiance(sky);
    sky.scale.setScalar(4600);
    sky.frustumCulled = false;
    sky.visible = false;
    scene.add(sky);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const pmremScene = new THREE.Scene();
    const pmremSky = new Sky();
    applyBoundedSkyRadiance(pmremSky);
    pmremSky.scale.setScalar(50);
    pmremScene.add(pmremSky);

    const pmremGroundMat = new THREE.MeshBasicMaterial({ color: 0x284b52, side: THREE.BackSide });
    const pmremGround = new THREE.Mesh(
      new THREE.SphereGeometry(46, 16, 8, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5),
      pmremGroundMat,
    );
    pmremScene.add(pmremGround);

    adv = {
      bufW,
      bufH,
      sceneTarget,
      depthTexture,
      compositeTarget,
      aoShaftsTarget,
      aoShaftsBlurTarget,
      depthFxMat,
      depthFxBlurMat,
      aoCompositeMat,
      bloomPass,
      atmosphericMat,
      fsQuad,
      sky,
      pmremGenerator,
      pmremScene,
      pmremSky,
      pmremGroundMat,
      dynamicEnvRT: null,
      lastEnvPhase: -10,
      lastEnvStorm: -1,
      lastEnvBucket: '',
      lastEnvRefreshMs: -Infinity,
    };
    patchWorldMaterialsForAdvanced();
    return adv;
  }

  function refreshAdaptiveEnvIBL(
    pipeline: AdvancedPipeline,
    bucket: StaticTimeOfDay,
    stormMood: number,
    nowMs: number,
    force = false,
  ): void {
    if (contextLost) return;
    const phaseDiff = Math.abs(lastSolarPhase - pipeline.lastEnvPhase);
    const stormDiff = Math.abs(stormMood - pipeline.lastEnvStorm);
    const needRefresh =
      force ||
      !pipeline.dynamicEnvRT ||
      bucket !== pipeline.lastEnvBucket ||
      ((phaseDiff > 0.025 || stormDiff > 0.16) && nowMs - pipeline.lastEnvRefreshMs > 1200);
    if (!needRefresh) return;
    const p = activeSolarPreset;
    configureSkyUniforms(pipeline.pmremSky, p, 0);
    const u = pipeline.pmremSky.material.uniforms;
    (u.turbidity.value as number) = p.turbidity + stormMood * 6.0;
    (u.rayleigh.value as number) = p.rayleigh * (1 - stormMood * 0.45);
    (u.cloudCoverage.value as number) = clamp(p.cloudCoverage + stormMood * 0.42, 0, 0.95);
    const groundCol = _blendA.setHex(PMREM_GROUND_COLORS[bucket]).multiplyScalar(1 - stormMood * 0.35);
    pipeline.pmremGroundMat.color.copy(groundCol);
    const nextEnv = pipeline.pmremGenerator.fromScene(pipeline.pmremScene, 0.04, 0.1, 100);
    pipeline.dynamicEnvRT?.dispose();
    pipeline.dynamicEnvRT = nextEnv;
    scene.environment = nextEnv.texture;
    pipeline.lastEnvPhase = lastSolarPhase;
    pipeline.lastEnvStorm = stormMood;
    pipeline.lastEnvBucket = bucket;
    pipeline.lastEnvRefreshMs = nowMs;
  }

  function disposeAdvancedPipeline(): void {
    if (!adv) return;
    scene.environment = null;
    scene.environmentIntensity = 0;
    scene.remove(adv.sky);
    disposeObjectTree(adv.sky);
    disposeObjectTree(adv.pmremScene);
    adv.pmremGenerator.dispose();
    adv.dynamicEnvRT?.dispose();
    adv.sceneTarget.dispose();
    adv.compositeTarget.dispose();
    adv.aoShaftsTarget.dispose();
    adv.aoShaftsBlurTarget.dispose();
    adv.depthFxMat.dispose();
    adv.depthFxBlurMat.dispose();
    adv.aoCompositeMat.dispose();
    adv.bloomPass.dispose();
    // Three.js 0.187.0 UnrealBloomPass.dispose() omits materialHighPassFilter
    (adv.bloomPass as { materialHighPassFilter?: THREE.Material }).materialHighPassFilter?.dispose();
    adv.atmosphericMat.dispose();
    adv.fsQuad.dispose();
    adv = null;
  }

  const maxAniso = renderer.capabilities?.getMaxAnisotropy?.() ?? 4;
  let textures: ReturnType<typeof createProceduralTextures>;
  try {
    textures = createProceduralTextures(maxAniso);
  } catch (err) {
    renderer.dispose();
    throw err;
  }

  const simpleSky = createSimpleSkyDome();
  scene.add(simpleSky.mesh);

  const nightSky = createNightSkyExtras(textures.glowHalo);
  scene.add(nightSky.group);

  const hemi = new THREE.HemisphereLight(0, 0, 1);
  scene.add(hemi);

  let activeShadowExtent: number = SHADOW_EXTENT_TIERS[0];
  const sun = new THREE.DirectionalLight(0, 1);
  sun.castShadow = initCfg.shadows;
  sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
  sun.shadow.camera.left = -activeShadowExtent;
  sun.shadow.camera.right = activeShadowExtent;
  sun.shadow.camera.top = activeShadowExtent;
  sun.shadow.camera.bottom = -activeShadowExtent;
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 1600;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.045;
  sun.shadow.radius = 2.2;
  scene.add(sun, sun.target);

  const terrain = createTerrainUpdater(textures.terrainDetail, atmo);
  scene.add(terrain.mesh);
  atmo.uHeightTex.value = terrain.heightTexture;

  const oceanCtrl = createOceanShader(atmo);
  const simpleOceanMat = new THREE.MeshLambertMaterial({ color: 0x0e5a7f });
  const simpleOceanGeo = new THREE.PlaneGeometry(WORLD_SIZE * 2.5, WORLD_SIZE * 2.5);
  simpleOceanGeo.rotateX(-Math.PI / 2);
  const advOceanGeo = createOceanRadialGeometry(WORLD_SIZE * 1.5);
  const ocean = new THREE.Mesh(simpleOceanGeo, simpleOceanMat);
  scene.add(ocean);

  const scatter = createGroundScatter(atmo);
  scatter.setTerrainAnchor(terrain.getAnchorX(), terrain.getAnchorZ());
  scene.add(scatter.group);

  const alpineWater = createAlpineWaterFeatures(atmo);
  scene.add(alpineWater.group);

  const towerWindowMat = new THREE.MeshStandardMaterial({
    color: 0x1e3a5f,
    emissive: 0xffd27d,
    emissiveIntensity: 0.15,
    roughness: 0.15,
    metalness: 0.6,
  });
  const edgeLightMaterials = {
    white: new THREE.MeshBasicMaterial({ color: 0xfff3c4 }),
    green: new THREE.MeshBasicMaterial({ color: 0x22c55e }),
    red: new THREE.MeshBasicMaterial({ color: 0xef4444 }),
  };
  const haloMaterials = {
    white: makeHaloPointsMat(textures.glowHalo, 0xffe4b5, 0.16, 4.4),
    green: makeHaloPointsMat(textures.glowHalo, 0x22c55e, 0.16, 4.6),
    red: makeHaloPointsMat(textures.glowHalo, 0xef4444, 0.16, 4.6),
  };

  const airfieldVisuals: AirfieldVisual[] = [];
  const airfieldGroups: THREE.Group[] = [];
  for (const af of AIRFIELDS) {
    const { group, visual } = createAirfieldGroup(af, textures, towerWindowMat, edgeLightMaterials, haloMaterials);
    scene.add(group);
    airfieldGroups.push(group);
    airfieldVisuals.push(visual);
  }
  const syncAirfieldVisibility = (ax: number, az: number): void => {
    for (let i = 0; i < AIRFIELDS.length; i++) {
      const af = AIRFIELDS[i];
      airfieldGroups[i].visible = Math.abs(af.cx - ax) < 2180 && Math.abs(af.cz - az) < 2180;
    }
  };
  syncAirfieldVisibility(0, 0);

  const sharedCraftGeos = createSharedCraftGeometries();
  const airportVisuals = createAirportVisuals(scene, textures, towerWindowMat, sharedCraftGeos);
  const clouds = createClouds(textures.cloudPuff, atmo);
  scene.add(clouds.group);

  const navMats = createNavLightMaterials(3.5);
  const sidewinderGeos = createSidewinderGeometries();
  const cockpits: Record<AircraftVisual['cockpitKind'], CockpitInterior> = {
    prop: createPropCockpit(textures.aircraftPanelNormal),
    jet: createJetCockpit(textures.aircraftPanelNormal),
    vtol: createVtolCockpit(textures.aircraftPanelNormal),
  };
  for (const c of Object.values(cockpits)) c.group.visible = false;
  const cockpitValues = Object.values(cockpits);

  const aircraftModels: Record<AircraftId, AircraftVisual> = {
    prop: createHighWingPropModel(textures, navMats, PROP_MODEL_SPEC),
    float: createHighWingPropModel(textures, navMats, FLOAT_MODEL_SPEC),
    jet: createJetModel(textures, navMats, sidewinderGeos),
    hornet: createHornetModel(textures, navMats, sidewinderGeos),
    vtol: createVtolModel(textures, navMats, sidewinderGeos),
    blackbird: createBlackbirdModel(textures, navMats),
  };
  const aircraftModelValues = Object.values(aircraftModels);
  const attachSharedCockpit = (visual: AircraftVisual): CockpitInterior => {
    const c = cockpits[visual.cockpitKind];
    c.group.position.set(visual.cockpitOffset[0], visual.cockpitOffset[1], visual.cockpitOffset[2]);
    if (c.group.parent !== visual.root) visual.root.add(c.group);
    return c;
  };
  let activeCockpit = attachSharedCockpit(aircraftModels.prop);
  aircraftModels.float.root.visible = false;
  aircraftModels.jet.root.visible = false;
  aircraftModels.hornet.root.visible = false;
  aircraftModels.vtol.root.visible = false;
  aircraftModels.blackbird.root.visible = false;
  scene.add(
    aircraftModels.prop.root,
    aircraftModels.float.root,
    aircraftModels.jet.root,
    aircraftModels.hornet.root,
    aircraftModels.vtol.root,
    aircraftModels.blackbird.root,
  );

  // Single shared afterburner PointLight & landing SpotLight keep shader light counts constant
  // across all 6 aircraft and locked hangar showcase (zero WebGL shader recompiles).
  const burnerLight = new THREE.PointLight(0xff7a1a, 0, 34, 1.6);
  burnerLight.visible = false;
  scene.add(burnerLight);
  const burnerLightPosTmp = new THREE.Vector3();

  const landingSpotLight = new THREE.SpotLight(0xfffbeb, 0, 260, Math.PI / 7, 0.45, 1.1);
  landingSpotLight.visible = false;
  const landingSpotTarget = new THREE.Object3D();
  landingSpotLight.target = landingSpotTarget;
  scene.add(landingSpotLight, landingSpotTarget);
  const landingLightTmp = new THREE.Vector3();

  const onLazySlotCreated = (slotRoot: THREE.Object3D): void => {
    if (activeQuality === 'advanced') patchWorldMaterialsForAdvanced(slotRoot);
  };
  const effects = createEffectsManager(scene, textures, sidewinderGeos, atmo, onLazySlotCreated);
  const ambientVisuals = createAmbientVisuals(scene, textures, sharedCraftGeos, onLazySlotCreated);
  const carrierVisuals = createCarrierVisuals(scene, textures, atmo);
  const refuelVisuals = createRefuelVisuals(scene, textures);
  const ejectionVisuals = createEjectionVisuals(scene);
  const landmarkVisuals = createLandmarkVisuals(scene, textures.glowHalo);
  const civilizationVisuals = createCivilizationVisuals(scene, textures.glowHalo);
  const worldLifeVisuals = createWorldLifeVisuals(scene);
  const initAnchorX = terrain.getAnchorX();
  const initAnchorZ = terrain.getAnchorZ();
  alpineWater.setTerrainAnchor(initAnchorX, initAnchorZ);
  airportVisuals.setTerrainAnchor(initAnchorX, initAnchorZ);
  landmarkVisuals.setTerrainAnchor(initAnchorX, initAnchorZ);
  landmarkVisuals.setSimpleMode(true);
  civilizationVisuals.setTerrainAnchor(initAnchorX, initAnchorZ);
  civilizationVisuals.setSimpleMode(true);

  // Ghost Racer wireframe silhouette & 3D speed-colored flight path ribbon
  const ghostMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    wireframe: true,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });
  const ghostProp = new THREE.Group();
  addBox(ghostProp, 1.0, 0.9, 5.2, ghostMat, 0, 0.05, 0.4);
  addBox(ghostProp, 10.4, 0.14, 1.35, ghostMat, 0, 0.68, -0.25);
  addBox(ghostProp, 3.2, 0.1, 0.6, ghostMat, 0, 0.16, 2.8);
  addBox(ghostProp, 0.1, 1.2, 0.8, ghostMat, 0, 0.68, 2.8);
  ghostProp.visible = false;

  const ghostJet = new THREE.Group();
  addBox(ghostJet, 1.3, 0.95, 11.4, ghostMat, 0, -0.02, -0.4);
  addBox(ghostJet, 9.8, 0.12, 2.8, ghostMat, 0, -0.02, 1.2);
  addBox(ghostJet, 5.6, 0.1, 1.4, ghostMat, 0, 0.02, 4.6);
  addBox(ghostJet, 0.12, 2.4, 1.6, ghostMat, 0, 1.35, 4.4);
  ghostJet.visible = false;
  scene.add(ghostProp, ghostJet);

  const ghostRoutePositions = new Float32Array((GHOST_MAX_SAMPLES + 2) * 3);
  const ghostRouteGeo = new THREE.BufferGeometry();
  const ghostRouteAttr = new THREE.BufferAttribute(ghostRoutePositions, 3);
  ghostRouteGeo.setAttribute('position', ghostRouteAttr);
  ghostRouteGeo.setDrawRange(0, 0);
  const ghostRouteMat = new THREE.LineBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });
  const ghostRouteLine = new THREE.Line(ghostRouteGeo, ghostRouteMat);
  ghostRouteLine.frustumCulled = false;
  ghostRouteLine.visible = false;
  scene.add(ghostRouteLine);

  const trailPositions = new Float32Array(TRAIL_MAX_POINTS * 3);
  const trailColors = new Float32Array(TRAIL_MAX_POINTS * 3);
  const trailGeo = new THREE.BufferGeometry();
  const trailPosAttr = new THREE.BufferAttribute(trailPositions, 3);
  const trailColAttr = new THREE.BufferAttribute(trailColors, 3);
  trailGeo.setAttribute('position', trailPosAttr);
  trailGeo.setAttribute('color', trailColAttr);
  trailGeo.setDrawRange(0, 0);
  const trailMat = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
  });
  const trailLine = new THREE.Line(trailGeo, trailMat);
  trailLine.frustumCulled = false;
  trailLine.visible = false;
  scene.add(trailLine);
  let loadedGhostTrackRef: GhostTrack | null = null;
  let loadedGhostCount = 0;

  // Localized Thunderstorm Cell visuals: dark anvil cloud, translucent rain shaft, jagged lightning, 3D rain streaks
  const stormGroup = new THREE.Group();
  stormGroup.visible = false;
  scene.add(stormGroup);

  const stormCloudMat = new THREE.SpriteMaterial({
    map: textures.cloudPuff,
    color: 0x2a3647,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    fog: true,
  });
  const stormAnvilMat = new THREE.SpriteMaterial({
    map: textures.cloudPuff,
    color: 0x475569,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    fog: true,
  });
  const advStormCloudMat = createStormCloudMaterial(textures.cloudPuff, atmo);
  const advStormPlaneGeo = new THREE.PlaneGeometry(1, 1);
  const stormSimpleGroup = new THREE.Group();
  const stormAdvGroup = new THREE.Group();
  stormAdvGroup.visible = false;
  for (let i = 0; i < 14; i++) {
    const ang = (i / 14) * Math.PI * 2;
    const rad = i < 8 ? 240 : 420;
    const px = Math.cos(ang) * rad;
    const py = i >= 8 ? 165 : 40 + (i % 3) * 35;
    const pz = Math.sin(ang) * rad;
    const sx = i >= 8 ? 640 : 480;
    const sy = i >= 8 ? 220 : 180;
    const sp = new THREE.Sprite(i >= 8 ? stormAnvilMat : stormCloudMat);
    sp.position.set(px, py, pz);
    sp.scale.set(sx, sy, 1);
    stormSimpleGroup.add(sp);
    const ap = new THREE.Mesh(advStormPlaneGeo, advStormCloudMat);
    ap.position.set(px, py, pz);
    ap.scale.set(sx * 1.15, sy * 1.15, 1);
    ap.layers.set(1);
    ap.renderOrder = 2;
    stormAdvGroup.add(ap);
  }
  const coreCloud = new THREE.Sprite(stormCloudMat);
  coreCloud.position.set(0, 70, 0);
  coreCloud.scale.set(620, 260, 1);
  stormSimpleGroup.add(coreCloud);
  const advCoreCloud = new THREE.Mesh(advStormPlaneGeo, advStormCloudMat);
  advCoreCloud.position.set(0, 70, 0);
  advCoreCloud.scale.set(700, 300, 1);
  advCoreCloud.layers.set(1);
  advCoreCloud.renderOrder = 2;
  stormAdvGroup.add(advCoreCloud);
  stormGroup.add(stormSimpleGroup, stormAdvGroup);

  const rainShaftMat = new THREE.MeshBasicMaterial({
    color: 0x475569,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const advRainVirgaMat = createRainVirgaMaterial(atmo);
  const rainShaftGeo = new THREE.CylinderGeometry(340, 560, 320, 18, 1, true);
  const rainShaft = new THREE.Mesh(rainShaftGeo, rainShaftMat);
  rainShaft.position.set(0, -135, 0);
  stormGroup.add(rainShaft);

  const BOLT_SEGS = 12;
  const BOLT_BRANCH_SEGS = 5;
  const boltPositions = new Float32Array((BOLT_SEGS + BOLT_BRANCH_SEGS * 2) * 6);
  const boltGeo = new THREE.BufferGeometry();
  const boltPosAttr = new THREE.BufferAttribute(boltPositions, 3);
  boltGeo.setAttribute('position', boltPosAttr);
  const boltMat = new THREE.LineBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  boltMat.color.setRGB(4.5, 5.5, 7.2);
  const boltLine = new THREE.LineSegments(boltGeo, boltMat);
  boltLine.frustumCulled = false;
  boltLine.visible = false;
  scene.add(boltLine);
  let lastBoltSeed = -1;

  const MAX_RAIN_STREAKS = 160;
  const rainPositions = new Float32Array(MAX_RAIN_STREAKS * 6);
  const rainGeo = new THREE.BufferGeometry();
  const rainPosAttr = new THREE.BufferAttribute(rainPositions, 3);
  rainGeo.setAttribute('position', rainPosAttr);
  rainGeo.setDrawRange(0, 0);
  const rainMat = new THREE.LineBasicMaterial({
    color: 0xcbd5e1,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.frustumCulled = false;
  rainLines.visible = false;
  scene.add(rainLines);
  const rainRand = createRng(5150);
  const rainSeeds = Array.from({ length: MAX_RAIN_STREAKS }, () => ({
    rx: rainRand(),
    ry: rainRand(),
    rz: rainRand(),
  }));

  const shadowMat = new THREE.MeshBasicMaterial({
    color: 0x0f172a,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });
  const shadowDisc = new THREE.Mesh(new THREE.CircleGeometry(1, 18), shadowMat);
  shadowDisc.rotation.x = -Math.PI / 2;
  scene.add(shadowDisc);

  // Mt. Pyre Caldera thermal glow halo illuminating smoke column & crater at dusk/night
  const pyreGlowMat = makeHaloMat(textures.glowHalo, 0xff5a1f, 0.35, true);
  pyreGlowMat.color.setRGB(3.6, 1.15, 0.25);
  const pyreGlowHalo = new THREE.Sprite(pyreGlowMat);
  pyreGlowHalo.position.set(MT_PYRE_POS.x, 228, MT_PYRE_POS.z);
  pyreGlowHalo.scale.setScalar(380);
  scene.add(pyreGlowHalo);

  // Mission 3D checkpoint gate rings (active + next preview)
  const gateGeo = new THREE.TorusGeometry(1, 0.04, 10, 32);
  const activeGateMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  const nextGateMat = new THREE.MeshBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
  });
  const activeGateRing = new THREE.Mesh(gateGeo, activeGateMat);
  const nextGateRing = new THREE.Mesh(gateGeo, nextGateMat);
  activeGateRing.visible = false;
  nextGateRing.visible = false;
  scene.add(activeGateRing, nextGateRing);

  const desiredCamPos = new THREE.Vector3();
  const desiredLookAt = new THREE.Vector3();
  const currentLookAt = new THREE.Vector3();
  const towerPosVec = new THREE.Vector3();
  const terrainFocusVec = new THREE.Vector3();
  const chaseOffset = new THREE.Vector3();
  const lookOffset = new THREE.Vector3();
  const upVec = new THREE.Vector3();
  const worldUpVec = new THREE.Vector3(0, 1, 0);
  const lightRightVec = new THREE.Vector3();
  const lightUpVec = new THREE.Vector3();
  const lightDirVec = new THREE.Vector3(0.52, 0.72, 0.38).normalize();
  const skySunVec = new THREE.Vector3();
  const projVec = new THREE.Vector3();
  const sunWorldPosVec = new THREE.Vector3();
  const heatNozzleStart = new THREE.Vector3();
  const heatNozzleEnd = new THREE.Vector3();
  const heatNozzleDir = new THREE.Vector3();
  const camFwdVec = new THREE.Vector3();
  const shadowFocusVec = new THREE.Vector3();
  const lightningFogColor = new THREE.Color(0xcbd5e1);
  const skyZenithCol = new THREE.Color();
  const skyHorizonCol = new THREE.Color();
  const skyNadirCol = new THREE.Color();
  const spaceZenithCol = new THREE.Color(0x020612);
  const spaceHorizonCol = new THREE.Color(0x132b54);
  const stormZenithCol = new THREE.Color(0x1e293b);
  const stormHorizonCol = new THREE.Color(0x475569);
  const stormNadirCol = new THREE.Color(0x17202e);
  const cameraLook = createCameraLookState();
  const listeners = new AbortController();

  const SIMPLE_SKY_COLORS: Record<
    StaticTimeOfDay,
    {
      zenith: number;
      horizon: number;
      nadir: number;
      ocean: number;
      exposure: number;
      hemiIntensity: number;
      sunIntensity: number;
    }
  > = {
    day: {
      zenith: 0x1e60b5,
      horizon: 0x89bee5,
      nadir: 0x36526a,
      ocean: 0x0d5078,
      exposure: 0.9,
      hemiIntensity: 0.66,
      sunIntensity: 1.45,
    },
    sunset: {
      zenith: 0x323b66,
      horizon: 0xd87a4a,
      nadir: 0x3b2a30,
      ocean: 0x1b405a,
      exposure: 1.04,
      hemiIntensity: 0.68,
      sunIntensity: 1.5,
    },
    night: {
      zenith: 0x040914,
      horizon: 0x0f1c34,
      nadir: 0x050a14,
      ocean: 0x07182c,
      exposure: 1.15,
      hemiIntensity: 0.64,
      sunIntensity: 0.65,
    },
  };
  const PMREM_GROUND_COLORS: Record<StaticTimeOfDay, number> = {
    day: 0x284b52,
    sunset: 0x362c38,
    night: 0x08111e,
  };

  let initializedCam = false;
  let activeTod: TimeOfDay = 'day';
  let activeSolarBucket: StaticTimeOfDay = 'day';
  let activeDuskNightFrac = 0;
  let lastSolarBucketQuant = -1;
  let lastSolarPhase = 0;
  const activeSolarPreset: TimePreset = {
    ...TIME_PRESETS.day,
    skySunDir: [...TIME_PRESETS.day.skySunDir],
    lightDir: [...TIME_PRESETS.day.lightDir],
  };
  const activeSimpleSpec = { ...SIMPLE_SKY_COLORS.day };
  let activeAircraftId: AircraftId = 'prop';
  let activeCamMode: CameraMode = 'chase';
  let activePointerId: number | null = null;
  let isDragging = false;
  let chaseZoomDirty = false;
  let contextLost = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let elapsedVisualTime = 0;
  let cockpitRainPhase = 0;
  let cloudDriftX = 0;
  let cloudDriftZ = 0;
  let surfaceWetness = 0;
  let lastSkyQuant = -1;
  let wasEmergencyLights = false;
  let wasInAircraftCockpit = false;
  let wasShowcaseMode = false;
  let showcaseYaw = SHOWCASE_DEFAULT_YAW;

  function configureSkyUniforms(targetSky: Sky, p: TimePreset, showDisc: number): void {
    const u = targetSky.material.uniforms;
    (u.turbidity.value as number) = p.turbidity;
    (u.rayleigh.value as number) = p.rayleigh;
    (u.mieCoefficient.value as number) = p.mieCoefficient;
    (u.mieDirectionalG.value as number) = p.mieDirectionalG;
    (u.cloudCoverage.value as number) = p.cloudCoverage;
    (u.cloudDensity.value as number) = p.cloudDensity;
    (u.cloudElevation.value as number) = 0.52;
    (u.showSunDisc.value as number) = showDisc;
    skySunVec.set(...p.skySunDir).normalize();
    (u.sunPosition.value as THREE.Vector3).copy(skySunVec);
  }

  function syncSolarState(tod: TimeOfDay, solarPhase: number): StaticTimeOfDay {
    if (tod !== 'live') {
      const p = TIME_PRESETS[tod];
      const s = SIMPLE_SKY_COLORS[tod];
      const { skySunDir, lightDir } = activeSolarPreset;
      Object.assign(activeSolarPreset, p);
      activeSolarPreset.skySunDir = skySunDir;
      activeSolarPreset.lightDir = lightDir;
      for (let i = 0; i < 3; i++) {
        skySunDir[i] = p.skySunDir[i];
        lightDir[i] = p.lightDir[i];
      }
      Object.assign(activeSimpleSpec, s);
      activeDuskNightFrac = tod === 'night' ? 1 : tod === 'sunset' ? 0.65 : 0;
      activeSolarBucket = tod;
      return tod;
    }
    const span = resolveSolarSpan(solarPhase);
    const pa = TIME_PRESETS[span.a];
    const pb = TIME_PRESETS[span.b];
    const sa = SIMPLE_SKY_COLORS[span.a];
    const sb = SIMPLE_SKY_COLORS[span.b];
    const t = span.t;
    for (let i = 0; i < 3; i++) {
      activeSolarPreset.skySunDir[i] = lerp(pa.skySunDir[i], pb.skySunDir[i], t);
      activeSolarPreset.lightDir[i] = lerp(pa.lightDir[i], pb.lightDir[i], t);
    }
    activeSolarPreset.exposure = lerp(pa.exposure, pb.exposure, t);
    activeSolarPreset.turbidity = lerp(pa.turbidity, pb.turbidity, t);
    activeSolarPreset.rayleigh = lerp(pa.rayleigh, pb.rayleigh, t);
    activeSolarPreset.mieCoefficient = lerp(pa.mieCoefficient, pb.mieCoefficient, t);
    activeSolarPreset.mieDirectionalG = lerp(pa.mieDirectionalG, pb.mieDirectionalG, t);
    activeSolarPreset.cloudCoverage = lerp(pa.cloudCoverage, pb.cloudCoverage, t);
    activeSolarPreset.cloudDensity = lerp(pa.cloudDensity, pb.cloudDensity, t);
    activeSolarPreset.showSunDisc = lerp(pa.showSunDisc, pb.showSunDisc, t);
    activeSolarPreset.fog = blendColorHex(pa.fog, pb.fog, t);
    activeSolarPreset.fogDensity = lerp(pa.fogDensity, pb.fogDensity, t);
    activeSolarPreset.hemiSky = blendColorHex(pa.hemiSky, pb.hemiSky, t);
    activeSolarPreset.hemiGround = blendColorHex(pa.hemiGround, pb.hemiGround, t);
    activeSolarPreset.hemiIntensity = lerp(pa.hemiIntensity, pb.hemiIntensity, t);
    activeSolarPreset.sunColor = blendColorHex(pa.sunColor, pb.sunColor, t);
    activeSolarPreset.sunIntensity = lerp(pa.sunIntensity, pb.sunIntensity, t);
    activeSolarPreset.envIntensity = lerp(pa.envIntensity, pb.envIntensity, t);
    activeSolarPreset.oceanDeep = blendColorHex(pa.oceanDeep, pb.oceanDeep, t);
    activeSolarPreset.oceanShallow = blendColorHex(pa.oceanShallow, pb.oceanShallow, t);
    activeSolarPreset.oceanSky = blendColorHex(pa.oceanSky, pb.oceanSky, t);
    activeSolarPreset.oceanHorizon = blendColorHex(pa.oceanHorizon, pb.oceanHorizon, t);
    activeSolarPreset.antiSunHorizon = blendColorHex(pa.antiSunHorizon, pb.antiSunHorizon, t);
    activeSolarPreset.oceanGlitter = lerp(pa.oceanGlitter, pb.oceanGlitter, t);
    activeSolarPreset.cloudTop = blendColorHex(pa.cloudTop, pb.cloudTop, t);
    activeSolarPreset.cloudMid = blendColorHex(pa.cloudMid, pb.cloudMid, t);
    activeSolarPreset.cloudBase = blendColorHex(pa.cloudBase, pb.cloudBase, t);
    activeSolarPreset.cloudOpacity = lerp(pa.cloudOpacity, pb.cloudOpacity, t);
    activeSolarPreset.landingLight = lerp(pa.landingLight, pb.landingLight, t);
    activeSolarPreset.windowGlow = lerp(pa.windowGlow, pb.windowGlow, t);
    activeSolarPreset.runwayGlowBoost = lerp(pa.runwayGlowBoost, pb.runwayGlowBoost, t);
    activeSolarPreset.haloOpacity = lerp(pa.haloOpacity, pb.haloOpacity, t);

    activeSimpleSpec.zenith = blendColorHex(sa.zenith, sb.zenith, t);
    activeSimpleSpec.horizon = blendColorHex(sa.horizon, sb.horizon, t);
    activeSimpleSpec.nadir = blendColorHex(sa.nadir, sb.nadir, t);
    activeSimpleSpec.ocean = blendColorHex(sa.ocean, sb.ocean, t);
    activeSimpleSpec.exposure = lerp(sa.exposure, sb.exposure, t);
    activeSimpleSpec.hemiIntensity = lerp(sa.hemiIntensity, sb.hemiIntensity, t);
    activeSimpleSpec.sunIntensity = lerp(sa.sunIntensity, sb.sunIntensity, t);

    activeDuskNightFrac = span.duskNightFrac;
    activeSolarBucket = span.dominant;
    return span.dominant;
  }

  const setRunwayEdgeLights = (boost: number, haloOpacity: number): void => {
    edgeLightMaterials.white.color.setHex(0xfff3c4).multiplyScalar(boost);
    edgeLightMaterials.green.color.setHex(0x22c55e).multiplyScalar(boost);
    edgeLightMaterials.red.color.setHex(0xef4444).multiplyScalar(boost);
    haloMaterials.white.opacity = haloOpacity;
    haloMaterials.green.opacity = haloOpacity;
    haloMaterials.red.opacity = haloOpacity;
  };

  function applyTimeOfDay(tod: TimeOfDay, force = false, solarPhase = 0): void {
    const bucketChanged = tod === 'live';
    const quant = tod === 'live' ? Math.round((((solarPhase % 1) + 1) % 1) * 240) : -1;
    if (tod === activeTod && !force && (!bucketChanged || quant === lastSolarBucketQuant)) return;
    activeTod = tod;
    lastSolarBucketQuant = quant;
    lastSkyQuant = -1;
    const bucket = syncSolarState(tod, solarPhase);
    const p = activeSolarPreset;
    const isSimple = activeQuality === 'simple';
    const simpleSpec = activeSimpleSpec;

    renderer.toneMappingExposure = isSimple ? simpleSpec.exposure : p.exposure;
    lightDirVec.set(...p.lightDir).normalize();
    nightSky.setMode(bucket, lightDirVec);

    simpleSky.mesh.visible = isSimple;
    if (isSimple) {
      sun.target.position.set(0, 0, 0);
      sun.position.copy(lightDirVec).multiplyScalar(550);
      simpleSky.setColors(simpleSpec.zenith, simpleSpec.horizon, simpleSpec.nadir);
      lastSkyQuant =
        Math.max(0, lastSolarBucketQuant) * 100000 + (bucket === 'day' ? 0 : bucket === 'sunset' ? 10000 : 20000);
      simpleOceanMat.color.setHex(simpleSpec.ocean);
      scene.environment = null;
      scene.environmentIntensity = 0;
    } else {
      const pipeline = ensureAdvancedPipeline();
      pipeline.sky.visible = true;
      configureSkyUniforms(pipeline.sky, p, p.showSunDisc);
      refreshAdaptiveEnvIBL(pipeline, bucket, 0, elapsedVisualTime * 1000, true);
      scene.environmentIntensity = p.envIntensity;

      const ou = oceanCtrl.material.uniforms;
      (ou.uDeepColor.value as THREE.Color).setHex(p.oceanDeep);
      (ou.uShallowColor.value as THREE.Color).setHex(p.oceanShallow);
      (ou.uSunGlitterScale.value as number) = p.oceanGlitter;
    }

    atmo.uSunDir.value.copy(lightDirVec);
    atmo.uSunColor.value.setHex(p.sunColor);
    atmo.uSkyColor.value.setHex(p.oceanSky);
    atmo.uHorizonColor.value.setHex(p.oceanHorizon);
    atmo.uAntiSunHorizonColor.value.setHex(p.antiSunHorizon);
    atmo.uFogColor.value.setHex(p.fog);
    atmo.uFogDensity.value = p.fogDensity;
    atmo.uNightFrac.value = activeDuskNightFrac;
    atmo.uAdvEnabled.value = isSimple ? 0 : 1;

    fog.color.setHex(p.fog);
    fog.density = p.fogDensity;
    hemi.color.setHex(p.hemiSky);
    hemi.groundColor.setHex(p.hemiGround);
    hemi.intensity = isSimple ? simpleSpec.hemiIntensity : p.hemiIntensity;
    sun.color.setHex(p.sunColor);
    sun.intensity = isSimple ? simpleSpec.sunIntensity : p.sunIntensity;

    const cu = clouds.material.uniforms;
    (cu.uCloudTop.value as THREE.Color).setHex(p.cloudTop);
    (cu.uCloudMid.value as THREE.Color).setHex(p.cloudMid);
    (cu.uCloudBase.value as THREE.Color).setHex(p.cloudBase);
    (cu.uOpacity.value as number) = p.cloudOpacity;

    towerWindowMat.emissiveIntensity = p.windowGlow;
    setRunwayEdgeLights(1 + p.runwayGlowBoost, p.haloOpacity);

    wasEmergencyLights = false;
  }

  applyTimeOfDay('day', true);

  function applyQuality(quality: GraphicsQuality): void {
    if (quality === activeQuality) return;
    activeQuality = quality;
    const cfg = getQualityRenderConfig(quality, window.devicePixelRatio || 1);
    const isSimple = quality === 'simple';

    renderer.toneMapping = isSimple ? THREE.ACESFilmicToneMapping : THREE.AgXToneMapping;
    renderer.shadowMap.enabled = cfg.shadows;
    sun.castShadow = cfg.shadows;
    renderer.setPixelRatio(cfg.pixelRatio);
    renderer.setSize(viewportW, viewportH);

    terrain.setSimpleMode(isSimple);
    scatter.setSimpleMode(isSimple);
    alpineWater.setSimpleMode(isSimple);
    landmarkVisuals.setSimpleMode(isSimple);
    civilizationVisuals.setSimpleMode(isSimple);
    carrierVisuals.setSimpleMode(isSimple);
    stormSimpleGroup.visible = isSimple;
    stormAdvGroup.visible = !isSimple;
    rainShaft.material = isSimple ? rainShaftMat : advRainVirgaMat;
    rainShaft.layers.set(isSimple ? 0 : 1);
    rainShaft.renderOrder = isSimple ? 0 : 2;
    for (const c of cockpitValues) {
      c.setSimpleMode(isSimple);
      for (const hm of c.hudOverlayMeshes) {
        hm.layers.set(isSimple ? 0 : 1);
        hm.renderOrder = isSimple ? 0 : 10;
        const m = (hm as THREE.Mesh).material;
        if (m) m.depthTest = isSimple;
      }
    }
    clouds.setSimpleMode(!cfg.denseClouds);
    ocean.geometry = cfg.useOceanShader ? advOceanGeo : simpleOceanGeo;
    ocean.material = cfg.useOceanShader ? oceanCtrl.material : simpleOceanMat;
    atmo.uAdvEnabled.value = isSimple ? 0 : 1;

    if (isSimple) {
      clouds.setSoftDepth(null, camera.near, 6200, viewportW, viewportH, false);
      effects.setSoftDepth(null, camera.near, 6200, viewportW, viewportH, false);
      setStormSoftDepth(null, camera.near, 6200, viewportW, viewportH, false);
      disposeAdvancedPipeline();
      sun.dispose();
      sun.shadow.map = null;
      sun.shadow.mapPass = null;
    } else {
      const pipeline = ensureAdvancedPipeline();
      pipeline.bloomPass.enabled = cfg.bloom;
    }

    applyTimeOfDay(activeTod, true, lastSolarPhase);
  }

  function setStormSoftDepth(
    depthTex: THREE.DepthTexture | null,
    near: number,
    far: number,
    bufW: number,
    bufH: number,
    enabled: boolean,
  ): void {
    const tex = depthTex ?? FALLBACK_DEPTH_TEX;
    const invX = 1 / Math.max(1, bufW);
    const invY = 1 / Math.max(1, bufH);
    for (const sm of [advStormCloudMat, advRainVirgaMat]) {
      sm.uniforms.uDepthTex.value = tex;
      (sm.uniforms.uNear.value as number) = near;
      (sm.uniforms.uFar.value as number) = far;
      (sm.uniforms.uInvRes.value as THREE.Vector2).set(invX, invY);
      (sm.uniforms.uSoftDepthEnabled.value as number) = enabled ? 1 : 0;
      sm.depthTest = !enabled;
    }
  }

  function releaseActivePointer(): void {
    if (activePointerId !== null && canvas.hasPointerCapture?.(activePointerId)) {
      canvas.releasePointerCapture(activePointerId);
    }
    isDragging = false;
    activePointerId = null;
  }

  function syncCanvasCursor(): void {
    canvas.classList.toggle('can-look', activeCamMode !== 'tower');
    canvas.classList.toggle('looking', isDragging);
  }

  function triggerRecenter(): void {
    recenterFreeLook(cameraLook, false);
  }

  function onPointerDown(e: PointerEvent): void {
    if (e.button === 1) {
      e.preventDefault();
      triggerRecenter();
      return;
    }
    if (e.button !== 0 || activeCamMode === 'tower') return;
    activePointerId = e.pointerId;
    isDragging = true;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic or expired pointer IDs
    }
    syncCanvasCursor();
  }

  function onPointerMove(e: PointerEvent): void {
    if (!isDragging || e.pointerId !== activePointerId) return;
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    applyFreeLookDrag(cameraLook, activeCamMode, dx, dy);
  }

  function onPointerEnd(e: PointerEvent): void {
    if (e.pointerId !== activePointerId) return;
    releaseActivePointer();
    syncCanvasCursor();
  }

  const opts = { signal: listeners.signal };
  canvas.addEventListener('pointerdown', onPointerDown, opts);
  canvas.addEventListener('pointermove', onPointerMove, opts);
  canvas.addEventListener('pointerup', onPointerEnd, opts);
  canvas.addEventListener('pointercancel', onPointerEnd, opts);
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (activeCamMode === 'chase') {
        e.preventDefault();
        applyChaseZoom(cameraLook, e.deltaY);
        chaseZoomDirty = true;
      } else if (activeCamMode === 'tower') {
        e.preventDefault();
        applyTowerZoom(cameraLook, e.deltaY);
      }
    },
    { passive: false, signal: listeners.signal },
  );
  canvas.addEventListener('dblclick', triggerRecenter, opts);
  canvas.addEventListener(
    'contextmenu',
    (e) => {
      e.preventDefault();
      triggerRecenter();
    },
    opts,
  );
  canvas.addEventListener(
    'webglcontextlost',
    (e) => {
      e.preventDefault();
      contextLost = true;
    },
    opts,
  );
  canvas.addEventListener(
    'webglcontextrestored',
    () => {
      contextLost = false;
      if (adv) {
        adv.dynamicEnvRT?.dispose();
        adv.dynamicEnvRT = null;
        adv.lastEnvBucket = '';
        scene.environment = null;
      }
      applyTimeOfDay(activeTod, true, lastSolarPhase);
    },
    opts,
  );
  syncCanvasCursor();

  const tmpPapi: PapiLightState[] = ['off', 'off', 'off', 'off'];
  function updatePapiLights(state: FlightState, gearHeight: number): void {
    const p = activeSolarPreset;
    const boost = 1 + p.runwayGlowBoost;
    const haloOp = Math.min(0.85, p.haloOpacity + 0.14);
    const updateBar = (
      mats: THREE.MeshBasicMaterial[],
      halos: THREE.SpriteMaterial[],
      lights: readonly PapiLightState[],
    ): void => {
      for (let i = 0; i < 4; i++) {
        const s = lights[i];
        mats[i].color.setHex(PAPI_COLORS[s]);
        if (s !== 'off') mats[i].color.multiplyScalar(boost);
        halos[i].opacity = s === 'off' ? 0 : haloOp;
        halos[i].color.setHex(PAPI_COLORS[s]);
      }
    };
    for (let i = 0; i < airfieldVisuals.length; i++) {
      if (!airfieldGroups[i].visible) continue;
      const av = airfieldVisuals[i];
      const af = av.def;
      const { along } = getLocalRunwayCoords(state.position.x, state.position.z, af);
      const heightAbove = Math.max(0, state.position.y - gearHeight - af.elevation);
      const aimOffset = getAimOffset(af);
      updateBar(av.primaryPapiMats, av.primaryPapiHalos, computePapiLights(heightAbove, -aimOffset - along, tmpPapi));
      updateBar(
        av.reciprocalPapiMats,
        av.reciprocalPapiHalos,
        computePapiLights(heightAbove, along - aimOffset, tmpPapi),
      );
    }
  }

  const airportArea52Opts = {
    cleared: false,
    intruder: false,
    monolithAwake: false,
    siloOpenFrac: 0,
  };
  const effectsEnvOpts: Parameters<ReturnType<typeof createEffectsManager>['update']>[4] = {
    tintHex: 0xffffff,
    fogColorHex: 0x9ac8e4,
    fogDensity: 0.00024,
    horizonColorHex: 0x9ac6e4,
    antiSunHorizonColorHex: 0x7aa4ca,
    sunInScatter: 0.14,
    sunDir: lightDirVec,
    sunColorHex: 0xfff5e4,
    simpleGraphics: true,
    smokeEnabled: false,
    smokePalette: 'default',
    showThermals: false,
    volcanoErupting: false,
    windVector: undefined,
  };

  return {
    update(state: FlightState, cameraMode: CameraMode, dt: number, updateOpts?: WorldUpdateOptions): void {
      if (!Number.isFinite(dt) || dt < 0) dt = 0;
      const showcaseMode = Boolean(updateOpts?.showcaseMode);
      const hideAircraft = Boolean(updateOpts?.hideAircraft);
      const effectiveCamMode: CameraMode = showcaseMode ? 'chase' : cameraMode;
      const snapCamera =
        (updateOpts?.snapCamera ?? false) ||
        showcaseMode !== wasShowcaseMode ||
        (showcaseMode && state.aircraftId !== activeAircraftId);
      wasShowcaseMode = showcaseMode;
      const input = updateOpts?.input;
      const acDef = getAircraftDef(state.aircraftId);

      const aircraftSwitched = state.aircraftId !== activeAircraftId;
      if (aircraftSwitched) {
        aircraftModels[activeAircraftId].root.visible = false;
        activeAircraftId = state.aircraftId;
        activeCockpit = attachSharedCockpit(aircraftModels[activeAircraftId]);
      }
      const activeVisual = aircraftModels[activeAircraftId];
      activeVisual.root.visible = !hideAircraft;

      if (effectiveCamMode !== activeCamMode) {
        activeCamMode = effectiveCamMode;
        if (effectiveCamMode === 'tower') {
          releaseActivePointer();
        }
        syncCanvasCursor();
      }

      if (updateOpts?.quality) {
        applyQuality(updateOpts.quality);
      }
      if (updateOpts?.timeOfDay) {
        lastSolarPhase = updateOpts.solarPhase ?? 0;
        applyTimeOfDay(updateOpts.timeOfDay, false, lastSolarPhase);
      }

      elapsedVisualTime += dt;
      const shaderTime = elapsedVisualTime % 3600;
      const isSimple = activeQuality === 'simple';
      if (!isSimple && adv) {
        (adv.sky.material.uniforms.time.value as number) = shaderTime;
      }

      const eject = updateOpts?.eject;
      const pilotOut = Boolean(eject && eject.phase !== 'none');
      const focusPos = updateOpts?.overrideCamLookAt ?? (pilotOut && eject ? eject.pilotPos : state.position);
      const liveTowerMode = effectiveCamMode === 'tower' && !updateOpts?.overrideCamPos;
      const onCarrierNow = Boolean(pilotOut && eject ? eject.onCarrier : state.onCarrier);
      const towerTarget = liveTowerMode
        ? resolveTowerCameraTarget(focusPos, onCarrierNow, updateOpts?.carrier, updateOpts?.targetAirfield)
        : null;

      let recenterTarget = focusPos;
      if (towerTarget) {
        towerPosVec.set(towerTarget.x, towerTarget.y, towerTarget.z);
        terrainFocusVec.copy(focusPos).lerp(towerPosVec, 0.5);
        const maxShift = WORLD_SIZE * 0.42;
        const dx = terrainFocusVec.x - focusPos.x;
        const dz = terrainFocusVec.z - focusPos.z;
        const shiftLen = Math.hypot(dx, dz);
        if (shiftLen > maxShift) {
          const s = maxShift / shiftLen;
          terrainFocusVec.set(focusPos.x + dx * s, focusPos.y, focusPos.z + dz * s);
        }
        recenterTarget = terrainFocusVec;
      }
      if (terrain.recenterIfNeeded(recenterTarget.x, recenterTarget.z)) {
        const ax = terrain.getAnchorX();
        const az = terrain.getAnchorZ();
        atmo.uTerrainAnchor.value.set(ax, az);
        scatter.setTerrainAnchor(ax, az);
        alpineWater.setTerrainAnchor(ax, az);
        airportVisuals.setTerrainAnchor(ax, az);
        landmarkVisuals.setTerrainAnchor(ax, az);
        civilizationVisuals.setTerrainAnchor(ax, az);
        syncAirfieldVisibility(ax, az);
      }
      ocean.position.set(recenterTarget.x, 0, recenterTarget.z);
      const todPreset = activeSolarPreset;
      const effectiveFogDensity = todPreset.fogDensity * (updateOpts?.fogScale ?? 1);
      fog.density = effectiveFogDensity;
      clouds.group.position.y = -(updateOpts?.cloudDropM ?? 0);

      const storm = updateOpts?.storm;
      const flash = storm ? storm.lightningFlash : 0;
      const stormMood = storm?.active
        ? 1
        : clamp(Math.max(storm?.intensityAtPlayer ?? 0, storm?.squallFactor ?? 0), 0, 1);
      const overcastDim = 1 - stormMood * (activeSolarBucket === 'day' ? 0.36 : 0.22);
      const simpleSpecNow = activeSimpleSpec;
      const baseHemi = isSimple ? simpleSpecNow.hemiIntensity : todPreset.hemiIntensity;
      const baseSun = isSimple ? simpleSpecNow.sunIntensity : todPreset.sunIntensity;
      hemi.intensity = baseHemi * overcastDim + flash * 1.15;
      sun.intensity = baseSun * overcastDim;
      if (flash > 0.02) {
        fog.color.setHex(todPreset.fog).lerp(lightningFogColor, flash * 0.55);
      } else {
        fog.color.setHex(todPreset.fog);
      }

      stormCloudMat.color.setHex(0x2a3647).lerp(lightningFogColor, flash * 0.65);
      stormAnvilMat.color.setHex(0x475569).lerp(lightningFogColor, flash * 0.45);
      if (storm && (storm.active || storm.offshoreActive)) {
        const distHome = storm.active ? Math.hypot(focusPos.x - storm.centerX, focusPos.z - storm.centerZ) : Infinity;
        const distCyclone = storm.offshoreActive
          ? Math.hypot(focusPos.x - storm.cycloneX, focusPos.z - storm.cycloneZ)
          : Infinity;
        const showCyclone = storm.offshoreActive && distCyclone < distHome && distCyclone < 9500;
        if (showCyclone) {
          stormGroup.visible = true;
          stormGroup.position.set(storm.cycloneX, 380, storm.cycloneZ);
          stormGroup.scale.set(2.6, 1.8, 2.6);
          (advStormCloudMat.uniforms.uStormBaseY.value as number) = 440;
          (advStormCloudMat.uniforms.uStormSpanY.value as number) = 240;
        } else if (storm.active) {
          stormGroup.visible = true;
          stormGroup.position.set(storm.centerX, storm.baseAltM, storm.centerZ);
          stormGroup.scale.set(1, 1, 1);
          (advStormCloudMat.uniforms.uStormBaseY.value as number) = storm.baseAltM + 30;
          (advStormCloudMat.uniforms.uStormSpanY.value as number) = 140;
        } else {
          stormGroup.visible = false;
        }
        if (storm.boltActive) {
          boltLine.visible = true;
          if (storm.boltSeed !== lastBoltSeed) {
            lastBoltSeed = storm.boltSeed;
            const topY = showCyclone ? 1100 : storm.baseAltM + 20;
            const botY = storm.boltPos.y;
            let px = storm.boltPos.x;
            let py = topY;
            let pz = storm.boltPos.z;
            let vi = 0;
            let fx = px;
            let fy = py;
            let fz = pz;
            for (let i = 1; i <= BOLT_SEGS; i++) {
              const frac = i / BOLT_SEGS;
              const jx = i === BOLT_SEGS ? 0 : Math.sin(storm.boltSeed * 19 + i * 7.3) * 32;
              const jz = i === BOLT_SEGS ? 0 : Math.cos(storm.boltSeed * 23 + i * 5.9) * 32;
              const nx = storm.boltPos.x + jx;
              const ny = topY + (botY - topY) * frac;
              const nz = storm.boltPos.z + jz;
              boltPosAttr.setXYZ(vi++, px, py, pz);
              boltPosAttr.setXYZ(vi++, nx, ny, nz);
              if (i === 4) {
                fx = nx;
                fy = ny;
                fz = nz;
              }
              px = nx;
              py = ny;
              pz = nz;
            }
            for (const dir of [-1, 1] as const) {
              let bx = fx;
              let by = fy;
              let bz = fz;
              for (let b = 1; b <= BOLT_BRANCH_SEGS; b++) {
                const nbx = bx + dir * (18 + Math.sin(storm.boltSeed * 7 + b * 4.1) * 14);
                const nby = by - (topY - botY) * 0.085;
                const nbz = bz + Math.cos(storm.boltSeed * 11 + b * 5.3) * 20;
                boltPosAttr.setXYZ(vi++, bx, by, bz);
                boltPosAttr.setXYZ(vi++, nbx, nby, nbz);
                bx = nbx;
                by = nby;
                bz = nbz;
              }
            }
            boltPosAttr.needsUpdate = true;
          }
          boltMat.opacity = clamp(storm.boltTimerSec / 0.28, 0.2, 1.0);
        } else {
          boltLine.visible = false;
        }
      } else {
        stormGroup.visible = false;
        boltLine.visible = false;
      }

      const windVec = updateOpts?.windVector;
      const windSpeed = windVec ? Math.hypot(windVec.x, windVec.z) : 0;
      const windDirRad = windSpeed > 0.3 && windVec ? Math.atan2(windVec.x, windVec.z) : 0;
      cloudDriftX += dt * ((windVec?.x ?? 1.8) * 0.00018 + 0.0012);
      cloudDriftZ += dt * ((windVec?.z ?? 0.6) * 0.00018 + 0.0005);

      const rainTarget = storm?.inRain
        ? clamp(0.45 + storm.intensityAtPlayer * 0.55, 0, 1)
        : stormMood > 0.35
          ? stormMood * 0.28
          : 0;
      surfaceWetness +=
        (rainTarget - surfaceWetness) * (1 - Math.exp(-dt * (rainTarget > surfaceWetness ? 0.55 : 0.1)));

      const sunInScatter =
        activeSolarBucket === 'night' ? 0.04 : (activeSolarBucket === 'sunset' ? 0.55 : 0.14) * (1 - stormMood * 0.65);
      const cloudCoverage = clamp(todPreset.cloudCoverage + stormMood * 0.42, 0, 0.95);
      const cloudShadowStrength =
        activeSolarBucket === 'night' ? 0 : (activeSolarBucket === 'sunset' ? 0.22 : 0.38) * (1 - stormMood * 0.72);
      const volcanoAct = sampleVolcanoActivity(elapsedVisualTime, Boolean(updateOpts?.volcanoErupting));
      pyreGlowMat.opacity = clamp(
        (0.18 + activeDuskNightFrac * 0.56) * (0.52 + 0.88 * volcanoAct.intensity),
        0.1,
        0.92,
      );
      pyreGlowHalo.scale.setScalar(320 + volcanoAct.intensity * 195);

      // Single write to shared atmosphere uniform bundle updates terrain, ocean, clouds, forests, water & wet surfaces
      atmo.uTime.value = shaderTime;
      atmo.uSunDir.value.copy(lightDirVec);
      atmo.uSunColor.value.setHex(todPreset.sunColor);
      atmo.uSkyColor.value.setHex(todPreset.oceanSky);
      atmo.uHorizonColor.value.setHex(todPreset.oceanHorizon);
      atmo.uAntiSunHorizonColor.value.setHex(todPreset.antiSunHorizon);
      atmo.uFogColor.value.copy(fog.color);
      atmo.uFogDensity.value = effectiveFogDensity;
      atmo.uSunInScatter.value = sunInScatter;
      atmo.uCloudDrift.value.set(cloudDriftX, cloudDriftZ);
      atmo.uCloudCoverage.value = cloudCoverage;
      atmo.uCloudShadowStrength.value = cloudShadowStrength;
      atmo.uCloudHeightM.value = Math.max(180, 620 - (updateOpts?.cloudDropM ?? 0));
      atmo.uWetness.value = isSimple ? 0 : surfaceWetness;
      atmo.uRainIntensity.value = isSimple ? 0 : storm?.inRain ? clamp(0.35 + storm.intensityAtPlayer * 0.65, 0, 1) : 0;
      atmo.uWindVec.value.set(windVec?.x ?? 1.8, windVec?.z ?? 0.6);
      atmo.uLightningFlash.value = flash;
      atmo.uVolcanoPulse.value = volcanoAct.intensity;
      atmo.uNightFrac.value = activeDuskNightFrac;

      clouds.update(focusPos.x, focusPos.z, camera.position.x, camera.position.y, camera.position.z);

      if (!isSimple) {
        (oceanCtrl.material.uniforms.uWaveScale.value as number) = clamp(
          0.65 + windSpeed / 9.5 + stormMood * 0.85,
          0.55,
          2.2,
        );
        (oceanCtrl.material.uniforms.uFoamScale.value as number) = clamp(
          (windSpeed - 3.5) / 11 + stormMood * 0.75,
          0.08,
          1,
        );
        if (adv) {
          refreshAdaptiveEnvIBL(adv, activeSolarBucket, stormMood, updateOpts?.nowMs ?? elapsedVisualTime * 1000);
          scene.environmentIntensity = todPreset.envIntensity * (1 - stormMood * 0.32);
        }
      }

      const shadowCarrier = pilotOut && eject ? eject.onCarrier : state.onCarrier;
      const groundY = getSurfaceHeight(focusPos.x, focusPos.z, focusPos.y, shadowCarrier, updateOpts?.carrier);
      const aglMeters = Math.max(0, focusPos.y - (pilotOut ? 0.9 : acDef.gearHeight) - groundY);

      // Altitude-adaptive directional shadow frustum snapped in light-view texel space
      if (!isSimple) {
        const nextExtent = computeAdaptiveShadowExtent(aglMeters);
        if (nextExtent !== activeShadowExtent) {
          activeShadowExtent = nextExtent;
          sun.shadow.camera.left = -activeShadowExtent;
          sun.shadow.camera.right = activeShadowExtent;
          sun.shadow.camera.top = activeShadowExtent;
          sun.shadow.camera.bottom = -activeShadowExtent;
          sun.shadow.camera.updateProjectionMatrix();
        }
        const shadowTexel = (activeShadowExtent * 2) / SHADOW_MAP_SIZE;
        shadowFocusVec.set(focusPos.x, lerp(focusPos.y, groundY, clamp(aglMeters / 220, 0, 0.75)), focusPos.z);
        lightRightVec.crossVectors(worldUpVec, lightDirVec);
        if (lightRightVec.lengthSq() < 1e-6) {
          lightRightVec.set(1, 0, 0);
        } else {
          lightRightVec.normalize();
        }
        lightUpVec.crossVectors(lightDirVec, lightRightVec);
        const uSnap = Math.round(shadowFocusVec.dot(lightRightVec) / shadowTexel) * shadowTexel;
        const vSnap = Math.round(shadowFocusVec.dot(lightUpVec) / shadowTexel) * shadowTexel;
        const wDepth = shadowFocusVec.dot(lightDirVec);
        sun.target.position
          .set(0, 0, 0)
          .addScaledVector(lightRightVec, uSnap)
          .addScaledVector(lightUpVec, vSnap)
          .addScaledVector(lightDirVec, wDepth);
        sun.position.copy(sun.target.position).addScaledVector(lightDirVec, 550);
        scatter.setShadowFocus(shadowFocusVec.x, shadowFocusVec.z, activeShadowExtent);
      }

      // Animate windsocks & tower rotating beacon (skip hidden distant airfields)
      for (let i = 0; i < airfieldVisuals.length; i++) {
        if (!airfieldGroups[i].visible) continue;
        const av = airfieldVisuals[i];
        if (av.towerGroup) {
          // Hide the watch tower mesh when the camera is stationed inside/on that tower
          av.towerGroup.visible = towerTarget?.airfieldId !== getAirfieldAirportId(av.def);
        }
        if (av.beaconGroup) {
          av.beaconGroup.rotation.y = elapsedVisualTime * (updateOpts?.towerAlert ? 9.5 : 2.4);
          av.beaconGroup.scale.setScalar(updateOpts?.towerAlert && Math.sin(elapsedVisualTime * 16) > 0 ? 1.75 : 1);
        }
        const localWindAngle = windDirRad + av.def.headingDeg * DEG2RAD;
        av.windsockPivot.rotation.y = windSpeed > 0.3 ? localWindAngle : 0;
        const droop = clamp(1 - windSpeed / 9, 0.1, 0.85);
        av.windsockCone.rotation.x = droop + Math.sin(elapsedVisualTime * (4 + windSpeed)) * 0.08;
        if (av.rabbitStrobes.length > 0) {
          const n = av.rabbitStrobes.length;
          const active = n - 1 - (Math.floor(elapsedVisualTime * 10) % n);
          for (let s = 0; s < n; s++) {
            const v = s === active ? 3.2 + todPreset.runwayGlowBoost : 0.18;
            av.rabbitStrobes[s].color.setRGB(v, v, v * 0.94);
          }
        }
      }

      if (updateOpts?.squawkEmergency) {
        wasEmergencyLights = true;
        const flash = Math.sin(elapsedVisualTime * 18) > 0 ? 1 : 0.15;
        setRunwayEdgeLights(
          (1 + todPreset.runwayGlowBoost) * (1.2 + 2.8 * flash),
          clamp(todPreset.haloOpacity + 0.55 * flash, 0, 1),
        );
      } else if (wasEmergencyLights) {
        wasEmergencyLights = false;
        setRunwayEdgeLights(1 + todPreset.runwayGlowBoost, todPreset.haloOpacity);
      }

      const renderLagSec = updateOpts?.renderLagSec ?? 0;
      updatePapiLights(state, acDef.gearHeight);
      airportArea52Opts.cleared = updateOpts?.area52Cleared ?? false;
      airportArea52Opts.intruder = updateOpts?.area52Intruder ?? false;
      airportArea52Opts.monolithAwake = updateOpts?.monolithAwake ?? false;
      airportArea52Opts.siloOpenFrac = updateOpts?.siloOpenFrac ?? 0;
      airportVisuals.update(elapsedVisualTime, todPreset.runwayGlowBoost, todPreset.haloOpacity, airportArea52Opts);
      const lmElapsed = updateOpts?.landmarks?.elapsedSec ?? elapsedVisualTime;
      const fogActiveNow = (updateOpts?.fogScale ?? 1) > 1.5;
      civilizationVisuals.update(lmElapsed, activeDuskNightFrac, fogActiveNow, focusPos);
      if (updateOpts?.landmarks) {
        landmarkVisuals.update(updateOpts.landmarks, activeDuskNightFrac, fogActiveNow, focusPos);
      }
      if (updateOpts?.worldLife) {
        worldLifeVisuals.update(updateOpts.worldLife, activeDuskNightFrac, focusPos, renderLagSec);
      } else {
        worldLifeVisuals.setVisible(false);
      }

      const mObj = updateOpts?.missionObjective;
      if (mObj && mObj.isGate) {
        const pulse = 1 + 0.03 * Math.sin(elapsedVisualTime * 4.5);
        activeGateRing.visible = true;
        activeGateRing.position.set(mObj.x, mObj.y, mObj.z);
        activeGateRing.rotation.y = -mObj.gateHeadingDeg * DEG2RAD;
        activeGateRing.scale.setScalar(mObj.gateRadius * pulse);
        if (mObj.nextGate) {
          nextGateRing.visible = true;
          nextGateRing.position.set(mObj.nextGate.x, mObj.nextGate.y, mObj.nextGate.z);
          nextGateRing.rotation.y = -mObj.nextGate.headingDeg * DEG2RAD;
          nextGateRing.scale.setScalar(mObj.nextGate.radius);
        } else {
          nextGateRing.visible = false;
        }
      } else {
        activeGateRing.visible = false;
        nextGateRing.visible = false;
      }

      const inCockpit = effectiveCamMode === 'cockpit';
      const inAircraftCockpit = inCockpit && !pilotOut;
      let burnerIntensity = 0;
      if (!hideAircraft) {
        activeVisual.root.position.copy(state.position);
        activeVisual.root.quaternion.copy(state.quaternion);
        activeVisual.landingLight.setPower(todPreset.landingLight, !isSimple && !inAircraftCockpit && !state.crashed);
        burnerIntensity =
          activeVisual.updateVisuals(
            state,
            input,
            dt,
            shaderTime,
            updateOpts?.weapons,
            inAircraftCockpit,
            updateOpts?.failures,
          ) ?? 0;
      }
      landingSpotLight.visible = !isSimple;
      if (!isSimple && !hideAircraft && !state.crashed && todPreset.landingLight > 0.01) {
        const ll = activeVisual.landingLight;
        landingSpotLight.distance = ll.distance;
        landingSpotLight.intensity = todPreset.landingLight;
        landingLightTmp
          .set(ll.lightOffset[0], ll.lightOffset[1], ll.lightOffset[2])
          .applyQuaternion(state.quaternion)
          .add(state.position);
        landingSpotLight.position.copy(landingLightTmp);
        landingLightTmp
          .set(ll.targetOffset[0], ll.targetOffset[1], ll.targetOffset[2])
          .applyQuaternion(state.quaternion)
          .add(state.position);
        landingSpotTarget.position.copy(landingLightTmp);
      } else {
        landingSpotLight.intensity = 0;
      }
      burnerLight.visible = !isSimple;
      if (!isSimple && !hideAircraft && burnerIntensity > 0) {
        const off = activeVisual.burnerLightOffset ?? [0, 0.1, 6.8];
        burnerLightPosTmp.set(off[0], off[1], off[2]).applyQuaternion(state.quaternion).add(state.position);
        burnerLight.position.copy(burnerLightPosTmp);
        burnerLight.intensity = burnerIntensity;
      } else {
        burnerLight.intensity = 0;
      }

      if (updateOpts?.weaponEvents && updateOpts.weaponEvents.length > 0) {
        effects.handleEvents(updateOpts.weaponEvents);
      }
      if (updateOpts?.fireEvents && updateOpts.fireEvents.length > 0) {
        effects.handleFireEvents(updateOpts.fireEvents);
      }
      if (updateOpts?.ambientEvents && updateOpts.ambientEvents.length > 0) {
        effects.handleAmbientEvents(updateOpts.ambientEvents);
      }
      if (updateOpts?.worldLifeEvents && updateOpts.worldLifeEvents.length > 0) {
        effects.handleWorldLifeEvents(updateOpts.worldLifeEvents);
      }
      if (updateOpts?.weapons && !showcaseMode) {
        effects.setVisible(true);
        effectsEnvOpts.tintHex = todPreset.cloudMid;
        effectsEnvOpts.fogColorHex = fog.color.getHex();
        effectsEnvOpts.fogDensity = effectiveFogDensity;
        effectsEnvOpts.horizonColorHex = todPreset.oceanHorizon;
        effectsEnvOpts.antiSunHorizonColorHex = todPreset.antiSunHorizon;
        effectsEnvOpts.sunInScatter = sunInScatter;
        effectsEnvOpts.sunColorHex = todPreset.sunColor;
        effectsEnvOpts.simpleGraphics = isSimple;
        effectsEnvOpts.smokeEnabled = updateOpts.smokeEnabled;
        effectsEnvOpts.smokePalette = updateOpts.smokePalette;
        effectsEnvOpts.showThermals = updateOpts.showThermals;
        effectsEnvOpts.volcanoErupting = updateOpts.volcanoErupting;
        effectsEnvOpts.windVector = windVec;
        effects.update(
          updateOpts.weapons,
          state,
          dt,
          elapsedVisualTime,
          effectsEnvOpts,
          updateOpts.ambient,
          updateOpts.carrier,
          eject,
          updateOpts.firefighting,
          updateOpts.failures,
          renderLagSec,
        );
      } else {
        effects.setVisible(false);
      }
      ejectionVisuals.update(eject, elapsedVisualTime, inCockpit && pilotOut);

      const showGhost = Boolean(updateOpts?.showGhost);
      const gSample = updateOpts?.ghostSample;
      if (showGhost && gSample && gSample.active) {
        const useProp = !isJetClass(gSample.aircraftId);
        ghostProp.visible = useProp;
        ghostJet.visible = !useProp;
        const gObj = useProp ? ghostProp : ghostJet;
        gObj.position.copy(gSample.position);
        gObj.quaternion.copy(gSample.quaternion);
      } else {
        ghostProp.visible = false;
        ghostJet.visible = false;
      }

      const gTrack = updateOpts?.ghostTrack ?? null;
      if (gTrack !== loadedGhostTrackRef) {
        loadedGhostTrackRef = gTrack;
        loadedGhostCount = 0;
        if (gTrack && gTrack.samples.length > 1) {
          const n = Math.min(GHOST_MAX_SAMPLES + 2, gTrack.samples.length);
          for (let i = 0; i < n; i++) {
            const s = gTrack.samples[i];
            const o = i * 3;
            ghostRoutePositions[o] = s.x;
            ghostRoutePositions[o + 1] = s.y;
            ghostRoutePositions[o + 2] = s.z;
          }
          loadedGhostCount = n;
          ghostRouteGeo.setDrawRange(0, n);
          ghostRouteAttr.needsUpdate = true;
        }
      }
      ghostRouteLine.visible = showGhost && loadedGhostCount > 1 && !inAircraftCockpit;

      if (showGhost && updateOpts?.trail && !inAircraftCockpit) {
        const nTrail = copyOrderedTrailPoints(updateOpts.trail, trailPositions, trailColors);
        if (nTrail > 1) {
          trailLine.visible = true;
          trailGeo.setDrawRange(0, nTrail);
          trailPosAttr.needsUpdate = true;
          trailColAttr.needsUpdate = true;
        } else {
          trailLine.visible = false;
        }
      } else {
        trailLine.visible = false;
      }
      if (updateOpts?.ambient) {
        ambientVisuals.update(updateOpts.ambient, renderLagSec, focusPos);
      } else {
        ambientVisuals.setVisible(false);
      }
      if (updateOpts?.carrier) {
        carrierVisuals.update(updateOpts.carrier, state, Boolean(towerTarget?.onCarrier), renderLagSec, dt);
      }
      if (updateOpts?.refuel) {
        refuelVisuals.update(updateOpts.refuel, renderLagSec);
      } else {
        refuelVisuals.setVisible(false);
      }

      const showShadowBlob = !hideAircraft && (isSimple || aglMeters > 160);
      shadowDisc.visible = showShadowBlob;
      if (showShadowBlob) {
        shadowDisc.position.set(focusPos.x, groundY + 0.08, focusPos.z);
        const shadowScale = Math.max(0.4, 1 - aglMeters / 180);
        const advFade = isSimple ? 1 : clamp((aglMeters - 160) / 50, 0, 1);
        shadowDisc.scale.setScalar((pilotOut ? 1.4 : acDef.shadowRadius) * shadowScale);
        shadowMat.opacity = Math.max(0.05, 0.34 * shadowScale) * advFade;
      }

      const lookDt = dt > 0 ? dt : 1 / 60;
      stepCameraLook(cameraLook, lookDt);

      for (const obj of activeVisual.cabinHideable) {
        obj.visible = !inAircraftCockpit;
      }
      if (activeVisual.canopyMesh && state.pilotless) {
        activeVisual.canopyMesh.visible = false;
      }
      for (const c of cockpitValues) {
        c.group.visible = inAircraftCockpit && c === activeCockpit;
      }
      if (inAircraftCockpit) {
        activeCockpit.setNightGlow(isSimple ? 0 : activeDuskNightFrac);
        const cockpitAf = updateOpts?.targetAirfield ?? getNearestAirfield(state.position.x, state.position.z);
        const forceRefresh = snapCamera || aircraftSwitched || !wasInAircraftCockpit;
        const refreshPanels = dt > 0 || forceRefresh;
        activeCockpit.update(
          state,
          input,
          cockpitAf,
          updateOpts?.weapons,
          updateOpts?.waypoint,
          updateOpts?.nowMs ?? elapsedVisualTime * 1000,
          updateOpts?.ambient,
          updateOpts?.carrier,
          updateOpts?.refuel,
          refreshPanels,
          forceRefresh,
        );
      }
      wasInAircraftCockpit = inAircraftCockpit;

      const speedFovBoost =
        !showcaseMode && !pilotOut && acDef.afterburnerThrust > 0
          ? clamp((state.airspeedKnots - 220) / 500, 0, 1) * 9 + (state.afterburner ? 3 : 0)
          : 0;
      let desiredFov = baseFov + speedFovBoost;

      const applySmoothedCamera = (): void => {
        if (snapCamera || !initializedCam || isDragging) {
          camera.position.copy(desiredCamPos);
          currentLookAt.copy(desiredLookAt);
          initializedCam = true;
          chaseZoomDirty = false;
        } else {
          const camDt = cameraLook.recentering || chaseZoomDirty ? lookDt : dt;
          const alpha = 1 - Math.exp(-8 * camDt);
          camera.position.lerp(desiredCamPos, alpha);
          currentLookAt.lerp(desiredLookAt, alpha);
          if (chaseZoomDirty && (dt > 0 || camera.position.distanceToSquared(desiredCamPos) < 1e-4)) {
            chaseZoomDirty = false;
          }
        }
        camera.up.set(0, 1, 0);
        camera.lookAt(currentLookAt);
      };

      const applyTowerCamera = (lookTarget: THREE.Vector3): void => {
        camera.position.copy(towerPosVec);
        const dist = camera.position.distanceTo(lookTarget);
        desiredFov = computeTowerFov(dist, cameraLook.towerZoom, baseFov);
        camera.up.set(0, 1, 0);
        camera.lookAt(lookTarget);
        currentLookAt.copy(lookTarget);
      };

      if (updateOpts?.overrideCamPos) {
        const lookPt = updateOpts.overrideCamLookAt ?? focusPos;
        camera.position.copy(updateOpts.overrideCamPos);
        const dist = camera.position.distanceTo(lookPt);
        desiredFov = updateOpts.overrideCamLookAt ? 64 : computeTowerFov(dist, cameraLook.towerZoom, baseFov);
        camera.up.set(0, 1, 0);
        camera.lookAt(lookPt);
        currentLookAt.copy(lookPt);
      } else if (pilotOut && eject) {
        if (inCockpit) {
          const totalYaw = eject.pilotYawRad + cameraLook.yaw;
          const lookPitch = clamp(cameraLook.pitch - 0.08, -60 * DEG2RAD, 75 * DEG2RAD);
          const cosP = Math.cos(lookPitch);
          desiredCamPos.set(eject.pilotPos.x, eject.pilotPos.y + 0.45, eject.pilotPos.z);
          desiredLookAt.set(
            desiredCamPos.x + cosP * Math.sin(totalYaw) * 20,
            desiredCamPos.y + Math.sin(lookPitch) * 20,
            desiredCamPos.z - cosP * Math.cos(totalYaw) * 20,
          );
          camera.position.copy(desiredCamPos);
          camera.up.set(0, 1, 0);
          camera.lookAt(desiredLookAt);
          currentLookAt.copy(desiredLookAt);
        } else if (effectiveCamMode === 'tower') {
          applyTowerCamera(eject.pilotPos);
        } else {
          const r = 13.5 * cameraLook.chaseZoom;
          const elev = clamp(0.28 - cameraLook.pitch, -0.25, 1.15);
          const az = -eject.pilotYawRad - cameraLook.yaw;
          const cosE = Math.cos(elev);
          desiredCamPos.set(
            eject.pilotPos.x + r * cosE * Math.sin(az),
            eject.pilotPos.y + 1.6 + r * Math.sin(elev),
            eject.pilotPos.z + r * cosE * Math.cos(az),
          );
          const camTerrainY = Math.max(0, getTerrainHeight(desiredCamPos.x, desiredCamPos.z)) + 1.0;
          if (desiredCamPos.y < camTerrainY) desiredCamPos.y = camTerrainY;
          desiredLookAt.set(eject.pilotPos.x, eject.pilotPos.y + 1.6, eject.pilotPos.z);
          applySmoothedCamera();
        }
      } else if (inCockpit) {
        const pitch = acDef.cockpitBasePitch + cameraLook.pitch;
        const cosP = Math.cos(pitch);
        const dirX = cosP * Math.sin(cameraLook.yaw);
        const dirY = Math.sin(pitch);
        const dirZ = -cosP * Math.cos(cameraLook.yaw);
        const [eyeX, rawEyeY, eyeZ] = acDef.cockpitEye;
        const headSag = clamp((state.gForce - 1) * 0.014, -0.045, 0.085);
        const eyeY = rawEyeY - headSag;

        desiredCamPos.set(eyeX, eyeY, eyeZ).applyQuaternion(state.quaternion).add(state.position);
        desiredLookAt
          .set(eyeX + dirX * 22, eyeY + dirY * 22, eyeZ + dirZ * 22)
          .applyQuaternion(state.quaternion)
          .add(state.position);
        upVec.set(0, 1, 0).applyQuaternion(state.quaternion);

        camera.position.copy(desiredCamPos);
        camera.up.copy(upVec);
        camera.lookAt(desiredLookAt);
        currentLookAt.copy(desiredLookAt);
      } else if (effectiveCamMode === 'tower') {
        applyTowerCamera(state.position);
      } else {
        if (showcaseMode && updateOpts?.showcaseAutoRotate && !isDragging && !cameraLook.recentering) {
          showcaseYaw = wrapAngleRad(showcaseYaw + dt * SHOWCASE_ORBIT_RAD_PER_SEC);
        }
        const r = acDef.chaseDist * (showcaseMode ? 0.92 : 1) * cameraLook.chaseZoom;
        const elev = clamp(
          (showcaseMode ? acDef.chaseElev * 0.85 : acDef.chaseElev) - cameraLook.pitch,
          showcaseMode ? 0.04 : CHASE_MIN_ELEV,
          CHASE_MAX_ELEV,
        );
        const az = -(showcaseMode ? showcaseYaw + cameraLook.yaw : cameraLook.yaw);
        const cosE = Math.cos(elev);
        chaseOffset
          .set(r * cosE * Math.sin(az), r * Math.sin(elev), r * cosE * Math.cos(az))
          .applyQuaternion(state.quaternion);
        desiredCamPos.copy(state.position).add(chaseOffset);
        const camFloorY =
          Math.max(
            0,
            showcaseMode
              ? getSurfaceHeight(
                  desiredCamPos.x,
                  desiredCamPos.z,
                  desiredCamPos.y,
                  state.onCarrier,
                  updateOpts?.carrier,
                )
              : getTerrainHeight(desiredCamPos.x, desiredCamPos.z),
          ) + 1.2;
        if (desiredCamPos.y < camFloorY) desiredCamPos.y = camFloorY;

        if (showcaseMode) {
          desiredLookAt
            .set(0, -r * 0.14, 0)
            .applyQuaternion(state.quaternion)
            .add(state.position);
        } else {
          const centerWeight = clamp(Math.hypot(cameraLook.yaw, cameraLook.pitch) / 0.35, 0, 1);
          lookOffset.set(0, 0.6 * (1 - centerWeight * 0.5), -12 * (1 - centerWeight)).applyQuaternion(state.quaternion);
          desiredLookAt.copy(state.position).add(lookOffset);
        }
        applySmoothedCamera();
      }

      // Keep sky dome and stars centered on camera, transitioning into stratosphere sky above 1,900 m
      const spaceFrac = smoothstep(1900, 4200, camera.position.y);
      const dayStarOpacity = spaceFrac * 0.88 * (1 - stormMood * 0.55);
      nightSky.setMode(activeSolarBucket, lightDirVec, dayStarOpacity);
      nightSky.step(dt, activeSolarBucket === 'night' || spaceFrac > 0.25);

      const skyQuant =
        Math.max(0, lastSolarBucketQuant) * 100000 +
        Math.round(spaceFrac * 40) * 100 +
        Math.round(stormMood * 25) +
        (activeSolarBucket === 'day' ? 0 : activeSolarBucket === 'sunset' ? 10000 : 20000);
      if (skyQuant !== lastSkyQuant) {
        lastSkyQuant = skyQuant;
        if (isSimple) {
          const sSpec = activeSimpleSpec;
          skyZenithCol.setHex(sSpec.zenith);
          skyHorizonCol.setHex(sSpec.horizon);
          skyNadirCol.setHex(sSpec.nadir);
          if (stormMood > 0.01) {
            const sMix = stormMood * (activeSolarBucket === 'day' ? 0.68 : 0.42);
            skyZenithCol.lerp(stormZenithCol, sMix);
            skyHorizonCol.lerp(stormHorizonCol, sMix);
            skyNadirCol.lerp(stormNadirCol, sMix);
          }
          if (spaceFrac > 0.01) {
            skyZenithCol.lerp(spaceZenithCol, spaceFrac);
            skyHorizonCol.lerp(spaceHorizonCol, spaceFrac * 0.78);
          }
          simpleSky.setColors(skyZenithCol, skyHorizonCol, skyNadirCol);
        } else if (adv) {
          const u = adv.sky.material.uniforms;
          (u.rayleigh.value as number) = todPreset.rayleigh * (1 - spaceFrac * 0.88) * (1 - stormMood * 0.45);
          (u.turbidity.value as number) = todPreset.turbidity * (1 - spaceFrac * 0.72) + stormMood * 6.5;
          (u.cloudCoverage.value as number) = clamp(todPreset.cloudCoverage + stormMood * 0.42, 0, 0.95);
        }
      }

      simpleSky.mesh.position.copy(camera.position);
      if (adv) {
        adv.sky.position.copy(camera.position);
        ocean.position.set(camera.position.x, 0, camera.position.z);
      }
      nightSky.group.position.copy(camera.position);

      if (storm?.inRain) {
        const count = isSimple ? 64 : MAX_RAIN_STREAKS;
        const rainW = 70;
        const rainH = 44;
        const windTiltX = (windVec?.x ?? 0) * 0.08;
        const windTiltZ = (windVec?.z ?? 0) * 0.08;
        rainLines.visible = true;
        for (let i = 0; i < count; i++) {
          const seed = rainSeeds[i];
          const px = camera.position.x + (seed.rx - 0.5) * rainW;
          const pz = camera.position.z + (seed.rz - 0.5) * rainW;
          const yFrac = (((seed.ry - elapsedVisualTime * 0.85) % 1) + 1) % 1;
          const py = camera.position.y + (yFrac - 0.5) * rainH;
          const o = i * 6;
          rainPositions[o] = px;
          rainPositions[o + 1] = py;
          rainPositions[o + 2] = pz;
          rainPositions[o + 3] = px + windTiltX;
          rainPositions[o + 4] = py - 2.6;
          rainPositions[o + 5] = pz + windTiltZ;
        }
        rainGeo.setDrawRange(0, count * 2);
        rainPosAttr.needsUpdate = true;
        rainMat.opacity = clamp(0.18 + storm.intensityAtPlayer * 0.28, 0.15, 0.45);
      } else {
        rainLines.visible = false;
      }

      let projDirty = false;
      const desiredNear = effectiveCamMode === 'cockpit' ? 0.18 : 0.85;
      if (camera.near !== desiredNear) {
        camera.near = desiredNear;
        projDirty = true;
      }

      if (snapCamera) {
        if (Math.abs(camera.fov - desiredFov) > 0.02) {
          camera.fov = desiredFov;
          projDirty = true;
        }
      } else if (Math.abs(desiredFov - camera.fov) > 0.02) {
        const fovAlpha = 1 - Math.exp(-6 * lookDt);
        const nextFov = camera.fov + (desiredFov - camera.fov) * fovAlpha;
        camera.fov = Math.abs(desiredFov - nextFov) <= 0.02 ? desiredFov : nextFov;
        projDirty = true;
      }
      if (projDirty) {
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld();

      if (!isSimple && adv) {
        clouds.setSoftDepth(adv.depthTexture, camera.near, 6200, adv.bufW, adv.bufH, true);
        effects.setSoftDepth(adv.depthTexture, camera.near, 6200, adv.bufW, adv.bufH, true);
        setStormSoftDepth(adv.depthTexture, camera.near, 6200, adv.bufW, adv.bufH, true);

        const skySunDir = adv.sky.material.uniforms.sunPosition.value as THREE.Vector3;
        sunWorldPosVec.copy(camera.position).addScaledVector(skySunDir, 3200);
        sunWorldPosVec.project(camera);
        camFwdVec.set(0, 0, -1).applyQuaternion(camera.quaternion);
        const lookDot = Math.max(0, camFwdVec.dot(skySunDir));
        const elevGate = smoothstep(-0.06, 0.18, skySunDir.y) * (activeSolarBucket === 'night' ? 0 : 1);
        const sunInFront = sunWorldPosVec.z <= 1;
        const sunSx = sunWorldPosVec.x * 0.5 + 0.5;
        const sunSy = sunWorldPosVec.y * 0.5 + 0.5;
        const glare = sunInFront
          ? Math.pow(lookDot, 11.0) *
            elevGate *
            (1 - stormMood * 0.85) *
            0.2 *
            (activeSolarBucket === 'sunset' ? 1.55 : 1)
          : 0;
        const shaftStrength = sunInFront
          ? Math.pow(lookDot, 5.0) * elevGate * (1 - stormMood * 0.78) * (activeSolarBucket === 'sunset' ? 0.92 : 0.34)
          : 0;
        const aspect = viewportW / viewportH;
        const tanHalfFov = Math.tan(camera.fov * 0.5 * DEG2RAD);

        const dfxU = adv.depthFxMat.uniforms;
        dfxU.tDepth.value = adv.depthTexture;
        (dfxU.uNear.value as number) = camera.near;
        (dfxU.uFar.value as number) = 6200;
        (dfxU.uTanHalfFov.value as number) = tanHalfFov;
        (dfxU.uAspect.value as number) = aspect;
        (dfxU.uSunScreenPos.value as THREE.Vector2).set(sunSx, sunSy);
        (dfxU.uSunShaftStrength.value as number) = shaftStrength;

        const blurU = adv.depthFxBlurMat.uniforms;
        (blurU.uNear.value as number) = camera.near;
        (blurU.uFar.value as number) = 6200;

        const atmU = adv.atmosphericMat.uniforms;
        (atmU.uSunScreenPos.value as THREE.Vector2).set(sunSx, sunSy);
        (atmU.uSunColor.value as THREE.Color).setHex(todPreset.sunColor);
        (atmU.uSkyColor.value as THREE.Color).setHex(todPreset.oceanSky);
        (atmU.uHorizonColor.value as THREE.Color).setHex(todPreset.oceanHorizon);
        (atmU.uSunGlare.value as number) = glare;
        (atmU.uAspect.value as number) = aspect;
        (atmU.uVignette.value as number) = inAircraftCockpit ? 0.08 : 0.14;
        (atmU.uTime.value as number) = shaderTime;
        (atmU.uNear.value as number) = camera.near;
        (atmU.uFar.value as number) = 6200;
        (atmU.uCockpitView.value as number) = inAircraftCockpit ? 1 : 0;
        const cockpitRain = inAircraftCockpit && storm?.inRain ? clamp(0.35 + storm.intensityAtPlayer * 0.65, 0, 1) : 0;
        const airspeedNorm = clamp(state.airspeedKnots / 320, 0, 1);
        if (cockpitRain > 0.01) {
          cockpitRainPhase += dt * lerp(0.28, 1.55, airspeedNorm) * 4.5;
        } else {
          cockpitRainPhase = 0;
        }
        (atmU.uCockpitRain.value as number) = cockpitRain;
        (atmU.uRainPhase.value as number) = cockpitRainPhase;
        (atmU.uAirspeedNorm.value as number) = airspeedNorm;

        // Project active afterburner nozzle plume capsule for depth-gated screen-space heat shimmer
        const nozzles = activeVisual.heatNozzles;
        if (
          !inAircraftCockpit &&
          !hideAircraft &&
          !state.crashed &&
          nozzles &&
          nozzles.length > 0 &&
          burnerIntensity > 0.1
        ) {
          const firstNozzle = nozzles[0];
          heatNozzleStart
            .set(firstNozzle[0], firstNozzle[1], firstNozzle[2])
            .applyQuaternion(state.quaternion)
            .add(state.position);
          let bestDistSq = camera.position.distanceToSquared(heatNozzleStart);
          for (let i = 1; i < nozzles.length; i++) {
            const ni = nozzles[i];
            heatNozzleDir.set(ni[0], ni[1], ni[2]).applyQuaternion(state.quaternion).add(state.position);
            const dSq = camera.position.distanceToSquared(heatNozzleDir);
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              heatNozzleStart.copy(heatNozzleDir);
            }
          }
          const nozAngle = state.aircraftId === 'vtol' ? clamp(state.nozzleDeg ?? 0, 0, 90) * DEG2RAD : 0;
          heatNozzleDir.set(0, -Math.sin(nozAngle), Math.cos(nozAngle)).applyQuaternion(state.quaternion);
          heatNozzleEnd.copy(heatNozzleStart).addScaledVector(heatNozzleDir, 9.5);
          const camDist = camera.position.distanceTo(heatNozzleStart);
          heatNozzleStart.project(camera);
          heatNozzleEnd.project(camera);
          if (heatNozzleStart.z <= 1 && heatNozzleEnd.z <= 1 && camDist < 120) {
            (atmU.uHeatStart.value as THREE.Vector2).set(heatNozzleStart.x * 0.5 + 0.5, heatNozzleStart.y * 0.5 + 0.5);
            (atmU.uHeatEnd.value as THREE.Vector2).set(heatNozzleEnd.x * 0.5 + 0.5, heatNozzleEnd.y * 0.5 + 0.5);
            (atmU.uHeatRadius.value as number) = clamp(1.3 / Math.max(camDist, 6), 0.015, 0.085);
            (atmU.uHeatDepth.value as number) = heatNozzleStart.z * 0.5 + 0.5;
            (atmU.uHeatStrength.value as number) = clamp(burnerIntensity / 6, 0, 1);
          } else {
            (atmU.uHeatStrength.value as number) = 0;
          }
        } else {
          (atmU.uHeatStrength.value as number) = 0;
        }
      }

      if (!contextLost) {
        if (!isSimple && adv) {
          const prevAutoClear = renderer.autoClear;
          // Pass 1: Layer 0 scene into 4x MSAA target (resolves HDR color + DepthTexture)
          camera.layers.set(0);
          renderer.autoClear = true;
          renderer.setRenderTarget(adv.sceneTarget);
          renderer.render(scene, camera);

          // Pass 2: Half-res fused SSAO + occluded sun shafts, then 9-tap depth-bilateral blur
          adv.fsQuad.material = adv.depthFxMat;
          renderer.setRenderTarget(adv.aoShaftsTarget);
          adv.fsQuad.render(renderer);

          adv.depthFxBlurMat.uniforms.tDepthFx.value = adv.aoShaftsTarget.texture;
          adv.depthFxBlurMat.uniforms.tDepth.value = adv.depthTexture;
          adv.fsQuad.material = adv.depthFxBlurMat;
          renderer.setRenderTarget(adv.aoShaftsBlurTarget);
          adv.fsQuad.render(renderer);

          // Pass 3a: Apply SSAO onto opaque linear HDR scene pixels in compositeTarget
          adv.aoCompositeMat.uniforms.tColor.value = adv.sceneTarget.texture;
          adv.aoCompositeMat.uniforms.tDepth.value = adv.depthTexture;
          adv.aoCompositeMat.uniforms.tDepthFx.value = adv.aoShaftsBlurTarget.texture;
          adv.fsQuad.material = adv.aoCompositeMat;
          renderer.setRenderTarget(adv.compositeTarget);
          adv.fsQuad.render(renderer);

          // Pass 3b: Layer 1 depth-soft clouds, smoke/fire puffs & HUD combiner glass
          camera.layers.set(1);
          renderer.autoClear = false;
          renderer.render(scene, camera);
          camera.layers.set(0);

          // Pass 4: Selective HDR bloom blended additively into compositeTarget (CSS 1x)
          if (adv.bloomPass.enabled) {
            adv.bloomPass.render(renderer, null, adv.compositeTarget, dt, false);
          }

          // Pass 5: Final pass direct to screen (heat shimmer, god rays, AgX, grading & dithering)
          adv.atmosphericMat.uniforms.tDiffuse.value = adv.compositeTarget.texture;
          adv.atmosphericMat.uniforms.tDepth.value = adv.depthTexture;
          adv.atmosphericMat.uniforms.tDepthFx.value = adv.aoShaftsBlurTarget.texture;
          adv.fsQuad.material = adv.atmosphericMat;
          renderer.setRenderTarget(null);
          renderer.autoClear = true;
          adv.fsQuad.render(renderer);
          renderer.autoClear = prevAutoClear;
        } else {
          camera.layers.set(0);
          renderer.render(scene, camera);
        }
      }
    },

    resetCameraLook(immediate = true): void {
      recenterFreeLook(cameraLook, immediate);
      if (immediate) showcaseYaw = SHOWCASE_DEFAULT_YAW;
    },

    resetEffects(): void {
      effects.reset();
      for (const v of aircraftModelValues) v.resetState?.();
    },

    triggerFireworks(origin: THREE.Vector3, count = 5): void {
      effects.triggerFireworks(origin, count);
    },

    getCameraPosition(out: THREE.Vector3): THREE.Vector3 {
      return out.copy(camera.position);
    },

    projectToScreen(worldPos: THREE.Vector3, out: ProjectedScreenPoint): void {
      projVec.copy(worldPos).project(camera);
      const inFront = projVec.z >= -1 && projVec.z <= 1;
      const sx = (projVec.x * 0.5 + 0.5) * viewportW;
      const sy = (-projVec.y * 0.5 + 0.5) * viewportH;
      out.x = sx;
      out.y = sy;
      out.inFront = inFront;
      out.visible = inFront && sx >= 0 && sx <= viewportW && sy >= 0 && sy <= viewportH;
    },

    resize(width: number, height: number): void {
      viewportW = Math.max(1, width);
      viewportH = Math.max(1, height);
      camera.aspect = viewportW / viewportH;
      camera.updateProjectionMatrix();
      const pr = getQualityRenderConfig(activeQuality, window.devicePixelRatio || 1).pixelRatio;
      renderer.setPixelRatio(pr);
      renderer.setSize(viewportW, viewportH);
      if (adv) resizeAdvancedTargets(adv, pr);
    },

    dispose(): void {
      releaseActivePointer();
      listeners.abort();
      canvas.classList.remove('can-look', 'looking');
      for (const c of cockpitValues) {
        c.group.parent?.remove(c.group);
        c.dispose();
      }
      effects.dispose();
      airportVisuals.dispose();
      ambientVisuals.dispose();
      for (const g of Object.values(sharedCraftGeos)) g.dispose();
      carrierVisuals.dispose();
      refuelVisuals.dispose();
      landmarkVisuals.dispose();
      civilizationVisuals.dispose();
      worldLifeVisuals.dispose();
      disposeAdvancedPipeline();
      sun.dispose();
      scene.remove(terrain.mesh, scatter.group, alpineWater.group, clouds.group, nightSky.group, ocean);
      const excludeGeos = new Set<THREE.BufferGeometry>(Object.values(sidewinderGeos));
      excludeGeos.add(advStormPlaneGeo);
      const excludeMats = new Set<THREE.Material>([advStormCloudMat, advRainVirgaMat, rainShaftMat]);
      disposeObjectTree(scene, excludeMats, excludeGeos);
      for (const g of excludeGeos) g.dispose();
      for (const m of excludeMats) m.dispose();
      simpleOceanGeo.dispose();
      advOceanGeo.dispose();
      oceanCtrl.material.dispose();
      simpleOceanMat.dispose();
      terrain.dispose();
      scatter.dispose();
      alpineWater.dispose();
      clouds.dispose();
      nightSky.dispose();
      textures.dispose();
      renderer.dispose();
    },
  };
}
