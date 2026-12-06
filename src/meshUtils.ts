import * as THREE from 'three';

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

export function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    const item = obj as { geometry?: THREE.BufferGeometry; material?: THREE.Material | THREE.Material[] };
    if (item.geometry) geometries.add(item.geometry);
    if (item.material) {
      if (Array.isArray(item.material)) {
        for (const m of item.material) materials.add(m);
      } else {
        materials.add(item.material);
      }
    }
  });
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
}
