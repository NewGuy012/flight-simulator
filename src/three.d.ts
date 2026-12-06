declare module 'three' {
  export const AdditiveBlending: number;
  export const DoubleSide: number;

  export class Vector3 {
    x: number;
    y: number;
    z: number;
    constructor(x?: number, y?: number, z?: number);
    set(x: number, y: number, z: number): this;
    setScalar(s: number): this;
    copy(v: Vector3): this;
    add(v: Vector3): this;
    sub(v: Vector3): this;
    addScaledVector(v: Vector3, s: number): this;
    multiplyScalar(s: number): this;
    divideScalar(s: number): this;
    length(): number;
    lengthSq(): number;
    distanceTo(v: Vector3): number;
    dot(v: Vector3): number;
    normalize(): this;
    crossVectors(a: Vector3, b: Vector3): this;
    applyQuaternion(q: Quaternion): this;
    lerp(v: Vector3, alpha: number): this;
    clone(): Vector3;
    project?(camera: PerspectiveCamera): this;
  }

  export class Quaternion {
    constructor(x?: number, y?: number, z?: number, w?: number);
    copy(q: Quaternion): this;
    invert(): this;
    multiply(q: Quaternion): this;
    normalize(): this;
    setFromAxisAngle(axis: Vector3, angle: number): this;
    setFromUnitVectors(vFrom: Vector3, vTo: Vector3): this;
  }

  export class Color {
    r: number;
    g: number;
    b: number;
    constructor(color?: number);
    setHex(hex: number): this;
    multiplyScalar(s: number): this;
  }

  export class Matrix4 {}

  export class Object3D {
    position: Vector3;
    quaternion: Quaternion;
    rotation: { x: number; y: number; z: number };
    scale: Vector3;
    visible: boolean;
    matrix: Matrix4;
    add(...objects: Object3D[]): this;
    updateMatrix(): void;
  }

  export class Group extends Object3D {}

  export class BufferAttribute {
    count: number;
    needsUpdate: boolean;
    constructor(array: Float32Array, itemSize: number);
    getX(index: number): number;
    getZ(index: number): number;
    setY(index: number, y: number): this;
  }

  export class BufferGeometry {
    attributes: Record<string, BufferAttribute>;
    rotateX(angle: number): this;
    rotateY(angle: number): this;
    rotateZ(angle: number): this;
    translate(x: number, y: number, z: number): this;
    setAttribute(name: string, attribute: BufferAttribute): this;
    computeVertexNormals(): void;
  }

  export class Shape {
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    closePath(): this;
  }

  export class ExtrudeGeometry extends BufferGeometry {
    constructor(shapes: Shape | Shape[], options?: { depth?: number; bevelEnabled?: boolean });
  }

  export class PlaneGeometry extends BufferGeometry {
    constructor(width?: number, height?: number, widthSegments?: number, heightSegments?: number);
  }
  export class BoxGeometry extends BufferGeometry {
    constructor(width?: number, height?: number, depth?: number);
  }
  export class CylinderGeometry extends BufferGeometry {
    constructor(radiusTop?: number, radiusBottom?: number, height?: number, radialSegments?: number);
  }
  export class ConeGeometry extends BufferGeometry {
    constructor(radius?: number, height?: number, radialSegments?: number);
  }
  export class IcosahedronGeometry extends BufferGeometry {
    constructor(radius?: number, detail?: number);
  }
  export class SphereGeometry extends BufferGeometry {
    constructor(radius?: number, widthSegments?: number, heightSegments?: number);
  }
  export class CircleGeometry extends BufferGeometry {
    constructor(radius?: number, segments?: number);
  }

  export class Material {
    opacity: number;
  }

  export class MeshBasicMaterial extends Material {
    color: Color;
    constructor(params?: {
      color?: number;
      transparent?: boolean;
      opacity?: number;
      blending?: number;
      depthWrite?: boolean;
      side?: number;
    });
  }
  export class MeshLambertMaterial extends Material {
    color: Color;
    constructor(params?: {
      color?: number;
      emissive?: number;
      emissiveIntensity?: number;
      vertexColors?: boolean;
      flatShading?: boolean;
      transparent?: boolean;
      opacity?: number;
      side?: number;
    });
  }
  export class MeshPhongMaterial extends Material {
    color: Color;
    constructor(params?: {
      color?: number;
      emissive?: number;
      shininess?: number;
      transparent?: boolean;
      opacity?: number;
      side?: number;
    });
  }

  export class Mesh extends Object3D {
    material: Material;
    constructor(geometry?: BufferGeometry, material?: Material);
  }

  export class InstancedMesh extends Mesh {
    constructor(geometry: BufferGeometry, material: Material, count: number);
    setMatrixAt(index: number, matrix: Matrix4): void;
  }

  export class FogExp2 {
    color: Color;
    density: number;
    constructor(color: number, density?: number);
  }

  export class Scene extends Object3D {
    background: Color | null;
    fog: FogExp2 | null;
  }

  export class PerspectiveCamera extends Object3D {
    fov: number;
    aspect: number;
    up: Vector3;
    constructor(fov?: number, aspect?: number, near?: number, far?: number);
    lookAt(target: Vector3): void;
    updateProjectionMatrix(): void;
  }

  export class HemisphereLight extends Object3D {
    color: Color;
    groundColor: Color;
    intensity: number;
    constructor(skyColor?: number, groundColor?: number, intensity?: number);
  }
  export class DirectionalLight extends Object3D {
    color: Color;
    intensity: number;
    constructor(color?: number, intensity?: number);
  }
  export class SpotLight extends Object3D {
    intensity: number;
    target: Object3D;
    constructor(
      color?: number,
      intensity?: number,
      distance?: number,
      angle?: number,
      penumbra?: number,
      decay?: number,
    );
  }
  export class PointLight extends Object3D {
    color: Color;
    intensity: number;
    distance: number;
    decay: number;
    constructor(color?: number, intensity?: number, distance?: number, decay?: number);
  }

  export class WebGLRenderer {
    constructor(params?: { canvas?: HTMLCanvasElement; antialias?: boolean; powerPreference?: string });
    setPixelRatio(value: number): void;
    setSize(width: number, height: number): void;
    render(scene: Scene, camera: PerspectiveCamera): void;
    dispose(): void;
  }
}
