import * as THREE from 'three';
import { DEG2RAD } from './math';
import { disposeObjectTree, setCraftOrientation } from './meshUtils';
import {
  AIRFIELDS,
  heavyRunwayLocalToWorld,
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

interface AirportVisuals {
  update(elapsedSec: number, runwayGlowBoost: number, haloOpacity: number): void;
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

function addBoxAt(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  castShadow = true,
  receiveShadow = true,
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = castShadow;
  m.receiveShadow = receiveShadow;
  parent.add(m);
  return m;
}

function buildStaticParkedCraft(
  kind: 'ga-prop' | 'airliner' | 'jet',
  liveryHex: number,
  accentHex: number,
  darkMat: THREE.Material,
  glassMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const livMat = new THREE.MeshStandardMaterial({ color: liveryHex, roughness: 0.45, metalness: 0.2 });
  const accMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.42, metalness: 0.25 });

  if (kind === 'airliner') {
    const fuse = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.4, 24, 10), livMat);
    fuse.rotation.x = Math.PI / 2;
    fuse.position.y = 2.7;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(1.48, 3.4, 10), livMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(0, 2.65, -13.7);
    const tail = new THREE.Mesh(new THREE.ConeGeometry(1.4, 4.2, 10), livMat);
    tail.rotation.x = Math.PI / 2;
    tail.position.set(0, 2.8, 14.1);
    const visor = addBoxAt(g, 1.65, 0.44, 1.3, glassMat, 0, 3.35, -12.0, false, false);
    visor.castShadow = false;
    addBoxAt(g, 30, 0.28, 3.6, livMat, 0, 2.35, 0.5);
    addBoxAt(g, 9.2, 0.2, 2.0, livMat, 0, 3.3, 11.8);
    const vTail = addBoxAt(g, 0.28, 5.0, 3.6, accMat, 0, 5.6, 11.2);
    vTail.rotation.x = 0.24;
    for (const sx of [-5.2, 5.2] as const) {
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.6, 3.2, 8), accMat);
      pod.rotation.x = Math.PI / 2;
      pod.position.set(sx, 1.65, -0.4);
      g.add(pod);
    }
    for (const [gx, gz] of [
      [0, -10.5],
      [-3.1, 1.2],
      [3.1, 1.2],
    ] as const) {
      addBoxAt(g, 0.22, 1.3, 0.22, darkMat, gx, 0.65, gz, false, false);
      addBoxAt(g, 0.35, 0.55, 0.55, darkMat, gx, 0.28, gz, false, false);
    }
    g.add(fuse, nose, tail);
  } else if (kind === 'jet') {
    const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.72, 10.6, 10), livMat);
    fuse.rotation.x = Math.PI / 2;
    fuse.position.y = 1.55;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.6, 2.8, 10), darkMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(0, 1.52, -6.7);
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.54, 8, 6), glassMat);
    canopy.scale.set(0.9, 0.75, 2.5);
    canopy.position.set(0, 2.08, -2.4);
    addBoxAt(g, 9.6, 0.14, 2.6, livMat, 0, 1.55, 0.8);
    addBoxAt(g, 4.8, 0.1, 1.2, livMat, 0, 1.55, 4.4);
    addBoxAt(g, 0.14, 2.3, 1.8, accMat, 0, 2.85, 4.1);
    for (const [gx, gz] of [
      [0, -3.2],
      [-1.4, 1.1],
      [1.4, 1.1],
    ] as const) {
      addBoxAt(g, 0.12, 0.95, 0.12, darkMat, gx, 0.48, gz, false, false);
      addBoxAt(g, 0.2, 0.36, 0.36, darkMat, gx, 0.18, gz, false, false);
    }
    g.add(fuse, nose, canopy);
  } else {
    addBoxAt(g, 1.05, 0.95, 4.4, livMat, 0, 1.35, 0);
    addBoxAt(g, 0.9, 0.76, 1.5, livMat, 0, 1.31, -2.5);
    addBoxAt(g, 10.4, 0.16, 1.42, livMat, 0, 2.0, -0.2);
    addBoxAt(g, 10.44, 0.18, 0.3, accMat, 0, 2.0, -0.65);
    addBoxAt(g, 3.2, 0.1, 0.65, livMat, 0, 1.5, 3.6);
    addBoxAt(g, 0.12, 1.35, 1.0, accMat, 0, 2.05, 3.55);
    addBoxAt(g, 0.92, 0.42, 1.05, glassMat, 0, 1.74, -1.2, false, false);
    addBoxAt(g, 1.85, 0.12, 0.06, darkMat, 0, 1.33, -3.32, false, false);
    for (const [gx, gz] of [
      [0, -2.4],
      [-1.0, 0.4],
      [1.0, 0.4],
    ] as const) {
      addBoxAt(g, 0.08, 0.85, 0.08, darkMat, gx, 0.45, gz, false, false);
      addBoxAt(g, 0.16, 0.32, 0.32, darkMat, gx, 0.16, gz, false, false);
    }
  }
  return g;
}

export function createAirportVisuals(
  scene: THREE.Scene,
  textures: ProceduralTextures,
  windowMat: THREE.MeshStandardMaterial,
): AirportVisuals {
  const root = new THREE.Group();
  scene.add(root);

  const taxiwayMat = new THREE.MeshStandardMaterial({
    color: 0x2a3038,
    bumpMap: textures.runwayBump,
    bumpScale: 0.04,
    roughness: 0.9,
    metalness: 0.03,
  });
  const apronMat = new THREE.MeshStandardMaterial({
    color: 0x454e5b,
    bumpMap: textures.runwayBump,
    bumpScale: 0.03,
    roughness: 0.88,
    metalness: 0.04,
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
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.18, metalness: 0.5 });
  const blueLightMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const blueHaloMat = new THREE.SpriteMaterial({
    map: textures.glowHalo,
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.15,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const hangarGlowMat = new THREE.MeshBasicMaterial({ color: 0xfef3c7 });
  const floodLampMat = new THREE.MeshBasicMaterial({ color: 0xfef9c3 });
  const floodHaloMat = new THREE.SpriteMaterial({
    map: textures.glowHalo,
    color: 0xfef3c7,
    transparent: true,
    opacity: 0.14,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const radarBeaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  radarBeaconMat.color.setRGB(3.2, 0.35, 0.2);

  // 1. Paved Taxiways, Aprons & Hangar Floors
  const addPavedZone = (zone: PavedZoneDef, elev: number): void => {
    const geo = new THREE.PlaneGeometry(zone.width, zone.length);
    geo.rotateX(-Math.PI / 2);
    const mat = zone.kind === 'taxiway' ? taxiwayMat : zone.kind === 'hangar-floor' ? hangarFloorMat : apronMat;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(zone.cx, elev + (zone.kind === 'hangar-floor' ? 0.048 : 0.042), zone.cz);
    mesh.rotation.y = -zone.headingDeg * DEG2RAD;
    mesh.receiveShadow = true;
    root.add(mesh);
  };
  for (const zone of VLY_PAVED_ZONES) addPavedZone(zone, VLY_ELEV);
  for (const zone of RDG_PAVED_ZONES) addPavedZone(zone, RDG.elevation);

  // 2. Yellow Taxiway Centerlines & Hold-Short Markings
  const addStripe = (
    cx: number,
    cz: number,
    width: number,
    length: number,
    headingDeg: number,
    mat: THREE.Material = yellowLineMat,
    y = VLY_ELEV + 0.05,
  ): void => {
    const geo = new THREE.PlaneGeometry(width, length);
    geo.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(cx, y, cz);
    m.rotation.y = -headingDeg * DEG2RAD;
    root.add(m);
  };

  const addSegmentLine = (ax: number, az: number, bx: number, bz: number, width = 0.38): void => {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) return;
    addStripe((ax + bx) * 0.5, (az + bz) * 0.5, width, len, (Math.atan2(dx, -dz) * 180) / Math.PI);
  };

  // Alpha + A1..A3
  addSegmentLine(42, -136.5, 42, 540);
  addSegmentLine(18, 540, 42, 540);
  addSegmentLine(18, 260, 50, 260);
  addSegmentLine(18, -20, 42, -20);
  // Bravo + B1..B3
  const [brS, brE] = [heavyRunwayLocalToWorld(-820, 76), heavyRunwayLocalToWorld(820, 76)];
  addSegmentLine(brS[0], brS[1], brE[0], brE[1]);
  for (const s of [-820, 280, 820] as const) {
    const [pA, pB] = [heavyRunwayLocalToWorld(s, 28), heavyRunwayLocalToWorld(s, 76)];
    addSegmentLine(pA[0], pA[1], pB[0], pB[1]);
    const [hs] = [heavyRunwayLocalToWorld(s, 36)];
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
  const [linkE] = [heavyRunwayLocalToWorld(112, 108)];
  addSegmentLine(195, 115, linkE[0], linkE[1]);
  for (const gAlong of VLY_TERMINAL_SPEC.gateAlongs) {
    const [gA, gB] = [heavyRunwayLocalToWorld(gAlong, 115), heavyRunwayLocalToWorld(gAlong, 178)];
    addSegmentLine(gA[0], gA[1], gB[0], gB[1], 0.35);
    addStripe(gB[0], gB[1], 5.5, 0.45, 60);
  }
  // Open hangar floor lead-in stripes
  for (const h of VLY_HANGARS) {
    if (!h.openBay) continue;
    addSegmentLine(85, h.cz, h.cx + 8, h.cz, 0.34);
  }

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
  const lightDummy = new THREE.Object3D();
  for (let i = 0; i < edgePts.length; i++) {
    const [lx, lz] = edgePts[i];
    lightDummy.position.set(lx, VLY_ELEV + 0.18, lz);
    lightDummy.updateMatrix();
    blueBulbs.setMatrixAt(i, lightDummy.matrix);
    if (i % 2 === 0) {
      const sp = new THREE.Sprite(blueHaloMat);
      sp.position.set(lx, VLY_ELEV + 0.34, lz);
      sp.scale.setScalar(2.6);
      root.add(sp);
    }
  }
  blueBulbs.instanceMatrix.needsUpdate = true;
  root.add(blueBulbs);

  // 4. Hangars (Closed Hangars 1, 5, 6 + Hollow Open-Bay Hangars 2, 3, 4)
  const buildHangar = (h: HangarVisualSpec): void => {
    const wallMat = new THREE.MeshStandardMaterial({ color: h.wallHex, roughness: 0.72, metalness: 0.25 });
    const roofMat = new THREE.MeshStandardMaterial({ color: h.roofHex, roughness: 0.62, metalness: 0.32 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.65, metalness: 0.35 });
    const g = new THREE.Group();
    g.position.set(h.cx, VLY_ELEV, h.cz);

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

    if (!h.openBay) {
      addBoxAt(g, h.width, h.height, h.depth, wallMat, 0, h.height * 0.5, 0);
      // Sliding door panels & painted hangar bay band on apron-facing -X face
      addBoxAt(g, 0.35, h.height * 0.82, h.depth * 0.78, trimMat, -hw - 0.12, h.height * 0.41, 0);
      addBoxAt(g, 0.45, 0.9, h.depth * 0.88, roofMat, -hw - 0.14, h.height * 0.9, 0);
    } else {
      const wt = 1.4;
      addBoxAt(g, h.width, h.height, wt, wallMat, 0, h.height * 0.5, -hd + wt * 0.5);
      addBoxAt(g, h.width, h.height, wt, wallMat, 0, h.height * 0.5, hd - wt * 0.5);
      addBoxAt(g, wt, h.height, h.depth, wallMat, hw - wt * 0.5, h.height * 0.5, 0);
      // Retracted sliding door pockets at -X corners + header fascia
      addBoxAt(g, 0.6, h.height * 0.92, 2.4, trimMat, -hw + 0.25, h.height * 0.46, -hd + 1.4);
      addBoxAt(g, 0.6, h.height * 0.92, 2.4, trimMat, -hw + 0.25, h.height * 0.46, hd - 1.4);
      addBoxAt(g, 0.8, 1.1, h.depth, roofMat, -hw + 0.3, h.height - 0.45, 0);
      // Interior warm ceiling light strips
      addBoxAt(g, h.width * 0.72, 0.18, 0.7, hangarGlowMat, 0, h.height - 0.35, -4.5, false, false);
      addBoxAt(g, h.width * 0.72, 0.18, 0.7, hangarGlowMat, 0, h.height - 0.35, 4.5, false, false);
    }
    root.add(g);
  };
  for (const h of VLY_HANGARS) buildHangar(h);

  // 5. Passenger Terminal & 4 Jetways (VLY-H local space)
  const termGroup = new THREE.Group();
  termGroup.position.set(VLY_H.cx, VLY_H.elevation, VLY_H.cz);
  termGroup.rotation.y = -VLY_H.headingDeg * DEG2RAD;
  const termWallMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.68, metalness: 0.18 });
  const termRoofMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6, metalness: 0.35 });
  const jetwayMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.6, metalness: 0.28 });

  const { latCenter, alongCenter, length: tLen, depth: tDepth, height: tHeight, gateAlongs } = VLY_TERMINAL_SPEC;
  const tzCenter = -alongCenter;
  addBoxAt(termGroup, tDepth, 10, tLen, termWallMat, latCenter, 5, tzCenter);
  addBoxAt(termGroup, 30, 6, 120, termWallMat, latCenter, 13, tzCenter);
  addBoxAt(termGroup, 44, 1.6, tLen + 6, termRoofMat, latCenter - 2, tHeight + 0.8, tzCenter);
  // Glowing glass curtain walls facing NW apron
  addBoxAt(termGroup, 0.6, 5.2, tLen - 14, windowMat, latCenter - tDepth * 0.5 - 0.15, 5.8, tzCenter, false, false);
  addBoxAt(termGroup, 0.6, 3.6, 110, windowMat, latCenter - 15 - 0.15, 13.0, tzCenter, false, false);
  // Rooftop mechanical units
  for (const rOff of [-35, 0, 35] as const) {
    addBoxAt(termGroup, 8, 2.2, 12, darkMetalMat, latCenter + 4, tHeight + 2.5, tzCenter + rOff);
  }
  // 4 Passenger Jetways
  for (const gs of gateAlongs) {
    const gz = -gs;
    addBoxAt(termGroup, 24, 3.2, 4.4, jetwayMat, 198, 5.6, gz);
    addBoxAt(termGroup, 2.4, 3.6, 4.8, darkMetalMat, 186.2, 5.6, gz);
    addBoxAt(termGroup, 1.2, 4.2, 1.8, darkMetalMat, 190, 2.1, gz);
  }
  root.add(termGroup);

  // 6. Fuel Farm & Rotating ASR Surveillance Radar
  const fuelGroup = new THREE.Group();
  fuelGroup.position.set(VLY_FUEL_FARM.cx, VLY_ELEV, VLY_FUEL_FARM.cz);
  addBoxAt(fuelGroup, 36, 0.8, 26, apronMat, 0, 0.4, 0);
  addBoxAt(fuelGroup, 36.2, 0.4, 26.2, yellowLineMat, 0, 0.82, 0, false, false);
  const tankMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.48, metalness: 0.25 });
  const tankRedMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.55, metalness: 0.15 });
  for (const tz of [-7, 0, 7] as const) {
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 18, 14), tankMat);
    tank.rotation.z = Math.PI / 2;
    tank.position.set(0, 3.6, tz);
    tank.castShadow = true;
    fuelGroup.add(tank);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(2.64, 2.64, 2.2, 14), tankRedMat);
    band.rotation.z = Math.PI / 2;
    band.position.set(0, 3.6, tz);
    fuelGroup.add(band);
    addBoxAt(fuelGroup, 1.2, 1.5, 4.2, darkMetalMat, -5.5, 1.4, tz);
    addBoxAt(fuelGroup, 1.2, 1.5, 4.2, darkMetalMat, 5.5, 1.4, tz);
  }
  root.add(fuelGroup);

  const radarGroup = new THREE.Group();
  radarGroup.position.set(VLY_RADAR_POS.cx, VLY_ELEV, VLY_RADAR_POS.cz);
  addBoxAt(radarGroup, 8, 3.2, 8, lightMetalMat, 0, 1.6, 0);
  for (const [lx, lz] of [
    [-2.4, -2.4],
    [2.4, -2.4],
    [-2.4, 2.4],
    [2.4, 2.4],
  ] as const) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 16, 6), darkMetalMat);
    leg.position.set(lx * 0.8, 11, lz * 0.8);
    leg.castShadow = true;
    radarGroup.add(leg);
  }
  for (const ry of [7, 11.5, 16] as const) {
    addBoxAt(radarGroup, 4.4, 0.25, 4.4, darkMetalMat, 0, ry, 0);
  }
  addBoxAt(radarGroup, 3.6, 1.0, 3.6, lightMetalMat, 0, 19.2, 0);
  const radarRotor = new THREE.Group();
  radarRotor.position.set(0, 20.6, 0);
  const dish = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.4, 2.1, 10, 1, false, -0.85, 1.7), tankMat);
  dish.rotation.x = 0.15;
  dish.castShadow = true;
  addBoxAt(radarRotor, 6.2, 0.45, 0.55, yellowLineMat, 0, 1.45, 0, false, false);
  const rBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 8), radarBeaconMat);
  rBeacon.position.set(0, 2.1, 0);
  radarRotor.add(dish, rBeacon);
  radarGroup.add(radarRotor);
  root.add(radarGroup);

  // 7. Apron Floodlight Masts
  const addFloodMast = (wx: number, wz: number): void => {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 18, 6), darkMetalMat);
    pole.position.set(wx, VLY_ELEV + 9, wz);
    pole.castShadow = true;
    const head = addBoxAt(root, 2.4, 0.6, 0.9, floodLampMat, wx, VLY_ELEV + 18.1, wz, false, false);
    head.castShadow = false;
    const sp = new THREE.Sprite(floodHaloMat);
    sp.position.set(wx, VLY_ELEV + 18.1, wz);
    sp.scale.setScalar(8.5);
    root.add(pole, sp);
  };
  for (const [fx, fz] of [
    [130, 265],
    [130, 460],
    [220, 170],
    heavyRunwayLocalToWorld(120, 212),
    heavyRunwayLocalToWorld(230, 212),
    heavyRunwayLocalToWorld(340, 212),
  ] as const) {
    addFloodMast(fx, fz);
  }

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
    const craft = buildStaticParkedCraft(kind, liveryHex, accentHex, darkMetalMat, glassMat);
    craft.position.set(x, y, z);
    setCraftOrientation(craft.quaternion, headingDeg * DEG2RAD, 0, 0);
    parent.add(craft);
  };

  const g1 = heavyRunwayLocalToWorld(135, 168);
  const g4 = heavyRunwayLocalToWorld(325, 168);
  placeStatic(root, 'airliner', 0xf8fafc, 0x2563eb, g1[0], VLY_ELEV, g1[1], 150);
  placeStatic(root, 'airliner', 0xfef3c7, 0xd97706, g4[0], VLY_ELEV, g4[1], 150);
  placeStatic(root, 'ga-prop', 0xf8fafc, 0x0284c7, 88, VLY_ELEV, 305, 270);
  placeStatic(root, 'jet', 0x64748b, 0xf59e0b, 88, VLY_ELEV, 345, 270);
  placeStatic(root, 'ga-prop', 0xfef9c3, 0x16a34a, 108, VLY_ELEV, 195, 290);
  placeStatic(root, 'ga-prop', 0xf8fafc, 0x10b981, 155, VLY_ELEV, 422, 270);

  // 9. Ridge Strip (RDG) Bush-Airfield Polish
  const rdgGroup = new THREE.Group();
  rdgGroup.position.set(RDG.cx, RDG.elevation, RDG.cz);
  rdgGroup.rotation.y = -RDG.headingDeg * DEG2RAD;
  const bushWallMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.78, metalness: 0.18 });
  const bushRoofMat = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.72, metalness: 0.15 });
  const drumMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.65, metalness: 0.2 });

  const shedX = RDG.width * 0.5 + 16; // 30
  const shedZ = 40;
  addBoxAt(rdgGroup, 12, 4.2, 12, bushWallMat, shedX, 2.1, shedZ);
  const rdgRoof = new THREE.Mesh(createGabledRoofGeo(12.6, 12.6, 1.8), bushRoofMat);
  rdgRoof.position.set(shedX, 4.2, shedZ);
  rdgRoof.castShadow = true;
  rdgGroup.add(rdgRoof);
  addBoxAt(rdgGroup, 6.5, 3.4, 0.35, darkMetalMat, shedX, 1.7, shedZ - 6.05);
  for (const [dx, dz] of [
    [-2.0, -7.8],
    [-1.0, -7.8],
    [-1.5, -8.8],
    [-0.5, -8.8],
  ] as const) {
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 1.05, 8), drumMat);
    drum.position.set(shedX + dx, 0.525, shedZ + dz);
    drum.castShadow = true;
    rdgGroup.add(drum);
  }
  placeStatic(rdgGroup, 'ga-prop', 0xfef3c7, 0xb45309, 24, 0, 58, 180);
  root.add(rdgGroup);

  return {
    update(elapsedSec: number, runwayGlowBoost: number, haloOpacity: number): void {
      radarRotor.rotation.y = elapsedSec * 1.35;
      const bBoost = 1 + runwayGlowBoost;
      blueLightMat.color.setHex(0x38bdf8).multiplyScalar(bBoost);
      blueHaloMat.opacity = haloOpacity * 0.88;
      const nightGlow = runwayGlowBoost > 0.2 ? 1.5 + runwayGlowBoost * 0.5 : 0.85;
      hangarGlowMat.color.setHex(0xfef3c7).multiplyScalar(nightGlow);
      floodLampMat.color.setHex(0xfef9c3).multiplyScalar(nightGlow);
      floodHaloMat.opacity = haloOpacity * 0.9;
    },

    dispose(): void {
      scene.remove(root);
      disposeObjectTree(root);
    },
  };
}
