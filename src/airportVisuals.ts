import * as THREE from 'three';
import { clamp, DEG2RAD, setCraftOrientation } from './math';
import {
  addBox,
  addMesh,
  buildLandingGearGroup,
  buildSharedCraftAirframe,
  type createSharedCraftGeometries,
  disposeObjectTree,
} from './meshUtils';
import {
  AIRFIELDS,
  AREA_52_FUEL_POS,
  AREA_52_HANGAR_52,
  AREA_52_HELIPAD_POS,
  AREA_52_PAVED_ZONES,
  AREA_52_POS,
  AREA_52_RADAR_POS,
  AREA_52_RADOME_POS,
  AREA_52_SHELTERS,
  AREA_52_SILO_POS,
  AREA_52_TOWER_POS,
  AREA_52_WATCHTOWERS,
  getAimOffset,
  heavyRunwayLocalToWorld,
  MONOLITH_POS,
  RDG_PAVED_ZONES,
  VLY_FUEL_FARM,
  VLY_HANGARS,
  VLY_PAVED_ZONES,
  VLY_RADAR_POS,
  VLY_TERMINAL_SPEC,
  type HangarVisualSpec,
  type PavedZoneDef,
} from './terrain';
import type { ProceduralTextures } from './textures';

interface Area52VisualState {
  readonly cleared: boolean;
  readonly intruder: boolean;
  readonly monolithAwake: boolean;
  readonly siloOpenFrac: number;
}

interface AirportVisuals {
  update(elapsedSec: number, runwayGlowBoost: number, haloOpacity: number, area52?: Area52VisualState): void;
  setTerrainAnchor(ax: number, az: number): void;
  dispose(): void;
}

const VLY_ELEV = AIRFIELDS[0].elevation;
const RDG = AIRFIELDS[1];
const VLY_H = AIRFIELDS[2];

function createArchedRoofGeo(width: number, depth: number, archHeight: number): THREE.ExtrudeGeometry {
  const rOuter = depth * 0.5;
  const rInner = Math.max(0.5, rOuter - 0.55);
  const shape = new THREE.Shape();
  const segs = 14;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI;
    const x = Math.cos(a) * rOuter;
    const y = Math.sin(a) * archHeight;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = segs; i >= 0; i--) {
    const a = (i / segs) * Math.PI;
    shape.lineTo(Math.cos(a) * rInner, Math.sin(a) * Math.max(0.2, archHeight - 0.55));
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false });
  geo.rotateY(Math.PI / 2);
  geo.translate(-width * 0.5, 0, 0);
  return geo;
}

function createGabledRoofGeo(width: number, depth: number, peakHeight: number): THREE.ExtrudeGeometry {
  const halfD = depth * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-halfD - 0.4, 0);
  shape.lineTo(0, peakHeight);
  shape.lineTo(halfD + 0.4, 0);
  shape.lineTo(halfD - 0.5, -0.35);
  shape.lineTo(0, peakHeight - 0.55);
  shape.lineTo(-halfD + 0.5, -0.35);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false });
  geo.rotateY(Math.PI / 2);
  geo.translate(-width * 0.5, 0, 0);
  return geo;
}

const PARKED_GEAR_SPECS: Record<'ga-prop' | 'airliner' | 'jet', readonly [number, number, number, number, number]> = {
  'ga-prop': [1.35, -2.4, 1.0, 0.4, 0.85],
  airliner: [2.7, -10.5, 3.1, 1.2, 1.5],
  jet: [1.55, -3.2, 1.4, 1.1, 0.9],
};

export function createAirportVisuals(
  scene: THREE.Scene,
  textures: ProceduralTextures,
  windowMat: THREE.MeshStandardMaterial,
  sharedCraftGeos: ReturnType<typeof createSharedCraftGeometries>,
): AirportVisuals {
  const root = new THREE.Group();
  const vlyWorldRoot = new THREE.Group();
  const rdgWorldRoot = new THREE.Group();
  const a52WorldRoot = new THREE.Group();
  root.add(vlyWorldRoot, rdgWorldRoot, a52WorldRoot);
  scene.add(root);

  const taxiwayMat = new THREE.MeshStandardMaterial({
    color: 0x2a3038,
    bumpMap: textures.runwayBump,
    bumpScale: 0.04,
    roughness: 0.9,
    metalness: 0.03,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const apronMat = new THREE.MeshStandardMaterial({
    color: 0x454e5b,
    bumpMap: textures.runwayBump,
    bumpScale: 0.03,
    roughness: 0.88,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const hangarFloorMat = new THREE.MeshStandardMaterial({
    color: 0x566170,
    roughness: 0.82,
    metalness: 0.08,
  });
  const yellowLineMat = new THREE.MeshBasicMaterial({
    color: 0xfacc15,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const holdBlackMat = new THREE.MeshBasicMaterial({
    color: 0x0f172a,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.48, metalness: 0.65 });
  const lightMetalMat = new THREE.MeshStandardMaterial({ color: 0xdbe3ec, roughness: 0.55, metalness: 0.25 });
  const timberMat = new THREE.MeshStandardMaterial({ color: 0x7c4a28, roughness: 0.85, metalness: 0.04 });
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x646c75, roughness: 0.92, metalness: 0.05 });
  const fireRedMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.44, metalness: 0.18 });
  const signRedMat = new THREE.MeshBasicMaterial({ color: 0xdc2626 });
  const signYellowMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.18, metalness: 0.5 });
  textures.corrugatedBump.repeat.set(8, 2);
  const makeHaloPointsMat = (color: number, opacity: number, size: number): THREE.PointsMaterial =>
    new THREE.PointsMaterial({
      map: textures.glowHalo,
      color,
      size,
      sizeAttenuation: true,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
  const addHaloCloud = (parent: THREE.Object3D, pts: readonly number[], mat: THREE.PointsMaterial): void => {
    if (pts.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    parent.add(new THREE.Points(geo, mat));
  };
  const blueLightMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const blueHaloMat = makeHaloPointsMat(0x38bdf8, 0.15, 2.6);
  const hangarGlowMat = new THREE.MeshBasicMaterial({ color: 0xfef3c7 });
  const floodLampMat = new THREE.MeshBasicMaterial({ color: 0xfef9c3 });
  const floodHaloMat = makeHaloPointsMat(0xfef3c7, 0.14, 8.5);
  const sharedGeoSet = new Set<THREE.BufferGeometry>(Object.values(sharedCraftGeos));
  const radarBeaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  radarBeaconMat.color.setRGB(3.2, 0.35, 0.2);

  // 1. Paved Taxiways, Aprons & Hangar Floors
  const addPavedZone = (zone: PavedZoneDef, elev: number, parent: THREE.Object3D = vlyWorldRoot): void => {
    const geo = new THREE.PlaneGeometry(zone.width, zone.length);
    geo.rotateX(-Math.PI / 2);
    const mat = zone.kind === 'taxiway' ? taxiwayMat : zone.kind === 'hangar-floor' ? hangarFloorMat : apronMat;
    const mesh = new THREE.Mesh(geo, mat);
    const yOff = zone.kind === 'hangar-floor' ? 0.052 : zone.kind === 'taxiway' ? 0.044 : 0.036;
    mesh.position.set(zone.cx, elev + yOff, zone.cz);
    mesh.rotation.y = -zone.headingDeg * DEG2RAD;
    mesh.receiveShadow = true;
    parent.add(mesh);
  };
  for (const zone of VLY_PAVED_ZONES) addPavedZone(zone, VLY_ELEV, vlyWorldRoot);
  for (const zone of RDG_PAVED_ZONES) addPavedZone(zone, RDG.elevation, rdgWorldRoot);
  for (const zone of AREA_52_PAVED_ZONES) addPavedZone(zone, AREA_52_POS.elevation, a52WorldRoot);

  // 2. Yellow Taxiway Centerlines & Hold-Short Markings
  const addStripe = (
    cx: number,
    cz: number,
    width: number,
    length: number,
    headingDeg: number,
    mat: THREE.Material = yellowLineMat,
    y = VLY_ELEV + 0.05,
    parent: THREE.Object3D = vlyWorldRoot,
  ): void => {
    const geo = new THREE.PlaneGeometry(width, length);
    geo.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(cx, y, cz);
    m.rotation.y = -headingDeg * DEG2RAD;
    parent.add(m);
  };

  const addSegmentLine = (
    ax: number,
    az: number,
    bx: number,
    bz: number,
    width = 0.38,
    y = VLY_ELEV + 0.05,
    parent: THREE.Object3D = vlyWorldRoot,
  ): void => {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) return;
    addStripe((ax + bx) * 0.5, (az + bz) * 0.5, width, len, (Math.atan2(dx, -dz) * 180) / Math.PI, yellowLineMat, y, parent);
  };

  // Alpha + A1..A3
  addSegmentLine(42, -136.5, 42, 540);
  addSegmentLine(18, 540, 42, 540);
  addSegmentLine(18, 260, 50, 260);
  addSegmentLine(18, -20, 42, -20);
  // Bravo + B1..B3
  const brS = heavyRunwayLocalToWorld(-820, 76);
  const brE = heavyRunwayLocalToWorld(820, 76);
  addSegmentLine(brS[0], brS[1], brE[0], brE[1]);
  for (const s of [-820, 280, 820] as const) {
    const pA = heavyRunwayLocalToWorld(s, 28);
    const pB = heavyRunwayLocalToWorld(s, 76);
    addSegmentLine(pA[0], pA[1], pB[0], pB[1]);
    const hs = heavyRunwayLocalToWorld(s, 36);
    addStripe(hs[0], hs[1], 18, 1.35, 60, holdBlackMat, VLY_ELEV + 0.049);
    addStripe(hs[0], hs[1], 18, 0.7, 60, yellowLineMat, VLY_ELEV + 0.052);
  }
  for (const zA of [540, 260, -20] as const) {
    addStripe(22, zA, 14, 1.35, 90, holdBlackMat, VLY_ELEV + 0.049);
    addStripe(22, zA, 14, 0.7, 90, yellowLineMat, VLY_ELEV + 0.052);
  }
  // 36/18 crossing hold-short bars on Bravo
  for (const latSide of [-26, 26] as const) {
    const zCross = -260 - ((latSide - 104) / Math.sin(60 * DEG2RAD)) * 0.5 + 76 / Math.sin(60 * DEG2RAD);
    addStripe(latSide, zCross, 16, 1.35, 90, holdBlackMat, VLY_ELEV + 0.049);
    addStripe(latSide, zCross, 16, 0.7, 90, yellowLineMat, VLY_ELEV + 0.052);
  }
  // Apron connector & terminal gate lead-ins
  const linkE = heavyRunwayLocalToWorld(112, 108);
  addSegmentLine(195, 115, linkE[0], linkE[1]);
  for (const gAlong of VLY_TERMINAL_SPEC.gateAlongs) {
    const gA = heavyRunwayLocalToWorld(gAlong, 115);
    const gB = heavyRunwayLocalToWorld(gAlong, 178);
    addSegmentLine(gA[0], gA[1], gB[0], gB[1], 0.35);
    addStripe(gB[0], gB[1], 5.5, 0.45, 60);
  }
  // Open hangar floor lead-in stripes
  for (const h of VLY_HANGARS) {
    if (!h.openBay) continue;
    addSegmentLine(85, h.cz, h.cx + 8, h.cz, 0.34);
  }

  // Airfield guidance & mandatory hold-short signs beside taxiway intersections
  const signBoxGeo = new THREE.BoxGeometry(2.6, 0.72, 0.32);
  const signPostGeo = new THREE.BoxGeometry(0.14, 0.5, 0.14);
  const addTaxiSign = (x: number, z: number, headingDeg: number, mandatory: boolean): void => {
    const sg = new THREE.Group();
    sg.position.set(x, VLY_ELEV, z);
    sg.rotation.y = -headingDeg * DEG2RAD;
    addMesh(sg, signPostGeo, darkMetalMat, -0.9, 0.25, 0);
    addMesh(sg, signPostGeo, darkMetalMat, 0.9, 0.25, 0);
    addMesh(sg, signBoxGeo, mandatory ? signRedMat : signYellowMat, 0, 0.72, 0, false, false);
    vlyWorldRoot.add(sg);
  };
  for (const zA of [551, 271, -9] as const) addTaxiSign(22.5, zA, 0, true);
  for (const s of [-820, 280, 820] as const) {
    const hsSign = heavyRunwayLocalToWorld(s - 15, 36);
    addTaxiSign(hsSign[0], hsSign[1], 60, true);
  }
  addTaxiSign(54, 390, 90, false);
  addTaxiSign(54, 120, 90, false);

  // 3. Blue Taxiway Edge Lights + Additive Halos
  const edgePts: Array<[number, number]> = [];
  for (let z = -125; z <= 550; z += 38) {
    if (Math.abs(z - 540) < 16 || Math.abs(z - 260) < 16 || Math.abs(z + 20) < 16) continue;
    edgePts.push([33.5, z]);
    if (z < 115 || z > 480) edgePts.push([50.5, z]);
  }
  for (let s = -820; s <= 820; s += 44) {
    if (Math.abs(s + 820) < 18 || Math.abs(s - 280) < 18 || Math.abs(s - 820) < 18) continue;
    const [pN, pS] = [heavyRunwayLocalToWorld(s, 65.5), heavyRunwayLocalToWorld(s, 86.5)];
    if (Math.abs(pN[0]) > 22) edgePts.push(pN);
    if (Math.abs(pS[0]) > 22 && (s < 75 || s > 385)) edgePts.push(pS);
  }

  const blueBulbGeo = new THREE.BoxGeometry(0.32, 0.36, 0.32);
  const blueBulbs = new THREE.InstancedMesh(blueBulbGeo, blueLightMat, edgePts.length);
  const blueHaloPts: number[] = [];
  const lightDummy = new THREE.Object3D();
  for (let i = 0; i < edgePts.length; i++) {
    const [lx, lz] = edgePts[i];
    lightDummy.position.set(lx, VLY_ELEV + 0.18, lz);
    lightDummy.updateMatrix();
    blueBulbs.setMatrixAt(i, lightDummy.matrix);
    if (i % 2 === 0) {
      blueHaloPts.push(lx, VLY_ELEV + 0.34, lz);
    }
  }
  blueBulbs.instanceMatrix.needsUpdate = true;
  vlyWorldRoot.add(blueBulbs);
  addHaloCloud(vlyWorldRoot, blueHaloPts, blueHaloMat);

  // 4. Hangars (Corrugated Steel Panels, Structural Pilasters & Hollow Open Bays)
  const buildHangar = (h: HangarVisualSpec, elev = VLY_ELEV, parent: THREE.Object3D = vlyWorldRoot): void => {
    const wallMat = new THREE.MeshStandardMaterial({
      color: h.wallHex,
      bumpMap: textures.corrugatedBump,
      bumpScale: 0.08,
      roughness: 0.68,
      metalness: 0.28,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      color: h.roofHex,
      bumpMap: textures.corrugatedBump,
      bumpScale: 0.06,
      roughness: 0.58,
      metalness: 0.34,
    });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.62, metalness: 0.38 });
    const g = new THREE.Group();
    g.position.set(h.cx, elev, h.cz);

    const hw = h.width * 0.5;
    const hd = h.depth * 0.5;
    const roofGeo =
      h.roofType === 'arched'
        ? createArchedRoofGeo(h.width + 0.6, h.depth, 3.6)
        : createGabledRoofGeo(h.width + 0.6, h.depth, 3.8);
    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.position.y = h.height;
    roof.castShadow = true;
    roof.receiveShadow = true;
    g.add(roof);
    addMesh(g, new THREE.SphereGeometry(0.24, 6, 6), radarBeaconMat, 0, h.height + 3.9, 0);

    const pilasterGeo = new THREE.BoxGeometry(0.45, h.height, 0.45);
    for (const pz of [-hd + 2, 0, hd - 2] as const) {
      addMesh(g, pilasterGeo, trimMat, -hw + 0.15, h.height * 0.5, pz, true, true);
      addMesh(g, pilasterGeo, trimMat, hw - 0.15, h.height * 0.5, pz, true, true);
    }

    if (!h.openBay) {
      addBox(g, h.width, h.height, h.depth, wallMat, 0, h.height * 0.5, 0, true, true);
      // Sliding door panels & painted hangar bay fascia on apron-facing -X face
      addBox(g, 0.35, h.height * 0.82, h.depth * 0.78, trimMat, -hw - 0.12, h.height * 0.41, 0, true, true);
      addBox(g, 0.45, 0.9, h.depth * 0.88, roofMat, -hw - 0.14, h.height * 0.9, 0, true, true);
      addBox(g, 0.38, 1.3, 4.2, signYellowMat, -hw - 0.18, h.height * 0.78, -hd * 0.32);
      if (h.id.startsWith('a52-has')) {
        // Concrete blast wing walls flanking HAS doorway
        addBox(g, 5.5, h.height * 0.72, 1.1, stoneMat, -hw - 2.6, h.height * 0.36, -hd + 0.6, true, true);
        addBox(g, 5.5, h.height * 0.72, 1.1, stoneMat, -hw - 2.6, h.height * 0.36, hd - 0.6, true, true);
      }
    } else {
      const wt = 1.4;
      const sideWallGeo = new THREE.BoxGeometry(h.width, h.height, wt);
      addMesh(g, sideWallGeo, wallMat, 0, h.height * 0.5, -hd + wt * 0.5, true, true);
      addMesh(g, sideWallGeo, wallMat, 0, h.height * 0.5, hd - wt * 0.5, true, true);
      addBox(g, wt, h.height, h.depth, wallMat, hw - wt * 0.5, h.height * 0.5, 0, true, true);
      // Retracted sliding door pockets at -X corners + header fascia + roof steel trusses above clear envelope
      const pocketGeo = new THREE.BoxGeometry(0.6, h.height * 0.92, 2.4);
      addMesh(g, pocketGeo, trimMat, -hw + 0.25, h.height * 0.46, -hd + 1.4, true, true);
      addMesh(g, pocketGeo, trimMat, -hw + 0.25, h.height * 0.46, hd - 1.4, true, true);
      addBox(g, 0.8, 1.1, h.depth, roofMat, -hw + 0.3, h.height - 0.45, 0, true, true);
      const trussGeo = new THREE.BoxGeometry(0.32, 0.38, h.depth - 2.8);
      for (const tx of [-hw * 0.45, 0, hw * 0.45] as const) {
        addMesh(g, trussGeo, trimMat, tx, h.height - 0.45, 0);
      }
      // Interior ceiling light strips
      const stripGeo = new THREE.BoxGeometry(h.width * 0.72, 0.18, 0.7);
      addMesh(g, stripGeo, hangarGlowMat, 0, h.height - 0.25, -4.5);
      addMesh(g, stripGeo, hangarGlowMat, 0, h.height - 0.25, 4.5);
    }
    parent.add(g);
  };
  for (const h of VLY_HANGARS) buildHangar(h, VLY_ELEV, vlyWorldRoot);
  buildHangar(AREA_52_HANGAR_52, AREA_52_POS.elevation, a52WorldRoot);
  for (const s of AREA_52_SHELTERS) buildHangar(s, AREA_52_POS.elevation, a52WorldRoot);

  // 5. Alpine Glass & Timber Terminal, Articulated Jetways & Landside Shuttles (VLY-H local space)
  const termGroup = new THREE.Group();
  termGroup.position.set(VLY_H.cx, VLY_H.elevation, VLY_H.cz);
  termGroup.rotation.y = -VLY_H.headingDeg * DEG2RAD;
  const termWallMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.68, metalness: 0.18 });
  const termRoofMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6, metalness: 0.35 });
  const jetwayMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.6, metalness: 0.28 });

  const { latCenter, alongCenter, length: tLen, depth: tDepth, height: tHeight, gateAlongs } = VLY_TERMINAL_SPEC;
  const tzCenter = -alongCenter;
  addBox(termGroup, tDepth, 10, tLen, termWallMat, latCenter, 5, tzCenter, true, true);
  addBox(termGroup, 30, 6, 120, termWallMat, latCenter, 13, tzCenter, true, true);
  addBox(termGroup, 48, 1.4, tLen + 10, termRoofMat, latCenter - 3, tHeight + 0.7, tzCenter, true, true);
  // Warm cantilevered timber fascia soffit & vertical glass curtain mullions
  addBox(termGroup, 48.4, 0.7, tLen + 10.4, timberMat, latCenter - 3, tHeight + 0.1, tzCenter, true, false);
  addBox(termGroup, 0.6, 5.2, tLen - 14, windowMat, latCenter - tDepth * 0.5 - 0.15, 5.8, tzCenter);
  addBox(termGroup, 0.6, 3.6, 110, windowMat, latCenter - 15 - 0.15, 13.0, tzCenter);
  const mullionGeo = new THREE.BoxGeometry(0.45, 10, 0.55);
  for (let mz = tzCenter - tLen * 0.45; mz <= tzCenter + tLen * 0.45; mz += 22) {
    addMesh(termGroup, mullionGeo, darkMetalMat, latCenter - tDepth * 0.5 - 0.25, 5, mz, true, false);
  }
  const colGeo = new THREE.BoxGeometry(1.1, 10, 1.1);
  for (let cz = tzCenter - tLen * 0.46; cz <= tzCenter + tLen * 0.46; cz += 28) {
    addMesh(termGroup, colGeo, stoneMat, latCenter - tDepth * 0.5 - 2.4, 5, cz, true, true);
  }
  // Rooftop mechanical units
  const hvacGeo = new THREE.BoxGeometry(8, 2.2, 12);
  for (const rOff of [-35, 0, 35] as const) {
    addMesh(termGroup, hvacGeo, darkMetalMat, latCenter + 4, tHeight + 2.5, tzCenter + rOff, true, true);
  }
  // 4 Articulated Passenger Jetways + wheel bogie drive carriages
  const jetwayGeo = new THREE.BoxGeometry(24, 3.2, 4.4);
  const jetwayCabGeo = new THREE.BoxGeometry(2.4, 3.6, 4.8);
  const jetwayColGeo = new THREE.BoxGeometry(1.2, 4.2, 1.8);
  const bogieGeo = new THREE.BoxGeometry(2.8, 0.75, 2.6);
  for (const gs of gateAlongs) {
    const gz = -gs;
    addMesh(termGroup, jetwayGeo, jetwayMat, 198, 5.6, gz, true, true);
    addMesh(termGroup, jetwayCabGeo, darkMetalMat, 186.2, 5.6, gz, true, true);
    addMesh(termGroup, jetwayColGeo, darkMetalMat, 190, 2.1, gz, true, true);
    addMesh(termGroup, bogieGeo, darkMetalMat, 190, 0.4, gz, true, false);
  }
  // Landside curb canopy & airport shuttle coaches
  addBox(termGroup, 6.5, 0.5, 96, timberMat, latCenter + tDepth * 0.5 + 3.2, 4.6, tzCenter, true, false);
  const shuttleMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45, metalness: 0.15 });
  for (const sz of [tzCenter - 32, tzCenter + 24] as const) {
    addBox(termGroup, 2.6, 2.8, 9.5, shuttleMat, latCenter + tDepth * 0.5 + 7.2, 1.5, sz, true, true);
    addBox(termGroup, 2.68, 0.9, 7.6, windowMat, latCenter + tDepth * 0.5 + 7.2, 2.1, sz);
  }
  vlyWorldRoot.add(termGroup);

  // ARFF Fire Station & 2 Oshkosh Crash Tenders at south apron margin
  const arffGroup = new THREE.Group();
  arffGroup.position.set(164, VLY_ELEV, 472);
  addBox(arffGroup, 16, 6.2, 20, lightMetalMat, 0, 3.1, 0, true, true);
  addBox(arffGroup, 16.4, 0.9, 20.4, fireRedMat, 0, 5.8, 0, true, false);
  for (const dz of [-4.6, 4.6] as const) {
    addBox(arffGroup, 0.35, 4.6, 5.8, darkMetalMat, -8.08, 2.3, dz, true, false);
  }
  const tenderTireGeo = new THREE.CylinderGeometry(0.65, 0.65, 0.55, 10);
  tenderTireGeo.rotateX(Math.PI / 2);
  for (const tz of [-4.6, 4.6] as const) {
    const truck = new THREE.Group();
    truck.position.set(-16, 0, tz);
    addBox(truck, 7.4, 2.3, 2.7, fireRedMat, 0, 1.75, 0, true, true);
    addBox(truck, 2.2, 1.35, 2.5, glassMat, -2.55, 2.1, 0);
    addBox(truck, 2.8, 0.28, 0.28, lightMetalMat, -3.2, 3.05, 0);
    for (const wx of [-2.4, 0.6, 2.6] as const) {
      for (const wz of [-1.25, 1.25] as const) {
        addMesh(truck, tenderTireGeo, darkMetalMat, wx, 0.65, wz, false, false);
      }
    }
    arffGroup.add(truck);
  }
  vlyWorldRoot.add(arffGroup);

  // 6. Fuel Farm (Catwalk, Manifold Pipes, Bollards) & Rotating ASR Surveillance Radar
  const fuelGroup = new THREE.Group();
  fuelGroup.position.set(VLY_FUEL_FARM.cx, VLY_ELEV, VLY_FUEL_FARM.cz);
  addBox(fuelGroup, 36, 0.8, 26, apronMat, 0, 0.4, 0, true, true);
  addBox(fuelGroup, 36.3, 0.72, 26.3, yellowLineMat, 0, 0.36, 0);
  const tankMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.48, metalness: 0.25 });
  const tankRedMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.55, metalness: 0.15 });
  const tankGeo = new THREE.CylinderGeometry(2.6, 2.6, 18, 14);
  tankGeo.rotateZ(Math.PI / 2);
  const bandGeo = new THREE.CylinderGeometry(2.64, 2.64, 2.2, 14);
  bandGeo.rotateZ(Math.PI / 2);
  const cradleGeo = new THREE.BoxGeometry(1.2, 1.5, 4.2);
  for (const tz of [-7, 0, 7] as const) {
    const tank = new THREE.Mesh(tankGeo, tankMat);
    tank.position.set(0, 3.6, tz);
    tank.castShadow = true;
    fuelGroup.add(tank);
    const band = new THREE.Mesh(bandGeo, tankRedMat);
    band.position.set(0, 3.6, tz);
    fuelGroup.add(band);
    addMesh(fuelGroup, cradleGeo, darkMetalMat, -5.5, 1.4, tz, true, true);
    addMesh(fuelGroup, cradleGeo, darkMetalMat, 5.5, 1.4, tz, true, true);
  }
  addBox(fuelGroup, 1.8, 0.25, 20, darkMetalMat, 0, 6.45, 0, true, false);
  addBox(fuelGroup, 0.55, 0.55, 16, darkMetalMat, -10.2, 2.2, 0, true, false);
  addBox(fuelGroup, 2.2, 2.6, 2.4, tankRedMat, -13.5, 1.3, 0, true, true);
  const bollardGeo = new THREE.CylinderGeometry(0.18, 0.18, 1.2, 6);
  for (const bx of [-16.5, 0, 16.5] as const) {
    addMesh(fuelGroup, bollardGeo, signYellowMat, bx, 1.1, -11.8);
    addMesh(fuelGroup, bollardGeo, signYellowMat, bx, 1.1, 11.8);
  }
  vlyWorldRoot.add(fuelGroup);

  const radarGroup = new THREE.Group();
  radarGroup.position.set(VLY_RADAR_POS.cx, VLY_ELEV, VLY_RADAR_POS.cz);
  addBox(radarGroup, 8, 3.2, 8, lightMetalMat, 0, 1.6, 0, true, true);
  const radarLegGeo = new THREE.CylinderGeometry(0.22, 0.32, 16, 6);
  for (const [lx, lz] of [
    [-2.4, -2.4],
    [2.4, -2.4],
    [-2.4, 2.4],
    [2.4, 2.4],
  ] as const) {
    const leg = new THREE.Mesh(radarLegGeo, darkMetalMat);
    leg.position.set(lx * 0.8, 11, lz * 0.8);
    leg.castShadow = true;
    radarGroup.add(leg);
  }
  const radarPlatformGeo = new THREE.BoxGeometry(4.4, 0.25, 4.4);
  for (const ry of [7, 11.5, 16] as const) {
    addMesh(radarGroup, radarPlatformGeo, darkMetalMat, 0, ry, 0, true, true);
  }
  addBox(radarGroup, 3.6, 1.0, 3.6, lightMetalMat, 0, 19.2, 0, true, true);
  const radarRotor = new THREE.Group();
  radarRotor.position.set(0, 20.6, 0);
  const dish = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.4, 2.1, 10, 1, false, -0.85, 1.7), tankMat);
  dish.rotation.x = 0.15;
  dish.castShadow = true;
  addBox(radarRotor, 6.2, 0.45, 0.55, yellowLineMat, 0, 1.45, 0);
  const rBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 8), radarBeaconMat);
  rBeacon.position.set(0, 2.1, 0);
  radarRotor.add(dish, rBeacon);
  radarGroup.add(radarRotor);
  vlyWorldRoot.add(radarGroup);

  // 7. Apron Floodlight Masts
  const floodPoleGeo = new THREE.CylinderGeometry(0.18, 0.28, 18, 6);
  const floodHeadGeo = new THREE.BoxGeometry(2.4, 0.6, 0.9);
  const vlyFloodHaloPts: number[] = [];
  const a52FloodHaloPts: number[] = [];
  const addFloodMast = (
    wx: number,
    wz: number,
    haloPts: number[],
    elev = VLY_ELEV,
    parent: THREE.Object3D = vlyWorldRoot,
  ): void => {
    const pole = new THREE.Mesh(floodPoleGeo, darkMetalMat);
    pole.position.set(wx, elev + 9, wz);
    pole.castShadow = true;
    addMesh(parent, floodHeadGeo, floodLampMat, wx, elev + 18.1, wz);
    haloPts.push(wx, elev + 18.1, wz);
    parent.add(pole);
  };
  for (const [fx, fz] of [
    [130, 265],
    [130, 460],
    [220, 170],
    heavyRunwayLocalToWorld(120, 212),
    heavyRunwayLocalToWorld(230, 212),
    heavyRunwayLocalToWorld(340, 212),
  ] as const) {
    addFloodMast(fx, fz, vlyFloodHaloPts);
  }
  addHaloCloud(vlyWorldRoot, vlyFloodHaloPts, floodHaloMat);

  // 8. Static Parked Aircraft at Valley Intl
  const placeStatic = (
    parent: THREE.Object3D,
    kind: 'ga-prop' | 'airliner' | 'jet',
    liveryHex: number,
    accentHex: number,
    x: number,
    y: number,
    z: number,
    headingDeg: number,
  ): void => {
    const craft = new THREE.Group();
    const livMat = new THREE.MeshStandardMaterial({ color: liveryHex, roughness: 0.45, metalness: 0.2 });
    const accMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.42, metalness: 0.25 });
    buildSharedCraftAirframe(
      craft,
      kind === 'jet' ? 'patrol-jet' : kind,
      { livery: livMat, accent: accMat, dark: darkMetalMat, glass: glassMat },
      sharedCraftGeos,
      false,
    );
    const [gearH, noseZ, mainX, mainZ, tireScale] = PARKED_GEAR_SPECS[kind];
    craft.add(buildLandingGearGroup(sharedCraftGeos, darkMetalMat, gearH, noseZ, mainX, mainZ, tireScale));
    craft.position.set(x, y + gearH, z);
    setCraftOrientation(craft.quaternion, headingDeg * DEG2RAD, 0, 0);
    parent.add(craft);
  };

  const g1 = heavyRunwayLocalToWorld(135, 168);
  const g4 = heavyRunwayLocalToWorld(325, 168);
  placeStatic(vlyWorldRoot, 'airliner', 0xf8fafc, 0x2563eb, g1[0], VLY_ELEV, g1[1], 150);
  placeStatic(vlyWorldRoot, 'airliner', 0xfef3c7, 0xd97706, g4[0], VLY_ELEV, g4[1], 150);
  placeStatic(vlyWorldRoot, 'ga-prop', 0xf8fafc, 0x0284c7, 88, VLY_ELEV, 305, 270);
  placeStatic(vlyWorldRoot, 'jet', 0x64748b, 0xf59e0b, 88, VLY_ELEV, 345, 270);
  placeStatic(vlyWorldRoot, 'ga-prop', 0xfef9c3, 0x16a34a, 108, VLY_ELEV, 195, 290);
  placeStatic(vlyWorldRoot, 'ga-prop', 0xf8fafc, 0x10b981, 155, VLY_ELEV, 422, 270);

  // 9. Ridge Strip (RDG) Alpine Timber Lodge & Helipad H
  const rdgGroup = new THREE.Group();
  rdgGroup.position.set(RDG.cx, RDG.elevation, RDG.cz);
  rdgGroup.rotation.y = -RDG.headingDeg * DEG2RAD;
  const lodgeLogMat = new THREE.MeshStandardMaterial({
    color: 0x7c4f2b,
    bumpMap: textures.corrugatedBump,
    bumpScale: 0.05,
    roughness: 0.86,
  });
  const bushRoofMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.72, metalness: 0.2 });
  const drumMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.65, metalness: 0.2 });

  const shedX = RDG.width * 0.5 + 16; // 30
  const shedZ = 40;
  addBox(rdgGroup, 12.4, 0.75, 12.4, stoneMat, shedX, 0.375, shedZ, true, true);
  addBox(rdgGroup, 12, 3.6, 12, lodgeLogMat, shedX, 2.5, shedZ, true, true);
  const rdgRoof = new THREE.Mesh(createGabledRoofGeo(13.2, 13.4, 2.1), bushRoofMat);
  rdgRoof.position.set(shedX, 4.2, shedZ);
  rdgRoof.castShadow = true;
  rdgGroup.add(rdgRoof);
  // Stone fireplace chimney, warm lodge glow window & apron hangar bay door
  addBox(rdgGroup, 1.5, 6.2, 1.5, stoneMat, shedX + 5.1, 3.1, shedZ + 3.2, true, true);
  addBox(rdgGroup, 6.5, 3.2, 0.35, darkMetalMat, shedX, 1.85, shedZ - 6.05, true, true);
  addBox(rdgGroup, 0.32, 1.5, 4.2, windowMat, shedX - 6.02, 2.6, shedZ);
  addBox(rdgGroup, 1.2, 1.8, 0.9, drumMat, shedX - 8.2, 0.9, shedZ + 6.5, true, true);

  // Circular Helipad H helper shared by RDG & Area 52
  const addHelipad = (parent: THREE.Object3D, cx: number, y: number, cz: number): void => {
    const padGeo = new THREE.CircleGeometry(7.2, 20);
    padGeo.rotateX(-Math.PI / 2);
    addMesh(parent, padGeo, stoneMat, cx, y + 0.052, cz);
    const ringGeo = new THREE.RingGeometry(6.3, 6.9, 20);
    ringGeo.rotateX(-Math.PI / 2);
    addMesh(parent, ringGeo, yellowLineMat, cx, y + 0.06, cz);
    addBox(parent, 0.7, 0.02, 4.4, lightMetalMat, cx - 1.5, y + 0.06, cz);
    addBox(parent, 0.7, 0.02, 4.4, lightMetalMat, cx + 1.5, y + 0.06, cz);
    addBox(parent, 2.3, 0.02, 0.7, lightMetalMat, cx, y + 0.06, cz);
  };

  // Circular Alpine Helipad H on western RDG apron
  addHelipad(rdgGroup, 28, 0, 12);

  const drumGeo = new THREE.CylinderGeometry(0.38, 0.38, 1.05, 8);
  for (const [dx, dz] of [
    [-2.0, -7.8],
    [-1.0, -7.8],
    [-1.5, -8.8],
    [-0.5, -8.8],
  ] as const) {
    const drum = new THREE.Mesh(drumGeo, drumMat);
    drum.position.set(shedX + dx, 0.525, shedZ + dz);
    drum.castShadow = true;
    rdgGroup.add(drum);
  }
  placeStatic(rdgGroup, 'ga-prop', 0xfef3c7, 0xb45309, 24, 0, 58, 180);
  rdgWorldRoot.add(rdgGroup);

  // 10. Area 52 Groom Lake Military Flight-Test Base
  const a52Elev = AREA_52_POS.elevation;
  const a52Group = new THREE.Group();
  a52Group.position.set(AREA_52_POS.x, a52Elev, AREA_52_POS.z);
  a52WorldRoot.add(a52Group);

  // 10a. Runway 36/18 (36m x 750m), markings, blast-pad chevrons & Foxtrot taxiway lines
  const a52RwyMat = new THREE.MeshStandardMaterial({
    map: textures.runwayAlbedo,
    bumpMap: textures.runwayBump,
    bumpScale: 0.06,
    roughness: 0.9,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  addBox(a52Group, AREA_52_POS.width, 0.12, AREA_52_POS.length, new THREE.MeshStandardMaterial({ color: 0x23272e, roughness: 0.9 }), 0, -0.02, 0, false, true);
  const a52DeckGeo = new THREE.PlaneGeometry(AREA_52_POS.width, AREA_52_POS.length);
  a52DeckGeo.rotateX(-Math.PI / 2);
  const a52Uv = a52DeckGeo.attributes.uv;
  const a52RepeatY = Math.round(AREA_52_POS.length / 40);
  for (let i = 0; i < a52Uv.count; i++) a52Uv.setY(i, i < 2 ? a52RepeatY : 0);
  a52Uv.needsUpdate = true;
  addMesh(a52Group, a52DeckGeo, a52RwyMat, 0, 0.065, 0, false, true);

  const a52SkidMat = new THREE.MeshBasicMaterial({
    map: textures.runwaySkid,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const a52SkidGeo = new THREE.PlaneGeometry(AREA_52_POS.width * 0.65, 90);
  a52SkidGeo.rotateX(-Math.PI / 2);
  const a52AimZ = getAimOffset(AREA_52_POS);
  addMesh(a52Group, a52SkidGeo, a52SkidMat, 0, 0.085, a52AimZ);
  addMesh(a52Group, a52SkidGeo, a52SkidMat, 0, 0.085, -a52AimZ).rotation.y = Math.PI;

  const a52StripeMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.85,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
  });
  const a52DashGeo = new THREE.PlaneGeometry(0.9, 18);
  a52DashGeo.rotateX(-Math.PI / 2);
  for (let z = -AREA_52_POS.length * 0.5 + 55; z <= AREA_52_POS.length * 0.5 - 55; z += 38) {
    addMesh(a52Group, a52DashGeo, a52StripeMat, 0, 0.105, z, false, true);
  }
  const a52KeyGeo = new THREE.PlaneGeometry(1.5, 20);
  a52KeyGeo.rotateX(-Math.PI / 2);
  for (const endZ of [-AREA_52_POS.length * 0.5 + 24, AREA_52_POS.length * 0.5 - 24]) {
    for (let x = -13; x <= 13; x += 4) {
      if (Math.abs(x) >= 1) addMesh(a52Group, a52KeyGeo, a52StripeMat, x, 0.105, endZ, false, true);
    }
  }
  const a52AimGeo = new THREE.PlaneGeometry(3.0, 24);
  a52AimGeo.rotateX(-Math.PI / 2);
  for (const az of [a52AimZ, -a52AimZ]) {
    for (const side of [-1, 1] as const) addMesh(a52Group, a52AimGeo, a52StripeMat, side * AREA_52_POS.width * 0.24, 0.105, az, false, true);
  }
  const a52NumGeo = new THREE.PlaneGeometry(15, 18);
  a52NumGeo.rotateX(-Math.PI / 2);
  for (const [label, zPos, rotY] of [
    ['36', AREA_52_POS.length * 0.5 - 52, 0],
    ['18', -AREA_52_POS.length * 0.5 + 52, Math.PI],
  ] as const) {
    const numMat = new THREE.MeshBasicMaterial({
      map: textures.getRunwayNumberTexture(label),
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    addMesh(a52Group, a52NumGeo, numMat, 0, 0.115, zPos).rotation.y = rotY;
  }

  // Blast-pad yellow chevrons & Taxiway Foxtrot lines + hold-shorts
  for (const endSign of [-1, 1] as const) {
    const padZ = AREA_52_POS.z + endSign * 393;
    for (const off of [-8, 8] as const) {
      addStripe(AREA_52_POS.x - 8, padZ + off, 0.7, 16, 45 * endSign, yellowLineMat, a52Elev + 0.052, a52WorldRoot);
      addStripe(AREA_52_POS.x + 8, padZ + off, 0.7, 16, -45 * endSign, yellowLineMat, a52Elev + 0.052, a52WorldRoot);
    }
  }
  const a52LineY = a52Elev + 0.05;
  addSegmentLine(AREA_52_POS.x + 58, AREA_52_POS.z - 360, AREA_52_POS.x + 58, AREA_52_POS.z + 360, 0.38, a52LineY, a52WorldRoot);
  for (const dz of [-300, 0, 300] as const) {
    const wz = AREA_52_POS.z + dz;
    addSegmentLine(AREA_52_POS.x + 18, wz, AREA_52_POS.x + 58, wz, 0.38, a52LineY, a52WorldRoot);
    addStripe(AREA_52_POS.x + 26, wz, 14, 1.35, 90, holdBlackMat, a52Elev + 0.049, a52WorldRoot);
    addStripe(AREA_52_POS.x + 26, wz, 14, 0.7, 90, yellowLineMat, a52Elev + 0.052, a52WorldRoot);
  }
  addSegmentLine(AREA_52_POS.x + 58, AREA_52_HANGAR_52.cz, AREA_52_HANGAR_52.cx + 4, AREA_52_HANGAR_52.cz, 0.36, a52LineY, a52WorldRoot);
  addSegmentLine(AREA_52_POS.x + 58, MONOLITH_POS.z, MONOLITH_POS.x - 18, MONOLITH_POS.z, 0.34, a52LineY, a52WorldRoot);
  addHelipad(a52WorldRoot, AREA_52_HELIPAD_POS.x, a52Elev, AREA_52_HELIPAD_POS.z);

  // 10b. Clearance-Gated Tactical Runway & Taxiway Lighting
  const a52EdgeMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
  const a52GreenMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
  const a52RedMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  const a52BlueMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const a52EdgeHaloMat = makeHaloPointsMat(0xf59e0b, 0.34, 3.4);
  const a52GreenHaloMat = makeHaloPointsMat(0x10b981, 0.36, 3.5);
  const a52RedHaloMat = makeHaloPointsMat(0xef4444, 0.36, 3.5);
  const a52BlueHaloMat = makeHaloPointsMat(0x38bdf8, 0.28, 2.5);
  const a52HaloGroup = new THREE.Group();
  a52HaloGroup.visible = false;
  a52Group.add(a52HaloGroup);

  const placeLightRow = (
    pts: readonly (readonly [number, number])[],
    mat: THREE.MeshBasicMaterial,
    haloMat: THREE.PointsMaterial,
    y: number,
    haloEvery = 1,
  ): void => {
    if (pts.length === 0) return;
    const bulbs = new THREE.InstancedMesh(blueBulbGeo, mat, pts.length);
    const haloPts: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const [lx, lz] = pts[i];
      lightDummy.position.set(lx, y, lz);
      lightDummy.updateMatrix();
      bulbs.setMatrixAt(i, lightDummy.matrix);
      if (i % haloEvery === 0) {
        haloPts.push(lx, y + 0.16, lz);
      }
    }
    bulbs.instanceMatrix.needsUpdate = true;
    a52Group.add(bulbs);
    addHaloCloud(a52HaloGroup, haloPts, haloMat);
  };

  const a52RwyEdgePts: Array<[number, number]> = [];
  for (let dz = -375; dz <= 375; dz += 75) {
    a52RwyEdgePts.push([-19.2, dz]);
    if (Math.abs(dz - 300) > 15 && Math.abs(dz) > 15 && Math.abs(dz + 300) > 15) {
      a52RwyEdgePts.push([19.2, dz]);
    }
  }
  const a52GreenPts: Array<[number, number]> = [];
  const a52RedPts: Array<[number, number]> = [];
  for (let lx = -16; lx <= 16; lx += 6.4) {
    a52GreenPts.push([lx, 376.2]);
    a52RedPts.push([lx, -376.2]);
  }
  const a52TaxiPts: Array<[number, number]> = [];
  for (let dz = -360; dz <= 360; dz += 45) {
    if (Math.abs(dz - 300) < 16 || Math.abs(dz) < 16 || Math.abs(dz + 300) < 16) continue;
    a52TaxiPts.push([48.5, dz]);
    if (dz < -220 || (dz > 195 && dz < 210) || dz > 350) a52TaxiPts.push([67.5, dz]);
  }
  placeLightRow(a52RwyEdgePts, a52EdgeMat, a52EdgeHaloMat, 0.24);
  placeLightRow(a52GreenPts, a52GreenMat, a52GreenHaloMat, 0.26);
  placeLightRow(a52RedPts, a52RedMat, a52RedHaloMat, 0.26);
  placeLightRow(a52TaxiPts, a52BlueMat, a52BlueHaloMat, 0.2, 2);

  // 10c. Hangar 52 Black Project Saucer & Doorway Beacons
  const saucerGroup = new THREE.Group();
  saucerGroup.position.set(AREA_52_HANGAR_52.cx + 14.5, a52Elev + 2.1, AREA_52_HANGAR_52.cz);
  const saucerHullMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.24, metalness: 0.88 });
  const saucerRingMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
  saucerRingMat.color.setRGB(1.8, 3.0, 3.6);
  addMesh(saucerGroup, new THREE.CylinderGeometry(4.2, 5.4, 0.85, 24), saucerHullMat, 0, 0, 0, true, true);
  const dome = addMesh(saucerGroup, new THREE.SphereGeometry(2.2, 16, 10), darkMetalMat, 0, 0.4, 0, true, false);
  dome.scale.set(1, 0.55, 1);
  const emitterRing = addMesh(saucerGroup, new THREE.TorusGeometry(4.5, 0.16, 8, 24), saucerRingMat, 0, -0.45, 0);
  emitterRing.rotation.x = Math.PI / 2;
  for (const ang of [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3] as const) {
    const leg = addBox(saucerGroup, 0.25, 2.2, 0.25, darkMetalMat, Math.cos(ang) * 3.1, -1.05, Math.sin(ang) * 3.1);
    leg.rotation.z = -Math.cos(ang) * 0.22;
    leg.rotation.x = Math.sin(ang) * 0.22;
  }
  a52WorldRoot.add(saucerGroup);

  // 10d. Military Ops Control Tower + Sweeping Searchlights
  const a52TowerGroup = new THREE.Group();
  a52TowerGroup.position.set(AREA_52_TOWER_POS.x, a52Elev, AREA_52_TOWER_POS.z);
  addBox(a52TowerGroup, 8, 24, 8, stoneMat, 0, 12, 0, true, true);
  addBox(a52TowerGroup, 13, 5.2, 13, darkMetalMat, 0, 26.6, 0, true, true);
  addBox(a52TowerGroup, 13.3, 2.8, 13.3, windowMat, 0, 26.8, 0);
  addBox(a52TowerGroup, 14, 0.7, 14, stoneMat, 0, 29.4, 0, true, false);
  addBox(a52TowerGroup, 0.2, 6, 0.2, darkMetalMat, -3, 32.5, -3);
  addBox(a52TowerGroup, 0.2, 4.5, 0.2, darkMetalMat, 3, 31.8, 3);
  addMesh(a52TowerGroup, new THREE.SphereGeometry(0.42, 8, 8), radarBeaconMat, 0, 30.2, 0);

  const searchlightMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const searchlightConeGeo = new THREE.CylinderGeometry(7.5, 0.25, 130, 12, 1, true);
  searchlightConeGeo.rotateX(Math.PI / 2);
  searchlightConeGeo.translate(0, 0, 65);
  const searchlightPivots: THREE.Group[] = [];
  for (const lz of [-4.2, 4.2] as const) {
    const yawPivot = new THREE.Group();
    yawPivot.position.set(0, 30.1, lz);
    const pitchPivot = new THREE.Group();
    pitchPivot.rotation.x = -0.34;
    addBox(pitchPivot, 1.1, 1.0, 1.4, darkMetalMat, 0, 0, 0);
    const cone = new THREE.Mesh(searchlightConeGeo, searchlightMat);
    pitchPivot.add(cone);
    yawPivot.add(pitchPivot);
    yawPivot.visible = false;
    a52TowerGroup.add(yawPivot);
    searchlightPivots.push(yawPivot);
  }
  a52WorldRoot.add(a52TowerGroup);

  // 10e. White Geodesic Radome & Military Surveillance Radar
  const radomeGroup = new THREE.Group();
  radomeGroup.position.set(AREA_52_RADOME_POS.x, a52Elev, AREA_52_RADOME_POS.z);
  const radPedGeo = new THREE.CylinderGeometry(7.2, 8.2, AREA_52_RADOME_POS.pedestalH, 8);
  addMesh(radomeGroup, radPedGeo, stoneMat, 0, AREA_52_RADOME_POS.pedestalH * 0.5, 0, true, true);
  const radomeMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.62,
    metalness: 0.08,
    flatShading: true,
  });
  addMesh(
    radomeGroup,
    new THREE.SphereGeometry(AREA_52_RADOME_POS.radius, 10, 6),
    radomeMat,
    0,
    AREA_52_RADOME_POS.pedestalH + AREA_52_RADOME_POS.radius * 0.72,
    0,
    true,
    true,
  );
  addMesh(radomeGroup, new THREE.SphereGeometry(0.32, 8, 8), radarBeaconMat, 0, AREA_52_RADOME_POS.pedestalH + AREA_52_RADOME_POS.radius * 1.72, 0);
  a52WorldRoot.add(radomeGroup);

  const a52RadarGroup = new THREE.Group();
  a52RadarGroup.position.set(AREA_52_RADAR_POS.x, a52Elev, AREA_52_RADAR_POS.z);
  addBox(a52RadarGroup, 7.5, 3.2, 7.5, stoneMat, 0, 1.6, 0, true, true);
  const a52RadarLegGeo = new THREE.CylinderGeometry(0.22, 0.32, 16, 6);
  for (const [lx, lz] of [
    [-2.2, -2.2],
    [2.2, -2.2],
    [-2.2, 2.2],
    [2.2, 2.2],
  ] as const) {
    addMesh(a52RadarGroup, a52RadarLegGeo, darkMetalMat, lx * 0.8, 11, lz * 0.8, false, false);
  }
  addBox(a52RadarGroup, 4.2, 0.3, 4.2, darkMetalMat, 0, 19, 0, false, true);
  const a52RadarRotor = new THREE.Group();
  a52RadarRotor.position.set(0, 20.6, 0);
  addBox(a52RadarRotor, 7.4, 2.4, 0.45, darkMetalMat, 0, 0, 0, false, false);
  addBox(a52RadarRotor, 6.8, 1.9, 0.52, lightMetalMat, 0, 0, 0);
  addMesh(a52RadarRotor, new THREE.SphereGeometry(0.3, 8, 8), radarBeaconMat, 0, 1.55, 0);
  a52RadarGroup.add(a52RadarRotor);
  a52WorldRoot.add(a52RadarGroup);

  // 10f. JP-8 Fuel Bunker
  const a52FuelGroup = new THREE.Group();
  a52FuelGroup.position.set(AREA_52_FUEL_POS.x, a52Elev, AREA_52_FUEL_POS.z);
  addBox(a52FuelGroup, 36, 0.8, 26, apronMat, 0, 0.4, 0, false, true);
  addBox(a52FuelGroup, 1.2, 2.8, 26, stoneMat, 17.4, 1.4, 0, false, true);
  addBox(a52FuelGroup, 36, 2.8, 1.2, stoneMat, 0, 1.4, -12.4, false, true);
  addBox(a52FuelGroup, 36, 2.8, 1.2, stoneMat, 0, 1.4, 12.4, false, true);
  const oliveTankMat = new THREE.MeshStandardMaterial({ color: 0x4d5d42, roughness: 0.65, metalness: 0.22 });
  const jpTankGeo = new THREE.CylinderGeometry(2.4, 2.4, 18, 14);
  jpTankGeo.rotateZ(Math.PI / 2);
  const jpBandGeo = new THREE.CylinderGeometry(2.44, 2.44, 1.8, 14);
  jpBandGeo.rotateZ(Math.PI / 2);
  for (const tz of [-6.8, 0, 6.8] as const) {
    addMesh(a52FuelGroup, jpTankGeo, oliveTankMat, 0, 3.4, tz, true, true);
    addMesh(a52FuelGroup, jpBandGeo, yellowLineMat, 0, 3.4, tz);
  }
  addBox(a52FuelGroup, 0.55, 0.55, 16, darkMetalMat, -10.5, 2.0, 0);
  a52WorldRoot.add(a52FuelGroup);

  // 10g. Sub-Level 4 Blast-Door Silo & Sky-Beam
  const siloGroup = new THREE.Group();
  siloGroup.position.set(AREA_52_SILO_POS.x, a52Elev, AREA_52_SILO_POS.z);
  addBox(siloGroup, 20, 0.22, 20, holdBlackMat, 0, 0.11, 0);
  addBox(siloGroup, 21.6, 0.14, 1.1, signYellowMat, 0, 0.14, -10.2);
  addBox(siloGroup, 21.6, 0.14, 1.1, signYellowMat, 0, 0.14, 10.2);
  addBox(siloGroup, 1.1, 0.14, 21.6, signYellowMat, -10.2, 0.14, 0);
  addBox(siloGroup, 1.1, 0.14, 21.6, signYellowMat, 10.2, 0.14, 0);
  const siloCoreRingMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
  siloCoreRingMat.color.setRGB(1.8, 3.2, 3.8);
  const siloRingGeo = new THREE.RingGeometry(5.2, 6.4, 24);
  siloRingGeo.rotateX(-Math.PI / 2);
  addMesh(siloGroup, siloRingGeo, siloCoreRingMat, 0, 0.24, 0);
  const siloDoorL = addBox(siloGroup, 8.2, 0.45, 16.4, darkMetalMat, -4.1, 0.34, 0, true, true);
  const siloDoorR = addBox(siloGroup, 8.2, 0.45, 16.4, darkMetalMat, 4.1, 0.34, 0, true, true);
  addBox(siloDoorL, 0.7, 0.06, 15.6, yellowLineMat, 3.5, 0.24, 0);
  addBox(siloDoorR, 0.7, 0.06, 15.6, yellowLineMat, -3.5, 0.24, 0);
  const siloBeamMat = new THREE.MeshBasicMaterial({
    color: 0x67e8f9,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const siloBeamMesh = addMesh(
    siloGroup,
    new THREE.CylinderGeometry(2.2, 4.6, 420, 14, 1, true),
    siloBeamMat,
    0,
    210,
    0,
  );
  siloBeamMesh.visible = false;
  a52WorldRoot.add(siloGroup);

  // 10h. Obsidian Monolith Containment Pad
  const monoPadGroup = new THREE.Group();
  monoPadGroup.position.set(MONOLITH_POS.x, a52Elev, MONOLITH_POS.z);
  addBox(monoPadGroup, 24, 0.36, 24, stoneMat, 0, 0.18, 0, false, true);
  addBox(monoPadGroup, 22, 0.08, 0.6, yellowLineMat, 0, 0.37, -10.8);
  addBox(monoPadGroup, 22, 0.08, 0.6, yellowLineMat, 0, 0.37, 10.8);
  addBox(monoPadGroup, 0.6, 0.08, 22, yellowLineMat, 10.8, 0.37, 0);
  const monolithMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.15, metalness: 0.92 });
  const monolithMesh = addBox(monoPadGroup, 2.2, 10, 0.8, monolithMat, 0, 5, 0, true, true);
  const monolithGlowMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
  monolithGlowMat.color.setRGB(1.8, 3.2, 3.6);
  const monolithOrb = addMesh(monolithMesh, new THREE.SphereGeometry(0.45, 8, 8), monolithGlowMat, 0, 5.4, 0, false, false);
  for (const [px, pz] of [
    [-9.5, -9.5],
    [9.5, -9.5],
    [-9.5, 9.5],
    [9.5, 9.5],
  ] as const) {
    addBox(monoPadGroup, 0.45, 3.6, 0.45, darkMetalMat, px, 1.8, pz, false, false);
    addMesh(monoPadGroup, new THREE.SphereGeometry(0.28, 6, 6), monolithGlowMat, px, 3.7, pz);
  }
  a52WorldRoot.add(monoPadGroup);

  // 10i. Security Perimeter Fence, 6 Watchtowers & Ramp Floodlights
  const wtPostGeo = new THREE.BoxGeometry(0.32, 10, 0.32);
  for (const wt of AREA_52_WATCHTOWERS) {
    const wg = new THREE.Group();
    wg.position.set(wt.x, a52Elev, wt.z);
    for (const [lx, lz] of [
      [-1.5, -1.5],
      [1.5, -1.5],
      [-1.5, 1.5],
      [1.5, 1.5],
    ] as const) {
      addMesh(wg, wtPostGeo, darkMetalMat, lx, 5, lz, false, false);
    }
    addBox(wg, 4.4, 0.3, 4.4, stoneMat, 0, 10, 0, false, true);
    addBox(wg, 3.6, 2.8, 3.6, darkMetalMat, 0, 11.5, 0, true, true);
    addBox(wg, 3.75, 1.1, 3.75, windowMat, 0, 11.9, 0);
    addBox(wg, 4.6, 0.4, 4.6, stoneMat, 0, 13.1, 0, false, false);
    addMesh(wg, new THREE.SphereGeometry(0.28, 6, 6), radarBeaconMat, 0, 13.6, 0);
    a52WorldRoot.add(wg);
  }

  const fencePts: Array<[number, number, number]> = [];
  for (let dz = -415; dz <= 415; dz += 22) {
    fencePts.push([AREA_52_POS.x - 70, AREA_52_POS.z + dz, 0]);
    fencePts.push([AREA_52_POS.x + 228, AREA_52_POS.z + dz, 0]);
  }
  for (let dx = -50; dx <= 212; dx += 22) {
    if (Math.abs(dx) < 34) continue;
    fencePts.push([AREA_52_POS.x + dx, AREA_52_POS.z - 415, Math.PI / 2]);
    fencePts.push([AREA_52_POS.x + dx, AREA_52_POS.z + 415, Math.PI / 2]);
  }
  const fencePostGeo = new THREE.BoxGeometry(0.18, 3.0, 0.18);
  const fenceRailGeo = new THREE.BoxGeometry(0.08, 0.12, 22);
  const fencePosts = new THREE.InstancedMesh(fencePostGeo, darkMetalMat, fencePts.length);
  const fenceRails = new THREE.InstancedMesh(fenceRailGeo, stoneMat, fencePts.length);
  for (let i = 0; i < fencePts.length; i++) {
    const [fx, fz, rotY] = fencePts[i];
    lightDummy.rotation.set(0, rotY, 0);
    lightDummy.position.set(fx, a52Elev + 1.5, fz);
    lightDummy.updateMatrix();
    fencePosts.setMatrixAt(i, lightDummy.matrix);
    lightDummy.position.set(fx, a52Elev + 2.5, fz);
    lightDummy.updateMatrix();
    fenceRails.setMatrixAt(i, lightDummy.matrix);
  }
  lightDummy.rotation.set(0, 0, 0);
  fencePosts.instanceMatrix.needsUpdate = true;
  fenceRails.instanceMatrix.needsUpdate = true;
  a52WorldRoot.add(fencePosts, fenceRails);

  for (const [fx, fz] of [
    [AREA_52_POS.x + 86, AREA_52_POS.z - 195],
    [AREA_52_POS.x + 86, AREA_52_POS.z + 20],
    [AREA_52_POS.x + 86, AREA_52_POS.z + 185],
    [AREA_52_POS.x + 86, AREA_52_POS.z + 335],
  ] as const) {
    addFloodMast(fx, fz, a52FloodHaloPts, a52Elev, a52WorldRoot);
  }
  addHaloCloud(a52WorldRoot, a52FloodHaloPts, floodHaloMat);

  // 10j. Static Parked JANET Airliner & Stealth Test Jets
  placeStatic(a52WorldRoot, 'airliner', 0xf8fafc, 0xdc2626, AREA_52_POS.x + 126, a52Elev, AREA_52_POS.z - 165, 270);
  placeStatic(a52WorldRoot, 'jet', 0x1e293b, 0x475569, AREA_52_POS.x + 134, a52Elev, AREA_52_POS.z - 110, 270);
  placeStatic(a52WorldRoot, 'jet', 0x1e293b, 0x475569, AREA_52_POS.x + 134, a52Elev, AREA_52_POS.z + 60, 270);

  const syncAnchorVisibility = (ax: number, az: number): void => {
    vlyWorldRoot.visible = Math.abs(ax) < 2180 && Math.abs(az) < 2180;
    a52WorldRoot.visible = Math.abs(AREA_52_POS.x - ax) < 2180 && Math.abs(AREA_52_POS.z - az) < 2180;
    rdgWorldRoot.visible = Math.abs(RDG.cx - ax) < 2180 && Math.abs(RDG.cz - az) < 2180;
  };
  syncAnchorVisibility(0, 0);

  return {
    setTerrainAnchor: syncAnchorVisibility,

    update(elapsedSec: number, runwayGlowBoost: number, haloOpacity: number, area52?: Area52VisualState): void {
      if (vlyWorldRoot.visible) {
        radarRotor.rotation.y = elapsedSec * 1.35;
      }
      const bBoost = 1 + runwayGlowBoost;
      blueLightMat.color.setHex(0x38bdf8).multiplyScalar(bBoost);
      blueHaloMat.opacity = haloOpacity * 0.88;
      const nightGlow = runwayGlowBoost > 0.2 ? 1.5 + runwayGlowBoost * 0.5 : 0.85;
      hangarGlowMat.color.setHex(0xfef3c7).multiplyScalar(nightGlow);
      floodLampMat.color.setHex(0xfef9c3).multiplyScalar(nightGlow);
      floodHaloMat.opacity = haloOpacity * 0.9;

      if (!a52WorldRoot.visible) return;
      a52RadarRotor.rotation.y = -elapsedSec * 1.15;

      // Area 52 tactical lights (blackout when un-cleared, bright when cleared via 0051 or X-52)
      const cleared = area52?.cleared ?? false;
      a52HaloGroup.visible = cleared;
      if (cleared) {
        const tacBoost = 1.35 + runwayGlowBoost * 1.35;
        a52EdgeMat.color.setHex(0xf59e0b).multiplyScalar(tacBoost);
        a52GreenMat.color.setHex(0x10b981).multiplyScalar(tacBoost);
        a52RedMat.color.setHex(0xef4444).multiplyScalar(tacBoost);
        a52BlueMat.color.setHex(0x38bdf8).multiplyScalar(tacBoost);
        const tacHalo = clamp(0.26 + haloOpacity * 0.9, 0, 1);
        a52EdgeHaloMat.opacity = tacHalo;
        a52GreenHaloMat.opacity = tacHalo;
        a52RedHaloMat.opacity = tacHalo;
        a52BlueHaloMat.opacity = tacHalo * 0.85;
      } else {
        a52EdgeMat.color.setHex(0x111827);
        a52GreenMat.color.setHex(0x111827);
        a52RedMat.color.setHex(0x111827);
        a52BlueMat.color.setHex(0x111827);
      }

      // Sweeping tower searchlights on un-cleared R-4808N intruders
      const showSearchlights = Boolean(area52?.intruder && !cleared);
      searchlightMat.opacity = showSearchlights ? 0.22 + 0.08 * Math.sin(elapsedSec * 5.2) : 0;
      for (let i = 0; i < searchlightPivots.length; i++) {
        const pivot = searchlightPivots[i];
        pivot.visible = showSearchlights;
        if (showSearchlights) {
          pivot.rotation.y = (i === 0 ? 1 : -1) * Math.sin(elapsedSec * 0.72 + i * 1.7) * 1.15 - Math.PI * 0.35;
        }
      }

      // Hangar 52 Black Project saucer pulse
      const saucerPulse = 1 + 0.28 * Math.sin(elapsedSec * 4.2);
      saucerRingMat.color.setRGB(1.8 * saucerPulse, 3.0 * saucerPulse, 3.6 * saucerPulse);

      // Sub-Level 4 sliding blast doors & sky-beam
      const siloOpen = clamp(area52?.siloOpenFrac ?? 0, 0, 1);
      siloDoorL.position.x = -4.1 - siloOpen * 9.0;
      siloDoorR.position.x = 4.1 + siloOpen * 9.0;
      siloBeamMesh.visible = siloOpen > 0.05;
      if (siloBeamMesh.visible) {
        siloBeamMat.opacity = siloOpen * (0.34 + 0.08 * Math.sin(elapsedSec * 6.5));
      }

      // Monolith awakening pulse
      if (area52?.monolithAwake) {
        const pulse = 1 + 0.55 * Math.sin(elapsedSec * 7);
        monolithGlowMat.color.setRGB(1.8 * pulse * 2.2, 3.2 * pulse * 2.2, 3.6 * pulse * 2.2);
        monolithOrb.scale.setScalar(1.4 + 0.45 * Math.sin(elapsedSec * 7));
      } else {
        monolithGlowMat.color.setRGB(1.8, 3.2, 3.6);
        monolithOrb.scale.setScalar(1);
      }
    },

    dispose(): void {
      scene.remove(root);
      disposeObjectTree(root, new Set([windowMat]), sharedGeoSet);
    },
  };
}
