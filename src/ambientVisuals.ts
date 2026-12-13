import * as THREE from 'three';
import type {
  AirportTrafficAircraft,
  AmbientState,
  BirdEntity,
  GroundVehicle,
  TrafficAircraftBase,
} from './ambient';
import { createExtrudedShape, createNavLightMaterials, disposeObjectTree, setCraftOrientation } from './meshUtils';
import type { ProceduralTextures } from './textures';

interface AmbientVisuals {
  update(ambient: AmbientState, renderLagSec?: number): void;
  dispose(): void;
}

interface TrafficVisualSlot {
  readonly root: THREE.Group;
  readonly props: THREE.Object3D[];
  readonly strobeMesh: THREE.Object3D;
  readonly strobeHalo: THREE.Sprite;
  readonly beaconMat: THREE.MeshBasicMaterial;
  readonly gearGroup?: THREE.Group;
  readonly landingLightMesh?: THREE.Object3D;
  readonly landingHalo?: THREE.Sprite;
}

interface GroundVehicleSlot {
  readonly root: THREE.Group;
  readonly beaconMat: THREE.MeshBasicMaterial;
}

const _fwdZAxis = new THREE.Vector3(0, 0, 1);
const _qBase = new THREE.Quaternion();
const _qFlap = new THREE.Quaternion();

export function createAmbientVisuals(scene: THREE.Scene, textures: ProceduralTextures): AmbientVisuals {
  const root = new THREE.Group();
  scene.add(root);

  const flatBirds: BirdEntity[] = [];
  const MAX_BIRDS = 64;

  const birdBodyGeo = new THREE.ConeGeometry(0.14, 1.05, 6);
  birdBodyGeo.rotateX(-Math.PI / 2);

  const rightWingGeo = createExtrudedShape(
    [
      [0, -0.22],
      [0.48, -0.18],
      [1.02, 0.08],
      [0.92, 0.24],
      [0.44, 0.14],
      [0, 0.18],
    ],
    0.04,
  );
  const leftWingGeo = createExtrudedShape(
    [
      [0, -0.22],
      [-0.48, -0.18],
      [-1.02, 0.08],
      [-0.92, 0.24],
      [-0.44, 0.14],
      [0, 0.18],
    ],
    0.04,
  );

  const birdMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  const birdBodyMesh = new THREE.InstancedMesh(birdBodyGeo, birdMat, MAX_BIRDS);
  const birdLeftWingMesh = new THREE.InstancedMesh(leftWingGeo, birdMat, MAX_BIRDS);
  const birdRightWingMesh = new THREE.InstancedMesh(rightWingGeo, birdMat, MAX_BIRDS);

  for (const im of [birdBodyMesh, birdLeftWingMesh, birdRightWingMesh]) {
    im.frustumCulled = false;
    im.count = 0;
    root.add(im);
  }

  let birdColorsInitialized = false;
  const dummy = new THREE.Object3D();
  const colorTmp = new THREE.Color();

  const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.65 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.15, metalness: 0.5 });
  const vehicleWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.55, metalness: 0.15 });
  const vehicleYellowMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.5, metalness: 0.15 });
  const vehicleBlueMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.5, metalness: 0.2 });
  const { redNavMat, greenNavMat, strobeMat } = createNavLightMaterials(4.2);
  const exhaustMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
  exhaustMat.color.setRGB(2.8, 1.2, 0.28);
  const landingLightMat = new THREE.MeshBasicMaterial({ color: 0xfffbeb });
  landingLightMat.color.setRGB(4.5, 4.3, 3.6);
  const landingHaloMat = new THREE.SpriteMaterial({
    map: textures.glowHalo,
    color: 0xfef3c7,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const navBulbGeo = new THREE.SphereGeometry(0.14, 6, 6);
  const strobeBulbGeo = new THREE.SphereGeometry(0.18, 6, 6);
  const landingBulbGeo = new THREE.SphereGeometry(0.24, 6, 6);
  const strutGeo = new THREE.BoxGeometry(0.14, 1, 0.14);
  const tireGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.22, 8);
  tireGeo.rotateZ(Math.PI / 2);

  const strobeHaloMat = new THREE.SpriteMaterial({
    map: textures.glowHalo,
    color: 0xf8fafc,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const ufoMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
  ufoMat.color.setRGB(3.6, 3.8, 4.2);
  const ufoHaloMat = new THREE.SpriteMaterial({
    map: textures.glowHalo,
    color: 0x67e8f9,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const ufoGeo = new THREE.SphereGeometry(1.5, 12, 8);
  const ufoGroup = new THREE.Group();
  const ufoMesh = new THREE.Mesh(ufoGeo, ufoMat);
  ufoMesh.scale.set(1.0, 1.0, 3.6);
  const ufoHalo = new THREE.Sprite(ufoHaloMat);
  ufoHalo.scale.setScalar(26);
  ufoGroup.add(ufoMesh, ufoHalo);
  ufoGroup.visible = false;
  root.add(ufoGroup);

  const airlinerWingGeo = createExtrudedShape(
    [
      [-1.3, -2.6],
      [-15.8, 6.4],
      [-15.8, 8.1],
      [-1.3, 3.2],
      [1.3, 3.2],
      [15.8, 8.1],
      [15.8, 6.4],
      [1.3, -2.6],
    ],
    0.34,
  );
  const widebodyWingGeo = createExtrudedShape(
    [
      [-2.0, -4.0],
      [-22.0, 9.2],
      [-22.0, 11.4],
      [-2.0, 4.5],
      [2.0, 4.5],
      [22.0, 11.4],
      [22.0, 9.2],
      [2.0, -4.0],
    ],
    0.48,
  );
  const patrolWingGeo = createExtrudedShape(
    [
      [-0.65, -3.5],
      [-5.1, 1.1],
      [-5.1, 2.1],
      [-0.75, 2.3],
      [0.75, 2.3],
      [5.1, 2.1],
      [5.1, 1.1],
      [0.65, -3.5],
    ],
    0.14,
  );

  const trafficSlots = new Map<string, TrafficVisualSlot>();
  const vehicleSlots = new Map<string, GroundVehicleSlot>();

  function addNavAndStrobe(
    group: THREE.Group,
    wingSpanHalf: number,
    wingY: number,
    wingZ: number,
    tailY: number,
    tailZ: number,
    beaconMat: THREE.MeshBasicMaterial,
  ): { strobeMesh: THREE.Object3D; strobeHalo: THREE.Sprite } {
    const port = new THREE.Mesh(navBulbGeo, redNavMat);
    port.position.set(-wingSpanHalf, wingY, wingZ);
    const stbd = new THREE.Mesh(navBulbGeo, greenNavMat);
    stbd.position.set(wingSpanHalf, wingY, wingZ);

    const strobe = new THREE.Mesh(strobeBulbGeo, strobeMat);
    strobe.position.set(0, tailY, tailZ);

    const halo = new THREE.Sprite(strobeHaloMat);
    halo.position.copy(strobe.position);
    halo.scale.setScalar(7.5);

    const beacon = new THREE.Mesh(navBulbGeo, beaconMat);
    beacon.position.set(0, wingY + 0.55, 0.2);

    group.add(port, stbd, strobe, halo, beacon);
    return { strobeMesh: strobe, strobeHalo: halo };
  }

  function addLandingGearAndLight(
    group: THREE.Group,
    gearHeight: number,
    noseZ: number,
    mainX: number,
    mainZ: number,
    tireScale: number,
    lightPos: readonly [number, number, number],
  ): { gearGroup: THREE.Group; landingLightMesh: THREE.Object3D; landingHalo: THREE.Sprite } {
    const gearGroup = new THREE.Group();
    const legs: readonly (readonly [number, number, number])[] = [
      [0, -gearHeight * 0.5, noseZ],
      [-mainX, -gearHeight * 0.5, mainZ],
      [mainX, -gearHeight * 0.5, mainZ],
    ];
    for (const [lx, ly, lz] of legs) {
      const strut = new THREE.Mesh(strutGeo, darkMetalMat);
      strut.position.set(lx, ly, lz);
      strut.scale.set(tireScale * 0.7, gearHeight * 0.85, tireScale * 0.7);
      const wheel = new THREE.Mesh(tireGeo, darkMetalMat);
      wheel.position.set(lx, -gearHeight + 0.26 * tireScale, lz);
      wheel.scale.setScalar(tireScale);
      gearGroup.add(strut, wheel);
    }
    group.add(gearGroup);

    const landingLightMesh = new THREE.Mesh(landingBulbGeo, landingLightMat);
    landingLightMesh.position.set(lightPos[0], lightPos[1], lightPos[2]);
    landingLightMesh.scale.setScalar(Math.max(0.8, tireScale * 0.8));
    const landingHalo = new THREE.Sprite(landingHaloMat);
    landingHalo.position.copy(landingLightMesh.position);
    landingHalo.scale.setScalar(7.5 + tireScale * 2.5);
    group.add(landingLightMesh, landingHalo);

    return { gearGroup, landingLightMesh, landingHalo };
  }

  function buildTrafficSlot(t: TrafficAircraftBase, withGear: boolean): TrafficVisualSlot {
    const group = new THREE.Group();
    const liveryMat = new THREE.MeshStandardMaterial({ color: t.liveryHex, roughness: 0.42, metalness: 0.22 });
    const accentMat = new THREE.MeshStandardMaterial({ color: t.accentHex, roughness: 0.42, metalness: 0.22 });
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
    const props: THREE.Object3D[] = [];
    let strobeMesh: THREE.Object3D;
    let strobeHalo: THREE.Sprite;
    let gearExtras: { gearGroup: THREE.Group; landingLightMesh: THREE.Object3D; landingHalo: THREE.Sprite } | undefined;

    if (t.kind === 'ga-prop') {
      const fuse = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.98, 4.4), liveryMat);
      const nose = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.78, 1.5), liveryMat);
      nose.position.set(0, -0.04, -2.5);
      const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.45, 2.5, 8), liveryMat);
      tail.rotation.x = Math.PI / 2;
      tail.position.set(0, 0.05, 3.1);
      const wing = new THREE.Mesh(new THREE.BoxGeometry(10.6, 0.16, 1.45), liveryMat);
      wing.position.set(0, 0.65, -0.2);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(10.64, 0.18, 0.3), accentMat);
      stripe.position.set(0, 0.65, -0.65);
      const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.35, 1.0), accentMat);
      vTail.position.set(0, 0.72, 3.8);
      const hTail = new THREE.Mesh(new THREE.BoxGeometry(3.3, 0.1, 0.65), liveryMat);
      hTail.position.set(0, 0.16, 3.85);
      const cockpit = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.44, 1.1), glassMat);
      cockpit.position.set(0, 0.4, -1.2);
      const prop = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.12, 0.05), darkMetalMat);
      prop.position.set(0, -0.02, -3.32);
      props.push(prop);

      group.add(fuse, nose, tail, wing, stripe, vTail, hTail, cockpit, prop);
      ({ strobeMesh, strobeHalo } = addNavAndStrobe(group, 5.3, 0.65, -0.2, 1.42, 4.0, beaconMat));
      if (withGear) gearExtras = addLandingGearAndLight(group, 1.35, -2.4, 1.1, 0.4, 0.85, [0, -0.15, -3.28]);
    } else if (t.kind === 'twin-prop') {
      const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.58, 11.2, 10), liveryMat);
      fuse.rotation.x = Math.PI / 2;
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.72, 1.8, 10), accentMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(0, -0.04, -6.5);
      const wing = new THREE.Mesh(new THREE.BoxGeometry(16.6, 0.22, 2.0), liveryMat);
      wing.position.set(0, 0.55, -0.4);
      const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.4, 1.7), accentMat);
      vTail.position.set(0, 1.35, 4.8);
      const hTail = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.14, 1.1), liveryMat);
      hTail.position.set(0, 2.45, 5.1);
      const visor = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.42, 1.1), glassMat);
      visor.position.set(0, 0.42, -4.6);
      group.add(fuse, nose, wing, vTail, hTail, visor);

      const nacelleGeo = new THREE.CylinderGeometry(0.32, 0.28, 2.1, 8);
      nacelleGeo.rotateX(Math.PI / 2);
      const propGeo = new THREE.BoxGeometry(2.3, 0.15, 0.06);
      for (const sx of [-3.1, 3.1] as const) {
        const nac = new THREE.Mesh(nacelleGeo, accentMat);
        nac.position.set(sx, 0.35, -1.1);
        const prop = new THREE.Mesh(propGeo, darkMetalMat);
        prop.position.set(sx, 0.35, -2.22);
        props.push(prop);
        group.add(nac, prop);
      }
      ({ strobeMesh, strobeHalo } = addNavAndStrobe(group, 8.3, 0.55, -0.4, 2.6, 5.3, beaconMat));
      if (withGear) gearExtras = addLandingGearAndLight(group, 1.55, -5.2, 2.0, 0.2, 1.0, [0, -0.35, -7.2]);
    } else if (t.kind === 'airliner') {
      const fuse = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.45, 25.0, 12), liveryMat);
      fuse.rotation.x = Math.PI / 2;
      const nose = new THREE.Mesh(new THREE.ConeGeometry(1.52, 3.6, 12), liveryMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(0, -0.08, -14.3);
      const tailCone = new THREE.Mesh(new THREE.ConeGeometry(1.45, 4.6, 12), liveryMat);
      tailCone.rotation.x = Math.PI / 2;
      tailCone.position.set(0, 0.1, 14.8);
      const visor = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.46, 1.4), glassMat);
      visor.position.set(0, 0.68, -12.6);
      const wing = new THREE.Mesh(airlinerWingGeo, liveryMat);
      wing.position.set(0, -0.35, -0.5);
      const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.28, 5.2, 3.8), accentMat);
      vTail.position.set(0, 3.0, 11.4);
      vTail.rotation.x = 0.28;
      const hTail = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.2, 2.1), liveryMat);
      hTail.position.set(0, 0.65, 12.2);
      group.add(fuse, nose, tailCone, visor, wing, vTail, hTail);

      const podGeo = new THREE.CylinderGeometry(0.68, 0.62, 3.4, 10);
      podGeo.rotateX(Math.PI / 2);
      for (const sx of [-5.2, 5.2] as const) {
        const pod = new THREE.Mesh(podGeo, accentMat);
        pod.position.set(sx, -1.05, -0.6);
        group.add(pod);
      }
      ({ strobeMesh, strobeHalo } = addNavAndStrobe(group, 15.8, -0.2, 7.2, 5.65, 12.2, beaconMat));
      if (withGear) gearExtras = addLandingGearAndLight(group, 2.7, -11.5, 3.4, 1.4, 1.5, [0, -1.25, -12.2]);
    } else if (t.kind === 'widebody-airliner') {
      const fuse = new THREE.Mesh(new THREE.CylinderGeometry(2.25, 2.05, 36.0, 14), liveryMat);
      fuse.rotation.x = Math.PI / 2;
      const nose = new THREE.Mesh(new THREE.ConeGeometry(2.2, 4.8, 14), liveryMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(0, -0.1, -20.4);
      const tailCone = new THREE.Mesh(new THREE.ConeGeometry(2.05, 6.2, 14), liveryMat);
      tailCone.rotation.x = Math.PI / 2;
      tailCone.position.set(0, 0.2, 21.1);
      const visor = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.6, 1.8), glassMat);
      visor.position.set(0, 1.0, -17.8);
      const cheatLine = new THREE.Mesh(new THREE.BoxGeometry(4.58, 0.36, 34.5), accentMat);
      cheatLine.position.set(0, 0.35, -0.5);
      const wing = new THREE.Mesh(widebodyWingGeo, liveryMat);
      wing.position.set(0, -0.5, -0.8);
      const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.36, 7.2, 5.0), accentMat);
      vTail.position.set(0, 4.3, 16.5);
      vTail.rotation.x = 0.3;
      const hTail = new THREE.Mesh(new THREE.BoxGeometry(13.6, 0.26, 2.8), liveryMat);
      hTail.position.set(0, 0.95, 17.5);
      group.add(fuse, nose, tailCone, visor, cheatLine, wing, vTail, hTail);

      for (const sx of [-22.0, 22.0] as const) {
        const winglet = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.8, 1.5), accentMat);
        winglet.position.set(sx, 0.4, 9.6);
        winglet.rotation.z = sx > 0 ? -0.25 : 0.25;
        group.add(winglet);
      }
      const podGeo = new THREE.CylinderGeometry(0.9, 0.82, 4.4, 10);
      podGeo.rotateX(Math.PI / 2);
      for (const [sx, sz] of [
        [-6.8, -1.0],
        [6.8, -1.0],
        [-13.2, 3.2],
        [13.2, 3.2],
      ] as const) {
        const pod = new THREE.Mesh(podGeo, accentMat);
        pod.position.set(sx, -1.45, sz);
        group.add(pod);
      }
      ({ strobeMesh, strobeHalo } = addNavAndStrobe(group, 22.0, -0.25, 10.2, 7.9, 17.6, beaconMat));
      if (withGear) gearExtras = addLandingGearAndLight(group, 3.6, -16.5, 4.6, 2.2, 2.0, [0, -1.75, -17.2]);
    } else {
      const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.72, 10.6, 10), liveryMat);
      fuse.rotation.x = Math.PI / 2;
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.6, 2.8, 10), darkMetalMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(0, -0.04, -6.7);
      const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 8), glassMat);
      canopy.scale.set(0.9, 0.75, 2.6);
      canopy.position.set(0, 0.55, -2.5);
      const wing = new THREE.Mesh(patrolWingGeo, liveryMat);
      wing.position.set(0, 0.02, 0);
      const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.35, 1.9), accentMat);
      vTail.position.set(0, 1.35, 4.1);
      vTail.rotation.x = 0.24;
      const hTail = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.1, 1.2), liveryMat);
      hTail.position.set(0, 0.0, 4.4);
      const exhaust = new THREE.Mesh(new THREE.ConeGeometry(0.34, 1.4, 8), exhaustMat);
      exhaust.rotation.x = Math.PI / 2;
      exhaust.position.set(0, -0.02, 6.0);
      group.add(fuse, nose, canopy, wing, vTail, hTail, exhaust);
      ({ strobeMesh, strobeHalo } = addNavAndStrobe(group, 5.1, 0.05, 1.6, 2.55, 4.6, beaconMat));
    }

    root.add(group);
    return {
      root: group,
      props,
      strobeMesh,
      strobeHalo,
      beaconMat,
      gearGroup: gearExtras?.gearGroup,
      landingLightMesh: gearExtras?.landingLightMesh,
      landingHalo: gearExtras?.landingHalo,
    };
  }

  function buildGroundVehicleSlot(v: GroundVehicle): GroundVehicleSlot {
    const g = new THREE.Group();
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
    const whiteMat = vehicleWhiteMat;
    const yellowMat = vehicleYellowMat;
    const blueMat = vehicleBlueMat;

    const addWheels = (wx: number, zPositions: readonly number[]): void => {
      for (const wz of zPositions) {
        for (const sx of [-wx, wx] as const) {
          const w = new THREE.Mesh(tireGeo, darkMetalMat);
          w.position.set(sx, 0.36, wz);
          w.scale.setScalar(1.3);
          g.add(w);
        }
      }
    };

    if (v.kind === 'fuel-truck') {
      const cab = new THREE.Mesh(new THREE.BoxGeometry(2.3, 2.2, 2.0), whiteMat);
      cab.position.set(0, 1.35, -2.5);
      const windshield = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.85, 0.2), glassMat);
      windshield.position.set(0, 1.75, -3.45);
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 5.0, 12), whiteMat);
      tank.rotation.x = Math.PI / 2;
      tank.position.set(0, 1.75, 1.2);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.36, 0.35, 4.8), yellowMat);
      stripe.position.set(0, 1.75, 1.2);
      const beacon = new THREE.Mesh(navBulbGeo, beaconMat);
      beacon.position.set(0, 2.6, -2.4);
      g.add(cab, windshield, tank, stripe, beacon);
      addWheels(1.05, [-2.4, 2.1]);
    } else if (v.kind === 'ops-van') {
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.5, 4.6), yellowMat);
      body.position.set(0, 1.05, 0);
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.8, 2.6), glassMat);
      cabin.position.set(0, 1.9, 0.2);
      const lightBar = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.22, 0.45), beaconMat);
      lightBar.position.set(0, 2.42, 0.1);
      g.add(body, cabin, lightBar);
      addWheels(0.92, [-1.45, 1.45]);
    } else {
      const tug = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.2, 2.6), yellowMat);
      tug.position.set(0, 0.85, -2.2);
      const beacon = new THREE.Mesh(navBulbGeo, beaconMat);
      beacon.position.set(0, 1.6, -2.0);
      g.add(tug, beacon);
      addWheels(0.7, [-2.8, -1.5]);
      for (const cz of [0.8, 3.4] as const) {
        const cart = new THREE.Mesh(new THREE.BoxGeometry(1.45, 1.0, 2.1), blueMat);
        cart.position.set(0, 0.82, cz);
        const roof = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.14, 2.15), whiteMat);
        roof.position.set(0, 1.38, cz);
        g.add(cart, roof);
        addWheels(0.68, [cz - 0.6, cz + 0.6]);
      }
    }

    root.add(g);
    return { root: g, beaconMat };
  }

  function updateAircraftSlot(
    t: TrafficAircraftBase,
    slot: TrafficVisualSlot,
    renderLagSec: number,
    apt?: AirportTrafficAircraft,
  ): void {
    slot.root.visible = t.alive;
    if (!t.alive) return;
    slot.root.position.copy(t.position).addScaledVector(t.velocity, renderLagSec);
    setCraftOrientation(slot.root.quaternion, t.headingRad, t.pitchRad, t.bankRad);

    for (const prop of slot.props) {
      prop.rotation.z = t.propAngle;
    }
    slot.strobeMesh.visible = t.strobeOn;
    slot.strobeHalo.visible = t.strobeOn;
    const bPulse = 0.4 + 2.4 * t.beaconPulse;
    slot.beaconMat.color.setRGB(bPulse, 0.12 * bPulse, 0.08 * bPulse);

    if (slot.gearGroup) {
      const deploy = apt ? apt.gearDeploy : 0;
      slot.gearGroup.visible = deploy > 0.05;
      slot.gearGroup.scale.y = deploy;
    }
    if (slot.landingLightMesh && slot.landingHalo) {
      const lightsOn = Boolean(apt?.landingLightsOn);
      slot.landingLightMesh.visible = lightsOn;
      slot.landingHalo.visible = lightsOn;
    }
  }

  return {
    update(ambient: AmbientState, renderLagSec = 0): void {
      root.visible = ambient.enabled;
      if (!ambient.enabled) return;

      flatBirds.length = 0;
      for (const flock of ambient.flocks) {
        for (const b of flock.birds) {
          if (flatBirds.length < MAX_BIRDS) flatBirds.push(b);
        }
      }

      const birdCount = flatBirds.length;
      birdBodyMesh.count = birdCount;
      birdLeftWingMesh.count = birdCount;
      birdRightWingMesh.count = birdCount;

      for (let i = 0; i < birdCount; i++) {
        const b = flatBirds[i];
        setCraftOrientation(_qBase, b.headingRad, b.pitchRad, b.bankRad);

        dummy.position.copy(b.position).addScaledVector(b.velocity, renderLagSec);
        dummy.quaternion.copy(_qBase);
        dummy.scale.setScalar(b.scale);
        dummy.updateMatrix();
        birdBodyMesh.setMatrixAt(i, dummy.matrix);

        _qFlap.setFromAxisAngle(_fwdZAxis, -b.flapAngleRad);
        dummy.quaternion.copy(_qBase).multiply(_qFlap);
        dummy.updateMatrix();
        birdLeftWingMesh.setMatrixAt(i, dummy.matrix);

        _qFlap.setFromAxisAngle(_fwdZAxis, b.flapAngleRad);
        dummy.quaternion.copy(_qBase).multiply(_qFlap);
        dummy.updateMatrix();
        birdRightWingMesh.setMatrixAt(i, dummy.matrix);

        if (!birdColorsInitialized) {
          const shade = 0.9 + (i % 4) * 0.03;
          colorTmp.setHex(b.kind === 'gull' ? 0xf8fafc : 0x573b26).multiplyScalar(shade);
          birdBodyMesh.setColorAt(i, colorTmp);
          birdLeftWingMesh.setColorAt(i, colorTmp);
          birdRightWingMesh.setColorAt(i, colorTmp);
        }
      }

      if (birdCount > 0) {
        birdBodyMesh.instanceMatrix.needsUpdate = true;
        birdLeftWingMesh.instanceMatrix.needsUpdate = true;
        birdRightWingMesh.instanceMatrix.needsUpdate = true;
        if (!birdColorsInitialized && birdBodyMesh.instanceColor) {
          birdBodyMesh.instanceColor.needsUpdate = true;
          if (birdLeftWingMesh.instanceColor) birdLeftWingMesh.instanceColor.needsUpdate = true;
          if (birdRightWingMesh.instanceColor) birdRightWingMesh.instanceColor.needsUpdate = true;
          birdColorsInitialized = true;
        }
      }

      for (const t of ambient.traffic) {
        let slot = trafficSlots.get(t.id);
        if (!slot) {
          slot = buildTrafficSlot(t, false);
          trafficSlots.set(t.id, slot);
        }
        updateAircraftSlot(t, slot, renderLagSec);
      }

      for (const apt of ambient.airportTraffic) {
        let slot = trafficSlots.get(apt.id);
        if (!slot) {
          slot = buildTrafficSlot(apt, true);
          trafficSlots.set(apt.id, slot);
        }
        updateAircraftSlot(apt, slot, renderLagSec, apt);
      }

      for (const gv of ambient.groundVehicles) {
        let slot = vehicleSlots.get(gv.id);
        if (!slot) {
          slot = buildGroundVehicleSlot(gv);
          vehicleSlots.set(gv.id, slot);
        }
        slot.root.position.copy(gv.position).addScaledVector(gv.velocity, renderLagSec);
        slot.root.rotation.y = -gv.headingRad;
        const aPulse = 0.5 + 2.8 * gv.beaconPulse;
        slot.beaconMat.color.setRGB(aPulse, 0.72 * aPulse, 0.1 * aPulse);
      }

      if (ambient.ufo.active) {
        ufoGroup.visible = true;
        ufoGroup.position.copy(ambient.ufo.position).addScaledVector(ambient.ufo.velocity, renderLagSec);
        ufoGroup.rotation.y = -Math.atan2(ambient.ufo.velocity.x, -ambient.ufo.velocity.z);
      } else {
        ufoGroup.visible = false;
      }
    },

    dispose(): void {
      scene.remove(root);
      disposeObjectTree(root);
      for (const r of [
        darkMetalMat, glassMat, vehicleWhiteMat, vehicleYellowMat, vehicleBlueMat,
        redNavMat, greenNavMat, strobeMat, exhaustMat,
        landingLightMat, landingHaloMat, navBulbGeo, strobeBulbGeo, landingBulbGeo,
        strutGeo, tireGeo, strobeHaloMat, ufoMat, ufoHaloMat, ufoGeo,
        airlinerWingGeo, widebodyWingGeo, patrolWingGeo,
      ]) {
        r.dispose();
      }
    },
  };
}
