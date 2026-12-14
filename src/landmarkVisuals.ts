import * as THREE from 'three';
import {
  BLIMP_HANGAR_SPEC,
  BRIDGE_SPEC,
  getBridgeCarPosition,
  HARBOR_STRUCTURES,
  LIGHTHOUSE_SPEC,
  SEA_ARCH_SPEC,
  type LandmarkState,
} from './landmarks';
import { clamp } from './math';
import { addBox, addMesh, disposeObjectTree, makeHaloMat } from './meshUtils';
import { AIRFIELDS, getTowerPosition } from './terrain';
import { BERMUDA_CENTER } from './weather';

interface LandmarkVisuals {
  update(lm: LandmarkState, duskNightFrac: number, fogActive: boolean): void;
  dispose(): void;
}

export function createLandmarkVisuals(
  scene: THREE.Scene,
  glowTexture: THREE.CanvasTexture,
): LandmarkVisuals {
  const root = new THREE.Group();

  // 1. East Strait Suspension Bridge
  const bridgeGroup = new THREE.Group();
  bridgeGroup.position.set(BRIDGE_SPEC.midX, 0, BRIDGE_SPEC.midZ);
  bridgeGroup.rotation.y = BRIDGE_SPEC.headingRad;

  const towerSteelMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.45, metalness: 0.55 });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.78, metalness: 0.18 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.86, metalness: 0.05 });
  const centerStripeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  const redBeaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  redBeaconMat.color.setRGB(4.0, 0.45, 0.35);
  const redHaloMat = makeHaloMat(glowTexture, 0xf87171, 0.8, true);

  // Main deck + center line
  addBox(bridgeGroup, BRIDGE_SPEC.deckWidth, 2.8, BRIDGE_SPEC.length, deckMat, 0, BRIDGE_SPEC.deckY - 1.2, 0, false, true);
  addBox(bridgeGroup, 0.55, 0.1, BRIDGE_SPEC.length - 10, centerStripeMat, 0, BRIDGE_SPEC.deckY + 0.26, 0);

  // Twin suspension towers & piers
  const bridgeBaseGeo = new THREE.BoxGeometry(26, 18, 12);
  const bridgeTowerGeo = new THREE.BoxGeometry(3.2, BRIDGE_SPEC.towerTopY - 4, 3.6);
  const bridgeBraceGeo = new THREE.BoxGeometry(19, 3.2, 2.6);
  const bridgeBeaconGeo = new THREE.SphereGeometry(0.6, 8, 8);
  for (const along of [-BRIDGE_SPEC.towerAlong, BRIDGE_SPEC.towerAlong]) {
    addMesh(bridgeGroup, bridgeBaseGeo, concreteMat, 0, -2, along);
    for (const lat of [-9.5, 9.5]) {
      addMesh(bridgeGroup, bridgeTowerGeo, towerSteelMat, lat, (BRIDGE_SPEC.towerTopY - 4) * 0.5 + 2, along, true, false);
      addMesh(bridgeGroup, bridgeBeaconGeo, redBeaconMat, lat, BRIDGE_SPEC.towerTopY + 0.8, along);
      const sp = new THREE.Sprite(redHaloMat);
      sp.position.set(lat, BRIDGE_SPEC.towerTopY + 0.8, along);
      sp.scale.setScalar(18);
      bridgeGroup.add(sp);
    }
    for (const braceY of [42, 76, 114]) {
      addMesh(bridgeGroup, bridgeBraceGeo, towerSteelMat, 0, braceY, along);
    }
  }

  // Suspension cables & vertical hangers (single LineSegments draw call)
  const cablePositions: number[] = [];
  const sampleCableY = (z: number): number => {
    const absZ = Math.abs(z);
    const towerZ = BRIDGE_SPEC.towerAlong;
    if (absZ <= towerZ) {
      const frac = absZ / towerZ;
      return BRIDGE_SPEC.deckY + 6 + (BRIDGE_SPEC.towerTopY - BRIDGE_SPEC.deckY - 8) * frac * frac;
    }
    const sideLen = BRIDGE_SPEC.length * 0.5 - towerZ;
    const sideFrac = clamp((absZ - towerZ) / Math.max(1, sideLen), 0, 1);
    return BRIDGE_SPEC.towerTopY - 2 - (BRIDGE_SPEC.towerTopY - BRIDGE_SPEC.deckY - 4) * Math.pow(sideFrac, 0.85);
  };
  const cableSteps = 36;
  const halfLen = BRIDGE_SPEC.length * 0.5;
  for (const lat of [-9.5, 9.5]) {
    for (let i = 0; i < cableSteps; i++) {
      const z0 = -halfLen + (i / cableSteps) * BRIDGE_SPEC.length;
      const z1 = -halfLen + ((i + 1) / cableSteps) * BRIDGE_SPEC.length;
      const y0 = sampleCableY(z0);
      const y1 = sampleCableY(z1);
      cablePositions.push(lat, y0, z0, lat, y1, z1);
      if (i % 2 === 0 && y0 > BRIDGE_SPEC.deckY + 2) {
        cablePositions.push(lat, BRIDGE_SPEC.deckY, z0, lat, y0, z0);
      }
    }
  }
  const cableGeo = new THREE.BufferGeometry();
  cableGeo.setAttribute('position', new THREE.Float32BufferAttribute(cablePositions, 3));
  const cableMat = new THREE.LineBasicMaterial({ color: 0x94a3b8 });
  bridgeGroup.add(new THREE.LineSegments(cableGeo, cableMat));

  // Deck street lamps (twinkle at sunset/night)
  const lampCount = 28;
  const lampGeo = new THREE.BoxGeometry(0.9, 0.9, 0.9);
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  const bridgeLampMesh = new THREE.InstancedMesh(lampGeo, lampMat, lampCount);
  const lampDummy = new THREE.Object3D();
  for (let i = 0; i < lampCount; i++) {
    const z = -halfLen + ((i + 0.5) / lampCount) * BRIDGE_SPEC.length;
    lampDummy.position.set(i % 2 === 0 ? -8.4 : 8.4, BRIDGE_SPEC.deckY + 4.5, z);
    lampDummy.updateMatrix();
    bridgeLampMesh.setMatrixAt(i, lampDummy.matrix);
  }
  bridgeLampMesh.instanceMatrix.needsUpdate = true;
  bridgeGroup.add(bridgeLampMesh);
  root.add(bridgeGroup);

  // Moving bridge vehicles (world-space InstancedMeshes for chassis + headlights)
  const carBodyMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(2.1, 1.4, 4.4),
    new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45, metalness: 0.35 }),
    BRIDGE_SPEC.carCount,
  );
  const carHeadMat = new THREE.MeshBasicMaterial({ color: 0xfff7d6 });
  carHeadMat.color.setRGB(3.0, 2.7, 1.9);
  const carHeadMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 0.5, 0.4), carHeadMat, BRIDGE_SPEC.carCount);
  const carDummy = new THREE.Object3D();
  const carPos = { x: 0, y: 0, z: 0, fwdSign: 1 };
  root.add(carBodyMesh, carHeadMesh);

  // 2. Ridge SE Coastal Sea Arch
  const archGroup = new THREE.Group();
  archGroup.position.set(SEA_ARCH_SPEC.cx, 0, SEA_ARCH_SPEC.cz);
  archGroup.rotation.y = SEA_ARCH_SPEC.headingRad;
  const basaltMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.92, metalness: 0.04 });
  const surfMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.45 });
  const archUpperPierGeo = new THREE.BoxGeometry(14, 54, 24);
  const archLowerPierGeo = new THREE.BoxGeometry(18, 22, 26);
  const archFoamGeo = new THREE.RingGeometry(11, 16, 16);
  for (const side of [-1, 1]) {
    addMesh(archGroup, archUpperPierGeo, basaltMat, side * 31, 16, 0, true, true);
    addMesh(archGroup, archLowerPierGeo, basaltMat, side * 32, 0, 0, false, true);
    const foam = addMesh(archGroup, archFoamGeo, surfMat, side * 31, 0.3, 0);
    foam.rotation.x = -Math.PI * 0.5;
  }
  addBox(archGroup, 68, 14, 22, basaltMat, 0, SEA_ARCH_SPEC.clearHeight + 7, 0, true, true);
  addBox(archGroup, 42, 8, 18, basaltMat, 0, SEA_ARCH_SPEC.clearHeight + 13, 0, true, true);
  root.add(archGroup);

  // 3. Coastal Lighthouse on Valley NW headland
  const lhGroup = new THREE.Group();
  lhGroup.position.set(LIGHTHOUSE_SPEC.cx, LIGHTHOUSE_SPEC.baseY, LIGHTHOUSE_SPEC.cz);
  const lhWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.65 });
  const lhRedMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.65 });
  const lhDarkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.5 });
  addMesh(lhGroup, new THREE.CylinderGeometry(6.5, 7.5, 6, 12), concreteMat, 0, 1, 0, true, true);
  addMesh(lhGroup, new THREE.CylinderGeometry(4.8, 5.6, 10, 12), lhWhiteMat, 0, 9, 0, true, true);
  addMesh(lhGroup, new THREE.CylinderGeometry(4.0, 4.8, 10, 12), lhRedMat, 0, 19, 0, true, true);
  addMesh(lhGroup, new THREE.CylinderGeometry(3.4, 4.0, 9, 12), lhWhiteMat, 0, 28.5, 0, true, true);
  addMesh(lhGroup, new THREE.CylinderGeometry(4.8, 4.6, 1.4, 12), lhDarkMat, 0, 33.4, 0, true, true);
  addMesh(lhGroup, new THREE.ConeGeometry(4.2, 4.0, 12), lhRedMat, 0, 38.2, 0);

  const lhLampMat = new THREE.MeshBasicMaterial({ color: 0xfef3c7 });
  lhLampMat.color.setRGB(3.5, 3.2, 2.0);
  addMesh(lhGroup, new THREE.SphereGeometry(2.1, 10, 10), lhLampMat, 0, 35.6, 0);

  const lhPivot = new THREE.Group();
  lhPivot.position.set(0, 35.6, 0);
  const lhBeamMat = new THREE.MeshBasicMaterial({
    color: 0xfef08a,
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const lhBeamGeo = new THREE.ConeGeometry(42, 340, 14, 1, true);
  lhBeamGeo.translate(0, -170, 0);
  lhBeamGeo.rotateX(Math.PI * 0.5);
  lhPivot.add(new THREE.Mesh(lhBeamGeo, lhBeamMat));
  lhGroup.add(lhPivot);
  root.add(lhGroup);

  // 4. Twinkling Harbor Villages (InstancedMesh cottages, roofs, piers, window glows)
  const cottages = HARBOR_STRUCTURES.filter((h) => h.kind === 'cottage');
  const piers = HARBOR_STRUCTURES.filter((h) => h.kind === 'pier');
  const cottageWallMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(9.5, 5.2, 8.0),
    new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.85 }),
    cottages.length,
  );
  const cottageRoofMesh = new THREE.InstancedMesh(
    new THREE.ConeGeometry(7.2, 3.2, 4),
    new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.82 }),
    cottages.length,
  );
  const cottageLampMat = new THREE.MeshBasicMaterial({ color: 0xfde047 });
  const cottageLampMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.4, 1.4, 8.25), cottageLampMat, cottages.length);

  for (let i = 0; i < cottages.length; i++) {
    const c = cottages[i];
    lampDummy.position.set(c.x, c.y + 1.8, c.z);
    lampDummy.rotation.set(0, c.rotY, 0);
    lampDummy.updateMatrix();
    cottageWallMesh.setMatrixAt(i, lampDummy.matrix);
    cottageLampMesh.setMatrixAt(i, lampDummy.matrix);
    lampDummy.position.set(c.x, c.y + 5.9, c.z);
    lampDummy.rotation.set(0, c.rotY + Math.PI * 0.25, 0);
    lampDummy.updateMatrix();
    cottageRoofMesh.setMatrixAt(i, lampDummy.matrix);
  }
  cottageWallMesh.instanceMatrix.needsUpdate = true;
  cottageRoofMesh.instanceMatrix.needsUpdate = true;
  cottageLampMesh.instanceMatrix.needsUpdate = true;

  const pierMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(7.5, 1.2, 26),
    new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.9 }),
    Math.max(1, piers.length),
  );
  for (let i = 0; i < piers.length; i++) {
    const p = piers[i];
    lampDummy.position.set(p.x, p.y - 0.5, p.z);
    lampDummy.rotation.set(0, p.rotY, 0);
    lampDummy.updateMatrix();
    pierMesh.setMatrixAt(i, lampDummy.matrix);
  }
  pierMesh.instanceMatrix.needsUpdate = true;
  root.add(cottageWallMesh, cottageRoofMesh, cottageLampMesh, pierMesh);

  // 5. Outer SW Island Open-Ended Blimp Hangar
  const blimpGroup = new THREE.Group();
  blimpGroup.position.set(BLIMP_HANGAR_SPEC.cx, BLIMP_HANGAR_SPEC.floorY, BLIMP_HANGAR_SPEC.cz);
  const hangarWallMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.6, metalness: 0.4 });
  const hangarRoofMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.5, metalness: 0.5 });
  const hangarLightMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  hangarLightMat.color.setRGB(2.6, 1.8, 0.6);
  // Anchor plinth firmly down into sloped island
  addBox(blimpGroup, BLIMP_HANGAR_SPEC.width + 10, 14, BLIMP_HANGAR_SPEC.length + 12, concreteMat, 0, -7, 0, false, true);
  addBox(blimpGroup, 4, BLIMP_HANGAR_SPEC.height, BLIMP_HANGAR_SPEC.length, hangarWallMat, -BLIMP_HANGAR_SPEC.width * 0.5, BLIMP_HANGAR_SPEC.height * 0.5, 0, true, true);
  addBox(blimpGroup, 4, BLIMP_HANGAR_SPEC.height, BLIMP_HANGAR_SPEC.length, hangarWallMat, BLIMP_HANGAR_SPEC.width * 0.5, BLIMP_HANGAR_SPEC.height * 0.5, 0, true, true);
  addBox(blimpGroup, BLIMP_HANGAR_SPEC.width + 6, 4.5, BLIMP_HANGAR_SPEC.length, hangarRoofMat, 0, BLIMP_HANGAR_SPEC.height + 1.5, 0, true, true);
  for (const side of [-1, 1]) {
    addBox(blimpGroup, 0.8, 0.9, BLIMP_HANGAR_SPEC.length - 6, hangarLightMat, side * (BLIMP_HANGAR_SPEC.width * 0.5 - 2.3), BLIMP_HANGAR_SPEC.height - 2.5, 0);
  }
  root.add(blimpGroup);

  // 6. Bermuda Phantom Ghost Ship (translucent wireframe carrier silhouette)
  const ghostGroup = new THREE.Group();
  const ghostMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    wireframe: true,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  addBox(ghostGroup, 36, 10, 210, ghostMat, 0, 5, 0);
  addBox(ghostGroup, 44, 1.5, 220, ghostMat, 0, 12, 0);
  addBox(ghostGroup, 8, 16, 22, ghostMat, 14, 20, -10);
  ghostGroup.visible = false;
  root.add(ghostGroup);

  // 7. Valley Tower Aldis Light-Gun Beam (Squawk 7600)
  const aldisPivot = new THREE.Group();
  aldisPivot.position.set(...getTowerPosition(AIRFIELDS[0]));
  const aldisMat = new THREE.MeshBasicMaterial({
    color: 0x4ade80,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const aldisGeo = new THREE.ConeGeometry(8, 220, 12, 1, true);
  aldisGeo.translate(0, -110, 0);
  aldisGeo.rotateX(-Math.PI * 0.5);
  aldisPivot.add(new THREE.Mesh(aldisGeo, aldisMat));
  aldisPivot.visible = false;
  root.add(aldisPivot);

  scene.add(root);

  return {
    update(lm: LandmarkState, duskNightFrac: number, fogActive: boolean): void {
      const nightGlow = clamp(duskNightFrac, 0, 1);

      // Moving bridge vehicles
      const carHeading = BRIDGE_SPEC.headingRad;
      for (let i = 0; i < BRIDGE_SPEC.carCount; i++) {
        getBridgeCarPosition(i, lm.elapsedSec, carPos);
        carDummy.position.set(carPos.x, carPos.y, carPos.z);
        carDummy.rotation.set(0, carPos.fwdSign > 0 ? carHeading : carHeading + Math.PI, 0);
        carDummy.updateMatrix();
        carBodyMesh.setMatrixAt(i, carDummy.matrix);

        const fwdOff = 2.35 * carPos.fwdSign;
        carDummy.position.set(
          carPos.x + BRIDGE_SPEC.dirX * fwdOff,
          carPos.y - 0.1,
          carPos.z + BRIDGE_SPEC.dirZ * fwdOff,
        );
        carDummy.updateMatrix();
        carHeadMesh.setMatrixAt(i, carDummy.matrix);
      }
      carBodyMesh.instanceMatrix.needsUpdate = true;
      carHeadMesh.instanceMatrix.needsUpdate = true;
      carHeadMesh.visible = nightGlow > 0.15;

      // Lamp brightness scales smoothly at dusk/night
      const lampScale = 0.25 + nightGlow * 2.4;
      lampMat.color.setRGB(lampScale * 1.1, lampScale * 0.95, lampScale * 0.45);
      cottageLampMat.color.setRGB(lampScale * 1.1, lampScale * 0.85, lampScale * 0.3);

      // Lighthouse rotation + beam opacity
      lhPivot.rotation.y = lm.lighthouseAzimuthRad;
      const beamVis = Math.max(nightGlow * 0.22, fogActive ? 0.18 : 0.03);
      lhBeamMat.opacity = beamVis;

      // Bermuda phantom ghost carrier shimmer
      ghostGroup.visible = lm.inBermuda;
      if (lm.inBermuda) {
        const gAngle = lm.ghostAngleRad;
        ghostGroup.position.set(
          BERMUDA_CENTER.x + Math.cos(gAngle) * 340,
          12 + Math.sin(lm.elapsedSec * 1.4) * 2.5,
          BERMUDA_CENTER.z + Math.sin(gAngle) * 340,
        );
        ghostGroup.rotation.y = -gAngle;
        ghostMat.opacity = 0.24 + 0.18 * Math.sin(lm.elapsedSec * 3.1);
      }

      // Valley Tower Aldis light gun
      if (lm.aldisColor !== 'none') {
        aldisPivot.visible = true;
        aldisMat.color.setHex(lm.aldisColor === 'green' ? 0x4ade80 : 0xf87171);
        aldisPivot.lookAt(lm.aldisTargetPos);
      } else {
        aldisPivot.visible = false;
      }
    },

    dispose(): void {
      scene.remove(root);
      disposeObjectTree(root);
    },
  };
}
