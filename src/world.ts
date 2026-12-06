import * as THREE from 'three';
import { getAircraftDef, type AircraftId } from './aircraft';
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

interface AircraftVisual {
  root: THREE.Group;
  cabinHideable: THREE.Object3D[];
  landingLight: THREE.SpotLight;
  updateVisuals(state: FlightState, input: ControlInput | undefined, dt: number, elapsed: number): void;
}

function createExtrudedHorizontal(points: readonly (readonly [number, number])[], thickness: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], -points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], -points[i][1]);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -thickness / 2, 0);
  return geo;
}

function createExtrudedVertical(points: readonly (readonly [number, number])[], thickness: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], points[i][1]);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geo.rotateY(-Math.PI / 2);
  geo.translate(thickness / 2, 0, 0);
  return geo;
}

function createPropModel(): AircraftVisual {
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
    cabinHideable,
    landingLight,
    updateVisuals(state, input, dt): void {
      const propRps = state.crashed ? 0 : 4 + state.throttle * 34;
      propeller.rotation.z += propRps * Math.PI * 2 * dt;

      const pitchDefl = input?.pitch ?? 0;
      const rollDefl = input?.roll ?? 0;
      const yawDefl = input?.yaw ?? 0;
      leftFlap.rotation.x = state.flaps * 0.55;
      rightFlap.rotation.x = state.flaps * 0.55;
      leftAileron.rotation.x = rollDefl * 0.42;
      rightAileron.rotation.x = -rollDefl * 0.42;
      elevator.rotation.x = -pitchDefl * 0.42;
      rudder.rotation.y = yawDefl * 0.4;
    },
  };
}

function createJetModel(): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const jetGearHeight = getAircraftDef('jet').gearHeight;

  const bodyLight = new THREE.MeshLambertMaterial({ color: 0x94a3b8 });
  const bodyMid = new THREE.MeshLambertMaterial({ color: 0x64748b });
  const radomeMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
  const darkMetal = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const accentMat = new THREE.MeshLambertMaterial({ color: 0xf59e0b });
  const brakeInnerMat = new THREE.MeshLambertMaterial({ color: 0xdc2626 });
  const missileMat = new THREE.MeshLambertMaterial({ color: 0xe2e8f0 });
  const canopyMat = new THREE.MeshPhongMaterial({
    color: 0x3b6380,
    emissive: 0x162436,
    shininess: 110,
    transparent: true,
    opacity: 0.74,
  });
  const hudGlassMat = new THREE.MeshBasicMaterial({
    color: 0x4ade80,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // Sleek needle radome nose + pitot boom (visible ahead of cockpit)
  const nose = addMesh(root, new THREE.ConeGeometry(0.56, 2.55, 12), radomeMat, 0, -0.05, -6.18);
  nose.rotation.x = -Math.PI / 2;
  const pitot = addMesh(root, new THREE.CylinderGeometry(0.022, 0.032, 0.75, 6), darkMetal, 0, -0.05, -7.75);
  pitot.rotation.x = -Math.PI / 2;

  // Forward fuselage ahead of canopy
  const fwdBody = addMesh(root, new THREE.CylinderGeometry(0.56, 0.72, 2.35, 12), bodyLight, 0, -0.02, -3.73);
  fwdBody.rotation.x = -Math.PI / 2;
  fwdBody.scale.set(1.06, 1, 0.9);

  // Center blended fuselage + aft taper (hidden in cockpit camera)
  const midBody = addMesh(root, new THREE.CylinderGeometry(0.74, 0.78, 5.2, 12), bodyLight, 0, -0.04, 0.05);
  midBody.rotation.x = -Math.PI / 2;
  midBody.scale.set(1.18, 1, 0.86);
  cabinHideable.push(midBody);

  const aftBody = addMesh(root, new THREE.CylinderGeometry(0.78, 0.56, 2.15, 12), bodyMid, 0, -0.02, 3.72);
  aftBody.rotation.x = -Math.PI / 2;
  aftBody.scale.set(1.12, 1, 0.88);
  cabinHideable.push(aftBody);

  // Dorsal spine behind canopy
  const spine = addBox(root, 0.48, 0.34, 5.4, bodyMid, 0, 0.5, 1.35);
  cabinHideable.push(spine);

  // Ventral chin air intake
  addBox(root, 0.92, 0.44, 3.8, bodyLight, 0, -0.58, -1.65);
  addBox(root, 0.84, 0.34, 0.14, darkMetal, 0, -0.58, -3.56);
  addBox(root, 0.96, 0.08, 0.55, bodyMid, 0, -0.35, -3.55);

  // Frameless bubble canopy, cockpit coaming, HUD glass & headrest
  const canopy = addMesh(root, new THREE.SphereGeometry(0.6, 14, 10), canopyMat, 0, 0.5, -2.55);
  canopy.scale.set(0.92, 0.78, 2.85);
  cabinHideable.push(canopy);
  cabinHideable.push(addBox(root, 0.32, 0.44, 0.18, darkMetal, 0, 0.54, -2.0));

  addBox(root, 0.78, 0.16, 0.65, darkMetal, 0, 0.34, -3.88);
  const hudCombiner = addMesh(root, new THREE.PlaneGeometry(0.3, 0.24), hudGlassMat, 0, 0.58, -3.72);
  hudCombiner.rotation.x = -0.35;

  // Swept delta main wings + LERX strakes
  const wingGeo = createExtrudedHorizontal(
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
  addMesh(root, wingGeo, bodyLight, 0, 0.02, 0);

  // Squadron tactical amber accent markings on wings
  addBox(root, 0.55, 0.13, 0.78, accentMat, -4.45, 0.02, 1.48);
  addBox(root, 0.55, 0.13, 0.78, accentMat, 4.45, 0.02, 1.48);

  // Animated trailing-edge flaps and flaperons/ailerons
  function createWingHinge(width: number, chord: number, x: number, mat: THREE.Material): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.02, 1.95);
    addBox(pivot, width, 0.08, chord, mat, 0, 0, chord / 2);
    root.add(pivot);
    return pivot;
  }

  const leftFlap = createWingHinge(1.38, 0.42, -1.82, bodyMid);
  const rightFlap = createWingHinge(1.38, 0.42, 1.82, bodyMid);
  const leftAileron = createWingHinge(1.98, 0.36, -3.65, bodyLight);
  const rightAileron = createWingHinge(1.98, 0.36, 3.65, bodyLight);

  // Wingtip rails, AIM-9 Sidewinder missiles, and navigation lights
  const missileBodyGeo = new THREE.CylinderGeometry(0.065, 0.065, 2.35, 8);
  missileBodyGeo.rotateX(-Math.PI / 2);
  const missileNoseGeo = new THREE.ConeGeometry(0.065, 0.28, 8);
  missileNoseGeo.rotateX(-Math.PI / 2);
  const navGeo = new THREE.SphereGeometry(0.08, 8, 8);

  for (const side of [-1, 1] as const) {
    addBox(root, 0.08, 0.12, 1.85, darkMetal, side * 4.98, 0.02, 1.38);
    addMesh(root, missileBodyGeo, missileMat, side * 5.08, 0.02, 1.15);
    addMesh(root, missileNoseGeo, darkMetal, side * 5.08, 0.02, -0.16);
    addBox(root, 0.28, 0.025, 0.24, darkMetal, side * 5.08, 0.02, 2.1);
    addBox(root, 0.025, 0.28, 0.24, darkMetal, side * 5.08, 0.02, 2.1);
    addMesh(
      root,
      navGeo,
      new THREE.MeshBasicMaterial({ color: side < 0 ? 0xef4444 : 0x22c55e }),
      side * 5.08,
      0.11,
      0.85,
    );
  }

  // All-moving swept horizontal stabilators
  const elevator = new THREE.Group();
  elevator.position.set(0, -0.04, 3.85);
  const leftStabGeo = createExtrudedHorizontal(
    [
      [-0.72, -0.58],
      [-2.85, 0.58],
      [-2.85, 1.24],
      [-0.72, 0.92],
    ],
    0.09,
  );
  const rightStabGeo = createExtrudedHorizontal(
    [
      [0.72, -0.58],
      [0.72, 0.92],
      [2.85, 1.24],
      [2.85, 0.58],
    ],
    0.09,
  );
  addMesh(elevator, leftStabGeo, bodyMid, 0, 0, 0);
  addMesh(elevator, rightStabGeo, bodyMid, 0, 0, 0);
  root.add(elevator);

  // Tall swept vertical tail fin + squadron cap stripe + animated rudder
  const vTailGeo = createExtrudedVertical(
    [
      [1.45, 0.52],
      [3.78, 3.25],
      [4.55, 3.25],
      [4.55, 0.45],
    ],
    0.13,
  );
  addMesh(root, vTailGeo, bodyMid, 0, 0, 0);
  const tailCapGeo = createExtrudedVertical(
    [
      [3.52, 2.95],
      [3.78, 3.25],
      [4.55, 3.25],
      [4.55, 2.95],
    ],
    0.145,
  );
  addMesh(root, tailCapGeo, accentMat, 0, 0, 0);

  const rudder = new THREE.Group();
  rudder.position.set(0, 0, 4.55);
  const rudderGeo = createExtrudedVertical(
    [
      [0, 0.58],
      [0, 3.12],
      [0.52, 3.0],
      [0.58, 0.64],
    ],
    0.09,
  );
  addMesh(rudder, rudderGeo, bodyLight, 0, 0, 0);
  root.add(rudder);

  // Twin ventral strakes under aft fuselage
  for (const side of [-1, 1] as const) {
    const strake = addBox(root, 0.06, 0.48, 1.65, bodyMid, side * 0.44, -0.56, 3.55);
    strake.rotation.z = side * 0.42;
  }

  // Split rear fuselage speedbrakes / airbrakes
  function createAirbrake(side: -1 | 1): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.62, 0.02, 3.92);
    addBox(pivot, 0.07, 0.34, 0.88, bodyMid, 0, 0, 0.44);
    addBox(pivot, 0.02, 0.28, 0.78, brakeInnerMat, -side * 0.035, 0, 0.44);
    root.add(pivot);
    return pivot;
  }
  const leftAirbrake = createAirbrake(-1);
  const rightAirbrake = createAirbrake(1);

  // Exhaust nozzle + glowing inner turbine + dynamic afterburner plume & shock diamonds
  const nozzle = addMesh(root, new THREE.CylinderGeometry(0.56, 0.45, 0.95, 12), darkMetal, 0, -0.02, 5.12);
  nozzle.rotation.x = -Math.PI / 2;

  const nozzleGlowMat = new THREE.MeshBasicMaterial({ color: 0x1e293b });
  addMesh(root, new THREE.CircleGeometry(0.4, 12), nozzleGlowMat, 0, -0.02, 5.61);

  const abOuterMat = new THREE.MeshBasicMaterial({
    color: 0xff6b1a,
    transparent: true,
    opacity: 0.78,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const abInnerMat = new THREE.MeshBasicMaterial({
    color: 0xbae6fd,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const afterburnerGroup = new THREE.Group();
  afterburnerGroup.position.set(0, -0.02, 5.56);
  afterburnerGroup.visible = false;

  const outerFlameGeo = new THREE.ConeGeometry(0.41, 4.9, 12);
  outerFlameGeo.rotateX(Math.PI / 2);
  outerFlameGeo.translate(0, 0, 2.45);
  addMesh(afterburnerGroup, outerFlameGeo, abOuterMat, 0, 0, 0);

  const innerFlameGeo = new THREE.ConeGeometry(0.24, 3.1, 10);
  innerFlameGeo.rotateX(Math.PI / 2);
  innerFlameGeo.translate(0, 0, 1.55);
  addMesh(afterburnerGroup, innerFlameGeo, abInnerMat, 0, 0, 0);

  const diamondGeo = new THREE.IcosahedronGeometry(0.16, 0);
  for (const [zPos, s] of [
    [0.85, 1.0],
    [1.75, 0.84],
    [2.65, 0.65],
  ] as const) {
    const diamond = addMesh(afterburnerGroup, diamondGeo, abInnerMat, 0, 0, zPos);
    diamond.scale.set(s, s, s * 1.9);
  }
  root.add(afterburnerGroup);

  const afterburnerLight = new THREE.PointLight(0xff7a1a, 0, 42, 1.4);
  afterburnerLight.position.set(0, 0.1, 7.2);
  root.add(afterburnerLight);

  // High-G wingtip condensation trails
  const vaporMat = new THREE.MeshBasicMaterial({
    color: 0xf8fafc,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const vaporGeo = new THREE.ConeGeometry(0.11, 5.8, 6);
  vaporGeo.rotateX(Math.PI / 2);
  vaporGeo.translate(0, 0, 2.9);
  const leftVapor = addMesh(root, vaporGeo, vaporMat, -5.08, 0.02, 2.35);
  const rightVapor = addMesh(root, vaporGeo, vaporMat, 5.08, 0.02, 2.35);
  leftVapor.visible = false;
  rightVapor.visible = false;

  // Retractable tricycle landing gear (touches y = -jetGearHeight = -1.55)
  const landingGear = new THREE.Group();
  const noseStrut = new THREE.CylinderGeometry(0.045, 0.045, 0.96, 8);
  const noseWheel = new THREE.CylinderGeometry(0.23, 0.23, 0.14, 10);
  noseWheel.rotateZ(Math.PI / 2);
  addMesh(landingGear, noseStrut, darkMetal, 0, -0.84, -3.25);
  addMesh(landingGear, noseWheel, darkMetal, 0, -jetGearHeight + 0.23, -3.25);

  const mainStrut = new THREE.CylinderGeometry(0.055, 0.055, 1.15, 8);
  const mainWheel = new THREE.CylinderGeometry(0.28, 0.28, 0.18, 10);
  mainWheel.rotateZ(Math.PI / 2);
  for (const side of [-1, 1] as const) {
    const strut = addMesh(landingGear, mainStrut, darkMetal, side * 1.12, -0.82, 0.85);
    strut.rotation.z = side * 0.34;
    addMesh(landingGear, mainWheel, darkMetal, side * 1.32, -jetGearHeight + 0.28, 0.85);
  }
  root.add(landingGear);

  const landingLight = new THREE.SpotLight(0xfffbeb, 0, 300, Math.PI / 7, 0.45, 1.1);
  landingLight.position.set(0, -0.72, -3.55);
  const target = new THREE.Object3D();
  target.position.set(0, -3.4, -46);
  root.add(target);
  landingLight.target = target;
  root.add(landingLight);

  let gearDeploy = 1;
  let airbrakeDeploy = 0;

  return {
    root,
    cabinHideable,
    landingLight,
    updateVisuals(state, input, dt, elapsed): void {
      const pitchDefl = input?.pitch ?? 0;
      const rollDefl = input?.roll ?? 0;
      const yawDefl = input?.yaw ?? 0;

      leftFlap.rotation.x = state.flaps * 0.5;
      rightFlap.rotation.x = state.flaps * 0.5;
      leftAileron.rotation.x = rollDefl * 0.4;
      rightAileron.rotation.x = -rollDefl * 0.4;
      elevator.rotation.x = -pitchDefl * 0.34;
      rudder.rotation.y = yawDefl * 0.38;

      // Smooth split speedbrake animation
      const abBrakeTarget = state.airbrake ? 1 : 0;
      const stepDt = dt > 0 ? dt : 1 / 60;
      airbrakeDeploy += (abBrakeTarget - airbrakeDeploy) * (1 - Math.exp(-10 * stepDt));
      leftAirbrake.rotation.y = -airbrakeDeploy * 0.65;
      rightAirbrake.rotation.y = airbrakeDeploy * 0.65;

      // Auto-retract landing gear cleanly once climbing away from runway
      const wantGear = state.onGround || state.aglFeet < 75 || state.flaps > 0.25;
      gearDeploy += ((wantGear ? 1 : 0) - gearDeploy) * (1 - Math.exp(-4.5 * stepDt));
      landingGear.visible = gearDeploy > 0.03;
      landingGear.scale.set(1, Math.max(0.05, gearDeploy), 1);

      // Nozzle glow & afterburner plume
      if (state.afterburner && !state.crashed) {
        const abFrac = clamp((state.throttle - 0.8) / 0.2, 0.15, 1);
        const flicker = 0.9 + 0.16 * Math.sin(elapsed * 73) * Math.cos(elapsed * 119);
        afterburnerGroup.visible = true;
        afterburnerGroup.scale.set(
          0.88 + 0.16 * abFrac,
          0.88 + 0.16 * abFrac,
          (0.65 + 0.65 * abFrac) * flicker,
        );
        nozzleGlowMat.color.setHex(0xe0f2fe);
        afterburnerLight.intensity = (6 + 8 * abFrac) * flicker;
      } else {
        afterburnerGroup.visible = false;
        afterburnerLight.intensity = 0;
        if (state.crashed || state.throttle < 0.05) {
          nozzleGlowMat.color.setHex(0x1e293b);
        } else if (state.throttle < 0.45) {
          nozzleGlowMat.color.setHex(0x7c2d12);
        } else {
          nozzleGlowMat.color.setHex(0xf97316);
        }
      }

      // High-G wingtip condensation trails
      const vaporIntensity =
        !state.onGround && !state.crashed && state.airspeedKnots > 170
          ? clamp((Math.abs(state.gForce) - 3.6) / 3.8, 0, 0.52)
          : 0;
      vaporMat.opacity = vaporIntensity;
      const showVapor = vaporIntensity > 0.02;
      leftVapor.visible = showVapor;
      rightVapor.visible = showVapor;
      if (showVapor) {
        const lenScale = 0.6 + vaporIntensity * 1.4;
        leftVapor.scale.set(1, 1, lenScale);
        rightVapor.scale.set(1, 1, lenScale);
      }
    },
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

  const aircraftModels: Record<AircraftId, AircraftVisual> = {
    prop: createPropModel(),
    jet: createJetModel(),
  };
  aircraftModels.jet.root.visible = false;
  scene.add(aircraftModels.prop.root, aircraftModels.jet.root);

  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.35 });
  const shadowDisc = new THREE.Mesh(new THREE.CircleGeometry(1, 16), shadowMat);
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
  let activeAircraftId: AircraftId = 'prop';
  let activeCamMode: CameraMode = 'chase';
  let activePointerId: number | null = null;
  let isDragging = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let elapsedVisualTime = 0;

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
    aircraftModels.prop.landingLight.intensity = p.landingLight;
    aircraftModels.jet.landingLight.intensity = p.landingLight;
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

  function updatePapiLights(state: FlightState, gearHeight: number): void {
    for (const av of airfieldVisuals) {
      const af = av.def;
      const { along } = getLocalRunwayCoords(state.position.x, state.position.z, af);
      const heightAbove = Math.max(0, state.position.y - gearHeight - af.elevation);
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
      const acDef = getAircraftDef(state.aircraftId);

      if (state.aircraftId !== activeAircraftId) {
        aircraftModels[activeAircraftId].root.visible = false;
        activeAircraftId = state.aircraftId;
        aircraftModels[activeAircraftId].root.visible = true;
      }
      const activeVisual = aircraftModels[activeAircraftId];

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

      elapsedVisualTime += dt;

      terrain.recenterIfNeeded(state.position.x, state.position.z);
      ocean.position.set(state.position.x, 0, state.position.z);
      for (const c of clouds.clusters) {
        c.position.x = wrapCoord(c.position.x, state.position.x, 3800);
        c.position.z = wrapCoord(c.position.z, state.position.z, 3800);
      }

      updatePapiLights(state, acDef.gearHeight);

      activeVisual.root.position.copy(state.position);
      activeVisual.root.quaternion.copy(state.quaternion);
      activeVisual.updateVisuals(state, input, dt, elapsedVisualTime);

      const groundY = Math.max(0, getTerrainHeight(state.position.x, state.position.z));
      const aglMeters = Math.max(0, state.position.y - acDef.gearHeight - groundY);
      shadowDisc.position.set(state.position.x, groundY + 0.08, state.position.z);
      const shadowScale = Math.max(0.4, 1 - aglMeters / 120);
      shadowDisc.scale.setScalar(acDef.shadowRadius * shadowScale);
      shadowMat.opacity = Math.max(0.05, 0.38 * shadowScale);

      const lookDt = dt > 0 ? dt : 1 / 60;
      stepCameraLook(cameraLook, lookDt);

      const inCockpit = cameraMode === 'cockpit';
      for (const obj of activeVisual.cabinHideable) {
        obj.visible = !inCockpit;
      }

      const speedFovBoost =
        acDef.afterburnerThrust > 0
          ? clamp((state.airspeedKnots - 220) / 500, 0, 1) * 9 + (state.afterburner ? 3 : 0)
          : 0;
      let desiredFov = baseFov + speedFovBoost;

      if (inCockpit) {
        const pitch = acDef.cockpitBasePitch + cameraLook.pitch;
        const cosP = Math.cos(pitch);
        const dirX = cosP * Math.sin(cameraLook.yaw);
        const dirY = Math.sin(pitch);
        const dirZ = -cosP * Math.cos(cameraLook.yaw);
        const [eyeX, eyeY, eyeZ] = acDef.cockpitEye;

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
        const r = acDef.chaseDist * cameraLook.chaseZoom;
        const elev = clamp(acDef.chaseElev - cameraLook.pitch, CHASE_MIN_ELEV, CHASE_MAX_ELEV);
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

      if (snapCamera) {
        if (Math.abs(camera.fov - desiredFov) > 0.05) {
          camera.fov = desiredFov;
          camera.updateProjectionMatrix();
        }
      } else {
        const fovAlpha = 1 - Math.exp(-6 * lookDt);
        const nextFov = camera.fov + (desiredFov - camera.fov) * fovAlpha;
        if (Math.abs(camera.fov - nextFov) > 0.02) {
          camera.fov = nextFov;
          camera.updateProjectionMatrix();
        }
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
