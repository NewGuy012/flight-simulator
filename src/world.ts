import * as THREE from 'three';
import { GEAR_HEIGHT, type FlightState } from './physics';
import { getTerrainHeight, RUNWAY, WORLD_SIZE } from './terrain';

export type CameraMode = 'chase' | 'cockpit';

export interface WorldView {
  update(state: FlightState, cameraMode: CameraMode, dt: number, snapCamera?: boolean): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

function createTerrainMesh(): THREE.Mesh {
  const segs = 140;
  const geom = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, segs, segs);
  geom.rotateX(-Math.PI / 2);

  const pos = geom.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const color = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = getTerrainHeight(x, z);
    pos.setY(i, y);

    if (y < 1.5) {
      color.setHex(0xcab88c); // coastal sand
    } else if (y < 24) {
      color.setHex(0x4b7740); // valley grass
    } else if (y < 95) {
      color.setHex(0x365b36); // hillside forest
    } else if (y < 175) {
      color.setHex(0x6d7076); // alpine rock
    } else {
      color.setHex(0xeef4f8); // snowcap
    }

    // Subtle elevation shading variation
    const shade = 0.92 + 0.08 * Math.sin(x * 0.03 + z * 0.025);
    colors[i * 3] = color.r * shade;
    colors[i * 3 + 1] = color.g * shade;
    colors[i * 3 + 2] = color.b * shade;
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeVertexNormals();

  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  });
  return new THREE.Mesh(geom, mat);
}

function createAirfieldGroup(): THREE.Group {
  const group = new THREE.Group();
  const baseY = RUNWAY.elevation;

  // Tarmac surface
  const tarmac = new THREE.Mesh(
    new THREE.BoxGeometry(RUNWAY.width, 0.08, RUNWAY.length),
    new THREE.MeshLambertMaterial({ color: 0x262a30 }),
  );
  tarmac.position.set(0, baseY + 0.02, 0);
  group.add(tarmac);

  // Dashed runway centerline & threshold markings
  const stripeMat = new THREE.MeshBasicMaterial({ color: 0xf1f5f9 });
  const dashGeo = new THREE.PlaneGeometry(0.9, 18);
  dashGeo.rotateX(-Math.PI / 2);

  for (let z = -RUNWAY.length / 2 + 55; z <= RUNWAY.length / 2 - 55; z += 38) {
    const dash = new THREE.Mesh(dashGeo, stripeMat);
    dash.position.set(0, baseY + 0.07, z);
    group.add(dash);
  }

  // Threshold piano keys on both ends
  const keyGeo = new THREE.PlaneGeometry(1.6, 22);
  keyGeo.rotateX(-Math.PI / 2);
  for (const endZ of [-RUNWAY.length / 2 + 24, RUNWAY.length / 2 - 24]) {
    for (let x = -12; x <= 12; x += 4) {
      if (Math.abs(x) < 1) continue;
      const key = new THREE.Mesh(keyGeo, stripeMat);
      key.position.set(x, baseY + 0.07, endZ);
      group.add(key);
    }
  }

  // Runway edge & threshold lights (green at South RWY 36 entry, red at North far end)
  const edgeGeo = new THREE.BoxGeometry(0.6, 0.45, 0.6);
  const whiteLight = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
  const greenLight = new THREE.MeshBasicMaterial({ color: 0x22c55e });
  const redLight = new THREE.MeshBasicMaterial({ color: 0xef4444 });

  for (let z = -RUNWAY.length / 2; z <= RUNWAY.length / 2; z += 80) {
    for (const side of [-1, 1]) {
      const marker = new THREE.Mesh(edgeGeo, whiteLight);
      marker.position.set(side * (RUNWAY.width / 2 + 1), baseY + 0.25, z);
      group.add(marker);
    }
  }
  for (let x = -RUNWAY.width / 2; x <= RUNWAY.width / 2; x += 6) {
    const southBeacon = new THREE.Mesh(edgeGeo, greenLight);
    southBeacon.position.set(x, baseY + 0.3, RUNWAY.length / 2 + 1);
    group.add(southBeacon);

    const northBeacon = new THREE.Mesh(edgeGeo, redLight);
    northBeacon.position.set(x, baseY + 0.3, -RUNWAY.length / 2 - 1);
    group.add(northBeacon);
  }

  // Control tower & hangar on the east apron for ground speed reference
  const towerMat = new THREE.MeshLambertMaterial({ color: 0xd8dee9 });
  const glassMat = new THREE.MeshLambertMaterial({ color: 0x1e3a5f });
  const hangarMat = new THREE.MeshLambertMaterial({ color: 0x64748b });

  const towerShaft = new THREE.Mesh(new THREE.BoxGeometry(6, 22, 6), towerMat);
  towerShaft.position.set(62, baseY + 11, 160);
  group.add(towerShaft);

  const towerCab = new THREE.Mesh(new THREE.CylinderGeometry(5.5, 4.5, 4.5, 8), glassMat);
  towerCab.position.set(62, baseY + 24, 160);
  group.add(towerCab);

  const hangar = new THREE.Mesh(new THREE.BoxGeometry(28, 10, 34), hangarMat);
  hangar.position.set(68, baseY + 5, 220);
  group.add(hangar);

  return group;
}

function createClouds(): THREE.Group {
  const clouds = new THREE.Group();
  const puffGeo = new THREE.IcosahedronGeometry(1, 1);
  const puffMat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.84,
    flatShading: true,
  });

  // Deterministic pseudo-random scatter
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 36; i++) {
    const cluster = new THREE.Group();
    const puffs = 3 + Math.floor(rand() * 3);
    for (let p = 0; p < puffs; p++) {
      const puff = new THREE.Mesh(puffGeo, puffMat);
      const sx = 24 + rand() * 30;
      const sy = 10 + rand() * 10;
      const sz = 20 + rand() * 26;
      puff.scale.set(sx, sy, sz);
      puff.position.set((rand() - 0.5) * 45, (rand() - 0.5) * 8, (rand() - 0.5) * 35);
      cluster.add(puff);
    }
    cluster.position.set(
      (rand() - 0.5) * 3400,
      270 + rand() * 210,
      (rand() - 0.5) * 3400,
    );
    clouds.add(cluster);
  }

  return clouds;
}

function createAircraftModel(): {
  root: THREE.Group;
  propeller: THREE.Group;
  cabinHideable: THREE.Object3D[];
} {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];

  const white = new THREE.MeshLambertMaterial({ color: 0xf8fafc });
  const accent = new THREE.MeshLambertMaterial({ color: 0xdc2626 });
  const dark = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const glass = new THREE.MeshLambertMaterial({ color: 0x334155, transparent: true, opacity: 0.72 });

  // Nose cowling (visible in both chase and cockpit view)
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.78, 1.4), white);
  nose.position.set(0, -0.04, -1.75);
  root.add(nose);

  const stripeNose = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.14, 1.42), accent);
  stripeNose.position.set(0, -0.08, -1.75);
  root.add(stripeNose);

  // Cabin & aft fuselage (hidden in cockpit mode to avoid camera clipping)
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
  const wing = new THREE.Mesh(new THREE.BoxGeometry(10.4, 0.14, 1.45), white);
  wing.position.set(0, 0.68, -0.2);
  root.add(wing);

  const wingStripe = new THREE.Mesh(new THREE.BoxGeometry(10.42, 0.15, 0.22), accent);
  wingStripe.position.set(0, 0.68, -0.75);
  root.add(wingStripe);

  // Wingtip nav lights
  const navGeo = new THREE.SphereGeometry(0.08, 8, 8);
  const leftNav = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({ color: 0xef4444 }));
  leftNav.position.set(-5.2, 0.68, -0.4);
  root.add(leftNav);
  const rightNav = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({ color: 0x22c55e }));
  rightNav.position.set(5.2, 0.68, -0.4);
  root.add(rightNav);

  // Empennage (vertical + horizontal stabilizer)
  const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.25, 0.95), accent);
  vTail.position.set(0, 0.68, 2.85);
  root.add(vTail);

  const hTail = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.1, 0.78), white);
  hTail.position.set(0, 0.16, 2.9);
  root.add(hTail);

  // Tricycle landing gear reaching down to y = -GEAR_HEIGHT (-1.35)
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

  // Spinner & spinning propeller
  const propeller = new THREE.Group();
  propeller.position.set(0, -0.02, -2.52);

  const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.34, 10), accent);
  spinner.rotation.x = -Math.PI / 2;
  propeller.add(spinner);

  const blade = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.11, 0.04), dark);
  blade.position.z = 0.02;
  propeller.add(blade);

  root.add(propeller);

  return { root, propeller, cabinHideable };
}

export function createWorld(canvas: HTMLCanvasElement): WorldView {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);

  const scene = new THREE.Scene();
  const skyColor = new THREE.Color(0x8bc8eb);
  scene.background = skyColor;
  scene.fog = new THREE.FogExp2(0x8bc8eb, 0.00038);

  const camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.15, 5500);

  // Lighting
  const hemi = new THREE.HemisphereLight(0xdff2ff, 0x475e3c, 0.9);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff5e4, 1.35);
  sun.position.set(600, 950, 420);
  scene.add(sun);

  // Terrain, ocean, airfield & clouds
  scene.add(createTerrainMesh());

  const ocean = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD_SIZE * 2.5, WORLD_SIZE * 2.5),
    new THREE.MeshPhongMaterial({ color: 0x1c628f, shininess: 50, transparent: true, opacity: 0.9 }),
  );
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.y = 0;
  scene.add(ocean);

  scene.add(createAirfieldGroup());
  scene.add(createClouds());

  // Aircraft & ground shadow disc
  const aircraft = createAircraftModel();
  scene.add(aircraft.root);

  const shadowDisc = new THREE.Mesh(
    new THREE.CircleGeometry(3.8, 16),
    new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.35 }),
  );
  shadowDisc.rotation.x = -Math.PI / 2;
  scene.add(shadowDisc);

  // Scratch vectors for camera smoothing
  const desiredCamPos = new THREE.Vector3();
  const desiredLookAt = new THREE.Vector3();
  const currentLookAt = new THREE.Vector3();
  const chaseOffset = new THREE.Vector3();
  const lookOffset = new THREE.Vector3();
  const upVec = new THREE.Vector3();
  let initializedCam = false;

  return {
    update(state: FlightState, cameraMode: CameraMode, dt: number, snapCamera = false): void {
      aircraft.root.position.copy(state.position);
      aircraft.root.quaternion.copy(state.quaternion);

      // Spin propeller proportional to throttle (idle spin when throttle is 0)
      const propRps = state.crashed ? 0 : 4 + state.throttle * 34;
      aircraft.propeller.rotation.z += propRps * Math.PI * 2 * dt;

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

      if (inCockpit) {
        desiredCamPos.set(0, 0.42, -0.75).applyQuaternion(state.quaternion).add(state.position);
        desiredLookAt.set(0, 0.28, -22).applyQuaternion(state.quaternion).add(state.position);
        upVec.set(0, 1, 0).applyQuaternion(state.quaternion);

        camera.position.copy(desiredCamPos);
        camera.up.copy(upVec);
        camera.lookAt(desiredLookAt);
        currentLookAt.copy(desiredLookAt);
      } else {
        chaseOffset.set(0, 3.1, 11.2).applyQuaternion(state.quaternion);
        desiredCamPos.copy(state.position).add(chaseOffset);
        // Prevent camera clipping below ground during steep climbs or ground roll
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
