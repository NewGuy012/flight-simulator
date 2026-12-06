import * as THREE from 'three';
import { GEAR_HEIGHT, type ControlInput, type FlightState } from './physics';
import {
  AIRFIELDS,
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
  targetAirfield?: AirfieldDef;
  snapCamera?: boolean;
}

export interface WorldView {
  update(state: FlightState, cameraMode: CameraMode, dt: number, opts?: boolean | WorldUpdateOptions): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

const TERRAIN_SEGS = 120;
const TERRAIN_CELL = WORLD_SIZE / TERRAIN_SEGS;
const PAPI_THRESHOLDS = [2.5, 2.83, 3.17, 3.5] as const;

interface AirfieldVisual {
  def: AirfieldDef;
  papiMats: THREE.MeshBasicMaterial[];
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

function setElevationColor(y: number, x: number, z: number, color: THREE.Color): void {
  if (y < 1.5) color.setHex(0xcab88c);
  else if (y < 24) color.setHex(0x4b7740);
  else if (y < 95) color.setHex(0x365b36);
  else if (y < 175) color.setHex(0x6d7076);
  else color.setHex(0xeef4f8);

  const shade = 0.92 + 0.08 * Math.sin(x * 0.03 + z * 0.025);
  color.multiplyScalar(shade);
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
  let anchorX = NaN;
  let anchorZ = NaN;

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
      if (Number.isNaN(anchorX) || Math.abs(x - anchorX) >= TERRAIN_CELL || Math.abs(z - anchorZ) >= TERRAIN_CELL) {
        const snapX = Math.round(x / TERRAIN_CELL) * TERRAIN_CELL;
        const snapZ = Math.round(z / TERRAIN_CELL) * TERRAIN_CELL;
        rebuildAt(snapX, snapZ);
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

      let clearOfAirfields = true;
      for (const af of AIRFIELDS) {
        const { lateral, along } = getLocalRunwayCoords(x, z, af);
        if (Math.abs(lateral) < af.width + 32 && Math.abs(along) < af.length / 2 + 110) {
          clearOfAirfields = false;
          break;
        }
        if (af.hasTower && x > 40 && x < 105 && z > 120 && z < 260) {
          clearOfAirfields = false;
          break;
        }
      }
      if (!clearOfAirfields) continue;

      candidates.push({ x, y, z, scale: 0.75 + rand() * 0.75 });
      placed++;
    }
  }

  const trunkGeo = new THREE.CylinderGeometry(0.32, 0.52, 3.2, 5);
  const crownGeo = new THREE.ConeGeometry(2.5, 8.6, 6);
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshLambertMaterial({ color: 0x5c3a21 }), candidates.length);
  const crowns = new THREE.InstancedMesh(
    crownGeo,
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
  group.rotation.y = (-af.headingDeg * Math.PI) / 180;

  const tarmac = new THREE.Mesh(
    new THREE.BoxGeometry(af.width, 0.08, af.length),
    new THREE.MeshLambertMaterial({ color: 0x262a30 }),
  );
  tarmac.position.set(0, 0.02, 0);
  group.add(tarmac);

  const stripeMat = new THREE.MeshBasicMaterial({ color: 0xf1f5f9 });
  const dashGeo = new THREE.PlaneGeometry(0.9, 18);
  dashGeo.rotateX(-Math.PI / 2);

  for (let z = -af.length / 2 + 55; z <= af.length / 2 - 55; z += 38) {
    const dash = new THREE.Mesh(dashGeo, stripeMat);
    dash.position.set(0, 0.07, z);
    group.add(dash);
  }

  const keyGeo = new THREE.PlaneGeometry(1.5, 20);
  keyGeo.rotateX(-Math.PI / 2);
  for (const endZ of [-af.length / 2 + 24, af.length / 2 - 24]) {
    for (let x = -(af.width / 2 - 5); x <= af.width / 2 - 5; x += 4) {
      if (Math.abs(x) < 1) continue;
      const key = new THREE.Mesh(keyGeo, stripeMat);
      key.position.set(x, 0.07, endZ);
      group.add(key);
    }
  }

  const edgeGeo = new THREE.BoxGeometry(0.65, 0.45, 0.65);
  const whiteLight = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
  const greenLight = new THREE.MeshBasicMaterial({ color: 0x22c55e });
  const redLight = new THREE.MeshBasicMaterial({ color: 0xef4444 });

  for (let z = -af.length / 2; z <= af.length / 2; z += 80) {
    for (const side of [-1, 1]) {
      const marker = new THREE.Mesh(edgeGeo, whiteLight);
      marker.position.set(side * (af.width / 2 + 1), 0.25, z);
      group.add(marker);
    }
  }
  for (let x = -af.width / 2; x <= af.width / 2; x += 6) {
    const entryBeacon = new THREE.Mesh(edgeGeo, greenLight);
    entryBeacon.position.set(x, 0.3, af.length / 2 + 1);
    group.add(entryBeacon);

    const endBeacon = new THREE.Mesh(edgeGeo, redLight);
    endBeacon.position.set(x, 0.3, -af.length / 2 - 1);
    group.add(endBeacon);
  }

  // 4 PAPI glideslope approach lights on left side of entry aiming point
  const papiGeo = new THREE.BoxGeometry(1.6, 1.0, 1.4);
  const papiMats: THREE.MeshBasicMaterial[] = [];
  const aimZ = af.length / 2 - 140;
  for (let i = 0; i < 4; i++) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
    const unit = new THREE.Mesh(papiGeo, mat);
    unit.position.set(-(af.width / 2 + 6.5) - i * 3.4, 0.55, aimZ);
    group.add(unit);
    papiMats.push(mat);
  }

  if (af.hasTower) {
    const towerMat = new THREE.MeshLambertMaterial({ color: 0xd8dee9 });
    const glassMat = new THREE.MeshLambertMaterial({ color: 0x1e3a5f });
    const hangarMat = new THREE.MeshLambertMaterial({ color: 0x64748b });

    const towerShaft = new THREE.Mesh(new THREE.BoxGeometry(6, 22, 6), towerMat);
    towerShaft.position.set(62, 11, 160);
    group.add(towerShaft);

    const towerCab = new THREE.Mesh(new THREE.CylinderGeometry(5.5, 4.5, 4.5, 8), glassMat);
    towerCab.position.set(62, 24, 160);
    group.add(towerCab);

    const hangar = new THREE.Mesh(new THREE.BoxGeometry(28, 10, 34), hangarMat);
    hangar.position.set(68, 5, 220);
    group.add(hangar);
  } else {
    // Windsock & small bush shack at Ridge Strip
    const shack = new THREE.Mesh(
      new THREE.BoxGeometry(12, 4.5, 10),
      new THREE.MeshLambertMaterial({ color: 0x94a3b8 }),
    );
    shack.position.set(af.width / 2 + 16, 2.25, 40);
    group.add(shack);
  }

  return { group, visual: { def: af, papiMats } };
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
      const puff = new THREE.Mesh(puffGeo, puffMat);
      puff.scale.set(24 + rand() * 30, 10 + rand() * 10, 20 + rand() * 26);
      puff.position.set((rand() - 0.5) * 45, (rand() - 0.5) * 8, (rand() - 0.5) * 35);
      cluster.add(puff);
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

  // Nose cowling
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.78, 1.4), white);
  nose.position.set(0, -0.04, -1.75);
  root.add(nose);

  const stripeNose = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.14, 1.42), accent);
  stripeNose.position.set(0, -0.08, -1.75);
  root.add(stripeNose);

  // Cabin & tail cone (hidden in cockpit mode)
  const cabinBody = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.96, 2.0), white);
  cabinBody.position.set(0, 0.06, -0.05);
  root.add(cabinBody);
  cabinHideable.push(cabinBody);

  const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.45, 0.9), glass);
  windshield.position.set(0, 0.42, -0.92);
  windshield.rotation.x = -0.38;
  root.add(windshield);
  cabinHideable.push(windshield);

  const tailCone = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.48, 2.4, 8), white);
  tailCone.rotation.x = Math.PI / 2;
  tailCone.position.set(0, 0.04, 2.1);
  root.add(tailCone);
  cabinHideable.push(tailCone);

  // High wing & tips
  const wing = new THREE.Mesh(new THREE.BoxGeometry(10.4, 0.14, 1.35), white);
  wing.position.set(0, 0.68, -0.25);
  root.add(wing);

  const wingStripe = new THREE.Mesh(new THREE.BoxGeometry(10.42, 0.15, 0.22), accent);
  wingStripe.position.set(0, 0.68, -0.78);
  root.add(wingStripe);

  // Hinged flaps (inboard) & ailerons (outboard)
  function createTrailingHinge(width: number, chord: number, x: number, y: number, z: number, mat: THREE.Material): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, z);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(width, 0.08, chord), mat);
    panel.position.set(0, 0, chord / 2);
    pivot.add(panel);
    root.add(pivot);
    return pivot;
  }

  const leftFlap = createTrailingHinge(1.6, 0.34, -1.65, 0.66, 0.42, accent);
  const rightFlap = createTrailingHinge(1.6, 0.34, 1.65, 0.66, 0.42, accent);
  const leftAileron = createTrailingHinge(2.1, 0.3, -3.9, 0.66, 0.42, surfaceMat);
  const rightAileron = createTrailingHinge(2.1, 0.3, 3.9, 0.66, 0.42, surfaceMat);

  // Wingtip nav lights
  const navGeo = new THREE.SphereGeometry(0.08, 8, 8);
  const leftNav = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({ color: 0xef4444 }));
  leftNav.position.set(-5.2, 0.68, -0.4);
  root.add(leftNav);
  const rightNav = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({ color: 0x22c55e }));
  rightNav.position.set(5.2, 0.68, -0.4);
  root.add(rightNav);

  // Empennage & movable elevator + rudder
  const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.25, 0.72), accent);
  vTail.position.set(0, 0.68, 2.75);
  root.add(vTail);

  const rudder = new THREE.Group();
  rudder.position.set(0, 0.68, 3.11);
  const rudderBlade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.18, 0.36), white);
  rudderBlade.position.set(0, 0, 0.18);
  rudder.add(rudderBlade);
  root.add(rudder);

  const hTail = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.1, 0.56), white);
  hTail.position.set(0, 0.16, 2.78);
  root.add(hTail);

  const elevator = createTrailingHinge(3.1, 0.3, 0, 0.16, 3.06, surfaceMat);

  // Tricycle landing gear
  const strutGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.95, 6);
  const wheelGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.14, 10);
  wheelGeo.rotateZ(Math.PI / 2);

  for (const [x, z] of [
    [0, -1.75],
    [-0.95, 0.15],
    [0.95, 0.15],
  ] as const) {
    const strut = new THREE.Mesh(strutGeo, dark);
    strut.position.set(x, -0.75, z);
    root.add(strut);

    const wheel = new THREE.Mesh(wheelGeo, dark);
    wheel.position.set(x, -GEAR_HEIGHT + 0.22, z);
    root.add(wheel);
  }

  // Propeller
  const propeller = new THREE.Group();
  propeller.position.set(0, -0.02, -2.52);

  const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.34, 10), accent);
  spinner.rotation.x = -Math.PI / 2;
  propeller.add(spinner);

  const blade = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.11, 0.04), dark);
  blade.position.z = 0.02;
  propeller.add(blade);

  root.add(propeller);

  // Forward landing light (illuminates tarmac at sunset/night)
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
  const skyColor = new THREE.Color(TIME_PRESETS.day.sky);
  scene.background = skyColor;
  const fog = new THREE.FogExp2(TIME_PRESETS.day.fog, TIME_PRESETS.day.fogDensity);
  scene.fog = fog;

  const baseFov = 65;
  const camera = new THREE.PerspectiveCamera(baseFov, window.innerWidth / window.innerHeight, 0.15, 6000);

  const hemi = new THREE.HemisphereLight(TIME_PRESETS.day.hemiSky, TIME_PRESETS.day.hemiGround, TIME_PRESETS.day.hemiIntensity);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(TIME_PRESETS.day.sunColor, TIME_PRESETS.day.sunIntensity);
  sun.position.set(...TIME_PRESETS.day.sunPos);
  scene.add(sun);

  const terrain = createTerrainUpdater();
  scene.add(terrain.mesh);

  const oceanMat = new THREE.MeshPhongMaterial({
    color: TIME_PRESETS.day.oceanColor,
    shininess: 50,
    transparent: true,
    opacity: 0.9,
  });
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

  const shadowDisc = new THREE.Mesh(
    new THREE.CircleGeometry(3.8, 16),
    new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.35 }),
  );
  shadowDisc.rotation.x = -Math.PI / 2;
  scene.add(shadowDisc);

  const desiredCamPos = new THREE.Vector3();
  const desiredLookAt = new THREE.Vector3();
  const currentLookAt = new THREE.Vector3();
  const chaseOffset = new THREE.Vector3();
  const lookOffset = new THREE.Vector3();
  const upVec = new THREE.Vector3();
  let initializedCam = false;
  let activeTod: TimeOfDay = 'day';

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

  function updatePapiLights(state: FlightState, focusAf: AirfieldDef): void {
    for (const av of airfieldVisuals) {
      const af = av.def;
      if (af.id !== focusAf.id) continue;
      const { lateral, along } = getLocalRunwayCoords(state.position.x, state.position.z, af);
      const aimAlong = -af.length / 2 + 140;
      const distHoriz = Math.max(20, Math.hypot(aimAlong - along, lateral * 0.5));
      const heightAbove = Math.max(0, state.position.y - GEAR_HEIGHT - af.elevation);
      const angleDeg = Math.atan2(heightAbove, distHoriz) * (180 / Math.PI);

      for (let i = 0; i < 4; i++) {
        av.papiMats[i].color.setHex(angleDeg > PAPI_THRESHOLDS[i] ? 0xffffff : 0xef4444);
      }
    }
  }

  return {
    update(
      state: FlightState,
      cameraMode: CameraMode,
      dt: number,
      optsOrSnap?: boolean | WorldUpdateOptions,
    ): void {
      const opts: WorldUpdateOptions =
        typeof optsOrSnap === 'boolean' ? { snapCamera: optsOrSnap } : (optsOrSnap ?? {});
      const snapCamera = opts.snapCamera ?? false;
      const input = opts.input;

      if (opts.timeOfDay) {
        applyTimeOfDay(opts.timeOfDay);
      }

      // Infinite terrain, ocean & cloud wrapping around aircraft
      terrain.recenterIfNeeded(state.position.x, state.position.z);
      ocean.position.set(state.position.x, 0, state.position.z);
      for (const c of clouds.clusters) {
        let dx = c.position.x - state.position.x;
        let dz = c.position.z - state.position.z;
        if (dx > 1900) dx -= 3800;
        else if (dx < -1900) dx += 3800;
        if (dz > 1900) dz -= 3800;
        else if (dz < -1900) dz += 3800;
        c.position.x = state.position.x + dx;
        c.position.z = state.position.z + dz;
      }

      const focusAf = opts.targetAirfield ?? getNearestAirfield(state.position.x, state.position.z);
      updatePapiLights(state, focusAf);

      aircraft.root.position.copy(state.position);
      aircraft.root.quaternion.copy(state.quaternion);

      const propRps = state.crashed ? 0 : 4 + state.throttle * 34;
      aircraft.propeller.rotation.z += propRps * Math.PI * 2 * dt;

      // Animate control surfaces
      const pitchDefl = input?.pitch ?? 0;
      const rollDefl = input?.roll ?? 0;
      const yawDefl = input?.yaw ?? 0;
      aircraft.leftFlap.rotation.x = state.flaps * 0.55;
      aircraft.rightFlap.rotation.x = state.flaps * 0.55;
      aircraft.leftAileron.rotation.x = rollDefl * 0.42;
      aircraft.rightAileron.rotation.x = -rollDefl * 0.42;
      aircraft.elevator.rotation.x = -pitchDefl * 0.42;
      aircraft.rudder.rotation.y = yawDefl * 0.4;

      // Ground shadow disc directly beneath plane
      const groundY = Math.max(0, getTerrainHeight(state.position.x, state.position.z));
      const aglMeters = Math.max(0, state.position.y - GEAR_HEIGHT - groundY);
      shadowDisc.position.set(state.position.x, groundY + 0.08, state.position.z);
      const shadowScale = Math.max(0.4, 1 - aglMeters / 120);
      shadowDisc.scale.setScalar(shadowScale);
      (shadowDisc.material as THREE.MeshBasicMaterial).opacity = Math.max(0.05, 0.38 * shadowScale);

      const inCockpit = cameraMode === 'cockpit';
      for (const obj of aircraft.cabinHideable) {
        obj.visible = !inCockpit;
      }

      let desiredFov = baseFov;
      if (inCockpit) {
        desiredCamPos.set(0, 0.42, -0.75).applyQuaternion(state.quaternion).add(state.position);
        desiredLookAt.set(0, 0.28, -22).applyQuaternion(state.quaternion).add(state.position);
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
        desiredFov = Math.max(32, Math.min(baseFov, 68 - dist * 0.035));
        camera.up.set(0, 1, 0);
        camera.lookAt(state.position);
        currentLookAt.copy(state.position);
      } else {
        chaseOffset.set(0, 3.1, 11.2).applyQuaternion(state.quaternion);
        desiredCamPos.copy(state.position).add(chaseOffset);
        const camTerrainY = Math.max(0, getTerrainHeight(desiredCamPos.x, desiredCamPos.z)) + 1.2;
        if (desiredCamPos.y < camTerrainY) desiredCamPos.y = camTerrainY;

        lookOffset.set(0, 0.6, -12).applyQuaternion(state.quaternion);
        desiredLookAt.copy(state.position).add(lookOffset);
        upVec.set(0, 1, 0);

        if (snapCamera || !initializedCam) {
          camera.position.copy(desiredCamPos);
          currentLookAt.copy(desiredLookAt);
          initializedCam = true;
        } else {
          const alpha = 1 - Math.exp(-8 * dt);
          camera.position.lerp(desiredCamPos, alpha);
          currentLookAt.lerp(desiredLookAt, alpha);
        }
        camera.up.copy(upVec);
        camera.lookAt(currentLookAt);
      }

      if (Math.abs(camera.fov - desiredFov) > 0.05) {
        camera.fov = desiredFov;
        camera.updateProjectionMatrix();
      }

      renderer.render(scene, camera);
    },

    resize(width: number, height: number): void {
      camera.aspect = width / Math.max(1, height);
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
    },

    dispose(): void {
      renderer.dispose();
    },
  };
}
