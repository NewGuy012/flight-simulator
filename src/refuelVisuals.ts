import * as THREE from 'three';
import { setCraftOrientation } from './math';
import { createExtrudedShape, createNavLightMaterials, disposeObjectTree, makeHaloMat } from './meshUtils';
import { TANKER_DROGUE_LOCAL, type RefuelState } from './refuel';
import type { ProceduralTextures } from './textures';

interface RefuelVisuals {
  setVisible(visible: boolean): void;
  update(refuel: RefuelState, renderLagSec?: number): void;
  dispose(): void;
}

export function createRefuelVisuals(scene: THREE.Scene, textures: ProceduralTextures): RefuelVisuals {
  const root = new THREE.Group();
  root.visible = false;
  scene.add(root);

  const fuselageMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.44, metalness: 0.25 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.4, metalness: 0.2 });
  const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.7 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.14, metalness: 0.55 });
  const { redNavMat, greenNavMat, strobeMat } = createNavLightMaterials(4.4);
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  const drogueMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, side: THREE.DoubleSide });
  const pdlMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const drogueHaloMat = makeHaloMat(textures.glowHalo, 0xfbbf24, 0.65);
  const strobeHaloMat = makeHaloMat(textures.glowHalo, 0xf8fafc, 0.75);

  // Heavy KC-135 tanker fuselage (~36 m long) with rounded nose dome & castShadow
  const fuse = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 1.65, 30.0, 16), fuselageMat);
  fuse.rotation.x = Math.PI / 2;
  fuse.castShadow = true;
  const nose = new THREE.Mesh(new THREE.SphereGeometry(1.75, 16, 12), fuselageMat);
  nose.scale.set(1, 0.94, 2.45);
  nose.position.set(0, -0.08, -15.0);
  nose.castShadow = true;
  const tailCone = new THREE.Mesh(new THREE.ConeGeometry(1.65, 5.4, 16), fuselageMat);
  tailCone.rotation.x = Math.PI / 2;
  tailCone.position.set(0, 0.18, 17.7);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.46, 1.45), glassMat);
  visor.position.set(0, 0.72, -15.4);
  visor.rotation.x = 0.14;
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
    'horizontal',
    true,
  );
  const wing = new THREE.Mesh(wingGeo, fuselageMat);
  wing.position.set(0, -0.35, -1.2);
  wing.castShadow = true;
  root.add(wing);

  // Swept vertical & horizontal tail surfaces
  const vTailGeo = createExtrudedShape(
    [
      [0, 0],
      [2.4, 6.0],
      [4.4, 6.0],
      [4.6, 0],
    ],
    0.3,
    'vertical',
  );
  const vTail = new THREE.Mesh(vTailGeo, fuselageMat);
  vTail.position.set(0, 1.35, 11.4);
  vTail.castShadow = true;
  const tailBand = new THREE.Mesh(new THREE.BoxGeometry(0.34, 1.05, 2.75), trimMat);
  tailBand.position.set(0, 5.9, 14.3);
  const hTailGeo = createExtrudedShape(
    [
      [-1.1, -0.6],
      [-5.9, 1.4],
      [-5.9, 2.5],
      [5.9, 2.5],
      [5.9, 1.4],
      [1.1, -0.6],
    ],
    0.22,
    'horizontal',
  );
  const hTail = new THREE.Mesh(hTailGeo, fuselageMat);
  hTail.position.set(0, 0.75, 13.8);
  root.add(vTail, tailBand, hTail);

  // Four underwing turbofan pods with silver inlet lip rings
  const podGeo = new THREE.CylinderGeometry(0.68, 0.62, 3.8, 12);
  podGeo.rotateX(Math.PI / 2);
  const intakeRingGeo = new THREE.TorusGeometry(0.66, 0.08, 8, 14);
  const pylonGeo = new THREE.BoxGeometry(0.24, 0.9, 2.2);
  for (const [px, pz] of [
    [-6.2, -0.6],
    [-11.2, 2.6],
    [6.2, -0.6],
    [11.2, 2.6],
  ] as const) {
    const pod = new THREE.Mesh(podGeo, darkMetalMat);
    pod.position.set(px, -1.25, pz);
    pod.castShadow = true;
    const lip = new THREE.Mesh(intakeRingGeo, fuselageMat);
    lip.position.set(px, -1.25, pz - 1.9);
    const pylon = new THREE.Mesh(pylonGeo, fuselageMat);
    pylon.position.set(px, -0.75, pz);
    root.add(pod, lip, pylon);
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

  // Extended flying refueling boom terminating cleanly at drogue cone apex + boom ruddervators
  const boomAnchor = new THREE.Vector3(0, -0.9, 13.8);
  const drogueLocal = new THREE.Vector3(TANKER_DROGUE_LOCAL[0], TANKER_DROGUE_LOCAL[1], TANKER_DROGUE_LOCAL[2]);
  const boomTip = new THREE.Vector3(drogueLocal.x, drogueLocal.y, drogueLocal.z - 0.82);
  const boomVec = new THREE.Vector3().copy(boomTip).sub(boomAnchor);
  const boomLen = boomVec.length();
  const boomGeo = new THREE.CylinderGeometry(0.11, 0.17, boomLen, 8);
  const boomMesh = new THREE.Mesh(boomGeo, darkMetalMat);
  boomMesh.position.copy(boomAnchor).addScaledVector(boomVec, 0.5);
  boomMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), boomVec.normalize());
  root.add(boomMesh);

  const rudGeo = new THREE.BoxGeometry(1.15, 0.06, 0.52);
  for (const side of [-1, 1] as const) {
    const rv = new THREE.Mesh(rudGeo, trimMat);
    rv.position.set(side * 0.55, drogueLocal.y + 1.05, drogueLocal.z - 3.6);
    rv.rotation.z = side * 0.45;
    rv.rotation.y = -side * 0.25;
    root.add(rv);
  }

  // High-visibility refueling drogue basket cone + glowing ring + halo
  const basketGeo = new THREE.ConeGeometry(1.15, 1.65, 14, 1, true);
  basketGeo.rotateX(-Math.PI / 2);
  const basketMesh = new THREE.Mesh(basketGeo, drogueMat);
  basketMesh.position.copy(drogueLocal);
  const ringGeo = new THREE.TorusGeometry(1.15, 0.12, 8, 20);
  const ringMesh = new THREE.Mesh(ringGeo, drogueMat);
  ringMesh.position.set(drogueLocal.x, drogueLocal.y, drogueLocal.z + 0.78);
  const drogueHalo = new THREE.Sprite(drogueHaloMat);
  drogueHalo.position.copy(drogueLocal);
  drogueHalo.scale.setScalar(8.5);
  root.add(basketMesh, ringMesh, drogueHalo);

  return {
    setVisible(visible: boolean): void {
      root.visible = visible;
    },

    update(refuel: RefuelState, renderLagSec = 0): void {
      root.visible = true;
      const t = refuel.tanker;
      root.position.copy(t.position).addScaledVector(t.velocity, renderLagSec);
      setCraftOrientation(root.quaternion, t.headingRad, 0, t.bankRad);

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
    },
  };
}
