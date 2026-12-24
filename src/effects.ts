import * as THREE from 'three';
import { getAircraftDef, isJetClass } from './aircraft';
import type { AmbientEvent, AmbientState, TrafficAircraftBase } from './ambient';
import { CARRIER_DECK_Y, type CarrierState } from './carrier';
import type { EjectionState } from './ejection';
import type { FailureState } from './failures';
import type { FirefightingEvent, FirefightingState } from './firefighting';
import { clamp, lerp, setCraftOrientation, wrapAngleRad, wrapPositive } from './math';
import { createExtrudedShape, disposeObjectTree, makeHaloMat } from './meshUtils';
import type { FlightState } from './physics';
import { getTerrainHeight, MT_PYRE_POS } from './terrain';
import { CONTAINER_PORT_SPEC, HYDRO_DAM_SPEC, OFFSHORE_RIG_SPEC } from './civilization';
import {
  AERIAL_HAZE_GLSL,
  createShipWakeMaterial,
  DEPTH_SOFT_GLSL,
  FALLBACK_DEPTH_TEX,
  type WorldAtmosphereUniforms,
} from './shaders';
import type { ProceduralTextures } from './textures';
import { sampleVolcanoActivity } from './weather';
import type { WorldLifeEvent } from './worldLife';
import {
  MAX_ACTIVE_FLARES,
  MAX_ACTIVE_MISSILES,
  type MissileState,
  type TargetEntity,
  type TracerRound,
  type WeaponEvent,
  type WeaponSystemState,
} from './weapons';

const MAX_PUFFS = 1280;
const MAX_EXPLOSIONS = 12;
const MAX_ENEMY_MISSILES = 8;
const MAX_CIWS_TRACERS = 96;
const MAX_PLAYER_BULLETS = 96;
const MAX_FIREWORKS = 8;
const MAX_LAVA_BOMBS = 28;

export type SmokePalette = 'default' | 'tricolor' | 'cyan' | 'rainbow';
export const SMOKE_PALETTES: readonly SmokePalette[] = ['default', 'tricolor', 'cyan', 'rainbow'];
export const SMOKE_PALETTE_LABELS: Record<SmokePalette, string> = {
  default: 'SMK',
  tricolor: 'SMK: TRI',
  cyan: 'SMK: CYN',
  rainbow: 'SMK: RNB',
};

function rainbowRgb(phase: number, out: [number, number, number], boost = 1): [number, number, number] {
  const h = wrapPositive(phase, 1) * 6;
  const x = 1 - Math.abs((h % 2) - 1);
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 1) {
    r = 1;
    g = x;
  } else if (h < 2) {
    r = x;
    g = 1;
  } else if (h < 3) {
    g = 1;
    b = x;
  } else if (h < 4) {
    g = x;
    b = 1;
  } else if (h < 5) {
    r = x;
    b = 1;
  } else {
    r = 1;
    b = x;
  }
  out[0] = (0.2 + 0.8 * r) * boost;
  out[1] = (0.2 + 0.8 * g) * boost;
  out[2] = (0.2 + 0.8 * b) * boost;
  return out;
}
const _tmpVec = new THREE.Vector3();
const _primaryFlarePos = new THREE.Vector3();
const _tracerDir = new THREE.Vector3();
const _negZ = new THREE.Vector3(0, 0, -1);
const _tracerDummy = new THREE.Object3D();

const _viperQuat = new THREE.Quaternion();
const _exhaustDefaultX: readonly number[] = [0];
const _exhaustHornetX: readonly number[] = [-0.5, 0.5];
const _exhaustBlackbirdX: readonly number[] = [-2.65, 2.65];

const AIRSHOW_NOZZLES_BLACKBIRD: readonly (readonly [number, number, number])[] = [
  [-2.65, 0.04, 5.1],
  [2.65, 0.04, 5.1],
];
const AIRSHOW_NOZZLES_HORNET_TRI: readonly (readonly [number, number, number])[] = [
  [-6.24, 0.04, 2.15],
  [0, 0.04, 5.3],
  [6.24, 0.04, 2.15],
];
const AIRSHOW_NOZZLES_HORNET: readonly (readonly [number, number, number])[] = [
  [-6.24, 0.04, 2.15],
  [6.24, 0.04, 2.15],
];
const AIRSHOW_NOZZLES_JET_TRI: readonly (readonly [number, number, number])[] = [
  [-4.95, 0.02, 1.85],
  [0, 0.04, 5.6],
  [4.95, 0.02, 1.85],
];
const AIRSHOW_NOZZLES_JET: readonly (readonly [number, number, number])[] = [
  [-4.95, 0.02, 1.85],
  [4.95, 0.02, 1.85],
];
const AIRSHOW_NOZZLES_PROP: readonly (readonly [number, number, number])[] = [[0, 0.05, 3.3]];

function getExhaustAnchor(
  aircraftId: FlightState['aircraftId'],
  defaultY: number,
  defaultZ: number,
): { xs: readonly number[]; y: number; z: number } {
  if (aircraftId === 'blackbird') return { xs: _exhaustBlackbirdX, y: 0.04, z: 5.05 };
  if (aircraftId === 'hornet') return { xs: _exhaustHornetX, y: -0.01, z: 5.18 };
  return { xs: _exhaustDefaultX, y: defaultY, z: defaultZ };
}

function syncTracerInstancedMesh(
  mesh: THREE.InstancedMesh,
  tracers: readonly TracerRound[],
  maxCount: number,
  renderLagSec = 0,
): void {
  const count = Math.min(maxCount, tracers.length);
  mesh.count = count;
  if (count === 0) return;
  for (let i = 0; i < count; i++) {
    const tr = tracers[i];
    _tracerDummy.position.copy(tr.position).addScaledVector(tr.velocity, renderLagSec);
    if (tr.velocity.lengthSq() > 1) {
      _tracerDir.copy(tr.velocity).normalize();
      _tracerDummy.quaternion.setFromUnitVectors(_negZ, _tracerDir);
    }
    _tracerDummy.scale.set(1, 1, 1);
    _tracerDummy.updateMatrix();
    mesh.setMatrixAt(i, _tracerDummy.matrix);
  }
  mesh.instanceMatrix.clearUpdateRanges();
  mesh.instanceMatrix.addUpdateRange(0, count * 16);
  mesh.instanceMatrix.needsUpdate = true;
}

interface PuffSlot {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  startScale: number;
  endScale: number;
  startAlpha: number;
  angle: number;
  spin: number;
  r0: number;
  g0: number;
  b0: number;
  r1: number;
  g1: number;
  b1: number;
  drag: number;
  buoyancy: number;
}

interface ExplosionSlot {
  active: boolean;
  age: number;
  duration: number;
  scale: number;
  isWater: boolean;
  core: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
}

interface MissileVisualSlot {
  root: THREE.Group;
  plume: THREE.Group;
}

interface TargetVisualSlot {
  root: THREE.Group;
  spinner?: THREE.Object3D;
  smokeAcc: number;
  prevHeadingRad?: number;
  bankRad?: number;
}

interface EffectsEnvParams {
  tintHex: number;
  fogColorHex: number;
  fogDensity: number;
  horizonColorHex?: number;
  antiSunHorizonColorHex?: number;
  sunInScatter?: number;
  sunDir?: THREE.Vector3;
  sunColorHex?: number;
  simpleGraphics?: boolean;
  smokeEnabled?: boolean;
  smokePalette?: SmokePalette;
  showThermals?: boolean;
  volcanoErupting?: boolean;
  windVector?: THREE.Vector3;
}

interface EffectsManager {
  setVisible(visible: boolean): void;
  setSoftDepth(
    depthTex: THREE.Texture | null,
    near: number,
    far: number,
    bufW: number,
    bufH: number,
    enabled: boolean,
  ): void;
  handleEvents(events: readonly WeaponEvent[]): void;
  handleFireEvents(events: readonly FirefightingEvent[]): void;
  handleAmbientEvents(events: readonly AmbientEvent[]): void;
  handleWorldLifeEvents(events: readonly WorldLifeEvent[]): void;
  triggerFireworks(origin: THREE.Vector3, count?: number): void;
  update(
    weapons: WeaponSystemState,
    state: FlightState,
    dt: number,
    elapsed: number,
    env?: EffectsEnvParams,
    ambient?: AmbientState,
    carrier?: CarrierState,
    eject?: EjectionState,
    firefighting?: FirefightingState,
    failures?: FailureState,
    renderLagSec?: number,
  ): void;
  reset(): void;
  dispose(): void;
}

interface SidewinderGeometries {
  body: THREE.BufferGeometry;
  nose: THREE.BufferGeometry;
  band: THREE.BufferGeometry;
  canardH: THREE.BufferGeometry;
  canardV: THREE.BufferGeometry;
  finH: THREE.BufferGeometry;
  finV: THREE.BufferGeometry;
}

export function createSidewinderGeometries(): SidewinderGeometries {
  const body = new THREE.CylinderGeometry(0.068, 0.068, 2.35, 10);
  body.rotateX(-Math.PI / 2);
  const nose = new THREE.ConeGeometry(0.068, 0.28, 10);
  nose.rotateX(-Math.PI / 2);
  const band = new THREE.CylinderGeometry(0.071, 0.071, 0.12, 10);
  band.rotateX(-Math.PI / 2);
  return {
    body,
    nose,
    band,
    canardH: new THREE.BoxGeometry(0.32, 0.018, 0.16),
    canardV: new THREE.BoxGeometry(0.018, 0.32, 0.16),
    finH: new THREE.BoxGeometry(0.42, 0.022, 0.26),
    finV: new THREE.BoxGeometry(0.022, 0.42, 0.26),
  };
}

export function createSidewinderVisual(
  bodyMat: THREE.Material,
  darkMat: THREE.Material,
  bandMat: THREE.Material,
  geos: SidewinderGeometries,
): THREE.Group {
  const group = new THREE.Group();

  const body = new THREE.Mesh(geos.body, bodyMat);
  body.castShadow = true;
  group.add(body);

  const nose = new THREE.Mesh(geos.nose, darkMat);
  nose.position.set(0, 0, -1.31);
  group.add(nose);

  const band = new THREE.Mesh(geos.band, bandMat);
  band.position.set(0, 0, -0.55);
  group.add(band);

  for (const [geo, z] of [
    [geos.canardH, -0.82],
    [geos.canardV, -0.82],
    [geos.finH, 0.94],
    [geos.finV, 0.94],
  ] as const) {
    const m = new THREE.Mesh(geo, darkMat);
    m.position.set(0, 0, z);
    group.add(m);
  }

  return group;
}

export function createEffectsManager(
  scene: THREE.Scene,
  textures: ProceduralTextures,
  sidewinderGeos: SidewinderGeometries,
  atmo?: WorldAtmosphereUniforms,
  onSlotCreated?: (root: THREE.Object3D) => void,
): EffectsManager {
  const root = new THREE.Group();
  scene.add(root);

  const missileBodyMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.25 });
  const missileDarkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.6 });
  const missileBandMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.2 });

  const plumeOuterGeo = new THREE.ConeGeometry(0.18, 2.2, 8);
  plumeOuterGeo.rotateX(Math.PI / 2);
  plumeOuterGeo.translate(0, 0, 1.1);
  const plumeOuterMat = new THREE.MeshBasicMaterial({
    color: 0xff8a1a,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  plumeOuterMat.color.setRGB(7.2, 2.9, 0.52);

  const plumeInnerGeo = new THREE.ConeGeometry(0.09, 1.15, 8);
  plumeInnerGeo.rotateX(Math.PI / 2);
  plumeInnerGeo.translate(0, 0, 0.58);
  const plumeInnerMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.96,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  plumeInnerMat.color.setRGB(7.6, 6.5, 4.4);

  const haloMat = makeHaloMat(textures.glowHalo, 0xffaa44, 0.85);
  haloMat.color.setRGB(4.5, 2.4, 0.7);

  const samBandMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.45, metalness: 0.25 });

  function createMissileSlotPool(count: number, bandMat: THREE.Material, scale = 1): MissileVisualSlot[] {
    const slots: MissileVisualSlot[] = [];
    for (let i = 0; i < count; i++) {
      const mGroup = createSidewinderVisual(missileBodyMat, missileDarkMat, bandMat, sidewinderGeos);
      if (scale !== 1) mGroup.scale.setScalar(scale);
      const plume = new THREE.Group();
      plume.position.set(0, 0, 1.2);
      plume.add(new THREE.Mesh(plumeOuterGeo, plumeOuterMat), new THREE.Mesh(plumeInnerGeo, plumeInnerMat));
      const halo = new THREE.Sprite(haloMat);
      halo.scale.setScalar(2.4);
      plume.add(halo);
      mGroup.add(plume);
      mGroup.visible = false;
      root.add(mGroup);
      slots.push({ root: mGroup, plume });
    }
    return slots;
  }

  const missileSlots = createMissileSlotPool(MAX_ACTIVE_MISSILES, missileBandMat);
  const enemyMissileSlots = createMissileSlotPool(MAX_ENEMY_MISSILES, samBandMat, 1.25);

  const tracerGeo = new THREE.BoxGeometry(0.22, 0.22, 13.0);
  const tracerMat = new THREE.MeshBasicMaterial({ color: 0xffe066 });
  tracerMat.color.setRGB(6.5, 4.2, 0.9);
  const tracerMesh = new THREE.InstancedMesh(tracerGeo, tracerMat, MAX_CIWS_TRACERS);
  tracerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  tracerMesh.frustumCulled = false;
  tracerMesh.count = 0;
  root.add(tracerMesh);

  const playerBulletGeo = new THREE.BoxGeometry(0.24, 0.24, 14.5);
  const playerBulletMat = new THREE.MeshBasicMaterial({ color: 0x67e8f9 });
  playerBulletMat.color.setRGB(2.4, 5.2, 6.2);
  const playerBulletMesh = new THREE.InstancedMesh(playerBulletGeo, playerBulletMat, MAX_PLAYER_BULLETS);
  playerBulletMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  playerBulletMesh.frustumCulled = false;
  playerBulletMesh.count = 0;
  root.add(playerBulletMesh);

  const flareCoreGeo = new THREE.SphereGeometry(0.28, 6, 6);
  const flareCoreMat = new THREE.MeshBasicMaterial({ color: 0xfff3b0 });
  flareCoreMat.color.setRGB(9.5, 6.8, 2.2);
  const flareCoreMesh = new THREE.InstancedMesh(flareCoreGeo, flareCoreMat, MAX_ACTIVE_FLARES);
  flareCoreMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  flareCoreMesh.frustumCulled = false;
  flareCoreMesh.count = 0;
  root.add(flareCoreMesh);

  const flareHaloMat = makeHaloMat(textures.glowHalo, 0xffd166, 0.9);
  flareHaloMat.color.setRGB(4.5, 3.2, 1.1);
  const flareHalos: THREE.Sprite[] = [];
  for (let i = 0; i < MAX_ACTIVE_FLARES; i++) {
    const sp = new THREE.Sprite(flareHaloMat);
    sp.visible = false;
    root.add(sp);
    flareHalos.push(sp);
  }

  const missileLight = new THREE.PointLight(0xff8c2b, 0, 85, 1.4);
  missileLight.visible = false;
  root.add(missileLight);

  const explosionLight = new THREE.PointLight(0xff8c2b, 0, 220, 1.3);
  explosionLight.visible = false;
  root.add(explosionLight);

  // Wildfire perimeter glow rings & beacon halos (up to 4 zones)
  const MAX_FIRE_MARKERS = 4;
  const fireRingGeo = new THREE.RingGeometry(0.75, 1.0, 24);
  fireRingGeo.rotateX(-Math.PI / 2);
  const fireRingMat = new THREE.MeshBasicMaterial({
    color: 0xff6b1a,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  fireRingMat.color.setRGB(3.5, 1.2, 0.2);
  const fireRings: THREE.Mesh[] = [];
  const fireHalos: THREE.Sprite[] = [];
  for (let i = 0; i < MAX_FIRE_MARKERS; i++) {
    const ring = new THREE.Mesh(fireRingGeo, fireRingMat);
    ring.visible = false;
    root.add(ring);
    fireRings.push(ring);

    const halo = new THREE.Sprite(haloMat);
    halo.visible = false;
    root.add(halo);
    fireHalos.push(halo);
  }

  // Instanced billboarded soft puff pool (wispy missile smoke, fireballs, ocean spray, tire smoke)
  const puffGeo = new THREE.PlaneGeometry(2, 2);
  const puffColorAlpha = new Float32Array(MAX_PUFFS * 4);
  const puffAngle = new Float32Array(MAX_PUFFS);
  const colorAlphaAttr = new THREE.InstancedBufferAttribute(puffColorAlpha, 4);
  colorAlphaAttr.setUsage(THREE.DynamicDrawUsage);
  const angleAttr = new THREE.InstancedBufferAttribute(puffAngle, 1);
  angleAttr.setUsage(THREE.DynamicDrawUsage);
  puffGeo.setAttribute('aColorAlpha', colorAlphaAttr);
  puffGeo.setAttribute('aAngle', angleAttr);

  const puffMat = new THREE.ShaderMaterial({
    uniforms: {
      ...(atmo ?? {
        uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.3).normalize() },
        uSunColor: { value: new THREE.Color(0xfff5e4) },
        uFogColor: { value: new THREE.Color(0x9ac8e4) },
        uHorizonColor: { value: new THREE.Color(0x9ac6e4) },
        uAntiSunHorizonColor: { value: new THREE.Color(0x6e9ec8) },
        uFogDensity: { value: 0.00024 },
        uSunInScatter: { value: 0.14 },
      }),
      uMap: { value: textures.smokePuff },
      uTint: { value: new THREE.Color(0xffffff) },
      uDepthTex: { value: FALLBACK_DEPTH_TEX },
      uInvRes: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
      uNear: { value: 0.85 },
      uFar: { value: 6200 },
      uSoftDepthEnabled: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec4 aColorAlpha;
      attribute float aAngle;
      uniform vec3 uSunDir;
      uniform float uFogDensity;
      varying vec2 vUv;
      varying vec4 vColorAlpha;
      varying vec2 vRot;
      varying vec3 vSunView;
      varying vec3 vWorldPos;
      varying float vViewZ;
      varying float vSoftRange;
      varying float vEmissiveBoost;
      varying float vFogFactor;
      void main() {
        vUv = uv;
        vColorAlpha = aColorAlpha;
        #ifdef USE_INSTANCING
          vec4 wp = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float s = length(instanceMatrix[0].xyz);
        #else
          vec4 wp = vec4(0.0, 0.0, 0.0, 1.0);
          float s = 1.0;
        #endif
        vec4 mvCenter = modelViewMatrix * wp;
        float viewDist = -mvCenter.z;
        float ca = cos(aAngle);
        float sa = sin(aAngle);
        vRot = vec2(ca, sa);
        vSunView = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
        vWorldPos = (modelMatrix * wp).xyz;
        vViewZ = viewDist;
        vSoftRange = clamp(s * 0.85, 1.4, 24.0);
        vEmissiveBoost = clamp(max(max(aColorAlpha.r, aColorAlpha.g), aColorAlpha.b) - 1.0, 0.0, 1.0);
        vFogFactor = clamp(1.0 - exp(-uFogDensity * uFogDensity * viewDist * viewDist), 0.0, 1.0);
        mvCenter.xy += vec2(position.x * ca - position.y * sa, position.x * sa + position.y * ca) * s;
        gl_Position = projectionMatrix * mvCenter;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform sampler2D uDepthTex;
      uniform vec2 uInvRes;
      uniform float uNear;
      uniform float uFar;
      uniform float uSoftDepthEnabled;
      uniform vec3 uTint;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uAntiSunHorizonColor;
      uniform float uFogDensity;
      uniform float uSunInScatter;
      varying vec2 vUv;
      varying vec4 vColorAlpha;
      varying vec2 vRot;
      varying vec3 vSunView;
      varying vec3 vWorldPos;
      varying float vViewZ;
      varying float vSoftRange;
      varying float vEmissiveBoost;
      varying float vFogFactor;
      ${DEPTH_SOFT_GLSL}
      ${AERIAL_HAZE_GLSL}
      void main() {
        vec4 tex = texture2D(uMap, vUv);
        float alpha = tex.a * vColorAlpha.a;
        if (alpha < 0.01) discard;
        if (uSoftDepthEnabled > 0.5) {
          float sceneRaw = texture2D(uDepthTex, gl_FragCoord.xy * uInvRes).r;
          float sceneZ = sceneRaw >= 0.9999 ? 1e6 : linearizeDepth(sceneRaw, uNear, uFar);
          float depthFade = clamp((sceneZ - vViewZ) / vSoftRange, 0.0, 1.0);
          alpha *= depthFade;
          if (alpha < 0.008) discard;
        }
        vec2 p = vUv * 2.0 - 1.0;
        vec2 pr = vec2(p.x * vRot.x - p.y * vRot.y, p.x * vRot.y + p.y * vRot.x);
        vec3 nView = normalize(vec3(pr.x, pr.y, sqrt(max(0.08, 1.0 - clamp(dot(pr, pr), 0.0, 1.0) * 0.7))));
        float sunLit = clamp(dot(nView, vSunView) * 0.5 + 0.55, 0.0, 1.0);
        vec3 litTint = mix(uTint * 0.72, uTint + uSunColor * 0.30, sunLit);
        vec3 col = tex.rgb * vColorAlpha.rgb * mix(litTint, vec3(1.0), vEmissiveBoost);
        if (uSoftDepthEnabled > 0.5) {
          col = applyAerialPerspective(
            col,
            vWorldPos,
            cameraPosition,
            uSunDir,
            uFogColor,
            uHorizonColor,
            uAntiSunHorizonColor,
            uSunColor,
            uFogDensity,
            uSunInScatter
          );
        } else {
          col = mix(col, uFogColor, vFogFactor);
        }
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const puffsMesh = new THREE.InstancedMesh(puffGeo, puffMat, MAX_PUFFS);
  puffsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  puffsMesh.frustumCulled = false;
  puffsMesh.renderOrder = 2;
  puffsMesh.count = 0;
  const dummy = new THREE.Object3D();
  for (let i = 0; i < MAX_PUFFS; i++) {
    puffsMesh.setMatrixAt(i, dummy.matrix);
  }
  root.add(puffsMesh);

  // Pooled ballistic molten lava bombs for Mt. Pyre strombolian bursts & eruptions
  const lavaBombGeo = new THREE.SphereGeometry(1.15, 5, 4);
  const lavaBombMat = new THREE.MeshBasicMaterial({ color: 0xff7b1c });
  lavaBombMat.color.setRGB(5.2, 1.5, 0.24);
  const lavaBombMesh = new THREE.InstancedMesh(lavaBombGeo, lavaBombMat, MAX_LAVA_BOMBS);
  lavaBombMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  lavaBombMesh.frustumCulled = false;
  lavaBombMesh.count = 0;
  root.add(lavaBombMesh);
  const lavaBombs = Array.from({ length: MAX_LAVA_BOMBS }, () => ({
    active: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    age: 0,
    life: 2,
    scale: 1,
    trailAcc: 0,
  }));

  const puffs: PuffSlot[] = [];
  const puffPool: PuffSlot[] = [];
  let puffsDirty = false;
  let nextEvictIdx = 0;

  function spawnPuff(opts: {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    life: number;
    startScale: number;
    endScale: number;
    startAlpha?: number;
    c0: [number, number, number];
    c1: [number, number, number];
    drag?: number;
    buoyancy?: number;
  }): void {
    let slot: PuffSlot;
    if (puffs.length < MAX_PUFFS) {
      slot = puffPool.pop() ?? {
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 1,
        startScale: 1,
        endScale: 1,
        startAlpha: 0.65,
        angle: 0,
        spin: 0,
        r0: 1,
        g0: 1,
        b0: 1,
        r1: 1,
        g1: 1,
        b1: 1,
        drag: 1.6,
        buoyancy: 1.8,
      };
      puffs.push(slot);
    } else {
      slot = puffs[nextEvictIdx];
      nextEvictIdx = (nextEvictIdx + 1) % MAX_PUFFS;
    }
    slot.x = opts.x;
    slot.y = opts.y;
    slot.z = opts.z;
    slot.vx = opts.vx;
    slot.vy = opts.vy;
    slot.vz = opts.vz;
    slot.age = 0;
    slot.life = opts.life;
    slot.startScale = opts.startScale;
    slot.endScale = opts.endScale;
    slot.startAlpha = opts.startAlpha ?? 0.65;
    slot.angle = Math.random() * Math.PI * 2;
    slot.spin = (Math.random() - 0.5) * 0.9;
    slot.r0 = opts.c0[0];
    slot.g0 = opts.c0[1];
    slot.b0 = opts.c0[2];
    slot.r1 = opts.c1[0];
    slot.g1 = opts.c1[1];
    slot.b1 = opts.c1[2];
    slot.drag = opts.drag ?? 1.6;
    slot.buoyancy = opts.buoyancy ?? 1.8;
    puffsDirty = true;
  }

  // Explosion flash & shockwave pool
  const coreGeo = new THREE.SphereGeometry(1, 12, 10);
  const ringGeo = new THREE.RingGeometry(0.68, 1.0, 28);
  ringGeo.rotateX(-Math.PI / 2);

  const explosions: ExplosionSlot[] = [];
  for (let i = 0; i < MAX_EXPLOSIONS; i++) {
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffaa44,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.visible = false;

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffedd5,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.visible = false;

    root.add(core, ring);
    explosions.push({
      active: false,
      age: 0,
      duration: 1,
      scale: 1,
      isWater: false,
      core,
      coreMat,
      ring,
      ringMat,
    });
  }

  // Target visual templates
  const droneBodyMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.35, metalness: 0.25 });
  const droneStripeMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4, metalness: 0.1 });
  const droneDarkMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5, metalness: 0.7 });
  const droneBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff4500 });
  droneBeaconMat.color.setRGB(2.6, 0.85, 0.15);

  const banditBodyMat = new THREE.MeshStandardMaterial({ color: 0x3b4759, roughness: 0.38, metalness: 0.42 });
  const banditAccentMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4, metalness: 0.24 });
  const banditGlowMat = new THREE.MeshBasicMaterial({
    color: 0xff6b1a,
    transparent: true,
    opacity: 0.82,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  banditGlowMat.color.setRGB(4.5, 1.8, 0.3);

  const bargeHullMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.65, metalness: 0.55 });
  const bargeDeckMat = new THREE.MeshStandardMaterial({
    map: textures.targetDeck,
    roughness: 0.75,
    metalness: 0.15,
  });
  const bargeBeaconMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  bargeBeaconMat.color.setRGB(2.4, 1.6, 0.25);

  const frigateHullMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.62, metalness: 0.45 });
  const frigateSuperMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.6, metalness: 0.38 });
  const frigateDeckMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85, metalness: 0.15 });
  const frigateWakeMat = new THREE.MeshBasicMaterial({
    color: 0xdbeafe,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });
  const frigateWakeAdvMat = atmo ? createShipWakeMaterial(atmo) : null;
  const frigateWakeMeshes: THREE.Mesh[] = [];

  const radarPadMat = new THREE.MeshStandardMaterial({ color: 0x6b7280, roughness: 0.9, metalness: 0.08 });
  const radarDishMat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.4, metalness: 0.55 });
  const radarBeaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  radarBeaconMat.color.setRGB(3.2, 0.35, 0.25);

  const droneFuseGeo = new THREE.CylinderGeometry(0.42, 0.28, 5.4, 10);
  droneFuseGeo.rotateX(-Math.PI / 2);
  const droneNoseGeo = new THREE.ConeGeometry(0.42, 1.4, 10);
  droneNoseGeo.rotateX(-Math.PI / 2);
  const droneWingGeo = new THREE.BoxGeometry(7.6, 0.12, 1.15);
  const droneTipGeo = new THREE.BoxGeometry(0.9, 0.14, 1.17);
  const droneVTailGeo = new THREE.BoxGeometry(0.12, 1.35, 0.9);
  const droneHTailGeo = new THREE.BoxGeometry(2.6, 0.09, 0.65);
  const droneBeaconGeo = new THREE.SphereGeometry(0.22, 8, 8);
  const dronePropGeo = new THREE.BoxGeometry(1.6, 0.12, 0.05);

  const banditFuseGeo = new THREE.CylinderGeometry(0.56, 0.68, 10.6, 12);
  banditFuseGeo.rotateX(-Math.PI / 2);
  banditFuseGeo.scale(1.38, 0.66, 1);
  const banditNoseGeo = new THREE.ConeGeometry(0.56, 2.9, 12);
  banditNoseGeo.rotateX(-Math.PI / 2);
  banditNoseGeo.scale(1.38, 0.66, 1);
  const banditWingGeo = createExtrudedShape(
    [
      [-0.85, -3.2],
      [-5.1, 1.0],
      [-5.1, 2.25],
      [-1.0, 2.7],
      [1.0, 2.7],
      [5.1, 2.25],
      [5.1, 1.0],
      [0.85, -3.2],
    ],
    0.13,
    'horizontal',
    true,
  );
  const banditStabGeo = createExtrudedShape(
    [
      [0.55, -0.45],
      [2.65, 0.48],
      [2.65, 1.15],
      [0.55, 0.85],
    ],
    0.09,
    'horizontal',
  );
  const banditTailGeo = createExtrudedShape(
    [
      [-0.5, 0],
      [0.45, 1.95],
      [1.35, 1.95],
      [1.25, 0],
    ],
    0.11,
    'vertical',
  );
  const banditCanopyGeo = new THREE.SphereGeometry(0.5, 12, 8);
  banditCanopyGeo.scale(0.88, 0.66, 2.65);
  const banditNacelleGeo = new THREE.CylinderGeometry(0.42, 0.44, 6.4, 10);
  banditNacelleGeo.rotateX(-Math.PI / 2);
  const banditIntakeGeo = new THREE.BoxGeometry(0.46, 0.44, 2.8);
  const banditNozzleGeo = new THREE.CylinderGeometry(0.38, 0.31, 0.65, 10, 1, true);
  banditNozzleGeo.rotateX(Math.PI / 2);
  const banditBurnerGeo = new THREE.ConeGeometry(0.32, 2.2, 10, 1, true);
  banditBurnerGeo.rotateX(Math.PI / 2);

  const bargeHullGeo = new THREE.BoxGeometry(11, 2.2, 26);
  const bargeDeckGeo = new THREE.PlaneGeometry(10.2, 24.5);
  bargeDeckGeo.rotateX(-Math.PI / 2);
  const bargeTowerGeo = new THREE.BoxGeometry(4.2, 2.4, 3.6);
  const bargeBeaconGeo = new THREE.SphereGeometry(0.32, 8, 8);

  const frigateHullGeo = new THREE.BoxGeometry(9.2, 4.6, 46);
  const frigateBowGeo = new THREE.ConeGeometry(4.6, 10, 4);
  frigateBowGeo.rotateY(Math.PI / 4);
  frigateBowGeo.rotateX(-Math.PI / 2);
  const frigateDeckGeo = new THREE.BoxGeometry(8.6, 0.4, 42);
  const frigateBridgeGeo = new THREE.BoxGeometry(6.8, 5.4, 12);
  const frigateMastGeo = new THREE.CylinderGeometry(0.25, 0.45, 6.2, 6);
  const frigateRadarBarGeo = new THREE.BoxGeometry(3.4, 0.55, 0.4);
  const frigateTurretGeo = new THREE.BoxGeometry(2.2, 1.4, 2.8);
  const frigateBarrelGeo = new THREE.CylinderGeometry(0.12, 0.14, 3.2, 6);
  frigateBarrelGeo.rotateX(-Math.PI / 2);
  const frigateWakeGeo = new THREE.PlaneGeometry(8.8, 34);
  frigateWakeGeo.rotateX(-Math.PI / 2);

  const radarPadGeo = new THREE.BoxGeometry(14, 7.5, 14);
  const radarShelterGeo = new THREE.BoxGeometry(4.5, 2.6, 5.2);
  const radarTowerGeo = new THREE.CylinderGeometry(0.65, 1.15, 5.5, 8);
  const radarDishGeo = new THREE.BoxGeometry(5.6, 2.2, 0.55);
  const radarBeaconGeo = new THREE.SphereGeometry(0.45, 8, 8);

  const targetVisuals = new Map<string, TargetVisualSlot>();

  function buildTargetSlot(t: TargetEntity): TargetVisualSlot {
    const group = new THREE.Group();
    if (t.kind === 'drone') {
      const fuse = new THREE.Mesh(droneFuseGeo, droneBodyMat);
      fuse.castShadow = true;

      const nose = new THREE.Mesh(droneNoseGeo, droneStripeMat);
      nose.position.set(0, 0, -3.4);

      const wing = new THREE.Mesh(droneWingGeo, droneBodyMat);
      wing.position.set(0, 0.12, -0.3);
      wing.castShadow = true;

      const tipStripeL = new THREE.Mesh(droneTipGeo, droneStripeMat);
      tipStripeL.position.set(-3.2, 0.12, -0.3);
      const tipStripeR = new THREE.Mesh(droneTipGeo, droneStripeMat);
      tipStripeR.position.set(3.2, 0.12, -0.3);

      const vTail = new THREE.Mesh(droneVTailGeo, droneStripeMat);
      vTail.position.set(0, 0.72, 2.25);

      const hTail = new THREE.Mesh(droneHTailGeo, droneBodyMat);
      hTail.position.set(0, 0.15, 2.3);

      const beacon = new THREE.Mesh(droneBeaconGeo, droneBeaconMat);
      beacon.position.set(0, 0.45, 0.1);

      const prop = new THREE.Mesh(dronePropGeo, droneDarkMat);
      prop.position.set(0, 0, 2.8);

      group.add(fuse, nose, wing, tipStripeL, tipStripeR, vTail, hTail, beacon, prop);
      root.add(group);
      return { root: group, spinner: prop, smokeAcc: 0 };
    }

    if (t.kind === 'bandit') {
      const fuse = new THREE.Mesh(banditFuseGeo, banditBodyMat);
      fuse.castShadow = true;

      const nose = new THREE.Mesh(banditNoseGeo, banditAccentMat);
      nose.position.set(0, -0.02, -6.6);

      const wing = new THREE.Mesh(banditWingGeo, banditBodyMat);
      wing.position.set(0, 0.0, 0.4);
      wing.castShadow = true;

      const canopy = new THREE.Mesh(banditCanopyGeo, droneDarkMat);
      canopy.position.set(0, 0.48, -2.55);

      group.add(fuse, nose, wing, canopy);
      for (const side of [-1, 1] as const) {
        const nac = new THREE.Mesh(banditNacelleGeo, banditBodyMat);
        nac.position.set(side * 0.72, -0.04, 1.85);
        const intake = new THREE.Mesh(banditIntakeGeo, droneDarkMat);
        intake.position.set(side * 0.78, -0.1, -1.65);
        // Rooted cleanly onto engine nacelles (x = ±0.88, y = 0.22)
        const tail = new THREE.Mesh(banditTailGeo, banditAccentMat);
        tail.position.set(side * 0.88, 0.22, 3.75);
        tail.rotation.z = -side * 0.34;
        const stab = new THREE.Mesh(banditStabGeo, banditBodyMat);
        if (side < 0) stab.scale.x = -1;
        stab.position.set(0, -0.02, 4.15);
        const nozzle = new THREE.Mesh(banditNozzleGeo, droneDarkMat);
        nozzle.position.set(side * 0.72, -0.04, 5.28);
        const burner = new THREE.Mesh(banditBurnerGeo, banditGlowMat);
        burner.position.set(side * 0.72, -0.04, 6.42);
        group.add(nac, intake, tail, stab, nozzle, burner);
      }

      root.add(group);
      return { root: group, smokeAcc: 0 };
    }

    if (t.kind === 'frigate') {
      const hull = new THREE.Mesh(frigateHullGeo, frigateHullMat);
      hull.position.set(0, 2.1, 0);
      hull.castShadow = true;
      hull.receiveShadow = true;

      const bow = new THREE.Mesh(frigateBowGeo, frigateHullMat);
      bow.position.set(0, 2.1, -28);
      bow.scale.set(1, 0.7, 1);

      const deck = new THREE.Mesh(frigateDeckGeo, frigateDeckMat);
      deck.position.set(0, 4.5, 0);
      deck.receiveShadow = true;

      const bridge = new THREE.Mesh(frigateBridgeGeo, frigateSuperMat);
      bridge.position.set(0, 7.2, -3);
      bridge.castShadow = true;

      const mast = new THREE.Mesh(frigateMastGeo, frigateSuperMat);
      mast.position.set(0, 12.8, -2);
      const radarBar = new THREE.Mesh(frigateRadarBarGeo, droneStripeMat);
      radarBar.position.set(0, 16.0, -2);

      const turret = new THREE.Mesh(frigateTurretGeo, frigateSuperMat);
      turret.position.set(0, 5.4, -14);
      const barrel = new THREE.Mesh(frigateBarrelGeo, droneDarkMat);
      barrel.position.set(0, 5.5, -16.4);
      barrel.rotation.x = 0.14;

      const wake = new THREE.Mesh(frigateWakeGeo, frigateWakeMat);
      wake.position.set(0, 0.16, 40);
      frigateWakeMeshes.push(wake);

      for (const [bx, bz] of [
        [-4.0, -20],
        [4.0, -20],
        [0, 16.5],
      ] as const) {
        const b = new THREE.Mesh(bargeBeaconGeo, bx === 0 ? droneBeaconMat : bargeBeaconMat);
        b.position.set(bx, bx === 0 ? 16.6 : 5.0, bz);
        group.add(b);
      }

      group.add(hull, bow, deck, bridge, mast, radarBar, turret, barrel, wake);
      root.add(group);
      return { root: group, spinner: radarBar, smokeAcc: 0 };
    }

    if (t.kind === 'radar') {
      const pad = new THREE.Mesh(radarPadGeo, radarPadMat);
      pad.position.set(0, -7.2, 0);
      pad.receiveShadow = true;

      const shelter = new THREE.Mesh(radarShelterGeo, bargeHullMat);
      shelter.position.set(-2.8, -2.2, 2.2);
      shelter.castShadow = true;

      const tower = new THREE.Mesh(radarTowerGeo, frigateSuperMat);
      tower.position.set(1.6, -1.0, -1.2);
      tower.castShadow = true;

      const dishPivot = new THREE.Group();
      dishPivot.position.set(1.6, 2.0, -1.2);
      const dish = new THREE.Mesh(radarDishGeo, radarDishMat);
      const beacon = new THREE.Mesh(radarBeaconGeo, radarBeaconMat);
      beacon.position.set(0, 1.6, 0);
      dishPivot.add(dish, beacon);

      group.add(pad, shelter, tower, dishPivot);
      root.add(group);
      return { root: group, spinner: dishPivot, smokeAcc: 0 };
    }

    const hull = new THREE.Mesh(bargeHullGeo, bargeHullMat);
    hull.position.set(0, 0.9, 0);
    hull.castShadow = true;
    hull.receiveShadow = true;

    const deck = new THREE.Mesh(bargeDeckGeo, bargeDeckMat);
    deck.position.set(0, 2.04, 0);
    deck.receiveShadow = true;

    const tower = new THREE.Mesh(bargeTowerGeo, bargeHullMat);
    tower.position.set(0, 3.2, 8.8);
    tower.castShadow = true;

    for (const [bx, bz] of [
      [-4.8, -11.6],
      [4.8, -11.6],
      [-4.8, 11.6],
      [4.8, 11.6],
    ] as const) {
      const b = new THREE.Mesh(bargeBeaconGeo, bargeBeaconMat);
      b.position.set(bx, 2.3, bz);
      group.add(b);
    }

    group.add(hull, deck, tower);
    root.add(group);
    return { root: group, smokeAcc: 0 };
  }

  let wasOnGround = true;
  let wasCrashed = false;
  let wasPilotLanded = false;
  const _rainbowBuf: [number, number, number] = [1, 1, 1];
  const fireworks: Array<{
    active: boolean;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    age: number;
    fuse: number;
    trailAcc: number;
    hue: number;
  }> = Array.from({ length: MAX_FIREWORKS }, () => ({
    active: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    age: 0,
    fuse: 1,
    trailAcc: 0,
    hue: 0,
  }));
  const ACC_CONTRAIL = 0;
  const ACC_AIRSHOW = 1;
  const ACC_THERMAL = 2;
  const ACC_MISSILE = 3;
  const ACC_FLARE = 4;
  const ACC_CARRIER_DMG = 5;
  const ACC_CRASH = 6;
  const ACC_EJECT = 7;
  const ACC_WILDFIRE = 8;
  const ACC_SCOOP = 9;
  const ACC_WATER_DROP = 10;
  const ACC_ENGINE_FIRE = 11;
  const ACC_BELLY_SPARK = 12;
  const ACC_VOLCANO = 13;
  const ACC_CAT_STEAM = 14;
  const ACC_VTOL_WASH = 15;
  const ACC_FLOAT_SPRAY = 16;
  const ACC_VOLCANO_BOMB = 17;
  const ACC_RIG_FLARE = 18;
  const ACC_PORT_STACK = 19;
  const ACC_DAM_MIST = 20;
  const acc = new Float32Array(21);
  const consumeCadence = (id: number, dt: number, interval: number): boolean => {
    acc[id] += dt;
    if (acc[id] < interval) return false;
    acc[id] = Math.min(acc[id] - interval, interval);
    return true;
  };

  function emitTrafficContrail(
    t: TrafficAircraftBase,
    minAltM: number,
    stepDt: number,
    trafficInterval: number,
    renderLagSec: number,
  ): void {
    if (!t.alive || !t.hasContrail || t.position.y < minAltM) return;
    t.contrailAcc += stepDt;
    if (t.contrailAcc < trafficInterval) return;
    t.contrailAcc = Math.min(t.contrailAcc - trafficInterval, trafficInterval);
    const invSpd = 1 / Math.max(1, t.speedMps);
    const isWide = t.kind === 'widebody-airliner';
    const isJetliner = t.kind === 'airliner' || isWide;
    const trailBack = isWide ? 20.5 : isJetliner ? 14.5 : 6.4;
    spawnPuff({
      x: t.position.x + t.velocity.x * renderLagSec - t.velocity.x * invSpd * trailBack,
      y: t.position.y + t.velocity.y * renderLagSec - t.velocity.y * invSpd * trailBack,
      z: t.position.z + t.velocity.z * renderLagSec - t.velocity.z * invSpd * trailBack,
      vx: 0,
      vy: 0,
      vz: 0,
      life: isWide ? 6.2 : isJetliner ? 5.5 : 3.8,
      startScale: isWide ? 1.25 : isJetliner ? 0.95 : 0.5,
      endScale: isWide ? 6.4 : isJetliner ? 5.2 : 3.2,
      startAlpha: 0.34,
      c0: [0.96, 0.98, 1.0],
      c1: [0.84, 0.9, 0.96],
      drag: 1.1,
      buoyancy: 0.12,
    });
  }

  function triggerExplosion(pos: THREE.Vector3, isWater: boolean, scale = 1): void {
    let slot = explosions[0];
    for (let i = 0; i < explosions.length; i++) {
      if (!explosions[i].active) {
        slot = explosions[i];
        break;
      }
    }

    slot.active = true;
    slot.age = 0;
    slot.duration = isWater ? 1.0 : 1.15;
    slot.scale = scale;
    slot.isWater = isWater;

    slot.core.position.copy(pos);
    slot.core.visible = !isWater;
    slot.core.scale.setScalar(1.2 * scale);
    slot.coreMat.color.setRGB(8.2, 3.8, 1.0);
    slot.coreMat.opacity = 1;

    slot.ring.position.set(pos.x, isWater ? 0.25 : pos.y + 0.35, pos.z);
    slot.ring.visible = true;
    slot.ring.scale.setScalar(1.5 * scale);
    slot.ringMat.color.setHex(isWater ? 0xe0f2fe : 0xffedd5);
    slot.ringMat.opacity = 0.85;

    if (isWater) {
      for (let i = 0; i < 20; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 4 + Math.random() * 14;
        spawnPuff({
          x: pos.x + (Math.random() - 0.5) * 4,
          y: 0.6,
          z: pos.z + (Math.random() - 0.5) * 4,
          vx: Math.cos(ang) * spd,
          vy: 14 + Math.random() * 26,
          vz: Math.sin(ang) * spd,
          life: 0.9 + Math.random() * 0.7,
          startScale: 2.0 + Math.random() * 1.5,
          endScale: 5.5 + Math.random() * 3.5,
          c0: [0.95, 0.98, 1.0],
          c1: [0.75, 0.86, 0.94],
          drag: 1.9,
          buoyancy: -18,
        });
      }
      return;
    }

    // Fiery core puffs that cool to dark smoke plume
    for (let i = 0; i < 26; i++) {
      const theta = Math.random() * Math.PI * 2;
      const upBias = 0.2 + Math.random() * 0.95;
      const spd = 8 + Math.random() * 24;
      const fiery = i < 16;
      spawnPuff({
        x: pos.x + (Math.random() - 0.5) * 3,
        y: pos.y + 1.2 + Math.random() * 2,
        z: pos.z + (Math.random() - 0.5) * 3,
        vx: Math.cos(theta) * spd * (1 - upBias * 0.45),
        vy: spd * upBias + 6,
        vz: Math.sin(theta) * spd * (1 - upBias * 0.45),
        life: fiery ? 1.4 + Math.random() * 1.1 : 2.2 + Math.random() * 1.4,
        startScale: 2.5 + Math.random() * 2.0,
        endScale: 9.0 + Math.random() * 6.5,
        startAlpha: fiery ? 0.92 : 0.72,
        c0: fiery ? [5.2, 2.2, 0.4] : [0.22, 0.2, 0.19],
        c1: [0.11, 0.11, 0.12],
        drag: 2.4,
        buoyancy: 6.5,
      });
    }
  }

  function syncMissileSlots(
    slots: readonly MissileVisualSlot[],
    missiles: readonly MissileState[],
    elapsed: number,
    spawnSmokeThisFrame: boolean,
    renderLagSec: number,
  ): THREE.Vector3 | null {
    let burningPos: THREE.Vector3 | null = null;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const m = missiles[i];
      if (!m || !m.active) {
        slot.root.visible = false;
        continue;
      }
      slot.root.visible = true;
      slot.root.position.copy(m.position).addScaledVector(m.velocity, renderLagSec);
      slot.root.quaternion.copy(m.quaternion);

      const burning = m.burnRemaining > 0;
      slot.plume.visible = burning;
      if (burning) {
        const flicker = 0.85 + 0.25 * Math.sin(elapsed * 85 + i * 2.1);
        slot.plume.scale.set(0.9 + 0.15 * flicker, 0.9 + 0.15 * flicker, 0.85 + 0.35 * flicker);
        if (!burningPos) burningPos = slot.root.position;

        if (spawnSmokeThisFrame) {
          _tmpVec.set(0, 0, 1.5).applyQuaternion(m.quaternion).add(slot.root.position);
          spawnPuff({
            x: _tmpVec.x + (Math.random() - 0.5) * 0.25,
            y: _tmpVec.y + (Math.random() - 0.5) * 0.25,
            z: _tmpVec.z + (Math.random() - 0.5) * 0.25,
            vx: (Math.random() - 0.5) * 2.2,
            vy: 0.6 + Math.random() * 1.2,
            vz: (Math.random() - 0.5) * 2.2,
            life: 3.6 + Math.random() * 1.4,
            startScale: 0.55,
            endScale: 3.6,
            startAlpha: 0.58,
            c0: [0.95, 0.92, 0.88],
            c1: [0.74, 0.77, 0.82],
            drag: 2.2,
            buoyancy: 0.9,
          });
        }
      }
    }
    return burningPos;
  }

  return {
    setVisible(visible: boolean): void {
      root.visible = visible;
    },

    handleEvents(events): void {
      for (const ev of events) {
        if (ev.type === 'launch') {
          for (let i = 0; i < 8; i++) {
            spawnPuff({
              x: ev.position.x - ev.direction.x * (1.2 + i * 0.4),
              y: ev.position.y - ev.direction.y * (1.2 + i * 0.4),
              z: ev.position.z - ev.direction.z * (1.2 + i * 0.4),
              vx: -ev.direction.x * (8 + Math.random() * 10) + (Math.random() - 0.5) * 4,
              vy: -ev.direction.y * 8 + (Math.random() - 0.5) * 4,
              vz: -ev.direction.z * (8 + Math.random() * 10) + (Math.random() - 0.5) * 4,
              life: 1.5 + Math.random() * 0.8,
              startScale: 0.7,
              endScale: 3.4,
              c0: [1.3, 1.1, 0.85],
              c1: [0.65, 0.68, 0.72],
              drag: 2.6,
              buoyancy: 1.2,
            });
          }
        } else if (ev.type === 'turret-fire') {
          spawnPuff({
            x: ev.position.x + ev.direction.x * 0.4,
            y: ev.position.y + ev.direction.y * 0.4,
            z: ev.position.z + ev.direction.z * 0.4,
            vx: ev.direction.x * 16 + (Math.random() - 0.5) * 3,
            vy: ev.direction.y * 16 + (Math.random() - 0.5) * 3,
            vz: ev.direction.z * 16 + (Math.random() - 0.5) * 3,
            life: 0.28 + Math.random() * 0.14,
            startScale: 0.35,
            endScale: 1.25,
            startAlpha: 0.48,
            c0: [1.4, 1.25, 0.9],
            c1: [0.7, 0.78, 0.85],
            drag: 4.5,
            buoyancy: 0.6,
          });
        } else if (ev.type === 'impact') {
          if (ev.kind === 'bullet-hit' && !ev.destroyed) {
            for (let i = 0; i < 4; i++) {
              spawnPuff({
                x: ev.position.x + (Math.random() - 0.5) * 1.4,
                y: ev.position.y + (Math.random() - 0.5) * 1.4,
                z: ev.position.z + (Math.random() - 0.5) * 1.4,
                vx: (Math.random() - 0.5) * 18,
                vy: 3 + Math.random() * 12,
                vz: (Math.random() - 0.5) * 18,
                life: 0.32 + Math.random() * 0.22,
                startScale: 0.75,
                endScale: 2.2,
                startAlpha: 0.85,
                c0: i % 2 === 0 ? [3.2, 2.5, 1.5] : [2.8, 1.4, 0.4],
                c1: [0.55, 0.5, 0.45],
                drag: 3.2,
                buoyancy: 0.5,
              });
            }
          } else if (ev.special === 'monolith') {
            for (let i = 0; i < 24; i++) {
              const theta = Math.random() * Math.PI * 2;
              const spd = 12 + Math.random() * 26;
              spawnPuff({
                x: ev.position.x + (Math.random() - 0.5) * 4,
                y: ev.position.y + Math.random() * 4,
                z: ev.position.z + (Math.random() - 0.5) * 4,
                vx: Math.cos(theta) * spd,
                vy: 6 + Math.random() * 20,
                vz: Math.sin(theta) * spd,
                life: 1.4 + Math.random() * 0.8,
                startScale: 2.0,
                endScale: 9.0,
                startAlpha: 0.9,
                c0: [0.6, 3.2, 4.2],
                c1: [0.15, 0.75, 1.0],
                drag: 2.1,
                buoyancy: 2.0,
              });
            }
          } else {
            const scale =
              ev.special === 'volcano'
                ? 2.6
                : ev.kind === 'intercept'
                  ? 0.55
                  : ev.kind === 'decoy'
                    ? 0.7
                    : ev.kind === 'traffic'
                      ? ev.trafficKind === 'airliner' || ev.trafficKind === 'widebody-airliner'
                        ? 1.7
                        : 1.15
                      : ev.targetKind === 'carrier'
                        ? ev.destroyed
                          ? 1.9
                          : 1.35
                        : 1.0;
            triggerExplosion(ev.position, ev.kind === 'water', scale);
          }
        }
      }
    },

    handleFireEvents(events): void {
      for (const ev of events) {
        if (
          ev.type === 'fire-hit' ||
          ev.type === 'fire-extinguished' ||
          ev.type === 'volcano-steam' ||
          ev.type === 'tower-wash' ||
          ev.type === 'carrier-wash'
        ) {
          const isVolcanoSteam = ev.type === 'volcano-steam';
          const count = isVolcanoSteam ? 28 : ev.type === 'fire-extinguished' ? 14 : ev.type === 'fire-hit' ? 4 : 12;
          for (let i = 0; i < count; i++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = (isVolcanoSteam ? 8 : 4) + Math.random() * (isVolcanoSteam ? 22 : 10);
            spawnPuff({
              x: ev.position.x + (Math.random() - 0.5) * (isVolcanoSteam ? 28 : 10),
              y: ev.position.y + 2,
              z: ev.position.z + (Math.random() - 0.5) * (isVolcanoSteam ? 28 : 10),
              vx: Math.cos(ang) * spd,
              vy: (isVolcanoSteam ? 28 : 8) + Math.random() * (isVolcanoSteam ? 42 : 14),
              vz: Math.sin(ang) * spd,
              life: isVolcanoSteam ? 3.8 : ev.type === 'fire-extinguished' ? 2.4 : 1.5,
              startScale: isVolcanoSteam ? 5.5 : 2.2,
              endScale: isVolcanoSteam ? 28 : ev.type === 'fire-extinguished' ? 12 : 7,
              startAlpha: isVolcanoSteam ? 0.88 : 0.72,
              c0: [0.95, 0.98, 1.0],
              c1: [0.82, 0.89, 0.95],
              drag: isVolcanoSteam ? 1.1 : 1.9,
              buoyancy: isVolcanoSteam ? 7.5 : 3.5,
            });
          }
        }
      }
    },

    handleAmbientEvents(events): void {
      for (const ev of events) {
        if (ev.type !== 'ai-touchdown') continue;
        const puffCount = ev.heavy ? 8 : 4;
        const spread = ev.heavy ? 2.8 : 1.2;
        for (let i = 0; i < puffCount; i++) {
          spawnPuff({
            x: ev.position.x + (Math.random() - 0.5) * spread,
            y: Math.max(0.4, ev.position.y - (ev.heavy ? 2.6 : 1.0)),
            z: ev.position.z + (Math.random() - 0.5) * spread,
            vx: (Math.random() - 0.5) * (ev.heavy ? 6.5 : 3.2),
            vy: 0.9 + Math.random() * (ev.heavy ? 2.4 : 1.5),
            vz: (Math.random() - 0.5) * (ev.heavy ? 6.5 : 3.2),
            life: ev.heavy ? 1.8 : 1.15,
            startScale: ev.heavy ? 0.9 : 0.45,
            endScale: ev.heavy ? 3.8 : 2.1,
            startAlpha: 0.68,
            c0: [0.95, 0.96, 0.98],
            c1: [0.78, 0.8, 0.84],
            drag: 2.2,
            buoyancy: 1.0,
          });
        }
      }
    },

    handleWorldLifeEvents(events): void {
      for (const ev of events) {
        if (ev.type === 'whale-breach') {
          for (let i = 0; i < 18; i++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = 4 + Math.random() * 14;
            spawnPuff({
              x: ev.position.x + (Math.random() - 0.5) * 8,
              y: 1.0,
              z: ev.position.z + (Math.random() - 0.5) * 8,
              vx: Math.cos(ang) * spd,
              vy: 10 + Math.random() * 18,
              vz: Math.sin(ang) * spd,
              life: 1.4 + Math.random() * 0.6,
              startScale: 2.4,
              endScale: 9.0,
              startAlpha: 0.78,
              c0: [0.95, 0.98, 1.0],
              c1: [0.78, 0.88, 0.96],
              drag: 1.8,
              buoyancy: -14,
            });
          }
        } else if (ev.type === 'distress-flare') {
          for (let i = 0; i < 8; i++) {
            spawnPuff({
              x: ev.position.x + (Math.random() - 0.5) * 3,
              y: 4 + i * 5.5,
              z: ev.position.z + (Math.random() - 0.5) * 3,
              vx: (Math.random() - 0.5) * 3,
              vy: 16 + Math.random() * 14,
              vz: (Math.random() - 0.5) * 3,
              life: 3.4,
              startScale: 1.6,
              endScale: 5.5,
              startAlpha: 0.95,
              c0: [4.5, 0.75, 0.45],
              c1: [0.95, 0.28, 0.2],
              drag: 1.2,
              buoyancy: 3.5,
            });
          }
        }
      }
    },

    triggerFireworks(origin, count = 5): void {
      const n = clamp(Math.round(count), 1, MAX_FIREWORKS);
      let spawned = 0;
      for (const fw of fireworks) {
        if (fw.active) continue;
        const ang = (spawned / n) * Math.PI * 2 + Math.random() * 0.45;
        const spread = 12 + Math.random() * 22;
        fw.active = true;
        fw.x = origin.x + Math.cos(ang) * spread;
        fw.y = origin.y + 8;
        fw.z = origin.z + Math.sin(ang) * spread;
        fw.vx = Math.cos(ang) * (8 + Math.random() * 10);
        fw.vy = 56 + Math.random() * 24;
        fw.vz = Math.sin(ang) * (8 + Math.random() * 10);
        fw.age = 0;
        fw.fuse = 1.05 + spawned * 0.16 + Math.random() * 0.2;
        fw.trailAcc = 0;
        fw.hue = (spawned / n + Math.random() * 0.12) % 1;
        spawned++;
        if (spawned >= n) break;
      }
    },

    update(weapons, state, dt, elapsed, env, ambient, carrier, eject, firefighting, failures, renderLagSec = 0): void {
      if (env) {
        (puffMat.uniforms.uTint.value as THREE.Color).setHex(env.tintHex);
        if (!atmo) {
          (puffMat.uniforms.uFogColor.value as THREE.Color).setHex(env.fogColorHex);
          (puffMat.uniforms.uFogDensity.value as number) = env.fogDensity;
          if (env.horizonColorHex !== undefined) {
            (puffMat.uniforms.uHorizonColor.value as THREE.Color).setHex(env.horizonColorHex);
          }
          if (env.antiSunHorizonColorHex !== undefined) {
            (puffMat.uniforms.uAntiSunHorizonColor.value as THREE.Color).setHex(env.antiSunHorizonColorHex);
          } else if (env.horizonColorHex !== undefined) {
            (puffMat.uniforms.uAntiSunHorizonColor.value as THREE.Color).setHex(env.horizonColorHex);
          }
          if (env.sunInScatter !== undefined) (puffMat.uniforms.uSunInScatter.value as number) = env.sunInScatter;
          if (env.sunDir) (puffMat.uniforms.uSunDir.value as THREE.Vector3).copy(env.sunDir).normalize();
          if (env.sunColorHex !== undefined) (puffMat.uniforms.uSunColor.value as THREE.Color).setHex(env.sunColorHex);
        }
      }
      const simple = env?.simpleGraphics ?? false;
      const stepDt = dt > 0 ? dt : 0;

      // Sync active player & carrier SAM missile meshes + rocket smoke trails
      const emitSmoke = stepDt > 0;
      const spawnSmokeThisFrame = emitSmoke && consumeCadence(ACC_MISSILE, stepDt, simple ? 1 / 32 : 1 / 90);

      const primaryPlayerBurning = syncMissileSlots(
        missileSlots,
        weapons.missiles,
        elapsed,
        spawnSmokeThisFrame,
        renderLagSec,
      );
      const primaryEnemyBurning = syncMissileSlots(
        enemyMissileSlots,
        weapons.enemyMissiles,
        elapsed,
        spawnSmokeThisFrame,
        renderLagSec,
      );

      // Sync active countermeasure flares (incandescent cores, glow halos & twin smoke ribbons)
      const spawnFlareSmoke = emitSmoke && consumeCadence(ACC_FLARE, stepDt, simple ? 0.065 : 0.028);

      const flareCount = Math.min(MAX_ACTIVE_FLARES, weapons.flares.length);
      let flareIdx = 0;
      let primaryFlarePos: THREE.Vector3 | null = null;
      for (let i = 0; i < MAX_ACTIVE_FLARES; i++) {
        const sp = flareHalos[i];
        if (i >= flareCount || !weapons.flares[i].active) {
          sp.visible = false;
          continue;
        }
        const f = weapons.flares[i];
        const fade = clamp(1 - f.age / f.life, 0, 1);
        const flicker = 0.85 + 0.25 * Math.sin(elapsed * 78 + f.id * 1.9);
        const coreScale = (0.65 + 0.65 * fade) * flicker;

        _tmpVec.copy(f.position).addScaledVector(f.velocity, renderLagSec);
        dummy.position.copy(_tmpVec);
        dummy.scale.setScalar(coreScale);
        dummy.updateMatrix();
        flareCoreMesh.setMatrixAt(flareIdx++, dummy.matrix);

        sp.visible = true;
        sp.position.copy(_tmpVec);
        sp.scale.setScalar((2.4 + 3.6 * fade) * flicker);
        if (!primaryFlarePos) {
          _primaryFlarePos.copy(_tmpVec);
          primaryFlarePos = _primaryFlarePos;
        }

        if (spawnFlareSmoke && fade > 0.12) {
          spawnPuff({
            x: _tmpVec.x + (Math.random() - 0.5) * 0.25,
            y: _tmpVec.y + (Math.random() - 0.5) * 0.25,
            z: _tmpVec.z + (Math.random() - 0.5) * 0.25,
            vx: (Math.random() - 0.5) * 1.8,
            vy: 0.4 + Math.random() * 0.8,
            vz: (Math.random() - 0.5) * 1.8,
            life: 2.2 + Math.random() * 0.8,
            startScale: 0.35,
            endScale: 2.6,
            startAlpha: 0.58 * fade,
            c0: [1.8, 1.45, 0.95],
            c1: [0.85, 0.88, 0.92],
            drag: 2.0,
            buoyancy: 0.6,
          });
        }
      }
      flareCoreMesh.count = flareIdx;
      if (flareIdx > 0) {
        flareCoreMesh.instanceMatrix.clearUpdateRanges();
        flareCoreMesh.instanceMatrix.addUpdateRange(0, flareIdx * 16);
        flareCoreMesh.instanceMatrix.needsUpdate = true;
      }

      const primaryBurning = primaryPlayerBurning ?? primaryEnemyBurning ?? primaryFlarePos;

      missileLight.visible = !simple;
      if (primaryBurning && !simple) {
        missileLight.position.copy(primaryBurning);
        missileLight.intensity = primaryPlayerBurning || primaryEnemyBurning ? 7.5 : 5.2;
      } else {
        missileLight.intensity = 0;
      }

      // Sync CIWS tracer bolts & player turret bullets
      syncTracerInstancedMesh(tracerMesh, weapons.ciwsTracers, MAX_CIWS_TRACERS, renderLagSec);
      syncTracerInstancedMesh(playerBulletMesh, weapons.playerBullets, MAX_PLAYER_BULLETS, renderLagSec);

      // Sync target visuals (carrier is rendered by carrierVisuals.ts)
      for (const slot of targetVisuals.values()) {
        slot.root.visible = false;
      }
      for (const t of weapons.targets) {
        if (t.kind === 'carrier') continue;
        let slot = targetVisuals.get(t.id);
        if (!slot) {
          slot = buildTargetSlot(t);
          targetVisuals.set(t.id, slot);
          onSlotCreated?.(slot.root);
        }
        slot.root.visible = t.alive;
        if (!t.alive) {
          slot.prevHeadingRad = undefined;
          slot.bankRad = undefined;
          slot.smokeAcc = 0;
          continue;
        }

        slot.root.position.copy(t.position).addScaledVector(t.velocity, renderLagSec);
        if (t.kind === 'drone' || t.kind === 'bandit') {
          const horizSpd = Math.hypot(t.velocity.x, t.velocity.z);
          const pitchRad = horizSpd > 2 ? clamp(Math.atan2(t.velocity.y, horizSpd), -0.55, 0.55) : 0;
          let targetBank = slot.bankRad ?? (t.angularSpeed > 0 ? 0.35 : -0.35);
          if (stepDt > 1e-4) {
            if (slot.prevHeadingRad !== undefined) {
              const turnRate = wrapAngleRad(t.headingRad - slot.prevHeadingRad) / stepDt;
              targetBank = clamp(turnRate * 1.5, -0.92, 0.92);
            }
            slot.prevHeadingRad = t.headingRad;
            slot.bankRad =
              slot.bankRad === undefined ? targetBank : lerp(slot.bankRad, targetBank, 1 - Math.exp(-6 * stepDt));
          } else if (slot.bankRad === undefined) {
            slot.bankRad = targetBank;
          }
          setCraftOrientation(slot.root.quaternion, t.headingRad, pitchRad, slot.bankRad);
          if (slot.spinner && stepDt > 0) {
            slot.spinner.rotation.z += 36 * stepDt;
          }
          slot.smokeAcc += stepDt;
          const isBandit = t.kind === 'bandit';
          const distressed = t.bulletHits > 0 || (t.evadeTimerSec ?? 0) > 0;
          const smokeInterval = distressed ? (simple ? 0.2 : 0.07) : simple ? 0.44 : isBandit ? 0.2 : 0.24;
          if (slot.smokeAcc >= smokeInterval) {
            slot.smokeAcc = Math.min(slot.smokeAcc - smokeInterval, smokeInterval);
            spawnPuff({
              x: slot.root.position.x,
              y: slot.root.position.y,
              z: slot.root.position.z,
              vx: (Math.random() - 0.5) * 1.2,
              vy: 0.3,
              vz: (Math.random() - 0.5) * 1.2,
              life: distressed ? 3.2 : isBandit ? 1.25 : 0.95,
              startScale: distressed ? 0.65 : isBandit ? 0.38 : 0.3,
              endScale: distressed ? 3.0 : isBandit ? 1.35 : 0.95,
              startAlpha: distressed ? 0.62 : 0.22,
              c0: t.bulletHits > 0 ? [0.42, 0.44, 0.48] : isBandit ? [0.95, 0.88, 0.82] : [0.98, 0.98, 0.98],
              c1: [0.8, 0.85, 0.9],
              drag: 1.5,
              buoyancy: 0.4,
            });
          }
        } else if (t.kind === 'radar') {
          slot.root.rotation.x = 0;
          slot.root.rotation.y = 0;
          slot.root.rotation.z = 0;
          if (slot.spinner) {
            slot.spinner.rotation.y = -t.headingRad;
          }
        } else {
          slot.root.rotation.y = -t.headingRad;
          slot.root.rotation.z = 0.03 * Math.sin(elapsed * 1.6 + t.phase);
          slot.root.rotation.x = 0.02 * Math.cos(elapsed * 1.3 + t.phase);
        }
      }

      // Damaged / sinking CVN-71 deck fire & smoke plumes
      if (
        carrier &&
        (carrier.hp < carrier.maxHp || (carrier.sunk && carrier.sinkProgress < 0.85)) &&
        stepDt > 0 &&
        consumeCadence(ACC_CARRIER_DMG, stepDt, simple ? 0.22 : 0.09)
      ) {
        const damageLevel = carrier.maxHp - carrier.hp;
        const yBase = CARRIER_DECK_Y + 1 - 26 * (carrier.sunk ? carrier.sinkProgress : 0);
        spawnPuff({
          x: carrier.position.x + (Math.random() - 0.5) * 28,
          y: Math.max(1.5, yBase),
          z: carrier.position.z + (Math.random() - 0.5) * 85,
          vx: (Math.random() - 0.5) * 3,
          vy: 6 + Math.random() * 5,
          vz: (Math.random() - 0.5) * 3,
          life: 4.5,
          startScale: 2.5 + damageLevel * 0.8,
          endScale: 12.0 + damageLevel * 3.0,
          startAlpha: 0.78,
          c0: damageLevel >= 2 ? [1.8, 0.65, 0.15] : [0.24, 0.22, 0.21],
          c1: [0.09, 0.09, 0.1],
          drag: 1.4,
          buoyancy: 4.2,
        });
      }

      // Crash fireball on transition & continuous wreck fire/smoke
      if (!wasCrashed && state.crashed) {
        const isWater = state.onGround && getTerrainHeight(state.position.x, state.position.z) <= 0 && !state.onCarrier;
        triggerExplosion(state.position, isWater, 1.35);
      }
      wasCrashed = state.crashed;
      if (state.crashed && stepDt > 0 && consumeCadence(ACC_CRASH, stepDt, simple ? 0.18 : 0.08)) {
        spawnPuff({
          x: state.position.x + (Math.random() - 0.5) * 1.5,
          y: state.position.y + 0.5,
          z: state.position.z + (Math.random() - 0.5) * 1.5,
          vx: (Math.random() - 0.5) * 2,
          vy: 4 + Math.random() * 4,
          vz: (Math.random() - 0.5) * 2,
          life: 2.8,
          startScale: 1.2,
          endScale: 6.2,
          startAlpha: 0.75,
          c0: [1.4, 0.55, 0.15],
          c1: [0.1, 0.1, 0.11],
          drag: 1.8,
          buoyancy: 3.5,
        });
      }

      // Touchdown tire smoke / floatplane water spray & high-altitude jet contrails
      if (!wasOnGround && state.onGround && !state.crashed && stepDt > 0) {
        const acDef = getAircraftDef(state.aircraftId);
        const onWaterTouchdown =
          !state.onCarrier && Boolean(acDef.canWaterLand) && getTerrainHeight(state.position.x, state.position.z) < 0;
        const c0: [number, number, number] = onWaterTouchdown ? [0.85, 0.94, 0.99] : [0.92, 0.94, 0.96];
        const c1: [number, number, number] = onWaterTouchdown ? [0.95, 0.98, 1.0] : [0.76, 0.78, 0.82];
        for (const side of [-1, 1] as const) {
          _tmpVec.set(side * 1.1, -acDef.gearHeight + 0.25, 0.4).applyQuaternion(state.quaternion);
          for (let k = 0; k < 3; k++) {
            spawnPuff({
              x: state.position.x + _tmpVec.x + (Math.random() - 0.5) * 0.4,
              y: state.position.y + _tmpVec.y,
              z: state.position.z + _tmpVec.z + (Math.random() - 0.5) * 0.4,
              vx: state.velocity.x * 0.2 + (Math.random() - 0.5) * 3,
              vy: (onWaterTouchdown ? 1.2 : 0.8) + Math.random() * 1.6,
              vz: state.velocity.z * 0.2 + (Math.random() - 0.5) * 3,
              life: onWaterTouchdown ? 0.95 : 1.1,
              startScale: onWaterTouchdown ? 0.45 : 0.38,
              endScale: onWaterTouchdown ? 2.3 : 1.8,
              c0,
              c1,
              drag: 2.8,
              buoyancy: onWaterTouchdown ? 0.4 : 1.1,
            });
          }
        }
      }
      wasOnGround = state.onGround;

      if (
        isJetClass(state.aircraftId) &&
        !state.crashed &&
        !state.onGround &&
        state.altitudeFeet > 3800 &&
        stepDt > 0 &&
        consumeCadence(ACC_CONTRAIL, stepDt, simple ? 0.14 : 0.045)
      ) {
        const { xs: nacXs, y: exhaustY, z: exhaustZ } = getExhaustAnchor(state.aircraftId, -0.02, 6.2);
        for (const nx of nacXs) {
          _tmpVec.set(nx, exhaustY, exhaustZ).applyQuaternion(state.quaternion).add(state.position);
          spawnPuff({
            x: _tmpVec.x,
            y: _tmpVec.y,
            z: _tmpVec.z,
            vx: 0,
            vy: 0,
            vz: 0,
            life: 4.5,
            startScale: 0.5,
            endScale: 3.8,
            c0: [0.96, 0.98, 1.0],
            c1: [0.85, 0.9, 0.96],
            drag: 1.2,
            buoyancy: 0.15,
          });
        }
      }

      if (eject && eject.phase === 'rocket' && stepDt > 0 && consumeCadence(ACC_EJECT, stepDt, simple ? 0.045 : 0.02)) {
        spawnPuff({
          x: eject.pilotPos.x + (Math.random() - 0.5) * 0.2,
          y: eject.pilotPos.y - 0.85,
          z: eject.pilotPos.z + (Math.random() - 0.5) * 0.2,
          vx: (Math.random() - 0.5) * 2.5,
          vy: -14 - Math.random() * 6,
          vz: (Math.random() - 0.5) * 2.5,
          life: 1.5,
          startScale: 0.55,
          endScale: 3.1,
          startAlpha: 0.86,
          c0: [2.4, 1.35, 0.4],
          c1: [0.85, 0.88, 0.92],
          drag: 2.0,
          buoyancy: 0.9,
        });
      }
      const pilotLandedNow = Boolean(eject && eject.phase === 'landed');
      if (pilotLandedNow && !wasPilotLanded && eject?.landedSurface === 'water') {
        for (let i = 0; i < 8; i++) {
          const ang = (i / 8) * Math.PI * 2;
          spawnPuff({
            x: eject.pilotPos.x + Math.cos(ang) * 0.7,
            y: 0.3,
            z: eject.pilotPos.z + Math.sin(ang) * 0.7,
            vx: Math.cos(ang) * (3 + Math.random() * 3),
            vy: 4 + Math.random() * 5,
            vz: Math.sin(ang) * (3 + Math.random() * 3),
            life: 0.8,
            startScale: 0.65,
            endScale: 2.2,
            c0: [0.95, 0.98, 1.0],
            c1: [0.75, 0.86, 0.94],
            drag: 2.2,
            buoyancy: -10,
          });
        }
      }
      wasPilotLanded = pilotLandedNow;

      // Wildfires: glowing base ring, billowing smoke & ember plumes, water scooping spray, and water drops
      if (firefighting?.active) {
        for (let i = 0; i < MAX_FIRE_MARKERS; i++) {
          const fire = firefighting.fires[i];
          const ring = fireRings[i];
          const halo = fireHalos[i];
          if (!fire || fire.extinguished || fire.intensity <= 0.02) {
            ring.visible = false;
            halo.visible = false;
            continue;
          }
          const pulse = 0.94 + 0.1 * Math.sin(elapsed * 5.2 + i * 1.7);
          const r = fire.radiusM * (0.45 + 0.55 * fire.intensity) * pulse;
          ring.visible = true;
          ring.position.set(fire.x, fire.y + 1.4, fire.z);
          ring.scale.setScalar(r);

          halo.visible = true;
          halo.position.set(fire.x, fire.y + 16, fire.z);
          halo.scale.setScalar(r * 2.1);
        }

        if (stepDt > 0) {
          if (consumeCadence(ACC_WILDFIRE, stepDt, simple ? 0.2 : 0.08)) {
            for (const fire of firefighting.fires) {
              if (fire.extinguished || fire.intensity <= 0.02) continue;
              const ang = Math.random() * Math.PI * 2;
              const dist = Math.random() * fire.radiusM * 0.72;
              const fiery = Math.random() < 0.42;
              spawnPuff({
                x: fire.x + Math.cos(ang) * dist,
                y: fire.y + 2.5,
                z: fire.z + Math.sin(ang) * dist,
                vx: (Math.random() - 0.5) * 4,
                vy: 10 + Math.random() * 10 * fire.intensity,
                vz: (Math.random() - 0.5) * 4,
                life: fiery ? 2.2 : 5.4,
                startScale: 3.5 + fire.intensity * 3.0,
                endScale: fiery ? 11 : 22,
                startAlpha: fiery ? 0.88 : 0.7,
                c0: fiery ? [4.6, 1.85, 0.32] : [0.24, 0.21, 0.2],
                c1: [0.12, 0.12, 0.14],
                drag: 0.95,
                buoyancy: 5.5 * fire.intensity,
              });
            }
          }

          if (firefighting.scooping && consumeCadence(ACC_SCOOP, stepDt, simple ? 0.06 : 0.025)) {
            for (const side of [-1, 1] as const) {
              _tmpVec
                .set(side * 1.1, -1.2, 0.4)
                .applyQuaternion(state.quaternion)
                .add(state.position);
              spawnPuff({
                x: _tmpVec.x,
                y: Math.max(0.3, _tmpVec.y),
                z: _tmpVec.z,
                vx: state.velocity.x * 0.25 + side * (4 + Math.random() * 3),
                vy: 4 + Math.random() * 5,
                vz: state.velocity.z * 0.25 + (Math.random() - 0.5) * 3,
                life: 0.9,
                startScale: 0.65,
                endScale: 3.0,
                c0: [0.95, 0.99, 1.0],
                c1: [0.76, 0.89, 0.97],
                drag: 2.2,
                buoyancy: -6,
              });
            }
          }

          if (firefighting.drops.length > 0 && consumeCadence(ACC_WATER_DROP, stepDt, simple ? 0.065 : 0.03)) {
            for (let i = 0; i < firefighting.drops.length; i += 2) {
              const d = firefighting.drops[i];
              if (!d.active) continue;
              spawnPuff({
                x: d.position.x + (Math.random() - 0.5) * 1.6,
                y: d.position.y,
                z: d.position.z + (Math.random() - 0.5) * 1.6,
                vx: d.velocity.x * 0.35 + (Math.random() - 0.5) * 2.5,
                vy: d.velocity.y * 0.35,
                vz: d.velocity.z * 0.35 + (Math.random() - 0.5) * 2.5,
                life: 0.85,
                startScale: 1.4,
                endScale: 4.8,
                startAlpha: 0.72,
                c0: [0.85, 0.96, 1.0],
                c1: [0.68, 0.88, 0.98],
                drag: 1.4,
                buoyancy: -6,
              });
            }
          }
        }
      } else {
        for (let i = 0; i < MAX_FIRE_MARKERS; i++) {
          fireRings[i].visible = false;
          fireHalos[i].visible = false;
        }
      }

      // VTOL lift-fan / vectoring nozzle deck-wash spray & dust ring when hovering low
      if (
        state.aircraftId === 'vtol' &&
        !state.crashed &&
        (state.nozzleDeg ?? 0) >= 35 &&
        state.throttle > 0.3 &&
        state.aglFeet < 70 &&
        stepDt > 0 &&
        consumeCadence(ACC_VTOL_WASH, stepDt, simple ? 0.065 : 0.028)
      ) {
        const groundY = state.onCarrier ? CARRIER_DECK_Y : getTerrainHeight(state.position.x, state.position.z);
        const overWater = !state.onCarrier && groundY <= 0;
        const ang = Math.random() * Math.PI * 2;
        const spd = 8 + Math.random() * 10;
        const surfaceY = state.onCarrier ? CARRIER_DECK_Y + 0.3 : Math.max(0.3, groundY + 0.3);
        spawnPuff({
          x: state.position.x + Math.cos(ang) * 2.2,
          y: surfaceY,
          z: state.position.z + Math.sin(ang) * 2.2,
          vx: Math.cos(ang) * spd,
          vy: 1.2 + Math.random() * 2.2,
          vz: Math.sin(ang) * spd,
          life: 0.75,
          startScale: 0.85,
          endScale: 3.6,
          startAlpha: 0.48,
          c0: overWater ? [0.95, 0.99, 1.0] : [0.85, 0.84, 0.8],
          c1: overWater ? [0.76, 0.89, 0.97] : [0.68, 0.68, 0.7],
          drag: 2.1,
          buoyancy: 0.6,
        });
      }

      if (
        env?.smokeEnabled &&
        !state.crashed &&
        stepDt > 0 &&
        consumeCadence(ACC_AIRSHOW, stepDt, simple ? 0.08 : 0.032)
      ) {
        const isJet = isJetClass(state.aircraftId);
        const isHornet = state.aircraftId === 'hornet';
        const palette = env.smokePalette ?? 'default';
        const nozzles =
          state.aircraftId === 'blackbird'
            ? AIRSHOW_NOZZLES_BLACKBIRD
            : isHornet && palette === 'tricolor'
              ? AIRSHOW_NOZZLES_HORNET_TRI
              : isHornet
                ? AIRSHOW_NOZZLES_HORNET
                : isJet && palette === 'tricolor'
                  ? AIRSHOW_NOZZLES_JET_TRI
                  : isJet
                    ? AIRSHOW_NOZZLES_JET
                    : AIRSHOW_NOZZLES_PROP;
        for (let ni = 0; ni < nozzles.length; ni++) {
          const [nx, ny, nz] = nozzles[ni];
          let c0: [number, number, number];
          let c1: [number, number, number];
          if (palette === 'tricolor') {
            const idx = nozzles.length === 3 ? ni : Math.floor(elapsed * 2.5) % 3;
            c0 = idx === 0 ? [1.1, 0.22, 0.22] : idx === 1 ? [0.98, 0.99, 1.0] : [0.22, 0.56, 1.1];
            c1 = idx === 0 ? [0.95, 0.45, 0.45] : idx === 1 ? [0.88, 0.91, 0.95] : [0.45, 0.72, 0.98];
          } else if (palette === 'cyan') {
            c0 = [0.25, 0.92, 1.08];
            c1 = [0.55, 0.92, 0.98];
          } else if (palette === 'rainbow') {
            const [r, g, b] = rainbowRgb(elapsed * 0.28 + ni * 0.25, _rainbowBuf, 1.05);
            c0 = [r, g, b];
            c1 = [r * 0.85, g * 0.85, b * 0.85];
          } else {
            c0 = isJet ? [1.0, 0.52, 0.14] : [0.98, 0.99, 1.0];
            c1 = isJet ? [0.92, 0.72, 0.45] : [0.85, 0.89, 0.94];
          }
          _tmpVec.set(nx, ny, nz).applyQuaternion(state.quaternion).add(state.position);
          spawnPuff({
            x: _tmpVec.x,
            y: _tmpVec.y,
            z: _tmpVec.z,
            vx: (Math.random() - 0.5) * 0.9,
            vy: 0.25,
            vz: (Math.random() - 0.5) * 0.9,
            life: isJet ? 4.2 : 3.8,
            startScale: isJet ? 0.55 : 0.45,
            endScale: isJet ? 4.4 : 3.2,
            startAlpha: 0.62,
            c0,
            c1,
            drag: 1.5,
            buoyancy: 0.22,
          });
        }
        if (ambient?.enabled && ambient.viperSmokeOn) {
          let viper: TrafficAircraftBase | undefined;
          for (let i = 0; i < ambient.traffic.length; i++) {
            const candidate = ambient.traffic[i];
            if (candidate.callsign === 'VIPER-2' && candidate.alive) {
              viper = candidate;
              break;
            }
          }
          if (viper) {
            const c0: [number, number, number] =
              palette === 'cyan' ? [0.25, 0.92, 1.08] : palette === 'tricolor' ? [0.22, 0.56, 1.1] : [0.98, 0.99, 1.0];
            const c1: [number, number, number] =
              palette === 'cyan'
                ? [0.55, 0.92, 0.98]
                : palette === 'tricolor'
                  ? [0.45, 0.72, 0.98]
                  : [0.85, 0.89, 0.94];
            setCraftOrientation(_viperQuat, viper.headingRad, viper.pitchRad, viper.bankRad);
            for (const side of [-1, 1]) {
              _tmpVec
                .set(side * 4.9, 0.02, 1.8)
                .applyQuaternion(_viperQuat)
                .add(viper.position);
              spawnPuff({
                x: _tmpVec.x,
                y: _tmpVec.y,
                z: _tmpVec.z,
                vx: (Math.random() - 0.5) * 0.9,
                vy: 0.25,
                vz: (Math.random() - 0.5) * 0.9,
                life: 3.8,
                startScale: 0.55,
                endScale: 4.2,
                startAlpha: 0.62,
                c0,
                c1,
                drag: 1.5,
                buoyancy: 0.22,
              });
            }
          }
        }
      }

      if (
        stepDt > 0 &&
        getAircraftDef(state.aircraftId).canWaterLand &&
        state.onGround &&
        !state.onCarrier &&
        !state.crashed &&
        state.groundspeedKnots > 6 &&
        getTerrainHeight(state.position.x, state.position.z) < 0 &&
        consumeCadence(ACC_FLOAT_SPRAY, stepDt, simple ? 0.065 : 0.028)
      ) {
        for (const side of [-1, 1]) {
          _tmpVec
            .set(side * 1.15, -1.55, -2.0)
            .applyQuaternion(state.quaternion)
            .add(state.position);
          spawnPuff({
            x: _tmpVec.x,
            y: 0.45,
            z: _tmpVec.z,
            vx: side * (2.5 + Math.random() * 2.5),
            vy: 2.2 + Math.random() * 2.6,
            vz: (Math.random() - 0.5) * 2.5,
            life: 0.85,
            startScale: 0.75,
            endScale: 3.2,
            startAlpha: 0.68,
            c0: [0.95, 0.99, 1.0],
            c1: [0.76, 0.89, 0.97],
            drag: 2.0,
            buoyancy: -8.0,
          });
        }
      }

      if (
        stepDt > 0 &&
        carrier &&
        !carrier.sunk &&
        state.onCarrier &&
        (state.catapultArmed || state.catapultTimer > 0) &&
        consumeCadence(ACC_CAT_STEAM, stepDt, simple ? 0.08 : 0.038)
      ) {
        for (let k = 0; k < 2; k++) {
          spawnPuff({
            x: state.position.x + (Math.random() - 0.5) * 4,
            y: CARRIER_DECK_Y + 0.4,
            z: state.position.z + (Math.random() - 0.5) * 4,
            vx: (Math.random() - 0.5) * 6,
            vy: 3.5 + Math.random() * 4.5,
            vz: (Math.random() - 0.5) * 6,
            life: 1.2 + Math.random() * 0.6,
            startScale: 0.9,
            endScale: 4.5,
            startAlpha: 0.68,
            c0: [0.96, 0.98, 1.0],
            c1: [0.82, 0.88, 0.94],
            drag: 2.0,
            buoyancy: 1.5,
          });
        }
      }

      // Celebratory fireworks shells & starburst peonies
      if (stepDt > 0) {
        for (const fw of fireworks) {
          if (!fw.active) continue;
          fw.age += stepDt;
          fw.vy -= 14 * stepDt;
          fw.x += fw.vx * stepDt;
          fw.y += fw.vy * stepDt;
          fw.z += fw.vz * stepDt;
          fw.trailAcc += stepDt;
          const fwInterval = simple ? 0.07 : 0.032;
          if (fw.trailAcc >= fwInterval) {
            fw.trailAcc = Math.min(fw.trailAcc - fwInterval, fwInterval);
            spawnPuff({
              x: fw.x,
              y: fw.y,
              z: fw.z,
              vx: (Math.random() - 0.5) * 2,
              vy: -3,
              vz: (Math.random() - 0.5) * 2,
              life: 0.48,
              startScale: 0.85,
              endScale: 0.2,
              startAlpha: 0.9,
              c0: [4.2, 2.8, 1.2],
              c1: [0.8, 0.75, 0.72],
              drag: 1.5,
              buoyancy: 0,
            });
          }
          if (fw.age >= fw.fuse) {
            fw.active = false;
            const [hr, hg, hb] = rainbowRgb(fw.hue, _rainbowBuf, 4.8);
            const burstCount = simple ? 12 : 20;
            for (let k = 0; k < burstCount; k++) {
              const theta = Math.random() * Math.PI * 2;
              const phi = Math.acos(2 * Math.random() - 1);
              const spd = 22 + Math.random() * 18;
              spawnPuff({
                x: fw.x,
                y: fw.y,
                z: fw.z,
                vx: Math.sin(phi) * Math.cos(theta) * spd,
                vy: Math.cos(phi) * spd,
                vz: Math.sin(phi) * Math.sin(theta) * spd,
                life: 1.35 + Math.random() * 0.65,
                startScale: 1.8,
                endScale: 0.4,
                startAlpha: 0.96,
                c0: [hr, hg, hb],
                c1: [hr * 0.25, hg * 0.25, hb * 0.3],
                drag: 2.1,
                buoyancy: -4.2,
              });
            }
          }
        }
      }

      // Engine fire plume (trailing flames + thick black engine smoke) & gear-up belly scrape sparks
      if (
        failures?.engineFire &&
        !state.crashed &&
        stepDt > 0 &&
        consumeCadence(ACC_ENGINE_FIRE, stepDt, simple ? 0.065 : 0.024)
      ) {
        const isJet = isJetClass(state.aircraftId);
        const { xs: nacXs, y: localY, z: localZ } = getExhaustAnchor(state.aircraftId, -0.05, isJet ? 4.9 : -1.2);
        for (const nx of nacXs) {
          _tmpVec.set(nx, localY, localZ).applyQuaternion(state.quaternion).add(state.position);
          const hot = Math.random() < 0.45;
          spawnPuff({
            x: _tmpVec.x + (Math.random() - 0.5) * 0.45,
            y: _tmpVec.y + (Math.random() - 0.5) * 0.45,
            z: _tmpVec.z + (Math.random() - 0.5) * 0.45,
            vx: (Math.random() - 0.5) * 2.2,
            vy: 1.5 + Math.random() * 2.4,
            vz: (Math.random() - 0.5) * 2.2,
            life: hot ? 0.42 : 3.4,
            startScale: hot ? 0.95 : 1.05,
            endScale: hot ? 2.6 : 5.4,
            startAlpha: hot ? 0.92 : 0.78,
            c0: hot ? [5.2, 2.0, 0.35] : [0.16, 0.15, 0.16],
            c1: [0.09, 0.09, 0.1],
            drag: 1.1,
            buoyancy: hot ? 2.5 : 1.6,
          });
        }
      }

      if (
        failures?.gearJam &&
        state.onGround &&
        !state.crashed &&
        state.airspeedKnots > 8 &&
        stepDt > 0 &&
        consumeCadence(ACC_BELLY_SPARK, stepDt, simple ? 0.04 : 0.016)
      ) {
        const acDefGear = getAircraftDef(state.aircraftId).gearHeight;
        for (let i = 0; i < (simple ? 2 : 4); i++) {
          _tmpVec
            .set((Math.random() - 0.5) * 0.9, -acDefGear + 0.18, (Math.random() - 0.5) * 2.4)
            .applyQuaternion(state.quaternion)
            .add(state.position);
          spawnPuff({
            x: _tmpVec.x,
            y: _tmpVec.y,
            z: _tmpVec.z,
            vx: -state.velocity.x * 0.25 + (Math.random() - 0.5) * 9,
            vy: 2.5 + Math.random() * 5.5,
            vz: -state.velocity.z * 0.25 + (Math.random() - 0.5) * 9,
            life: 0.28 + Math.random() * 0.18,
            startScale: 0.35,
            endScale: 0.95,
            startAlpha: 0.95,
            c0: [6.0, 3.2, 0.7],
            c1: [3.2, 0.85, 0.15],
            drag: 1.5,
            buoyancy: -9.5,
          });
        }
      }

      if (env?.showThermals && ambient && stepDt > 0 && consumeCadence(ACC_THERMAL, stepDt, simple ? 0.48 : 0.22)) {
        for (const flock of ambient.flocks) {
          if (flock.kind !== 'hawk') continue;
          const ang = Math.random() * Math.PI * 2;
          const rad = 25 + Math.random() * 140;
          spawnPuff({
            x: flock.center.x + Math.cos(ang) * rad,
            y: flock.center.y - 45 + Math.random() * 110,
            z: flock.center.z + Math.sin(ang) * rad,
            vx: -Math.sin(ang) * 4,
            vy: 14 + Math.random() * 8,
            vz: Math.cos(ang) * 4,
            life: 2.6,
            startScale: 1.4,
            endScale: 3.8,
            startAlpha: 0.16,
            c0: [0.95, 0.98, 0.92],
            c1: [0.85, 0.94, 0.98],
            drag: 0.6,
            buoyancy: 3.2,
          });
        }
      }

      if (ambient?.enabled && stepDt > 0) {
        const trafficInterval = simple ? 0.42 : 0.18;
        for (const t of ambient.traffic) emitTrafficContrail(t, 0, stepDt, trafficInterval, renderLagSec);
        for (const apt of ambient.airportTraffic) emitTrafficContrail(apt, 320, stepDt, trafficInterval, renderLagSec);
      }

      const erupting = Boolean(env?.volcanoErupting);
      const volcanoAct = sampleVolcanoActivity(elapsed, erupting);
      const pyreViewDist = Math.hypot(state.position.x - MT_PYRE_POS.x, state.position.z - MT_PYRE_POS.z);
      const pyreVisible = erupting || pyreViewDist < 5800;
      const plumeInterval = erupting
        ? 0.045
        : simple
          ? lerp(0.22, 0.085, volcanoAct.burstFrac)
          : lerp(0.11, 0.055, volcanoAct.burstFrac);
      if (stepDt > 0 && pyreVisible && consumeCadence(ACC_VOLCANO, stepDt, plumeInterval)) {
        const spread = lerp(42, 95, volcanoAct.burstFrac);
        const px = MT_PYRE_POS.x + (Math.random() - 0.5) * spread;
        const pz = MT_PYRE_POS.z + (Math.random() - 0.5) * spread;
        const fieryProb = erupting ? 0.68 : 0.16 + 0.5 * volcanoAct.burstFrac;
        const fiery = Math.random() < fieryProb;
        const windDriftX = (env?.windVector?.x ?? 2.4) * 0.55;
        const windDriftZ = (env?.windVector?.z ?? -1.2) * 0.55;
        const burst = erupting ? 1 : volcanoAct.burstFrac;
        spawnPuff({
          x: px,
          y: Math.max(190, getTerrainHeight(px, pz) + 10),
          z: pz,
          vx: windDriftX + (Math.random() - 0.5) * lerp(8, 34, burst),
          vy: lerp(24, 62, burst) + Math.random() * lerp(18, 72, burst),
          vz: windDriftZ + (Math.random() - 0.5) * lerp(8, 34, burst),
          life: lerp(7.8, 5.8, burst),
          startScale: lerp(18, 22, burst),
          endScale: lerp(78, 92, burst),
          startAlpha: fiery ? 0.9 : 0.46,
          c0: fiery ? [4.8, 1.5, 0.28] : [0.34, 0.23, 0.19],
          c1: fiery ? [0.22, 0.14, 0.14] : [0.16, 0.18, 0.22],
          drag: lerp(0.18, 0.32, burst),
          buoyancy: fiery ? lerp(5.5, 9.8, burst) : lerp(4.2, 6.8, burst),
        });
      }

      if (
        stepDt > 0 &&
        pyreVisible &&
        (erupting || volcanoAct.burstFrac > 0.25) &&
        consumeCadence(ACC_VOLCANO_BOMB, stepDt, erupting ? 0.08 : simple ? 0.24 : 0.14)
      ) {
        let slot: (typeof lavaBombs)[number] | undefined;
        for (let i = 0; i < lavaBombs.length; i++) {
          if (!lavaBombs[i].active) {
            slot = lavaBombs[i];
            break;
          }
        }
        if (slot) {
          const ang = Math.random() * Math.PI * 2;
          const radialSpd = 22 + Math.random() * (erupting ? 46 : 32);
          slot.active = true;
          slot.age = 0;
          slot.life = 3.2 + Math.random() * 1.8;
          slot.scale = 0.8 + Math.random() * 1.1;
          slot.trailAcc = 0;
          slot.x = MT_PYRE_POS.x + (Math.random() - 0.5) * 32;
          slot.y = 212;
          slot.z = MT_PYRE_POS.z + (Math.random() - 0.5) * 32;
          slot.vx = Math.cos(ang) * radialSpd;
          slot.vy = (erupting ? 92 : 66) + Math.random() * 44;
          slot.vz = Math.sin(ang) * radialSpd;
        }
      }

      let activeBombs = 0;
      if (!simple && stepDt > 0 && puffs.length < MAX_PUFFS * 0.72) {
        if (
          Math.hypot(state.position.x - OFFSHORE_RIG_SPEC.flareX, state.position.z - OFFSHORE_RIG_SPEC.flareZ) < 3000 &&
          consumeCadence(ACC_RIG_FLARE, stepDt, 0.34)
        ) {
          spawnPuff({
            x: OFFSHORE_RIG_SPEC.flareX + (Math.random() - 0.5) * 1.4,
            y: OFFSHORE_RIG_SPEC.flareY + 5.5,
            z: OFFSHORE_RIG_SPEC.flareZ + (Math.random() - 0.5) * 1.4,
            vx: (Math.random() - 0.5) * 2.2 + (env?.windVector?.x ?? 0) * 0.35,
            vy: 4.2 + Math.random() * 2.4,
            vz: (Math.random() - 0.5) * 2.2 + (env?.windVector?.z ?? 0) * 0.35,
            life: 4.2,
            startScale: 2.2,
            endScale: 9.5,
            startAlpha: 0.45,
            c0: [0.95, 0.42, 0.14],
            c1: [0.18, 0.18, 0.2],
            drag: 0.45,
            buoyancy: 2.8,
          });
        }
        if (
          Math.hypot(state.position.x - CONTAINER_PORT_SPEC.stackX, state.position.z - CONTAINER_PORT_SPEC.stackZ) <
            2500 &&
          consumeCadence(ACC_PORT_STACK, stepDt, 0.42)
        ) {
          spawnPuff({
            x: CONTAINER_PORT_SPEC.stackX + (Math.random() - 0.5) * 1.2,
            y: CONTAINER_PORT_SPEC.stackTopY + 1.0,
            z: CONTAINER_PORT_SPEC.stackZ + (Math.random() - 0.5) * 1.2,
            vx: (Math.random() - 0.5) * 1.5 + (env?.windVector?.x ?? 0) * 0.4,
            vy: 3.0 + Math.random() * 1.8,
            vz: (Math.random() - 0.5) * 1.5 + (env?.windVector?.z ?? 0) * 0.4,
            life: 4.8,
            startScale: 2.4,
            endScale: 10.5,
            startAlpha: 0.38,
            c0: [0.85, 0.89, 0.94],
            c1: [0.65, 0.72, 0.78],
            drag: 0.4,
            buoyancy: 2.2,
          });
        }
        if (
          Math.hypot(state.position.x - HYDRO_DAM_SPEC.cx, state.position.z - HYDRO_DAM_SPEC.cz) < 2200 &&
          consumeCadence(ACC_DAM_MIST, stepDt, 0.38)
        ) {
          spawnPuff({
            x: HYDRO_DAM_SPEC.cx + (Math.random() - 0.5) * 26,
            y: HYDRO_DAM_SPEC.baseY + 4,
            z: HYDRO_DAM_SPEC.cz - 18 + (Math.random() - 0.5) * 6,
            vx: (Math.random() - 0.5) * 2.5,
            vy: 2.4 + Math.random() * 2.2,
            vz: -2.0 + (Math.random() - 0.5) * 2.5,
            life: 3.4,
            startScale: 3.5,
            endScale: 12.5,
            startAlpha: 0.36,
            c0: [0.9, 0.96, 1.0],
            c1: [0.78, 0.9, 0.98],
            drag: 0.6,
            buoyancy: 1.4,
          });
        }
      }

      for (let i = 0; i < MAX_LAVA_BOMBS; i++) {
        const b = lavaBombs[i];
        if (!b.active) continue;
        if (stepDt > 0) {
          b.age += stepDt;
          if (b.age >= b.life) {
            b.active = false;
            continue;
          }
          b.vy -= 24 * stepDt;
          b.x += b.vx * stepDt;
          b.y += b.vy * stepDt;
          b.z += b.vz * stepDt;
          b.trailAcc += stepDt;
          const bombTrailInterval = simple ? 0.14 : 0.075;
          if (b.trailAcc >= bombTrailInterval) {
            b.trailAcc = Math.min(b.trailAcc - bombTrailInterval, bombTrailInterval);
            spawnPuff({
              x: b.x,
              y: b.y,
              z: b.z,
              vx: 0,
              vy: 2,
              vz: 0,
              life: 0.75,
              startScale: 1.6,
              endScale: 4.5,
              startAlpha: 0.72,
              c0: [4.2, 1.35, 0.25],
              c1: [0.22, 0.18, 0.18],
              drag: 1.4,
              buoyancy: 2.5,
            });
          }
        }
        dummy.position.set(b.x, b.y, b.z);
        dummy.rotation.set(b.age * 3.1, b.age * 2.2, 0);
        dummy.scale.setScalar(b.scale * (1 - 0.35 * (b.age / b.life)));
        dummy.updateMatrix();
        lavaBombMesh.setMatrixAt(activeBombs++, dummy.matrix);
      }
      lavaBombMesh.count = activeBombs;
      if (activeBombs > 0) {
        lavaBombMesh.instanceMatrix.clearUpdateRanges();
        lavaBombMesh.instanceMatrix.addUpdateRange(0, activeBombs * 16);
        lavaBombMesh.instanceMatrix.needsUpdate = true;
        dummy.rotation.set(0, 0, 0);
      }

      // Step & upload instanced puff pool
      if (stepDt > 0 && puffs.length > 0) {
        let write = 0;
        for (let i = 0; i < puffs.length; i++) {
          const p = puffs[i];
          p.age += stepDt;
          if (p.age >= p.life) {
            puffPool.push(p);
            continue;
          }
          const damp = Math.exp(-p.drag * stepDt);
          p.vx *= damp;
          p.vz *= damp;
          p.vy = p.vy * damp + p.buoyancy * stepDt;
          p.x += p.vx * stepDt;
          p.y += p.vy * stepDt;
          p.z += p.vz * stepDt;
          p.angle += p.spin * stepDt;
          puffs[write++] = p;
        }
        puffs.length = write;
        puffsDirty = true;
      }

      if (puffsDirty) {
        const activePuffs = puffs.length;
        puffsMesh.count = activePuffs;
        for (let i = 0; i < activePuffs; i++) {
          const p = puffs[i];
          const t = p.age / p.life;
          const s = p.startScale + (p.endScale - p.startScale) * Math.pow(t, 0.72);
          const alpha = p.startAlpha * Math.pow(1 - t, 1.35);

          dummy.position.set(p.x, p.y, p.z);
          dummy.scale.setScalar(s);
          dummy.updateMatrix();
          puffsMesh.setMatrixAt(i, dummy.matrix);

          const colT = Math.min(1, t * 1.55);
          puffColorAlpha[i * 4] = p.r0 + (p.r1 - p.r0) * colT;
          puffColorAlpha[i * 4 + 1] = p.g0 + (p.g1 - p.g0) * colT;
          puffColorAlpha[i * 4 + 2] = p.b0 + (p.b1 - p.b0) * colT;
          puffColorAlpha[i * 4 + 3] = alpha;
          puffAngle[i] = p.angle;
        }
        if (activePuffs > 0) {
          puffsMesh.instanceMatrix.clearUpdateRanges();
          puffsMesh.instanceMatrix.addUpdateRange(0, activePuffs * 16);
          puffsMesh.instanceMatrix.needsUpdate = true;
          colorAlphaAttr.clearUpdateRanges();
          colorAlphaAttr.addUpdateRange(0, activePuffs * 4);
          colorAlphaAttr.needsUpdate = true;
          angleAttr.clearUpdateRanges();
          angleAttr.addUpdateRange(0, activePuffs);
          angleAttr.needsUpdate = true;
        }
        puffsDirty = false;
      }

      // Update active explosion flashes & shockwaves; drive 1 pooled light in Advanced mode
      explosionLight.visible = !simple;
      explosionLight.intensity = 0;
      for (const e of explosions) {
        if (!e.active) continue;
        e.age += stepDt;
        const frac = e.age / e.duration;
        if (frac >= 1) {
          e.active = false;
          e.core.visible = false;
          e.ring.visible = false;
          continue;
        }

        if (!e.isWater) {
          const coreFrac = clamp(frac / 0.42, 0, 1);
          e.core.visible = coreFrac < 1;
          e.core.scale.setScalar((1.5 + coreFrac * 18) * e.scale);
          e.coreMat.opacity = (1 - coreFrac) * 0.95;
          if (!simple) {
            const intensity = Math.max(0, 28 * (1 - frac * 2.2));
            if (intensity > explosionLight.intensity && intensity > 0.1) {
              explosionLight.position.set(e.core.position.x, e.core.position.y + 4, e.core.position.z);
              explosionLight.intensity = intensity;
            }
          }
        }

        const ringFrac = clamp(frac / 0.75, 0, 1);
        e.ring.visible = ringFrac < 1;
        e.ring.scale.setScalar((2 + ringFrac * (e.isWater ? 26 : 38)) * e.scale);
        e.ringMat.opacity = (1 - ringFrac) * 0.75;
      }
    },

    setSoftDepth(depthTex, near, far, bufW, bufH, enabled): void {
      puffMat.uniforms.uDepthTex.value = depthTex ?? FALLBACK_DEPTH_TEX;
      (puffMat.uniforms.uNear.value as number) = near;
      (puffMat.uniforms.uFar.value as number) = far;
      (puffMat.uniforms.uInvRes.value as THREE.Vector2).set(1 / Math.max(1, bufW), 1 / Math.max(1, bufH));
      (puffMat.uniforms.uSoftDepthEnabled.value as number) = enabled ? 1 : 0;
      puffMat.depthTest = !enabled;
      puffsMesh.layers.set(enabled ? 1 : 0);
      const useAdvWake = enabled && frigateWakeAdvMat !== null;
      for (let i = 0; i < frigateWakeMeshes.length; i++) {
        const wm = frigateWakeMeshes[i];
        wm.material = useAdvWake ? frigateWakeAdvMat : frigateWakeMat;
        wm.scale.set(useAdvWake ? 1.85 : 1, 1, useAdvWake ? 1.65 : 1);
        wm.position.z = useAdvWake ? 50 : 40;
      }
    },
    reset(): void {
      for (let i = 0; i < puffs.length; i++) puffPool.push(puffs[i]);
      puffs.length = 0;
      nextEvictIdx = 0;
      puffsMesh.count = 0;
      puffsDirty = false;
      tracerMesh.count = 0;
      playerBulletMesh.count = 0;
      flareCoreMesh.count = 0;
      lavaBombMesh.count = 0;
      for (const b of lavaBombs) b.active = false;
      for (const sp of flareHalos) sp.visible = false;
      for (const fw of fireworks) fw.active = false;
      for (const slot of targetVisuals.values()) {
        slot.prevHeadingRad = undefined;
        slot.bankRad = undefined;
        slot.smokeAcc = 0;
      }
      wasOnGround = true;
      wasCrashed = false;
      wasPilotLanded = false;
      acc.fill(0);
      for (const r of fireRings) r.visible = false;
      for (const h of fireHalos) h.visible = false;
      missileLight.intensity = 0;
      for (const s of missileSlots) s.root.visible = false;
      for (const s of enemyMissileSlots) s.root.visible = false;
      for (const e of explosions) {
        e.active = false;
        e.core.visible = false;
        e.ring.visible = false;
      }
      explosionLight.intensity = 0;
    },

    dispose(): void {
      scene.remove(root);
      const templateGeos = new Set<THREE.BufferGeometry>([
        ...(Object.values(sidewinderGeos) as THREE.BufferGeometry[]),
        droneFuseGeo,
        droneNoseGeo,
        droneWingGeo,
        droneTipGeo,
        droneVTailGeo,
        droneHTailGeo,
        droneBeaconGeo,
        dronePropGeo,
        banditFuseGeo,
        banditNoseGeo,
        banditWingGeo,
        banditStabGeo,
        banditTailGeo,
        banditCanopyGeo,
        banditNacelleGeo,
        banditIntakeGeo,
        banditNozzleGeo,
        banditBurnerGeo,
        bargeHullGeo,
        bargeDeckGeo,
        bargeTowerGeo,
        bargeBeaconGeo,
        frigateHullGeo,
        frigateBowGeo,
        frigateDeckGeo,
        frigateBridgeGeo,
        frigateMastGeo,
        frigateRadarBarGeo,
        frigateTurretGeo,
        frigateBarrelGeo,
        frigateWakeGeo,
        radarPadGeo,
        radarShelterGeo,
        radarTowerGeo,
        radarDishGeo,
        radarBeaconGeo,
      ]);
      const templateMats = new Set<THREE.Material>([
        droneBodyMat,
        droneStripeMat,
        droneDarkMat,
        droneBeaconMat,
        banditBodyMat,
        banditAccentMat,
        banditGlowMat,
        bargeHullMat,
        bargeDeckMat,
        bargeBeaconMat,
        frigateHullMat,
        frigateSuperMat,
        frigateDeckMat,
        frigateWakeMat,
        radarPadMat,
        radarDishMat,
        radarBeaconMat,
        ...(frigateWakeAdvMat ? [frigateWakeAdvMat] : []),
      ]);
      disposeObjectTree(root, templateMats, templateGeos);
      for (const g of templateGeos) g.dispose();
      for (const m of templateMats) m.dispose();
    },
  };
}
