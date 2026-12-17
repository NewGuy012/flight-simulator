import * as THREE from 'three';
import { setCraftOrientation } from './math';

const _fwdZAxis = new THREE.Vector3(0, 0, 1);

export function createExtrudedShape(
  points: readonly (readonly [number, number])[],
  thickness: number,
  orientation: 'horizontal' | 'vertical' = 'horizontal',
  bevel = false,
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const ySign = orientation === 'horizontal' ? -1 : 1;
  shape.moveTo(points[0][0], ySign * points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], ySign * points[i][1]);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(
    shape,
    bevel
      ? {
          depth: thickness,
          bevelEnabled: true,
          bevelThickness: Math.min(0.025, thickness * 0.35),
          bevelSize: Math.min(0.04, thickness * 0.5),
          bevelSegments: 2,
        }
      : { depth: thickness, bevelEnabled: false },
  );
  if (orientation === 'horizontal') {
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, -thickness / 2, 0);
  } else {
    geo.rotateY(-Math.PI / 2);
    geo.translate(thickness / 2, 0, 0);
  }
  return geo;
}

interface BirdFlockRig {
  readonly bodyMesh: THREE.InstancedMesh;
  readonly leftWingMesh: THREE.InstancedMesh;
  readonly rightWingMesh: THREE.InstancedMesh;
}

const _birdDummy = new THREE.Object3D();
const _birdQBase = new THREE.Quaternion();
const _birdQFlap = new THREE.Quaternion();
const _birdColorTmp = new THREE.Color();

export function createBirdFlockRig(
  parent: THREE.Object3D,
  maxCount: number,
  mat: THREE.Material,
  wingScale = 1,
): BirdFlockRig {
  const s = wingScale;
  const bodyGeo = new THREE.ConeGeometry(0.14 * s, 1.05 * s, 6);
  bodyGeo.rotateX(-Math.PI / 2);
  const rightWingGeo = createExtrudedShape(
    [
      [0, -0.22 * s],
      [0.48 * s, -0.18 * s],
      [1.02 * s, 0.08 * s],
      [0.92 * s, 0.24 * s],
      [0.44 * s, 0.14 * s],
      [0, 0.18 * s],
    ],
    0.04 * s,
  );
  const leftWingGeo = createExtrudedShape(
    [
      [0, -0.22 * s],
      [-0.48 * s, -0.18 * s],
      [-1.02 * s, 0.08 * s],
      [-0.92 * s, 0.24 * s],
      [-0.44 * s, 0.14 * s],
      [0, 0.18 * s],
    ],
    0.04 * s,
  );
  const bodyMesh = new THREE.InstancedMesh(bodyGeo, mat, maxCount);
  const leftWingMesh = new THREE.InstancedMesh(leftWingGeo, mat, maxCount);
  const rightWingMesh = new THREE.InstancedMesh(rightWingGeo, mat, maxCount);
  for (const im of [bodyMesh, leftWingMesh, rightWingMesh]) {
    im.frustumCulled = false;
    im.count = 0;
    parent.add(im);
  }
  return { bodyMesh, leftWingMesh, rightWingMesh };
}

export function updateBirdFlockRig(
  rig: BirdFlockRig,
  birds: readonly {
    position: THREE.Vector3;
    velocity?: THREE.Vector3;
    headingRad: number;
    pitchRad?: number;
    bankRad: number;
    flapAngleRad: number;
    scale?: number;
    kind?: 'gull' | 'hawk';
  }[],
  count: number,
  renderLagSec: number,
  defaultScale: number,
  colorsInitialized: boolean,
): boolean {
  const safeCount = Math.min(count, birds.length, rig.bodyMesh.instanceMatrix.count);
  rig.bodyMesh.count = safeCount;
  rig.leftWingMesh.count = safeCount;
  rig.rightWingMesh.count = safeCount;
  if (safeCount === 0) return colorsInitialized;

  const paintColors = !colorsInitialized && birds[0].kind !== undefined;
  for (let i = 0; i < safeCount; i++) {
    const b = birds[i];
    setCraftOrientation(_birdQBase, b.headingRad, b.pitchRad ?? 0, b.bankRad);
    _birdDummy.position.copy(b.position);
    if (b.velocity && renderLagSec !== 0) _birdDummy.position.addScaledVector(b.velocity, renderLagSec);
    _birdDummy.quaternion.copy(_birdQBase);
    _birdDummy.scale.setScalar(b.scale ?? defaultScale);
    _birdDummy.updateMatrix();
    rig.bodyMesh.setMatrixAt(i, _birdDummy.matrix);

    _birdQFlap.setFromAxisAngle(_fwdZAxis, -b.flapAngleRad);
    _birdDummy.quaternion.copy(_birdQBase).multiply(_birdQFlap);
    _birdDummy.updateMatrix();
    rig.leftWingMesh.setMatrixAt(i, _birdDummy.matrix);

    _birdQFlap.setFromAxisAngle(_fwdZAxis, b.flapAngleRad);
    _birdDummy.quaternion.copy(_birdQBase).multiply(_birdQFlap);
    _birdDummy.updateMatrix();
    rig.rightWingMesh.setMatrixAt(i, _birdDummy.matrix);

    if (paintColors) {
      const shade = 0.9 + (i % 4) * 0.03;
      _birdColorTmp.setHex(b.kind === 'gull' ? 0xf8fafc : 0x573b26).multiplyScalar(shade);
      rig.bodyMesh.setColorAt(i, _birdColorTmp);
      rig.leftWingMesh.setColorAt(i, _birdColorTmp);
      rig.rightWingMesh.setColorAt(i, _birdColorTmp);
    }
  }

  rig.bodyMesh.instanceMatrix.needsUpdate = true;
  rig.leftWingMesh.instanceMatrix.needsUpdate = true;
  rig.rightWingMesh.instanceMatrix.needsUpdate = true;
  if (paintColors && rig.bodyMesh.instanceColor) {
    rig.bodyMesh.instanceColor.needsUpdate = true;
    if (rig.leftWingMesh.instanceColor) rig.leftWingMesh.instanceColor.needsUpdate = true;
    if (rig.rightWingMesh.instanceColor) rig.rightWingMesh.instanceColor.needsUpdate = true;
    return true;
  }
  return colorsInitialized;
}

export function addMesh(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  castShadow = false,
  receiveShadow = false,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  parent.add(mesh);
  return mesh;
}

export function addPart(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  castShadow = false,
  receiveShadow = false,
): THREE.Mesh {
  const mesh = addMesh(parent, geo, mat, x, y, z, castShadow, receiveShadow);
  if (rx !== 0 || ry !== 0 || rz !== 0) mesh.rotation.set(rx, ry, rz);
  return mesh;
}

export function addBox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  castShadow = false,
  receiveShadow = false,
): THREE.Mesh {
  return addMesh(parent, new THREE.BoxGeometry(w, h, d), mat, x, y, z, castShadow, receiveShadow);
}

export function createNavLightMaterials(strobeRgb = 4.2): {
  redNavMat: THREE.MeshBasicMaterial;
  greenNavMat: THREE.MeshBasicMaterial;
  strobeMat: THREE.MeshBasicMaterial;
} {
  const redNavMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  redNavMat.color.setRGB(2.6, 0.28, 0.2);
  const greenNavMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
  greenNavMat.color.setRGB(0.25, 2.5, 0.65);
  const strobeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  strobeMat.color.setRGB(strobeRgb, strobeRgb, strobeRgb);
  return { redNavMat, greenNavMat, strobeMat };
}

export function makeHaloMat(
  glowHalo: THREE.CanvasTexture,
  color: number,
  opacity = 0.85,
  fog = true,
): THREE.SpriteMaterial {
  return new THREE.SpriteMaterial({
    map: glowHalo,
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog,
  });
}

export function createSharedCraftGeometries(): {
  airlinerWing: THREE.ExtrudeGeometry;
  widebodyWing: THREE.ExtrudeGeometry;
  patrolWing: THREE.ExtrudeGeometry;
  strutGeo: THREE.BoxGeometry;
  tireGeo: THREE.CylinderGeometry;
} {
  const airlinerWing = createExtrudedShape(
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
  );
  const widebodyWing = createExtrudedShape(
    [
      [-2.0, -4.0],
      [-22.0, 9.2],
      [-22.0, 11.4],
      [-2.0, 4.5],
      [2.0, 4.5],
      [22.0, 11.4],
      [22.0, 9.2],
      [2.0, -4.0],
    ],
    0.48,
  );
  const patrolWing = createExtrudedShape(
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
  );
  const strutGeo = new THREE.BoxGeometry(0.14, 1, 0.14);
  const tireGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.22, 8);
  tireGeo.rotateZ(Math.PI / 2);
  return { airlinerWing, widebodyWing, patrolWing, strutGeo, tireGeo };
}

export function buildLandingGearGroup(
  geos: { strutGeo: THREE.BufferGeometry; tireGeo: THREE.BufferGeometry },
  mat: THREE.Material,
  gearHeight: number,
  noseZ: number,
  mainX: number,
  mainZ: number,
  tireScale: number,
): THREE.Group {
  const gearGroup = new THREE.Group();
  for (const [lx, ly, lz] of [
    [0, -gearHeight * 0.5, noseZ],
    [-mainX, -gearHeight * 0.5, mainZ],
    [mainX, -gearHeight * 0.5, mainZ],
  ] as const) {
    const strut = new THREE.Mesh(geos.strutGeo, mat);
    strut.position.set(lx, ly, lz);
    strut.scale.set(tireScale * 0.7, gearHeight * 0.85, tireScale * 0.7);
    const wheel = new THREE.Mesh(geos.tireGeo, mat);
    wheel.position.set(lx, -gearHeight + 0.26 * tireScale, lz);
    wheel.scale.setScalar(tireScale);
    gearGroup.add(strut, wheel);
  }
  return gearGroup;
}

type SharedCraftAirframeKind = 'ga-prop' | 'twin-prop' | 'airliner' | 'widebody-airliner' | 'patrol-jet';

export function buildSharedCraftAirframe(
  group: THREE.Group,
  kind: SharedCraftAirframeKind,
  mats: {
    livery: THREE.Material;
    accent: THREE.Material;
    dark: THREE.Material;
    glass: THREE.Material;
    exhaust?: THREE.Material;
  },
  geos: {
    airlinerWing: THREE.BufferGeometry;
    widebodyWing?: THREE.BufferGeometry;
    patrolWing: THREE.BufferGeometry;
  },
  castShadow = false,
): THREE.Object3D[] {
  const props: THREE.Object3D[] = [];
  const addPartLocal = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    rx = 0,
    rz = 0,
    shadow = castShadow,
  ): THREE.Mesh => addPart(group, geo, mat, x, y, z, rx, 0, rz, shadow, shadow);

  if (kind === 'ga-prop') {
    addPartLocal(new THREE.BoxGeometry(1.05, 0.98, 4.4), mats.livery, 0, 0, 0);
    addPartLocal(new THREE.BoxGeometry(0.92, 0.78, 1.5), mats.livery, 0, -0.04, -2.5);
    addPartLocal(new THREE.CylinderGeometry(0.18, 0.45, 2.5, 8), mats.livery, 0, 0.05, 3.1, Math.PI / 2);
    addPartLocal(new THREE.BoxGeometry(10.6, 0.16, 1.45), mats.livery, 0, 0.65, -0.2);
    addPartLocal(new THREE.BoxGeometry(10.64, 0.18, 0.3), mats.accent, 0, 0.65, -0.65);
    addPartLocal(new THREE.BoxGeometry(0.12, 1.35, 1.0), mats.accent, 0, 0.72, 3.8);
    addPartLocal(new THREE.BoxGeometry(3.3, 0.1, 0.65), mats.livery, 0, 0.16, 3.85);
    addPartLocal(new THREE.BoxGeometry(0.94, 0.44, 1.1), mats.glass, 0, 0.4, -1.2, 0, 0, false);
    props.push(addPartLocal(new THREE.BoxGeometry(1.9, 0.12, 0.05), mats.dark, 0, -0.02, -3.32, 0, 0, false));
  } else if (kind === 'twin-prop') {
    addPartLocal(new THREE.CylinderGeometry(0.75, 0.58, 11.2, 10), mats.livery, 0, 0, 0, Math.PI / 2);
    addPartLocal(new THREE.ConeGeometry(0.72, 1.8, 10), mats.accent, 0, -0.04, -6.5, -Math.PI / 2);
    addPartLocal(new THREE.BoxGeometry(16.6, 0.22, 2.0), mats.livery, 0, 0.55, -0.4);
    addPartLocal(new THREE.BoxGeometry(0.18, 2.4, 1.7), mats.accent, 0, 1.35, 4.8);
    addPartLocal(new THREE.BoxGeometry(5.6, 0.14, 1.1), mats.livery, 0, 2.45, 5.1);
    addPartLocal(new THREE.BoxGeometry(1.1, 0.42, 1.1), mats.glass, 0, 0.42, -4.6, 0, 0, false);
    const nacelleGeo = new THREE.CylinderGeometry(0.32, 0.28, 2.1, 8);
    nacelleGeo.rotateX(Math.PI / 2);
    const propGeo = new THREE.BoxGeometry(2.3, 0.15, 0.06);
    for (const sx of [-3.1, 3.1] as const) {
      addPartLocal(nacelleGeo, mats.accent, sx, 0.35, -1.1);
      props.push(addPartLocal(propGeo, mats.dark, sx, 0.35, -2.22, 0, 0, false));
    }
  } else if (kind === 'airliner') {
    addPartLocal(new THREE.CylinderGeometry(1.52, 1.45, 25.0, 14), mats.livery, 0, 0, 0, Math.PI / 2);
    const noseSphere = addPartLocal(new THREE.SphereGeometry(1.52, 14, 10), mats.livery, 0, -0.08, -12.5);
    noseSphere.scale.set(1, 0.94, 2.2);
    addPartLocal(new THREE.ConeGeometry(1.45, 4.8, 14), mats.livery, 0, 0.1, 14.9, Math.PI / 2);
    addPartLocal(new THREE.BoxGeometry(3.12, 0.24, 24.4), mats.accent, 0, 0.08, -0.2);
    addPartLocal(new THREE.BoxGeometry(1.68, 0.42, 1.35), mats.glass, 0, 0.62, -13.1, 0.14, 0, false);
    addPartLocal(geos.airlinerWing, mats.livery, 0, -0.35, -0.5);
    const vTailGeo = createExtrudedShape([[0, 0], [1.9, 5.1], [3.6, 5.1], [3.8, 0]], 0.26, 'vertical');
    addPartLocal(vTailGeo, mats.accent, 0, 1.1, 9.6);
    const hTailGeo = createExtrudedShape([[-0.9, -0.5], [-4.9, 1.1], [-4.9, 2.0], [4.9, 2.0], [4.9, 1.1], [0.9, -0.5]], 0.18, 'horizontal');
    addPartLocal(hTailGeo, mats.livery, 0, 0.62, 11.6);
    const podGeo = new THREE.CylinderGeometry(0.68, 0.62, 3.4, 12);
    podGeo.rotateX(Math.PI / 2);
    const pylonGeo = new THREE.BoxGeometry(0.22, 0.85, 2.2);
    for (const sx of [-5.2, 5.2] as const) {
      addPartLocal(podGeo, mats.accent, sx, -1.05, -0.6);
      addPartLocal(pylonGeo, mats.livery, sx, -0.65, -0.4);
    }
  } else if (kind === 'widebody-airliner' && geos.widebodyWing) {
    addPartLocal(new THREE.CylinderGeometry(2.25, 2.05, 36.0, 14), mats.livery, 0, 0, 0, Math.PI / 2);
    addPartLocal(new THREE.ConeGeometry(2.2, 4.8, 14), mats.livery, 0, -0.1, -20.4, -Math.PI / 2);
    addPartLocal(new THREE.ConeGeometry(2.05, 6.2, 14), mats.livery, 0, 0.2, 21.1, Math.PI / 2);
    addPartLocal(new THREE.BoxGeometry(2.4, 0.6, 1.8), mats.glass, 0, 1.0, -17.8, 0, 0, false);
    addPartLocal(new THREE.BoxGeometry(4.58, 0.36, 34.5), mats.accent, 0, 0.35, -0.5);
    addPartLocal(geos.widebodyWing, mats.livery, 0, -0.5, -0.8);
    addPartLocal(new THREE.BoxGeometry(0.36, 7.2, 5.0), mats.accent, 0, 4.3, 16.5, 0.3);
    addPartLocal(new THREE.BoxGeometry(13.6, 0.26, 2.8), mats.livery, 0, 0.95, 17.5);
    const wingletGeo = new THREE.BoxGeometry(0.22, 1.8, 1.5);
    for (const sx of [-22.0, 22.0] as const) {
      addPartLocal(wingletGeo, mats.accent, sx, 0.4, 9.6, 0, sx > 0 ? -0.25 : 0.25);
    }
    const podGeo = new THREE.CylinderGeometry(0.9, 0.82, 4.4, 10);
    podGeo.rotateX(Math.PI / 2);
    for (const [sx, sz] of [
      [-6.8, -1.0],
      [6.8, -1.0],
      [-13.2, 3.2],
      [13.2, 3.2],
    ] as const) {
      addPartLocal(podGeo, mats.accent, sx, -1.45, sz);
    }
  } else {
    // Sleek twin-tail patrol fighter (VIPER-2 & parked fighters) — aligned nose taper & properly swept stabs
    addPartLocal(new THREE.CylinderGeometry(0.56, 0.74, 10.6, 14), mats.livery, 0, 0, 0, -Math.PI / 2);
    addPartLocal(new THREE.ConeGeometry(0.56, 2.9, 14), mats.dark, 0, -0.02, -6.75, -Math.PI / 2);
    addPartLocal(new THREE.BoxGeometry(1.58, 0.26, 4.2), mats.livery, 0, -0.02, -1.4);
    addPartLocal(new THREE.BoxGeometry(0.46, 0.28, 4.6), mats.accent, 0, 0.48, 1.15);
    const canopy = addPartLocal(new THREE.SphereGeometry(0.52, 14, 10), mats.glass, 0, 0.54, -2.55, 0, 0, false);
    canopy.scale.set(0.86, 0.72, 2.75);
    addPartLocal(geos.patrolWing, mats.livery, 0, 0.02, 0);
    const tailGeo = createExtrudedShape([[0.25, 0], [1.1, 2.15], [1.9, 2.15], [1.85, 0]], 0.1, 'vertical');
    const railGeo = new THREE.BoxGeometry(0.08, 0.12, 1.75);
    const stabGeo = createExtrudedShape([[0.58, -0.4], [2.45, 0.45], [2.45, 1.05], [0.58, 0.72]], 0.085, 'horizontal');
    const intakeGeo = new THREE.BoxGeometry(0.46, 0.50, 3.6);
    const nozzleGeo = new THREE.CylinderGeometry(0.34, 0.28, 0.72, 10, 1, true);
    nozzleGeo.rotateX(Math.PI / 2);
    const exhaustGeo = mats.exhaust ? new THREE.ConeGeometry(0.28, 2.0, 10, 1, true) : null;
    for (const side of [-1, 1] as const) {
      addPartLocal(intakeGeo, mats.dark, side * 0.76, -0.08, -0.35);
      addPartLocal(railGeo, mats.dark, side * 5.08, 0.02, 1.25);
      addPartLocal(tailGeo, mats.accent, side * 0.58, 0.18, 2.85, 0, -side * 0.30);
      const stab = addPartLocal(stabGeo, mats.livery, 0, -0.02, 4.25);
      if (side < 0) stab.scale.x = -1;
      addPartLocal(nozzleGeo, mats.dark, side * 0.42, -0.02, 5.42);
      if (exhaustGeo && mats.exhaust) {
        addPartLocal(exhaustGeo, mats.exhaust, side * 0.42, -0.02, 6.45, Math.PI / 2, 0, false);
      }
    }
  }
  return props;
}

export function disposeObjectTree(
  root: THREE.Object3D,
  excludeMats?: ReadonlySet<THREE.Material>,
  excludeGeos?: ReadonlySet<THREE.BufferGeometry>,
): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const collectMat = (m: THREE.Material): void => {
    if (!excludeMats?.has(m)) materials.add(m);
  };
  root.traverse((obj) => {
    const item = obj as {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
      isInstancedMesh?: boolean;
      isSprite?: boolean;
      dispose?: () => void;
    };
    if (item.geometry && !item.isSprite && !excludeGeos?.has(item.geometry)) geometries.add(item.geometry);
    if (item.material) {
      if (Array.isArray(item.material)) {
        for (const m of item.material) collectMat(m);
      } else {
        collectMat(item.material);
      }
    }
    if (item.isInstancedMesh && item.dispose) item.dispose();
  });
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
}

export interface RibbonBuffers {
  readonly pos: number[];
  readonly norm: number[];
  readonly idx: number[];
}

export function pushRibbonQuad(
  buf: RibbonBuffers,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  rx: number,
  rz: number,
  halfW: number,
): void {
  const base = buf.pos.length / 3;
  buf.pos.push(
    ax - rx * halfW,
    ay,
    az - rz * halfW,
    ax + rx * halfW,
    ay,
    az + rz * halfW,
    bx - rx * halfW,
    by,
    bz - rz * halfW,
    bx + rx * halfW,
    by,
    bz + rz * halfW,
  );
  for (let k = 0; k < 4; k++) buf.norm.push(0, 1, 0);
  buf.idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
}

export function createRibbonGeometry(buf: RibbonBuffers): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(buf.norm, 3));
  geo.setIndex(buf.idx);
  return geo;
}
