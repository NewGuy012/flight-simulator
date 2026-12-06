import * as THREE from 'three';
import { clamp, DEG2RAD, RAD2DEG, wrapAngleRad, wrapCoord } from './math';
import { GEAR_HEIGHT, type ControlInput, type FlightState } from './physics';
import {
  AIRFIELDS,
  getAimOffset,
  getLocalRunwayCoords,
  getNearestAirfield,
  getTerrainHeight,
  WORLD_SIZE,
  type AirfieldDef,
} from './terrain';

export type CameraMode = 'chase' | 'cockpit' | 'tower';
export type TimeOfDay = 'day' | 'sunset' | 'night';

export interface WorldUpdateOptions {
  input?: ControlInput;
  timeOfDay?: TimeOfDay;
  snapCamera?: boolean;
}

export interface WorldView {
  update(state: FlightState, cameraMode: CameraMode, dt: number, opts?: WorldUpdateOptions): void;
  resetCameraLook(immediate?: boolean): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

export type PapiLightState = 'white' | 'red' | 'off';

export interface CameraLookState {
  yaw: number;       // rad (+ = look right)
  pitch: number;     // rad (+ = look up)
  chaseZoom: number; // 0.65..2.0
  recentering: boolean;
}

const TERRAIN_SEGS = 120;
const TERRAIN_CELL = WORLD_SIZE / TERRAIN_SEGS;
const PAPI_THRESHOLDS = [2.5, 2.83, 3.17, 3.5] as const;

const PAPI_COLORS: Record<PapiLightState, number> = {
  white: 0xffffff,
  red: 0xef4444,
  off: 0x1e293b,
};

const CHASE_BASE_DIST = Math.hypot(3.1, 11.2);
const CHASE_BASE_ELEV = Math.atan2(3.1, 11.2);
const CHASE_MIN_ELEV = -0.35;
const CHASE_MAX_ELEV = 1.15;
const CHASE_MIN_PITCH = CHASE_BASE_ELEV - CHASE_MAX_ELEV;
const CHASE_MAX_PITCH = CHASE_BASE_ELEV - CHASE_MIN_ELEV;
const CHASE_MIN_ZOOM = 0.65;
const CHASE_MAX_ZOOM = 2.0;

const COCKPIT_MAX_YAW = 115 * DEG2RAD;
const COCKPIT_MIN_PITCH = -35 * DEG2RAD;
const COCKPIT_MAX_PITCH = 55 * DEG2RAD;
const COCKPIT_BASE_PITCH = Math.atan2(0.28 - 0.42, 22 - 0.75);
const LOOK_SENSITIVITY = 0.0055;

// ICAO PAPI order (outer-left -> inner-right from pilot perspective), 'off' past aiming point
export function computePapiLights(
  heightAboveM: number,
  approachDistM: number,
): readonly PapiLightState[] {
  if (approachDistM <= 0) {
    return ['off', 'off', 'off', 'off'];
  }
  const angleDeg = Math.atan2(Math.max(0, heightAboveM), Math.max(20, approachDistM)) * RAD2DEG;
  return PAPI_THRESHOLDS.map((thresh) => (angleDeg > thresh ? 'white' : 'red'));
}

export function createCameraLookState(): CameraLookState {
  return { yaw: 0, pitch: 0, chaseZoom: 1, recentering: false };
}

export function applyFreeLookDrag(
  look: CameraLookState,
  mode: CameraMode,
  dx: number,
  dy: number,
): void {
  if (mode === 'tower') return;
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

export function applyChaseZoom(look: CameraLookState, deltaY: number): void {
  look.recentering = false;
  look.chaseZoom = clamp(look.chaseZoom * Math.exp(deltaY * 0.0012), CHASE_MIN_ZOOM, CHASE_MAX_ZOOM);
}

export function recenterFreeLook(look: CameraLookState, immediate = false): void {
  if (immediate) {
    look.yaw = 0;
    look.pitch = 0;
    look.chaseZoom = 1;
    look.recentering = false;
    return;
  }
  look.recentering = true;
}

export function stepCameraLook(look: CameraLookState, dt: number): void {
  if (!look.recentering || dt <= 0) return;
  const alpha = 1 - Math.exp(-10 * dt);
  look.yaw *= 1 - alpha;
  look.pitch *= 1 - alpha;
  look.chaseZoom += (1 - look.chaseZoom) * alpha;
  if (
    Math.abs(look.yaw) < 1e-3 &&
    Math.abs(look.pitch) < 1e-3 &&
    Math.abs(look.chaseZoom - 1) < 1e-3
  ) {
    recenterFreeLook(look, true);
  }
}

interface AirfieldVisual {
  def: AirfieldDef;
  primaryPapiMats: THREE.MeshBasicMaterial[];
  reciprocalPapiMats: THREE.MeshBasicMaterial[];
}

interface TimePreset {
  sky: number;
  fog: number;
  fogDensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  sunColor: number;
  sunIntensity: number;
  sunPos: [number, number, number];
  oceanColor: number;
  landingLight: number;
}

const TIME_PRESETS: Record<TimeOfDay, TimePreset> = {
  day: {
    sky: 0x8bc8eb,
    fog: 0x8bc8eb,
    fogDensity: 0.00034,
    hemiSky: 0xdff2ff,
    hemiGround: 0x475e3c,
    hemiIntensity: 0.9,
    sunColor: 0xfff5e4,
    sunIntensity: 1.35,
    sunPos: [600, 950, 420],
    oceanColor: 0x1c628f,
    landingLight: 0,
  },
  sunset: {
    sky: 0xe88d5d,
    fog: 0xd97d54,
    fogDensity: 0.00042,
    hemiSky: 0xffc699,
    hemiGround: 0x3b2d2e,
    hemiIntensity: 0.65,
    sunColor: 0xff8c42,
    sunIntensity: 1.1,
    sunPos: [-950, 180, -320],
    oceanColor: 0x264869,
    landingLight: 1.2,
  },
  night: {
    sky: 0x070d1a,
    fog: 0x070d1a,
    fogDensity: 0.00046,
    hemiSky: 0x1e293b,
    hemiGround: 0x0b1120,
    hemiIntensity: 0.35,
    sunColor: 0x7dd3fc,
    sunIntensity: 0.25,
    sunPos: [-400, 700, -500],
    oceanColor: 0x081a2c,
    landingLight: 4.5,
  },
};

function createRng(seedInit = 42): () => number {
  let seed = seedInit >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function addMesh(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function addBox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
): THREE.Mesh {
  return addMesh(parent, new THREE.BoxGeometry(w, h, d), mat, x, y, z);
}

function setElevationColor(y: number, x: number, z: number, color: THREE.Color): void {
  if (y < 1.5) color.setHex(0xcab88c);
  else if (y < 24) color.setHex(0x4b7740);
  else if (y < 95) color.setHex(0x365b36);
  else if (y < 175) color.setHex(0x6d7076);
  else color.setHex(0xeef4f8);
  color.multiplyScalar(0.92 + 0.08 * Math.sin(x * 0.03 + z * 0.025));
}

function createTerrainUpdater(): {
  mesh: THREE.Mesh;
  recenterIfNeeded(x: number, z: number): void;
} {
  const geom = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, TERRAIN_SEGS, TERRAIN_SEGS);
  geom.rotateX(-Math.PI / 2);

  const pos = geom.attributes.position as THREE.BufferAttribute;
  const localXZ = new Float32Array(pos.count * 2);
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    localXZ[i * 2] = pos.getX(i);
    localXZ[i * 2 + 1] = pos.getZ(i);
  }
  const colAttr = new THREE.BufferAttribute(colors, 3);
  geom.setAttribute('color', colAttr);

  const mesh = new THREE.Mesh(
    geom,
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );

  const tmpColor = new THREE.Color();
  let anchorX = 0;
  let anchorZ = 0;

  function rebuildAt(ax: number, az: number): void {
    anchorX = ax;
    anchorZ = az;
    mesh.position.set(ax, 0, az);

    for (let i = 0; i < pos.count; i++) {
      const wx = ax + localXZ[i * 2];
      const wz = az + localXZ[i * 2 + 1];
      const y = getTerrainHeight(wx, wz);
      pos.setY(i, y);
      setElevationColor(y, wx, wz, tmpColor);
      colors[i * 3] = tmpColor.r;
      colors[i * 3 + 1] = tmpColor.g;
      colors[i * 3 + 2] = tmpColor.b;
    }

    pos.needsUpdate = true;
    colAttr.needsUpdate = true;
    geom.computeVertexNormals();
  }

  rebuildAt(0, 0);

  return {
    mesh,
    recenterIfNeeded(x: number, z: number): void {
      if (Math.abs(x - anchorX) >= TERRAIN_CELL || Math.abs(z - anchorZ) >= TERRAIN_CELL) {
        rebuildAt(Math.round(x / TERRAIN_CELL) * TERRAIN_CELL, Math.round(z / TERRAIN_CELL) * TERRAIN_CELL);
      }
    },
  };
}

function createTrees(): THREE.Group {
  const group = new THREE.Group();
  const candidates: Array<{ x: number; y: number; z: number; scale: number }> = [];
  const rand = createRng(1337);

  const boxes = [
    { cx: 0, cz: 0, rx: 1650, rz: 1650, count: 420 },
    { cx: AIRFIELDS[1].cx, cz: AIRFIELDS[1].cz, rx: 900, rz: 800, count: 160 },
  ];

  for (const box of boxes) {
    let attempts = 0;
    let placed = 0;
    while (placed < box.count && attempts < box.count * 6) {
      attempts++;
      const x = box.cx + (rand() - 0.5) * 2 * box.rx;
      const z = box.cz + (rand() - 0.5) * 2 * box.rz;
      const y = getTerrainHeight(x, z);
      if (y < 13 || y > 105) continue;

      let clear = true;
      for (const af of AIRFIELDS) {
        const { lateral, along } = getLocalRunwayCoords(x, z, af);
        const inRunway = Math.abs(lateral) < af.width + 32 && Math.abs(along) < af.length / 2 + 110;
        const inTower = af.hasTower && lateral > 40 && lateral < 105 && along > -260 && along < -120;
        if (inRunway || inTower) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;

      candidates.push({ x, y, z, scale: 0.75 + rand() * 0.75 });
      placed++;
    }
  }

  const trunks = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.32, 0.52, 3.2, 5),
    new THREE.MeshLambertMaterial({ color: 0x5c3a21 }),
    candidates.length,
  );
  const crowns = new THREE.InstancedMesh(
    new THREE.ConeGeometry(2.5, 8.6, 6),
    new THREE.MeshLambertMaterial({ color: 0x244a2a, flatShading: true }),
    candidates.length,
  );

  const dummy = new THREE.Object3D();
  candidates.forEach((t, i) => {
    dummy.position.set(t.x, t.y + 1.6 * t.scale, t.z);
    dummy.scale.setScalar(t.scale);
    dummy.rotation.y = (i * 1.7) % (Math.PI * 2);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);

    dummy.position.set(t.x, t.y + 6.4 * t.scale, t.z);
    dummy.updateMatrix();
    crowns.setMatrixAt(i, dummy.matrix);
  });

  group.add(trunks, crowns);
  return group;
}

function createAirfieldGroup(af: AirfieldDef): { group: THREE.Group; visual: AirfieldVisual } {
  const group = new THREE.Group();
  group.position.set(af.cx, af.elevation, af.cz);
  group.rotation.y = -af.headingDeg * DEG2RAD;

  addBox(group, af.width, 0.08, af.length, new THREE.MeshLambertMaterial({ color: 0x262a30 }), 0, 0.02, 0);

  const stripeMat = new THREE.MeshBasicMaterial({ color: 0xf1f5f9 });
  const dashGeo = new THREE.PlaneGeometry(0.9, 18);
  dashGeo.rotateX(-Math.PI / 2);
  for (let z = -af.length / 2 + 55; z <= af.length / 2 - 55; z += 38) {
    addMesh(group, dashGeo, stripeMat, 0, 0.07, z);
  }

  const keyGeo = new THREE.PlaneGeometry(1.5, 20);
  keyGeo.rotateX(-Math.PI / 2);
  for (const endZ of [-af.length / 2 + 24, af.length / 2 - 24]) {
    for (let x = -(af.width / 2 - 5); x <= af.width / 2 - 5; x += 4) {
      if (Math.abs(x) >= 1) addMesh(group, keyGeo, stripeMat, x, 0.07, endZ);
    }
  }

  const edgeGeo = new THREE.BoxGeometry(0.65, 0.45, 0.65);
  const whiteLight = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
  const greenLight = new THREE.MeshBasicMaterial({ color: 0x22c55e });
  const redLight = new THREE.MeshBasicMaterial({ color: 0xef4444 });

  for (let z = -af.length / 2; z <= af.length / 2; z += 80) {
    for (const side of [-1, 1]) {
      addMesh(group, edgeGeo, whiteLight, side * (af.width / 2 + 1), 0.25, z);
    }
  }
  for (let x = -af.width / 2; x <= af.width / 2; x += 6) {
    addMesh(group, edgeGeo, greenLight, x, 0.3, af.length / 2 + 1);
    addMesh(group, edgeGeo, redLight, x, 0.3, -af.length / 2 - 1);
  }

  // Dual-end ICAO PAPI bars on pilot's left of each aiming point
  const papiGeo = new THREE.BoxGeometry(1.6, 1.0, 1.4);
  const primaryPapiMats: THREE.MeshBasicMaterial[] = [];
  const reciprocalPapiMats: THREE.MeshBasicMaterial[] = [];
  const aimZ = getAimOffset(af);
  for (const [sign, zPos, initColor, mats] of [
    [-1, aimZ, PAPI_COLORS.red, primaryPapiMats],
    [1, -aimZ, PAPI_COLORS.off, reciprocalPapiMats],
  ] as const) {
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: initColor });
      addMesh(group, papiGeo, mat, sign * (af.width / 2 + 6.5 + (3 - i) * 3.4), 0.55, zPos);
      mats.push(mat);
    }
  }

  if (af.hasTower) {
    const towerMat = new THREE.MeshLambertMaterial({ color: 0xd8dee9 });
    const glassMat = new THREE.MeshLambertMaterial({ color: 0x1e3a5f });
    const hangarMat = new THREE.MeshLambertMaterial({ color: 0x64748b });
    addBox(group, 6, 22, 6, towerMat, 62, 11, 160);
    addMesh(group, new THREE.CylinderGeometry(5.5, 4.5, 4.5, 8), glassMat, 62, 24, 160);
    addBox(group, 28, 10, 34, hangarMat, 68, 5, 220);
  } else {
    addBox(group, 12, 4.5, 10, new THREE.MeshLambertMaterial({ color: 0x94a3b8 }), af.width / 2 + 16, 2.25, 40);
  }

  return { group, visual: { def: af, primaryPapiMats, reciprocalPapiMats } };
}

function createClouds(): { group: THREE.Group; clusters: THREE.Group[] } {
  const group = new THREE.Group();
  const clusters: THREE.Group[] = [];
  const puffGeo = new THREE.IcosahedronGeometry(1, 1);
  const puffMat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.84,
    flatShading: true,
  });

  const rand = createRng(42);
  for (let i = 0; i < 36; i++) {
    const cluster = new THREE.Group();
    const puffs = 3 + Math.floor(rand() * 3);
    for (let p = 0; p < puffs; p++) {
      const puff = addMesh(cluster, puffGeo, puffMat, (rand() - 0.5) * 45, (rand() - 0.5) * 8, (rand() - 0.5) * 35);
      puff.scale.set(24 + rand() * 30, 10 + rand() * 10, 20 + rand() * 26);
    }
    cluster.position.set((rand() - 0.5) * 3600, 270 + rand() * 210, (rand() - 0.5) * 3600);
    group.add(cluster);
    clusters.push(cluster);
  }

  return { group, clusters };
}

function createAircraftModel(): {
  root: THREE.Group;
  propeller: THREE.Group;
  cabinHideable: THREE.Object3D[];
  landingLight: THREE.SpotLight;
  leftAileron: THREE.Group;
  rightAileron: THREE.Group;
  leftFlap: THREE.Group;
  rightFlap: THREE.Group;
  elevator: THREE.Group;
  rudder: THREE.Group;
} {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];

  const white = new THREE.MeshLambertMaterial({ color: 0xf8fafc });
  const accent = new THREE.MeshLambertMaterial({ color: 0xdc2626 });
  const surfaceMat = new THREE.MeshLambertMaterial({ color: 0xe2e8f0 });
  const dark = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const glass = new THREE.MeshLambertMaterial({ color: 0x334155, transparent: true, opacity: 0.72 });

  addBox(root, 0.96, 0.78, 1.4, white, 0, -0.04, -1.75);
  addBox(root, 1.0, 0.14, 1.42, accent, 0, -0.08, -1.75);

  cabinHideable.push(addBox(root, 1.05, 0.96, 2.0, white, 0, 0.06, -0.05));
  const windshield = addBox(root, 0.94, 0.45, 0.9, glass, 0, 0.42, -0.92);
  windshield.rotation.x = -0.38;
  cabinHideable.push(windshield);

  const tailCone = addMesh(root, new THREE.CylinderGeometry(0.2, 0.48, 2.4, 8), white, 0, 0.04, 2.1);
  tailCone.rotation.x = Math.PI / 2;
  cabinHideable.push(tailCone);

  addBox(root, 10.4, 0.14, 1.35, white, 0, 0.68, -0.25);
  addBox(root, 10.42, 0.15, 0.22, accent, 0, 0.68, -0.78);

  function createTrailingHinge(
    width: number,
    chord: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
  ): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, z);
    addBox(pivot, width, 0.08, chord, mat, 0, 0, chord / 2);
    root.add(pivot);
    return pivot;
  }

  const leftFlap = createTrailingHinge(1.6, 0.34, -1.65, 0.66, 0.42, accent);
  const rightFlap = createTrailingHinge(1.6, 0.34, 1.65, 0.66, 0.42, accent);
  const leftAileron = createTrailingHinge(2.1, 0.3, -3.9, 0.66, 0.42, surfaceMat);
  const rightAileron = createTrailingHinge(2.1, 0.3, 3.9, 0.66, 0.42, surfaceMat);

  const navGeo = new THREE.SphereGeometry(0.08, 8, 8);
  addMesh(root, navGeo, new THREE.MeshBasicMaterial({ color: 0xef4444 }), -5.2, 0.68, -0.4);
  addMesh(root, navGeo, new THREE.MeshBasicMaterial({ color: 0x22c55e }), 5.2, 0.68, -0.4);

  addBox(root, 0.1, 1.25, 0.72, accent, 0, 0.68, 2.75);
  const rudder = new THREE.Group();
  rudder.position.set(0, 0.68, 3.11);
  addBox(rudder, 0.08, 1.18, 0.36, white, 0, 0, 0.18);
  root.add(rudder);

  addBox(root, 3.2, 0.1, 0.56, white, 0, 0.16, 2.78);
  const elevator = createTrailingHinge(3.1, 0.3, 0, 0.16, 3.06, surfaceMat);

  const strutGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.95, 6);
  const wheelGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.14, 10);
  wheelGeo.rotateZ(Math.PI / 2);
  for (const [x, z] of [
    [0, -1.75],
    [-0.95, 0.15],
    [0.95, 0.15],
  ] as const) {
    addMesh(root, strutGeo, dark, x, -0.75, z);
    addMesh(root, wheelGeo, dark, x, -GEAR_HEIGHT + 0.22, z);
  }

  const propeller = new THREE.Group();
  propeller.position.set(0, -0.02, -2.52);
  const spinner = addMesh(propeller, new THREE.ConeGeometry(0.18, 0.34, 10), accent, 0, 0, 0);
  spinner.rotation.x = -Math.PI / 2;
  addBox(propeller, 1.9, 0.11, 0.04, dark, 0, 0, 0.02);
  root.add(propeller);

  const landingLight = new THREE.SpotLight(0xfffbeb, 0, 240, Math.PI / 7, 0.45, 1.1);
  landingLight.position.set(0, -0.1, -2.3);
  const target = new THREE.Object3D();
  target.position.set(0, -2.8, -36);
  root.add(target);
  landingLight.target = target;
  root.add(landingLight);

  return {
    root,
    propeller,
    cabinHideable,
    landingLight,
    leftAileron,
    rightAileron,
    leftFlap,
    rightFlap,
    elevator,
    rudder,
  };
}

export function createWorld(canvas: HTMLCanvasElement): WorldView {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);

  const scene = new THREE.Scene();
  const skyColor = new THREE.Color();
  scene.background = skyColor;
  const fog = new THREE.FogExp2(0, 0);
  scene.fog = fog;

  const baseFov = 65;
  const camera = new THREE.PerspectiveCamera(baseFov, window.innerWidth / window.innerHeight, 0.15, 6000);

  const hemi = new THREE.HemisphereLight(0, 0, 1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0, 1);
  scene.add(sun);

  const terrain = createTerrainUpdater();
  scene.add(terrain.mesh);

  const oceanMat = new THREE.MeshPhongMaterial({ shininess: 50, transparent: true, opacity: 0.9 });
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_SIZE * 2.5, WORLD_SIZE * 2.5), oceanMat);
  ocean.rotation.x = -Math.PI / 2;
  scene.add(ocean);

  scene.add(createTrees());

  const airfieldVisuals: AirfieldVisual[] = [];
  for (const af of AIRFIELDS) {
    const { group, visual } = createAirfieldGroup(af);
    scene.add(group);
    airfieldVisuals.push(visual);
  }

  const clouds = createClouds();
  scene.add(clouds.group);

  const aircraft = createAircraftModel();
  scene.add(aircraft.root);

  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.35 });
  const shadowDisc = new THREE.Mesh(new THREE.CircleGeometry(3.8, 16), shadowMat);
  shadowDisc.rotation.x = -Math.PI / 2;
  scene.add(shadowDisc);

  const desiredCamPos = new THREE.Vector3();
  const desiredLookAt = new THREE.Vector3();
  const currentLookAt = new THREE.Vector3();
  const chaseOffset = new THREE.Vector3();
  const lookOffset = new THREE.Vector3();
  const upVec = new THREE.Vector3();
  const cameraLook = createCameraLookState();
  const listeners = new AbortController();

  let initializedCam = false;
  let activeTod: TimeOfDay | null = null;
  let activeCamMode: CameraMode = 'chase';
  let activePointerId: number | null = null;
  let isDragging = false;
  let lastPointerX = 0;
  let lastPointerY = 0;

  function applyTimeOfDay(tod: TimeOfDay): void {
    if (tod === activeTod) return;
    activeTod = tod;
    const p = TIME_PRESETS[tod];
    skyColor.setHex(p.sky);
    fog.color.setHex(p.fog);
    fog.density = p.fogDensity;
    hemi.color.setHex(p.hemiSky);
    hemi.groundColor.setHex(p.hemiGround);
    hemi.intensity = p.hemiIntensity;
    sun.color.setHex(p.sunColor);
    sun.intensity = p.sunIntensity;
    sun.position.set(...p.sunPos);
    oceanMat.color.setHex(p.oceanColor);
    aircraft.landingLight.intensity = p.landingLight;
  }

  applyTimeOfDay('day');

  function syncCanvasCursor(): void {
    canvas.classList.toggle('can-look', activeCamMode !== 'tower');
    canvas.classList.toggle('looking', isDragging);
  }

  function triggerRecenter(): void {
    if (activeCamMode !== 'tower') recenterFreeLook(cameraLook, false);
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
    isDragging = false;
    activePointerId = null;
    if (canvas.hasPointerCapture?.(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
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
      if (activeCamMode !== 'chase') return;
      e.preventDefault();
      applyChaseZoom(cameraLook, e.deltaY);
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
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault(), opts);
  syncCanvasCursor();

  function updatePapiLights(state: FlightState): void {
    for (const av of airfieldVisuals) {
      const af = av.def;
      const { along } = getLocalRunwayCoords(state.position.x, state.position.z, af);
      const heightAbove = Math.max(0, state.position.y - GEAR_HEIGHT - af.elevation);
      const aimOffset = getAimOffset(af);

      const primaryLights = computePapiLights(heightAbove, -aimOffset - along);
      const reciprocalLights = computePapiLights(heightAbove, along - aimOffset);
      for (let i = 0; i < 4; i++) {
        av.primaryPapiMats[i].color.setHex(PAPI_COLORS[primaryLights[i]]);
        av.reciprocalPapiMats[i].color.setHex(PAPI_COLORS[reciprocalLights[i]]);
      }
    }
  }

  return {
    update(state: FlightState, cameraMode: CameraMode, dt: number, updateOpts?: WorldUpdateOptions): void {
      const snapCamera = updateOpts?.snapCamera ?? false;
      const input = updateOpts?.input;

      if (cameraMode !== activeCamMode) {
        activeCamMode = cameraMode;
        if (cameraMode === 'tower') {
          isDragging = false;
          activePointerId = null;
        }
        syncCanvasCursor();
      }

      if (updateOpts?.timeOfDay) {
        applyTimeOfDay(updateOpts.timeOfDay);
      }

      terrain.recenterIfNeeded(state.position.x, state.position.z);
      ocean.position.set(state.position.x, 0, state.position.z);
      for (const c of clouds.clusters) {
        c.position.x = wrapCoord(c.position.x, state.position.x, 3800);
        c.position.z = wrapCoord(c.position.z, state.position.z, 3800);
      }

      updatePapiLights(state);

      aircraft.root.position.copy(state.position);
      aircraft.root.quaternion.copy(state.quaternion);

      const propRps = state.crashed ? 0 : 4 + state.throttle * 34;
      aircraft.propeller.rotation.z += propRps * Math.PI * 2 * dt;

      const pitchDefl = input?.pitch ?? 0;
      const rollDefl = input?.roll ?? 0;
      const yawDefl = input?.yaw ?? 0;
      aircraft.leftFlap.rotation.x = state.flaps * 0.55;
      aircraft.rightFlap.rotation.x = state.flaps * 0.55;
      aircraft.leftAileron.rotation.x = rollDefl * 0.42;
      aircraft.rightAileron.rotation.x = -rollDefl * 0.42;
      aircraft.elevator.rotation.x = -pitchDefl * 0.42;
      aircraft.rudder.rotation.y = yawDefl * 0.4;

      const groundY = Math.max(0, getTerrainHeight(state.position.x, state.position.z));
      const aglMeters = Math.max(0, state.position.y - GEAR_HEIGHT - groundY);
      shadowDisc.position.set(state.position.x, groundY + 0.08, state.position.z);
      const shadowScale = Math.max(0.4, 1 - aglMeters / 120);
      shadowDisc.scale.setScalar(shadowScale);
      shadowMat.opacity = Math.max(0.05, 0.38 * shadowScale);

      const lookDt = dt > 0 ? dt : 1 / 60;
      stepCameraLook(cameraLook, lookDt);

      const inCockpit = cameraMode === 'cockpit';
      for (const obj of aircraft.cabinHideable) {
        obj.visible = !inCockpit;
      }

      let desiredFov = baseFov;
      if (inCockpit) {
        const pitch = COCKPIT_BASE_PITCH + cameraLook.pitch;
        const cosP = Math.cos(pitch);
        const dirX = cosP * Math.sin(cameraLook.yaw);
        const dirY = Math.sin(pitch);
        const dirZ = -cosP * Math.cos(cameraLook.yaw);

        desiredCamPos.set(0, 0.42, -0.75).applyQuaternion(state.quaternion).add(state.position);
        desiredLookAt
          .set(dirX * 22, 0.42 + dirY * 22, -0.75 + dirZ * 22)
          .applyQuaternion(state.quaternion)
          .add(state.position);
        upVec.set(0, 1, 0).applyQuaternion(state.quaternion);

        camera.position.copy(desiredCamPos);
        camera.up.copy(upVec);
        camera.lookAt(desiredLookAt);
        currentLookAt.copy(desiredLookAt);
      } else if (cameraMode === 'tower') {
        const nearest = getNearestAirfield(state.position.x, state.position.z);
        if (nearest.hasTower) {
          camera.position.set(nearest.cx + 62, nearest.elevation + 27, nearest.cz + 160);
        } else {
          camera.position.set(nearest.cx - 40, nearest.elevation + 18, nearest.cz - 75);
        }
        const dist = camera.position.distanceTo(state.position);
        desiredFov = clamp(68 - dist * 0.035, 32, baseFov);
        camera.up.set(0, 1, 0);
        camera.lookAt(state.position);
        currentLookAt.copy(state.position);
      } else {
        const r = CHASE_BASE_DIST * cameraLook.chaseZoom;
        const elev = clamp(CHASE_BASE_ELEV - cameraLook.pitch, CHASE_MIN_ELEV, CHASE_MAX_ELEV);
        const az = -cameraLook.yaw;
        const cosE = Math.cos(elev);
        chaseOffset
          .set(r * cosE * Math.sin(az), r * Math.sin(elev), r * cosE * Math.cos(az))
          .applyQuaternion(state.quaternion);
        desiredCamPos.copy(state.position).add(chaseOffset);
        const camTerrainY = Math.max(0, getTerrainHeight(desiredCamPos.x, desiredCamPos.z)) + 1.2;
        if (desiredCamPos.y < camTerrainY) desiredCamPos.y = camTerrainY;

        const centerWeight = clamp(Math.hypot(cameraLook.yaw, cameraLook.pitch) / 0.35, 0, 1);
        lookOffset
          .set(0, 0.6 * (1 - centerWeight * 0.5), -12 * (1 - centerWeight))
          .applyQuaternion(state.quaternion);
        desiredLookAt.copy(state.position).add(lookOffset);

        if (snapCamera || !initializedCam || isDragging) {
          camera.position.copy(desiredCamPos);
          currentLookAt.copy(desiredLookAt);
          initializedCam = true;
        } else {
          const camDt = cameraLook.recentering ? lookDt : dt;
          const alpha = 1 - Math.exp(-8 * camDt);
          camera.position.lerp(desiredCamPos, alpha);
          currentLookAt.lerp(desiredLookAt, alpha);
        }
        camera.up.set(0, 1, 0);
        camera.lookAt(currentLookAt);
      }

      if (Math.abs(camera.fov - desiredFov) > 0.05) {
        camera.fov = desiredFov;
        camera.updateProjectionMatrix();
      }

      renderer.render(scene, camera);
    },

    resetCameraLook(immediate = true): void {
      recenterFreeLook(cameraLook, immediate);
    },

    resize(width: number, height: number): void {
      camera.aspect = width / Math.max(1, height);
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
    },

    dispose(): void {
      listeners.abort();
      canvas.classList.remove('can-look', 'looking');
      renderer.dispose();
    },
  };
}
