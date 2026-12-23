declare module 'three' {
  export const AdditiveBlending: number;
  export const DoubleSide: number;
  export const BackSide: number;
  export const RepeatWrapping: number;
  export const ClampToEdgeWrapping: number;
  export const LinearFilter: number;
  export const NearestFilter: number;
  export const RedFormat: number;
  export const RGFormat: number;
  export const DepthFormat: number;
  export const UnsignedByteType: number;
  export const UnsignedIntType: number;
  export const SRGBColorSpace: string;
  export const ACESFilmicToneMapping: number;
  export const AgXToneMapping: number;
  export const NoToneMapping: number;
  export const PCFShadowMap: number;
  export const HalfFloatType: number;
  export const DynamicDrawUsage: number;

  export class Vector2 {
    x: number;
    y: number;
    constructor(x?: number, y?: number);
    set(x: number, y: number): this;
  }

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
    distanceToSquared(v: Vector3): number;
    dot(v: Vector3): number;
    normalize(): this;
    crossVectors(a: Vector3, b: Vector3): this;
    applyQuaternion(q: Quaternion): this;
    lerp(v: Vector3, alpha: number): this;
    clone(): Vector3;
    project(camera: PerspectiveCamera): this;
  }

  export class Quaternion {
    x: number;
    y: number;
    z: number;
    w: number;
    constructor(x?: number, y?: number, z?: number, w?: number);
    set(x: number, y: number, z: number, w: number): this;
    copy(q: Quaternion): this;
    invert(): this;
    multiply(q: Quaternion): this;
    normalize(): this;
    setFromAxisAngle(axis: Vector3, angle: number): this;
    setFromUnitVectors(vFrom: Vector3, vTo: Vector3): this;
    slerpQuaternions(qa: Quaternion, qb: Quaternion, t: number): this;
    clone(): Quaternion;
  }

  export class Color {
    r: number;
    g: number;
    b: number;
    constructor(color?: number);
    setHex(hex: number): this;
    getHex(): number;
    setRGB(r: number, g: number, b: number): this;
    copy(c: Color): this;
    lerp(c: Color, alpha: number): this;
    multiplyScalar(s: number): this;
  }

  export class Matrix4 {}

  export class Texture {
    wrapS: number;
    wrapT: number;
    offset: Vector2;
    repeat: Vector2;
    colorSpace: string;
    anisotropy: number;
    minFilter: number;
    magFilter: number;
    generateMipmaps: boolean;
    needsUpdate: boolean;
    dispose(): void;
  }

  export class DataTexture extends Texture {
    constructor(data?: ArrayBufferView | null, width?: number, height?: number, format?: number, type?: number);
  }

  export class CanvasTexture extends Texture {
    constructor(canvas: HTMLCanvasElement);
  }

  export class DepthTexture extends Texture {
    constructor(width: number, height: number, type?: number, format?: number);
  }

  export class Layers {
    set(channel: number): void;
  }

  export class Object3D {
    parent: Object3D | null;
    position: Vector3;
    quaternion: Quaternion;
    rotation: {
      x: number;
      y: number;
      z: number;
      set(x: number, y: number, z: number, order?: 'XYZ' | 'YXZ' | 'ZXY' | 'ZYX' | 'YZX' | 'XZY'): void;
    };
    scale: Vector3;
    visible: boolean;
    matrixAutoUpdate: boolean;
    matrix: Matrix4;
    castShadow: boolean;
    receiveShadow: boolean;
    frustumCulled: boolean;
    renderOrder: number;
    layers: Layers;
    add(...objects: Object3D[]): this;
    remove(...objects: Object3D[]): this;
    traverse(cb: (object: Object3D) => void): void;
    lookAt(target: Vector3): void;
    updateMatrix(): void;
    updateMatrixWorld(force?: boolean): void;
  }

  export class Group extends Object3D {}

  export class BufferAttribute {
    array: ArrayLike<number> & { [index: number]: number };
    count: number;
    needsUpdate: boolean;
    constructor(array: Float32Array, itemSize: number);
    setUsage(usage: number): this;
    clearUpdateRanges(): this;
    addUpdateRange(start: number, count: number): void;
    getX(index: number): number;
    getY(index: number): number;
    getZ(index: number): number;
    setY(index: number, y: number): this;
    setXYZ(index: number, x: number, y: number, z: number): this;
  }

  export class Float32BufferAttribute extends BufferAttribute {
    constructor(array: Iterable<number> | ArrayLike<number>, itemSize: number);
  }

  export class InstancedBufferAttribute extends BufferAttribute {
    constructor(array: Float32Array, itemSize: number, normalized?: boolean, meshPerAttribute?: number);
  }

  export class BufferGeometry {
    attributes: Record<string, BufferAttribute>;
    rotateX(angle: number): this;
    rotateY(angle: number): this;
    rotateZ(angle: number): this;
    translate(x: number, y: number, z: number): this;
    scale(x: number, y: number, z: number): this;
    setAttribute(name: string, attribute: BufferAttribute): this;
    setIndex(index: number[] | BufferAttribute): this;
    computeVertexNormals(): void;
    setDrawRange(start: number, count: number): void;
    dispose(): void;
  }

  export class Shape {
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    closePath(): this;
  }

  export class ExtrudeGeometry extends BufferGeometry {
    constructor(
      shapes: Shape | Shape[],
      options?: {
        depth?: number;
        bevelEnabled?: boolean;
        bevelThickness?: number;
        bevelSize?: number;
        bevelSegments?: number;
      },
    );
  }

  export class PlaneGeometry extends BufferGeometry {
    constructor(width?: number, height?: number, widthSegments?: number, heightSegments?: number);
  }
  export class BoxGeometry extends BufferGeometry {
    constructor(width?: number, height?: number, depth?: number);
  }
  export class CylinderGeometry extends BufferGeometry {
    constructor(
      radiusTop?: number,
      radiusBottom?: number,
      height?: number,
      radialSegments?: number,
      heightSegments?: number,
      openEnded?: boolean,
      thetaStart?: number,
      thetaLength?: number,
    );
  }
  export class ConeGeometry extends BufferGeometry {
    constructor(
      radius?: number,
      height?: number,
      radialSegments?: number,
      heightSegments?: number,
      openEnded?: boolean,
    );
  }
  export class SphereGeometry extends BufferGeometry {
    constructor(
      radius?: number,
      widthSegments?: number,
      heightSegments?: number,
      phiStart?: number,
      phiLength?: number,
      thetaStart?: number,
      thetaLength?: number,
    );
  }
  export class CircleGeometry extends BufferGeometry {
    constructor(radius?: number, segments?: number);
  }
  export class RingGeometry extends BufferGeometry {
    constructor(innerRadius?: number, outerRadius?: number, thetaSegments?: number);
  }
  export class TorusGeometry extends BufferGeometry {
    constructor(radius?: number, tube?: number, radialSegments?: number, tubularSegments?: number);
  }

  export class Material {
    name: string;
    opacity: number;
    transparent: boolean;
    depthTest: boolean;
    needsUpdate: boolean;
    dispose(): void;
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
      map?: Texture;
      fog?: boolean;
      vertexColors?: boolean;
      wireframe?: boolean;
      polygonOffset?: boolean;
      polygonOffsetFactor?: number;
      polygonOffsetUnits?: number;
    });
  }
  export class MeshLambertMaterial extends Material {
    color: Color;
    onBeforeCompile: (shader: ShaderCompileObject) => void;
    customProgramCacheKey: () => string;
    constructor(params?: {
      color?: number;
      map?: Texture;
      vertexColors?: boolean;
      flatShading?: boolean;
      side?: number;
      polygonOffset?: boolean;
      polygonOffsetFactor?: number;
      polygonOffsetUnits?: number;
    });
  }
  export interface ShaderCompileObject {
    uniforms: Record<string, { value: unknown }>;
    vertexShader: string;
    fragmentShader: string;
  }

  export class MeshStandardMaterial extends Material {
    color: Color;
    roughness: number;
    emissiveIntensity: number;
    envMapIntensity: number;
    onBeforeCompile: (shader: ShaderCompileObject) => void;
    customProgramCacheKey: () => string;
    constructor(params?: {
      color?: number;
      emissive?: number;
      emissiveIntensity?: number;
      roughness?: number;
      metalness?: number;
      map?: Texture;
      bumpMap?: Texture;
      bumpScale?: number;
      normalMap?: Texture;
      normalScale?: Vector2;
      roughnessMap?: Texture;
      vertexColors?: boolean;
      flatShading?: boolean;
      side?: number;
      envMapIntensity?: number;
      transparent?: boolean;
      depthWrite?: boolean;
      polygonOffset?: boolean;
      polygonOffsetFactor?: number;
      polygonOffsetUnits?: number;
    });
  }

  export class MeshPhysicalMaterial extends MeshStandardMaterial {
    constructor(params?: {
      color?: number;
      emissive?: number;
      roughness?: number;
      metalness?: number;
      clearcoat?: number;
      clearcoatRoughness?: number;
      reflectivity?: number;
      ior?: number;
      specularIntensity?: number;
      envMapIntensity?: number;
      transparent?: boolean;
      opacity?: number;
    });
  }

  export class ShaderMaterial extends Material {
    uniforms: Record<string, { value: unknown }>;
    fragmentShader: string;
    constructor(params?: {
      uniforms?: Record<string, { value: unknown }>;
      vertexShader: string;
      fragmentShader: string;
      transparent?: boolean;
      depthWrite?: boolean;
      depthTest?: boolean;
      blending?: number;
      side?: number;
    });
  }

  export class PointsMaterial extends Material {
    size: number;
    constructor(params?: {
      size?: number;
      sizeAttenuation?: boolean;
      color?: number;
      map?: Texture;
      blending?: number;
      vertexColors?: boolean;
      transparent?: boolean;
      opacity?: number;
      depthWrite?: boolean;
      fog?: boolean;
      toneMapped?: boolean;
    });
  }

  export class Points extends Object3D {
    constructor(geometry?: BufferGeometry, material?: Material);
  }

  export class SpriteMaterial extends Material {
    color: Color;
    constructor(params?: {
      map?: Texture;
      color?: number;
      transparent?: boolean;
      opacity?: number;
      depthWrite?: boolean;
      blending?: number;
      fog?: boolean;
    });
  }

  export class Sprite extends Object3D {
    constructor(material?: SpriteMaterial);
  }

  export class LineBasicMaterial extends Material {
    color: Color;
    constructor(params?: {
      color?: number;
      transparent?: boolean;
      opacity?: number;
      blending?: number;
      depthWrite?: boolean;
      vertexColors?: boolean;
      fog?: boolean;
      toneMapped?: boolean;
    });
  }

  export class Line extends Object3D {
    constructor(geometry?: BufferGeometry, material?: Material);
  }

  export class LineSegments extends Line {}

  export class Mesh extends Object3D {
    material: Material;
    constructor(geometry?: BufferGeometry, material?: Material);
  }

  export class InstancedMesh extends Mesh {
    isInstancedMesh?: boolean;
    count: number;
    instanceMatrix: BufferAttribute;
    instanceColor: BufferAttribute | null;
    constructor(geometry: BufferGeometry, material: Material, count: number);
    setMatrixAt(index: number, matrix: Matrix4): void;
    setColorAt(index: number, color: Color): void;
    computeBoundingSphere(): void;
    dispose(): void;
  }

  export class FogExp2 {
    color: Color;
    density: number;
    constructor(color: number, density?: number);
  }

  export class Scene extends Object3D {
    environment: Texture | null;
    environmentIntensity: number;
    fog: FogExp2 | null;
  }

  export class OrthographicCamera extends Object3D {
    left: number;
    right: number;
    top: number;
    bottom: number;
    near: number;
    far: number;
    updateProjectionMatrix(): void;
  }

  export class PerspectiveCamera extends Object3D {
    fov: number;
    aspect: number;
    near: number;
    up: Vector3;
    constructor(fov?: number, aspect?: number, near?: number, far?: number);
    updateProjectionMatrix(): void;
  }

  export class DirectionalLightShadow {
    mapSize: Vector2;
    map: WebGLRenderTarget | null;
    mapPass: WebGLRenderTarget | null;
    camera: OrthographicCamera;
    bias: number;
    normalBias: number;
    radius: number;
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
    target: Object3D;
    shadow: DirectionalLightShadow;
    constructor(color?: number, intensity?: number);
    dispose(): void;
  }
  export class SpotLight extends Object3D {
    intensity: number;
    distance: number;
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
    intensity: number;
    constructor(color?: number, intensity?: number, distance?: number, decay?: number);
  }

  export class WebGLRenderTarget {
    texture: Texture;
    depthTexture: DepthTexture | null;
    constructor(
      width?: number,
      height?: number,
      options?: {
        type?: number;
        samples?: number;
        depthBuffer?: boolean;
        stencilBuffer?: boolean;
        depthTexture?: DepthTexture | null;
        resolveDepthBuffer?: boolean;
        storeMultisampledDepthBuffer?: boolean;
      },
    );
    setSize(width: number, height: number): void;
    dispose(): void;
  }

  export class PMREMGenerator {
    constructor(renderer: WebGLRenderer);
    fromScene(scene: Scene, sigma?: number, near?: number, far?: number): WebGLRenderTarget;
    dispose(): void;
  }

  export class WebGLRenderer {
    toneMapping: number;
    toneMappingExposure: number;
    outputColorSpace: string;
    autoClear: boolean;
    shadowMap: { enabled: boolean; type: number };
    capabilities: { getMaxAnisotropy(): number };
    constructor(params?: { canvas?: HTMLCanvasElement; antialias?: boolean; powerPreference?: string });
    setPixelRatio(value: number): void;
    setSize(width: number, height: number): void;
    setRenderTarget(target: WebGLRenderTarget | null): void;
    clear(color?: boolean, depth?: boolean, stencil?: boolean): void;
    render(scene: Scene, camera: PerspectiveCamera): void;
    dispose(): void;
  }
}

declare module 'three/addons/objects/Sky.js' {
  import type { Mesh, ShaderMaterial } from 'three';
  export class Sky extends Mesh {
    material: ShaderMaterial;
    constructor();
  }
}

declare module 'three/addons/postprocessing/Pass.js' {
  import type { Material, WebGLRenderer } from 'three';
  export class FullScreenQuad {
    material: Material | null;
    constructor(material: Material | null);
    render(renderer: WebGLRenderer): void;
    dispose(): void;
  }
}

declare module 'three/addons/postprocessing/UnrealBloomPass.js' {
  import type { Vector2, WebGLRenderer, WebGLRenderTarget } from 'three';
  export class UnrealBloomPass {
    enabled: boolean;
    strength: number;
    radius: number;
    threshold: number;
    renderToScreen: boolean;
    constructor(resolution?: Vector2, strength?: number, radius?: number, threshold?: number);
    setSize(width: number, height: number): void;
    render(
      renderer: WebGLRenderer,
      writeBuffer: WebGLRenderTarget | null,
      readBuffer: WebGLRenderTarget,
      deltaTime?: number,
      maskActive?: boolean,
    ): void;
    dispose(): void;
  }
}

declare module 'three/addons/postprocessing/EffectComposer.js' {
  import type { WebGLRenderer, WebGLRenderTarget } from 'three';
  import type { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
  import type { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
  import type { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
  export class EffectComposer {
    constructor(renderer: WebGLRenderer, renderTarget?: WebGLRenderTarget);
    addPass(pass: RenderPass | UnrealBloomPass | ShaderPass): void;
    setSize(width: number, height: number): void;
    setPixelRatio(pixelRatio: number): void;
    render(): void;
    dispose(): void;
  }
}

declare module 'three/addons/postprocessing/RenderPass.js' {
  import type { PerspectiveCamera, Scene } from 'three';
  export class RenderPass {
    constructor(scene: Scene, camera: PerspectiveCamera);
  }
}

declare module 'three/addons/postprocessing/ShaderPass.js' {
  export class ShaderPass {
    uniforms: Record<string, { value: unknown }>;
    constructor(shader: { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string });
    dispose(): void;
  }
}
