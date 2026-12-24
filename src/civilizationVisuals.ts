import * as THREE from 'three';
import {
  CHANNEL_BUOYS,
  CITY_BUILDINGS,
  CONTAINER_PORT_SPEC,
  CONTAINER_STACKS,
  ELEVATED_HELIPADS,
  FARM_SPECS,
  GONDOLA_ANCHORS,
  getGondolaCabinPose,
  GONDOLA_CABIN_COUNT,
  getTrainCarPose,
  HYDRO_DAM_SPEC,
  OBSERVATORY_SPEC,
  OFFSHORE_RIG_SPEC,
  OUTER_OUTPOSTS,
  PORT_CRANES,
  POWER_PYLONS,
  POWER_SPANS,
  RAIL_LINE,
  SKI_RESORT_SPEC,
  TRAIN_CAR_COUNT,
  type PolylineSampleOut,
} from './civilization';
import { clamp, lerp } from './math';
import {
  addBox,
  addHelipadVisual,
  addMesh,
  createRibbonGeometry,
  disposeObjectTree,
  forEachDrapedPolylineStep,
  makeHaloMat,
  makeHaloPointsMat,
  pushRibbonQuad,
  type RibbonBuffers,
} from './meshUtils';
import { getTerrainHeight } from './terrain';

interface CivilizationVisuals {
  update(elapsedSec: number, duskNightFrac: number, fogActive: boolean, focusPos: THREE.Vector3): void;
  setSimpleMode(simple: boolean): void;
  setTerrainAnchor(ax: number, az: number): void;
  dispose(): void;
}

interface TieredMeshEntry {
  mesh: THREE.Mesh | THREE.InstancedMesh;
  simpleMat: THREE.Material;
  advMat: THREE.Material;
  castAdv: boolean;
  receiveAdv: boolean;
}

function buildDrapedFarmsGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const c = new THREE.Color();

  for (const farm of FARM_SPECS) {
    for (const plot of farm.plots) {
      c.setHex(plot.colorHex);
      const cosR = Math.cos(plot.rotY);
      const sinR = Math.sin(plot.rotY);
      const nx = Math.max(2, Math.round(plot.width / 16));
      const nz = Math.max(2, Math.round(plot.depth / 16));
      const base = pos.length / 3;

      for (let iz = 0; iz <= nz; iz++) {
        const lz = (iz / nz - 0.5) * plot.depth;
        for (let ix = 0; ix <= nx; ix++) {
          const lx = (ix / nx - 0.5) * plot.width;
          const wx = plot.cx + lx * cosR - lz * sinR;
          const wz = plot.cz + lx * sinR + lz * cosR;
          const wy = Math.max(1.2, getTerrainHeight(wx, wz)) + 0.16;
          pos.push(wx, wy, wz);
          norm.push(0, 1, 0);
          col.push(c.r, c.g, c.b);
        }
      }
      const stride = nx + 1;
      for (let iz = 0; iz < nz; iz++) {
        for (let ix = 0; ix < nx; ix++) {
          const a = base + iz * stride + ix;
          const b = a + 1;
          const d = a + stride;
          const e = d + 1;
          idx.push(a, d, b, b, d, e);
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  return geo;
}

function buildRailBallastAndTrackGeometries(): {
  ballastGeo: THREE.BufferGeometry;
  railLineGeo: THREE.BufferGeometry;
} {
  const ballastBuf: RibbonBuffers = { pos: [], norm: [], idx: [] };
  const linePos: number[] = [];

  const halfW = RAIL_LINE.widthM * 0.5;
  forEachDrapedPolylineStep(
    RAIL_LINE.points,
    RAIL_LINE.segLengths,
    0.22,
    getTerrainHeight,
    (x0, y0, z0, x1, y1, z1, rx, rz) => {
      pushRibbonQuad(ballastBuf, x0, y0, z0, x1, y1, z1, rx, rz, halfW);
      for (const railOff of [-1.05, 1.05] as const) {
        linePos.push(x0 + rx * railOff, y0 + 0.14, z0 + rz * railOff, x1 + rx * railOff, y1 + 0.14, z1 + rz * railOff);
      }
    },
  );

  const railLineGeo = new THREE.BufferGeometry();
  railLineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
  return { ballastGeo: createRibbonGeometry(ballastBuf), railLineGeo };
}

export function createCivilizationVisuals(scene: THREE.Scene, glowTexture: THREE.CanvasTexture): CivilizationVisuals {
  const root = new THREE.Group();
  const tieredEntries: TieredMeshEntry[] = [];
  const advHiddenMeshes: THREE.Object3D[] = [];
  const tieredCache = new Map<string, { simple: THREE.MeshLambertMaterial; adv: THREE.MeshStandardMaterial }>();
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  let anchorX = 0;
  let anchorZ = 0;
  let lastSlowUpdateSec = -1;

  const getTieredMat = (
    colorHex: number,
    roughness = 0.78,
    metalness = 0.1,
    opts?: { vertexColors?: boolean; polygonOffset?: boolean; flatShading?: boolean },
  ): { simple: THREE.MeshLambertMaterial; adv: THREE.MeshStandardMaterial } => {
    const key = `${colorHex}:${roughness}:${metalness}:${Boolean(opts?.vertexColors)}:${Boolean(opts?.polygonOffset)}:${Boolean(opts?.flatShading)}`;
    const existing = tieredCache.get(key);
    if (existing) return existing;
    const common = {
      color: colorHex,
      vertexColors: opts?.vertexColors ?? false,
      polygonOffset: opts?.polygonOffset ?? false,
      polygonOffsetFactor: opts?.polygonOffset ? -1 : 0,
      polygonOffsetUnits: opts?.polygonOffset ? -1 : 0,
    };
    const simple = new THREE.MeshLambertMaterial(common);
    const adv = new THREE.MeshStandardMaterial({
      ...common,
      roughness,
      metalness,
      flatShading: opts?.flatShading ?? false,
    });
    const pair = { simple, adv };
    tieredCache.set(key, pair);
    return pair;
  };

  const registerTiered = <T extends THREE.Mesh | THREE.InstancedMesh>(
    mesh: T,
    matPair: { simple: THREE.MeshLambertMaterial; adv: THREE.MeshStandardMaterial },
    castAdv = false,
    receiveAdv = false,
  ): T => {
    mesh.material = matPair.simple;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    tieredEntries.push({ mesh, simpleMat: matPair.simple, advMat: matPair.adv, castAdv, receiveAdv });
    return mesh;
  };

  const freezeStatic = (obj: THREE.Object3D): void => {
    obj.matrixAutoUpdate = false;
    obj.updateMatrix();
  };

  // Shared materials
  const concreteMat = getTieredMat(0x94a3b8, 0.86, 0.05);
  const darkSteelMat = getTieredMat(0x334155, 0.52, 0.45);
  const lightSteelMat = getTieredMat(0xe2e8f0, 0.52, 0.25);
  const craneRedMat = getTieredMat(0xb91c1c, 0.55, 0.25);
  const timberMat = getTieredMat(0x7c4a26, 0.88, 0.04);
  const barnRedMat = getTieredMat(0x991b1b, 0.85, 0.04);
  const roofSlateMat = getTieredMat(0x334155, 0.82, 0.08);
  const siloMat = getTieredMat(0xcbd5e1, 0.42, 0.55);
  const glassMat = getTieredMat(0x1e3a5f, 0.22, 0.48);
  const whitePaintMat = getTieredMat(0xf8fafc, 0.6, 0.1);
  const yellowPadMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  const helipadHMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
  const warmWindowMat = new THREE.MeshBasicMaterial({ color: 0xfde047 });
  const coolWindowMat = new THREE.MeshBasicMaterial({ color: 0xbae6fd });
  const headlightMat = new THREE.MeshBasicMaterial({ color: 0xfff7d6 });
  headlightMat.color.setRGB(3.0, 2.7, 1.9);

  const redBeaconPts: number[] = [];
  const greenPadPts: number[] = [];

  // Spatial cluster roots
  const southBayRoot = new THREE.Group();
  const portRoot = new THREE.Group();
  const northInfraRoot = new THREE.Group();
  const sePylonRoot = new THREE.Group();
  const eastCoveRoot = new THREE.Group();
  const ridgeObsRoot = new THREE.Group();
  const skiRoot = new THREE.Group();
  const offshoreRigRoot = new THREE.Group();
  const buoysRoot = new THREE.Group();
  const railRoot = new THREE.Group();
  const farmsRoot = new THREE.Group();

  // 1. South Bay Downtown & East Cove Townhouses
  const instancedBuildings = CITY_BUILDINGS.filter((b) => !b.isHelipadTower && b.kind !== 'clock');
  const sbBuildings = instancedBuildings.filter((b) => b.cluster !== 'east-cove');
  const ecBuildings = instancedBuildings.filter((b) => b.cluster === 'east-cove');

  const buildCityBatch = (
    parent: THREE.Group,
    items: readonly (typeof CITY_BUILDINGS)[number][],
    castAdv: boolean,
  ): void => {
    if (items.length === 0) return;
    const bodyGeo = new THREE.BoxGeometry(1, 1, 1);
    const crownGeo = new THREE.BoxGeometry(0.84, 1, 0.84);
    const winGeo = new THREE.BoxGeometry(1.015, 0.72, 1.015);
    const bodyMat = getTieredMat(0xffffff, 0.72, 0.16);
    bodyMat.adv.name = 'city-building';
    const crownMat = getTieredMat(0xffffff, 0.65, 0.25);

    const bodyMesh = registerTiered(
      new THREE.InstancedMesh(bodyGeo, bodyMat.simple, items.length),
      bodyMat,
      castAdv,
      true,
    );
    const crownMesh = registerTiered(
      new THREE.InstancedMesh(crownGeo, crownMat.simple, items.length),
      crownMat,
      false,
      false,
    );
    const winMesh = new THREE.InstancedMesh(winGeo, warmWindowMat, items.length);
    advHiddenMeshes.push(winMesh);

    for (let i = 0; i < items.length; i++) {
      const b = items[i];
      dummy.position.set(b.x, b.y + b.height * 0.5 - 1.0, b.z);
      dummy.rotation.set(0, b.rotY, 0);
      dummy.scale.set(b.width, b.height + 2.0, b.depth);
      dummy.updateMatrix();
      bodyMesh.setMatrixAt(i, dummy.matrix);
      bodyMesh.setColorAt(i, tmpColor.setHex(b.colorHex));

      const crownH = b.kind === 'tower' ? 2.6 : 1.4;
      dummy.position.set(b.x, b.y + b.height + crownH * 0.5, b.z);
      dummy.scale.set(b.width, crownH, b.depth);
      dummy.updateMatrix();
      crownMesh.setMatrixAt(i, dummy.matrix);
      crownMesh.setColorAt(i, tmpColor.setHex(b.crownHex));

      dummy.position.set(b.x, b.y + b.height * 0.55, b.z);
      dummy.scale.set(b.width, Math.max(2.2, b.height * 0.76), b.depth);
      dummy.updateMatrix();
      winMesh.setMatrixAt(i, dummy.matrix);

      if (b.hasBeacon) {
        redBeaconPts.push(b.x, b.y + b.height + crownH + 0.8, b.z);
      }
    }
    bodyMesh.instanceMatrix.needsUpdate = true;
    crownMesh.instanceMatrix.needsUpdate = true;
    winMesh.instanceMatrix.needsUpdate = true;
    if (bodyMesh.instanceColor) bodyMesh.instanceColor.needsUpdate = true;
    if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
    freezeStatic(bodyMesh);
    freezeStatic(crownMesh);
    freezeStatic(winMesh);
    parent.add(bodyMesh, crownMesh, winMesh);
  };

  buildCityBatch(southBayRoot, sbBuildings, true);
  buildCityBatch(eastCoveRoot, ecBuildings, false);

  // Hero Bayview Tower + Landable Rooftop Helipad
  const bayview = CITY_BUILDINGS[0];
  const bvGroup = new THREE.Group();
  bvGroup.position.set(bayview.x, bayview.y, bayview.z);
  const bvBodyMat = getTieredMat(0x334155, 0.56, 0.36);
  bvBodyMat.adv.name = 'city-building';
  const bvUpperMat = getTieredMat(0x284364, 0.36, 0.44);
  bvUpperMat.adv.name = 'city-building';
  // Unit boxes scaled so building shader baseAO matches [-0.5, 0.5] local Y
  const bvUnitGeo = new THREE.BoxGeometry(1, 1, 1);
  const bvBodyMesh = new THREE.Mesh(bvUnitGeo, bvBodyMat.simple);
  bvBodyMesh.position.set(0, 17, 0);
  bvBodyMesh.scale.set(28, 36, 28);
  bvGroup.add(bvBodyMesh);
  registerTiered(bvBodyMesh, bvBodyMat, true, true);
  const bvUpperMesh = new THREE.Mesh(bvUnitGeo, bvUpperMat.simple);
  bvUpperMesh.position.set(0, 42.5, 0);
  bvUpperMesh.scale.set(24, 15, 24);
  bvGroup.add(bvUpperMesh);
  registerTiered(bvUpperMesh, bvUpperMat, true, true);
  advHiddenMeshes.push(addBox(bvGroup, 28.4, 30, 28.4, coolWindowMat, 0, 19, 0));
  advHiddenMeshes.push(addBox(bvGroup, 24.4, 11, 24.4, coolWindowMat, 0, 42.5, 0));
  registerTiered(
    addHelipadVisual(
      southBayRoot,
      ELEVATED_HELIPADS[1].x,
      ELEVATED_HELIPADS[1].y,
      ELEVATED_HELIPADS[1].z,
      ELEVATED_HELIPADS[1].radiusM,
      concreteMat.simple,
      yellowPadMat,
      helipadHMat,
      { deckThickness: 0.6, greenPoints: greenPadPts },
    ),
    concreteMat,
    false,
    true,
  );
  // Corner red rooftop beacons (kept slightly outside helipad circle)
  redBeaconPts.push(bayview.x - 12.5, bayview.y + 50.8, bayview.z - 12.5);
  redBeaconPts.push(bayview.x + 12.5, bayview.y + 50.8, bayview.z + 12.5);
  freezeStatic(bvGroup);
  southBayRoot.add(bvGroup);

  // South Bay Civic Clock Tower
  const clockTower = CITY_BUILDINGS[1];
  const clockGrp = new THREE.Group();
  clockGrp.position.set(clockTower.x, clockTower.y, clockTower.z);
  registerTiered(addBox(clockGrp, 6.8, 20, 6.8, barnRedMat.simple, 0, 9, 0), barnRedMat, true, true);
  addBox(clockGrp, 7.2, 3.2, 7.2, warmWindowMat, 0, 17.5, 0);
  registerTiered(
    addMesh(clockGrp, new THREE.ConeGeometry(5.2, 6, 4), roofSlateMat.simple, 0, 22, 0),
    roofSlateMat,
    false,
    false,
  ).rotation.y = Math.PI * 0.25;
  freezeStatic(clockGrp);
  southBayRoot.add(clockGrp);

  // Secondary downtown avenue streetlights (gated off in simple mode)
  const sbStreetlightGroup = new THREE.Group();
  const streetLampPts: [number, number][] = [];
  for (let x = -340; x <= 340; x += 68) {
    if (Math.abs(x) < 95) continue;
    streetLampPts.push([x, 1482]);
  }
  const sPostMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 5.2, 0.3), darkSteelMat.simple, streetLampPts.length),
    darkSteelMat,
  );
  const sBulbMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.75, 0.45, 0.75),
    headlightMat,
    streetLampPts.length,
  );
  for (let i = 0; i < streetLampPts.length; i++) {
    const [sx, sz] = streetLampPts[i];
    const sy = Math.max(2, getTerrainHeight(sx, sz));
    dummy.position.set(sx, sy + 2.6, sz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    sPostMesh.setMatrixAt(i, dummy.matrix);
    dummy.position.set(sx, sy + 5.3, sz);
    dummy.updateMatrix();
    sBulbMesh.setMatrixAt(i, dummy.matrix);
  }
  sPostMesh.instanceMatrix.needsUpdate = true;
  sBulbMesh.instanceMatrix.needsUpdate = true;
  freezeStatic(sPostMesh);
  freezeStatic(sBulbMesh);
  sbStreetlightGroup.add(sPostMesh, sBulbMesh);
  southBayRoot.add(sbStreetlightGroup);

  // 2. South Bay Container Port
  registerTiered(
    addBox(
      portRoot,
      CONTAINER_PORT_SPEC.width,
      16,
      CONTAINER_PORT_SPEC.depth,
      concreteMat.simple,
      CONTAINER_PORT_SPEC.cx,
      CONTAINER_PORT_SPEC.deckY - 8,
      CONTAINER_PORT_SPEC.cz,
    ),
    concreteMat,
    false,
    true,
  );
  registerTiered(
    addBox(
      portRoot,
      26,
      9,
      36,
      darkSteelMat.simple,
      CONTAINER_PORT_SPEC.warehouseX,
      CONTAINER_PORT_SPEC.deckY + 4.5,
      CONTAINER_PORT_SPEC.warehouseZ,
    ),
    darkSteelMat,
    false,
    true,
  );
  // Boiler smokestack (emits steam in advanced mode)
  const stackBaseY = Math.max(8, getTerrainHeight(CONTAINER_PORT_SPEC.stackX, CONTAINER_PORT_SPEC.stackZ));
  registerTiered(
    addMesh(
      portRoot,
      new THREE.CylinderGeometry(1.8, 2.5, 26, 8),
      craneRedMat.simple,
      CONTAINER_PORT_SPEC.stackX,
      stackBaseY + 13,
      CONTAINER_PORT_SPEC.stackZ,
    ),
    craneRedMat,
    true,
    false,
  );
  redBeaconPts.push(CONTAINER_PORT_SPEC.stackX, stackBaseY + 26.5, CONTAINER_PORT_SPEC.stackZ);

  // 3 Ship-to-Shore Gantry Cranes
  for (const crane of PORT_CRANES) {
    const cg = new THREE.Group();
    cg.position.set(crane.x, CONTAINER_PORT_SPEC.deckY, crane.z);
    for (const lx of [-5.2, 5.2] as const) {
      for (const lz of [-8, 8] as const) {
        registerTiered(addBox(cg, 1.3, 38, 1.3, craneRedMat.simple, lx, 19, lz), craneRedMat, true, false);
      }
    }
    registerTiered(addBox(cg, 12, 2.4, 38, craneRedMat.simple, 0, 29, 7), craneRedMat, true, false);
    registerTiered(addBox(cg, 10, 2.2, 20, lightSteelMat.simple, 0, 39, -2), lightSteelMat, false, false);
    registerTiered(addBox(cg, 4.2, 2.6, 5.4, whitePaintMat.simple, 0, 27, 16), whitePaintMat, false, false);
    redBeaconPts.push(crane.x, CONTAINER_PORT_SPEC.deckY + crane.height + 0.5, crane.z);
    freezeStatic(cg);
    portRoot.add(cg);
  }

  // Stacked Cargo Containers (single InstancedMesh)
  const contMat = getTieredMat(0xffffff, 0.7, 0.2);
  const contMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.BoxGeometry(12.2, 2.75, 2.75), contMat.simple, CONTAINER_STACKS.length),
    contMat,
    false,
    true,
  );
  for (let i = 0; i < CONTAINER_STACKS.length; i++) {
    const s = CONTAINER_STACKS[i];
    dummy.position.set(s.x, s.y, s.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    contMesh.setMatrixAt(i, dummy.matrix);
    contMesh.setColorAt(i, tmpColor.setHex(s.colorHex));
  }
  contMesh.instanceMatrix.needsUpdate = true;
  if (contMesh.instanceColor) contMesh.instanceColor.needsUpdate = true;
  freezeStatic(contMesh);
  portRoot.add(contMesh);

  // 3. Valley & Ridge Farms (merged plots + instanced barns, silos, greenhouses, farmhouses)
  const farmPlotsMat = getTieredMat(0xffffff, 0.92, 0.02, { vertexColors: true, polygonOffset: true });
  const farmPlotsMesh = registerTiered(
    new THREE.Mesh(buildDrapedFarmsGeometry(), farmPlotsMat.simple),
    farmPlotsMat,
    false,
    true,
  );
  freezeStatic(farmPlotsMesh);
  farmsRoot.add(farmPlotsMesh);

  const fCount = FARM_SPECS.length;
  const barnWallMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.BoxGeometry(13, 6.2, 18), barnRedMat.simple, fCount),
    barnRedMat,
    false,
    true,
  );
  const barnRoofMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.ConeGeometry(11.4, 4.4, 4), roofSlateMat.simple, fCount),
    roofSlateMat,
    false,
    false,
  );
  const siloMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.CylinderGeometry(2.6, 2.6, 12.5, 10), siloMat.simple, fCount * 2),
    siloMat,
    false,
    true,
  );
  const greenMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.BoxGeometry(8, 3.2, 14), glassMat.simple, fCount),
    glassMat,
    false,
    false,
  );
  const houseMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.BoxGeometry(8.5, 4.8, 7.5), lightSteelMat.simple, fCount),
    lightSteelMat,
    false,
    false,
  );
  const houseWinMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(8.7, 1.3, 5.2), warmWindowMat, fCount);

  for (let i = 0; i < fCount; i++) {
    const f = FARM_SPECS[i];
    const cosR = Math.cos(f.rotY);
    const sinR = Math.sin(f.rotY);
    const placeLocal = (lx: number, ly: number, lz: number, rotAdd = 0): void => {
      const wx = f.x + lx * cosR - lz * sinR;
      const wz = f.z + lx * sinR + lz * cosR;
      const wy = Math.max(1.5, getTerrainHeight(wx, wz));
      dummy.position.set(wx, wy + ly, wz);
      dummy.rotation.set(0, f.rotY + rotAdd, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
    };
    placeLocal(-8, 2.8, 0);
    barnWallMesh.setMatrixAt(i, dummy.matrix);
    placeLocal(-8, 8.1, 0, Math.PI * 0.25);
    barnRoofMesh.setMatrixAt(i, dummy.matrix);
    placeLocal(-18, 5.8, -6);
    siloMesh.setMatrixAt(i * 2, dummy.matrix);
    placeLocal(-18, 5.8, 2);
    siloMesh.setMatrixAt(i * 2 + 1, dummy.matrix);
    placeLocal(10, 1.4, -8);
    greenMesh.setMatrixAt(i, dummy.matrix);
    placeLocal(12, 2.2, 10);
    houseMesh.setMatrixAt(i, dummy.matrix);
    placeLocal(12, 2.4, 10);
    houseWinMesh.setMatrixAt(i, dummy.matrix);
  }
  for (const im of [barnWallMesh, barnRoofMesh, siloMesh, greenMesh, houseMesh, houseWinMesh]) {
    im.instanceMatrix.needsUpdate = true;
    freezeStatic(im);
  }
  farmsRoot.add(barnWallMesh, barnRoofMesh, siloMesh, greenMesh, houseMesh, houseWinMesh);

  // 4. Coastal Railroad & Moving Train
  const { ballastGeo, railLineGeo } = buildRailBallastAndTrackGeometries();
  const ballastMat = getTieredMat(0x475569, 0.94, 0.04, { polygonOffset: true });
  const ballastMesh = registerTiered(new THREE.Mesh(ballastGeo, ballastMat.simple), ballastMat, false, true);
  const railTracks = new THREE.LineSegments(railLineGeo, new THREE.LineBasicMaterial({ color: 0xcbd5e1 }));
  freezeStatic(ballastMesh);
  freezeStatic(railTracks);
  railRoot.add(ballastMesh, railTracks);

  const trainBodyMat = getTieredMat(0xffffff, 0.5, 0.35);
  const trainCarMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.BoxGeometry(3.1, 3.2, 13.4), trainBodyMat.simple, TRAIN_CAR_COUNT),
    trainBodyMat,
    false,
    false,
  );
  const trainWinMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(3.18, 0.85, 10.6), warmWindowMat, TRAIN_CAR_COUNT);
  trainCarMesh.frustumCulled = false;
  trainWinMesh.frustumCulled = false;
  const trainHeadMesh = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.65, 0.45), headlightMat);
  const trainColors = [0xdc2626, 0x2563eb, 0x2563eb, 0x16a34a, 0xd97706, 0x475569];
  for (let i = 0; i < TRAIN_CAR_COUNT; i++) {
    trainCarMesh.setColorAt(i, tmpColor.setHex(trainColors[i % trainColors.length]));
  }
  if (trainCarMesh.instanceColor) trainCarMesh.instanceColor.needsUpdate = true;
  railRoot.add(trainCarMesh, trainWinMesh, trainHeadMesh);

  // 5. Sentinel Falls Hydro Dam + Power Pylons
  const damGroup = new THREE.Group();
  damGroup.position.set(HYDRO_DAM_SPEC.cx, 0, HYDRO_DAM_SPEC.cz);
  damGroup.rotation.y = HYDRO_DAM_SPEC.headingRad;
  const damHeight = HYDRO_DAM_SPEC.crestY - HYDRO_DAM_SPEC.baseY;
  registerTiered(
    addBox(
      damGroup,
      HYDRO_DAM_SPEC.width,
      damHeight,
      HYDRO_DAM_SPEC.thickness,
      concreteMat.simple,
      0,
      HYDRO_DAM_SPEC.baseY + damHeight * 0.5,
      0,
    ),
    concreteMat,
    true,
    true,
  );
  for (const bx of [-28, 0, 28] as const) {
    registerTiered(
      addBox(damGroup, 6, damHeight * 0.85, 12, concreteMat.simple, bx, HYDRO_DAM_SPEC.baseY + damHeight * 0.4, -10),
      concreteMat,
      true,
      true,
    );
  }
  const spillwayFoamMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const spillwayMesh = addBox(
    damGroup,
    42,
    damHeight * 0.92,
    1.4,
    spillwayFoamMat,
    0,
    HYDRO_DAM_SPEC.baseY + damHeight * 0.46,
    -HYDRO_DAM_SPEC.thickness * 0.5 - 0.8,
  );
  spillwayMesh.rotation.x = 0.14;
  addBox(damGroup, HYDRO_DAM_SPEC.width - 8, 0.8, 1.2, headlightMat, 0, HYDRO_DAM_SPEC.crestY + 0.6, 0);
  registerTiered(
    addBox(damGroup, 28, 10, 16, darkSteelMat.simple, 22, HYDRO_DAM_SPEC.baseY + 4, -22),
    darkSteelMat,
    false,
    true,
  );
  freezeStatic(damGroup);
  northInfraRoot.add(damGroup);

  const buildPylonRun = (
    parent: THREE.Group,
    startIdx: number,
    count: number,
    spans: readonly (readonly [number, number])[],
  ): void => {
    const legMesh = registerTiered(
      new THREE.InstancedMesh(new THREE.CylinderGeometry(0.9, 3.2, 34, 4), darkSteelMat.simple, count),
      darkSteelMat,
      false,
      false,
    );
    const armMesh = registerTiered(
      new THREE.InstancedMesh(new THREE.BoxGeometry(14, 0.8, 1.2), darkSteelMat.simple, count),
      darkSteelMat,
      false,
      false,
    );
    const wirePts: number[] = [];
    for (let i = 0; i < count; i++) {
      const p = POWER_PYLONS[startIdx + i];
      dummy.position.set(p.x, p.y + p.height * 0.5 - 1, p.z);
      dummy.rotation.set(0, p.rotY + Math.PI * 0.25, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      legMesh.setMatrixAt(i, dummy.matrix);

      dummy.position.set(p.x, p.y + p.height - 4, p.z);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.updateMatrix();
      armMesh.setMatrixAt(i, dummy.matrix);
      redBeaconPts.push(p.x, p.y + p.height + 0.6, p.z);
    }
    legMesh.instanceMatrix.needsUpdate = true;
    armMesh.instanceMatrix.needsUpdate = true;
    freezeStatic(legMesh);
    freezeStatic(armMesh);
    for (const [ia, ib] of spans) {
      const a = POWER_PYLONS[ia];
      const b = POWER_PYLONS[ib];
      const ca = Math.cos(a.rotY);
      const sa = Math.sin(a.rotY);
      const cb = Math.cos(b.rotY);
      const sb = Math.sin(b.rotY);
      for (const lat of [-5.8, 5.8] as const) {
        const ax = a.x + lat * ca;
        const az = a.z - lat * sa;
        const ay = a.y + a.height - 4.2;
        const bx = b.x + lat * cb;
        const bz = b.z - lat * sb;
        const by = b.y + b.height - 4.2;
        const steps = 6;
        for (let s = 0; s < steps; s++) {
          const t0 = s / steps;
          const t1 = (s + 1) / steps;
          const sag0 = Math.sin(t0 * Math.PI) * 7.5;
          const sag1 = Math.sin(t1 * Math.PI) * 7.5;
          wirePts.push(
            lerp(ax, bx, t0),
            lerp(ay, by, t0) - sag0,
            lerp(az, bz, t0),
            lerp(ax, bx, t1),
            lerp(ay, by, t1) - sag1,
            lerp(az, bz, t1),
          );
        }
      }
    }
    const wireGeo = new THREE.BufferGeometry();
    wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wirePts, 3));
    const lines = new THREE.LineSegments(wireGeo, new THREE.LineBasicMaterial({ color: 0x64748b }));
    freezeStatic(lines);
    parent.add(legMesh, armMesh, lines);
  };
  buildPylonRun(northInfraRoot, 0, 6, POWER_SPANS.slice(0, 5));
  buildPylonRun(sePylonRoot, 6, 5, POWER_SPANS.slice(5));

  // 6. Ridge Summit Observatory
  const obsGroup = new THREE.Group();
  obsGroup.position.set(OBSERVATORY_SPEC.x, OBSERVATORY_SPEC.y, OBSERVATORY_SPEC.z);
  registerTiered(
    addMesh(obsGroup, new THREE.CylinderGeometry(10.5, 11.2, 11, 14), whitePaintMat.simple, 0, 4.5, 0),
    whitePaintMat,
    true,
    true,
  );
  registerTiered(
    addMesh(
      obsGroup,
      new THREE.SphereGeometry(10.4, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
      whitePaintMat.simple,
      0,
      9.8,
      0,
    ),
    whitePaintMat,
    true,
    true,
  );
  registerTiered(addBox(obsGroup, 14, 6.5, 10, concreteMat.simple, -12, 3.2, 0), concreteMat, false, true);
  registerTiered(addBox(obsGroup, 2.2, 8.2, 10.6, darkSteelMat.simple, 0, 14.5, 5.2), darkSteelMat, true, false);
  addBox(obsGroup, 14.4, 1.4, 6, warmWindowMat, -12, 4.2, 0);
  redBeaconPts.push(OBSERVATORY_SPEC.x, OBSERVATORY_SPEC.y + OBSERVATORY_SPEC.height, OBSERVATORY_SPEC.z);
  freezeStatic(obsGroup);
  ridgeObsRoot.add(obsGroup);

  // 7. Valley East Alpine Ski Lodge & Gondola
  registerTiered(
    addBox(
      skiRoot,
      22,
      8,
      16,
      timberMat.simple,
      SKI_RESORT_SPEC.base.x,
      SKI_RESORT_SPEC.base.y + 3.5,
      SKI_RESORT_SPEC.base.z,
    ),
    timberMat,
    false,
    true,
  );
  addBox(
    skiRoot,
    22.4,
    2.2,
    14,
    warmWindowMat,
    SKI_RESORT_SPEC.base.x,
    SKI_RESORT_SPEC.base.y + 4.8,
    SKI_RESORT_SPEC.base.z,
  );
  registerTiered(
    addBox(
      skiRoot,
      18,
      7.5,
      14,
      timberMat.simple,
      SKI_RESORT_SPEC.summit.x,
      SKI_RESORT_SPEC.summit.y + 3.5,
      SKI_RESORT_SPEC.summit.z,
    ),
    timberMat,
    false,
    true,
  );
  addBox(
    skiRoot,
    18.4,
    2.0,
    12,
    warmWindowMat,
    SKI_RESORT_SPEC.summit.x,
    SKI_RESORT_SPEC.summit.y + 4.4,
    SKI_RESORT_SPEC.summit.z,
  );

  for (const t of SKI_RESORT_SPEC.towers) {
    registerTiered(
      addMesh(
        skiRoot,
        new THREE.CylinderGeometry(0.55, 0.9, t.height + 2, 6),
        darkSteelMat.simple,
        t.x,
        t.y + t.height * 0.5 - 1,
        t.z,
      ),
      darkSteelMat,
    );
    registerTiered(addBox(skiRoot, 2.0, 0.8, 8.6, darkSteelMat.simple, t.x, t.y + t.height, t.z), darkSteelMat);
  }
  const anchors = GONDOLA_ANCHORS;
  const skiDirX = SKI_RESORT_SPEC.summit.x - SKI_RESORT_SPEC.base.x;
  const skiDirZ = SKI_RESORT_SPEC.summit.z - SKI_RESORT_SPEC.base.z;
  const skiLen = Math.max(1, Math.hypot(skiDirX, skiDirZ));
  const skiPerpX = -skiDirZ / skiLen;
  const skiPerpZ = skiDirX / skiLen;
  const cablePts: number[] = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const [ax, ay, az] = anchors[i];
    const [bx, by, bz] = anchors[i + 1];
    for (const side of [-3.4, 3.4] as const) {
      cablePts.push(ax + skiPerpX * side, ay, az + skiPerpZ * side, bx + skiPerpX * side, by, bz + skiPerpZ * side);
    }
  }
  const cableGeo = new THREE.BufferGeometry();
  cableGeo.setAttribute('position', new THREE.Float32BufferAttribute(cablePts, 3));
  const skiCables = new THREE.LineSegments(cableGeo, new THREE.LineBasicMaterial({ color: 0x1e293b }));
  freezeStatic(skiCables);
  skiRoot.add(skiCables);

  const gondolaCabMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 2.2, 3.2), craneRedMat.simple, GONDOLA_CABIN_COUNT),
    craneRedMat,
  );
  const gondolaWinMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(2.48, 0.9, 2.4),
    warmWindowMat,
    GONDOLA_CABIN_COUNT,
  );
  gondolaCabMesh.frustumCulled = false;
  gondolaWinMesh.frustumCulled = false;
  skiRoot.add(gondolaCabMesh, gondolaWinMesh);

  // 8. Offshore Deepwater Rig Alpha & Channel Buoys
  const rigGrp = new THREE.Group();
  rigGrp.position.set(OFFSHORE_RIG_SPEC.cx, 0, OFFSHORE_RIG_SPEC.cz);
  for (const lx of [-18, 18] as const) {
    for (const lz of [-13, 13] as const) {
      registerTiered(
        addMesh(rigGrp, new THREE.CylinderGeometry(2.2, 2.6, 36, 8), darkSteelMat.simple, lx, 4, lz),
        darkSteelMat,
        true,
        false,
      );
    }
  }
  registerTiered(
    addBox(
      rigGrp,
      OFFSHORE_RIG_SPEC.deckW,
      3.4,
      OFFSHORE_RIG_SPEC.deckD,
      darkSteelMat.simple,
      0,
      OFFSHORE_RIG_SPEC.deckY - 1.7,
      0,
    ),
    darkSteelMat,
    true,
    true,
  );
  // Crew living quarters + lit porthole rows
  registerTiered(
    addBox(rigGrp, 13, 10, 24, lightSteelMat.simple, -11, OFFSHORE_RIG_SPEC.deckY + 5, 0),
    lightSteelMat,
    true,
    true,
  );
  addBox(rigGrp, 13.4, 2.2, 20, warmWindowMat, -11, OFFSHORE_RIG_SPEC.deckY + 6.8, 0);
  // Lattice derrick + crane
  registerTiered(
    addMesh(
      rigGrp,
      new THREE.CylinderGeometry(1.6, 5.2, 36, 4),
      craneRedMat.simple,
      5,
      OFFSHORE_RIG_SPEC.deckY + 18,
      0,
    ),
    craneRedMat,
    true,
    false,
  ).rotation.y = Math.PI * 0.25;
  redBeaconPts.push(OFFSHORE_RIG_SPEC.cx + 5, OFFSHORE_RIG_SPEC.derrickTopY + 1, OFFSHORE_RIG_SPEC.cz);
  // Angled flare boom + additive flickering flame
  const boom = registerTiered(
    addBox(rigGrp, 24, 1.0, 1.0, darkSteelMat.simple, -28, OFFSHORE_RIG_SPEC.deckY + 9, -9),
    darkSteelMat,
  );
  boom.rotation.z = -0.55;
  boom.rotation.y = 0.42;
  const flareMat = new THREE.MeshBasicMaterial({ color: 0xfb923c });
  flareMat.color.setRGB(3.6, 1.6, 0.35);
  const rigFlareMesh = addMesh(
    rigGrp,
    new THREE.ConeGeometry(2.4, 7.5, 8),
    flareMat,
    OFFSHORE_RIG_SPEC.flareX - OFFSHORE_RIG_SPEC.cx,
    OFFSHORE_RIG_SPEC.flareY + 3.2,
    OFFSHORE_RIG_SPEC.flareZ - OFFSHORE_RIG_SPEC.cz,
  );
  const rigFlareHaloMat = makeHaloMat(glowTexture, 0xf97316, 0.72, true);
  const rigFlareHalo = new THREE.Sprite(rigFlareHaloMat);
  rigFlareHalo.position.set(
    OFFSHORE_RIG_SPEC.flareX - OFFSHORE_RIG_SPEC.cx,
    OFFSHORE_RIG_SPEC.flareY + 2.5,
    OFFSHORE_RIG_SPEC.flareZ - OFFSHORE_RIG_SPEC.cz,
  );
  rigFlareHalo.scale.setScalar(22);
  rigGrp.add(rigFlareHalo);
  // Cantilevered East Helipad (y = 26 m)
  registerTiered(
    addHelipadVisual(
      offshoreRigRoot,
      OFFSHORE_RIG_SPEC.helipadX,
      OFFSHORE_RIG_SPEC.helipadY,
      OFFSHORE_RIG_SPEC.helipadZ,
      OFFSHORE_RIG_SPEC.helipadRadiusM,
      darkSteelMat.simple,
      yellowPadMat,
      helipadHMat,
      { deckThickness: 0.6, greenPoints: greenPadPts },
    ),
    darkSteelMat,
    false,
    true,
  );
  freezeStatic(rigGrp);
  offshoreRigRoot.add(rigGrp);

  // Channel Buoys
  const buoyBodyMat = getTieredMat(0xffffff, 0.65, 0.15);
  const buoyBodyMesh = registerTiered(
    new THREE.InstancedMesh(new THREE.CylinderGeometry(0.9, 1.5, 4.2, 6), buoyBodyMat.simple, CHANNEL_BUOYS.length),
    buoyBodyMat,
  );
  const buoyLampMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const buoyLampMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.55, 6, 6), buoyLampMat, CHANNEL_BUOYS.length);
  for (let i = 0; i < CHANNEL_BUOYS.length; i++) {
    const colHex = CHANNEL_BUOYS[i].side === 'port' ? 0x10b981 : 0xef4444;
    buoyBodyMesh.setColorAt(i, tmpColor.setHex(colHex));
    buoyLampMesh.setColorAt(i, tmpColor.setHex(colHex).multiplyScalar(2.4));
  }
  if (buoyBodyMesh.instanceColor) buoyBodyMesh.instanceColor.needsUpdate = true;
  if (buoyLampMesh.instanceColor) buoyLampMesh.instanceColor.needsUpdate = true;
  buoysRoot.add(buoyBodyMesh, buoyLampMesh);

  // 10. Single-draw THREE.Points Beacon & Helipad Light Buffers
  const redPointsMat = makeHaloPointsMat(glowTexture, 0xf87171, 0.78, 16);

  // 9. Outer Fjord Island Outposts (terrain-window clipped; beacons stay inside outpost group)
  const outerEntries: {
    cx: number;
    cz: number;
    group: THREE.Group;
    lhPivot?: THREE.Group;
    lhBeamMat?: THREE.MeshBasicMaterial;
  }[] = [];
  for (const cluster of OUTER_OUTPOSTS) {
    const og = new THREE.Group();
    const cottages = cluster.structures.filter((s) => s.kind === 'cottage');
    const warehouses = cluster.structures.filter((s) => s.kind === 'warehouse');
    const piers = cluster.structures.filter((s) => s.kind === 'pier');
    const boats = cluster.structures.filter((s) => s.kind === 'boat');

    if (cottages.length > 0) {
      const cw = registerTiered(
        new THREE.InstancedMesh(new THREE.BoxGeometry(9.2, 5.0, 7.8), lightSteelMat.simple, cottages.length),
        lightSteelMat,
      );
      const cr = registerTiered(
        new THREE.InstancedMesh(new THREE.ConeGeometry(7.0, 3.2, 4), barnRedMat.simple, cottages.length),
        barnRedMat,
      );
      const cl = new THREE.InstancedMesh(new THREE.BoxGeometry(1.4, 1.3, 8.0), warmWindowMat, cottages.length);
      for (let i = 0; i < cottages.length; i++) {
        const s = cottages[i];
        dummy.position.set(s.x, s.y + 1.8, s.z);
        dummy.rotation.set(0, s.rotY, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        cw.setMatrixAt(i, dummy.matrix);
        cl.setMatrixAt(i, dummy.matrix);
        dummy.position.set(s.x, s.y + 5.8, s.z);
        dummy.rotation.set(0, s.rotY + Math.PI * 0.25, 0);
        dummy.updateMatrix();
        cr.setMatrixAt(i, dummy.matrix);
      }
      cw.instanceMatrix.needsUpdate = true;
      cr.instanceMatrix.needsUpdate = true;
      cl.instanceMatrix.needsUpdate = true;
      og.add(cw, cr, cl);
    }

    for (const w of warehouses) {
      const wg = registerTiered(addBox(og, 14, 5.8, 10, darkSteelMat.simple, w.x, w.y + 2.0, w.z), darkSteelMat);
      wg.rotation.y = w.rotY;
    }
    for (const p of piers) {
      const pg = registerTiered(addBox(og, 6.5, 1.1, 24, timberMat.simple, p.x, p.y - 0.3, p.z), timberMat);
      pg.rotation.y = p.rotY;
    }
    for (const b of boats) {
      const bg = registerTiered(addBox(og, 2.5, 1.2, 7.6, whitePaintMat.simple, b.x, 0.5, b.z), whitePaintMat);
      bg.rotation.y = b.rotY;
    }

    let lhPivot: THREE.Group | undefined;
    let lhBeamMat: THREE.MeshBasicMaterial | undefined;
    if (cluster.lighthouse) {
      const lh = cluster.lighthouse;
      const lg = new THREE.Group();
      lg.position.set(lh.x, lh.y, lh.z);
      registerTiered(
        addMesh(lg, new THREE.CylinderGeometry(4.2, 5.4, 14, 10), whitePaintMat.simple, 0, 7, 0),
        whitePaintMat,
      );
      registerTiered(
        addMesh(lg, new THREE.CylinderGeometry(3.2, 4.2, 14, 10), craneRedMat.simple, 0, 21, 0),
        craneRedMat,
      );
      registerTiered(addMesh(lg, new THREE.ConeGeometry(3.8, 3.6, 10), craneRedMat.simple, 0, 31.8, 0), craneRedMat);
      addMesh(lg, new THREE.SphereGeometry(1.7, 8, 8), headlightMat, 0, 29.2, 0);
      lhPivot = new THREE.Group();
      lhPivot.position.set(0, 29.2, 0);
      lhBeamMat = new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        transparent: true,
        opacity: 0.14,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const beamGeo = new THREE.ConeGeometry(34, 280, 12, 1, true);
      beamGeo.translate(0, -140, 0);
      beamGeo.rotateX(Math.PI * 0.5);
      lhPivot.add(new THREE.Mesh(beamGeo, lhBeamMat));
      lg.add(lhPivot);
      og.add(lg);
    }
    if (cluster.beaconMast) {
      const bm = cluster.beaconMast;
      registerTiered(
        addMesh(
          og,
          new THREE.CylinderGeometry(0.4, 0.9, bm.height, 6),
          darkSteelMat.simple,
          bm.x,
          bm.y + bm.height * 0.5,
          bm.z,
        ),
        darkSteelMat,
      );
      const bmGeo = new THREE.BufferGeometry();
      bmGeo.setAttribute('position', new THREE.Float32BufferAttribute([bm.x, bm.y + bm.height + 0.4, bm.z], 3));
      og.add(new THREE.Points(bmGeo, redPointsMat));
    }

    og.visible = false;
    root.add(og);
    outerEntries.push({ cx: cluster.cx, cz: cluster.cz, group: og, lhPivot, lhBeamMat });
  }

  const redGeo = new THREE.BufferGeometry();
  redGeo.setAttribute('position', new THREE.Float32BufferAttribute(redBeaconPts, 3));
  const redBeaconCloud = new THREE.Points(redGeo, redPointsMat);

  const greenGeo = new THREE.BufferGeometry();
  greenGeo.setAttribute('position', new THREE.Float32BufferAttribute(greenPadPts, 3));
  const greenPointsMat = new THREE.PointsMaterial({
    map: glowTexture,
    color: 0x4ade80,
    size: 5.5,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.7,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const greenPadCloud = new THREE.Points(greenGeo, greenPointsMat);

  root.add(
    southBayRoot,
    portRoot,
    farmsRoot,
    railRoot,
    northInfraRoot,
    sePylonRoot,
    eastCoveRoot,
    ridgeObsRoot,
    skiRoot,
    offshoreRigRoot,
    buoysRoot,
    redBeaconCloud,
    greenPadCloud,
  );
  scene.add(root);

  const trainSample: PolylineSampleOut = { x: 0, y: 0, z: 0, headingRad: 0, dirX: 0, dirZ: 1 };
  const gondolaSample = { x: 0, y: 0, z: 0, headingRad: 0 };
  let lastTrainUpdateSec = -1;
  let lastGondolaUpdateSec = -1;

  const syncClusterVisibility = (focusPos?: THREE.Vector3): void => {
    const fx = focusPos ? focusPos.x : anchorX;
    const fz = focusPos ? focusPos.z : anchorZ;
    southBayRoot.visible = Math.hypot(fx - 60, fz - 1410) < 4600;
    portRoot.visible = Math.hypot(fx - 435, fz - 1735) < 4400;
    farmsRoot.visible = Math.hypot(fx - 800, fz - 100) < 4600;
    railRoot.visible = Math.hypot(fx - 80, fz - 1000) < 4200;
    northInfraRoot.visible = Math.hypot(fx + 150, fz + 1270) < 4500;
    sePylonRoot.visible = Math.hypot(fx - 485, fz - 860) < 4000;
    eastCoveRoot.visible = Math.hypot(fx - 1800, fz + 1430) < 4000;
    ridgeObsRoot.visible = Math.hypot(fx - OBSERVATORY_SPEC.x, fz - OBSERVATORY_SPEC.z) < 4200;
    skiRoot.visible = Math.hypot(fx - 840, fz - 250) < 4200;
    offshoreRigRoot.visible = Math.hypot(fx - OFFSHORE_RIG_SPEC.cx, fz - OFFSHORE_RIG_SPEC.cz) < 4600;
    buoysRoot.visible = Math.hypot(fx - 950, fz - 500) < 3400;

    for (const oe of outerEntries) {
      const inTerrainWindow = Math.abs(oe.cx - anchorX) < 2120 && Math.abs(oe.cz - anchorZ) < 2120;
      oe.group.visible = inTerrainWindow && Math.hypot(fx - oe.cx, fz - oe.cz) < 4200;
    }
  };

  syncClusterVisibility();

  return {
    setSimpleMode(simple: boolean): void {
      for (const entry of tieredEntries) {
        entry.mesh.material = simple ? entry.simpleMat : entry.advMat;
        entry.mesh.castShadow = !simple && entry.castAdv;
        entry.mesh.receiveShadow = !simple && entry.receiveAdv;
      }
      for (let i = 0; i < advHiddenMeshes.length; i++) {
        advHiddenMeshes[i].visible = simple;
      }
      sbStreetlightGroup.visible = !simple;
    },

    setTerrainAnchor(ax: number, az: number): void {
      anchorX = ax;
      anchorZ = az;
      syncClusterVisibility();
    },

    update(elapsedSec: number, duskNightFrac: number, fogActive: boolean, focusPos: THREE.Vector3): void {
      syncClusterVisibility(focusPos);

      const nightGlow = clamp(duskNightFrac, 0, 1);
      const warmScale = 0.22 + nightGlow * 2.35;
      warmWindowMat.color.setRGB(warmScale * 1.12, warmScale * 0.86, warmScale * 0.34);
      const coolScale = 0.25 + nightGlow * 2.2;
      coolWindowMat.color.setRGB(coolScale * 0.65, coolScale * 0.88, coolScale * 1.15);

      const pulse = 0.5 + 0.5 * Math.sin(elapsedSec * 4.0);
      redPointsMat.opacity = 0.35 + (0.45 + nightGlow * 0.2) * pulse;
      redPointsMat.size = 14 + nightGlow * 7;
      greenPointsMat.opacity = 0.32 + nightGlow * 0.58;

      if (railRoot.visible) {
        const showTrain = focusPos.y <= 1200;
        trainCarMesh.visible = showTrain;
        trainWinMesh.visible = showTrain;
        if (!showTrain) {
          trainHeadMesh.visible = false;
        } else {
          trainHeadMesh.visible = nightGlow > 0.12;
          const distRail = Math.hypot(focusPos.x - 80, focusPos.z - 1000);
          if (
            distRail < 1200 ||
            elapsedSec < lastTrainUpdateSec ||
            elapsedSec - lastTrainUpdateSec >= 0.05 ||
            lastTrainUpdateSec < 0
          ) {
            lastTrainUpdateSec = elapsedSec;
            for (let i = 0; i < TRAIN_CAR_COUNT; i++) {
              getTrainCarPose(i, elapsedSec, trainSample);
              dummy.position.set(trainSample.x, trainSample.y + 1.6, trainSample.z);
              dummy.rotation.set(0, trainSample.headingRad, 0);
              dummy.scale.setScalar(1);
              dummy.updateMatrix();
              trainCarMesh.setMatrixAt(i, dummy.matrix);
              trainWinMesh.setMatrixAt(i, dummy.matrix);
              if (i === 0) {
                trainHeadMesh.position.set(
                  trainSample.x + trainSample.dirX * 6.85,
                  trainSample.y + 1.6,
                  trainSample.z + trainSample.dirZ * 6.85,
                );
                trainHeadMesh.rotation.set(0, trainSample.headingRad, 0);
                trainHeadMesh.visible = nightGlow > 0.12;
              }
            }
            trainCarMesh.instanceMatrix.needsUpdate = true;
            trainWinMesh.instanceMatrix.needsUpdate = true;
          }
        }
      }

      if (northInfraRoot.visible) {
        spillwayFoamMat.opacity = 0.62 + 0.14 * Math.sin(elapsedSec * 5.2);
      }

      if (skiRoot.visible) {
        const showGondola = focusPos.y <= 1200;
        gondolaCabMesh.visible = showGondola;
        gondolaWinMesh.visible = showGondola;
        if (showGondola) {
          const distSki = Math.hypot(focusPos.x - 840, focusPos.z - 250);
          if (
            distSki < 1200 ||
            elapsedSec < lastGondolaUpdateSec ||
            elapsedSec - lastGondolaUpdateSec >= 0.05 ||
            lastGondolaUpdateSec < 0
          ) {
            lastGondolaUpdateSec = elapsedSec;
            for (let i = 0; i < GONDOLA_CABIN_COUNT; i++) {
              getGondolaCabinPose(i, elapsedSec, gondolaSample);
              dummy.position.set(gondolaSample.x, gondolaSample.y, gondolaSample.z);
              dummy.rotation.set(0, gondolaSample.headingRad, 0);
              dummy.scale.setScalar(1);
              dummy.updateMatrix();
              gondolaCabMesh.setMatrixAt(i, dummy.matrix);
              gondolaWinMesh.setMatrixAt(i, dummy.matrix);
            }
            gondolaCabMesh.instanceMatrix.needsUpdate = true;
            gondolaWinMesh.instanceMatrix.needsUpdate = true;
          }
        }
      }

      if (offshoreRigRoot.visible) {
        const flicker = 0.86 + 0.28 * Math.sin(elapsedSec * 14.5) + 0.12 * Math.cos(elapsedSec * 23.0);
        rigFlareMesh.scale.set(flicker, 0.85 + 0.35 * flicker, flicker);
        rigFlareHalo.scale.setScalar((19 + nightGlow * 9) * flicker);
      }

      if (buoysRoot.visible) {
        const hideHigh = focusPos.y > 1100;
        buoyBodyMesh.visible = !hideHigh;
        buoyLampMesh.visible = !hideHigh;
        if (!hideHigh) {
          const distBuoys = Math.hypot(focusPos.x - 950, focusPos.z - 500);
          const throttleOk =
            distBuoys < 900 || elapsedSec < lastSlowUpdateSec || elapsedSec - lastSlowUpdateSec >= 0.05;
          if (throttleOk) {
            lastSlowUpdateSec = elapsedSec;
            for (let i = 0; i < CHANNEL_BUOYS.length; i++) {
              const b = CHANNEL_BUOYS[i];
              const bob = Math.sin(elapsedSec * 2.1 + i * 0.9) * 0.22;
              const tilt = Math.sin(elapsedSec * 1.5 + i * 1.3) * 0.08;
              dummy.position.set(b.x, 1.4 + bob, b.z);
              dummy.rotation.set(tilt, 0, -tilt * 0.8);
              dummy.scale.setScalar(1);
              dummy.updateMatrix();
              buoyBodyMesh.setMatrixAt(i, dummy.matrix);

              const lampOn = Math.sin(elapsedSec * 3.1 + i * 1.1) > -0.25 ? 1 : 0.18;
              dummy.position.set(b.x, 3.85 + bob, b.z);
              dummy.scale.setScalar(lampOn);
              dummy.updateMatrix();
              buoyLampMesh.setMatrixAt(i, dummy.matrix);
            }
            buoyBodyMesh.instanceMatrix.needsUpdate = true;
            buoyLampMesh.instanceMatrix.needsUpdate = true;
          }
        }
      }

      for (const oe of outerEntries) {
        if (!oe.group.visible || !oe.lhPivot || !oe.lhBeamMat) continue;
        oe.lhPivot.rotation.y = elapsedSec * 1.15;
        oe.lhBeamMat.opacity = Math.max(nightGlow * 0.2, fogActive ? 0.16 : 0.025);
      }
    },

    dispose(): void {
      scene.remove(root);
      const tieredMats = new Set<THREE.Material>();
      for (const pair of tieredCache.values()) {
        tieredMats.add(pair.simple);
        tieredMats.add(pair.adv);
      }
      disposeObjectTree(root, tieredMats);
      for (const m of tieredMats) m.dispose();
    },
  };
}
