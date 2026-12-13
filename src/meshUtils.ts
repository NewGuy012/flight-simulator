import * as THREE from 'three';

const _upAxis = new THREE.Vector3(0, 1, 0);
const _rightAxis = new THREE.Vector3(1, 0, 0);
const _fwdZAxis = new THREE.Vector3(0, 0, 1);
const _qYaw = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();

export function setCraftOrientation(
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

export function createExtrudedShape(
  points: readonly (readonly [number, number])[],
  thickness: number,
  orientation: 'horizontal' | 'vertical' = 'horizontal',
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const ySign = orientation === 'horizontal' ? -1 : 1;
  shape.moveTo(points[0][0], ySign * points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], ySign * points[i][1]);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  if (orientation === 'horizontal') {
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, -thickness / 2, 0);
  } else {
    geo.rotateY(-Math.PI / 2);
    geo.translate(thickness / 2, 0, 0);
  }
  return geo;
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

export function disposeObjectTree(
  root: THREE.Object3D,
  excludeMats?: ReadonlySet<THREE.Material>,
): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const collectMat = (m: THREE.Material): void => {
    if (!excludeMats?.has(m)) materials.add(m);
  };
  root.traverse((obj) => {
    const item = obj as { geometry?: THREE.BufferGeometry; material?: THREE.Material | THREE.Material[] };
    if (item.geometry) geometries.add(item.geometry);
    if (item.material) {
      if (Array.isArray(item.material)) {
        for (const m of item.material) collectMat(m);
      } else {
        collectMat(item.material);
      }
    }
  });
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
}
