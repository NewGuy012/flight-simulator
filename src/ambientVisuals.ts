import * as THREE from 'three';
import type { AmbientState, BirdEntity, TrafficAircraft } from './ambient';
import type { ProceduralTextures } from './textures';

export interface AmbientVisuals {
  update(ambient: AmbientState, simpleGraphics: boolean): void;
  dispose(): void;
}

interface TrafficVisualSlot {
  readonly id: string;
  readonly root: THREE.Group;
  readonly props: THREE.Object3D[];
  readonly strobeMeshes: THREE.Object3D[];
  readonly strobeHalos: THREE.Sprite[];
  readonly beaconMat: THREE.MeshBasicMaterial;
}

const _upAxis = new THREE.Vector3(0, 1, 0);
const _rightAxis = new THREE.Vector3(1, 0, 0);
const _fwdZAxis = new THREE.Vector3(0, 0, 1);

const _qYaw = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _qBase = new THREE.Quaternion();
const _qFlap = new THREE.Quaternion();

function setCraftOrientation(
  out: THREE.Quaternion,
  headingRad: number,
  pitchRad: number,
  bankRad: number,
): void {
  _qYaw.setFromAxisAngle(_upAxis, -headingRad);
  _qPitch.setFromAxisAngle(_rightAxis, pitchRad);
  _qRoll.setFromAxisAngle(_fwdZAxis, -bankRad);
  out.copy(_qYaw).multiply(_qPitch).multiply(_qRoll);
}

function createExtrudedWing(points: readonly (readonly [number, number])[], thickness: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], points[i][1]);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geo.rotateX(Math.PI / 2);
  geo.translate(0, thickness / 2, 0);
  return geo;
}

/**
 * Builds and animates 3D instanced bird flocks and ambient air traffic models.
 */
export function createAmbientVisuals(scene: THREE.Scene, textures: ProceduralTextures): AmbientVisuals {
  const root = new THREE.Group();
  scene.add(root);

  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // --- Instanced Bird Flocks (3 draw calls total for all birds) ---
  const flatBirds: BirdEntity[] = [];
  // Count birds dynamically via initial reference or fixed max capacity (64 >= 56)
  const MAX_BIRDS = 64;

  const birdBodyGeo = track(new THREE.ConeGeometry(0.14, 1.05, 6));
  birdBodyGeo.rotateX(-Math.PI / 2);

  // Swept gull/raptor half-wings hinged at root x = 0
  const rightWingGeo = track(
    createExtrudedWing(
      [
        [0, -0.22],
        [0.48, -0.18],
        [1.02, 0.08],
        [0.92, 0.24],
        [0.44, 0.14],
        [0, 0.18],
      ],
      0.04,
    ),
  );
  const leftWingGeo = track(
    createExtrudedWing(
      [
        [0, -0.22],
        [-0.48, -0.18],
        [-1.02, 0.08],
        [-0.92, 0.24],
        [-0.44, 0.14],
        [0, 0.18],
      ],
      0.04,
    ),
  );

  const birdMat = track(
    new THREE.MeshLambertMaterial({
      color: 0xffffff,
      flatShading: true,
    }),
  );

  const birdBodyMesh = new THREE.InstancedMesh(birdBodyGeo, birdMat, MAX_BIRDS);
  const birdLeftWingMesh = new THREE.InstancedMesh(leftWingGeo, birdMat, MAX_BIRDS);
  const birdRightWingMesh = new THREE.InstancedMesh(rightWingGeo, birdMat, MAX_BIRDS);

  for (const im of [birdBodyMesh, birdLeftWingMesh, birdRightWingMesh]) {
    im.frustumCulled = false;
    im.castShadow = false;
    im.receiveShadow = false;
    im.count = 0;
    root.add(im);
  }

  let birdColorsInitialized = false;
  const dummy = new THREE.Object3D();
  const colorTmp = new THREE.Color();

  // --- Shared Traffic Materials & Geometries ---
  const darkMetalMat = track(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.65 }));
  const glassMat = track(new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.15, metalness: 0.5 }));
  const redNavMat = track(new THREE.MeshBasicMaterial({ color: 0xef4444 }));
  redNavMat.color.setRGB(2.6, 0.28, 0.2);
  const greenNavMat = track(new THREE.MeshBasicMaterial({ color: 0x22c55e }));
  greenNavMat.color.setRGB(0.25, 2.5, 0.65);
  const strobeMat = track(new THREE.MeshBasicMaterial({ color: 0xffffff }));
  strobeMat.color.setRGB(4.2, 4.2, 4.2);
  const exhaustMat = track(new THREE.MeshBasicMaterial({ color: 0xf97316 }));
  exhaustMat.color.setRGB(2.8, 1.2, 0.28);

  const navBulbGeo = track(new THREE.SphereGeometry(0.14, 6, 6));
  const strobeBulbGeo = track(new THREE.SphereGeometry(0.18, 6, 6));
  const strobeHaloMat = track(
    new THREE.SpriteMaterial({
      map: textures.glowHalo,
      color: 0xf8fafc,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );

  const airlinerWingGeo = track(
    createExtrudedWing(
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
    ),
  );
  const patrolWingGeo = track(
    createExtrudedWing(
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
    ),
  );

  const trafficSlots = new Map<string, TrafficVisualSlot>();

  function addNavAndStrobe(
    group: THREE.Group,
    wingSpanHalf: number,
    wingY: number,
    wingZ: number,
    tailY: number,
    tailZ: number,
    beaconMat: THREE.MeshBasicMaterial,
  ): { strobeMeshes: THREE.Object3D[]; strobeHalos: THREE.Sprite[] } {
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
    return { strobeMeshes: [strobe], strobeHalos: [halo] };
  }

  function buildTrafficSlot(t: TrafficAircraft): TrafficVisualSlot {
    const group = new THREE.Group();
    const liveryMat = track(new THREE.MeshStandardMaterial({ color: t.liveryHex, roughness: 0.42, metalness: 0.22 }));
    const accentMat = track(new THREE.MeshStandardMaterial({ color: t.accentHex, roughness: 0.42, metalness: 0.22 }));
    const beaconMat = track(new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    const props: THREE.Object3D[] = [];
    let strobeMeshes: THREE.Object3D[] = [];
    let strobeHalos: THREE.Sprite[] = [];

    if (t.kind === 'ga-prop') {
      const fuse = new THREE.Mesh(track(new THREE.BoxGeometry(1.05, 0.98, 4.4)), liveryMat);
      const nose = new THREE.Mesh(track(new THREE.BoxGeometry(0.92, 0.78, 1.5)), liveryMat);
      nose.position.set(0, -0.04, -2.5);
      const tail = new THREE.Mesh(track(new THREE.CylinderGeometry(0.18, 0.45, 2.5, 8)), liveryMat);
      tail.rotation.x = Math.PI / 2;
      tail.position.set(0, 0.05, 3.1);
      const wing = new THREE.Mesh(track(new THREE.BoxGeometry(10.6, 0.16, 1.45)), liveryMat);
      wing.position.set(0, 0.65, -0.2);
      const stripe = new THREE.Mesh(track(new THREE.BoxGeometry(10.64, 0.18, 0.3)), accentMat);
      stripe.position.set(0, 0.65, -0.65);
      const vTail = new THREE.Mesh(track(new THREE.BoxGeometry(0.12, 1.35, 1.0)), accentMat);
      vTail.position.set(0, 0.72, 3.8);
      const hTail = new THREE.Mesh(track(new THREE.BoxGeometry(3.3, 0.1, 0.65)), liveryMat);
      hTail.position.set(0, 0.16, 3.85);
      const cockpit = new THREE.Mesh(track(new THREE.BoxGeometry(0.94, 0.44, 1.1)), glassMat);
      cockpit.position.set(0, 0.4, -1.2);

      const prop = new THREE.Mesh(track(new THREE.BoxGeometry(1.9, 0.12, 0.05)), darkMetalMat);
      prop.position.set(0, -0.02, -3.32);
      props.push(prop);

      group.add(fuse, nose, tail, wing, stripe, vTail, hTail, cockpit, prop);
      ({ strobeMeshes, strobeHalos } = addNavAndStrobe(group, 5.3, 0.65, -0.2, 1.42, 4.0, beaconMat));
    } else if (t.kind === 'twin-prop') {
      const fuse = new THREE.Mesh(track(new THREE.CylinderGeometry(0.75, 0.58, 11.2, 10)), liveryMat);
      fuse.rotation.x = Math.PI / 2;
      const nose = new THREE.Mesh(track(new THREE.ConeGeometry(0.72, 1.8, 10)), accentMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(0, -0.04, -6.5);
      const wing = new THREE.Mesh(track(new THREE.BoxGeometry(16.6, 0.22, 2.0)), liveryMat);
      wing.position.set(0, 0.55, -0.4);
      const vTail = new THREE.Mesh(track(new THREE.BoxGeometry(0.18, 2.4, 1.7)), accentMat);
      vTail.position.set(0, 1.35, 4.8);
      const hTail = new THREE.Mesh(track(new THREE.BoxGeometry(5.6, 0.14, 1.1)), liveryMat);
      hTail.position.set(0, 2.45, 5.1);
      const visor = new THREE.Mesh(track(new THREE.BoxGeometry(1.1, 0.42, 1.1)), glassMat);
      visor.position.set(0, 0.42, -4.6);
      group.add(fuse, nose, wing, vTail, hTail, visor);

      const nacelleGeo = track(new THREE.CylinderGeometry(0.32, 0.28, 2.1, 8));
      nacelleGeo.rotateX(Math.PI / 2);
      const propGeo = track(new THREE.BoxGeometry(2.3, 0.15, 0.06));
      for (const sx of [-3.1, 3.1] as const) {
        const nac = new THREE.Mesh(nacelleGeo, accentMat);
        nac.position.set(sx, 0.35, -1.1);
        const prop = new THREE.Mesh(propGeo, darkMetalMat);
        prop.position.set(sx, 0.35, -2.22);
        props.push(prop);
        group.add(nac, prop);
      }
      ({ strobeMeshes, strobeHalos } = addNavAndStrobe(group, 8.3, 0.55, -0.4, 2.6, 5.3, beaconMat));
    } else if (t.kind === 'airliner') {
      const fuse = new THREE.Mesh(track(new THREE.CylinderGeometry(1.55, 1.45, 25.0, 12)), liveryMat);
      fuse.rotation.x = Math.PI / 2;
      const nose = new THREE.Mesh(track(new THREE.ConeGeometry(1.52, 3.6, 12)), liveryMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(0, -0.08, -14.3);
      const tailCone = new THREE.Mesh(track(new THREE.ConeGeometry(1.45, 4.6, 12)), liveryMat);
      tailCone.rotation.x = Math.PI / 2;
      tailCone.position.set(0, 0.1, 14.8);
      const visor = new THREE.Mesh(track(new THREE.BoxGeometry(1.75, 0.46, 1.4)), glassMat);
      visor.position.set(0, 0.68, -12.6);
      const wing = new THREE.Mesh(airlinerWingGeo, liveryMat);
      wing.position.set(0, -0.35, -0.5);
      const vTail = new THREE.Mesh(track(new THREE.BoxGeometry(0.28, 5.2, 3.8)), accentMat);
      vTail.position.set(0, 3.0, 11.4);
      vTail.rotation.x = 0.28;
      const hTail = new THREE.Mesh(track(new THREE.BoxGeometry(9.6, 0.2, 2.1)), liveryMat);
      hTail.position.set(0, 0.65, 12.2);
      group.add(fuse, nose, tailCone, visor, wing, vTail, hTail);

      const podGeo = track(new THREE.CylinderGeometry(0.68, 0.62, 3.4, 10));
      podGeo.rotateX(Math.PI / 2);
      for (const sx of [-5.2, 5.2] as const) {
        const pod = new THREE.Mesh(podGeo, accentMat);
        pod.position.set(sx, -1.05, -0.6);
        group.add(pod);
      }
      ({ strobeMeshes, strobeHalos } = addNavAndStrobe(group, 15.8, -0.2, 7.2, 5.65, 12.2, beaconMat));
    } else {
      // Sleek swept patrol jet
      const fuse = new THREE.Mesh(track(new THREE.CylinderGeometry(0.62, 0.72, 10.6, 10)), liveryMat);
      fuse.rotation.x = Math.PI / 2;
      const nose = new THREE.Mesh(track(new THREE.ConeGeometry(0.6, 2.8, 10)), darkMetalMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(0, -0.04, -6.7);
      const canopy = new THREE.Mesh(track(new THREE.SphereGeometry(0.55, 10, 8)), glassMat);
      canopy.scale.set(0.9, 0.75, 2.6);
      canopy.position.set(0, 0.55, -2.5);
      const wing = new THREE.Mesh(patrolWingGeo, liveryMat);
      wing.position.set(0, 0.02, 0);
      const vTail = new THREE.Mesh(track(new THREE.BoxGeometry(0.14, 2.35, 1.9)), accentMat);
      vTail.position.set(0, 1.35, 4.1);
      vTail.rotation.x = 0.24;
      const hTail = new THREE.Mesh(track(new THREE.BoxGeometry(4.8, 0.1, 1.2)), liveryMat);
      hTail.position.set(0, 0.0, 4.4);
      const exhaust = new THREE.Mesh(track(new THREE.ConeGeometry(0.34, 1.4, 8)), exhaustMat);
      exhaust.rotation.x = Math.PI / 2;
      exhaust.position.set(0, -0.02, 6.0);
      group.add(fuse, nose, canopy, wing, vTail, hTail, exhaust);
      ({ strobeMeshes, strobeHalos } = addNavAndStrobe(group, 5.1, 0.05, 1.6, 2.55, 4.6, beaconMat));
    }

    root.add(group);
    return { id: t.id, root: group, props, strobeMeshes, strobeHalos, beaconMat };
  }

  return {
    update(ambient: AmbientState, simpleGraphics: boolean): void {
      root.visible = ambient.enabled;
      if (!ambient.enabled) return;

      // Sync instanced birds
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

        dummy.position.copy(b.position);
        dummy.quaternion.copy(_qBase);
        dummy.scale.setScalar(b.scale);
        dummy.updateMatrix();
        birdBodyMesh.setMatrixAt(i, dummy.matrix);

        // Left wing flaps negatively around local +Z to raise -X wingtip upward
        _qFlap.setFromAxisAngle(_fwdZAxis, -b.flapAngleRad);
        dummy.quaternion.copy(_qBase).multiply(_qFlap);
        dummy.updateMatrix();
        birdLeftWingMesh.setMatrixAt(i, dummy.matrix);

        // Right wing flaps positively around local +Z to raise +X wingtip upward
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

      birdBodyMesh.instanceMatrix.needsUpdate = true;
      birdLeftWingMesh.instanceMatrix.needsUpdate = true;
      birdRightWingMesh.instanceMatrix.needsUpdate = true;
      if (!birdColorsInitialized && birdBodyMesh.instanceColor) {
        birdBodyMesh.instanceColor.needsUpdate = true;
        if (birdLeftWingMesh.instanceColor) birdLeftWingMesh.instanceColor.needsUpdate = true;
        if (birdRightWingMesh.instanceColor) birdRightWingMesh.instanceColor.needsUpdate = true;
        birdColorsInitialized = true;
      }

      // Sync ambient traffic aircraft
      for (const t of ambient.traffic) {
        let slot = trafficSlots.get(t.id);
        if (!slot) {
          slot = buildTrafficSlot(t);
          trafficSlots.set(t.id, slot);
        }
        slot.root.position.copy(t.position);
        setCraftOrientation(slot.root.quaternion, t.headingRad, t.pitchRad, t.bankRad);

        for (const prop of slot.props) {
          prop.rotation.z = t.propAngle;
        }
        for (const sm of slot.strobeMeshes) {
          sm.visible = t.strobeOn;
        }
        for (const sh of slot.strobeHalos) {
          sh.visible = t.strobeOn;
        }
        const bPulse = 0.4 + 2.4 * t.beaconPulse;
        slot.beaconMat.color.setRGB(bPulse, 0.12 * bPulse, 0.08 * bPulse);
      }
    },

    dispose(): void {
      scene.remove(root);
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}
