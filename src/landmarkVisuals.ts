import * as THREE from 'three';
import {
  BLIMP_HANGAR_SPEC,
  BRIDGE_SPEC,
  CIVILIZATION_TOWERS,
  getBridgeCarPosition,
  getScenicRoadCarPosition,
  HARBOR_STRUCTURES,
  LIGHTHOUSE_SPEC,
  MOORED_BOATS,
  OUTPOST_STRUCTURES,
  SCENIC_ROAD_CAR_COUNT,
  SCENIC_ROADS,
  SEA_ARCH_SPEC,
  type LandmarkState,
} from './landmarks';
import { clamp, lerp } from './math';
import {
  addBox,
  addMesh,
  createRibbonGeometry,
  disposeObjectTree,
  makeHaloMat,
  pushRibbonQuad,
  type RibbonBuffers,
} from './meshUtils';
import { AIRFIELDS, getTerrainHeight, getTowerPosition } from './terrain';
import { BERMUDA_CENTER } from './weather';

interface LandmarkVisuals {
  update(lm: LandmarkState, duskNightFrac: number, fogActive: boolean, focusPos?: THREE.Vector3): void;
  setSimpleMode(simple: boolean): void;
  setTerrainAnchor(ax: number, az: number): void;
  dispose(): void;
}

function createTunnelPortalHeadwallGeo(
  portalW: number,
  portalH: number,
  archW: number,
  archH: number,
): THREE.ExtrudeGeometry {
  const hw = portalW * 0.5;
  const aw = archW * 0.5;
  const archRise = 5.6;
  const springY = archH - archRise;
  const footDepth = 4.0;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, -footDepth);
  shape.lineTo(-aw, -footDepth);
  shape.lineTo(-aw, springY);
  for (let i = 1; i <= 12; i++) {
    const theta = Math.PI * (1 - i / 12);
    shape.lineTo(Math.cos(theta) * aw, springY + Math.sin(theta) * archRise);
  }
  shape.lineTo(aw, -footDepth);
  shape.lineTo(hw, -footDepth);
  shape.lineTo(hw, portalH);
  shape.lineTo(-hw, portalH);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 4.0, bevelEnabled: false });
  geo.translate(0, 0, -2.0);
  return geo;
}

function buildScenicRoadsGeometry(): { roadGeo: THREE.BufferGeometry; stripeGeo: THREE.BufferGeometry } {
  const roadBuf: RibbonBuffers = { pos: [], norm: [], idx: [] };
  const stripeBuf: RibbonBuffers = { pos: [], norm: [], idx: [] };

  for (const road of SCENIC_ROADS) {
    const halfW = road.widthM * 0.5;
    for (let i = 0; i < road.points.length - 1; i++) {
      const [ax, az] = road.points[i];
      const [bx, bz] = road.points[i + 1];
      const segLen = Math.max(1, road.segLengths[i]);
      const rx = -(bz - az) / segLen;
      const rz = (bx - ax) / segLen;
      const steps = Math.max(4, Math.ceil(segLen / 14));
      for (let s = 0; s < steps; s++) {
        const t0 = s / steps;
        const t1 = (s + 1) / steps;
        const x0 = lerp(ax, bx, t0);
        const z0 = lerp(az, bz, t0);
        const x1 = lerp(ax, bx, t1);
        const z1 = lerp(az, bz, t1);
        const y0 = Math.max(0.5, getTerrainHeight(x0, z0)) + 0.24;
        const y1 = Math.max(0.5, getTerrainHeight(x1, z1)) + 0.24;
        pushRibbonQuad(roadBuf, x0, y0, z0, x1, y1, z1, rx, rz, halfW);
        if (s % 2 === 0) {
          pushRibbonQuad(stripeBuf, x0, y0 + 0.06, z0, x1, y1 + 0.06, z1, rx, rz, 0.24);
        }
      }
    }
  }

  return { roadGeo: createRibbonGeometry(roadBuf), stripeGeo: createRibbonGeometry(stripeBuf) };
}

export function createLandmarkVisuals(scene: THREE.Scene, glowTexture: THREE.CanvasTexture): LandmarkVisuals {
  const root = new THREE.Group();

  // 1. East Strait Suspension Bridge + Mountain Highway Tunnel Portals
  const bridgeGroup = new THREE.Group();
  bridgeGroup.position.set(BRIDGE_SPEC.midX, 0, BRIDGE_SPEC.midZ);
  bridgeGroup.rotation.y = BRIDGE_SPEC.headingRad;

  const towerSteelMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.45, metalness: 0.55 });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.78, metalness: 0.18 });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.86, metalness: 0.05 });
  const darkBoreMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.95, metalness: 0.04 });
  const pitchBlackMat = new THREE.MeshBasicMaterial({ color: 0x04060a });
  const rockCutMat = new THREE.MeshStandardMaterial({ color: 0x454e54, roughness: 0.95, flatShading: true });
  const centerStripeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  const tunnelLampMat = new THREE.MeshBasicMaterial({ color: 0xfdba74 });
  const redBeaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  redBeaconMat.color.setRGB(4.0, 0.45, 0.35);
  const redHaloMat = makeHaloMat(glowTexture, 0xf87171, 0.8, true);

  // Main deck + centerline spanning continuously into both tunnel bores
  const deckMinAlong = BRIDGE_SPEC.valleyPortalAlong - BRIDGE_SPEC.boreDepth;
  const deckMaxAlong = BRIDGE_SPEC.ridgePortalAlong + BRIDGE_SPEC.boreDepth;
  const totalDeckLen = deckMaxAlong - deckMinAlong;
  const deckCenterAlong = (deckMinAlong + deckMaxAlong) * 0.5;
  addBox(
    bridgeGroup,
    BRIDGE_SPEC.deckWidth,
    2.8,
    totalDeckLen,
    deckMat,
    0,
    BRIDGE_SPEC.deckY - 1.2,
    deckCenterAlong,
    false,
    true,
  );
  addBox(bridgeGroup, 0.55, 0.1, totalDeckLen - 8, centerStripeMat, 0, BRIDGE_SPEC.deckY + 0.26, deckCenterAlong);

  // Wide single-bore concrete arch tunnel portals into Valley & Ridge mountainsides
  const portalHeadGeo = createTunnelPortalHeadwallGeo(
    BRIDGE_SPEC.portalWidth,
    BRIDGE_SPEC.portalHeight,
    BRIDGE_SPEC.archWidth,
    BRIDGE_SPEC.archHeight,
  );
  const portalCorniceGeo = new THREE.BoxGeometry(BRIDGE_SPEC.portalWidth + 1.8, 1.3, 4.8);
  const wingWallGeo = new THREE.BoxGeometry(2.2, 12.0, 18.0);
  const boreWallGeo = new THREE.BoxGeometry(0.8, BRIDGE_SPEC.archHeight + 0.8, BRIDGE_SPEC.boreDepth);
  const boreCeilingGeo = new THREE.BoxGeometry(BRIDGE_SPEC.archWidth + 1.6, 1.4, BRIDGE_SPEC.boreDepth);
  const boreBulkheadGeo = new THREE.BoxGeometry(BRIDGE_SPEC.archWidth + 0.4, BRIDGE_SPEC.archHeight + 0.6, 0.8);
  const tunnelLampGeo = new THREE.BoxGeometry(3.8, 0.28, 1.5);
  const cableAnchorGeo = new THREE.BoxGeometry(4.2, 6.5, 9.5);
  const overburdenGeo = new THREE.BoxGeometry(35, 9.5, 36);
  const rockShoulderGeo = new THREE.BoxGeometry(13, 16, 36);

  for (const [portalAlong, outwardSign] of [
    [BRIDGE_SPEC.valleyPortalAlong, 1],
    [BRIDGE_SPEC.ridgePortalAlong, -1],
  ] as const) {
    const faceZ = portalAlong;
    const boreMidZ = faceZ - outwardSign * (BRIDGE_SPEC.boreDepth * 0.5);
    addMesh(bridgeGroup, portalHeadGeo, concreteMat, 0, BRIDGE_SPEC.deckY, faceZ - outwardSign * 2.0, true, true);
    addMesh(
      bridgeGroup,
      portalCorniceGeo,
      concreteMat,
      0,
      BRIDGE_SPEC.deckY + BRIDGE_SPEC.portalHeight + 0.45,
      faceZ - outwardSign * 2.0,
      true,
      true,
    );
    addBox(
      bridgeGroup,
      BRIDGE_SPEC.archWidth + 2.0,
      0.85,
      0.4,
      centerStripeMat,
      0,
      BRIDGE_SPEC.deckY + BRIDGE_SPEC.archHeight + 0.85,
      faceZ + outwardSign * 0.12,
    );

    for (const side of [-1, 1] as const) {
      const wing = addMesh(
        bridgeGroup,
        wingWallGeo,
        concreteMat,
        side * 14.2,
        BRIDGE_SPEC.deckY + 2.2,
        faceZ + outwardSign * 8.4,
        true,
        true,
      );
      wing.rotation.y = side * outwardSign * 0.28;
      addMesh(
        bridgeGroup,
        boreWallGeo,
        darkBoreMat,
        side * (BRIDGE_SPEC.archWidth * 0.5 + 0.2),
        BRIDGE_SPEC.deckY + BRIDGE_SPEC.archHeight * 0.5,
        boreMidZ,
      );
      addMesh(
        bridgeGroup,
        cableAnchorGeo,
        concreteMat,
        side * 9.5,
        BRIDGE_SPEC.deckY + 0.8,
        faceZ + outwardSign * 6.0,
        true,
        true,
      );
      const shoulder = addMesh(
        bridgeGroup,
        rockShoulderGeo,
        rockCutMat,
        side * 15.8,
        BRIDGE_SPEC.deckY + 6.4,
        faceZ - outwardSign * 19.5,
        false,
        true,
      );
      shoulder.rotation.z = side * 0.24;
    }

    addMesh(bridgeGroup, boreCeilingGeo, darkBoreMat, 0, BRIDGE_SPEC.deckY + BRIDGE_SPEC.archHeight + 0.4, boreMidZ);
    addMesh(
      bridgeGroup,
      boreBulkheadGeo,
      pitchBlackMat,
      0,
      BRIDGE_SPEC.deckY + BRIDGE_SPEC.archHeight * 0.5,
      faceZ - outwardSign * (BRIDGE_SPEC.boreDepth - 0.5),
    );
    addMesh(
      bridgeGroup,
      overburdenGeo,
      rockCutMat,
      0,
      BRIDGE_SPEC.deckY + 14.8,
      faceZ - outwardSign * 19.5,
      false,
      true,
    );

    for (let li = 0; li < 4; li++) {
      addMesh(
        bridgeGroup,
        tunnelLampGeo,
        tunnelLampMat,
        0,
        BRIDGE_SPEC.deckY + BRIDGE_SPEC.archHeight - 0.35,
        faceZ - outwardSign * (3.5 + li * 6.0),
      );
    }
  }

  // Twin suspension towers & piers
  const bridgeBaseGeo = new THREE.BoxGeometry(26, 18, 12);
  const bridgeTowerGeo = new THREE.BoxGeometry(3.2, BRIDGE_SPEC.towerTopY - 4, 3.6);
  const bridgeBraceGeo = new THREE.BoxGeometry(19, 3.2, 2.6);
  const bridgeBeaconGeo = new THREE.SphereGeometry(0.6, 8, 8);
  for (const along of [-BRIDGE_SPEC.towerAlong, BRIDGE_SPEC.towerAlong]) {
    addMesh(bridgeGroup, bridgeBaseGeo, concreteMat, 0, -2, along);
    for (const lat of [-9.5, 9.5]) {
      addMesh(
        bridgeGroup,
        bridgeTowerGeo,
        towerSteelMat,
        lat,
        (BRIDGE_SPEC.towerTopY - 4) * 0.5 + 2,
        along,
        true,
        false,
      );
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

  // Suspension cables & vertical hangers anchored cleanly to portal anchorage blocks
  const cablePositions: number[] = [];
  const valleyAnchorZ = BRIDGE_SPEC.valleyPortalAlong + 6;
  const ridgeAnchorZ = BRIDGE_SPEC.ridgePortalAlong - 6;
  const sampleCableY = (z: number): number => {
    const towerZ = BRIDGE_SPEC.towerAlong;
    if (Math.abs(z) <= towerZ) {
      const frac = Math.abs(z) / towerZ;
      return BRIDGE_SPEC.deckY + 6 + (BRIDGE_SPEC.towerTopY - BRIDGE_SPEC.deckY - 8) * frac * frac;
    }
    const anchorZ = z < 0 ? valleyAnchorZ : ridgeAnchorZ;
    const sideLen = Math.abs(anchorZ) - towerZ;
    const sideFrac = clamp((Math.abs(z) - towerZ) / Math.max(1, sideLen), 0, 1);
    return BRIDGE_SPEC.towerTopY - 2 - (BRIDGE_SPEC.towerTopY - BRIDGE_SPEC.deckY - 4) * Math.pow(sideFrac, 0.85);
  };
  const cableSteps = 36;
  const cableSpan = ridgeAnchorZ - valleyAnchorZ;
  for (const lat of [-9.5, 9.5]) {
    for (let i = 0; i < cableSteps; i++) {
      const z0 = valleyAnchorZ + (i / cableSteps) * cableSpan;
      const z1 = valleyAnchorZ + ((i + 1) / cableSteps) * cableSpan;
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

  // Exposed deck street lamps (stopping outside tunnel mouths)
  const lampCount = 26;
  const lampGeo = new THREE.BoxGeometry(0.9, 0.9, 0.9);
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  const bridgeLampMesh = new THREE.InstancedMesh(lampGeo, lampMat, lampCount);
  const lampDummy = new THREE.Object3D();
  const lampMinZ = BRIDGE_SPEC.valleyPortalAlong + 10;
  const lampSpan = BRIDGE_SPEC.ridgePortalAlong - 10 - lampMinZ;
  for (let i = 0; i < lampCount; i++) {
    const z = lampMinZ + ((i + 0.5) / lampCount) * lampSpan;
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
  const carTailMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  carTailMat.color.setRGB(3.2, 0.35, 0.25);
  const carHeadMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 0.5, 0.4), carHeadMat, BRIDGE_SPEC.carCount);
  const carTailMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 0.45, 0.35), carTailMat, BRIDGE_SPEC.carCount);
  carBodyMesh.frustumCulled = false;
  carHeadMesh.frustumCulled = false;
  carTailMesh.frustumCulled = false;
  const carDummy = new THREE.Object3D();
  const carPos = { x: 0, y: 0, z: 0, fwdSign: 1 };
  root.add(carBodyMesh, carHeadMesh, carTailMesh);

  // 2. Ridge SE Coastal Sea Arch
  const archGroup = new THREE.Group();
  archGroup.position.set(SEA_ARCH_SPEC.cx, 0, SEA_ARCH_SPEC.cz);
  archGroup.rotation.y = SEA_ARCH_SPEC.headingRad;
  const basaltMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.92, metalness: 0.04 });
  const surfMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.45, depthWrite: false });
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

  // 4. Expanded Twinkling Harbor Towns (cottages, houses, warehouses, piers, streetlights)
  const cottages = HARBOR_STRUCTURES.filter((h) => h.kind === 'cottage');
  const houses = HARBOR_STRUCTURES.filter((h) => h.kind === 'house');
  const warehouses = HARBOR_STRUCTURES.filter((h) => h.kind === 'warehouse');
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
  const cottageLampMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.4, 1.4, 8.25),
    cottageLampMat,
    cottages.length,
  );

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

  const houseWallMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(11.4, 6.8, 9.2),
    new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.84 }),
    Math.max(1, houses.length),
  );
  const houseRoofMesh = new THREE.InstancedMesh(
    new THREE.ConeGeometry(8.5, 3.6, 4),
    new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.8 }),
    Math.max(1, houses.length),
  );
  const houseLampMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.6, 1.8, 9.45),
    cottageLampMat,
    Math.max(1, houses.length),
  );
  houseWallMesh.count = houses.length;
  houseRoofMesh.count = houses.length;
  houseLampMesh.count = houses.length;
  for (let i = 0; i < houses.length; i++) {
    const h = houses[i];
    lampDummy.position.set(h.x, h.y + 2.4, h.z);
    lampDummy.rotation.set(0, h.rotY, 0);
    lampDummy.updateMatrix();
    houseWallMesh.setMatrixAt(i, lampDummy.matrix);
    houseLampMesh.setMatrixAt(i, lampDummy.matrix);
    lampDummy.position.set(h.x, h.y + 7.5, h.z);
    lampDummy.rotation.set(0, h.rotY + Math.PI * 0.25, 0);
    lampDummy.updateMatrix();
    houseRoofMesh.setMatrixAt(i, lampDummy.matrix);
  }
  if (houses.length > 0) {
    houseWallMesh.instanceMatrix.needsUpdate = true;
    houseRoofMesh.instanceMatrix.needsUpdate = true;
    houseLampMesh.instanceMatrix.needsUpdate = true;
  }

  const whWallMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(15.2, 6.2, 11.4),
    new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.88 }),
    Math.max(1, warehouses.length),
  );
  const whRoofMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(16.0, 1.2, 12.2),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.78 }),
    Math.max(1, warehouses.length),
  );
  whWallMesh.count = warehouses.length;
  whRoofMesh.count = warehouses.length;
  for (let i = 0; i < warehouses.length; i++) {
    const w = warehouses[i];
    lampDummy.position.set(w.x, w.y + 2.2, w.z);
    lampDummy.rotation.set(0, w.rotY, 0);
    lampDummy.updateMatrix();
    whWallMesh.setMatrixAt(i, lampDummy.matrix);
    lampDummy.position.set(w.x, w.y + 5.7, w.z);
    lampDummy.updateMatrix();
    whRoofMesh.setMatrixAt(i, lampDummy.matrix);
  }
  if (warehouses.length > 0) {
    whWallMesh.instanceMatrix.needsUpdate = true;
    whRoofMesh.instanceMatrix.needsUpdate = true;
  }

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

  // Village waterfront streetlights along town roads & piers
  const townLampSpots = HARBOR_STRUCTURES.filter((_, i) => i % 2 === 0);
  const townPostMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.14, 0.2, 5.2, 5),
    concreteMat,
    Math.max(1, townLampSpots.length),
  );
  const townBulbMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.45, 6, 6),
    lampMat,
    Math.max(1, townLampSpots.length),
  );
  townPostMesh.count = townLampSpots.length;
  townBulbMesh.count = townLampSpots.length;
  for (let i = 0; i < townLampSpots.length; i++) {
    const h = townLampSpots[i];
    const px = h.x + 6.5;
    const pz = h.z + 5.5;
    const py = h.kind === 'pier' ? h.y + 0.1 : Math.max(2.0, getTerrainHeight(px, pz));
    lampDummy.position.set(px, py + 2.5, pz);
    lampDummy.rotation.set(0, 0, 0);
    lampDummy.updateMatrix();
    townPostMesh.setMatrixAt(i, lampDummy.matrix);
    lampDummy.position.set(px, py + 5.2, pz);
    lampDummy.updateMatrix();
    townBulbMesh.setMatrixAt(i, lampDummy.matrix);
  }
  if (townLampSpots.length > 0) {
    townPostMesh.instanceMatrix.needsUpdate = true;
    townBulbMesh.instanceMatrix.needsUpdate = true;
  }

  root.add(
    cottageWallMesh,
    cottageRoofMesh,
    cottageLampMesh,
    houseWallMesh,
    houseRoofMesh,
    houseLampMesh,
    whWallMesh,
    whRoofMesh,
    pierMesh,
    townPostMesh,
    townBulbMesh,
  );

  // 4b. Backcountry Cabins, Emerald Tarn A-frames & Wooden Dock
  const cabins = OUTPOST_STRUCTURES.filter((o) => o.kind !== 'dock');
  const docks = OUTPOST_STRUCTURES.filter((o) => o.kind === 'dock');
  const timberMat = new THREE.MeshStandardMaterial({ color: 0x7c4a26, roughness: 0.9 });
  const aframeRoofMat = new THREE.MeshStandardMaterial({ color: 0x1e3a2f, roughness: 0.85 });
  const cabinWallMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(8.2, 4.4, 7.2),
    timberMat,
    Math.max(1, cabins.length),
  );
  const cabinRoofMesh = new THREE.InstancedMesh(
    new THREE.ConeGeometry(6.8, 4.6, 4),
    aframeRoofMat,
    Math.max(1, cabins.length),
  );
  const cabinGlowMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.5, 1.4, 7.45),
    cottageLampMat,
    Math.max(1, cabins.length),
  );
  cabinWallMesh.count = cabins.length;
  cabinRoofMesh.count = cabins.length;
  cabinGlowMesh.count = cabins.length;
  for (let i = 0; i < cabins.length; i++) {
    const c = cabins[i];
    const isAframe = c.kind === 'aframe';
    lampDummy.position.set(c.x, c.y + (isAframe ? 1.0 : 1.8), c.z);
    lampDummy.rotation.set(0, c.rotY, 0);
    lampDummy.scale.set(1, isAframe ? 0.55 : 1, 1);
    lampDummy.updateMatrix();
    cabinWallMesh.setMatrixAt(i, lampDummy.matrix);
    cabinGlowMesh.setMatrixAt(i, lampDummy.matrix);
    lampDummy.position.set(c.x, c.y + (isAframe ? 3.8 : 5.4), c.z);
    lampDummy.rotation.set(0, c.rotY + Math.PI * 0.25, 0);
    lampDummy.scale.set(1, isAframe ? 1.45 : 0.85, 1);
    lampDummy.updateMatrix();
    cabinRoofMesh.setMatrixAt(i, lampDummy.matrix);
  }
  lampDummy.scale.setScalar(1);
  if (cabins.length > 0) {
    cabinWallMesh.instanceMatrix.needsUpdate = true;
    cabinRoofMesh.instanceMatrix.needsUpdate = true;
    cabinGlowMesh.instanceMatrix.needsUpdate = true;
  }
  const dockMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(4.5, 0.9, 18),
    new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.9 }),
    Math.max(1, docks.length),
  );
  dockMesh.count = docks.length;
  for (let i = 0; i < docks.length; i++) {
    const d = docks[i];
    lampDummy.position.set(d.x, d.y, d.z);
    lampDummy.rotation.set(0, d.rotY, 0);
    lampDummy.updateMatrix();
    dockMesh.setMatrixAt(i, lampDummy.matrix);
  }
  if (docks.length > 0) dockMesh.instanceMatrix.needsUpdate = true;
  root.add(cabinWallMesh, cabinRoofMesh, cabinGlowMesh, dockMesh);

  // 4c. Moored Harbor & Tarn Boats (gently bobbing in update())
  const boatHullMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(2.6, 1.3, 8.2),
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.6 }),
    MOORED_BOATS.length,
  );
  const boatCabinMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.9, 1.1, 3.0),
    new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.65 }),
    MOORED_BOATS.length,
  );
  const sailBoats = MOORED_BOATS.filter((b) => b.kind === 'sail');
  const boatMastMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.1, 0.12, 8.8, 5),
    concreteMat,
    Math.max(1, sailBoats.length),
  );
  boatMastMesh.count = sailBoats.length;
  root.add(boatHullMesh, boatCabinMesh, boatMastMesh);

  // 4d. Tall Mountain Lookouts, Summit Relay Towers & Coastal Wind Turbines
  const relayRedMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.6 });
  const relayWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.55 });
  const turbineMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.45, metalness: 0.15 });
  const strobeBeaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  strobeBeaconMat.color.setRGB(4.5, 0.45, 0.3);
  const towerBeaconHalos: { sprite: THREE.Sprite; phase: number }[] = [];
  const turbineRotors: { group: THREE.Group; phase: number }[] = [];
  const turbineBladeGeo = new THREE.BoxGeometry(1.25, 20.5, 0.28);
  turbineBladeGeo.translate(0, 10.6, 0);

  for (let i = 0; i < CIVILIZATION_TOWERS.length; i++) {
    const t = CIVILIZATION_TOWERS[i];
    const tg = new THREE.Group();
    tg.position.set(t.x, t.y, t.z);
    if (t.kind === 'lookout') {
      for (const lx of [-1.8, 1.8]) {
        for (const lz of [-1.8, 1.8]) {
          addBox(tg, 0.45, 10.2, 0.45, timberMat, lx, 5.1, lz, true, false);
        }
      }
      addBox(tg, 6.4, 0.4, 6.4, timberMat, 0, 10.2, 0, true, true);
      addBox(tg, 4.4, 2.8, 4.4, timberMat, 0, 11.7, 0, true, false);
      addBox(tg, 4.6, 1.3, 4.6, cottageLampMat, 0, 12.1, 0);
      const roof = addMesh(tg, new THREE.ConeGeometry(3.8, 1.9, 4), aframeRoofMat, 0, 13.8, 0, true, false);
      roof.rotation.y = Math.PI * 0.25;
    } else if (t.kind === 'relay') {
      addMesh(tg, new THREE.BoxGeometry(5.6, 2.6, 5.6), concreteMat, 0, 0.6, 0, false, true);
      for (let seg = 0; seg < 6; seg++) {
        const yMid = 3.0 + seg * 5.2;
        const rBot = 1.65 - seg * 0.18;
        const rTop = 1.47 - seg * 0.18;
        addMesh(
          tg,
          new THREE.CylinderGeometry(rTop, rBot, 5.2, 6),
          seg % 2 === 0 ? relayRedMat : relayWhiteMat,
          0,
          yMid,
          0,
          true,
          false,
        );
      }
      addBox(tg, 4.2, 0.4, 0.4, relayWhiteMat, 0, 26, 0);
      addMesh(tg, new THREE.CylinderGeometry(0.95, 0.95, 0.7, 8), relayWhiteMat, -1.6, 26.2, 0.5).rotation.x =
        Math.PI * 0.5;
      addMesh(tg, new THREE.CylinderGeometry(0.95, 0.95, 0.7, 8), relayWhiteMat, 1.6, 26.2, -0.5).rotation.x =
        Math.PI * 0.5;
      addMesh(tg, bridgeBeaconGeo, strobeBeaconMat, 0, 34.4, 0);
      const sp = new THREE.Sprite(redHaloMat);
      sp.position.set(0, 34.4, 0);
      sp.scale.setScalar(16);
      tg.add(sp);
      towerBeaconHalos.push({ sprite: sp, phase: i * 1.4 });
    } else {
      // Coastal wind turbine (hub at 46 m, 21 m blades)
      addMesh(tg, new THREE.CylinderGeometry(1.1, 2.3, 46, 10), turbineMat, 0, 23, 0, true, false);
      const yawGroup = new THREE.Group();
      yawGroup.position.set(0, 46.2, 0);
      yawGroup.rotation.y = 0.55;
      addBox(yawGroup, 2.6, 2.4, 6.2, turbineMat, 0, 0, 0.8, true, false);
      addMesh(yawGroup, bridgeBeaconGeo, strobeBeaconMat, 0, 1.6, 2.4);
      const sp = new THREE.Sprite(redHaloMat);
      sp.position.set(0, 1.6, 2.4);
      sp.scale.setScalar(14);
      yawGroup.add(sp);
      towerBeaconHalos.push({ sprite: sp, phase: i * 1.7 });

      const rotorGroup = new THREE.Group();
      rotorGroup.position.set(0, 0, -2.5);
      addMesh(rotorGroup, new THREE.ConeGeometry(1.1, 2.2, 8), turbineMat, 0, 0, -0.8).rotation.x = -Math.PI * 0.5;
      for (let b = 0; b < 3; b++) {
        const blade = new THREE.Mesh(turbineBladeGeo, turbineMat);
        blade.rotation.z = (b * Math.PI * 2) / 3;
        blade.castShadow = true;
        rotorGroup.add(blade);
      }
      yawGroup.add(rotorGroup);
      tg.add(yawGroup);
      turbineRotors.push({ group: rotorGroup, phase: i * 1.1 });
    }
    root.add(tg);
  }

  // 4e. Scenic Valley & Ridge Roads + Moving Road Traffic
  const { roadGeo, stripeGeo } = buildScenicRoadsGeometry();
  const roadAsphaltMat = new THREE.MeshStandardMaterial({
    color: 0x2b313a,
    roughness: 0.9,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const roadStripeMat = new THREE.MeshBasicMaterial({
    color: 0xfacc15,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  root.add(new THREE.Mesh(roadGeo, roadAsphaltMat), new THREE.Mesh(stripeGeo, roadStripeMat));

  const roadCarBodyMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(2.0, 1.35, 4.2),
    new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.5, metalness: 0.3 }),
    SCENIC_ROAD_CAR_COUNT,
  );
  const roadCarHeadMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.5, 0.45, 0.4),
    carHeadMat,
    SCENIC_ROAD_CAR_COUNT,
  );
  const roadCarTailMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.5, 0.4, 0.35),
    carTailMat,
    SCENIC_ROAD_CAR_COUNT,
  );
  roadCarBodyMesh.frustumCulled = false;
  roadCarHeadMesh.frustumCulled = false;
  roadCarTailMesh.frustumCulled = false;
  const roadCarColors = [0xe2e8f0, 0x3b82f6, 0xef4444, 0x10b981, 0xf59e0b, 0x475569];
  const rColor = new THREE.Color();
  for (let i = 0; i < SCENIC_ROAD_CAR_COUNT; i++) {
    rColor.setHex(roadCarColors[i % roadCarColors.length]);
    roadCarBodyMesh.setColorAt(i, rColor);
  }
  if (roadCarBodyMesh.instanceColor) roadCarBodyMesh.instanceColor.needsUpdate = true;
  const roadCarPos = { x: 0, y: 0, z: 0, headingRad: 0, dirX: 0, dirZ: 1 };
  root.add(roadCarBodyMesh, roadCarHeadMesh, roadCarTailMesh);

  // 5. Outer SW Island Open-Ended Blimp Hangar
  const blimpGroup = new THREE.Group();
  blimpGroup.position.set(BLIMP_HANGAR_SPEC.cx, BLIMP_HANGAR_SPEC.floorY, BLIMP_HANGAR_SPEC.cz);
  const hangarWallMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.6, metalness: 0.4 });
  const hangarRoofMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.5, metalness: 0.5 });
  const hangarLightMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  hangarLightMat.color.setRGB(2.6, 1.8, 0.6);
  // Anchor plinth firmly down into sloped island
  addBox(
    blimpGroup,
    BLIMP_HANGAR_SPEC.width + 10,
    14,
    BLIMP_HANGAR_SPEC.length + 12,
    concreteMat,
    0,
    -7,
    0,
    false,
    true,
  );
  addBox(
    blimpGroup,
    4,
    BLIMP_HANGAR_SPEC.height,
    BLIMP_HANGAR_SPEC.length,
    hangarWallMat,
    -BLIMP_HANGAR_SPEC.width * 0.5,
    BLIMP_HANGAR_SPEC.height * 0.5,
    0,
    true,
    true,
  );
  addBox(
    blimpGroup,
    4,
    BLIMP_HANGAR_SPEC.height,
    BLIMP_HANGAR_SPEC.length,
    hangarWallMat,
    BLIMP_HANGAR_SPEC.width * 0.5,
    BLIMP_HANGAR_SPEC.height * 0.5,
    0,
    true,
    true,
  );
  addBox(
    blimpGroup,
    BLIMP_HANGAR_SPEC.width + 6,
    4.5,
    BLIMP_HANGAR_SPEC.length,
    hangarRoofMat,
    0,
    BLIMP_HANGAR_SPEC.height + 1.5,
    0,
    true,
    true,
  );
  for (const side of [-1, 1]) {
    addBox(
      blimpGroup,
      0.8,
      0.9,
      BLIMP_HANGAR_SPEC.length - 6,
      hangarLightMat,
      side * (BLIMP_HANGAR_SPEC.width * 0.5 - 2.3),
      BLIMP_HANGAR_SPEC.height - 2.5,
      0,
    );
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

  let activeRoadCarCount = Math.min(16, SCENIC_ROAD_CAR_COUNT);
  let lastTrafficUpdateSec = -1;
  let lastTrafficLightsOn = false;
  let lastBoatUpdateSec = -1;
  const applyRoadCarCap = (): void => {
    roadCarBodyMesh.count = activeRoadCarCount;
    roadCarHeadMesh.count = activeRoadCarCount;
    roadCarTailMesh.count = activeRoadCarCount;
  };
  applyRoadCarCap();
  const syncAnchor = (ax: number, az: number): void => {
    blimpGroup.visible = Math.abs(BLIMP_HANGAR_SPEC.cx - ax) < 2500 && Math.abs(BLIMP_HANGAR_SPEC.cz - az) < 2500;
  };
  syncAnchor(0, 0);

  scene.add(root);

  return {
    setSimpleMode(simple: boolean): void {
      activeRoadCarCount = simple ? Math.min(16, SCENIC_ROAD_CAR_COUNT) : SCENIC_ROAD_CAR_COUNT;
      applyRoadCarCap();
      lastTrafficUpdateSec = -1;
    },

    setTerrainAnchor: syncAnchor,

    update(lm: LandmarkState, duskNightFrac: number, fogActive: boolean, focusPos?: THREE.Vector3): void {
      const nightGlow = clamp(duskNightFrac, 0, 1);
      const showCarLights = nightGlow > 0.15;
      const distHome = focusPos ? Math.hypot(focusPos.x - 600, focusPos.z) : 0;
      const inTrafficZone = distHome < 4200 && (!focusPos || focusPos.y <= 1200);

      carBodyMesh.visible = inTrafficZone;
      carHeadMesh.visible = inTrafficZone && showCarLights;
      carTailMesh.visible = inTrafficZone && showCarLights;
      roadCarBodyMesh.visible = inTrafficZone;
      roadCarHeadMesh.visible = inTrafficZone && showCarLights;
      roadCarTailMesh.visible = inTrafficZone && showCarLights;

      if (
        inTrafficZone &&
        (distHome < 1200 ||
          showCarLights !== lastTrafficLightsOn ||
          lm.elapsedSec < lastTrafficUpdateSec ||
          lm.elapsedSec - lastTrafficUpdateSec >= 0.05 ||
          lastTrafficUpdateSec < 0)
      ) {
        lastTrafficUpdateSec = lm.elapsedSec;
        lastTrafficLightsOn = showCarLights;
        // Moving bridge vehicles
        const carHeading = BRIDGE_SPEC.headingRad;
        for (let i = 0; i < BRIDGE_SPEC.carCount; i++) {
          getBridgeCarPosition(i, lm.elapsedSec, carPos);
          carDummy.position.set(carPos.x, carPos.y, carPos.z);
          carDummy.rotation.set(0, carPos.fwdSign > 0 ? carHeading : carHeading + Math.PI, 0);
          carDummy.updateMatrix();
          carBodyMesh.setMatrixAt(i, carDummy.matrix);

          if (showCarLights) {
            const fwdOff = 2.35 * carPos.fwdSign;
            carDummy.position.set(
              carPos.x + BRIDGE_SPEC.dirX * fwdOff,
              carPos.y - 0.1,
              carPos.z + BRIDGE_SPEC.dirZ * fwdOff,
            );
            carDummy.updateMatrix();
            carHeadMesh.setMatrixAt(i, carDummy.matrix);

            carDummy.position.set(
              carPos.x - BRIDGE_SPEC.dirX * fwdOff,
              carPos.y - 0.05,
              carPos.z - BRIDGE_SPEC.dirZ * fwdOff,
            );
            carDummy.updateMatrix();
            carTailMesh.setMatrixAt(i, carDummy.matrix);
          }
        }
        carBodyMesh.instanceMatrix.needsUpdate = true;
        if (showCarLights) {
          carHeadMesh.instanceMatrix.needsUpdate = true;
          carTailMesh.instanceMatrix.needsUpdate = true;
        }

        // Moving scenic road vehicles
        for (let i = 0; i < activeRoadCarCount; i++) {
          getScenicRoadCarPosition(i, lm.elapsedSec, roadCarPos);
          carDummy.position.set(roadCarPos.x, roadCarPos.y, roadCarPos.z);
          carDummy.rotation.set(0, roadCarPos.headingRad, 0);
          carDummy.updateMatrix();
          roadCarBodyMesh.setMatrixAt(i, carDummy.matrix);

          if (showCarLights) {
            carDummy.position.set(
              roadCarPos.x + roadCarPos.dirX * 2.25,
              roadCarPos.y - 0.1,
              roadCarPos.z + roadCarPos.dirZ * 2.25,
            );
            carDummy.updateMatrix();
            roadCarHeadMesh.setMatrixAt(i, carDummy.matrix);

            carDummy.position.set(
              roadCarPos.x - roadCarPos.dirX * 2.2,
              roadCarPos.y - 0.05,
              roadCarPos.z - roadCarPos.dirZ * 2.2,
            );
            carDummy.updateMatrix();
            roadCarTailMesh.setMatrixAt(i, carDummy.matrix);
          }
        }
        roadCarBodyMesh.instanceMatrix.needsUpdate = true;
        if (showCarLights) {
          roadCarHeadMesh.instanceMatrix.needsUpdate = true;
          roadCarTailMesh.instanceMatrix.needsUpdate = true;
        }
      }

      // Gently bobbing moored harbor & tarn boats (altitude/distance culled + 20 Hz distant throttle)
      const boatsVisible = !focusPos || (focusPos.y <= 1100 && distHome < 3200);
      boatHullMesh.visible = boatsVisible;
      boatCabinMesh.visible = boatsVisible;
      boatMastMesh.visible = boatsVisible;
      if (
        boatsVisible &&
        (distHome < 900 ||
          lm.elapsedSec < lastBoatUpdateSec ||
          lm.elapsedSec - lastBoatUpdateSec >= 0.05 ||
          lastBoatUpdateSec < 0)
      ) {
        lastBoatUpdateSec = lm.elapsedSec;
        let mastIdx = 0;
        for (let i = 0; i < MOORED_BOATS.length; i++) {
          const b = MOORED_BOATS[i];
          const bob = Math.sin(lm.elapsedSec * 1.45 + i * 1.1) * 0.16;
          const roll = Math.sin(lm.elapsedSec * 1.1 + i * 1.7) * 0.045;
          carDummy.position.set(b.x, b.y + 0.45 + bob, b.z);
          carDummy.rotation.set(0, b.rotY, roll);
          carDummy.updateMatrix();
          boatHullMesh.setMatrixAt(i, carDummy.matrix);

          carDummy.position.set(b.x, b.y + 1.35 + bob, b.z);
          carDummy.updateMatrix();
          boatCabinMesh.setMatrixAt(i, carDummy.matrix);

          if (b.kind === 'sail') {
            carDummy.position.set(b.x, b.y + 4.8 + bob, b.z);
            carDummy.updateMatrix();
            boatMastMesh.setMatrixAt(mastIdx++, carDummy.matrix);
          }
        }
        boatHullMesh.instanceMatrix.needsUpdate = true;
        boatCabinMesh.instanceMatrix.needsUpdate = true;
        if (mastIdx > 0) boatMastMesh.instanceMatrix.needsUpdate = true;
      }

      // Wind turbines & summit beacon strobes (skip when far from home island)
      if (distHome < 4500) {
        for (const tr of turbineRotors) {
          tr.group.rotation.z = -(lm.elapsedSec * 1.15 + tr.phase);
        }
        for (const tb of towerBeaconHalos) {
          const pulse = Math.sin(lm.elapsedSec * 4.2 + tb.phase) > 0.35 ? 1 : 0.15;
          tb.sprite.scale.setScalar((11 + nightGlow * 9) * pulse);
        }
      }

      // Lamp & tunnel mouth glow scales smoothly at dusk/night
      const lampScale = 0.25 + nightGlow * 2.4;
      lampMat.color.setRGB(lampScale * 1.1, lampScale * 0.95, lampScale * 0.45);
      cottageLampMat.color.setRGB(lampScale * 1.1, lampScale * 0.85, lampScale * 0.3);
      const tunnelGlow = 0.85 + nightGlow * 1.85;
      tunnelLampMat.color.setRGB(tunnelGlow * 1.25, tunnelGlow * 0.72, tunnelGlow * 0.24);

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
