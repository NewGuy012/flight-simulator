import * as THREE from 'three';
import type {
  AirportTrafficAircraft,
  AmbientState,
  BirdEntity,
  GroundVehicle,
  TrafficAircraftBase,
} from './ambient';
import {
  buildLandingGearGroup,
  buildSharedCraftAirframe,
  createExtrudedShape,
  createNavLightMaterials,
  createSharedCraftGeometries,
  disposeObjectTree,
  makeHaloMat,
  setCraftOrientation,
} from './meshUtils';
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
  const landingHaloMat = makeHaloMat(textures.glowHalo, 0xfef3c7, 0.85);

  const navBulbGeo = new THREE.SphereGeometry(0.14, 6, 6);
  const strobeBulbGeo = new THREE.SphereGeometry(0.18, 6, 6);
  const landingBulbGeo = new THREE.SphereGeometry(0.24, 6, 6);
  const { airlinerWing: airlinerWingGeo, widebodyWing: widebodyWingGeo, patrolWing: patrolWingGeo, strutGeo, tireGeo } =
    createSharedCraftGeometries();

  const strobeHaloMat = makeHaloMat(textures.glowHalo, 0xf8fafc, 0.72);

  const ufoMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
  ufoMat.color.setRGB(3.6, 3.8, 4.2);
  const ufoHaloMat = makeHaloMat(textures.glowHalo, 0x67e8f9, 0.85);
  const ufoGeo = new THREE.SphereGeometry(1.5, 12, 8);
  const ufoGroup = new THREE.Group();
  const ufoMesh = new THREE.Mesh(ufoGeo, ufoMat);
  ufoMesh.scale.set(1.0, 1.0, 3.6);
  const ufoHalo = new THREE.Sprite(ufoHaloMat);
  ufoHalo.scale.setScalar(26);
  ufoGroup.add(ufoMesh, ufoHalo);
  ufoGroup.visible = false;
  root.add(ufoGroup);

  const sharedGeos = { airlinerWing: airlinerWingGeo, widebodyWing: widebodyWingGeo, patrolWing: patrolWingGeo, strutGeo, tireGeo };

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
    const gearGroup = buildLandingGearGroup(sharedGeos, darkMetalMat, gearHeight, noseZ, mainX, mainZ, tireScale);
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
    const props = buildSharedCraftAirframe(
      group,
      t.kind,
      { livery: liveryMat, accent: accentMat, dark: darkMetalMat, glass: glassMat, exhaust: exhaustMat },
      sharedGeos,
      false,
    );
    let strobeMesh: THREE.Object3D;
    let strobeHalo: THREE.Sprite;
    let gearExtras: { gearGroup: THREE.Group; landingLightMesh: THREE.Object3D; landingHalo: THREE.Sprite } | undefined;

    if (t.kind === 'ga-prop') {
      ({ strobeMesh, strobeHalo } = addNavAndStrobe(group, 5.3, 0.65, -0.2, 1.42, 4.0, beaconMat));
      if (withGear) gearExtras = addLandingGearAndLight(group, 1.35, -2.4, 1.1, 0.4, 0.85, [0, -0.15, -3.28]);
    } else if (t.kind === 'twin-prop') {
      ({ strobeMesh, strobeHalo } = addNavAndStrobe(group, 8.3, 0.55, -0.4, 2.6, 5.3, beaconMat));
      if (withGear) gearExtras = addLandingGearAndLight(group, 1.55, -5.2, 2.0, 0.2, 1.0, [0, -0.35, -7.2]);
    } else if (t.kind === 'airliner') {
      ({ strobeMesh, strobeHalo } = addNavAndStrobe(group, 15.8, -0.2, 7.2, 5.65, 12.2, beaconMat));
      if (withGear) gearExtras = addLandingGearAndLight(group, 2.7, -11.5, 3.4, 1.4, 1.5, [0, -1.25, -12.2]);
    } else if (t.kind === 'widebody-airliner') {
      ({ strobeMesh, strobeHalo } = addNavAndStrobe(group, 22.0, -0.25, 10.2, 7.9, 17.6, beaconMat));
      if (withGear) gearExtras = addLandingGearAndLight(group, 3.6, -16.5, 4.6, 2.2, 2.0, [0, -1.75, -17.2]);
    } else {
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
        sharedGeos.strutGeo, sharedGeos.tireGeo, strobeHaloMat, ufoMat, ufoHaloMat, ufoGeo,
        sharedGeos.airlinerWing, sharedGeos.widebodyWing, sharedGeos.patrolWing,
      ]) {
        r.dispose();
      }
    },
  };
}
