import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { computeThrottleSplit, getAircraftDef, isJetClass, type AircraftId } from './aircraft';
import type { AmbientEvent, AmbientState } from './ambient';
import { createAirportVisuals } from './airportVisuals';
import { createAmbientVisuals } from './ambientVisuals';
import {
  CARRIER_DECK_Y,
  CARRIER_ID,
  carrierLocalToWorld,
  type CarrierState,
} from './carrier';
import { createCarrierVisuals } from './carrierVisuals';
import type { EjectionState } from './ejection';
import type { FailureState } from './failures';
import type { FirefightingEvent, FirefightingState } from './firefighting';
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
import {
  createEffectsManager,
  createSidewinderGeometries,
  createSidewinderVisual,
  type SmokePalette,
} from './effects';
import {
  clamp,
  createRng,
  DEG2RAD,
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
  addMesh,
  createExtrudedShape,
  createNavLightMaterials,
  createSharedCraftGeometries,
  disposeObjectTree,
  makeHaloMat,
} from './meshUtils';
import { getSurfaceHeight, type ControlInput, type FlightState } from './physics';
import type { RefuelState } from './refuel';
import { createRefuelVisuals } from './refuelVisuals';
import { createLandmarkVisuals } from './landmarkVisuals';
import {
  applyBoundedSkyRadiance,
  createAfterburnerMaterial,
  createAtmosphericPostShader,
  createCumulusCloudMaterial,
  createLandingBeamMaterial,
  createMachCone,
  createMountainWaterMaterial,
  createNightSkyExtras,
  createOceanShader,
  enhanceTerrainMaterial,
} from './shaders';
import {
  AIRFIELDS,
  ALPINE_CREEKS,
  ALPINE_TARNS,
  AREA_52_POS,
  getAirfieldAirportId,
  getAimOffset,
  getLocalRunwayCoords,
  getNearestAirfield,
  getRunwayNumber,
  getTerrainHeight,
  getTowerPosition,
  isOnArea52Strip,
  isOnPavedSurface,
  MONOLITH_POS,
  MT_PYRE_POS,
  sampleAlpineWater,
  TOWER_LOCAL_X,
  TOWER_LOCAL_Z,
  WORLD_SIZE,
  type AirfieldDef,
} from './terrain';
import { BLIMP_HANGAR_SPEC, HARBOR_STRUCTURES, LIGHTHOUSE_SPEC, type LandmarkState } from './landmarks';
import { createProceduralTextures } from './textures';
import type { MissionObjectiveView } from './missions';
import type { StormCellState } from './storm';
import type { WeaponEvent, WeaponSystemState } from './weapons';
import type { WorldLifeEvent, WorldLifeState } from './worldLife';
import { createWorldLifeVisuals } from './worldLifeVisuals';

export type CameraMode = 'chase' | 'cockpit' | 'tower';
type StaticTimeOfDay = 'day' | 'sunset' | 'night';
export type TimeOfDay = StaticTimeOfDay | 'live';
export type GraphicsQuality = 'simple' | 'advanced';

export const DEFAULT_GRAPHICS_QUALITY: GraphicsQuality = 'simple';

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

export function getQualityRenderConfig(
  quality: GraphicsQuality,
  devicePixelRatio = 1,
): QualityRenderConfig {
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
  yaw: number;       // rad (+ = look right)
  pitch: number;     // rad (+ = look up)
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
export function interpolateFlightPose(
  prev: PoseSnapshot,
  curr: FlightState,
  alpha: number,
  out: FlightState,
): void {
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
  out.rollDeg = lerp(prev.rollDeg, curr.rollDeg, t);
  out.altitudeFeet = lerp(prev.altitudeFeet, curr.altitudeFeet, t);
  out.aglFeet = lerp(prev.aglFeet, curr.aglFeet, t);
  outVel.copy(curr.velocity);
  outAng.copy(curr.angularVel);
}

const TERRAIN_SEGS = 220;
export const TERRAIN_GRID = TERRAIN_SEGS + 1;
export const TERRAIN_CELL = WORLD_SIZE / TERRAIN_SEGS;
const SHADOW_EXTENT_TIERS = [125, 190, 280, 360, 420] as const;
const SHADOW_MAP_SIZE = 2048;

export function encodeTerrainHeightByte(heightM: number): number {
  if (!Number.isFinite(heightM)) return 0;
  return clamp(Math.round(((heightM + 12) / 16) * 255), 0, 255);
}

export function computeAdaptiveShadowExtent(aglMeters: number): number {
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

export function applyFreeLookDrag(
  look: CameraLookState,
  mode: CameraMode,
  dx: number,
  dy: number,
): void {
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
    exposure: 0.76,
    turbidity: 1.7,
    rayleigh: 1.35,
    mieCoefficient: 0.0008,
    mieDirectionalG: 0.72,
    cloudCoverage: 0.34,
    cloudDensity: 0.38,
    showSunDisc: 1,
    fog: 0x7fb4dc,
    fogDensity: 0.000135,
    hemiSky: 0xc2e2fa,
    hemiGround: 0x35472c,
    hemiIntensity: 0.56,
    sunColor: 0xfff5e4,
    sunIntensity: 2.05,
    envIntensity: 0.55,
    oceanDeep: 0x072e4c,
    oceanShallow: 0x115c80,
    oceanSky: 0x3b84c2,
    oceanHorizon: 0x9ac6e4,
    oceanGlitter: 0.78,
    cloudTop: 0xf8fafc,
    cloudMid: 0xd8e6f3,
    cloudBase: 0x9cb4cc,
    cloudOpacity: 0.74,
    landingLight: 0,
    windowGlow: 0.05,
    runwayGlowBoost: 0.0,
    haloOpacity: 0.12,
  },
  sunset: {
    skySunDir: [-0.86, 0.095, -0.35],
    lightDir: [-0.86, 0.16, -0.35],
    exposure: 0.84,
    turbidity: 6.5,
    rayleigh: 2.35,
    mieCoefficient: 0.0065,
    mieDirectionalG: 0.84,
    cloudCoverage: 0.4,
    cloudDensity: 0.44,
    showSunDisc: 1,
    fog: 0xc2704a,
    fogDensity: 0.0003,
    hemiSky: 0xffb380,
    hemiGround: 0x2d2326,
    hemiIntensity: 0.56,
    sunColor: 0xff8a3c,
    sunIntensity: 1.95,
    envIntensity: 0.68,
    oceanDeep: 0x0f273c,
    oceanShallow: 0x26536b,
    oceanSky: 0x624d6e,
    oceanHorizon: 0xdf8252,
    oceanGlitter: 1.4,
    cloudTop: 0xffc08c,
    cloudMid: 0xd67c6a,
    cloudBase: 0x5f4d68,
    cloudOpacity: 0.72,
    landingLight: 1.4,
    windowGlow: 1.8,
    runwayGlowBoost: 1.8,
    haloOpacity: 0.68,
  },
  night: {
    skySunDir: [-0.4, -0.22, -0.5],
    lightDir: [-0.4, 0.72, -0.5],
    exposure: 1.05,
    turbidity: 2.0,
    rayleigh: 0.6,
    mieCoefficient: 0.003,
    mieDirectionalG: 0.75,
    cloudCoverage: 0.18,
    cloudDensity: 0.28,
    showSunDisc: 0,
    fog: 0x070d1a,
    fogDensity: 0.00038,
    hemiSky: 0x1e2d48,
    hemiGround: 0x090f1d,
    hemiIntensity: 0.46,
    sunColor: 0x93c5fd,
    sunIntensity: 0.68,
    envIntensity: 0.58,
    oceanDeep: 0x040d18,
    oceanShallow: 0x0a2138,
    oceanSky: 0x0b162a,
    oceanHorizon: 0x13223b,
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
  if (p < 0.50) {
    const t = (p - 0.34) / 0.16;
    return { a: 'day', b: 'sunset', t, dominant: t < 0.5 ? 'day' : 'sunset', duskNightFrac: t * 0.65 };
  }
  if (p < 0.60) {
    const t = (p - 0.50) / 0.10;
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
    color.setHex(0x365b36);
    color.lerp(_terrTargetCol.setHex(0x334155), smoothstep(55, 115, y));
    if (pyreDist < MT_PYRE_POS.craterRadius && y < 275) {
      color.lerp(_terrTargetCol.setHex(0x9a3412), 1 - smoothstep(230, 275, y));
      color.lerp(_terrTargetCol.setHex(0xf97316), 1 - smoothstep(145, 210, y));
    }
  } else {
    const hVar = y + (nMacro - 0.5) * 24 + (nMid - 0.5) * 8;
    color.setHex(0xb39f76);
    const meadowBlend = smoothstep(1.2, 6.8, y + (nMid - 0.5) * 2.5);
    color.lerp(_terrTargetCol.setHex(0x416e3a), meadowBlend);
    color.lerp(_terrTargetCol.setHex(0x325c2f), meadowBlend * nMacro * 0.65);
    color.lerp(_terrTargetCol.setHex(0x234825), smoothstep(42, 98, hVar));
    color.lerp(_terrTargetCol.setHex(0x5b5d54), smoothstep(190, 275, hVar));

    const cliffMix = smoothstep(0.11, 0.32, slope) * smoothstep(3.0, 14, y);
    color.lerp(_terrTargetCol.setHex(0x52565f), cliffMix);

    const snowAlt = smoothstep(285, 365, hVar) * (1 - smoothstep(0.15, 0.34, slope));
    color.lerp(_terrTargetCol.setHex(0xe5eef6), snowAlt);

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
  colors: Float32Array,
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
    evalColor(idx);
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
      colors[dst3] = colors[src3];
      colors[dst3 + 1] = colors[src3 + 1];
      colors[dst3 + 2] = colors[src3 + 2];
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

function createTerrainUpdater(terrainDetail: THREE.Texture): {
  mesh: THREE.Mesh;
  heightTexture: THREE.DataTexture;
  getAnchorX(): number;
  getAnchorZ(): number;
  recenterIfNeeded(x: number, z: number): boolean;
  setSimpleMode(simple: boolean): void;
  updateShader: (env: Parameters<ReturnType<typeof enhanceTerrainMaterial>['update']>[0]) => void;
  dispose(): void;
} {
  const geom = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, TERRAIN_SEGS, TERRAIN_SEGS);
  geom.rotateX(-Math.PI / 2);

  const pos = geom.attributes.position;
  const localXZ = new Float32Array(pos.count * 2);
  const heights = new Float32Array(pos.count);
  const heightBytes = new Uint8Array(pos.count);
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
    heightBytes,
    TERRAIN_GRID,
    TERRAIN_GRID,
    THREE.RedFormat,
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
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.0,
    envMapIntensity: 0.55,
  });
  const shaderCtrl = enhanceTerrainMaterial(advancedMat);

  const mesh = new THREE.Mesh(geom, simpleMat);
  mesh.receiveShadow = false;

  const tmpColor = new THREE.Color();
  let anchorX = 0;
  let anchorZ = 0;
  const detailRepeat = terrainDetail.repeat.x || 56;

  function applyAnchor(ax: number, az: number, dxCells: number, dzCells: number): void {
    anchorX = ax;
    anchorZ = az;
    mesh.position.set(ax, 0, az);
    terrainDetail.offset.set(
      (((ax * detailRepeat) / WORLD_SIZE) % 1 + 1) % 1,
      (((-az * detailRepeat) / WORLD_SIZE) % 1 + 1) % 1,
    );
    updateTerrainGrid(
      heights,
      colors,
      normals,
      localXZ,
      TERRAIN_GRID,
      TERRAIN_CELL,
      dxCells,
      dzCells,
      ax,
      az,
      tmpColor,
      heightBytes,
    );
    for (let i = 0; i < heights.length; i++) {
      pos.setY(i, heights[i]);
    }
    pos.needsUpdate = true;
    colAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    heightTexture.needsUpdate = true;
  }

  applyAnchor(0, 0, TERRAIN_GRID, TERRAIN_GRID);

  return {
    mesh,
    heightTexture,
    getAnchorX: () => anchorX,
    getAnchorZ: () => anchorZ,
    recenterIfNeeded(x: number, z: number): boolean {
      if (Math.abs(x - anchorX) >= TERRAIN_CELL || Math.abs(z - anchorZ) >= TERRAIN_CELL) {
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
      mesh.material = simple ? simpleMat : advancedMat;
      mesh.receiveShadow = !simple;
    },
    updateShader(env): void {
      shaderCtrl.update(env);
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

function isClearGroundSpot(x: number, z: number): boolean {
  if (isOnPavedSurface(x, z) || isOnArea52Strip(x, z) || sampleAlpineWater(x, z) !== null) return false;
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
  if (Math.hypot(x - MT_PYRE_POS.x, z - MT_PYRE_POS.z) < 340) return false;
  if (Math.hypot(x - AREA_52_POS.x, z - AREA_52_POS.z) < 230) return false;
  if (Math.hypot(x - BLIMP_HANGAR_SPEC.cx, z - BLIMP_HANGAR_SPEC.cz) < 88) return false;
  for (const hs of HARBOR_STRUCTURES) {
    if (Math.hypot(x - hs.x, z - hs.z) < 16) return false;
  }
  return true;
}

interface MeshAccumulator {
  pos: number[];
  norm: number[];
  col: number[];
  idx: number[];
}

function appendConeLayer(
  acc: MeshAccumulator,
  yBase: number,
  radius: number,
  height: number,
  segs: number,
  ox: number,
  oz: number,
  colBase: number,
  colTip: number,
): void {
  const baseIdx = acc.pos.length / 3;
  const tipIdx = baseIdx + segs;
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const jitter = 0.88 + 0.22 * (((i * 37 + Math.round(yBase * 10)) % 7) / 6);
    const px = ox + Math.cos(a) * radius * jitter;
    const pz = oz + Math.sin(a) * radius * jitter;
    acc.pos.push(px, yBase, pz);
    acc.norm.push(Math.cos(a) * 0.85, 0.45, Math.sin(a) * 0.85);
    acc.col.push(colBase, colBase, colBase);
  }
  acc.pos.push(ox, yBase + height, oz);
  acc.norm.push(0, 1, 0);
  acc.col.push(colTip, colTip, colTip);
  for (let i = 0; i < segs; i++) {
    const next = (i + 1) % segs;
    acc.idx.push(baseIdx + next, baseIdx + i, tipIdx);
  }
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
      acc.norm.push(vx, vy, vz);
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
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(acc.col, 3));
  geo.setIndex(acc.idx);
  geo.computeVertexNormals();
  return geo;
}

function createPineCrownGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], norm: [], col: [], idx: [] };
  appendConeLayer(acc, 0.0, 2.75, 3.6, 7, 0.0, 0.0, 0.56, 0.84);
  appendConeLayer(acc, 2.1, 2.25, 3.5, 7, 0.08, -0.06, 0.68, 0.94);
  appendConeLayer(acc, 4.1, 1.55, 3.4, 7, -0.05, 0.05, 0.78, 1.05);
  return finalizeCustomGeo(acc);
}

function createBroadCrownGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], norm: [], col: [], idx: [] };
  appendBlobCluster(
    acc,
    [
      [0.0, 0.0, 0.0, 2.15, 1.85, 2.1, 0.92],
      [-1.05, -0.35, 0.65, 1.45, 1.25, 1.45, 0.84],
      [1.0, -0.15, -0.65, 1.5, 1.35, 1.4, 0.96],
      [0.15, 1.05, 0.2, 1.35, 1.15, 1.35, 1.05],
    ],
    0.18,
  );
  return finalizeCustomGeo(acc);
}

function createBushGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], norm: [], col: [], idx: [] };
  appendBlobCluster(
    acc,
    [
      [0.0, 0.45, 0.0, 1.15, 0.72, 1.1, 0.92],
      [-0.65, 0.35, 0.4, 0.82, 0.56, 0.8, 0.82],
      [0.65, 0.38, -0.32, 0.86, 0.58, 0.84, 0.96],
    ],
    0.24,
  );
  return finalizeCustomGeo(acc);
}

function createCragRockGeo(): THREE.BufferGeometry {
  const acc: MeshAccumulator = { pos: [], norm: [], col: [], idx: [] };
  appendBlobCluster(
    acc,
    [
      [0.0, 0.25, 0.0, 1.45, 1.05, 1.3, 0.95],
      [0.55, 0.0, 0.35, 0.85, 0.65, 0.8, 0.86],
    ],
    0.45,
  );
  return finalizeCustomGeo(acc);
}

function createGroundScatter(): {
  group: THREE.Group;
  setSimpleMode(simple: boolean): void;
  dispose(): void;
} {
  const group = new THREE.Group();
  const rand = createRng(1337);
  const conifers: Array<{ x: number; y: number; z: number; scale: number }> = [];
  const broadleaf: Array<{ x: number; y: number; z: number; scale: number; squash: number }> = [];
  const bushes: Array<{ x: number; y: number; z: number; scale: number }> = [];
  const boulders: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; pitch: number }> = [];

  const boxes = [
    { cx: 0, cz: 0, rx: 1750, rz: 1750, conifer: 2600, broad: 950, bush: 1500, rock: 450, isOuter: false },
    { cx: AIRFIELDS[1].cx, cz: AIRFIELDS[1].cz, rx: 1000, rz: 950, conifer: 800, broad: 260, bush: 450, rock: 160, isOuter: false },
    { cx: 0, cz: 0, rx: 4600, rz: 4600, conifer: 1000, broad: 220, bush: 350, rock: 180, isOuter: true },
  ];

  for (const box of boxes) {
    let cPlaced = 0;
    let bPlaced = 0;
    let uPlaced = 0;
    let rPlaced = 0;
    let attempts = 0;
    const maxAttempts = (box.conifer + box.broad + box.bush + box.rock) * 14;
    while (
      (cPlaced < box.conifer || bPlaced < box.broad || uPlaced < box.bush || rPlaced < box.rock) &&
      attempts < maxAttempts
    ) {
      attempts++;
      const x = box.cx + (rand() - 0.5) * 2 * box.rx;
      const z = box.cz + (rand() - 0.5) * 2 * box.rz;
      if (box.isOuter && Math.hypot(x, z) < 2900) continue;
      if (!isClearGroundSpot(x, z)) continue;

      const y = getTerrainHeight(x, z);
      if (y < 0.6) continue;

      const slope = estimateTerrainSlope(x, z);
      const grove = 0.5 + 0.5 * Math.sin(x * 0.0052 + 0.4) * Math.cos(z * 0.0049 - 0.8);

      if (rPlaced < box.rock && ((y < 4.5 && slope < 0.3) || (y > 140 && y < 480 && slope > 0.14))) {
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

      if (rand() > 0.3 + 0.7 * grove) continue;

      if (uPlaced < box.bush && y >= 3.0 && y <= 215 && slope < 0.28 && rand() < 0.34) {
        bushes.push({ x, y, z, scale: 0.65 + rand() * 0.85 });
        uPlaced++;
      } else if (bPlaced < box.broad && y >= 3.5 && y <= 115 && slope < 0.22 && rand() < 0.36) {
        broadleaf.push({ x, y, z, scale: 0.72 + rand() * 0.82, squash: 0.76 + rand() * 0.28 });
        bPlaced++;
      } else if (cPlaced < box.conifer && y >= 5.5 && y <= 290 && slope < 0.32) {
        const altScale = lerp(1.1, 0.74, smoothstep(140, 290, y));
        conifers.push({ x, y, z, scale: (0.72 + rand() * 0.92) * altScale });
        cPlaced++;
      }
    }
  }

  // Extra boulders and lush shrubs framing alpine creek & tarn banks
  for (const creek of ALPINE_CREEKS) {
    for (let s = 0; s < creek.points.length - 1; s++) {
      const [ax, az] = creek.points[s];
      const [bx, bz] = creek.points[s + 1];
      for (let k = 0; k < 5; k++) {
        const t = rand();
        const side = rand() < 0.5 ? -1 : 1;
        const dist = creek.widthM * (0.68 + rand() * 0.75);
        const rx = lerp(ax, bx, t) + side * dist * 0.75 + (rand() - 0.5) * 5;
        const rz = lerp(az, bz, t) - side * dist * 0.65 + (rand() - 0.5) * 5;
        if (sampleAlpineWater(rx, rz) !== null) continue;
        const ry = getTerrainHeight(rx, rz);
        if (ry < 1.2) continue;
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
    }
  }

  const trunkGeo = new THREE.CylinderGeometry(0.24, 0.44, 3.0, 6);
  const pineCrownGeo = createPineCrownGeo();
  const broadCrownGeo = createBroadCrownGeo();
  const bushGeo = createBushGeo();
  const rockGeo = createCragRockGeo();

  const trunkSimpleMat = new THREE.MeshLambertMaterial({ color: 0x52341e });
  const trunkAdvMat = new THREE.MeshStandardMaterial({ color: 0x52341e, roughness: 0.94, metalness: 0 });
  const foliageSimpleMat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  const foliageAdvMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.88, metalness: 0 });
  const rockSimpleMat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, flatShading: true });
  const rockAdvMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.9, metalness: 0.04 });

  const trunks = new THREE.InstancedMesh(trunkGeo, trunkSimpleMat, conifers.length);
  const pineCrowns = new THREE.InstancedMesh(pineCrownGeo, foliageSimpleMat, conifers.length);
  const broadTrunks = new THREE.InstancedMesh(trunkGeo, trunkSimpleMat, broadleaf.length);
  const broadCrowns = new THREE.InstancedMesh(broadCrownGeo, foliageSimpleMat, broadleaf.length);
  const shrubMeshes = new THREE.InstancedMesh(bushGeo, foliageSimpleMat, bushes.length);
  const rocks = new THREE.InstancedMesh(rockGeo, rockSimpleMat, boulders.length);

  const shadowMeshes = [trunks, pineCrowns, broadTrunks, broadCrowns, shrubMeshes, rocks];
  const receiveMeshes = [pineCrowns, broadCrowns, shrubMeshes, rocks];
  for (const m of shadowMeshes) {
    m.castShadow = false;
    m.receiveShadow = false;
  }

  const coniferPalette = [0x1a3f24, 0x224c2a, 0x2b5930, 0x16351f, 0x316236];
  const broadPalette = [0x36672e, 0x477736, 0x2c5628, 0x628034, 0x7b7c2d];
  const bushPalette = [0x325e2c, 0x457435, 0x527a38, 0x2a5026];
  const rockPalette = [0x596270, 0x6c6761, 0x4f4c48, 0x7e8794];
  const dummy = new THREE.Object3D();
  const c = new THREE.Color();

  conifers.forEach((t, i) => {
    const yaw = (i * 1.7) % (Math.PI * 2);
    dummy.position.set(t.x, t.y + 1.45 * t.scale, t.z);
    dummy.scale.setScalar(t.scale);
    dummy.rotation.set(0, yaw, 0);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);

    dummy.position.set(t.x, t.y + 2.4 * t.scale, t.z);
    dummy.updateMatrix();
    pineCrowns.setMatrixAt(i, dummy.matrix);

    c.setHex(coniferPalette[i % coniferPalette.length]).multiplyScalar(0.86 + 0.28 * (((i * 37) % 10) / 10));
    pineCrowns.setColorAt(i, c);
  });

  broadleaf.forEach((t, i) => {
    const yaw = (i * 2.3) % (Math.PI * 2);
    dummy.position.set(t.x, t.y + 1.45 * t.scale, t.z);
    dummy.scale.set(t.scale * 0.9, t.scale, t.scale * 0.9);
    dummy.rotation.set(0, yaw, 0);
    dummy.updateMatrix();
    broadTrunks.setMatrixAt(i, dummy.matrix);

    dummy.position.set(t.x, t.y + 4.15 * t.scale, t.z);
    dummy.scale.set(t.scale * 1.08, t.scale * t.squash, t.scale * 1.04);
    dummy.updateMatrix();
    broadCrowns.setMatrixAt(i, dummy.matrix);

    c.setHex(broadPalette[i % broadPalette.length]).multiplyScalar(0.88 + 0.24 * (((i * 29) % 10) / 10));
    broadCrowns.setColorAt(i, c);
  });

  bushes.forEach((u, i) => {
    dummy.position.set(u.x, u.y - 0.1 * u.scale, u.z);
    dummy.scale.set(u.scale * 1.15, u.scale * 0.85, u.scale * 1.15);
    dummy.rotation.set(0, (i * 2.9) % (Math.PI * 2), 0);
    dummy.updateMatrix();
    shrubMeshes.setMatrixAt(i, dummy.matrix);

    c.setHex(bushPalette[i % bushPalette.length]).multiplyScalar(0.86 + 0.24 * (((i * 23) % 10) / 10));
    shrubMeshes.setColorAt(i, c);
  });

  boulders.forEach((b, i) => {
    dummy.position.set(b.x, b.y + b.sy * 0.25, b.z);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.rotation.set(b.pitch, b.yaw, 0);
    dummy.updateMatrix();
    rocks.setMatrixAt(i, dummy.matrix);

    c.setHex(rockPalette[i % rockPalette.length]).multiplyScalar(0.84 + 0.28 * (((i * 19) % 10) / 10));
    rocks.setColorAt(i, c);
  });

  const simpleConiferCount = Math.min(1600, conifers.length);
  const simpleBroadCount = Math.min(520, broadleaf.length);
  const simpleBushCount = Math.min(800, bushes.length);
  const simpleRockCount = Math.min(280, boulders.length);

  const applySimpleCounts = (simple: boolean): void => {
    const cCount = simple ? simpleConiferCount : conifers.length;
    const bCount = simple ? simpleBroadCount : broadleaf.length;
    const uCount = simple ? simpleBushCount : bushes.length;
    const rCount = simple ? simpleRockCount : boulders.length;
    trunks.count = cCount;
    pineCrowns.count = cCount;
    broadTrunks.count = bCount;
    broadCrowns.count = bCount;
    shrubMeshes.count = uCount;
    rocks.count = rCount;
  };
  applySimpleCounts(true);

  group.add(trunks, pineCrowns, broadTrunks, broadCrowns, shrubMeshes, rocks);
  return {
    group,
    setSimpleMode(simple: boolean): void {
      applySimpleCounts(simple);
      const tMat = simple ? trunkSimpleMat : trunkAdvMat;
      const fMat = simple ? foliageSimpleMat : foliageAdvMat;
      trunks.material = tMat;
      broadTrunks.material = tMat;
      pineCrowns.material = fMat;
      broadCrowns.material = fMat;
      shrubMeshes.material = fMat;
      rocks.material = simple ? rockSimpleMat : rockAdvMat;
      for (const m of shadowMeshes) m.castShadow = !simple;
      for (const m of receiveMeshes) m.receiveShadow = !simple;
    },
    dispose(): void {
      for (const m of shadowMeshes) m.dispose();
      trunkGeo.dispose();
      pineCrownGeo.dispose();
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

function createAlpineWaterFeatures(): {
  group: THREE.Group;
  material: THREE.ShaderMaterial;
  dispose(): void;
} {
  const group = new THREE.Group();
  const material = createMountainWaterMaterial();
  const geos: THREE.BufferGeometry[] = [];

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
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(tarn.cx, tarn.waterY, tarn.cz);
    group.add(mesh);
    geos.push(geo);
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
          idx.push(prev, cur, prev + 1, prev + 1, cur, cur + 1);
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
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    group.add(mesh);
    geos.push(geo);
  }

  return {
    group,
    material,
    dispose(): void {
      for (const g of geos) g.dispose();
      material.dispose();
    },
  };
}

function createAirfieldGroup(
  af: AirfieldDef,
  textures: ReturnType<typeof createProceduralTextures>,
  windowMat: THREE.MeshStandardMaterial,
  edgeLightMaterials: { white: THREE.MeshBasicMaterial; green: THREE.MeshBasicMaterial; red: THREE.MeshBasicMaterial },
  haloMaterials: { white: THREE.SpriteMaterial; green: THREE.SpriteMaterial; red: THREE.SpriteMaterial },
): { group: THREE.Group; visual: AirfieldVisual } {
  const group = new THREE.Group();
  group.position.set(af.cx, af.elevation, af.cz);
  group.rotation.y = -af.headingDeg * DEG2RAD;

  const isPrimaryVly = af.id === 'VLY';
  const layerBase = isPrimaryVly ? 0.07 : 0;
  const rwyMat = new THREE.MeshStandardMaterial({
    map: textures.runwayAlbedo,
    bumpMap: textures.runwayBump,
    bumpScale: 0.06,
    roughness: 0.88,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: isPrimaryVly ? -3 : -1,
    polygonOffsetUnits: -1,
  });
  addBox(
    group,
    af.width,
    0.12,
    af.length,
    new THREE.MeshStandardMaterial({ color: 0x23272e, roughness: 0.9 }),
    0,
    layerBase - 0.02,
    0,
    false,
    true,
  );

  const deckGeo = new THREE.PlaneGeometry(af.width, af.length);
  deckGeo.rotateX(-Math.PI / 2);
  const uv = deckGeo.attributes.uv;
  const repeatY = Math.max(4, Math.round(af.length / 40));
  for (let i = 0; i < uv.count; i++) {
    uv.setY(i, i < 2 ? repeatY : 0);
  }
  uv.needsUpdate = true;
  addMesh(group, deckGeo, rwyMat, 0, 0.065 + layerBase, 0, false, true);

  // Rubber touchdown skid marks at both runway aiming points
  const skidMat = new THREE.MeshBasicMaterial({
    map: textures.runwaySkid,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: isPrimaryVly ? -4 : -2,
    polygonOffsetUnits: -2,
  });
  const skidGeo = new THREE.PlaneGeometry(af.width * 0.65, 90);
  skidGeo.rotateX(-Math.PI / 2);
  const aimZ = getAimOffset(af);
  const skidY = 0.085 + layerBase;
  addMesh(group, skidGeo, skidMat, 0, skidY, aimZ);
  const recSkid = addMesh(group, skidGeo, skidMat, 0, skidY, -aimZ);
  recSkid.rotation.y = Math.PI;

  const stripeMat = new THREE.MeshStandardMaterial({
    color: 0xdbe3ec,
    roughness: 0.85,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: isPrimaryVly ? -5 : -2,
    polygonOffsetUnits: -3,
  });
  const stripeY = 0.105 + layerBase;
  const dashGeo = new THREE.PlaneGeometry(0.9, 18);
  dashGeo.rotateX(-Math.PI / 2);
  for (let z = -af.length / 2 + 55; z <= af.length / 2 - 55; z += 38) {
    addMesh(group, dashGeo, stripeMat, 0, stripeY, z, false, true);
  }

  const keyGeo = new THREE.PlaneGeometry(1.5, 20);
  keyGeo.rotateX(-Math.PI / 2);
  for (const endZ of [-af.length / 2 + 24, af.length / 2 - 24]) {
    for (let x = -(af.width / 2 - 5); x <= af.width / 2 - 5; x += 4) {
      if (Math.abs(x) >= 1) addMesh(group, keyGeo, stripeMat, x, stripeY, endZ, false, true);
    }
  }

  // ICAO aiming point blocks + painted runway threshold numerals
  const aimBlockGeo = new THREE.PlaneGeometry(Math.max(1.8, af.width * 0.085), 24);
  aimBlockGeo.rotateX(-Math.PI / 2);
  for (const az of [aimZ, -aimZ]) {
    for (const side of [-1, 1] as const) {
      addMesh(group, aimBlockGeo, stripeMat, side * af.width * 0.24, stripeY, az, false, true);
    }
  }
  const numGeo = new THREE.PlaneGeometry(Math.min(18, af.width * 0.42), 18);
  numGeo.rotateX(-Math.PI / 2);
  const addThresholdNumber = (label: string, zPos: number, rotY: number): void => {
    const numMat = new THREE.MeshBasicMaterial({
      map: textures.getRunwayNumberTexture(label),
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: isPrimaryVly ? -6 : -3,
      polygonOffsetUnits: -3,
    });
    const m = addMesh(group, numGeo, numMat, 0, stripeY + 0.01, zPos);
    m.rotation.y = rotY;
  };
  addThresholdNumber(getRunwayNumber(af.headingDeg), af.length / 2 - 52, 0);
  addThresholdNumber(getRunwayNumber((af.headingDeg + 180) % 360), -af.length / 2 + 52, Math.PI);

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

  for (let z = -af.length / 2; z <= af.length / 2; z += 80) {
    for (const side of [-1, 1]) {
      const lx = side * (af.width / 2 + 1);
      if (insideOtherRunway(lx, z)) continue;
      addMesh(group, edgeGeo, edgeLightMaterials.white, lx, 0.25, z);
      const halo = new THREE.Sprite(haloMaterials.white);
      halo.position.set(lx, 0.45, z);
      halo.scale.setScalar(3.4);
      group.add(halo);
    }
  }
  for (let x = -af.width / 2; x <= af.width / 2; x += 6) {
    addMesh(group, edgeGeo, edgeLightMaterials.green, x, 0.3, af.length / 2 + 1);
    const gh = new THREE.Sprite(haloMaterials.green);
    gh.position.set(x, 0.48, af.length / 2 + 1);
    gh.scale.setScalar(3.6);
    group.add(gh);

    addMesh(group, edgeGeo, edgeLightMaterials.red, x, 0.3, -af.length / 2 - 1);
    const rh = new THREE.Sprite(haloMaterials.red);
    rh.position.set(x, 0.48, -af.length / 2 - 1);
    rh.scale.setScalar(3.6);
    group.add(rh);
  }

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
    addMesh(towerGroup, new THREE.CylinderGeometry(5.0, 4.1, 1.3, 12), towerRibMat, TOWER_LOCAL_X, 21.4, TOWER_LOCAL_Z, true, true);
    addMesh(towerGroup, new THREE.CylinderGeometry(5.45, 4.4, 3.8, 12), windowMat, TOWER_LOCAL_X, 24.0, TOWER_LOCAL_Z, true, false);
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
    addMesh(towerGroup, new THREE.CylinderGeometry(5.95, 5.55, 0.65, 12), hangarMat, TOWER_LOCAL_X, 26.2, TOWER_LOCAL_Z, true, true);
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

function createClouds(cloudPuff: THREE.CanvasTexture): {
  group: THREE.Group;
  material: THREE.ShaderMaterial;
  setSimpleMode(simple: boolean): void;
  update(focusX: number, focusZ: number): void;
  dispose(): void;
} {
  const group = new THREE.Group();
  const CLUSTER_COUNT = 64;
  const PUFFS_PER_CLUSTER = 8;
  const TOTAL_PUFFS = CLUSTER_COUNT * PUFFS_PER_CLUSTER;
  const WRAP_SPAN = 4200;

  const puffGeo = new THREE.PlaneGeometry(2, 2);
  const puffData = new Float32Array(TOTAL_PUFFS * 4);
  const puffAttr = new THREE.InstancedBufferAttribute(puffData, 4);
  puffGeo.setAttribute('aPuffData', puffAttr);

  const material = createCumulusCloudMaterial(cloudPuff);
  const mesh = new THREE.InstancedMesh(puffGeo, material, TOTAL_PUFFS);
  mesh.frustumCulled = false;

  interface PuffLocal {
    idx: number;
    dx: number;
    dy: number;
    dz: number;
    sx: number;
    sy: number;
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

  for (let c = 0; c < CLUSTER_COUNT; c++) {
    clusters.push({
      x: (rand() - 0.5) * WRAP_SPAN,
      y: 460 + rand() * 380,
      z: (rand() - 0.5) * WRAP_SPAN,
      puffs: [],
    });
  }

  for (let p = 0; p < PUFFS_PER_CLUSTER; p++) {
    for (let c = 0; c < CLUSTER_COUNT; c++) {
      const idx = p * CLUSTER_COUNT + c;
      const cl = clusters[c];
      const yOff = p === 0 ? 0 : (rand() - 0.35) * 28;
      const dx = p === 0 ? 0 : (rand() - 0.5) * 96;
      const dz = p === 0 ? 0 : (rand() - 0.5) * 76;
      const sx = (68 + rand() * 74) * 0.5;
      const sy = (32 + rand() * 28) * 0.5;
      cl.puffs.push({ idx, dx, dy: yOff, dz, sx, sy });

      const o = idx * 4;
      puffData[o] = (rand() - 0.5) * 0.6;
      puffData[o + 1] = clamp((yOff + 14) / 30, 0, 1);
      puffData[o + 2] = rand();
      puffData[o + 3] = 1;

      dummy.position.set(cl.x + dx, cl.y + yOff, cl.z + dz);
      dummy.scale.set(sx, sy, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(idx, dummy.matrix);
    }
  }
  mesh.instanceMatrix.needsUpdate = true;

  const SIMPLE_PUFFS = 40;
  let isSimpleMode = true;
  let dirtyAll = true;
  mesh.count = SIMPLE_PUFFS;
  (material.uniforms.uSimple.value as number) = 1;
  group.add(mesh);

  const syncCluster = (cl: CloudCluster, limitPuffs: number): void => {
    for (let p = 0; p < limitPuffs; p++) {
      const pf = cl.puffs[p];
      dummy.position.set(cl.x + pf.dx, cl.y + pf.dy, cl.z + pf.dz);
      dummy.scale.set(pf.sx, pf.sy, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(pf.idx, dummy.matrix);
    }
  };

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
    update(focusX: number, focusZ: number): void {
      let dirty = dirtyAll;
      const limitPuffs = isSimpleMode ? 1 : PUFFS_PER_CLUSTER;
      const countLimit = isSimpleMode ? SIMPLE_PUFFS : CLUSTER_COUNT;
      for (let c = 0; c < CLUSTER_COUNT; c++) {
        const cl = clusters[c];
        const nx = wrapCoord(cl.x, focusX, WRAP_SPAN);
        const nz = wrapCoord(cl.z, focusZ, WRAP_SPAN);
        if (dirtyAll || nx !== cl.x || nz !== cl.z) {
          cl.x = nx;
          cl.z = nz;
          if (c < countLimit) {
            syncCluster(cl, limitPuffs);
            dirty = true;
          }
        }
      }
      dirtyAll = false;
      if (dirty) {
        mesh.instanceMatrix.needsUpdate = true;
      }
    },
    dispose(): void {
      mesh.dispose();
      puffGeo.dispose();
      material.dispose();
    },
  };
}

interface LandingLightAssembly {
  setPower(intensity: number, showBeam: boolean): void;
}

interface AircraftVisual {
  root: THREE.Group;
  cabinHideable: THREE.Object3D[];
  canopyMesh?: THREE.Object3D;
  cockpit: CockpitInterior;
  landingLight: LandingLightAssembly;
  resetState?: () => void;
  updateVisuals(
    state: FlightState,
    input: ControlInput | undefined,
    dt: number,
    elapsed: number,
    weapons?: WeaponSystemState,
    inCockpit?: boolean,
    failures?: FailureState,
  ): void;
}

function createLandingLight(
  root: THREE.Object3D,
  y: number,
  z: number,
  distance: number,
  targetY: number,
  targetZ: number,
): LandingLightAssembly {
  const light = new THREE.SpotLight(0xfffbeb, 0, distance, Math.PI / 7, 0.45, 1.1);
  light.position.set(0, y, z);
  const target = new THREE.Object3D();
  target.position.set(0, targetY, targetZ);
  root.add(target, light);
  light.target = target;

  const beamGeo = new THREE.CylinderGeometry(0.18, 4.2, 42, 16, 1, true);
  beamGeo.rotateX(Math.PI / 2);
  beamGeo.translate(0, 0, -21);
  const beamMat = createLandingBeamMaterial();
  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.position.set(0, y, z);
  beamMesh.rotation.x = Math.atan2(targetY - y, Math.abs(targetZ - z));
  beamMesh.visible = false;
  root.add(beamMesh);

  return {
    setPower(intensity: number, showBeam: boolean): void {
      light.intensity = intensity;
      const beamAlpha = showBeam && intensity > 0.35 ? clamp(intensity * 0.032, 0, 0.16) : 0;
      beamMesh.visible = beamAlpha > 0.004;
      if (beamMesh.visible) {
        (beamMat.uniforms.uIntensity.value as number) = beamAlpha;
      }
    },
  };
}

function createWingtipVaporVisual(
  root: THREE.Object3D,
  mounts: readonly (readonly [number, number, number, number])[],
): { update(state: FlightState): void } {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uOpacity: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 V = normalize(vViewPos);
        float rim = pow(clamp(abs(dot(normalize(vNormalView), V)), 0.0, 1.0), 1.15);
        float axial = smoothstep(0.0, 0.55, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
        float alpha = uOpacity * rim * axial;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(0.95, 0.97, 1.0, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const geo = new THREE.CylinderGeometry(0.04, 0.18, 6.0, 10, 1, true);
  geo.rotateX(Math.PI / 2);
  geo.translate(0, 0, 3.0);

  const ribbons = mounts.map(([x, y, z, scale]) => {
    const m = addMesh(root, geo, mat, x, y, z);
    m.scale.set(scale, scale, 1);
    m.visible = false;
    return { mesh: m, baseScale: scale };
  });

  return {
    update(state: FlightState): void {
      const intensity =
        !state.onGround && !state.crashed && state.airspeedKnots > 155
          ? clamp((Math.abs(state.gForce) - 3.2) / 3.8, 0, 0.52)
          : 0;
      (mat.uniforms.uOpacity.value as number) = intensity;
      const show = intensity > 0.02;
      const lenScale = 0.6 + intensity * 1.45;
      for (const r of ribbons) {
        r.mesh.visible = show;
        if (show) r.mesh.scale.set(r.baseScale, r.baseScale, lenScale);
      }
    },
  };
}

function mountSidewinders(
  root: THREE.Object3D,
  hardpoints: readonly { offset: readonly [number, number, number] }[],
  bodyMat: THREE.Material,
  darkMat: THREE.Material,
  accentMat: THREE.Material,
  geos: ReturnType<typeof createSidewinderGeometries>,
): THREE.Group[] {
  return hardpoints.map((hp) => {
    const slot = createSidewinderVisual(bodyMat, darkMat, accentMat, geos);
    slot.position.set(hp.offset[0], hp.offset[1], hp.offset[2]);
    root.add(slot);
    return slot;
  });
}

function createRetractableGear(
  root: THREE.Object3D,
  gearHeight: number,
  mat: THREE.Material,
  cfg: {
    noseRadius: number;
    noseStrutH: number;
    noseY: number;
    noseZ: number;
    noseWheelR: number;
    noseWheelW: number;
    mainRadius: number;
    mainStrutH: number;
    mainY: number;
    mainZ: number;
    mainStrutX: number;
    mainWheelX: number;
    mainTilt: number;
    mainWheelR: number;
    mainWheelW: number;
  },
): THREE.Group {
  const group = new THREE.Group();
  const noseStrut = new THREE.CylinderGeometry(cfg.noseRadius, cfg.noseRadius, cfg.noseStrutH, 8);
  const noseWheel = new THREE.CylinderGeometry(cfg.noseWheelR, cfg.noseWheelR, cfg.noseWheelW, 12);
  noseWheel.rotateZ(Math.PI / 2);
  addMesh(group, noseStrut, mat, 0, cfg.noseY, cfg.noseZ, true, false);
  addMesh(group, noseWheel, mat, 0, -gearHeight + cfg.noseWheelR, cfg.noseZ, true, false);

  const mainStrut = new THREE.CylinderGeometry(cfg.mainRadius, cfg.mainRadius, cfg.mainStrutH, 8);
  const mainWheel = new THREE.CylinderGeometry(cfg.mainWheelR, cfg.mainWheelR, cfg.mainWheelW, 12);
  mainWheel.rotateZ(Math.PI / 2);
  for (const side of [-1, 1] as const) {
    const strut = addMesh(group, mainStrut, mat, side * cfg.mainStrutX, cfg.mainY, cfg.mainZ, true, false);
    strut.rotation.z = side * cfg.mainTilt;
    addMesh(group, mainWheel, mat, side * cfg.mainWheelX, -gearHeight + cfg.mainWheelR, cfg.mainZ, true, false);
  }
  root.add(group);
  return group;
}

function createAfterburnerAssembly(
  parent: THREE.Object3D,
  cfg: {
    glowRadius: number;
    glowPos: readonly [number, number, number];
    abPos: readonly [number, number, number];
    outerR: number;
    flameLen: number;
    innerLen: number;
    lightPos: readonly [number, number, number];
    withDiamonds?: boolean;
  },
): {
  update(showFlame: boolean, engineDead: boolean, throttle: number, powerFrac: number, lenFactor: number, baseLight: number, lightRange: number, elapsed: number): void;
} {
  const nozzleGlowMat = new THREE.MeshBasicMaterial({ color: 0x1e293b });
  addMesh(parent, new THREE.CircleGeometry(cfg.glowRadius, 14), nozzleGlowMat, cfg.glowPos[0], cfg.glowPos[1], cfg.glowPos[2]);

  const abOuterMat = createAfterburnerMaterial();
  const abInnerMat = new THREE.MeshBasicMaterial({
    color: 0xbae6fd,
    transparent: true,
    opacity: 0.88,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  abInnerMat.color.setRGB(4.6, 6.4, 8.6);

  const group = new THREE.Group();
  group.position.set(cfg.abPos[0], cfg.abPos[1], cfg.abPos[2]);
  group.visible = false;

  const outerGeo = new THREE.ConeGeometry(cfg.outerR, cfg.flameLen, 16, 1, true);
  outerGeo.rotateX(Math.PI / 2);
  outerGeo.translate(0, 0, cfg.flameLen * 0.5);
  addMesh(group, outerGeo, abOuterMat, 0, 0, 0);

  const innerGeo = new THREE.ConeGeometry(0.22, cfg.innerLen, 12, 1, true);
  innerGeo.rotateX(Math.PI / 2);
  innerGeo.translate(0, 0, cfg.innerLen * 0.5);
  addMesh(group, innerGeo, abInnerMat, 0, 0, 0);
  parent.add(group);

  const light = new THREE.PointLight(0xff7a1a, 0, 32, 1.6);
  light.position.set(cfg.lightPos[0], cfg.lightPos[1], cfg.lightPos[2]);
  parent.add(light);

  return {
    update(showFlame, engineDead, throttle, powerFrac, lenFactor, baseLight, lightRange, elapsed): void {
      if (showFlame && !engineDead) {
        const flicker = 0.9 + 0.16 * Math.sin(elapsed * 73) * Math.cos(elapsed * 119);
        group.visible = true;
        group.scale.set(0.86 + 0.17 * powerFrac, 0.86 + 0.17 * powerFrac, (0.65 + 0.65 * powerFrac) * flicker * lenFactor);
        (abOuterMat.uniforms.uTime.value as number) = elapsed;
        (abOuterMat.uniforms.uPower.value as number) = powerFrac;
        nozzleGlowMat.color.setRGB(2.6, 3.3, 4.1);
        light.intensity = (baseLight + lightRange * powerFrac) * flicker;
        return;
      }
      group.visible = false;
      light.intensity = 0;
      if (engineDead || throttle < 0.05) {
        nozzleGlowMat.color.setHex(0x1e293b);
      } else if (throttle < 0.45) {
        nozzleGlowMat.color.setRGB(0.6, 0.15, 0.03);
      } else {
        nozzleGlowMat.color.setRGB(1.8, 0.65, 0.08);
      }
    },
  };
}

function applyControlSurfaces(
  leftFlap: THREE.Object3D,
  rightFlap: THREE.Object3D,
  leftAileron: THREE.Object3D,
  rightAileron: THREE.Object3D,
  elevator: THREE.Object3D,
  flaps: number,
  rollDefl: number,
  pitchDefl: number,
  flapScale: number,
  aileronScale: number,
  elevScale: number,
): void {
  leftFlap.rotation.x = flaps * flapScale;
  rightFlap.rotation.x = flaps * flapScale;
  leftAileron.rotation.x = rollDefl * aileronScale;
  rightAileron.rotation.x = -rollDefl * aileronScale;
  elevator.rotation.x = -pitchDefl * elevScale;
}

function createHingedBox(
  parent: THREE.Object3D,
  width: number,
  height: number,
  chord: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
): THREE.Group {
  const pivot = new THREE.Group();
  pivot.position.set(x, y, z);
  addBox(pivot, width, height, chord, mat, 0, 0, chord / 2, true, true);
  parent.add(pivot);
  return pivot;
}

function addWingtipNavLights(
  root: THREE.Object3D,
  xOffset: number,
  y: number,
  z: number,
  navMats: ReturnType<typeof createNavLightMaterials>,
): void {
  const navGeo = new THREE.SphereGeometry(0.08, 8, 8);
  addMesh(root, navGeo, navMats.redNavMat, -xOffset, y, z);
  addMesh(root, navGeo, navMats.greenNavMat, xOffset, y, z);
}

interface AircraftTurretVisual {
  yawPivot: THREE.Group;
  pitchPivot: THREE.Group;
  muzzleFlash: THREE.Group;
}

function createAircraftTurretVisual(
  parent: THREE.Object3D,
  mount: readonly [number, number, number],
  housingMat: THREE.Material,
  barrelMat: THREE.Material,
): AircraftTurretVisual {
  const group = new THREE.Group();
  group.position.set(mount[0], mount[1], mount[2]);
  parent.add(group);

  addMesh(group, new THREE.CylinderGeometry(0.18, 0.24, 0.08, 12), housingMat, 0, 0.04, 0, true, false);

  const yawPivot = new THREE.Group();
  yawPivot.position.set(0, 0.08, 0);
  group.add(yawPivot);

  addMesh(yawPivot, new THREE.CylinderGeometry(0.14, 0.16, 0.12, 12), housingMat, 0, 0.06, 0.02, true, false);
  addBox(yawPivot, 0.22, 0.1, 0.24, housingMat, 0, 0.07, 0.03, true, false);

  const pitchPivot = new THREE.Group();
  pitchPivot.position.set(0, 0.09, -0.02);
  yawPivot.add(pitchPivot);

  addBox(pitchPivot, 0.15, 0.09, 0.22, barrelMat, 0, 0, 0, true, false);
  const barrelGeo = new THREE.CylinderGeometry(0.018, 0.022, 0.52, 8);
  barrelGeo.rotateX(Math.PI / 2);
  addMesh(pitchPivot, barrelGeo, barrelMat, -0.045, 0, -0.32, false, false);
  addMesh(pitchPivot, barrelGeo, barrelMat, 0.045, 0, -0.32, false, false);

  const muzzleFlash = new THREE.Group();
  muzzleFlash.position.set(0, 0, -0.6);
  muzzleFlash.visible = false;
  pitchPivot.add(muzzleFlash);

  const flashMat = new THREE.MeshBasicMaterial({
    color: 0xfde047,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  flashMat.color.setRGB(4.5, 3.1, 0.8);
  const flashConeGeo = new THREE.ConeGeometry(0.065, 0.28, 6);
  flashConeGeo.rotateX(-Math.PI / 2);
  addMesh(muzzleFlash, flashConeGeo, flashMat, -0.045, 0, -0.1, false, false);
  addMesh(muzzleFlash, flashConeGeo, flashMat, 0.045, 0, -0.1, false, false);

  return { yawPivot, pitchPivot, muzzleFlash };
}

function updateAircraftTurretVisual(
  turret: AircraftTurretVisual,
  weapons: WeaponSystemState | undefined,
  crashed: boolean,
  elapsed: number,
): void {
  turret.yawPivot.rotation.y = -(weapons?.turretYaw ?? 0);
  turret.pitchPivot.rotation.x = weapons?.turretPitch ?? 0;
  const firing = !crashed && Boolean(weapons?.turretFiring);
  if (firing) {
    const pulse = (Math.sin(elapsed * 95) + 1) * 0.5;
    turret.muzzleFlash.visible = pulse > 0.22;
    turret.muzzleFlash.scale.set(0.85 + pulse * 0.5, 0.85 + pulse * 0.5, 0.8 + pulse * 0.8);
  } else {
    turret.muzzleFlash.visible = false;
  }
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
  windshield: [1.0, 0.32, 0.54, 0.46, -0.90, -0.58],
  tailCone: [0.22, 0.52, 2.6, 0.05, 2.2],
  wing: [11.8, 0.15, 1.48, 0.75, -0.03],
  wingStripe: [11.82, 0.16, 0.24, -0.63],
  flap: [1.9, 0.36, 1.9, 0.73, 0.70],
  aileron: [2.3, 0.32, 4.4, 0.73, 0.70],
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
    bumpMap: textures.aircraftPanelBump,
    bumpScale: 0.015,
    roughnessMap: textures.aircraftPanelRoughness,
    envMapIntensity: 1.05,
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
  addBox(root, spec.cowlStripe[0], spec.cowlStripe[1], spec.cowlStripe[2], accent, 0, spec.cowlStripe[3], spec.cowlStripe[4], true, true);

  cabinHideable.push(addBox(root, spec.cabin[0], spec.cabin[1], spec.cabin[2], body, 0, spec.cabin[3], spec.cabin[4], true, true));
  const windshield = addBox(root, spec.windshield[0], spec.windshield[1], spec.windshield[2], glass, 0, spec.windshield[3], spec.windshield[4]);
  windshield.rotation.x = spec.windshield[5];
  cabinHideable.push(windshield);

  const tailCone = addMesh(root, new THREE.CylinderGeometry(spec.tailCone[0], spec.tailCone[1], spec.tailCone[2], 10), body, 0, spec.tailCone[3], spec.tailCone[4], true, true);
  tailCone.rotation.x = Math.PI / 2;
  cabinHideable.push(tailCone);

  addBox(root, spec.wing[0], spec.wing[1], spec.wing[2], body, 0, spec.wing[3], spec.wing[4], true, true);
  addBox(root, spec.wingStripe[0], spec.wingStripe[1], spec.wingStripe[2], accent, 0, spec.wing[3], spec.wingStripe[3]);

  const leftFlap = createHingedBox(root, spec.flap[0], 0.08, spec.flap[1], -spec.flap[2], spec.flap[3], spec.flap[4], accent);
  const rightFlap = createHingedBox(root, spec.flap[0], 0.08, spec.flap[1], spec.flap[2], spec.flap[3], spec.flap[4], accent);
  const leftAileron = createHingedBox(root, spec.aileron[0], 0.08, spec.aileron[1], -spec.aileron[2], spec.aileron[3], spec.aileron[4], surfaceMat);
  const rightAileron = createHingedBox(root, spec.aileron[0], 0.08, spec.aileron[1], spec.aileron[2], spec.aileron[3], spec.aileron[4], surfaceMat);

  addWingtipNavLights(root, spec.nav[0], spec.nav[1], spec.nav[2], navMats);
  const tailStrobe = addMesh(root, new THREE.SphereGeometry(spec.strobe[0], 8, 8), navMats.strobeMat, 0, spec.strobe[1], spec.strobe[2]);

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
  const spinner = addMesh(propeller, new THREE.ConeGeometry(spec.spinnerR, spec.spinnerL, 12), spinnerMat, 0, 0, 0, true, false);
  spinner.rotation.x = -Math.PI / 2;
  addBox(propeller, spec.bladeLen, spec.bladeW, 0.04, dark, 0, 0, 0.02, true, false);
  if (spec.crossBlade) {
    addBox(propeller, spec.bladeW, spec.bladeLen, 0.04, dark, 0, 0, 0.02);
  }
  root.add(propeller);

  const landingLight = createLandingLight(root, spec.landingX, spec.landingZ, 240, -2.8, -36);
  const cockpit = createPropCockpit();
  cockpit.group.position.y = spec.cockpitY;
  root.add(cockpit.group);

  return {
    root,
    cabinHideable,
    canopyMesh: windshield,
    cockpit,
    landingLight,
    updateVisuals(state, input, dt, elapsed, _weapons, _inCockpit, failures): void {
      const propRps = state.crashed
        ? 0
        : failures?.engineOut || state.fuel <= 0
          ? Math.max(0.2, state.airspeedKnots * 0.03)
          : 4 + state.throttle * 34;
      propeller.rotation.z += propRps * Math.PI * 2 * dt;
      tailStrobe.visible = !state.crashed && (elapsed % 1.4) < 0.09;
      applyControlSurfaces(leftFlap, rightFlap, leftAileron, rightAileron, elevator, state.flaps, input?.roll ?? 0, input?.pitch ?? 0, 0.55, 0.42, 0.42);
      rudder.rotation.y = (input?.yaw ?? 0) * 0.4;
    },
  };
}

function createBlackbirdModel(
  textures: ReturnType<typeof createProceduralTextures>,
  navMats: ReturnType<typeof createNavLightMaterials>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const bbDef = getAircraftDef('blackbird');

  const black = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.56,
    metalness: 0.42,
    bumpMap: textures.aircraftPanelBump,
    bumpScale: 0.015,
    roughnessMap: textures.aircraftPanelRoughness,
    envMapIntensity: 1.15,
  });
  const slate = new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.48, metalness: 0.52, envMapIntensity: 1.1 });
  const redTrim = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4, metalness: 0.2 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.35, metalness: 0.85, envMapIntensity: 1.2 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x0f172a, roughness: 0.06, clearcoat: 1.0, envMapIntensity: 1.45, transparent: true, opacity: 0.62 });

  // Sleek long chine fuselage + pointed nose + titanium spike
  const nose = addMesh(root, new THREE.ConeGeometry(0.55, 4.8, 10), black, 0, 0.02, -7.2, true, true);
  nose.rotation.x = -Math.PI / 2;
  addMesh(root, new THREE.ConeGeometry(0.06, 1.3, 6), slate, 0, 0.02, -10.1).rotation.x = -Math.PI / 2;
  const fuse = addMesh(root, new THREE.CylinderGeometry(0.62, 0.68, 9.8, 12), black, 0, 0.04, 0.1, true, true);
  fuse.rotation.x = Math.PI / 2;
  cabinHideable.push(fuse);
  // Forebody chines
  const chineGeo = createExtrudedShape([[-1.55, 1.6], [-0.45, -5.8], [0.45, -5.8], [1.55, 1.6]], 0.16);
  addMesh(root, chineGeo, black, 0, 0.0, -1.6, true, true);

  const canopy = addMesh(root, new THREE.SphereGeometry(0.48, 12, 10), glass, 0, 0.66, -3.5);
  canopy.scale.set(0.86, 0.62, 2.8);
  cabinHideable.push(canopy);
  cabinHideable.push(addBox(root, 0.85, 0.32, 3.2, black, 0, 0.5, -1.8));
  addBox(root, 1.4, 0.06, 0.5, redTrim, 0, 0.56, -0.4);

  // Wide delta wing
  const wingGeo = createExtrudedShape([
    [-5.3, 4.4],
    [-1.4, -0.6],
    [1.4, -0.6],
    [5.3, 4.4],
    [5.3, 5.1],
    [-5.3, 5.1],
  ], 0.14);
  addMesh(root, wingGeo, black, 0, -0.02, 0.3, true, true);
  const leftElevon = createHingedBox(root, 2.1, 0.08, 0.55, -2.5, -0.02, 5.2, slate);
  const rightElevon = createHingedBox(root, 2.1, 0.08, 0.55, 2.5, -0.02, 5.2, slate);
  const leftOuter = createHingedBox(root, 1.4, 0.08, 0.45, -4.3, -0.02, 5.1, slate);
  const rightOuter = createHingedBox(root, 1.4, 0.08, 0.45, 4.3, -0.02, 5.1, slate);

  // Twin outboard turbo-ramjet nacelles + inlet spikes + inward-canted vertical tails + twin AB
  const afterburners: ReturnType<typeof createAfterburnerAssembly>[] = [];
  const rudders: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const nx = side * 2.65;
    const nac = addMesh(root, new THREE.CylinderGeometry(0.56, 0.58, 7.6, 12), black, nx, 0.04, 1.2, true, true);
    nac.rotation.x = Math.PI / 2;
    const spike = addMesh(root, new THREE.ConeGeometry(0.28, 1.4, 10), darkMetal, nx, 0.04, -2.9);
    spike.rotation.x = -Math.PI / 2;

    const finPivot = new THREE.Group();
    finPivot.position.set(nx, 0.5, 3.8);
    finPivot.rotation.z = side * 0.24;
    addBox(finPivot, 0.11, 2.1, 1.9, black, 0, 0.95, 0.2, true, true);
    addBox(finPivot, 0.13, 0.25, 1.92, redTrim, 0, 1.88, 0.2);
    const rud = new THREE.Group();
    rud.position.set(0, 0.95, 1.15);
    addBox(rud, 0.08, 1.9, 0.45, slate, 0, 0, 0.22);
    finPivot.add(rud);
    root.add(finPivot);
    rudders.push(rud);

    afterburners.push(
      createAfterburnerAssembly(root, {
        glowPos: [nx, 0.04, 5.02],
        glowRadius: 0.44,
        abPos: [nx, 0.04, 5.05],
        outerR: 0.46,
        flameLen: 4.4,
        innerLen: 2.5,
        withDiamonds: true,
        lightPos: [nx, 0.1, 6.2],
      }),
    );
  }

  addWingtipNavLights(root, 5.3, 0.02, 4.7, navMats);
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.08, 8, 8), navMats.strobeMat, 0, 0.74, 3.2);
  const landingGear = createRetractableGear(root, bbDef.gearHeight, darkMetal, {
    noseRadius: 0.05,
    noseStrutH: 1.2,
    noseY: -0.68,
    noseZ: -4.2,
    noseWheelR: 0.22,
    noseWheelW: 0.16,
    mainRadius: 0.06,
    mainStrutH: 1.35,
    mainY: -0.78,
    mainZ: 1.5,
    mainStrutX: 1.8,
    mainWheelX: 1.85,
    mainTilt: 0.05,
    mainWheelR: 0.3,
    mainWheelW: 0.22,
  });
  const machCone = createMachCone();
  machCone.mesh.position.set(0, 0.04, 0.5);
  root.add(machCone.mesh);

  const wingtipVapor = createWingtipVaporVisual(root, [
    [-5.3, 0.0, 4.9, 1.0],
    [5.3, 0.0, 4.9, 1.0],
  ]);

  const landingLight = createLandingLight(root, -0.5, -5.2, 340, -4.6, -54);
  const cockpit = createJetCockpit();
  // Align F-16 cockpit eye [0, 0.76, -2.68] to X-52 eye [0, 0.92, -3.45]
  cockpit.group.position.set(0, 0.16, -0.77);
  root.add(cockpit.group);

  let gearDeploy = 1;
  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpit,
    landingLight,
    updateVisuals(state, input, dt, elapsed, _weapons, inCockpit = false, failures): void {
      const pitchDefl = -(input?.pitch ?? 0) * 0.34;
      const rollDefl = (input?.roll ?? 0) * 0.38;
      const flapDefl = state.flaps * 0.09;
      leftElevon.rotation.x = flapDefl + pitchDefl + rollDefl * 0.65;
      rightElevon.rotation.x = flapDefl + pitchDefl - rollDefl * 0.65;
      leftOuter.rotation.x = pitchDefl * 0.75 + rollDefl;
      rightOuter.rotation.x = pitchDefl * 0.75 - rollDefl;
      for (const r of rudders) r.rotation.y = (input?.yaw ?? 0) * 0.35;
      dorsalStrobe.visible = !state.crashed && (elapsed % 1.2) < 0.08;
      if (dt > 0) {
        const wantGear = !failures?.gearJam && (state.onGround || state.aglFeet < 90 || state.flaps > 0.25);
        gearDeploy += ((wantGear ? 1 : 0) - gearDeploy) * (1 - Math.exp(-4.5 * dt));
      }
      landingGear.visible = gearDeploy > 0.03;
      landingGear.scale.set(1, Math.max(0.05, gearDeploy), 1);
      const dead = state.crashed || Boolean(failures?.engineOut) || state.fuel <= 0;
      const abFrac = state.afterburner ? Math.max(0.15, computeThrottleSplit(bbDef, state.throttle).abFrac) : 0;
      for (const ab of afterburners) ab.update(state.afterburner, dead, state.throttle, abFrac, 1.2, 4.0, 6.2, elapsed);
      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
    },
    resetState(): void {
      gearDeploy = 1;
    },
  };
}

function createJetModel(
  textures: ReturnType<typeof createProceduralTextures>,
  navMats: ReturnType<typeof createNavLightMaterials>,
  sidewinderGeos: ReturnType<typeof createSidewinderGeometries>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const jetDef = getAircraftDef('jet');
  const jetGearHeight = jetDef.gearHeight;

  const bodyLight = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.44,
    metalness: 0.34,
    bumpMap: textures.aircraftPanelBump,
    bumpScale: 0.02,
    roughnessMap: textures.aircraftPanelRoughness,
    envMapIntensity: 1.15,
  });
  const bodyMid = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughness: 0.48,
    metalness: 0.38,
    bumpMap: textures.aircraftPanelBump,
    bumpScale: 0.02,
    envMapIntensity: 1.15,
  });
  const radomeMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.52, metalness: 0.2 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.78, envMapIntensity: 1.2 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.15 });
  const brakeInnerMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.5, metalness: 0.15 });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.25 });
  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: 0x3b6380,
    emissive: 0x102030,
    roughness: 0.06,
    metalness: 0.1,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    reflectivity: 0.95,
    envMapIntensity: 1.4,
    transparent: true,
    opacity: 0.65,
  });
  const hudGlassMat = new THREE.MeshBasicMaterial({
    color: 0x4ade80,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // Sleek needle radome nose + pitot boom
  const nose = addMesh(root, new THREE.ConeGeometry(0.56, 2.55, 16), radomeMat, 0, -0.05, -6.18, true, true);
  nose.rotation.x = -Math.PI / 2;
  const pitot = addMesh(root, new THREE.CylinderGeometry(0.022, 0.032, 0.75, 6), darkMetal, 0, -0.05, -7.75);
  pitot.rotation.x = -Math.PI / 2;

  const fwdBody = addMesh(root, new THREE.CylinderGeometry(0.56, 0.72, 2.35, 16), bodyLight, 0, -0.02, -3.73, true, true);
  fwdBody.rotation.x = -Math.PI / 2;
  fwdBody.scale.set(1.06, 1, 0.9);
  cabinHideable.push(fwdBody);

  const midBody = addMesh(root, new THREE.CylinderGeometry(0.74, 0.78, 5.2, 16), bodyLight, 0, -0.04, 0.05, true, true);
  midBody.rotation.x = -Math.PI / 2;
  midBody.scale.set(1.18, 1, 0.86);
  cabinHideable.push(midBody);

  const aftBody = addMesh(root, new THREE.CylinderGeometry(0.78, 0.56, 2.15, 16), bodyMid, 0, -0.02, 3.72, true, true);
  aftBody.rotation.x = -Math.PI / 2;
  aftBody.scale.set(1.12, 1, 0.88);
  cabinHideable.push(aftBody);

  const spine = addBox(root, 0.48, 0.34, 5.4, bodyMid, 0, 0.5, 1.35, true, true);
  cabinHideable.push(spine);

  // Ventral chin air intake
  addBox(root, 0.92, 0.44, 3.8, bodyLight, 0, -0.58, -1.65, true, true);
  addBox(root, 0.84, 0.34, 0.14, darkMetal, 0, -0.58, -3.56);
  addBox(root, 0.96, 0.08, 0.55, bodyMid, 0, -0.35, -3.55, true, true);

  // Frameless bubble canopy, cockpit coaming, HUD glass & headrest
  const canopy = addMesh(root, new THREE.SphereGeometry(0.6, 18, 12), canopyMat, 0, 0.5, -2.55, true, false);
  canopy.scale.set(0.92, 0.78, 2.85);
  cabinHideable.push(canopy);
  cabinHideable.push(addBox(root, 0.32, 0.44, 0.18, darkMetal, 0, 0.54, -2.0));

  cabinHideable.push(addBox(root, 0.78, 0.16, 0.65, darkMetal, 0, 0.34, -3.88));
  const hudCombiner = addMesh(root, new THREE.PlaneGeometry(0.3, 0.24), hudGlassMat, 0, 0.58, -3.72);
  hudCombiner.rotation.x = -0.35;
  cabinHideable.push(hudCombiner);

  // Swept delta main wings + LERX strakes
  const wingGeo = createExtrudedShape(
    [
      [-0.62, -3.85],
      [-1.08, -1.55],
      [-4.95, 1.05],
      [-4.95, 1.95],
      [-1.02, 1.95],
      [-0.78, 2.35],
      [0.78, 2.35],
      [1.02, 1.95],
      [4.95, 1.95],
      [4.95, 1.05],
      [1.08, -1.55],
      [0.62, -3.85],
    ],
    0.12,
  );
  addMesh(root, wingGeo, bodyLight, 0, 0.02, 0, true, true);

  addBox(root, 0.55, 0.13, 0.78, accentMat, -4.45, 0.02, 1.48);
  addBox(root, 0.55, 0.13, 0.78, accentMat, 4.45, 0.02, 1.48);

  const leftFlap = createHingedBox(root, 1.38, 0.08, 0.42, -1.82, 0.02, 1.95, bodyMid);
  const rightFlap = createHingedBox(root, 1.38, 0.08, 0.42, 1.82, 0.02, 1.95, bodyMid);
  const leftAileron = createHingedBox(root, 1.98, 0.08, 0.36, -3.65, 0.02, 1.95, bodyLight);
  const rightAileron = createHingedBox(root, 1.98, 0.08, 0.36, 3.65, 0.02, 1.95, bodyLight);

  addWingtipNavLights(root, 5.08, 0.11, 0.85, navMats);

  for (const side of [-1, 1] as const) {
    addBox(root, 0.08, 0.12, 1.85, darkMetal, side * 4.98, 0.02, 1.38, true, true);
    addBox(root, 0.08, 0.24, 1.35, bodyMid, side * 3.35, -0.09, 1.0, true, true);
    addBox(root, 0.08, 0.26, 1.55, bodyMid, side * 2.25, -0.1, 0.72, true, true);
  }
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.075, 8, 8), navMats.strobeMat, 0, 3.28, 4.18);

  const missileSlots = mountSidewinders(root, jetDef.missileHardpoints, missileMat, darkMetal, accentMat, sidewinderGeos);

  const elevator = new THREE.Group();
  elevator.position.set(0, -0.04, 3.85);
  const leftStabGeo = createExtrudedShape(
    [
      [-0.72, -0.58],
      [-2.85, 0.58],
      [-2.85, 1.24],
      [-0.72, 0.92],
    ],
    0.09,
  );
  const rightStabGeo = createExtrudedShape(
    [
      [0.72, -0.58],
      [0.72, 0.92],
      [2.85, 1.24],
      [2.85, 0.58],
    ],
    0.09,
  );
  addMesh(elevator, leftStabGeo, bodyMid, 0, 0, 0, true, true);
  addMesh(elevator, rightStabGeo, bodyMid, 0, 0, 0, true, true);
  root.add(elevator);

  const vTailGeo = createExtrudedShape(
    [
      [1.45, 0.52],
      [3.78, 3.25],
      [4.55, 3.25],
      [4.55, 0.45],
    ],
    0.13,
    'vertical',
  );
  addMesh(root, vTailGeo, bodyMid, 0, 0, 0, true, true);
  const tailCapGeo = createExtrudedShape(
    [
      [3.52, 2.95],
      [3.78, 3.25],
      [4.55, 3.25],
      [4.55, 2.95],
    ],
    0.145,
    'vertical',
  );
  addMesh(root, tailCapGeo, accentMat, 0, 0, 0, true, false);

  const rudder = new THREE.Group();
  rudder.position.set(0, 0, 4.55);
  const rudderGeo = createExtrudedShape(
    [
      [0, 0.58],
      [0, 3.12],
      [0.52, 3.0],
      [0.58, 0.64],
    ],
    0.09,
    'vertical',
  );
  addMesh(rudder, rudderGeo, bodyLight, 0, 0, 0, true, true);
  root.add(rudder);

  for (const side of [-1, 1] as const) {
    const strake = addBox(root, 0.06, 0.48, 1.65, bodyMid, side * 0.44, -0.56, 3.55, true, false);
    strake.rotation.z = side * 0.42;
  }

  function createAirbrake(side: -1 | 1): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.62, 0.02, 3.92);
    addBox(pivot, 0.07, 0.34, 0.88, bodyMid, 0, 0, 0.44, true, false);
    addBox(pivot, 0.02, 0.28, 0.78, brakeInnerMat, -side * 0.035, 0, 0.44);
    root.add(pivot);
    return pivot;
  }
  const leftAirbrake = createAirbrake(-1);
  const rightAirbrake = createAirbrake(1);

  // Exhaust nozzle + HDR glowing turbine + HDR afterburner plume & shock diamonds
  const nozzle = addMesh(root, new THREE.CylinderGeometry(0.56, 0.45, 0.95, 14), darkMetal, 0, -0.02, 5.12, true, false);
  nozzle.rotation.x = -Math.PI / 2;

  const afterburner = createAfterburnerAssembly(root, {
    glowRadius: 0.4,
    glowPos: [0, -0.02, 5.61],
    abPos: [0, -0.02, 5.56],
    outerR: 0.41,
    flameLen: 4.9,
    innerLen: 3.1,
    lightPos: [0, 0.1, 7.2],
    withDiamonds: true,
  });

  // Transonic Mach vapor cone & high-G wingtip/LEX condensation ribbons
  const machCone = createMachCone();
  root.add(machCone.mesh);

  const wingtipVapor = createWingtipVaporVisual(root, [
    [-5.08, 0.02, 2.35, 1.0],
    [5.08, 0.02, 2.35, 1.0],
    [-1.15, 0.1, -0.8, 0.72],
    [1.15, 0.1, -0.8, 0.72],
  ]);

  const landingGear = createRetractableGear(root, jetGearHeight, darkMetal, {
    noseRadius: 0.045,
    noseStrutH: 0.96,
    noseY: -0.84,
    noseZ: -3.25,
    noseWheelR: 0.23,
    noseWheelW: 0.14,
    mainRadius: 0.055,
    mainStrutH: 1.15,
    mainY: -0.82,
    mainZ: 0.85,
    mainStrutX: 1.12,
    mainWheelX: 1.32,
    mainTilt: 0.34,
    mainWheelR: 0.28,
    mainWheelW: 0.18,
  });

  const landingLight = createLandingLight(root, -0.72, -3.55, 320, -3.4, -46);

  let gearDeploy = 1;
  let airbrakeDeploy = 0;

  const turret = jetDef.turretMount ? createAircraftTurretVisual(root, jetDef.turretMount, bodyMid, darkMetal) : null;

  const cockpit = createJetCockpit();
  root.add(cockpit.group);

  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpit,
    landingLight,
    updateVisuals(state, input, dt, elapsed, weapons, inCockpit = false, failures): void {
      applyControlSurfaces(leftFlap, rightFlap, leftAileron, rightAileron, elevator, state.flaps, input?.roll ?? 0, input?.pitch ?? 0, 0.5, 0.4, 0.34);
      rudder.rotation.y = (input?.yaw ?? 0) * 0.38;
      dorsalStrobe.visible = !state.crashed && (elapsed % 1.2) < 0.08;
      if (turret) updateAircraftTurretVisual(turret, weapons, state.crashed, elapsed);

      if (weapons && weapons.aircraftId === 'jet') {
        for (let i = 0; i < missileSlots.length; i++) {
          missileSlots[i].visible = Boolean(weapons.ammoMask[i]);
        }
      }

      const abBrakeTarget = state.airbrake ? 1 : 0;
      const stepDt = dt > 0 ? dt : 0;
      if (stepDt > 0) {
        airbrakeDeploy += (abBrakeTarget - airbrakeDeploy) * (1 - Math.exp(-10 * stepDt));
        const wantGear = !failures?.gearJam && (state.onGround || state.aglFeet < 75 || state.flaps > 0.25);
        gearDeploy += ((wantGear ? 1 : 0) - gearDeploy) * (1 - Math.exp(-4.5 * stepDt));
      }
      leftAirbrake.rotation.y = -airbrakeDeploy * 0.65;
      rightAirbrake.rotation.y = airbrakeDeploy * 0.65;
      landingGear.visible = gearDeploy > 0.03;
      landingGear.scale.set(1, Math.max(0.05, gearDeploy), 1);

      const jetEngineDead = state.crashed || Boolean(failures?.engineOut) || state.fuel <= 0;
      const abFrac = state.afterburner ? Math.max(0.15, computeThrottleSplit(jetDef, state.throttle).abFrac) : 0;
      afterburner.update(state.afterburner, jetEngineDead, state.throttle, abFrac, 1, 4.5, 6.5, elapsed);

      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
    },
    resetState(): void {
      gearDeploy = 1;
      airbrakeDeploy = 0;
    },
  };
}

function createVtolModel(
  textures: ReturnType<typeof createProceduralTextures>,
  navMats: ReturnType<typeof createNavLightMaterials>,
  sidewinderGeos: ReturnType<typeof createSidewinderGeometries>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const vtolDef = getAircraftDef('vtol');
  const vtolGearH = vtolDef.gearHeight;

  const stealthBody = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.48,
    metalness: 0.36,
    bumpMap: textures.aircraftPanelBump,
    bumpScale: 0.02,
    roughnessMap: textures.aircraftPanelRoughness,
    envMapIntensity: 1.15,
  });
  const stealthTrim = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.52,
    metalness: 0.4,
    envMapIntensity: 1.1,
  });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.8, envMapIntensity: 1.2 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.4, metalness: 0.25 });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.25 });
  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: 0x4b5c6b,
    emissive: 0x141b24,
    roughness: 0.06,
    metalness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    reflectivity: 0.96,
    envMapIntensity: 1.4,
    transparent: true,
    opacity: 0.68,
  });

  // Faceted stealth nose, wide chined fuselage & DSI side air intakes
  const nose = addMesh(root, new THREE.ConeGeometry(0.65, 2.55, 6), stealthTrim, 0, -0.02, -6.1, true, true);
  nose.rotation.x = -Math.PI / 2;
  const fwdBody = addMesh(root, new THREE.CylinderGeometry(0.66, 0.88, 2.4, 8), stealthBody, 0, -0.02, -3.7, true, true);
  fwdBody.rotation.x = -Math.PI / 2;
  fwdBody.scale.set(1.22, 1, 0.82);
  cabinHideable.push(fwdBody);

  const midBody = addMesh(root, new THREE.CylinderGeometry(0.92, 0.92, 5.2, 8), stealthBody, 0, -0.03, 0.05, true, true);
  midBody.rotation.x = -Math.PI / 2;
  midBody.scale.set(1.36, 1, 0.78);
  cabinHideable.push(midBody);

  const aftBody = addMesh(root, new THREE.CylinderGeometry(0.88, 0.62, 1.9, 8), stealthTrim, 0, -0.02, 3.55, true, true);
  aftBody.rotation.x = -Math.PI / 2;
  aftBody.scale.set(1.24, 1, 0.8);
  cabinHideable.push(aftBody);

  // Twin side DSI intakes
  for (const side of [-1, 1] as const) {
    addBox(root, 0.44, 0.56, 3.6, stealthTrim, side * 0.86, -0.1, -1.65, true, true);
    addBox(root, 0.34, 0.46, 0.14, darkMetal, side * 0.86, -0.1, -3.48);
  }

  // Bubble stealth canopy
  const canopy = addMesh(root, new THREE.SphereGeometry(0.62, 18, 12), canopyMat, 0, 0.52, -2.55, true, false);
  canopy.scale.set(0.94, 0.76, 2.75);
  cabinHideable.push(canopy);
  cabinHideable.push(addBox(root, 0.34, 0.44, 0.18, darkMetal, 0, 0.56, -2.0));

  // Dorsal lift-fan bay & hinged lift-fan door behind canopy
  addBox(root, 0.86, 0.12, 1.25, darkMetal, 0, 0.48, -1.05);
  const liftFanGlowMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const liftFanNozzleMat = new THREE.MeshBasicMaterial({ color: 0x1e293b });
  addMesh(root, new THREE.CircleGeometry(0.38, 12), liftFanGlowMat, 0, 0.55, -1.05).rotation.x = -Math.PI / 2;
  addMesh(root, new THREE.CircleGeometry(0.42, 12), liftFanNozzleMat, 0, -0.58, -1.05).rotation.x = Math.PI / 2;

  const liftFanDoorPivot = new THREE.Group();
  liftFanDoorPivot.position.set(0, 0.54, -1.68);
  addBox(liftFanDoorPivot, 0.92, 0.08, 1.28, stealthBody, 0, 0.04, 0.64, true, true);
  root.add(liftFanDoorPivot);
  cabinHideable.push(liftFanDoorPivot);

  // Trapezoidal stealth wings + control surfaces
  const wingGeo = createExtrudedShape(
    [
      [-0.75, -2.65],
      [-1.18, -1.15],
      [-5.02, 0.9],
      [-5.02, 1.95],
      [-1.08, 2.15],
      [1.08, 2.15],
      [5.02, 1.95],
      [5.02, 0.9],
      [1.18, -1.15],
      [0.75, -2.65],
    ],
    0.12,
  );
  addMesh(root, wingGeo, stealthBody, 0, 0.02, 0, true, true);

  const leftFlap = createHingedBox(root, 1.55, 0.08, 0.42, -1.9, 0.02, 2.02, stealthTrim);
  const rightFlap = createHingedBox(root, 1.55, 0.08, 0.42, 1.9, 0.02, 2.02, stealthTrim);
  const leftAileron = createHingedBox(root, 1.85, 0.08, 0.36, -3.75, 0.02, 1.96, stealthBody);
  const rightAileron = createHingedBox(root, 1.85, 0.08, 0.36, 3.75, 0.02, 1.96, stealthBody);

  addWingtipNavLights(root, 5.1, 0.06, 1.0, navMats);
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.075, 8, 8), navMats.strobeMat, 0, 0.56, 2.4);

  const missileSlots = mountSidewinders(root, vtolDef.missileHardpoints, missileMat, darkMetal, accentMat, sidewinderGeos);

  // Twin canted outward stealth V-tails + stabilators
  const elevator = new THREE.Group();
  elevator.position.set(0, -0.02, 3.65);
  const leftStab = createExtrudedShape(
    [
      [-0.8, -0.5],
      [-2.9, 0.55],
      [-2.9, 1.2],
      [-0.8, 0.9],
    ],
    0.09,
  );
  const rightStab = createExtrudedShape(
    [
      [0.8, -0.5],
      [0.8, 0.9],
      [2.9, 1.2],
      [2.9, 0.55],
    ],
    0.09,
  );
  addMesh(elevator, leftStab, stealthTrim, 0, 0, 0, true, true);
  addMesh(elevator, rightStab, stealthTrim, 0, 0, 0, true, true);
  root.add(elevator);

  const vFinGeo = createExtrudedShape(
    [
      [1.35, 0.35],
      [3.35, 2.75],
      [4.25, 2.75],
      [4.35, 0.35],
    ],
    0.11,
    'vertical',
  );
  const rudders: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const finGroup = new THREE.Group();
    finGroup.position.set(side * 0.72, 0.15, 0.2);
    finGroup.rotation.z = -side * 0.28;
    addMesh(finGroup, vFinGeo, stealthTrim, 0, 0, 0, true, true);
    const r = createHingedBox(finGroup, 0.08, 1.9, 0.38, 0, 1.45, 4.1, stealthBody);
    rudders.push(r);
    root.add(finGroup);
  }

  // 3-bearing swiveling aft exhaust nozzle + afterburner plume
  const nozzlePivot = new THREE.Group();
  nozzlePivot.position.set(0, -0.04, 4.45);
  root.add(nozzlePivot);

  const swivelNozzle = addMesh(nozzlePivot, new THREE.CylinderGeometry(0.56, 0.46, 1.05, 14), darkMetal, 0, 0, 0.48, true, false);
  swivelNozzle.rotation.x = -Math.PI / 2;

  const afterburner = createAfterburnerAssembly(nozzlePivot, {
    glowRadius: 0.42,
    glowPos: [0, 0, 1.02],
    abPos: [0, 0, 0.98],
    outerR: 0.42,
    flameLen: 4.6,
    innerLen: 3.0,
    lightPos: [0, 0, 2.4],
  });

  const machCone = createMachCone();
  root.add(machCone.mesh);

  const wingtipVapor = createWingtipVaporVisual(root, [
    [-5.05, 0.04, 1.95, 1.0],
    [5.05, 0.04, 1.95, 1.0],
    [-1.25, 0.1, -0.6, 0.7],
    [1.25, 0.1, -0.6, 0.7],
  ]);

  const landingGear = createRetractableGear(root, vtolGearH, darkMetal, {
    noseRadius: 0.05,
    noseStrutH: 1.02,
    noseY: -0.88,
    noseZ: -3.15,
    noseWheelR: 0.24,
    noseWheelW: 0.15,
    mainRadius: 0.06,
    mainStrutH: 1.2,
    mainY: -0.86,
    mainZ: 0.9,
    mainStrutX: 1.22,
    mainWheelX: 1.4,
    mainTilt: 0.3,
    mainWheelR: 0.3,
    mainWheelW: 0.19,
  });

  const landingLight = createLandingLight(root, -0.65, -3.45, 320, -3.4, -46);

  let gearDeploy = 1;
  const turret = vtolDef.turretMount ? createAircraftTurretVisual(root, vtolDef.turretMount, stealthTrim, darkMetal) : null;
  const cockpit = createVtolCockpit();
  root.add(cockpit.group);

  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpit,
    landingLight,
    updateVisuals(state, input, dt, elapsed, weapons, inCockpit = false, failures): void {
      applyControlSurfaces(leftFlap, rightFlap, leftAileron, rightAileron, elevator, state.flaps, input?.roll ?? 0, input?.pitch ?? 0, 0.5, 0.4, 0.34);
      const yawDefl = input?.yaw ?? 0;
      for (const r of rudders) r.rotation.y = yawDefl * 0.36;
      dorsalStrobe.visible = !state.crashed && (elapsed % 1.2) < 0.08;
      if (turret) updateAircraftTurretVisual(turret, weapons, state.crashed, elapsed);

      if (weapons && weapons.aircraftId === 'vtol') {
        for (let i = 0; i < missileSlots.length; i++) {
          missileSlots[i].visible = Boolean(weapons.ammoMask[i]);
        }
      }

      const stepDt = dt > 0 ? dt : 0;
      if (stepDt > 0) {
        const wantGear =
          !failures?.gearJam &&
          (state.onGround || state.aglFeet < 85 || state.flaps > 0.25 || (state.nozzleDeg ?? 0) >= 35);
        gearDeploy += ((wantGear ? 1 : 0) - gearDeploy) * (1 - Math.exp(-4.5 * stepDt));
      }
      landingGear.visible = gearDeploy > 0.03;
      landingGear.scale.set(1, Math.max(0.05, gearDeploy), 1);

      // Animate STOVL lift-fan bay door & swiveling aft exhaust nozzle
      const nozDeg = clamp(state.nozzleDeg ?? 0, 0, 90);
      const nozFrac = clamp(nozDeg / 90, 0, 1);
      liftFanDoorPivot.rotation.x = nozFrac * 1.15;
      nozzlePivot.rotation.x = -nozDeg * DEG2RAD;

      const engineDead = state.crashed || Boolean(failures?.engineOut) || state.fuel <= 0;
      if (nozDeg > 15 && !engineDead && state.throttle > 0.1) {
        const liftGlow = clamp(nozFrac * state.throttle * 1.4, 0.2, 1.5);
        liftFanGlowMat.color.setRGB(0.25 * liftGlow, 0.7 * liftGlow, 1.1 * liftGlow);
        liftFanNozzleMat.color.setRGB(1.8 * liftGlow, 0.85 * liftGlow, 0.25 * liftGlow);
      } else {
        liftFanGlowMat.color.setHex(0x0f172a);
        liftFanNozzleMat.color.setHex(0x1e293b);
      }

      const showJetFlame = !engineDead && (state.afterburner || (nozDeg >= 30 && state.throttle > 0.35));
      const powerFrac = state.afterburner
        ? Math.max(0.25, computeThrottleSplit(vtolDef, state.throttle).abFrac)
        : clamp(state.throttle * 0.72, 0.2, 0.75);
      const lenFactor = nozDeg >= 45 ? 0.42 : 1.0;
      afterburner.update(showJetFlame, engineDead, state.throttle, powerFrac, lenFactor, 3.8, 5.5, elapsed);

      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
    },
    resetState(): void {
      gearDeploy = 1;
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
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xffaa33, transparent: true, opacity: 0.92, depthWrite: false });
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

  // Lazy HDR 4x MSAA post-processing composer & IBL (created only when Advanced mode is active)
  interface AdvancedPipeline {
    composer: EffectComposer;
    bloomPass: UnrealBloomPass;
    atmosphericPass: ShaderPass;
    outputPass: OutputPass;
    sky: Sky;
    pmremGenerator: THREE.PMREMGenerator;
    pmremScene: THREE.Scene;
    pmremSky: Sky;
    pmremGroundMat: THREE.MeshBasicMaterial;
    envCache: Partial<Record<StaticTimeOfDay, THREE.WebGLRenderTarget>>;
  }
  let adv: AdvancedPipeline | null = null;

  function ensureAdvancedPipeline(): AdvancedPipeline {
    if (adv) return adv;
    const pr = getQualityRenderConfig('advanced', window.devicePixelRatio || 1).pixelRatio;
    const renderTarget = new THREE.WebGLRenderTarget(viewportW, viewportH, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    const composer = new EffectComposer(renderer, renderTarget);
    const renderPass = new RenderPass(scene, camera);
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(viewportW, viewportH), 0.16, 0.32, 1.65);
    const atmosphericPass = new ShaderPass(createAtmosphericPostShader());
    const outputPass = new OutputPass();
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(atmosphericPass);
    composer.addPass(outputPass);
    composer.setPixelRatio(pr);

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
      composer,
      bloomPass,
      atmosphericPass,
      outputPass,
      sky,
      pmremGenerator,
      pmremScene,
      pmremSky,
      pmremGroundMat,
      envCache: {},
    };
    return adv;
  }

  function disposeAdvancedPipeline(): void {
    if (!adv) return;
    scene.environment = null;
    scene.environmentIntensity = 0;
    scene.remove(adv.sky);
    disposeObjectTree(adv.sky);
    disposeObjectTree(adv.pmremScene);
    adv.pmremGenerator.dispose();
    for (const key of Object.keys(adv.envCache) as StaticTimeOfDay[]) {
      adv.envCache[key]?.dispose();
    }
    adv.composer.dispose();
    adv.bloomPass.dispose();
    adv.atmosphericPass.dispose();
    adv.outputPass.dispose();
    adv = null;
  }

  const maxAniso = renderer.capabilities?.getMaxAnisotropy?.() ?? 4;
  const textures = createProceduralTextures(maxAniso);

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

  const terrain = createTerrainUpdater(textures.terrainDetail);
  scene.add(terrain.mesh);

  const oceanCtrl = createOceanShader();
  oceanCtrl.setHeightField(terrain.heightTexture, terrain.getAnchorX(), terrain.getAnchorZ(), WORLD_SIZE, TERRAIN_GRID);
  const simpleOceanMat = new THREE.MeshLambertMaterial({ color: 0x0e5a7f });
  const oceanGeo = new THREE.PlaneGeometry(WORLD_SIZE * 2.5, WORLD_SIZE * 2.5);
  const ocean = new THREE.Mesh(oceanGeo, simpleOceanMat);
  ocean.rotation.x = -Math.PI / 2;
  scene.add(ocean);

  const scatter = createGroundScatter();
  scene.add(scatter.group);

  const alpineWater = createAlpineWaterFeatures();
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
    white: makeHaloMat(textures.glowHalo, 0xffe4b5, 0.16),
    green: makeHaloMat(textures.glowHalo, 0x22c55e, 0.16),
    red: makeHaloMat(textures.glowHalo, 0xef4444, 0.16),
  };

  const airfieldVisuals: AirfieldVisual[] = [];
  for (const af of AIRFIELDS) {
    const { group, visual } = createAirfieldGroup(af, textures, towerWindowMat, edgeLightMaterials, haloMaterials);
    scene.add(group);
    airfieldVisuals.push(visual);
  }

  const sharedCraftGeos = createSharedCraftGeometries();
  const airportVisuals = createAirportVisuals(scene, textures, towerWindowMat, sharedCraftGeos);
  const clouds = createClouds(textures.cloudPuff);
  scene.add(clouds.group);

  const navMats = createNavLightMaterials(3.5);
  const sidewinderGeos = createSidewinderGeometries();
  const aircraftModels: Record<AircraftId, AircraftVisual> = {
    prop: createHighWingPropModel(textures, navMats, PROP_MODEL_SPEC),
    float: createHighWingPropModel(textures, navMats, FLOAT_MODEL_SPEC),
    jet: createJetModel(textures, navMats, sidewinderGeos),
    vtol: createVtolModel(textures, navMats, sidewinderGeos),
    blackbird: createBlackbirdModel(textures, navMats),
  };
  const aircraftModelEntries = Object.entries(aircraftModels) as [AircraftId, AircraftVisual][];
  const aircraftModelValues = Object.values(aircraftModels);
  aircraftModels.float.root.visible = false;
  aircraftModels.jet.root.visible = false;
  aircraftModels.vtol.root.visible = false;
  aircraftModels.blackbird.root.visible = false;
  scene.add(
    aircraftModels.prop.root,
    aircraftModels.float.root,
    aircraftModels.jet.root,
    aircraftModels.vtol.root,
    aircraftModels.blackbird.root,
  );

  const effects = createEffectsManager(scene, textures, sidewinderGeos);
  const ambientVisuals = createAmbientVisuals(scene, textures, sharedCraftGeos);
  const carrierVisuals = createCarrierVisuals(scene, textures);
  const refuelVisuals = createRefuelVisuals(scene, textures);
  const ejectionVisuals = createEjectionVisuals(scene);
  const landmarkVisuals = createLandmarkVisuals(scene, textures.glowHalo);
  const worldLifeVisuals = createWorldLifeVisuals(scene);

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
  for (let i = 0; i < 14; i++) {
    const ang = (i / 14) * Math.PI * 2;
    const rad = i < 8 ? 240 : 420;
    const sp = new THREE.Sprite(i >= 8 ? stormAnvilMat : stormCloudMat);
    sp.position.set(Math.cos(ang) * rad, i >= 8 ? 165 : 40 + (i % 3) * 35, Math.sin(ang) * rad);
    sp.scale.set(i >= 8 ? 640 : 480, i >= 8 ? 220 : 180, 1);
    stormGroup.add(sp);
  }
  const coreCloud = new THREE.Sprite(stormCloudMat);
  coreCloud.position.set(0, 70, 0);
  coreCloud.scale.set(620, 260, 1);
  stormGroup.add(coreCloud);

  const rainShaftMat = new THREE.MeshBasicMaterial({
    color: 0x475569,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const rainShaftGeo = new THREE.CylinderGeometry(340, 560, 320, 18, 1, true);
  const rainShaft = new THREE.Mesh(rainShaftGeo, rainShaftMat);
  rainShaft.position.set(0, -135, 0);
  stormGroup.add(rainShaft);

  const BOLT_SEGS = 12;
  const boltPositions = new Float32Array((BOLT_SEGS + 1) * 3);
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
  const boltLine = new THREE.Line(boltGeo, boltMat);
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

  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.35, depthWrite: false });
  const shadowDisc = new THREE.Mesh(new THREE.CircleGeometry(1, 18), shadowMat);
  shadowDisc.rotation.x = -Math.PI / 2;
  scene.add(shadowDisc);

  // Area 52 secret monolith + cyan beacon on unmarked outer island
  const monolithMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.15, metalness: 0.92 });
  const monolithMesh = addBox(
    scene,
    2.2,
    10,
    0.8,
    monolithMat,
    MONOLITH_POS.x,
    MONOLITH_POS.y,
    MONOLITH_POS.z,
    true,
    true,
  );
  const monolithGlowMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
  monolithGlowMat.color.setRGB(1.8, 3.2, 3.6);
  const monolithOrb = addMesh(monolithMesh, new THREE.SphereGeometry(0.45, 8, 8), monolithGlowMat, 0, 5.4, 0, false, false);

  // Mission 3D checkpoint gate rings (active + next preview)
  const gateGeo = new THREE.TorusGeometry(1, 0.04, 10, 32);
  const activeGateMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.85 });
  const nextGateMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.36 });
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

  const SIMPLE_SKY_COLORS: Record<StaticTimeOfDay, { zenith: number; horizon: number; nadir: number; ocean: number; exposure: number; hemiIntensity: number; sunIntensity: number }> = {
    day: { zenith: 0x1e60b5, horizon: 0x89bee5, nadir: 0x36526a, ocean: 0x0d5078, exposure: 0.90, hemiIntensity: 0.66, sunIntensity: 1.45 },
    sunset: { zenith: 0x323b66, horizon: 0xd87a4a, nadir: 0x3b2a30, ocean: 0x1b405a, exposure: 1.04, hemiIntensity: 0.68, sunIntensity: 1.50 },
    night: { zenith: 0x040914, horizon: 0x0f1c34, nadir: 0x050a14, ocean: 0x07182c, exposure: 1.15, hemiIntensity: 0.64, sunIntensity: 0.65 },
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
  let cloudDriftX = 0;
  let cloudDriftZ = 0;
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

  function applyTimeOfDay(tod: TimeOfDay, force = false, solarPhase = 0): void {
    const bucketChanged = tod === 'live';
    const quant = tod === 'live' ? Math.round(((solarPhase % 1) + 1) % 1 * 240) : -1;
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
      simpleOceanMat.color.setHex(simpleSpec.ocean);
      if (adv) adv.sky.visible = false;
      scene.environment = null;
      scene.environmentIntensity = 0;
    } else {
      const pipeline = ensureAdvancedPipeline();
      pipeline.sky.visible = true;
      configureSkyUniforms(pipeline.sky, p, p.showSunDisc);

      let envRT = pipeline.envCache[bucket];
      if (!envRT) {
        const bp = TIME_PRESETS[bucket];
        configureSkyUniforms(pipeline.pmremSky, bp, 0);
        pipeline.pmremGroundMat.color.setHex(PMREM_GROUND_COLORS[bucket]);
        envRT = pipeline.pmremGenerator.fromScene(pipeline.pmremScene, 0.04, 0.1, 100);
        pipeline.envCache[bucket] = envRT;
      }
      scene.environment = envRT.texture;
      scene.environmentIntensity = p.envIntensity;

      oceanCtrl.update(elapsedVisualTime, lightDirVec, {
        deepColor: p.oceanDeep,
        shallowColor: p.oceanShallow,
        skyColor: p.oceanSky,
        horizonColor: p.oceanHorizon,
        fogColor: p.fog,
        fogDensity: p.fogDensity,
        sunColor: p.sunColor,
        sunGlitterScale: p.oceanGlitter,
      });
    }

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
    (cu.uSunColor.value as THREE.Color).setHex(p.sunColor);
    (cu.uOpacity.value as number) = p.cloudOpacity;

    towerWindowMat.emissiveIntensity = p.windowGlow;
    const gBoost = 1 + p.runwayGlowBoost;
    edgeLightMaterials.white.color.setHex(0xfff3c4).multiplyScalar(gBoost);
    edgeLightMaterials.green.color.setHex(0x22c55e).multiplyScalar(gBoost);
    edgeLightMaterials.red.color.setHex(0xef4444).multiplyScalar(gBoost);
    haloMaterials.white.opacity = p.haloOpacity;
    haloMaterials.green.opacity = p.haloOpacity;
    haloMaterials.red.opacity = p.haloOpacity;

    wasEmergencyLights = false;
    for (const v of aircraftModelValues) {
      v.landingLight.setPower(p.landingLight, !isSimple);
    }
  }

  applyTimeOfDay('day', true);

  function applyQuality(quality: GraphicsQuality): void {
    if (quality === activeQuality) return;
    activeQuality = quality;
    const cfg = getQualityRenderConfig(quality, window.devicePixelRatio || 1);
    const isSimple = quality === 'simple';

    renderer.shadowMap.enabled = cfg.shadows;
    sun.castShadow = cfg.shadows;
    renderer.setPixelRatio(cfg.pixelRatio);
    renderer.setSize(viewportW, viewportH);

    terrain.setSimpleMode(isSimple);
    scatter.setSimpleMode(isSimple);
    clouds.setSimpleMode(!cfg.denseClouds);
    ocean.material = cfg.useOceanShader ? oceanCtrl.material : simpleOceanMat;

    if (isSimple) {
      disposeAdvancedPipeline();
      sun.dispose();
      sun.shadow.map = null;
      sun.shadow.mapPass = null;
    } else {
      const pipeline = ensureAdvancedPipeline();
      pipeline.composer.setPixelRatio(cfg.pixelRatio);
      pipeline.bloomPass.enabled = cfg.bloom;
    }

    applyTimeOfDay(activeTod, true, lastSolarPhase);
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
        for (const key of Object.keys(adv.envCache) as StaticTimeOfDay[]) {
          adv.envCache[key]?.dispose();
          delete adv.envCache[key];
        }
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
    for (const av of airfieldVisuals) {
      const af = av.def;
      const { along } = getLocalRunwayCoords(state.position.x, state.position.z, af);
      const heightAbove = Math.max(0, state.position.y - gearHeight - af.elevation);
      const aimOffset = getAimOffset(af);
      updateBar(av.primaryPapiMats, av.primaryPapiHalos, computePapiLights(heightAbove, -aimOffset - along, tmpPapi));
      updateBar(av.reciprocalPapiMats, av.reciprocalPapiHalos, computePapiLights(heightAbove, along - aimOffset, tmpPapi));
    }
  }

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
      const isSimple = activeQuality === 'simple';
      if (!isSimple && adv) {
        (adv.sky.material.uniforms.time.value as number) = elapsedVisualTime;
      }

      const eject = updateOpts?.eject;
      const pilotOut = Boolean(eject && eject.phase !== 'none');
      const focusPos =
        updateOpts?.overrideCamLookAt ??
        (pilotOut && eject ? eject.pilotPos : state.position);
      const liveTowerMode = effectiveCamMode === 'tower' && !updateOpts?.overrideCamPos;
      const onCarrierNow = Boolean(pilotOut && eject ? eject.onCarrier : state.onCarrier);
      const towerTarget = liveTowerMode
        ? resolveTowerCameraTarget(focusPos, onCarrierNow, updateOpts?.carrier, updateOpts?.targetAirfield)
        : null;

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
        if (terrain.recenterIfNeeded(terrainFocusVec.x, terrainFocusVec.z)) {
          oceanCtrl.setHeightField(terrain.heightTexture, terrain.getAnchorX(), terrain.getAnchorZ(), WORLD_SIZE, TERRAIN_GRID);
        }
        ocean.position.set(terrainFocusVec.x, 0, terrainFocusVec.z);
      } else {
        if (terrain.recenterIfNeeded(focusPos.x, focusPos.z)) {
          oceanCtrl.setHeightField(terrain.heightTexture, terrain.getAnchorX(), terrain.getAnchorZ(), WORLD_SIZE, TERRAIN_GRID);
        }
        ocean.position.set(focusPos.x, 0, focusPos.z);
      }
      const todPreset = activeSolarPreset;
      const effectiveFogDensity = todPreset.fogDensity * (updateOpts?.fogScale ?? 1);
      fog.density = effectiveFogDensity;
      clouds.group.position.y = -(updateOpts?.cloudDropM ?? 0);

      const storm = updateOpts?.storm;
      const flash = storm ? storm.lightningFlash : 0;
      const stormMood = storm?.active ? 1 : clamp(Math.max(storm?.intensityAtPlayer ?? 0, storm?.squallFactor ?? 0), 0, 1);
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

      if (storm && (storm.active || storm.offshoreActive)) {
        const distHome = storm.active ? Math.hypot(focusPos.x - storm.centerX, focusPos.z - storm.centerZ) : Infinity;
        const distCyclone = storm.offshoreActive ? Math.hypot(focusPos.x - storm.cycloneX, focusPos.z - storm.cycloneZ) : Infinity;
        const showCyclone = storm.offshoreActive && distCyclone < distHome && distCyclone < 9500;
        if (showCyclone) {
          stormGroup.visible = true;
          stormGroup.position.set(storm.cycloneX, 380, storm.cycloneZ);
          stormGroup.scale.set(2.6, 1.8, 2.6);
        } else if (storm.active) {
          stormGroup.visible = true;
          stormGroup.position.set(storm.centerX, storm.baseAltM, storm.centerZ);
          stormGroup.scale.set(1, 1, 1);
        } else {
          stormGroup.visible = false;
        }
        if (storm.boltActive) {
          boltLine.visible = true;
          if (storm.boltSeed !== lastBoltSeed) {
            lastBoltSeed = storm.boltSeed;
            const topY = showCyclone ? 1100 : storm.baseAltM + 20;
            const botY = storm.boltPos.y;
            for (let i = 0; i <= BOLT_SEGS; i++) {
              const frac = i / BOLT_SEGS;
              const jx = i === 0 || i === BOLT_SEGS ? 0 : Math.sin(storm.boltSeed * 19 + i * 7.3) * 32;
              const jz = i === 0 || i === BOLT_SEGS ? 0 : Math.cos(storm.boltSeed * 23 + i * 5.9) * 32;
              boltPosAttr.setXYZ(
                i,
                storm.boltPos.x + jx,
                topY + (botY - topY) * frac,
                storm.boltPos.z + jz,
              );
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

      const sunInScatter =
        activeSolarBucket === 'night'
          ? 0.04
          : (activeSolarBucket === 'sunset' ? 0.55 : 0.14) * (1 - stormMood * 0.65);
      const cloudCoverage = clamp(todPreset.cloudCoverage + stormMood * 0.42, 0, 0.95);
      const cloudShadowStrength =
        activeSolarBucket === 'night'
          ? 0
          : (activeSolarBucket === 'sunset' ? 0.22 : 0.38) * (1 - stormMood * 0.72);

      const cu = clouds.material.uniforms;
      (cu.uSunDir.value as THREE.Vector3).copy(lightDirVec);
      (cu.uSunColor.value as THREE.Color).setHex(todPreset.sunColor);
      (cu.uFogColor.value as THREE.Color).copy(fog.color);
      (cu.uFogDensity.value as number) = effectiveFogDensity;
      (cu.uSunInScatter.value as number) = sunInScatter;
      clouds.update(focusPos.x, focusPos.z);

      const awu = alpineWater.material.uniforms;
      (awu.uTime.value as number) = elapsedVisualTime;
      (awu.uSunDir.value as THREE.Vector3).copy(lightDirVec);
      (awu.uSunColor.value as THREE.Color).setHex(todPreset.sunColor);
      (awu.uSkyColor.value as THREE.Color).setHex(todPreset.oceanSky);
      (awu.uHorizonColor.value as THREE.Color).setHex(todPreset.oceanHorizon);
      (awu.uFogColor.value as THREE.Color).copy(fog.color);
      (awu.uFogDensity.value as number) = effectiveFogDensity;
      (awu.uSunInScatter.value as number) = sunInScatter;

      if (!isSimple) {
        const waveScale = clamp(0.65 + windSpeed / 9.5 + stormMood * 0.85, 0.55, 2.2);
        const foamScale = clamp((windSpeed - 3.5) / 11 + stormMood * 0.75, 0.08, 1);
        const fogHex = fog.color.getHex();
        (oceanCtrl.material.uniforms.uWaveScale.value as number) = waveScale;
        (oceanCtrl.material.uniforms.uFoamScale.value as number) = foamScale;
        (oceanCtrl.material.uniforms.uSunInScatter.value as number) = sunInScatter;
        (oceanCtrl.material.uniforms.uCloudCoverage.value as number) = cloudCoverage;
        (oceanCtrl.material.uniforms.uCloudShadowStrength.value as number) = cloudShadowStrength;
        (oceanCtrl.material.uniforms.uFogColor.value as THREE.Color).copy(fog.color);
        (oceanCtrl.material.uniforms.uFogDensity.value as number) = effectiveFogDensity;
        oceanCtrl.setCloudDrift(cloudDriftX, cloudDriftZ);
        oceanCtrl.update(elapsedVisualTime, lightDirVec);

        terrain.updateShader({
          sunDir: lightDirVec,
          sunColor: todPreset.sunColor,
          fogColor: fogHex,
          fogDensity: effectiveFogDensity,
          cloudDriftX,
          cloudDriftZ,
          cloudCoverage,
          cloudShadowStrength,
          sunInScatter,
        });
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
        shadowFocusVec.set(
          focusPos.x,
          lerp(focusPos.y, groundY, clamp(aglMeters / 220, 0, 0.75)),
          focusPos.z,
        );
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
      }

      // Animate windsocks & tower rotating beacon
      for (const av of airfieldVisuals) {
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
        av.windsockCone.rotation.x = -droop + Math.sin(elapsedVisualTime * (4 + windSpeed)) * 0.08;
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
        const eBoost = (1 + todPreset.runwayGlowBoost) * (1.2 + 2.8 * flash);
        edgeLightMaterials.white.color.setHex(0xfff3c4).multiplyScalar(eBoost);
        edgeLightMaterials.green.color.setHex(0x22c55e).multiplyScalar(eBoost);
        edgeLightMaterials.red.color.setHex(0xef4444).multiplyScalar(eBoost);
        haloMaterials.white.opacity = clamp(todPreset.haloOpacity + 0.55 * flash, 0, 1);
        haloMaterials.green.opacity = clamp(todPreset.haloOpacity + 0.55 * flash, 0, 1);
        haloMaterials.red.opacity = clamp(todPreset.haloOpacity + 0.55 * flash, 0, 1);
      } else if (wasEmergencyLights) {
        wasEmergencyLights = false;
        const gBoost = 1 + todPreset.runwayGlowBoost;
        edgeLightMaterials.white.color.setHex(0xfff3c4).multiplyScalar(gBoost);
        edgeLightMaterials.green.color.setHex(0x22c55e).multiplyScalar(gBoost);
        edgeLightMaterials.red.color.setHex(0xef4444).multiplyScalar(gBoost);
        haloMaterials.white.opacity = todPreset.haloOpacity;
        haloMaterials.green.opacity = todPreset.haloOpacity;
        haloMaterials.red.opacity = todPreset.haloOpacity;
      }

      if (updateOpts?.monolithAwake) {
        const pulse = 1 + 0.55 * Math.sin(elapsedVisualTime * 7);
        monolithGlowMat.color.setRGB(1.8 * pulse * 2.2, 3.2 * pulse * 2.2, 3.6 * pulse * 2.2);
        monolithOrb.scale.setScalar(1.4 + 0.45 * Math.sin(elapsedVisualTime * 7));
      } else {
        monolithGlowMat.color.setRGB(1.8, 3.2, 3.6);
        monolithOrb.scale.setScalar(1);
      }

      updatePapiLights(state, acDef.gearHeight);
      airportVisuals.update(elapsedVisualTime, todPreset.runwayGlowBoost, todPreset.haloOpacity);
      if (updateOpts?.landmarks) {
        landmarkVisuals.update(updateOpts.landmarks, activeDuskNightFrac, (updateOpts.fogScale ?? 1) > 1.5);
      }
      if (updateOpts?.worldLife) {
        worldLifeVisuals.update(updateOpts.worldLife, activeDuskNightFrac);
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

      const renderLagSec = updateOpts?.renderLagSec ?? 0;
      const inCockpit = effectiveCamMode === 'cockpit';
      const inAircraftCockpit = inCockpit && !pilotOut;
      if (!hideAircraft) {
        activeVisual.root.position.copy(state.position);
        activeVisual.root.quaternion.copy(state.quaternion);
        activeVisual.landingLight.setPower(todPreset.landingLight, !isSimple && !inAircraftCockpit && !state.crashed);
        activeVisual.updateVisuals(state, input, dt, elapsedVisualTime, updateOpts?.weapons, inAircraftCockpit, updateOpts?.failures);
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
        effects.update(
          updateOpts.weapons,
          state,
          dt,
          elapsedVisualTime,
          {
            tintHex: todPreset.cloudMid,
            fogColorHex: fog.color.getHex(),
            fogDensity: effectiveFogDensity,
            sunDir: lightDirVec,
            sunColorHex: todPreset.sunColor,
            simpleGraphics: isSimple,
            smokeEnabled: updateOpts.smokeEnabled,
            smokePalette: updateOpts.smokePalette,
            showThermals: updateOpts.showThermals,
            volcanoErupting: updateOpts.volcanoErupting,
          },
          updateOpts.ambient,
          updateOpts.carrier,
          eject,
          updateOpts.firefighting,
          updateOpts.failures,
          renderLagSec,
        );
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
        ambientVisuals.update(updateOpts.ambient, renderLagSec);
      }
      if (updateOpts?.carrier) {
        carrierVisuals.update(updateOpts.carrier, state, Boolean(towerTarget?.onCarrier), renderLagSec);
      }
      if (updateOpts?.refuel) {
        refuelVisuals.update(updateOpts.refuel, renderLagSec);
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
      for (const [id, v] of aircraftModelEntries) {
        v.cockpit.group.visible = inAircraftCockpit && id === activeAircraftId;
      }
      if (inAircraftCockpit) {
        const cockpitAf = updateOpts?.targetAirfield ?? getNearestAirfield(state.position.x, state.position.z);
        const refreshPanels = dt > 0 || snapCamera || aircraftSwitched || !wasInAircraftCockpit;
        activeVisual.cockpit.update(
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
        desiredFov = updateOpts.overrideCamLookAt
          ? 64
          : computeTowerFov(dist, cameraLook.towerZoom, baseFov);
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
          showcaseYaw = wrapAngleRad(showcaseYaw + dt * 0.14);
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
              ? getSurfaceHeight(desiredCamPos.x, desiredCamPos.z, desiredCamPos.y, state.onCarrier, updateOpts?.carrier)
              : getTerrainHeight(desiredCamPos.x, desiredCamPos.z),
          ) + 1.2;
        if (desiredCamPos.y < camFloorY) desiredCamPos.y = camFloorY;

        if (showcaseMode) {
          desiredLookAt.set(0, 0.35 - r * 0.08, 0).applyQuaternion(state.quaternion).add(state.position);
        } else {
          const centerWeight = clamp(Math.hypot(cameraLook.yaw, cameraLook.pitch) / 0.35, 0, 1);
          lookOffset
            .set(0, 0.6 * (1 - centerWeight * 0.5), -12 * (1 - centerWeight))
            .applyQuaternion(state.quaternion);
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
      if (adv) adv.sky.position.copy(camera.position);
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
        if (Math.abs(camera.fov - desiredFov) > 0.05) {
          camera.fov = desiredFov;
          projDirty = true;
        }
      } else {
        const fovAlpha = 1 - Math.exp(-6 * lookDt);
        const nextFov = camera.fov + (desiredFov - camera.fov) * fovAlpha;
        if (Math.abs(camera.fov - nextFov) > 0.02) {
          camera.fov = nextFov;
          projDirty = true;
        }
      }
      if (projDirty) {
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld();

      if (!isSimple && adv) {
        sunWorldPosVec.copy(camera.position).addScaledVector(lightDirVec, 3200);
        sunWorldPosVec.project(camera);
        camFwdVec.set(0, 0, -1).applyQuaternion(camera.quaternion);
        const lookDot = Math.max(0, camFwdVec.dot(lightDirVec));
        const elevGate = smoothstep(-0.06, 0.18, lightDirVec.y) * (activeSolarBucket === 'night' ? 0 : 1);
        const glare =
          Math.pow(lookDot, 14.0) *
          elevGate *
          (1 - stormMood * 0.85) *
          0.16 *
          (activeSolarBucket === 'sunset' ? 1.5 : 1);
        const atmU = adv.atmosphericPass.uniforms;
        (atmU.uSunScreenPos.value as THREE.Vector2).set(sunWorldPosVec.x * 0.5 + 0.5, sunWorldPosVec.y * 0.5 + 0.5);
        (atmU.uSunColor.value as THREE.Color).setHex(todPreset.sunColor);
        (atmU.uSunGlare.value as number) = sunWorldPosVec.z <= 1 ? glare : 0;
        (atmU.uAspect.value as number) = viewportW / viewportH;
        (atmU.uVignette.value as number) = inAircraftCockpit ? 0.08 : 0.15;
      }

      if (!contextLost) {
        if (!isSimple && adv) {
          adv.composer.render();
        } else {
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
      renderer.setSize(viewportW, viewportH);
      if (adv) {
        adv.composer.setSize(viewportW, viewportH);
      }
    },

    dispose(): void {
      releaseActivePointer();
      listeners.abort();
      canvas.classList.remove('can-look', 'looking');
      for (const v of aircraftModelValues) v.cockpit.dispose();
      effects.dispose();
      airportVisuals.dispose();
      ambientVisuals.dispose();
      sharedCraftGeos.airlinerWing.dispose();
      sharedCraftGeos.widebodyWing.dispose();
      sharedCraftGeos.patrolWing.dispose();
      sharedCraftGeos.strutGeo.dispose();
      sharedCraftGeos.tireGeo.dispose();
      carrierVisuals.dispose();
      refuelVisuals.dispose();
      landmarkVisuals.dispose();
      worldLifeVisuals.dispose();
      disposeAdvancedPipeline();
      sun.dispose();
      disposeObjectTree(scene);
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
