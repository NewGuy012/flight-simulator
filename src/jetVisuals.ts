import * as THREE from 'three';
import { computeThrottleSplit, getAircraftDef, type AircraftId } from './aircraft';
import { createSidewinderVisual, type createSidewinderGeometries } from './effects';
import type { FailureState } from './failures';
import { clamp, DEG2RAD, lerp, smoothstep } from './math';
import { addBox, addMesh, type createNavLightMaterials } from './meshUtils';
import type { ControlInput, FlightState } from './physics';
import {
  createAfterburnerMaterial,
  createLandingBeamMaterial,
  createMachCone,
  createWingtipVaporMaterial,
} from './shaders';
import type { ProceduralTextures } from './textures';
import type { WeaponSystemState } from './weapons';

interface LandingLightAssembly {
  readonly lightOffset: readonly [number, number, number];
  readonly targetOffset: readonly [number, number, number];
  readonly distance: number;
  setPower(intensity: number, showBeam: boolean): void;
}

export interface AircraftVisual {
  root: THREE.Group;
  cabinHideable: THREE.Object3D[];
  canopyMesh?: THREE.Object3D;
  cockpitKind: 'prop' | 'jet' | 'vtol';
  cockpitOffset: readonly [number, number, number];
  burnerLightOffset?: readonly [number, number, number];
  heatNozzles?: readonly (readonly [number, number, number])[];
  landingLight: LandingLightAssembly;
  resetState?: () => void;
  updateVisuals(
    state: FlightState,
    input: ControlInput | undefined,
    dt: number,
    elapsed: number,
    weapons?: WeaponSystemState,
    inCockpit?: boolean,
    failures?: FailureState,
  ): number | void;
}

interface FuselageStation {
  readonly z: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly chine?: number;
  readonly flatBot?: number;
  readonly spineH?: number;
}

interface WingStation {
  readonly x: number;
  readonly y: number;
  readonly zLe: number;
  readonly zTe: number;
  readonly thick: number;
  readonly camber?: number;
}

interface FinStation {
  readonly y: number;
  readonly zLe: number;
  readonly zTe: number;
  readonly thick: number;
}

/** Smoothly lofts elliptical/chined fuselage cross-sections with welded seam normals and arc-length UVs. */
function createLoftedFuselage(
  stations: readonly FuselageStation[],
  radialSegs = 22,
  capAft = false,
): THREE.BufferGeometry {
  const cols = radialSegs + 1;
  const rows = stations.length;
  const vertCount = rows * cols + (capAft ? 1 : 0);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  let cumZ = 0;
  for (let r = 0; r < rows; r++) {
    const st = stations[r];
    if (r > 0) cumZ += Math.abs(st.z - stations[r - 1].z);
    const v = cumZ / 4.2;
    const chine = st.chine ?? 0;
    const fBot = st.flatBot ?? 0;
    const spineH = st.spineH ?? 0;
    for (let c = 0; c < cols; c++) {
      const u = c / radialSegs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const absCa = Math.abs(ca);
      // Smooth continuous chine ridge along equator (no discontinuous step)
      const chineCrest = Math.pow(absCa, 4);
      const chinePinch = 1 - chine * 0.24 * smoothstep(0.65, 1.0, absCa);
      const x = ca * (st.rx + chine * chineCrest);
      let y = sa * st.ry * chinePinch;
      if (sa < 0 && fBot > 0) y *= 1 - fBot * -sa * 0.56;
      if (sa > 0 && spineH > 0) y += spineH * Math.pow(sa, 3);
      const idx = r * cols + c;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = st.y + y;
      positions[idx * 3 + 2] = st.z;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < radialSegs; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, b, d, b, e, d);
    }
  }

  if (capAft && rows > 0) {
    const lastSt = stations[rows - 1];
    const centerIdx = rows * cols;
    positions[centerIdx * 3] = 0;
    positions[centerIdx * 3 + 1] = lastSt.y;
    positions[centerIdx * 3 + 2] = lastSt.z;
    uvs[centerIdx * 2] = 0.5;
    uvs[centerIdx * 2 + 1] = 0.5;
    const base = (rows - 1) * cols;
    for (let c = 0; c < radialSegs; c++) {
      indices.push(centerIdx, base + c, base + c + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Weld seam normals across c = 0 and c = radialSegs for seamless flank shading
  const norm = geo.attributes.normal;
  for (let r = 0; r < rows; r++) {
    const i0 = r * cols;
    const i1 = i0 + radialSegs;
    const nx = norm.getX(i0) + norm.getX(i1);
    const ny = norm.getY(i0) + norm.getY(i1);
    const nz = norm.getZ(i0) + norm.getZ(i1);
    const len = Math.hypot(nx, ny, nz) || 1;
    norm.setXYZ(i0, nx / len, ny / len, nz / len);
    norm.setXYZ(i1, nx / len, ny / len, nz / len);
  }
  return geo;
}

// 13-point closed NACA 00xx airfoil loop: TE -> upper -> LE -> lower -> TE
const AIRFOIL_T = [1.0, 0.78, 0.52, 0.28, 0.11, 0.025, 0.0, 0.025, 0.11, 0.28, 0.52, 0.78, 1.0] as const;
const AIRFOIL_SIGN = [0, 1, 1, 1, 1, 1, 0, -1, -1, -1, -1, -1, 0] as const;
const AIRFOIL_HALF_THICK = AIRFOIL_T.map((t) =>
  t <= 0 ? 0 : 0.5 * (2.969 * Math.sqrt(t) - 1.26 * t - 3.516 * t * t + 2.843 * t * t * t - 1.015 * t * t * t * t),
);

/** Lofts a NACA-profiled tapered airfoil wing (mirrored left + right by default) with world-scale UVs. */
function createTaperedAirfoilWing(stations: readonly WingStation[], mirror = true): THREE.BufferGeometry {
  const ring = AIRFOIL_T.length;
  const rows = stations.length;
  const sides: readonly (1 | -1)[] = mirror ? [1, -1] : [1];
  const perSideVerts = rows * ring + 1;
  const positions = new Float32Array(sides.length * perSideVerts * 3);
  const uvs = new Float32Array(sides.length * perSideVerts * 2);
  const indices: number[] = [];

  for (let si = 0; si < sides.length; si++) {
    const side = sides[si];
    const vOff = si * perSideVerts;

    for (let r = 0; r < rows; r++) {
      const st = stations[r];
      const chord = st.zTe - st.zLe;
      const camber = st.camber ?? 0.015;
      for (let p = 0; p < ring; p++) {
        const t = AIRFOIL_T[p];
        const z = st.zLe + chord * t;
        const h = AIRFOIL_HALF_THICK[p] * st.thick * AIRFOIL_SIGN[p];
        const c = camber * 4 * t * (1 - t) * chord;
        const idx = vOff + r * ring + p;
        positions[idx * 3] = side * st.x;
        positions[idx * 3 + 1] = st.y + h + c;
        positions[idx * 3 + 2] = z;
        uvs[idx * 2] = (side * st.x) / 3.8;
        uvs[idx * 2 + 1] = z / 3.8;
      }
    }

    for (let r = 0; r < rows - 1; r++) {
      for (let p = 0; p < ring - 1; p++) {
        const a = vOff + r * ring + p;
        const b = vOff + (r + 1) * ring + p;
        const c = a + 1;
        const d = b + 1;
        if (side > 0) indices.push(a, b, c, b, d, c);
        else indices.push(a, c, b, b, c, d);
      }
    }

    // Solid tip cap
    const tip = stations[rows - 1];
    const centerIdx = vOff + rows * ring;
    const tipMidZ = (tip.zLe + tip.zTe) * 0.5;
    positions[centerIdx * 3] = side * tip.x;
    positions[centerIdx * 3 + 1] = tip.y;
    positions[centerIdx * 3 + 2] = tipMidZ;
    uvs[centerIdx * 2] = (side * tip.x) / 3.8;
    uvs[centerIdx * 2 + 1] = tipMidZ / 3.8;
    const tipBase = vOff + (rows - 1) * ring;
    for (let p = 0; p < ring - 1; p++) {
      if (side > 0) indices.push(centerIdx, tipBase + p + 1, tipBase + p);
      else indices.push(centerIdx, tipBase + p, tipBase + p + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Lofts a symmetric NACA-profiled vertical tail fin with solid tip cap and world-scale UVs. */
function createTaperedAirfoilFin(stations: readonly FinStation[]): THREE.BufferGeometry {
  const ring = AIRFOIL_T.length;
  const rows = stations.length;
  const positions = new Float32Array((rows * ring + 1) * 3);
  const uvs = new Float32Array((rows * ring + 1) * 2);
  const indices: number[] = [];

  for (let r = 0; r < rows; r++) {
    const st = stations[r];
    const chord = st.zTe - st.zLe;
    for (let p = 0; p < ring; p++) {
      const t = AIRFOIL_T[p];
      const z = st.zLe + chord * t;
      const x = AIRFOIL_HALF_THICK[p] * st.thick * AIRFOIL_SIGN[p];
      const idx = r * ring + p;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = st.y;
      positions[idx * 3 + 2] = z;
      uvs[idx * 2] = st.y / 3.8;
      uvs[idx * 2 + 1] = z / 3.8;
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let p = 0; p < ring - 1; p++) {
      const a = r * ring + p;
      const b = (r + 1) * ring + p;
      const c = a + 1;
      const d = b + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const tip = stations[rows - 1];
  const centerIdx = rows * ring;
  const tipMidZ = (tip.zLe + tip.zTe) * 0.5;
  positions[centerIdx * 3] = 0;
  positions[centerIdx * 3 + 1] = tip.y;
  positions[centerIdx * 3 + 2] = tipMidZ;
  uvs[centerIdx * 2] = tip.y / 3.8;
  uvs[centerIdx * 2 + 1] = tipMidZ / 3.8;
  const tipBase = (rows - 1) * ring;
  for (let p = 0; p < ring - 1; p++) {
    indices.push(centerIdx, tipBase + p, tipBase + p + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Creates a flush hinged control surface aligned to a swept horizontal trailing edge. */
export function createSweptControlSurface(
  parent: THREE.Object3D,
  xIn: number,
  xOut: number,
  y: number,
  zIn: number,
  zOut: number,
  chordIn: number,
  chordOut: number,
  thick: number,
  mat: THREE.Material,
): THREE.Group {
  const pivot = new THREE.Group();
  const midX = (xIn + xOut) * 0.5;
  const midZ = (zIn + zOut) * 0.5;
  pivot.position.set(midX, y, midZ);
  const dx = xOut - xIn;
  const dz = zOut - zIn;
  const span = Math.hypot(dx, dz);
  const sweepY = Math.atan2(-dz * Math.sign(dx || 1), Math.abs(dx));
  const avgChord = (chordIn + chordOut) * 0.5;
  const geo = createTaperedAirfoilWing(
    [
      { x: 0, y: 0, zLe: -0.02, zTe: avgChord, thick: thick * 1.15, camber: 0 },
      { x: span * 0.5, y: 0, zLe: -0.02, zTe: avgChord * 0.9, thick: thick * 0.9, camber: 0 },
    ],
    true,
  );
  const mesh = addMesh(pivot, geo, mat, 0, 0, 0, true, true);
  mesh.rotation.y = sweepY;
  parent.add(pivot);
  return pivot;
}

/** Creates a flush hinged vertical rudder aligned along a swept fin trailing edge. */
function createSweptRudder(
  parent: THREE.Object3D,
  yBot: number,
  yTop: number,
  zBot: number,
  zTop: number,
  chordBot: number,
  chordTop: number,
  thick: number,
  mat: THREE.Material,
): THREE.Group {
  const pivot = new THREE.Group();
  const yMid = (yBot + yTop) * 0.5;
  const zMid = (zBot + zTop) * 0.5;
  pivot.position.set(0, yMid, zMid);
  const geo = createTaperedAirfoilFin([
    { y: yBot - yMid, zLe: zBot - zMid - 0.03, zTe: zBot - zMid + chordBot, thick },
    { y: yTop - yMid, zLe: zTop - zMid - 0.03, zTe: zTop - zMid + chordTop, thick: thick * 0.72 },
  ]);
  addMesh(pivot, geo, mat, 0, 0, 0, true, true);
  parent.add(pivot);
  return pivot;
}

/** Lofts a sculpted teardrop bubble canopy dome with optional metallic bow frame arches. */
function createSculptedCanopy(
  parent: THREE.Object3D,
  stations: readonly { readonly z: number; readonly y: number; readonly rx: number; readonly ry: number }[],
  glassMat: THREE.Material,
  frameMat: THREE.Material,
  frameIndices: readonly number[],
  radialSegs = 16,
): { glass: THREE.Mesh; frames: THREE.Object3D[] } {
  const cols = radialSegs + 1;
  const rows = stations.length;
  const positions = new Float32Array(rows * cols * 3);
  const uvs = new Float32Array(rows * cols * 2);
  const indices: number[] = [];

  for (let r = 0; r < rows; r++) {
    const st = stations[r];
    const v = r / Math.max(1, rows - 1);
    for (let c = 0; c < cols; c++) {
      const u = c / radialSegs;
      const a = u * Math.PI;
      const idx = r * cols + c;
      positions[idx * 3] = Math.cos(a) * st.rx;
      positions[idx * 3 + 1] = st.y + Math.sin(a) * st.ry;
      positions[idx * 3 + 2] = st.z;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < radialSegs; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, b, d, b, e, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const glass = addMesh(parent, geo, glassMat, 0, 0, 0, false, false);

  const frames: THREE.Object3D[] = [];
  for (const fi of frameIndices) {
    const st = stations[fi];
    if (!st || st.rx < 0.08) continue;
    const band = createLoftedCanopyArch(st.rx + 0.015, st.ry + 0.015, 0.072, 14);
    frames.push(addMesh(parent, band, frameMat, 0, st.y, st.z, true, false));
  }
  // Sleek metallic canopy sill rail framing the base perimeter
  const sillPositions: number[] = [];
  const sillIndices: number[] = [];
  for (const side of [-1, 1] as const) {
    const base = sillPositions.length / 3;
    for (let r = 0; r < rows; r++) {
      const st = stations[r];
      sillPositions.push(side * (st.rx + 0.02), st.y - 0.015, st.z);
      sillPositions.push(side * (st.rx + 0.012), st.y + 0.045, st.z);
    }
    for (let r = 0; r < rows - 1; r++) {
      const a = base + r * 2;
      const b = a + 1;
      const c = base + (r + 1) * 2;
      const d = c + 1;
      if (side > 0) sillIndices.push(a, b, c, b, d, c);
      else sillIndices.push(a, c, b, b, c, d);
    }
  }
  const sillGeo = new THREE.BufferGeometry();
  sillGeo.setAttribute('position', new THREE.Float32BufferAttribute(sillPositions, 3));
  sillGeo.setIndex(sillIndices);
  sillGeo.computeVertexNormals();
  frames.push(addMesh(parent, sillGeo, frameMat, 0, 0, 0, true, false));
  return { glass, frames };
}

function createLoftedCanopyArch(rx: number, ry: number, depth: number, segs: number): THREE.BufferGeometry {
  const cols = segs + 1;
  const positions = new Float32Array(2 * cols * 3);
  const indices: number[] = [];
  for (let r = 0; r < 2; r++) {
    const z = (r - 0.5) * depth;
    for (let c = 0; c < cols; c++) {
      const a = (c / segs) * Math.PI;
      const idx = r * cols + c;
      positions[idx * 3] = Math.cos(a) * rx;
      positions[idx * 3 + 1] = Math.sin(a) * ry;
      positions[idx * 3 + 2] = z;
    }
  }
  for (let c = 0; c < segs; c++) {
    const a = c;
    const b = c + 1;
    const d = cols + c;
    const e = d + 1;
    indices.push(a, b, d, b, e, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a forward-swept supersonic caret intake duct with recessed dark throat and optional DSI bump. */
function addCaretIntake(
  parent: THREE.Object3D,
  side: -1 | 1,
  cfg: {
    xIn: number;
    xOut: number;
    yTop: number;
    yBot: number;
    zFrontTop: number;
    zFrontBot: number;
    zFrontOut: number;
    zBack: number;
    backScale?: number;
    dsiBump?: boolean;
  },
  shellMat: THREE.Material,
  throatMat: THREE.Material,
  lipMat: THREE.Material,
): void {
  const bs = cfg.backScale ?? 0.65;
  const midX = (cfg.xIn + cfg.xOut) * 0.5;
  const midY = (cfg.yTop + cfg.yBot) * 0.5;
  const backIn = lerp(midX, cfg.xIn, bs);
  const backOut = lerp(midX, cfg.xOut, bs);
  const backTop = lerp(midY, cfg.yTop, bs);
  const backBot = lerp(midY, cfg.yBot, bs);

  // 4 corners front (0..3) and 4 corners back (4..7): top-in, top-out, bot-out, bot-in
  const verts = [
    side * cfg.xIn,
    cfg.yTop,
    cfg.zFrontTop,
    side * cfg.xOut,
    cfg.yTop - 0.04,
    cfg.zFrontOut,
    side * (cfg.xOut - 0.05),
    cfg.yBot,
    cfg.zFrontBot + 0.14,
    side * cfg.xIn,
    cfg.yBot,
    cfg.zFrontBot,
    side * backIn,
    backTop,
    cfg.zBack,
    side * backOut,
    backTop - 0.03,
    cfg.zBack,
    side * backOut,
    backBot,
    cfg.zBack,
    side * backIn,
    backBot,
    cfg.zBack,
  ];
  const quads: readonly [number, number, number, number][] = [
    [0, 1, 5, 4], // top
    [1, 2, 6, 5], // outer wall
    [2, 3, 7, 6], // bottom
    [3, 0, 4, 7], // inner wall
    [4, 5, 6, 7], // back cap
  ];
  const idx: number[] = [];
  for (const [a, b, c, d] of quads) {
    if (side > 0) idx.push(a, c, b, a, d, c);
    else idx.push(a, b, c, a, c, d);
  }
  const shellUvs = new Float32Array((verts.length / 3) * 2);
  for (let i = 0; i < verts.length / 3; i++) {
    shellUvs[i * 2] = verts[i * 3] / 3.8;
    shellUvs[i * 2 + 1] = verts[i * 3 + 2] / 3.8;
  }
  const shellGeo = new THREE.BufferGeometry();
  shellGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  shellGeo.setAttribute('uv', new THREE.Float32BufferAttribute(shellUvs, 2));
  shellGeo.setIndex(idx);
  shellGeo.computeVertexNormals();
  addMesh(parent, shellGeo, shellMat, 0, 0, 0, true, true);

  // Recessed dark intake throat set behind swept lip for realistic depth
  const throatW = Math.abs(cfg.xOut - cfg.xIn) * 0.84;
  const throatH = Math.abs(cfg.yTop - cfg.yBot) * 0.82;
  const throatZ = (cfg.zFrontTop + cfg.zFrontBot + cfg.zFrontOut) / 3 + 0.22;
  addBox(parent, throatW, throatH, 0.12, throatMat, side * midX, midY - 0.01, throatZ);

  // Crisp contrasting leading-edge cowl lip
  const lipLen = Math.hypot(cfg.xOut - cfg.xIn, cfg.zFrontOut - cfg.zFrontTop);
  const lip = addBox(
    parent,
    lipLen,
    0.045,
    0.09,
    lipMat,
    side * midX,
    cfg.yTop - 0.015,
    (cfg.zFrontTop + cfg.zFrontOut) * 0.5,
  );
  lip.rotation.y = side * -Math.atan2(cfg.zFrontOut - cfg.zFrontTop, cfg.xOut - cfg.xIn);

  if (cfg.dsiBump) {
    // Curved Diverterless Supersonic Inlet (DSI) compression bump hugging fuselage flank
    const bump = addMesh(
      parent,
      new THREE.SphereGeometry(0.24, 12, 10),
      shellMat,
      side * (cfg.xIn + 0.02),
      midY,
      cfg.zFrontTop + 0.06,
      true,
      true,
    );
    bump.scale.set(0.68, 1.05, 1.85);
  }
}

function createNozzleInnerLinerMat(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: 0x11161f, roughness: 0.72, metalness: 0.45, side: THREE.DoubleSide });
}

/** Adds open-ended titanium converging-diverging nozzle petals (optional sawtooth stealth petals). */
function createFeatheredNozzle(
  parent: THREE.Object3D,
  outerR: number,
  innerR: number,
  length: number,
  x: number,
  y: number,
  z: number,
  metalMat: THREE.Material,
  liningMat: THREE.Material,
  petals = 12,
  serrated = false,
  sharedInnerLinerMat?: THREE.Material,
): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);

  // Open-ended inner liner so glowing turbine core is NEVER occluded by a solid cylinder cap
  const innerLinerMat =
    sharedInnerLinerMat ?? (liningMat instanceof THREE.MeshStandardMaterial ? createNozzleInnerLinerMat() : liningMat);
  const coreGeo = new THREE.CylinderGeometry(outerR * 0.9, innerR * 0.92, length, 16, 1, true);
  coreGeo.rotateX(Math.PI / 2);
  addMesh(g, coreGeo, innerLinerMat, 0, 0, length * 0.48, true, false);

  // Outer shroud ring at nozzle root
  const collarGeo = new THREE.CylinderGeometry(outerR * 1.04, outerR * 1.02, length * 0.24, 16, 1, true);
  collarGeo.rotateX(Math.PI / 2);
  addMesh(g, collarGeo, liningMat, 0, 0, length * 0.12, true, true);

  const petalW = ((Math.PI * 2 * outerR) / petals) * (serrated ? 0.96 : 0.84);
  const petalGeo = serrated
    ? (() => {
        const cone = new THREE.ConeGeometry(petalW * 0.56, length * 0.96, 3);
        cone.rotateX(Math.PI / 2);
        cone.scale(1.0, 0.18, 1.0);
        return cone;
      })()
    : new THREE.BoxGeometry(petalW, 0.045, length * 0.92);

  const petalMesh = new THREE.InstancedMesh(petalGeo, metalMat, petals);
  const petalTilt = Math.atan2(outerR - innerR, length) + (serrated ? 0.05 : 0.08);
  const petalR = (outerR + innerR) * 0.5;
  const petalZ = length * 0.48;
  const petalDummy = new THREE.Object3D();
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    petalDummy.position.set(-Math.sin(a) * petalR, Math.cos(a) * petalR, petalZ);
    petalDummy.rotation.set(petalTilt, 0, a, 'ZXY');
    petalDummy.updateMatrix();
    petalMesh.setMatrixAt(i, petalDummy.matrix);
  }
  petalMesh.instanceMatrix.needsUpdate = true;
  petalMesh.computeBoundingSphere();
  g.add(petalMesh);
  parent.add(g);
}

/** Builds visible pilot helmet/visor, ejection seat & HUD glass pushed cleanly to cabinHideable. */
function addCockpitCrew(
  root: THREE.Object3D,
  cabinHideable: THREE.Object3D[],
  seatY: number,
  seatZ: number,
  coamingZ: number,
  coamingWidth: number,
  darkMat: THREE.Material,
): void {
  const suitMat = new THREE.MeshStandardMaterial({ color: 0x3b4939, roughness: 0.75 });
  const helmetMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.32, metalness: 0.35 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.12, metalness: 0.65 });
  const hudMat = new THREE.MeshBasicMaterial({
    color: 0x4ade80,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  cabinHideable.push(addBox(root, 0.34, 0.48, 0.14, darkMat, 0, seatY + 0.12, seatZ + 0.22));
  cabinHideable.push(addBox(root, 0.4, 0.2, 0.22, suitMat, 0, seatY - 0.05, seatZ + 0.02));
  cabinHideable.push(addMesh(root, new THREE.SphereGeometry(0.145, 12, 10), helmetMat, 0, seatY + 0.16, seatZ - 0.01));
  const visor = addMesh(
    root,
    new THREE.SphereGeometry(0.135, 10, 8, -0.7, 1.4, 0.85, 0.75),
    visorMat,
    0,
    seatY + 0.16,
    seatZ - 0.03,
  );
  visor.rotation.y = Math.PI;
  cabinHideable.push(visor);
  cabinHideable.push(addBox(root, coamingWidth, 0.14, 0.56, darkMat, 0, seatY - 0.14, coamingZ));
  const hud = addMesh(root, new THREE.PlaneGeometry(0.28, 0.22), hudMat, 0, seatY + 0.08, coamingZ + 0.15);
  hud.rotation.x = -0.35;
  cabinHideable.push(hud);
}

export function createLandingLight(
  root: THREE.Object3D,
  y: number,
  z: number,
  distance: number,
  targetY: number,
  targetZ: number,
): LandingLightAssembly {
  const beamGeo = new THREE.CylinderGeometry(0.18, 4.2, 42, 16, 1, true);
  beamGeo.rotateX(Math.PI / 2);
  beamGeo.translate(0, 0, -21);
  const beamMat = createLandingBeamMaterial();
  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.position.set(0, y, z);
  beamMesh.rotation.x = Math.atan2(targetY - y, Math.abs(targetZ - z));
  beamMesh.visible = false;
  root.add(beamMesh);

  return {
    lightOffset: [0, y, z],
    targetOffset: [0, targetY, targetZ],
    distance,
    setPower(intensity: number, showBeam: boolean): void {
      const beamAlpha = showBeam && intensity > 0.35 ? clamp(intensity * 0.032, 0, 0.16) : 0;
      beamMesh.visible = beamAlpha > 0.004;
      if (beamMesh.visible) {
        (beamMat.uniforms.uIntensity.value as number) = beamAlpha;
      }
    },
  };
}

function createWingtipVaporVisual(
  root: THREE.Object3D,
  mounts: readonly (readonly [number, number, number, number])[],
): { update(state: FlightState): void } {
  const mat = createWingtipVaporMaterial();

  // Narrow at wingtip (z=0, uv.y=1), billowing aft (z=+6, uv.y=0) matching createWingtipVaporMaterial fade
  const geo = new THREE.CylinderGeometry(0.035, 0.17, 6.0, 10, 1, true);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0, 3.0);

  const ribbons = mounts.map(([x, y, z, scale]) => {
    const m = addMesh(root, geo, mat, x, y, z);
    m.scale.set(scale, scale, 1);
    m.visible = false;
    return { mesh: m, baseScale: scale };
  });

  return {
    update(state: FlightState): void {
      const intensity =
        !state.onGround && !state.crashed && state.airspeedKnots > 155
          ? clamp((Math.abs(state.gForce) - 3.2) / 3.8, 0, 0.52)
          : 0;
      (mat.uniforms.uOpacity.value as number) = intensity;
      const show = intensity > 0.02;
      const lenScale = 0.6 + intensity * 1.45;
      for (const r of ribbons) {
        r.mesh.visible = show;
        if (show) r.mesh.scale.set(r.baseScale, r.baseScale, lenScale);
      }
    },
  };
}

function mountSidewinders(
  root: THREE.Object3D,
  hardpoints: readonly { offset: readonly [number, number, number] }[],
  bodyMat: THREE.Material,
  darkMat: THREE.Material,
  accentMat: THREE.Material,
  geos: ReturnType<typeof createSidewinderGeometries>,
): THREE.Group[] {
  return hardpoints.map((hp) => {
    const slot = createSidewinderVisual(bodyMat, darkMat, accentMat, geos);
    slot.position.set(hp.offset[0], hp.offset[1], hp.offset[2]);
    root.add(slot);
    return slot;
  });
}

interface RetractableGearAssembly {
  readonly group: THREE.Group;
  readonly nosePivot: THREE.Group;
  readonly mainPivots: readonly THREE.Group[];
  readonly doors: readonly THREE.Group[];
}

function createRetractableGear(
  root: THREE.Object3D,
  gearHeight: number,
  strutMat: THREE.Material,
  doorMat: THREE.Material,
  cfg: {
    noseTopY: number;
    noseZ: number;
    noseRadius: number;
    noseWheelR: number;
    noseWheelW: number;
    dualNose?: boolean;
    mainTopY: number;
    mainTopX: number;
    mainWheelX: number;
    mainZ: number;
    mainRadius: number;
    mainWheelR: number;
    mainWheelW: number;
  },
): RetractableGearAssembly {
  const group = new THREE.Group();
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.22, metalness: 0.65 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x161a21, roughness: 0.88, metalness: 0.06 });

  const noseAxleY = -gearHeight + cfg.noseWheelR;
  const noseLen = Math.max(0.3, cfg.noseTopY - noseAxleY);
  const nosePivot = new THREE.Group();
  nosePivot.position.set(0, cfg.noseTopY, cfg.noseZ);
  addMesh(
    nosePivot,
    new THREE.CylinderGeometry(cfg.noseRadius, cfg.noseRadius * 0.9, noseLen * 0.62, 8),
    strutMat,
    0,
    -noseLen * 0.31,
    0,
    true,
    false,
  );
  addMesh(
    nosePivot,
    new THREE.CylinderGeometry(cfg.noseRadius * 0.68, cfg.noseRadius * 0.68, noseLen * 0.44, 8),
    chromeMat,
    0,
    -noseLen * 0.78,
    0,
    true,
    false,
  );
  const noseWheelGeo = new THREE.CylinderGeometry(cfg.noseWheelR, cfg.noseWheelR, cfg.noseWheelW, 12);
  noseWheelGeo.rotateZ(Math.PI / 2);
  const noseHubGeo = new THREE.CylinderGeometry(
    cfg.noseWheelR * 0.48,
    cfg.noseWheelR * 0.48,
    cfg.noseWheelW + 0.015,
    10,
  );
  noseHubGeo.rotateZ(Math.PI / 2);
  if (cfg.dualNose) {
    for (const sx of [-1, 1] as const) {
      addMesh(nosePivot, noseWheelGeo, tireMat, sx * (cfg.noseWheelW * 0.85), -noseLen, 0, true, false);
      addMesh(nosePivot, noseHubGeo, chromeMat, sx * (cfg.noseWheelW * 0.85), -noseLen, 0);
    }
    // Carrier catapult launch bar
    const bar = addBox(nosePivot, 0.06, 0.04, 0.52, chromeMat, 0, -noseLen + 0.12, -0.22);
    bar.rotation.x = 0.22;
  } else {
    addMesh(nosePivot, noseWheelGeo, tireMat, 0, -noseLen, 0, true, false);
    addMesh(nosePivot, noseHubGeo, chromeMat, 0, -noseLen, 0);
  }
  group.add(nosePivot);

  const doors: THREE.Group[] = [];
  const noseDoor = new THREE.Group();
  noseDoor.position.set(0.22, cfg.noseTopY + 0.02, cfg.noseZ);
  addBox(noseDoor, 0.04, 0.34, 0.9, doorMat, 0, -0.17, 0);
  group.add(noseDoor);
  doors.push(noseDoor);

  const mainAxleY = -gearHeight + cfg.mainWheelR;
  const mainDy = Math.max(0.3, cfg.mainTopY - mainAxleY);
  const mainDx = cfg.mainWheelX - cfg.mainTopX;
  const mainLen = Math.hypot(mainDx, mainDy);
  const mainTilt = Math.atan2(mainDx, mainDy);
  const mainWheelGeo = new THREE.CylinderGeometry(cfg.mainWheelR, cfg.mainWheelR, cfg.mainWheelW, 12);
  mainWheelGeo.rotateZ(Math.PI / 2);
  const mainHubGeo = new THREE.CylinderGeometry(
    cfg.mainWheelR * 0.48,
    cfg.mainWheelR * 0.48,
    cfg.mainWheelW + 0.015,
    10,
  );
  mainHubGeo.rotateZ(Math.PI / 2);
  const upperGeo = new THREE.CylinderGeometry(cfg.mainRadius, cfg.mainRadius * 0.88, mainLen * 0.62, 8);
  const oleoGeo = new THREE.CylinderGeometry(cfg.mainRadius * 0.66, cfg.mainRadius * 0.66, mainLen * 0.44, 8);

  const mainPivots: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const pivot = new THREE.Group();
    pivot.position.set(side * cfg.mainTopX, cfg.mainTopY, cfg.mainZ);
    const leg = new THREE.Group();
    leg.rotation.z = side * mainTilt;
    addMesh(leg, upperGeo, strutMat, 0, -mainLen * 0.31, 0, true, false);
    addMesh(leg, oleoGeo, chromeMat, 0, -mainLen * 0.78, 0, true, false);
    pivot.add(leg);
    addMesh(pivot, mainWheelGeo, tireMat, side * mainDx, -mainDy, 0, true, false);
    addMesh(pivot, mainHubGeo, chromeMat, side * mainDx, -mainDy, 0);
    group.add(pivot);
    mainPivots.push(pivot);

    const door = new THREE.Group();
    door.position.set(side * (cfg.mainTopX + 0.24), cfg.mainTopY + 0.02, cfg.mainZ);
    addBox(door, 0.04, 0.42, 1.05, doorMat, 0, -0.21, 0);
    group.add(door);
    doors.push(door);
  }

  root.add(group);
  return { group, nosePivot, mainPivots, doors };
}

function stepRetractableGear(gear: RetractableGearAssembly, current: number, wantGear: boolean, dt: number): number {
  const next = dt > 0 ? current + ((wantGear ? 1 : 0) - current) * (1 - Math.exp(-4.5 * dt)) : current;
  gear.group.visible = next > 0.02;
  if (gear.group.visible) {
    const retract = 1 - next;
    gear.nosePivot.rotation.x = retract * 1.48;
    gear.mainPivots[0].rotation.z = -retract * 1.42;
    gear.mainPivots[1].rotation.z = retract * 1.42;
    gear.doors[0].rotation.z = retract * 1.45;
    gear.doors[1].rotation.z = -retract * 1.45;
    gear.doors[2].rotation.z = retract * 1.45;
  }
  return next;
}

function syncHardpointMissiles(
  slots: readonly THREE.Group[],
  weapons: WeaponSystemState | undefined,
  aircraftId: AircraftId,
): void {
  if (!weapons || weapons.aircraftId !== aircraftId) return;
  for (let i = 0; i < slots.length; i++) {
    slots[i].visible = Boolean(weapons.ammoMask[i]);
  }
}

function isEngineDead(state: FlightState, failures?: FailureState): boolean {
  return state.crashed || Boolean(failures?.engineOut) || state.fuel <= 0;
}

function createAfterburnerAssembly(
  parent: THREE.Object3D,
  cfg: {
    glowRadius: number;
    glowPos: readonly [number, number, number];
    abPos: readonly [number, number, number];
    outerR: number;
    flameLen: number;
    innerLen: number;
  },
): {
  update(
    showFlame: boolean,
    engineDead: boolean,
    throttle: number,
    powerFrac: number,
    lenFactor: number,
    baseLight: number,
    lightRange: number,
    elapsed: number,
  ): number;
} {
  const nozzleGlowMat = new THREE.MeshBasicMaterial({ color: 0x1e293b });
  addMesh(
    parent,
    new THREE.CircleGeometry(cfg.glowRadius, 16),
    nozzleGlowMat,
    cfg.glowPos[0],
    cfg.glowPos[1],
    cfg.glowPos[2],
  );

  const abOuterMat = createAfterburnerMaterial();
  const abInnerMat = new THREE.MeshBasicMaterial({
    color: 0xbae6fd,
    transparent: true,
    opacity: 0.48,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  abInnerMat.color.setRGB(1.8, 2.7, 4.2);

  const group = new THREE.Group();
  group.position.set(cfg.abPos[0], cfg.abPos[1], cfg.abPos[2]);
  group.visible = false;

  const outerGeo = new THREE.ConeGeometry(cfg.outerR, cfg.flameLen, 16, 1, true);
  outerGeo.rotateX(Math.PI / 2);
  outerGeo.translate(0, 0, cfg.flameLen * 0.5);
  addMesh(group, outerGeo, abOuterMat, 0, 0, 0);

  const innerGeo = new THREE.ConeGeometry(cfg.outerR * 0.52, cfg.innerLen, 12, 1, true);
  innerGeo.rotateX(Math.PI / 2);
  innerGeo.translate(0, 0, cfg.innerLen * 0.5);
  addMesh(group, innerGeo, abInnerMat, 0, 0, 0);
  parent.add(group);

  return {
    update(showFlame, engineDead, throttle, powerFrac, lenFactor, baseLight, lightRange, elapsed): number {
      if (showFlame && !engineDead) {
        const flicker = 0.9 + 0.16 * Math.sin(elapsed * 73) * Math.cos(elapsed * 119);
        group.visible = true;
        group.scale.set(
          0.86 + 0.17 * powerFrac,
          0.86 + 0.17 * powerFrac,
          (0.65 + 0.65 * powerFrac) * flicker * lenFactor,
        );
        (abOuterMat.uniforms.uTime.value as number) = elapsed;
        (abOuterMat.uniforms.uPower.value as number) = powerFrac;
        nozzleGlowMat.color.setRGB(2.8, 3.6, 4.4);
        return (baseLight + lightRange * powerFrac) * flicker;
      }
      group.visible = false;
      if (engineDead || throttle < 0.05) {
        nozzleGlowMat.color.setHex(0x141b26);
      } else if (throttle < 0.45) {
        nozzleGlowMat.color.setRGB(0.65, 0.18, 0.04);
      } else {
        nozzleGlowMat.color.setRGB(2.0, 0.72, 0.12);
      }
      return 0;
    },
  };
}

export function applyControlSurfaces(
  leftFlap: THREE.Object3D,
  rightFlap: THREE.Object3D,
  leftAileron: THREE.Object3D,
  rightAileron: THREE.Object3D,
  elevator: THREE.Object3D,
  flaps: number,
  rollDefl: number,
  pitchDefl: number,
  flapScale: number,
  aileronScale: number,
  elevScale: number,
): void {
  leftFlap.rotation.x = flaps * flapScale;
  rightFlap.rotation.x = flaps * flapScale;
  leftAileron.rotation.x = rollDefl * aileronScale;
  rightAileron.rotation.x = -rollDefl * aileronScale;
  elevator.rotation.x = -pitchDefl * elevScale;
}

export function createHingedBox(
  parent: THREE.Object3D,
  width: number,
  height: number,
  chord: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
): THREE.Group {
  const pivot = new THREE.Group();
  pivot.position.set(x, y, z);
  addBox(pivot, width, height, chord, mat, 0, 0, chord / 2, true, true);
  parent.add(pivot);
  return pivot;
}

export function addWingtipNavLights(
  root: THREE.Object3D,
  xOffset: number,
  y: number,
  z: number,
  navMats: ReturnType<typeof createNavLightMaterials>,
): void {
  const navGeo = new THREE.SphereGeometry(0.075, 8, 8);
  addMesh(root, navGeo, navMats.redNavMat, -xOffset, y, z);
  addMesh(root, navGeo, navMats.greenNavMat, xOffset, y, z);
}

interface AircraftTurretVisual {
  yawPivot: THREE.Group;
  pitchPivot: THREE.Group;
  muzzleFlash: THREE.Group;
}

function createAircraftTurretVisual(
  parent: THREE.Object3D,
  mount: readonly [number, number, number],
  housingMat: THREE.Material,
  barrelMat: THREE.Material,
): AircraftTurretVisual {
  const group = new THREE.Group();
  group.position.set(mount[0], mount[1], mount[2]);
  parent.add(group);

  addMesh(group, new THREE.CylinderGeometry(0.18, 0.26, 0.08, 12), housingMat, 0, 0.02, 0, true, false);

  const yawPivot = new THREE.Group();
  yawPivot.position.set(0, 0.06, 0);
  group.add(yawPivot);

  addMesh(yawPivot, new THREE.CylinderGeometry(0.13, 0.16, 0.11, 12), housingMat, 0, 0.05, 0.02, true, false);
  addBox(yawPivot, 0.2, 0.09, 0.24, housingMat, 0, 0.06, 0.02, true, false);

  const pitchPivot = new THREE.Group();
  pitchPivot.position.set(0, 0.08, -0.02);
  yawPivot.add(pitchPivot);

  addBox(pitchPivot, 0.14, 0.08, 0.22, barrelMat, 0, 0, 0, true, false);
  const barrelGeo = new THREE.CylinderGeometry(0.017, 0.021, 0.5, 8);
  barrelGeo.rotateX(Math.PI / 2);
  addMesh(pitchPivot, barrelGeo, barrelMat, -0.042, 0, -0.31, false, false);
  addMesh(pitchPivot, barrelGeo, barrelMat, 0.042, 0, -0.31, false, false);

  const muzzleFlash = new THREE.Group();
  muzzleFlash.position.set(0, 0, -0.58);
  muzzleFlash.visible = false;
  pitchPivot.add(muzzleFlash);

  const flashMat = new THREE.MeshBasicMaterial({
    color: 0xfde047,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  flashMat.color.setRGB(4.5, 3.1, 0.8);
  const flashConeGeo = new THREE.ConeGeometry(0.065, 0.28, 6);
  flashConeGeo.rotateX(-Math.PI / 2);
  addMesh(muzzleFlash, flashConeGeo, flashMat, -0.042, 0, -0.1, false, false);
  addMesh(muzzleFlash, flashConeGeo, flashMat, 0.042, 0, -0.1, false, false);

  return { yawPivot, pitchPivot, muzzleFlash };
}

function updateAircraftTurretVisual(
  turret: AircraftTurretVisual,
  weapons: WeaponSystemState | undefined,
  crashed: boolean,
  elapsed: number,
): void {
  turret.yawPivot.rotation.y = -(weapons?.turretYaw ?? 0);
  turret.pitchPivot.rotation.x = weapons?.turretPitch ?? 0;
  const firing = !crashed && Boolean(weapons?.turretFiring);
  if (firing) {
    const pulse = (Math.sin(elapsed * 95) + 1) * 0.5;
    turret.muzzleFlash.visible = pulse > 0.22;
    turret.muzzleFlash.scale.set(0.85 + pulse * 0.5, 0.85 + pulse * 0.5, 0.8 + pulse * 0.8);
  } else {
    turret.muzzleFlash.visible = false;
  }
}

function makePanelMaterial(
  color: number,
  roughness: number,
  metalness: number,
  textures: ProceduralTextures,
  stealth = false,
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    map: stealth ? textures.stealthPanelAlbedo : textures.aircraftPanelAlbedo,
    normalMap: stealth ? textures.stealthPanelNormal : textures.aircraftPanelNormal,
    normalScale: new THREE.Vector2(stealth ? 0.56 : 0.48, stealth ? 0.56 : 0.48),
    roughnessMap: stealth ? textures.stealthPanelRoughness : textures.aircraftPanelRoughness,
    envMapIntensity: stealth ? 1.36 : 1.22,
  });
}

function makeCanopyMaterial(color: number, emissive: number, opacity: number): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    emissive,
    roughness: 0.035,
    metalness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.015,
    reflectivity: 1.0,
    ior: 1.52,
    specularIntensity: 1.0,
    envMapIntensity: 2.25,
    transparent: true,
    opacity: clamp(opacity * 0.78, 0.4, 0.6),
  });
}

function makeInsigniaMaterial(tex: THREE.CanvasTexture): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map: tex,
    roughness: 0.5,
    metalness: 0.18,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}

function addWingDecal(
  parent: THREE.Object3D,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  rotY = 0,
): void {
  const geo = new THREE.PlaneGeometry(w, h);
  geo.rotateX(-Math.PI / 2);
  const m = addMesh(parent, geo, mat, x, y, z);
  if (rotY !== 0) m.rotation.y = rotY;
}

function addDropTank(
  parent: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  radius: number,
  length: number,
  bodyMat: THREE.Material,
  noseMat: THREE.Material,
  pylonHeight: number,
): void {
  addBox(parent, 0.1, pylonHeight, length * 0.48, noseMat, x, y + radius + pylonHeight * 0.42, z, true, true);
  const tankGeo = createLoftedFuselage(
    [
      { z: z - length * 0.58, y, rx: 0.015, ry: 0.015 },
      { z: z - length * 0.36, y, rx: radius * 0.92, ry: radius * 0.92 },
      { z: z + length * 0.34, y, rx: radius, ry: radius },
      { z: z + length * 0.58, y, rx: 0.04, ry: 0.04 },
    ],
    14,
  );
  addMesh(parent, tankGeo, bodyMat, x, 0, 0, true, true);
}

/** X-52 Blackbird (Darkstar hypersonic scramjet testbed). */
export function createBlackbirdModel(
  textures: ProceduralTextures,
  navMats: ReturnType<typeof createNavLightMaterials>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const bbDef = getAircraftDef('blackbird');

  // Tuned metalness <= 0.48 so dark titanium reads sharply in BOTH Simple and Advanced FX modes
  const black = makePanelMaterial(0x1f2837, 0.44, 0.44, textures, true);
  const titanium = makePanelMaterial(0x3a4659, 0.38, 0.48, textures, true);
  const redTrim = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    roughness: 0.38,
    metalness: 0.22,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const darkMetal = new THREE.MeshStandardMaterial({
    color: 0x161f2c,
    roughness: 0.32,
    metalness: 0.62,
    envMapIntensity: 1.25,
  });
  const glass = makeCanopyMaterial(0x28476e, 0x0e1d33, 0.72);
  const slimeMat = new THREE.MeshBasicMaterial({ color: 0x86efac });

  // Forward hypersonic needle nose (kept visible in cockpit mode — zero 4 m floating gap!)
  const noseGeo = createLoftedFuselage(
    [
      { z: -10.15, y: 0.01, rx: 0.025, ry: 0.02 },
      { z: -8.2, y: 0.02, rx: 0.36, ry: 0.2, chine: 0.36, flatBot: 0.68 },
      { z: -6.1, y: 0.06, rx: 0.58, ry: 0.34, chine: 0.62, flatBot: 0.72 },
      { z: -4.25, y: 0.14, rx: 0.72, ry: 0.44, chine: 0.76, flatBot: 0.72 },
    ],
    24,
  );
  addMesh(root, noseGeo, black, 0, 0, 0, true, true);
  const pitot = addMesh(root, new THREE.ConeGeometry(0.032, 1.2, 8), titanium, 0, 0.01, -10.72);
  pitot.rotation.x = -Math.PI / 2;

  // Main chined hull with integrated dorsal spine ridge (in cabinHideable)
  const bodyGeo = createLoftedFuselage(
    [
      { z: -4.3, y: 0.14, rx: 0.72, ry: 0.44, chine: 0.76, flatBot: 0.72 },
      { z: -2.4, y: 0.14, rx: 0.82, ry: 0.5, chine: 0.72, flatBot: 0.7, spineH: 0.16 },
      { z: 0.4, y: 0.08, rx: 0.86, ry: 0.52, chine: 0.55, flatBot: 0.65, spineH: 0.18 },
      { z: 3.4, y: 0.05, rx: 0.74, ry: 0.46, chine: 0.28, flatBot: 0.52, spineH: 0.12 },
      { z: 5.25, y: 0.04, rx: 0.48, ry: 0.34, flatBot: 0.4 },
    ],
    24,
    true,
  );
  cabinHideable.push(addMesh(root, bodyGeo, black, 0, 0, 0, true, true));

  // Flush Darkstar split-pane supersonic canopy + pilot comfortably below glass apex (y = 0.96)
  const { glass: canopy, frames: canopyFrames } = createSculptedCanopy(
    root,
    [
      { z: -4.85, y: 0.48, rx: 0.14, ry: 0.06 },
      { z: -4.15, y: 0.54, rx: 0.4, ry: 0.31 },
      { z: -3.35, y: 0.56, rx: 0.46, ry: 0.39 },
      { z: -2.35, y: 0.56, rx: 0.4, ry: 0.29 },
      { z: -1.45, y: 0.58, rx: 0.22, ry: 0.1 },
    ],
    glass,
    titanium,
    [1, 3],
  );
  cabinHideable.push(canopy, ...canopyFrames);
  // Center supersonic thermal windscreen divider bar
  const splitBar = addBox(root, 0.055, 0.05, 0.85, titanium, 0, 0.76, -4.35);
  splitBar.rotation.x = 0.32;
  cabinHideable.push(splitBar);
  addCockpitCrew(root, cabinHideable, 0.5, -3.45, -4.05, 0.58, darkMetal);

  // Flush two-segment crimson Skunk Works dorsal spine stripe following the aft spine taper
  const spineFwd = addBox(root, 0.16, 0.04, 1.76, redTrim, 0, 0.782, -0.52);
  spineFwd.rotation.x = 0.006;
  const spineAft = addBox(root, 0.15, 0.04, 2.8, redTrim, 0, 0.712, 1.7);
  spineAft.rotation.x = 0.05;
  cabinHideable.push(spineFwd, spineAft);

  // Double-swept tapered NACA airfoil Darkstar delta wings
  const wingGeo = createTaperedAirfoilWing([
    { x: 0.72, y: 0.02, zLe: -5.4, zTe: 5.05, thick: 0.34, camber: 0.008 },
    { x: 1.65, y: 0.0, zLe: -0.75, zTe: 5.05, thick: 0.24, camber: 0.006 },
    { x: 3.45, y: -0.02, zLe: 1.85, zTe: 5.05, thick: 0.16, camber: 0.005 },
    { x: 5.65, y: -0.03, zLe: 4.35, zTe: 5.05, thick: 0.075, camber: 0.004 },
  ]);
  addMesh(root, wingGeo, black, 0, 0, 0, true, true);

  const leftElevon = createSweptControlSurface(root, -1.55, -3.55, -0.01, 5.05, 5.05, 0.55, 0.52, 0.1, titanium);
  const rightElevon = createSweptControlSurface(root, 1.55, 3.55, -0.01, 5.05, 5.05, 0.55, 0.52, 0.1, titanium);
  const leftOuter = createSweptControlSurface(root, -3.7, -5.45, -0.02, 5.05, 5.05, 0.48, 0.38, 0.08, titanium);
  const rightOuter = createSweptControlSurface(root, 3.7, 5.45, -0.02, 5.05, 5.05, 0.48, 0.38, 0.08, titanium);

  // Sculpted chined twin scramjet/turbo-ramjet nacelles, recessed shock spikes, inward-canted airfoil tails & open nozzles
  const afterburners: ReturnType<typeof createAfterburnerAssembly>[] = [];
  const rudders: THREE.Group[] = [];
  const nacelleGeo = createLoftedFuselage(
    [
      { z: -2.85, y: 0.04, rx: 0.44, ry: 0.42, chine: 0.12 },
      { z: -1.4, y: 0.04, rx: 0.58, ry: 0.52, chine: 0.22 },
      { z: 1.6, y: 0.04, rx: 0.64, ry: 0.56, chine: 0.18 },
      { z: 4.88, y: 0.04, rx: 0.52, ry: 0.5 },
    ],
    18,
  );
  const finLowerGeo = createTaperedAirfoilFin([
    { y: 0.0, zLe: -0.45, zTe: 1.48, thick: 0.15 },
    { y: 1.88, zLe: 0.72, zTe: 1.64, thick: 0.085 },
  ]);
  const finTipGeo = createTaperedAirfoilFin([
    { y: 1.88, zLe: 0.72, zTe: 1.64, thick: 0.085 },
    { y: 2.25, zLe: 0.96, zTe: 1.68, thick: 0.068 },
  ]);
  const srNozzleLiner = createNozzleInnerLinerMat();
  const throatGeo = new THREE.CircleGeometry(0.41, 16);
  const spikeGeo = new THREE.ConeGeometry(0.24, 1.55, 14);

  for (const side of [-1, 1] as const) {
    const nx = side * 2.65;
    addMesh(root, nacelleGeo, black, nx, 0, 0, true, true);
    const lip = addMesh(root, new THREE.TorusGeometry(0.44, 0.045, 8, 18), titanium, nx, 0.04, -2.84);
    lip.scale.set(1.0, 0.95, 1.0);
    const throat = addMesh(root, throatGeo, darkMetal, nx, 0.04, -2.68);
    throat.rotation.y = Math.PI;
    const spike = addMesh(root, spikeGeo, titanium, nx, 0.04, -3.12, true, false);
    spike.rotation.x = -Math.PI / 2;

    createFeatheredNozzle(root, 0.52, 0.42, 0.74, nx, 0.04, 4.84, darkMetal, titanium, 12, false, srNozzleLiner);

    // Rooted cleanly into nacelle top (y = 0.42 < nacelle top 0.56)
    const finPivot = new THREE.Group();
    finPivot.position.set(nx, 0.42, 3.35);
    finPivot.rotation.z = side * 0.34;
    addMesh(finPivot, finLowerGeo, black, 0, 0, 0, true, true);
    addMesh(finPivot, finTipGeo, redTrim, 0, 0, 0, true, false);
    const rud = createSweptRudder(finPivot, 0.14, 1.98, 1.48, 1.64, 0.38, 0.32, 0.075, titanium);
    root.add(finPivot);
    rudders.push(rud);

    // Open nozzle glow core cleanly visible inside the open-ended feathered nozzle
    afterburners.push(
      createAfterburnerAssembly(root, {
        glowPos: [nx, 0.04, 5.18],
        glowRadius: 0.39,
        abPos: [nx, 0.04, 5.52],
        outerR: 0.44,
        flameLen: 4.8,
        innerLen: 2.7,
      }),
    );
  }

  addWingtipNavLights(root, 5.64, -0.02, 4.7, navMats);
  addBox(root, 0.04, 0.04, 0.55, slimeMat, -5.58, 0.02, 4.72);
  addBox(root, 0.04, 0.04, 0.55, slimeMat, 5.58, 0.02, 4.72);
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.075, 8, 8), navMats.strobeMat, 0, 0.665, 3.25);

  const landingGear = createRetractableGear(root, bbDef.gearHeight, darkMetal, titanium, {
    noseTopY: -0.22,
    noseZ: -4.2,
    noseRadius: 0.05,
    noseWheelR: 0.22,
    noseWheelW: 0.16,
    dualNose: true,
    mainTopY: -0.26,
    mainTopX: 1.55,
    mainWheelX: 1.85,
    mainZ: 1.5,
    mainRadius: 0.06,
    mainWheelR: 0.3,
    mainWheelW: 0.22,
  });

  const machCone = createMachCone();
  machCone.mesh.position.set(0, 0.04, 0.5);
  root.add(machCone.mesh);

  const wingtipVapor = createWingtipVaporVisual(root, [
    [-5.65, -0.02, 4.95, 1.0],
    [5.65, -0.02, 4.95, 1.0],
  ]);

  const landingLight = createLandingLight(root, -0.45, -5.2, 340, -4.6, -54);

  let gearDeploy = 1;
  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpitKind: 'jet',
    cockpitOffset: [0, 0.16, -0.77],
    burnerLightOffset: [0, 0.1, 6.8],
    heatNozzles: [
      [-2.65, 0.04, 5.52],
      [2.65, 0.04, 5.52],
    ],
    landingLight,
    updateVisuals(state, input, dt, elapsed, _weapons, inCockpit = false, failures): number {
      const pitchDefl = -(input?.pitch ?? 0) * 0.34;
      const rollDefl = (input?.roll ?? 0) * 0.38;
      const flapDefl = state.flaps * 0.09;
      leftElevon.rotation.x = flapDefl + pitchDefl + rollDefl * 0.65;
      rightElevon.rotation.x = flapDefl + pitchDefl - rollDefl * 0.65;
      leftOuter.rotation.x = pitchDefl * 0.75 + rollDefl;
      rightOuter.rotation.x = pitchDefl * 0.75 - rollDefl;
      for (const r of rudders) r.rotation.y = (input?.yaw ?? 0) * 0.35;
      dorsalStrobe.visible = !state.crashed && elapsed % 1.2 < 0.08;
      const wantGear = !failures?.gearJam && (state.onGround || state.aglFeet < 90 || state.flaps > 0.25);
      gearDeploy = stepRetractableGear(landingGear, gearDeploy, wantGear, dt);
      const dead = isEngineDead(state, failures);
      const abFrac = state.afterburner ? Math.max(0.15, computeThrottleSplit(bbDef, state.throttle).abFrac) : 0;
      let lightIntensity = 0;
      for (const ab of afterburners) {
        lightIntensity = Math.max(
          lightIntensity,
          ab.update(state.afterburner, dead, state.throttle, abFrac, 1.2, 5.2, 7.6, elapsed),
        );
      }
      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
      return lightIntensity;
    },
    resetState(): void {
      gearDeploy = 1;
    },
  };
}

/** F-16C Viper (Squadron Tactical Grey + Black/Gold Flash). */
export function createJetModel(
  textures: ProceduralTextures,
  navMats: ReturnType<typeof createNavLightMaterials>,
  sidewinderGeos: ReturnType<typeof createSidewinderGeometries>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const jetDef = getAircraftDef('jet');

  const bodyLight = makePanelMaterial(0x9aa6b4, 0.42, 0.34, textures);
  const bodyMid = makePanelMaterial(0x637080, 0.46, 0.36, textures);
  const viperBlack = new THREE.MeshStandardMaterial({ color: 0x1e2530, roughness: 0.42, metalness: 0.34 });
  const radomeMat = new THREE.MeshStandardMaterial({ color: 0x3b4656, roughness: 0.48, metalness: 0.2 });
  const darkMetal = new THREE.MeshStandardMaterial({
    color: 0x1a2230,
    roughness: 0.32,
    metalness: 0.62,
    envMapIntensity: 1.25,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.38,
    metalness: 0.22,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const brakeInnerMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.5, metalness: 0.15 });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.22 });
  const canopyMat = makeCanopyMaterial(0xb48a3e, 0x241909, 0.66);
  const insigniaMat = makeInsigniaMaterial(textures.jetInsignia);

  // Seamless integrated elliptical radome + forward nose (stays visible in cockpit mode!)
  const radomeGeo = createLoftedFuselage(
    [
      { z: -7.65, y: -0.05, rx: 0.02, ry: 0.02 },
      { z: -6.55, y: -0.045, rx: 0.32, ry: 0.29 },
      { z: -5.45, y: -0.035, rx: 0.48, ry: 0.42 },
    ],
    22,
  );
  addMesh(root, radomeGeo, radomeMat, 0, 0, 0, true, true);
  const fwdNoseGeo = createLoftedFuselage(
    [
      { z: -5.48, y: -0.035, rx: 0.48, ry: 0.42 },
      { z: -3.95, y: 0.01, rx: 0.65, ry: 0.52, flatBot: 0.35 },
    ],
    22,
  );
  addMesh(root, fwdNoseGeo, bodyLight, 0, 0, 0, true, true);
  const pitot = addMesh(root, new THREE.ConeGeometry(0.018, 0.76, 8), darkMetal, 0, -0.05, -8.02);
  pitot.rotation.x = -Math.PI / 2;

  // Main blended fuselage with organic dorsal spine (in cabinHideable)
  const bodyGeo = createLoftedFuselage(
    [
      { z: -4.0, y: 0.01, rx: 0.65, ry: 0.52, flatBot: 0.35 },
      { z: -1.6, y: 0.04, rx: 0.88, ry: 0.6, chine: 0.24, flatBot: 0.45, spineH: 0.16 },
      { z: 1.5, y: 0.03, rx: 0.9, ry: 0.62, chine: 0.18, flatBot: 0.42, spineH: 0.26 },
      { z: 3.7, y: 0.01, rx: 0.74, ry: 0.55, spineH: 0.16 },
      { z: 4.76, y: -0.02, rx: 0.56, ry: 0.52 },
    ],
    22,
  );
  cabinHideable.push(addMesh(root, bodyGeo, bodyLight, 0, 0, 0, true, true));

  // Signature curved oval F-16 ventral chin intake with boundary-layer diverter gap
  const chinIntakeGeo = createLoftedFuselage(
    [
      { z: -3.65, y: -0.6, rx: 0.5, ry: 0.24, flatBot: 0.2 },
      { z: -2.4, y: -0.58, rx: 0.54, ry: 0.27, flatBot: 0.25 },
      { z: -0.4, y: -0.46, rx: 0.58, ry: 0.32, flatBot: 0.35 },
      { z: 1.2, y: -0.32, rx: 0.48, ry: 0.26, flatBot: 0.4 },
    ],
    18,
  );
  addMesh(root, chinIntakeGeo, bodyMid, 0, 0, 0, true, true);
  // Dark recessed oval intake throat + diverter splitter plate
  const ovalThroat = addMesh(root, new THREE.CircleGeometry(0.42, 16), darkMetal, 0, -0.6, -3.56);
  ovalThroat.scale.set(1.05, 0.48, 1);
  ovalThroat.rotation.y = Math.PI;
  addBox(root, 0.76, 0.05, 0.42, viperBlack, 0, -0.36, -3.45, true, true);

  // Centerline external drop tank on aft pylon (cleared of chin intake — zero clipping!)
  addDropTank(root, 0, -0.92, 1.35, 0.23, 3.05, bodyMid, radomeMat, 0.22);

  // True FRAMELESS golden-tinted teardrop bubble canopy (no mid-canopy bar!)
  const { glass: canopy, frames: canopyFrames } = createSculptedCanopy(
    root,
    [
      { z: -4.25, y: 0.44, rx: 0.22, ry: 0.09 },
      { z: -3.55, y: 0.48, rx: 0.48, ry: 0.46 },
      { z: -2.55, y: 0.5, rx: 0.52, ry: 0.55 },
      { z: -1.45, y: 0.52, rx: 0.44, ry: 0.36 },
      { z: -0.55, y: 0.58, rx: 0.25, ry: 0.15 },
    ],
    canopyMat,
    viperBlack,
    [3],
  );
  cabinHideable.push(canopy, ...canopyFrames);
  // Signature F-16 dark-slate dorsal avionics spine fairing flowing from aft canopy into the black fin
  const viperSpineGeo = createLoftedFuselage(
    [
      { z: -0.75, y: 0.66, rx: 0.24, ry: 0.14, flatBot: 0.6 },
      { z: 0.65, y: 0.74, rx: 0.26, ry: 0.17, flatBot: 0.6 },
      { z: 1.95, y: 0.76, rx: 0.16, ry: 0.15, flatBot: 0.6 },
    ],
    14,
  );
  cabinHideable.push(addMesh(root, viperSpineGeo, viperBlack, 0, 0, 0, true, true));
  addCockpitCrew(root, cabinHideable, 0.48, -2.68, -3.82, 0.56, darkMetal);

  // Tapered NACA airfoil blended-LERX cropped delta wings
  const wingGeo = createTaperedAirfoilWing([
    { x: 0.66, y: 0.04, zLe: -3.75, zTe: 2.25, thick: 0.28, camber: 0.014 },
    { x: 1.15, y: 0.03, zLe: -1.48, zTe: 1.98, thick: 0.23, camber: 0.015 },
    { x: 3.15, y: 0.02, zLe: -0.18, zTe: 1.95, thick: 0.14, camber: 0.014 },
    { x: 4.98, y: 0.01, zLe: 1.05, zTe: 1.95, thick: 0.075, camber: 0.01 },
  ]);
  addMesh(root, wingGeo, bodyLight, 0, 0, 0, true, true);

  // Visible gold squadron wingtip flashes & USAF star-and-bar decals (flush above airfoil, zero burying!)
  for (const side of [-1, 1] as const) {
    addWingDecal(root, accentMat, side * 4.45, 0.075, 1.52, 0.62, 0.72);
    addWingDecal(root, viperBlack, side * 3.85, 0.088, 1.48, 0.35, 0.78);
    // Wingtip LAU-129 missile rails + underwing pylons aligned to aircraft.ts hardpoints
    addBox(root, 0.08, 0.12, 1.95, darkMetal, side * 5.02, 0.01, 1.38, true, true);
    addBox(root, 0.07, 0.23, 1.35, bodyMid, side * 3.35, -0.09, 1.02, true, true);
    addBox(root, 0.07, 0.25, 1.55, bodyMid, side * 2.25, -0.1, 0.74, true, true);
  }
  addWingDecal(root, insigniaMat, -2.85, 0.12, 1.05, 1.15, 0.58);

  const leftFlap = createSweptControlSurface(root, -1.18, -2.55, 0.02, 1.96, 1.95, 0.42, 0.4, 0.09, bodyMid);
  const rightFlap = createSweptControlSurface(root, 1.18, 2.55, 0.02, 1.96, 1.95, 0.42, 0.4, 0.09, bodyMid);
  const leftAileron = createSweptControlSurface(root, -2.68, -4.65, 0.01, 1.95, 1.95, 0.38, 0.34, 0.075, bodyLight);
  const rightAileron = createSweptControlSurface(root, 2.68, 4.65, 0.01, 1.95, 1.95, 0.38, 0.34, 0.075, bodyLight);

  // Authentic F-16 intake-flank nav lights (stay attached when wingtip AIM-9s fire!)
  addWingtipNavLights(root, 0.56, -0.52, -3.28, navMats);
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.075, 8, 8), navMats.strobeMat, 0, 3.34, 4.18);
  const missileSlots = mountSidewinders(
    root,
    jetDef.missileHardpoints,
    missileMat,
    darkMetal,
    accentMat,
    sidewinderGeos,
  );

  // Tapered airfoil all-moving horizontal stabilators
  const elevator = new THREE.Group();
  elevator.position.set(0, -0.04, 3.85);
  const stabGeo = createTaperedAirfoilWing([
    { x: 0.62, y: 0, zLe: -0.58, zTe: 0.92, thick: 0.13, camber: 0 },
    { x: 2.92, y: -0.04, zLe: 0.56, zTe: 1.24, thick: 0.055, camber: 0 },
  ]);
  addMesh(elevator, stabGeo, bodyMid, 0, 0, 0, true, true);
  root.add(elevator);

  // Tall single tapered airfoil vertical tail with zero-Z-fight non-overlapping gold Squadron tip
  const vTailLower = createTaperedAirfoilFin([
    { y: 0.42, zLe: 1.42, zTe: 4.55, thick: 0.18 },
    { y: 2.92, zLe: 3.5, zTe: 4.55, thick: 0.095 },
  ]);
  const vTailTip = createTaperedAirfoilFin([
    { y: 2.92, zLe: 3.5, zTe: 4.55, thick: 0.095 },
    { y: 3.3, zLe: 3.78, zTe: 4.55, thick: 0.072 },
  ]);
  addMesh(root, vTailLower, viperBlack, 0, 0, 0, true, true);
  addMesh(root, vTailTip, accentMat, 0, 0, 0, true, false);
  // Aft parabrake / RWR fairing at tail base
  addBox(root, 0.24, 0.28, 1.32, bodyMid, 0, 0.52, 4.35, true, true);

  const rudder = createSweptRudder(root, 0.62, 3.1, 4.55, 4.55, 0.56, 0.46, 0.085, bodyLight);

  for (const side of [-1, 1] as const) {
    const strake = addBox(root, 0.055, 0.46, 1.65, bodyMid, side * 0.44, -0.54, 3.55, true, false);
    strake.rotation.z = side * 0.42;
  }

  const createAirbrake = (side: -1 | 1): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.6, 0.02, 3.92);
    addBox(pivot, 0.065, 0.34, 0.88, bodyMid, 0, 0, 0.44, true, false);
    addBox(pivot, 0.02, 0.28, 0.78, brakeInnerMat, -side * 0.036, 0, 0.44);
    root.add(pivot);
    return pivot;
  };
  const leftAirbrake = createAirbrake(-1);
  const rightAirbrake = createAirbrake(1);

  // Open-ended feathered P&W F110 nozzle + deep recessed glowing turbine core
  createFeatheredNozzle(root, 0.56, 0.44, 0.88, 0, -0.02, 4.72, darkMetal, bodyMid, 12);
  const afterburner = createAfterburnerAssembly(root, {
    glowRadius: 0.41,
    glowPos: [0, -0.02, 5.14],
    abPos: [0, -0.02, 5.56],
    outerR: 0.41,
    flameLen: 4.9,
    innerLen: 3.1,
  });

  const machCone = createMachCone();
  root.add(machCone.mesh);
  const wingtipVapor = createWingtipVaporVisual(root, [
    [-5.05, 0.01, 2.32, 1.0],
    [5.05, 0.01, 2.32, 1.0],
    [-1.12, 0.1, -0.8, 0.72],
    [1.12, 0.1, -0.8, 0.72],
  ]);

  const landingGear = createRetractableGear(root, jetDef.gearHeight, darkMetal, bodyMid, {
    noseTopY: -0.45,
    noseZ: -3.15,
    noseRadius: 0.045,
    noseWheelR: 0.22,
    noseWheelW: 0.14,
    mainTopY: -0.26,
    mainTopX: 0.72,
    mainWheelX: 1.32,
    mainZ: 0.88,
    mainRadius: 0.055,
    mainWheelR: 0.28,
    mainWheelW: 0.18,
  });

  const landingLight = createLandingLight(root, -0.68, -3.55, 320, -3.4, -46);
  let gearDeploy = 1;
  let airbrakeDeploy = 0;
  const turret = jetDef.turretMount ? createAircraftTurretVisual(root, jetDef.turretMount, bodyMid, darkMetal) : null;

  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpitKind: 'jet',
    cockpitOffset: [0, 0, 0],
    burnerLightOffset: [0, 0.1, 7.2],
    heatNozzles: [[0, -0.02, 5.56]],
    landingLight,
    updateVisuals(state, input, dt, elapsed, weapons, inCockpit = false, failures): number {
      applyControlSurfaces(
        leftFlap,
        rightFlap,
        leftAileron,
        rightAileron,
        elevator,
        state.flaps,
        input?.roll ?? 0,
        input?.pitch ?? 0,
        0.5,
        0.4,
        0.34,
      );
      rudder.rotation.y = (input?.yaw ?? 0) * 0.38;
      dorsalStrobe.visible = !state.crashed && elapsed % 1.2 < 0.08;
      if (turret) updateAircraftTurretVisual(turret, weapons, state.crashed, elapsed);
      syncHardpointMissiles(missileSlots, weapons, 'jet');

      const stepDt = dt > 0 ? dt : 0;
      if (stepDt > 0) {
        airbrakeDeploy += ((state.airbrake ? 1 : 0) - airbrakeDeploy) * (1 - Math.exp(-10 * stepDt));
      }
      leftAirbrake.rotation.y = -airbrakeDeploy * 0.65;
      rightAirbrake.rotation.y = airbrakeDeploy * 0.65;
      const wantGear = !failures?.gearJam && (state.onGround || state.aglFeet < 75 || state.flaps > 0.25);
      gearDeploy = stepRetractableGear(landingGear, gearDeploy, wantGear, stepDt);

      const jetEngineDead = isEngineDead(state, failures);
      const abFrac = state.afterburner ? Math.max(0.15, computeThrottleSplit(jetDef, state.throttle).abFrac) : 0;
      const lightIntensity = afterburner.update(
        state.afterburner,
        jetEngineDead,
        state.throttle,
        abFrac,
        1,
        4.5,
        6.5,
        elapsed,
      );
      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
      return lightIntensity;
    },
    resetState(): void {
      gearDeploy = 1;
      airbrakeDeploy = 0;
    },
  };
}

/** F/A-18E Super Hornet (Carrier Strike Fighter · Maverick Navy Livery). */
export function createHornetModel(
  textures: ProceduralTextures,
  navMats: ReturnType<typeof createNavLightMaterials>,
  sidewinderGeos: ReturnType<typeof createSidewinderGeometries>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const hornetDef = getAircraftDef('hornet');

  const bodyGhost = makePanelMaterial(0x909dab, 0.42, 0.34, textures);
  const bodySlate = makePanelMaterial(0x5b6776, 0.46, 0.38, textures);
  const maverickBlack = new THREE.MeshStandardMaterial({ color: 0x1b222d, roughness: 0.4, metalness: 0.38 });
  const maverickBlue = new THREE.MeshStandardMaterial({
    color: 0x1d4ed8,
    roughness: 0.38,
    metalness: 0.24,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const maverickGold = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.35,
    metalness: 0.32,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const darkMetal = new THREE.MeshStandardMaterial({
    color: 0x18202c,
    roughness: 0.32,
    metalness: 0.62,
    envMapIntensity: 1.25,
  });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.22 });
  const hookStripeMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 });
  const canopyMat = makeCanopyMaterial(0x527ca0, 0x102234, 0.66);
  const insigniaMat = makeInsigniaMaterial(textures.jetInsignia);
  const slimeMat = new THREE.MeshBasicMaterial({ color: 0x86efac });

  // Seamless forward radome + nose (stays visible in cockpit mode — zero 82 cm gap!)
  const radomeGeo = createLoftedFuselage(
    [
      { z: -8.25, y: -0.02, rx: 0.02, ry: 0.02 },
      { z: -7.15, y: -0.01, rx: 0.34, ry: 0.31 },
      { z: -6.05, y: 0.0, rx: 0.5, ry: 0.44 },
    ],
    22,
  );
  addMesh(root, radomeGeo, bodySlate, 0, 0, 0, true, true);
  const fwdNoseGeo = createLoftedFuselage(
    [
      { z: -6.08, y: 0.0, rx: 0.5, ry: 0.44 },
      { z: -4.2, y: 0.08, rx: 0.72, ry: 0.56, flatBot: 0.45 },
    ],
    22,
  );
  addMesh(root, fwdNoseGeo, bodyGhost, 0, 0, 0, true, true);

  // Wide twin-engine aft fuselage extending cleanly to z = 4.62 so twin tails & nozzles seat solidly!
  const bodyGeo = createLoftedFuselage(
    [
      { z: -4.25, y: 0.08, rx: 0.72, ry: 0.56, flatBot: 0.45 },
      { z: -1.6, y: 0.08, rx: 1.04, ry: 0.6, chine: 0.34, flatBot: 0.52, spineH: 0.14 },
      { z: 1.6, y: 0.05, rx: 1.18, ry: 0.58, chine: 0.24, flatBot: 0.5, spineH: 0.18 },
      { z: 4.55, y: 0.02, rx: 1.06, ry: 0.5, flatBot: 0.44, spineH: 0.08 },
    ],
    24,
    true,
  );
  cabinHideable.push(addMesh(root, bodyGeo, bodyGhost, 0, 0, 0, true, true));

  // Maverick dorsal spine stripe cleared around dorsal turret mount
  cabinHideable.push(addBox(root, 0.32, 0.05, 4.1, maverickBlue, 0, 0.71, 2.05));
  cabinHideable.push(addBox(root, 0.08, 0.055, 4.1, maverickGold, -0.17, 0.71, 2.05));
  cabinHideable.push(addBox(root, 0.08, 0.055, 4.1, maverickGold, 0.17, 0.71, 2.05));

  // Authentic Super Hornet forward-swept diamond caret intakes + twin aft engine nacelles
  for (const side of [-1, 1] as const) {
    addCaretIntake(
      root,
      side,
      {
        xIn: 0.68,
        xOut: 1.44,
        yTop: 0.22,
        yBot: -0.44,
        zFrontTop: -2.28,
        zFrontBot: -1.92,
        zFrontOut: -1.82,
        zBack: 3.1,
        backScale: 0.85,
      },
      bodySlate,
      darkMetal,
      maverickBlack,
    );
    // Twin engine tail decks directly supporting the outward-canted vertical tails
    const deck = addMesh(
      root,
      new THREE.CylinderGeometry(0.46, 0.52, 3.0, 14),
      bodyGhost,
      side * 0.56,
      0.02,
      3.05,
      true,
      true,
    );
    deck.rotation.x = Math.PI / 2;
  }
  addDropTank(root, 0, -0.82, 0.45, 0.26, 3.45, bodySlate, maverickBlack, 0.24);

  // Sculpted framed Super Hornet canopy + visible pilot comfortably inside glass
  const { glass: canopy, frames: canopyFrames } = createSculptedCanopy(
    root,
    [
      { z: -4.65, y: 0.52, rx: 0.22, ry: 0.09 },
      { z: -3.95, y: 0.56, rx: 0.5, ry: 0.48 },
      { z: -2.85, y: 0.58, rx: 0.54, ry: 0.54 },
      { z: -1.65, y: 0.58, rx: 0.45, ry: 0.36 },
      { z: -0.75, y: 0.6, rx: 0.26, ry: 0.15 },
    ],
    canopyMat,
    maverickBlack,
    [1, 3],
  );
  cabinHideable.push(canopy, ...canopyFrames);
  addCockpitCrew(root, cabinHideable, 0.54, -3.1, -4.25, 0.62, darkMetal);

  // Tapered NACA airfoil Super Hornet wings with sweeping LERX & authentic leading-edge dogtooth!
  const wingGeo = createTaperedAirfoilWing([
    { x: 0.78, y: 0.08, zLe: -4.25, zTe: 2.28, thick: 0.3, camber: 0.015 },
    { x: 1.52, y: 0.06, zLe: -1.35, zTe: 2.25, thick: 0.26, camber: 0.016 },
    { x: 3.75, y: 0.04, zLe: 0.08, zTe: 2.2, thick: 0.16, camber: 0.014 },
    { x: 3.92, y: 0.04, zLe: -0.08, zTe: 2.2, thick: 0.15, camber: 0.014 }, // Authentic Super Hornet dogtooth notch!
    { x: 6.22, y: 0.02, zLe: 1.15, zTe: 2.15, thick: 0.075, camber: 0.01 },
  ]);
  addMesh(root, wingGeo, bodyGhost, 0, 0, 0, true, true);

  // Visible Maverick wingtip flashes, wing-fold hinge fairings, rails, pylons & decals
  for (const side of [-1, 1] as const) {
    addWingDecal(root, maverickBlue, side * 5.62, 0.075, 1.68, 0.76, 0.82);
    addWingDecal(root, maverickGold, side * 5.14, 0.082, 1.66, 0.2, 0.84);
    // Wing-fold actuator fairing ridge
    addBox(root, 0.09, 0.16, 1.55, bodySlate, side * 3.88, 0.05, 1.15, true, false);
    // Wingtip LAU-127 rails + 4 underwing pylons
    addBox(root, 0.085, 0.13, 2.0, darkMetal, side * 6.26, 0.03, 1.48, true, true);
    addBox(root, 0.075, 0.25, 1.45, bodySlate, side * 4.1, -0.1, 1.02, true, true);
    addBox(root, 0.075, 0.27, 1.65, bodySlate, side * 2.75, -0.11, 0.7, true, true);
    // Formation slime strips along LERX & aft flank
    addBox(root, 0.03, 0.06, 0.58, slimeMat, side * 1.18, 0.16, 2.65);
  }
  addWingDecal(root, insigniaMat, -3.2, 0.14, 1.12, 1.28, 0.64);

  const leftFlap = createSweptControlSurface(root, -1.25, -3.45, 0.04, 2.25, 2.2, 0.48, 0.45, 0.1, bodySlate);
  const rightFlap = createSweptControlSurface(root, 1.25, 3.45, 0.04, 2.25, 2.2, 0.48, 0.45, 0.1, bodySlate);
  const leftAileron = createSweptControlSurface(root, -3.6, -5.95, 0.03, 2.2, 2.15, 0.4, 0.35, 0.08, bodyGhost);
  const rightAileron = createSweptControlSurface(root, 3.6, 5.95, 0.03, 2.2, 2.15, 0.4, 0.35, 0.08, bodyGhost);
  addWingtipNavLights(root, 1.34, 0.08, -1.65, navMats);
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.08, 8, 8), navMats.strobeMat, 0, 0.76, 2.8);

  const missileSlots = mountSidewinders(
    root,
    hornetDef.missileHardpoints,
    missileMat,
    darkMetal,
    maverickBlue,
    sidewinderGeos,
  );

  // Swept tapered horizontal stabilators
  const elevator = new THREE.Group();
  elevator.position.set(0, -0.02, 4.1);
  const stabGeo = createTaperedAirfoilWing([
    { x: 0.92, y: 0, zLe: -0.62, zTe: 1.0, thick: 0.14, camber: 0 },
    { x: 3.45, y: -0.04, zLe: 0.65, zTe: 1.38, thick: 0.06, camber: 0 },
  ]);
  addMesh(elevator, stabGeo, bodySlate, 0, 0, 0, true, true);
  root.add(elevator);

  // Solidly rooted outward-canted twin vertical tails with non-overlapping Maverick blue + gold tip bands!
  const vTailLower = createTaperedAirfoilFin([
    { y: 0.0, zLe: 1.35, zTe: 4.18, thick: 0.15 },
    { y: 2.08, zLe: 2.86, zTe: 4.02, thick: 0.095 },
  ]);
  const vTailGold = createTaperedAirfoilFin([
    { y: 2.08, zLe: 2.86, zTe: 4.02, thick: 0.095 },
    { y: 2.24, zLe: 2.98, zTe: 4.0, thick: 0.088 },
  ]);
  const vTailBlue = createTaperedAirfoilFin([
    { y: 2.24, zLe: 2.98, zTe: 4.0, thick: 0.088 },
    { y: 2.66, zLe: 3.28, zTe: 3.96, thick: 0.072 },
  ]);
  const rudders: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const finGroup = new THREE.Group();
    // Rooted cleanly into wide aft engine deck (y = 0.24 < deck top 0.48, x = ±0.86 < hull 1.06)
    finGroup.position.set(side * 0.84, 0.24, 0.18);
    finGroup.rotation.z = -side * 0.32;
    addMesh(finGroup, vTailLower, maverickBlack, 0, 0, 0, true, true);
    addMesh(finGroup, vTailGold, maverickGold, 0, 0, 0);
    addMesh(finGroup, vTailBlue, maverickBlue, 0, 0, 0, true, false);
    const rud = createSweptRudder(finGroup, 0.18, 2.38, 4.16, 3.98, 0.42, 0.34, 0.078, bodyGhost);
    rudders.push(rud);
    root.add(finGroup);
  }

  // Articulated carrier arrestor tailhook with tapered beam, zebra stripes & forked arrestor shoe
  const hookPivot = new THREE.Group();
  hookPivot.position.set(0, -0.34, 3.55);
  const hookShaft = addMesh(
    hookPivot,
    new THREE.CylinderGeometry(0.055, 0.04, 1.92, 8),
    darkMetal,
    0,
    0,
    0.96,
    true,
    false,
  );
  hookShaft.rotation.x = Math.PI / 2;
  addMesh(hookPivot, new THREE.CylinderGeometry(0.058, 0.054, 0.28, 8), hookStripeMat, 0, 0, 1.35).rotation.x =
    Math.PI / 2;
  addMesh(hookPivot, new THREE.CylinderGeometry(0.054, 0.05, 0.24, 8), hookStripeMat, 0, 0, 1.72).rotation.x =
    Math.PI / 2;
  const hookShoe = addMesh(hookPivot, new THREE.TorusGeometry(0.11, 0.036, 8, 12), maverickBlack, 0, -0.08, 1.95);
  hookShoe.rotation.y = Math.PI / 2;
  root.add(hookPivot);

  // Dual open-ended feathered F414 nozzles with visible deep glowing cores
  const afterburners: ReturnType<typeof createAfterburnerAssembly>[] = [];
  const hNozzleLiner = createNozzleInnerLinerMat();
  for (const side of [-1, 1] as const) {
    const nx = side * 0.54;
    createFeatheredNozzle(root, 0.48, 0.38, 0.86, nx, -0.01, 4.44, darkMetal, bodySlate, 12, false, hNozzleLiner);
    afterburners.push(
      createAfterburnerAssembly(root, {
        glowRadius: 0.35,
        glowPos: [nx, -0.01, 4.84],
        abPos: [nx, -0.01, 5.26],
        outerR: 0.36,
        flameLen: 4.5,
        innerLen: 2.8,
      }),
    );
  }

  const machCone = createMachCone();
  root.add(machCone.mesh);
  const wingtipVapor = createWingtipVaporVisual(root, [
    [-6.26, 0.03, 2.35, 1.05],
    [6.26, 0.03, 2.35, 1.05],
    [-1.4, 0.14, -0.6, 0.78],
    [1.4, 0.14, -0.6, 0.78],
  ]);

  // Heavy naval landing gear with dual carrier nose wheels + catapult launch bar + bay doors
  const landingGear = createRetractableGear(root, hornetDef.gearHeight, darkMetal, bodySlate, {
    noseTopY: -0.34,
    noseZ: -3.7,
    noseRadius: 0.052,
    noseWheelR: 0.24,
    noseWheelW: 0.15,
    dualNose: true,
    mainTopY: -0.26,
    mainTopX: 0.92,
    mainWheelX: 1.56,
    mainZ: 1.05,
    mainRadius: 0.062,
    mainWheelR: 0.3,
    mainWheelW: 0.2,
  });

  const landingLight = createLandingLight(root, -0.68, -3.9, 320, -3.4, -46);
  let gearDeploy = 1;
  let hookDeploy = 0;
  const turret = hornetDef.turretMount
    ? createAircraftTurretVisual(root, hornetDef.turretMount, bodySlate, darkMetal)
    : null;

  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpitKind: 'jet',
    // Align F-16 cockpit eye [0, 0.76, -2.68] to F/A-18E eye [0, 0.84, -3.1]
    cockpitOffset: [0, 0.08, -0.42],
    burnerLightOffset: [0, 0.08, 6.4],
    heatNozzles: [
      [-0.5, -0.01, 5.26],
      [0.5, -0.01, 5.26],
    ],
    landingLight,
    updateVisuals(state, input, dt, elapsed, weapons, inCockpit = false, failures): number {
      applyControlSurfaces(
        leftFlap,
        rightFlap,
        leftAileron,
        rightAileron,
        elevator,
        state.flaps,
        input?.roll ?? 0,
        input?.pitch ?? 0,
        0.52,
        0.42,
        0.36,
      );
      const yawDefl = input?.yaw ?? 0;
      for (const r of rudders) r.rotation.y = yawDefl * 0.38;
      dorsalStrobe.visible = !state.crashed && elapsed % 1.2 < 0.08;
      if (turret) updateAircraftTurretVisual(turret, weapons, state.crashed, elapsed);
      syncHardpointMissiles(missileSlots, weapons, 'hornet');

      const stepDt = dt > 0 ? dt : 0;
      if (stepDt > 0) {
        const wantHook = state.flaps > 0.25 || (state.onCarrier && state.aglFeet < 40);
        hookDeploy += ((wantHook ? 1 : 0) - hookDeploy) * (1 - Math.exp(-6 * stepDt));
      }
      hookPivot.rotation.x = hookDeploy * 0.62;
      const wantGear = !failures?.gearJam && (state.onGround || state.aglFeet < 85 || state.flaps > 0.25);
      gearDeploy = stepRetractableGear(landingGear, gearDeploy, wantGear, stepDt);

      const engineDead = isEngineDead(state, failures);
      const abFrac = state.afterburner ? Math.max(0.15, computeThrottleSplit(hornetDef, state.throttle).abFrac) : 0;
      let lightIntensity = 0;
      for (const ab of afterburners) {
        lightIntensity = Math.max(
          lightIntensity,
          ab.update(state.afterburner, engineDead, state.throttle, abFrac, 1.0, 5.0, 7.2, elapsed),
        );
      }
      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
      return lightIntensity;
    },
    resetState(): void {
      gearDeploy = 1;
      hookDeploy = 0;
    },
  };
}

/** F-35B Lightning II (5th-Gen Have Glass V Stealth STOVL Carrier Fighter). */
export function createVtolModel(
  textures: ProceduralTextures,
  navMats: ReturnType<typeof createNavLightMaterials>,
  sidewinderGeos: ReturnType<typeof createSidewinderGeometries>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const vtolDef = getAircraftDef('vtol');

  // Have Glass V metallic stealth grey + lighter dove-grey RAM tape contrast (tuned for BOTH Simple & Advanced!)
  const stealthBody = makePanelMaterial(0x627083, 0.36, 0.4, textures, true);
  const ramLight = makePanelMaterial(0x96a4b7, 0.42, 0.32, textures, true);
  const stealthDark = new THREE.MeshStandardMaterial({
    color: 0x424e60,
    roughness: 0.44,
    metalness: 0.36,
    envMapIntensity: 1.2,
  });
  const nozzleMetal = new THREE.MeshStandardMaterial({
    color: 0x333f52,
    roughness: 0.28,
    metalness: 0.58,
    envMapIntensity: 1.3,
  });
  const darkMetal = new THREE.MeshStandardMaterial({
    color: 0x1e2736,
    roughness: 0.3,
    metalness: 0.62,
    envMapIntensity: 1.3,
  });
  const eotsMat = new THREE.MeshPhysicalMaterial({
    color: 0x0f2b46,
    emissive: 0x061526,
    roughness: 0.06,
    metalness: 0.25,
    clearcoat: 1.0,
    reflectivity: 0.96,
    transparent: true,
    opacity: 0.86,
  });
  const usmcAccent = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    roughness: 0.38,
    metalness: 0.24,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.22 });
  const canopyMat = makeCanopyMaterial(0xb48d40, 0x261b08, 0.68);
  const insigniaMat = makeInsigniaMaterial(textures.jetInsignia);
  const slimeMat = new THREE.MeshBasicMaterial({ color: 0x86efac });

  // 1. Integrated chined 5th-gen stealth radome & forward nose (stays visible in cockpit mode!)
  const radomeGeo = createLoftedFuselage(
    [
      { z: -7.65, y: -0.02, rx: 0.02, ry: 0.018 },
      { z: -6.55, y: -0.01, rx: 0.36, ry: 0.27, chine: 0.2, flatBot: 0.62 },
      { z: -5.35, y: 0.0, rx: 0.56, ry: 0.39, chine: 0.28, flatBot: 0.66 },
    ],
    24,
  );
  addMesh(root, radomeGeo, ramLight, 0, 0, 0, true, true);
  const fwdNoseGeo = createLoftedFuselage(
    [
      { z: -5.38, y: 0.0, rx: 0.56, ry: 0.39, chine: 0.28, flatBot: 0.66 },
      { z: -3.75, y: 0.03, rx: 0.8, ry: 0.5, chine: 0.38, flatBot: 0.7 },
    ],
    24,
  );
  addMesh(root, fwdNoseGeo, stealthBody, 0, 0, 0, true, true);

  // Signature sapphire chin EOTS (Electro-Optical Targeting System) diamond prism
  const eotsHousing = addMesh(root, new THREE.ConeGeometry(0.19, 0.52, 4), stealthDark, 0, -0.3, -5.05, true, false);
  eotsHousing.rotation.x = -Math.PI / 2;
  eotsHousing.rotation.z = Math.PI / 4;
  const eotsPrism = addMesh(root, new THREE.ConeGeometry(0.14, 0.26, 4), eotsMat, 0, -0.32, -5.3);
  eotsPrism.rotation.x = -Math.PI / 2;
  eotsPrism.rotation.z = Math.PI / 4;

  // 2. Sculpted chined stealth fuselage with pronounced F-35B LiftFan hump (in cabinHideable)
  const bodyGeo = createLoftedFuselage(
    [
      { z: -3.8, y: 0.03, rx: 0.8, ry: 0.5, chine: 0.38, flatBot: 0.7 },
      { z: -1.85, y: 0.04, rx: 1.05, ry: 0.55, chine: 0.34, flatBot: 0.72, spineH: 0.06 },
      { z: -0.65, y: 0.03, rx: 1.14, ry: 0.56, chine: 0.28, flatBot: 0.72, spineH: 0.05 },
      { z: 1.85, y: 0.02, rx: 1.06, ry: 0.54, chine: 0.22, flatBot: 0.66, spineH: 0.06 },
      { z: 4.18, y: -0.01, rx: 0.72, ry: 0.5, flatBot: 0.45 },
    ],
    24,
    true,
  );
  cabinHideable.push(addMesh(root, bodyGeo, stealthBody, 0, 0, 0, true, true));

  // Twin aft stealth tail-boom fairings flanking the central 3BSM engine bay (solid foundation for twin vertical tails!)
  const boomGeo = createLoftedFuselage(
    [
      { z: 1.45, y: 0.04, rx: 0.34, ry: 0.3, chine: 0.14, flatBot: 0.5 },
      { z: 3.15, y: 0.06, rx: 0.36, ry: 0.3, chine: 0.14, flatBot: 0.5 },
      { z: 4.55, y: 0.04, rx: 0.16, ry: 0.16, chine: 0.08, flatBot: 0.5 },
    ],
    14,
    true,
  );
  for (const side of [-1, 1] as const) {
    addMesh(root, boomGeo, stealthBody, side * 0.84, 0, 0, true, true);
  }

  // Belly internal weapons-bay door seam lines (subtle stealth detail on flat underside)
  addBox(root, 0.04, 0.02, 2.9, stealthDark, 0, -0.35, 0.85);
  addBox(root, 0.92, 0.02, 0.04, stealthDark, 0, -0.35, -0.58);
  addBox(root, 0.92, 0.02, 0.04, stealthDark, 0, -0.35, 2.3);

  // 3. Forward-swept stealth caret DSI intakes with compression bumps & dark throats
  for (const side of [-1, 1] as const) {
    addCaretIntake(
      root,
      side,
      {
        xIn: 0.72,
        xOut: 1.36,
        yTop: 0.24,
        yBot: -0.32,
        zFrontTop: -3.55,
        zFrontBot: -3.18,
        zFrontOut: -3.1,
        zBack: 0.65,
        backScale: 0.78,
        dsiBump: true,
      },
      stealthBody,
      darkMetal,
      ramLight,
    );
    // Crisp RAM dove-grey shoulder panel trim along upper DSI intake crown
    addBox(root, 0.32, 0.03, 2.35, ramLight, side * 0.96, 0.255, -1.65);
  }

  // 4. Flush teardrop gold-tinted stealth canopy + pilot + curved forward windscreen bow
  const { glass: canopy, frames: canopyFrames } = createSculptedCanopy(
    root,
    [
      { z: -4.18, y: 0.48, rx: 0.22, ry: 0.09 },
      { z: -3.48, y: 0.52, rx: 0.5, ry: 0.46 },
      { z: -2.55, y: 0.54, rx: 0.54, ry: 0.52 },
      { z: -1.78, y: 0.58, rx: 0.44, ry: 0.28 },
    ],
    canopyMat,
    ramLight,
    [1, 3],
  );
  cabinHideable.push(canopy, ...canopyFrames);
  addCockpitCrew(root, cabinHideable, 0.5, -2.62, -3.72, 0.6, darkMetal);

  // 5. VISIBLE Rolls-Royce STOVL LiftFan Bay (proud above spine at y = 0.65, animated spinning rotor + hinged door!)
  const liftFanWell = new THREE.Group();
  liftFanWell.position.set(0, 0.62, -1.02);
  addBox(liftFanWell, 0.98, 0.08, 1.32, ramLight, 0, 0, 0, true, true);
  const fanShaft = addMesh(liftFanWell, new THREE.CylinderGeometry(0.42, 0.42, 0.12, 16), darkMetal, 0, 0.01, 0);
  fanShaft.receiveShadow = true;
  const liftFanGlowMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
  const fanGlowRing = addMesh(liftFanWell, new THREE.RingGeometry(0.32, 0.42, 18), liftFanGlowMat, 0, 0.072, 0);
  fanGlowRing.rotation.x = -Math.PI / 2;
  const fanRotor = new THREE.Group();
  fanRotor.position.set(0, 0.062, 0);
  addMesh(fanRotor, new THREE.CylinderGeometry(0.11, 0.12, 0.04, 10), ramLight, 0, 0, 0);
  const bladeGeo = new THREE.BoxGeometry(0.06, 0.012, 0.74);
  for (let i = 0; i < 4; i++) {
    const b = addMesh(fanRotor, bladeGeo, ramLight, 0, 0, 0);
    b.rotation.y = (i * Math.PI) / 4;
  }
  liftFanWell.add(fanRotor);
  root.add(liftFanWell);
  cabinHideable.push(liftFanWell);

  // Forward-hinged dorsal LiftFan intake door (opens upward cleanly in hover!)
  const liftFanDoorPivot = new THREE.Group();
  liftFanDoorPivot.position.set(0, 0.665, -1.68);
  addBox(liftFanDoorPivot, 0.96, 0.055, 1.3, stealthBody, 0, 0.025, 0.65, true, true);
  addBox(liftFanDoorPivot, 0.98, 0.02, 0.12, ramLight, 0, 0.048, 1.24);
  root.add(liftFanDoorPivot);
  cabinHideable.push(liftFanDoorPivot);

  // Twin auxiliary engine air-inlet doors aft of LiftFan
  const auxDoorPivots: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const p = new THREE.Group();
    p.position.set(side * 0.42, 0.62, 0.05);
    addBox(p, 0.36, 0.04, 0.72, stealthDark, -side * 0.18, 0.02, 0, true, false);
    root.add(p);
    cabinHideable.push(p);
    auxDoorPivots.push(p);
  }

  // Flush ventral LiftFan variable-area exhaust nozzle box seated cleanly against the flat belly (y = -0.35!)
  const liftFanNozzleMat = new THREE.MeshBasicMaterial({ color: 0x1e293b });
  addBox(root, 0.94, 0.08, 1.12, darkMetal, 0, -0.36, -1.02, true, false);
  const bellyExhaust = addMesh(root, new THREE.CircleGeometry(0.39, 16), liftFanNozzleMat, 0, -0.405, -1.02);
  bellyExhaust.rotation.x = Math.PI / 2;
  // Underwing roll-control post nozzles
  for (const side of [-1, 1] as const) {
    addMesh(root, new THREE.CylinderGeometry(0.11, 0.09, 0.1, 10), darkMetal, side * 3.15, -0.06, 0.85);
  }

  // 6. Diamond trapezoidal tapered NACA airfoil stealth wings + RAM leading edges
  const wingGeo = createTaperedAirfoilWing([
    { x: 0.88, y: 0.04, zLe: -2.05, zTe: 2.12, thick: 0.28, camber: 0.012 },
    { x: 2.55, y: 0.03, zLe: -0.78, zTe: 2.06, thick: 0.18, camber: 0.012 },
    { x: 5.18, y: 0.01, zLe: 0.92, zTe: 1.98, thick: 0.068, camber: 0.008 },
  ]);
  addMesh(root, wingGeo, stealthBody, 0, 0, 0, true, true);

  // Sleek RAM light-grey wingtip trim, low-vis insignia, 4 canted stealth underwing pylons & slime lights
  for (const side of [-1, 1] as const) {
    addWingDecal(root, ramLight, side * 4.72, 0.062, 1.46, 0.56, 0.88);
    // Canted stealth underwing pylons matched directly to aircraft.ts hardpoints (±4.15, ±2.85)
    addBox(root, 0.075, 0.22, 1.38, stealthDark, side * 4.15, -0.09, 1.3, true, true);
    addBox(root, 0.085, 0.26, 1.56, stealthDark, side * 2.85, -0.11, 1.02, true, true);
    // Green formation slime lights on wings & aft booms
    addBox(root, 0.05, 0.035, 0.55, slimeMat, side * 5.08, 0.045, 1.48);
    addBox(root, 0.035, 0.06, 0.52, slimeMat, side * 1.18, 0.12, 2.75);
  }
  addWingDecal(root, insigniaMat, -2.95, 0.125, 0.92, 1.18, 0.58);

  const leftFlap = createSweptControlSurface(root, -1.18, -2.75, 0.03, 2.1, 2.05, 0.44, 0.42, 0.095, stealthDark);
  const rightFlap = createSweptControlSurface(root, 1.18, 2.75, 0.03, 2.1, 2.05, 0.44, 0.42, 0.095, stealthDark);
  const leftAileron = createSweptControlSurface(root, -2.88, -4.88, 0.02, 2.04, 1.98, 0.38, 0.34, 0.075, stealthBody);
  const rightAileron = createSweptControlSurface(root, 2.88, 4.88, 0.02, 2.04, 1.98, 0.38, 0.34, 0.075, stealthBody);
  addWingtipNavLights(root, 5.18, 0.02, 1.15, navMats);
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.075, 8, 8), navMats.strobeMat, 0, 0.62, 2.45);

  const missileSlots = mountSidewinders(
    root,
    vtolDef.missileHardpoints,
    missileMat,
    darkMetal,
    usmcAccent,
    sidewinderGeos,
  );

  // 7. Tapered stealth horizontal stabilators
  const elevator = new THREE.Group();
  elevator.position.set(0, -0.02, 3.68);
  const stabGeo = createTaperedAirfoilWing([
    { x: 0.88, y: 0, zLe: -0.48, zTe: 0.94, thick: 0.13, camber: 0 },
    { x: 2.98, y: -0.03, zLe: 0.56, zTe: 1.24, thick: 0.055, camber: 0 },
  ]);
  addMesh(elevator, stabGeo, stealthDark, 0, 0, 0, true, true);
  root.add(elevator);

  // 8. SOLIDLY ROOTED outward-canted twin stealth vertical tails with RAM-grey tips & flush rudders!
  const vFinLower = createTaperedAirfoilFin([
    { y: 0.0, zLe: 1.55, zTe: 4.02, thick: 0.15 },
    { y: 2.05, zLe: 3.12, zTe: 3.92, thick: 0.09 },
  ]);
  const vFinBand = createTaperedAirfoilFin([
    { y: 2.05, zLe: 3.12, zTe: 3.92, thick: 0.09 },
    { y: 2.22, zLe: 3.24, zTe: 3.9, thick: 0.084 },
  ]);
  const vFinTip = createTaperedAirfoilFin([
    { y: 2.22, zLe: 3.24, zTe: 3.9, thick: 0.084 },
    { y: 2.58, zLe: 3.5, zTe: 3.88, thick: 0.068 },
  ]);
  const rudders: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const finGroup = new THREE.Group();
    // Rooted squarely inside the twin aft tail booms (x = ±0.84, y = 0.18 < boom top 0.36)
    finGroup.position.set(side * 0.84, 0.18, 0.22);
    finGroup.rotation.z = -side * 0.34;
    addMesh(finGroup, vFinLower, stealthBody, 0, 0, 0, true, true);
    addMesh(finGroup, vFinBand, usmcAccent, 0, 0, 0);
    addMesh(finGroup, vFinTip, ramLight, 0, 0, 0, true, false);
    const r = createSweptRudder(finGroup, 0.16, 2.34, 4.02, 3.88, 0.4, 0.32, 0.075, stealthDark);
    rudders.push(r);
    root.add(finGroup);
  }

  // 9. Segmented 3-Bearing Swivel Module (3BSM) collar + serrated sawtooth stealth nozzle!
  const swivelCollar = addMesh(root, new THREE.SphereGeometry(0.58, 16, 12), stealthDark, 0, -0.02, 4.18, true, true);
  swivelCollar.scale.set(1.0, 0.94, 0.85);
  const nozzlePivot = new THREE.Group();
  nozzlePivot.position.set(0, -0.02, 4.22);
  root.add(nozzlePivot);
  createFeatheredNozzle(nozzlePivot, 0.56, 0.44, 0.98, 0, 0, 0.04, nozzleMetal, ramLight, 12, true);

  const afterburner = createAfterburnerAssembly(nozzlePivot, {
    glowRadius: 0.41,
    glowPos: [0, 0, 0.5],
    abPos: [0, 0, 0.98],
    outerR: 0.42,
    flameLen: 4.6,
    innerLen: 3.0,
  });

  const machCone = createMachCone();
  root.add(machCone.mesh);
  const wingtipVapor = createWingtipVaporVisual(root, [
    [-5.18, 0.02, 2.02, 1.0],
    [5.18, 0.02, 2.02, 1.0],
    [-1.25, 0.12, -0.6, 0.72],
    [1.25, 0.12, -0.6, 0.72],
  ]);

  // Properly anchored tricycle landing gear with bay doors
  const landingGear = createRetractableGear(root, vtolDef.gearHeight, darkMetal, stealthBody, {
    noseTopY: -0.28,
    noseZ: -3.25,
    noseRadius: 0.05,
    noseWheelR: 0.24,
    noseWheelW: 0.15,
    mainTopY: -0.28,
    mainTopX: 0.86,
    mainWheelX: 1.42,
    mainZ: 0.92,
    mainRadius: 0.06,
    mainWheelR: 0.3,
    mainWheelW: 0.19,
  });

  const landingLight = createLandingLight(root, -0.62, -3.55, 320, -3.4, -46);
  let gearDeploy = 1;
  const turret = vtolDef.turretMount
    ? createAircraftTurretVisual(root, vtolDef.turretMount, stealthDark, darkMetal)
    : null;

  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpitKind: 'vtol',
    cockpitOffset: [0, 0, 0],
    burnerLightOffset: [0, -0.2, 6.4],
    heatNozzles: [[0, -0.02, 5.2]],
    landingLight,
    updateVisuals(state, input, dt, elapsed, weapons, inCockpit = false, failures): number {
      applyControlSurfaces(
        leftFlap,
        rightFlap,
        leftAileron,
        rightAileron,
        elevator,
        state.flaps,
        input?.roll ?? 0,
        input?.pitch ?? 0,
        0.5,
        0.4,
        0.34,
      );
      const yawDefl = input?.yaw ?? 0;
      for (const r of rudders) r.rotation.y = yawDefl * 0.36;
      dorsalStrobe.visible = !state.crashed && elapsed % 1.2 < 0.08;
      if (turret) updateAircraftTurretVisual(turret, weapons, state.crashed, elapsed);
      syncHardpointMissiles(missileSlots, weapons, 'vtol');

      const stepDt = dt > 0 ? dt : 0;
      const nozDeg = clamp(state.nozzleDeg ?? 0, 0, 90);
      const nozFrac = clamp(nozDeg / 90, 0, 1);
      const wantGear =
        !failures?.gearJam && (state.onGround || state.aglFeet < 85 || state.flaps > 0.25 || nozDeg >= 35);
      gearDeploy = stepRetractableGear(landingGear, gearDeploy, wantGear, stepDt);

      // Animate STOVL LiftFan intake door, auxiliary engine scoops, spinning rotor & 3BSM vectoring nozzle
      liftFanDoorPivot.rotation.x = -nozFrac * 1.15;
      auxDoorPivots[0].rotation.z = nozFrac * 0.72;
      auxDoorPivots[1].rotation.z = -nozFrac * 0.72;
      nozzlePivot.rotation.x = nozDeg * DEG2RAD;

      const engineDead = isEngineDead(state, failures);
      if (nozDeg > 8 && !engineDead && state.throttle > 0.05) {
        fanRotor.rotation.y += stepDt * (12 + state.throttle * 38);
      }
      if (nozDeg > 15 && !engineDead && state.throttle > 0.1) {
        const liftGlow = clamp(nozFrac * state.throttle * 1.4, 0.2, 1.5);
        liftFanGlowMat.color.setRGB(0.28 * liftGlow, 0.78 * liftGlow, 1.25 * liftGlow);
        liftFanNozzleMat.color.setRGB(1.8 * liftGlow, 0.85 * liftGlow, 0.25 * liftGlow);
      } else {
        liftFanGlowMat.color.setHex(0x0f172a);
        liftFanNozzleMat.color.setHex(0x1e293b);
      }

      const showJetFlame = !engineDead && (state.afterburner || (nozDeg >= 30 && state.throttle > 0.35));
      const powerFrac = state.afterburner
        ? Math.max(0.25, computeThrottleSplit(vtolDef, state.throttle).abFrac)
        : clamp(state.throttle * 0.72, 0.2, 0.75);
      const lenFactor = nozDeg >= 45 ? 0.42 : 1.0;
      const lightIntensity = afterburner.update(
        showJetFlame,
        engineDead,
        state.throttle,
        powerFrac,
        lenFactor,
        3.8,
        5.5,
        elapsed,
      );
      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
      return lightIntensity;
    },
    resetState(): void {
      gearDeploy = 1;
    },
  };
}
