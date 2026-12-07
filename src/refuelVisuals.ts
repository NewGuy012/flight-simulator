import * as THREE from 'three';
import { createExtrudedShape, disposeObjectTree } from './meshUtils';
import { TANKER_DROGUE_LOCAL, type RefuelState } from './refuel';
import type { ProceduralTextures } from './textures';

interface RefuelVisuals {
  update(refuel: RefuelState): void;
  dispose(): void;
}

const _upAxis = new THREE.Vector3(0, 1, 0);
const _rightAxis = new THREE.Vector3(1, 0, 0);
const _fwdZAxis = new THREE.Vector3(0, 0, 1);
const _qYaw = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();

export function createRefuelVisuals(scene: THREE.Scene, textures: ProceduralTextures): RefuelVisuals {
  const root = new THREE.Group();
  scene.add(root);

  const fuselageMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.44, metalness: 0.25 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.4, metalness: 0.2 });
  const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.7 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.14, metalness: 0.55 });
  const redNavMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  redNavMat.color.setRGB(2.6, 0.28, 0.2);
  const greenNavMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
  greenNavMat.color.setRGB(0.25, 2.5, 0.65);
  const strobeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  strobeMat.color.setRGB(4.4, 4.4, 4.4);
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  const drogueMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  const pdlMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const drogueHaloMat = new THREE.SpriteMaterial({
    map: textures.glowHalo,
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.65,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const strobeHaloMat = new THREE.SpriteMaterial({
    map: textures.glowHalo,
    color: 0xf8fafc,
    transparent: true,
    opacity: 0.75,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  // Heavy tanker fuselage (~36 m long)
  const fuse = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 1.65, 30.0, 14), fuselageMat);
  fuse.rotation.x = Math.PI / 2;
  const nose = new THREE.Mesh(new THREE.ConeGeometry(1.72, 4.4, 14), fuselageMat);
  nose.rotation.x = -Math.PI / 2;
  nose.position.set(0, -0.1, -17.2);
  const tailCone = new THREE.Mesh(new THREE.ConeGeometry(1.65, 5.4, 14), fuselageMat);
  tailCone.rotation.x = Math.PI / 2;
  tailCone.position.set(0, 0.18, 17.7);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.52, 1.5), glassMat);
  visor.position.set(0, 0.78, -14.8);
  const cheatline = new THREE.Mesh(new THREE.BoxGeometry(3.56, 0.22, 26.0), trimMat);
  cheatline.position.set(0, 0.1, -0.5);
  root.add(fuse, nose, tailCone, visor, cheatline);

  // Swept tanker wings (~38 m span)
  const wingGeo = createExtrudedShape(
    [
      [-1.5, -3.5],
      [-19.2, 8.2],
      [-19.2, 10.2],
      [-1.5, 4.0],
      [1.5, 4.0],
      [19.2, 10.2],
      [19.2, 8.2],
      [1.5, -3.5],
    ],
    0.38,
  );
  const wing = new THREE.Mesh(wingGeo, fuselageMat);
  wing.position.set(0, -0.35, -1.2);
  root.add(wing);

  // Tail surfaces
  const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.32, 6.2, 4.4), fuselageMat);
  vTail.position.set(0, 3.6, 13.8);
  vTail.rotation.x = 0.3;
  const tailBand = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.1, 3.4), trimMat);
  tailBand.position.set(0, 5.5, 14.5);
  tailBand.rotation.x = 0.3;
  const hTail = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.22, 2.4), fuselageMat);
  hTail.position.set(0, 0.75, 14.8);
  root.add(vTail, tailBand, hTail);

  // Four underwing turbofan pods
  const podGeo = new THREE.CylinderGeometry(0.68, 0.62, 3.8, 10);
  podGeo.rotateX(Math.PI / 2);
  const pylonGeo = new THREE.BoxGeometry(0.24, 0.9, 2.2);
  for (const [px, pz] of [
    [-6.2, -0.6],
    [-11.2, 2.6],
    [6.2, -0.6],
    [11.2, 2.6],
  ] as const) {
    const pod = new THREE.Mesh(podGeo, darkMetalMat);
    pod.position.set(px, -1.25, pz);
    const pylon = new THREE.Mesh(pylonGeo, fuselageMat);
    pylon.position.set(px, -0.75, pz);
    root.add(pod, pylon);
  }

  // Nav lights, tail strobe & dorsal beacon
  const navGeo = new THREE.SphereGeometry(0.2, 6, 6);
  const portNav = new THREE.Mesh(navGeo, redNavMat);
  portNav.position.set(-19.2, -0.15, 9.2);
  const stbdNav = new THREE.Mesh(navGeo, greenNavMat);
  stbdNav.position.set(19.2, -0.15, 9.2);
  const strobeMesh = new THREE.Mesh(new THREE.SphereGeometry(0.24, 6, 6), strobeMat);
  strobeMesh.position.set(0, 6.75, 15.1);
  const strobeHalo = new THREE.Sprite(strobeHaloMat);
  strobeHalo.position.copy(strobeMesh.position);
  strobeHalo.scale.setScalar(9.5);
  const beaconMesh = new THREE.Mesh(navGeo, beaconMat);
  beaconMesh.position.set(0, 1.85, -3.5);
  root.add(portNav, stbdNav, strobeMesh, strobeHalo, beaconMesh);

  // Underbelly Pilot Director Lights (PDL) strip
  const pdlBar = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.14, 3.2), pdlMat);
  pdlBar.position.set(0, -1.78, -5.5);
  root.add(pdlBar);

  // Extended flying refueling boom from aft belly to TANKER_DROGUE_LOCAL
  const boomAnchor = new THREE.Vector3(0, -0.9, 13.8);
  const drogueLocal = new THREE.Vector3(TANKER_DROGUE_LOCAL[0], TANKER_DROGUE_LOCAL[1], TANKER_DROGUE_LOCAL[2]);
  const boomVec = drogueLocal.clone().sub(boomAnchor);
  const boomLen = boomVec.length();
  const boomGeo = new THREE.CylinderGeometry(0.11, 0.17, boomLen, 8);
  const boomMesh = new THREE.Mesh(boomGeo, darkMetalMat);
  boomMesh.position.copy(boomAnchor).addScaledVector(boomVec, 0.5);
  boomMesh.quaternion.setFromUnitVectors(_upAxis, boomVec.clone().normalize());
  root.add(boomMesh);

  // High-visibility refueling drogue basket cone + glowing ring + halo
  const basketGeo = new THREE.ConeGeometry(1.15, 1.65, 14, 1, true);
  basketGeo.rotateX(-Math.PI / 2);
  const basketMesh = new THREE.Mesh(basketGeo, drogueMat);
  basketMesh.position.copy(drogueLocal);
  const ringGeo = new THREE.TorusGeometry(1.15, 0.12, 8, 20);
  const ringMesh = new THREE.Mesh(ringGeo, drogueMat);
  ringMesh.position.copy(drogueLocal).add(new THREE.Vector3(0, 0, 0.78));
  const drogueHalo = new THREE.Sprite(drogueHaloMat);
  drogueHalo.position.copy(drogueLocal);
  drogueHalo.scale.setScalar(8.5);
  root.add(basketMesh, ringMesh, drogueHalo);

  return {
    update(refuel: RefuelState): void {
      const t = refuel.tanker;
      root.position.copy(t.position);
      _qYaw.setFromAxisAngle(_upAxis, -t.headingRad);
      _qPitch.setFromAxisAngle(_rightAxis, t.pitchRad);
      _qRoll.setFromAxisAngle(_fwdZAxis, -t.bankRad);
      root.quaternion.copy(_qYaw).multiply(_qPitch).multiply(_qRoll);

      strobeMesh.visible = t.strobeOn;
      strobeHalo.visible = t.strobeOn;
      const bPulse = 0.4 + 2.4 * t.beaconPulse;
      beaconMat.color.setRGB(bPulse, 0.12 * bPulse, 0.08 * bPulse);

      if (refuel.mode === 'aerial') {
        const pulse = 2.4 + 1.1 * Math.sin(t.elapsedSec * 9);
        drogueMat.color.setRGB(0.25 * pulse, 1.3 * pulse, 0.45 * pulse);
        pdlMat.color.setRGB(0.25 * pulse, 1.3 * pulse, 0.45 * pulse);
        drogueHaloMat.color.setHex(0x4ade80);
        drogueHaloMat.opacity = 0.85;
        drogueHalo.scale.setScalar(11.5);
      } else if (refuel.approaching) {
        const pulse = 1.8 + 0.7 * Math.sin(t.elapsedSec * 6);
        drogueMat.color.setRGB(0.35 * pulse, 1.1 * pulse, 1.3 * pulse);
        pdlMat.color.setRGB(1.3 * pulse, 0.9 * pulse, 0.2 * pulse);
        drogueHaloMat.color.setHex(0x67e8f9);
        drogueHaloMat.opacity = 0.78;
        drogueHalo.scale.setScalar(10.0);
      } else {
        drogueMat.color.setRGB(1.8, 1.25, 0.25);
        pdlMat.color.setRGB(0.45, 0.95, 1.35);
        drogueHaloMat.color.setHex(0xfbbf24);
        drogueHaloMat.opacity = 0.45;
        drogueHalo.scale.setScalar(7.5);
      }
    },

    dispose(): void {
      scene.remove(root);
      disposeObjectTree(root);
      fuselageMat.dispose();
      trimMat.dispose();
      darkMetalMat.dispose();
      glassMat.dispose();
      redNavMat.dispose();
      greenNavMat.dispose();
      strobeMat.dispose();
      beaconMat.dispose();
      drogueMat.dispose();
      pdlMat.dispose();
      drogueHaloMat.dispose();
      strobeHaloMat.dispose();
      wingGeo.dispose();
      podGeo.dispose();
      pylonGeo.dispose();
      navGeo.dispose();
      boomGeo.dispose();
      basketGeo.dispose();
      ringGeo.dispose();
    },
  };
}
