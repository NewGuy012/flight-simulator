import * as THREE from 'three';
import { clamp, createRng } from './math';
import { disposeObjectTree, makeHaloMat } from './meshUtils';

const FALLBACK_HEIGHT_TEX = new THREE.DataTexture(new Uint8Array([0, 0]), 1, 1, THREE.RGFormat, THREE.UnsignedByteType);
FALLBACK_HEIGHT_TEX.needsUpdate = true;

export const FALLBACK_DEPTH_TEX = new THREE.DataTexture(
  new Uint8Array([255, 255, 255, 255]),
  1,
  1,
  THREE.RedFormat,
  THREE.UnsignedByteType,
);
FALLBACK_DEPTH_TEX.needsUpdate = true;

export interface WorldAtmosphereUniforms {
  [key: string]: { value: unknown };
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyColor: { value: THREE.Color };
  uHorizonColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uSunInScatter: { value: number };
  uCloudDrift: { value: THREE.Vector2 };
  uCloudCoverage: { value: number };
  uCloudShadowStrength: { value: number };
  uHeightTex: { value: THREE.Texture };
  uTerrainAnchor: { value: THREE.Vector2 };
  uWorldSize: { value: number };
  uHeightGrid: { value: number };
  uWetness: { value: number };
  uRainIntensity: { value: number };
  uWindVec: { value: THREE.Vector2 };
  uLightningFlash: { value: number };
  uVolcanoPulse: { value: number };
  uAdvEnabled: { value: number };
}

export function createWorldAtmosphereUniforms(): WorldAtmosphereUniforms {
  return {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.64, 0.62, 0.45).normalize() },
    uSunColor: { value: new THREE.Color(0xfff5e4) },
    uSkyColor: { value: new THREE.Color(0x3b84c2) },
    uHorizonColor: { value: new THREE.Color(0x9ac6e4) },
    uFogColor: { value: new THREE.Color(0x7fb4dc) },
    uFogDensity: { value: 0.00014 },
    uSunInScatter: { value: 0.14 },
    uCloudDrift: { value: new THREE.Vector2(0, 0) },
    uCloudCoverage: { value: 0.34 },
    uCloudShadowStrength: { value: 0.36 },
    uHeightTex: { value: FALLBACK_HEIGHT_TEX },
    uTerrainAnchor: { value: new THREE.Vector2(0, 0) },
    uWorldSize: { value: 4400 },
    uHeightGrid: { value: 221 },
    uWetness: { value: 0 },
    uRainIntensity: { value: 0 },
    uWindVec: { value: new THREE.Vector2(1.8, 0.6) },
    uLightningFlash: { value: 0 },
    uVolcanoPulse: { value: 0 },
    uAdvEnabled: { value: 0 },
  };
}

export const SHADER_NOISE_GLSL = /* glsl */ `
float shHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float shNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(shHash(i), shHash(i + vec2(1.0, 0.0)), u.x),
    mix(shHash(i + vec2(0.0, 1.0)), shHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
vec3 shNoiseGrad(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = shHash(i);
  float b = shHash(i + vec2(1.0, 0.0));
  float c = shHash(i + vec2(0.0, 1.0));
  float d = shHash(i + vec2(1.0, 1.0));
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;
  return vec3(
    a + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
    du.x * (k1 + k3 * u.y),
    du.y * (k2 + k3 * u.x)
  );
}
`;

export const DEPTH_SOFT_GLSL = /* glsl */ `
float linearizeDepth(float rawDepth, float nearPlane, float farPlane) {
  float z = rawDepth * 2.0 - 1.0;
  return (2.0 * nearPlane * farPlane) / max(farPlane + nearPlane - z * (farPlane - nearPlane), 1e-4);
}
`;

const CLOUD_SHADOW_GLSL = /* glsl */ `
float sampleCloudShadow(vec2 worldXZ, vec3 sunDir, vec2 drift, float coverage, float strength) {
  if (strength <= 0.001 || coverage <= 0.01) return 1.0;
  vec2 projXZ = worldXZ + sunDir.xz * (320.0 / max(sunDir.y, 0.24));
  vec2 p = projXZ * 0.00115 - drift;
  float n = shNoise(p) * 0.65 + shNoise(p * 2.15 + vec2(4.7, -2.3)) * 0.35;
  float threshold = mix(0.76, 0.34, clamp(coverage, 0.0, 1.0));
  float cloudMask = smoothstep(threshold, threshold + 0.16, n);
  return 1.0 - cloudMask * strength;
}
`;

// RGFormat heightfield: .r = coastal depth [-12, +4] m, .g = full elevation [-16, +624] m
const TERRAIN_HEIGHT_GLSL = /* glsl */ `
vec2 sampleHeightWindowUV(vec2 worldXZ, out float edge) {
  vec2 rel = (worldXZ - uTerrainAnchor) / uWorldSize + 0.5;
  edge =
    smoothstep(0.0, 0.035, rel.x) * (1.0 - smoothstep(0.965, 1.0, rel.x)) *
    smoothstep(0.0, 0.035, rel.y) * (1.0 - smoothstep(0.965, 1.0, rel.y));
  return (clamp(rel, 0.0, 1.0) * (uHeightGrid - 1.0) + 0.5) / uHeightGrid;
}
float sampleDepthMeters(vec2 worldXZ) {
  float edge;
  vec2 uv = sampleHeightWindowUV(worldXZ, edge);
  if (edge <= 0.001) return 12.0;
  float seabedY = texture2D(uHeightTex, uv).r * 16.0 - 12.0;
  return mix(12.0, max(0.0, -seabedY), edge);
}
float sampleTerrainElev(vec2 worldXZ) {
  float edge;
  vec2 uv = sampleHeightWindowUV(worldXZ, edge);
  if (edge <= 0.001) return 0.0;
  return (texture2D(uHeightTex, uv).g * 640.0 - 16.0) * edge;
}
float sampleTerrainSelfShadow(vec3 worldPos, vec3 sunDir) {
  if (sunDir.y > 0.78 || sunDir.y <= 0.03) return 1.0;
  float winEdge = max(abs(worldPos.x - uTerrainAnchor.x), abs(worldPos.z - uTerrainAnchor.y));
  float distFade = 1.0 - smoothstep(1600.0, 2150.0, winEdge);
  if (distFade <= 0.001) return 1.0;
  float horizLen = max(length(sunDir.xz), 0.05);
  vec2 stepDir = sunDir.xz / horizLen;
  float slopeTan = sunDir.y / horizLen;
  float occ = 0.0;
  float stepD = 42.0;
  for (int i = 0; i < 6; i++) {
    vec2 sp = worldPos.xz + stepDir * stepD;
    vec2 rel = (sp - uTerrainAnchor) / uWorldSize + 0.5;
    if (rel.x > 0.005 && rel.x < 0.995 && rel.y > 0.005 && rel.y < 0.995) {
      vec2 uv = (rel * (uHeightGrid - 1.0) + 0.5) / uHeightGrid;
      float h = texture2D(uHeightTex, uv).g * 640.0 - 16.0;
      float rayY = worldPos.y + stepD * slopeTan + 3.2;
      float diff = (h - rayY) / (stepD * 0.14 + 10.0);
      occ = max(occ, clamp(diff, 0.0, 1.0));
    }
    stepD *= 1.85;
  }
  return mix(1.0, 1.0 - occ * 0.68, distFade);
}
`;

export const AERIAL_HAZE_GLSL = /* glsl */ `
vec3 applyAerialPerspective(
  vec3 col,
  vec3 worldPos,
  vec3 camPos,
  vec3 sunDir,
  vec3 fogCol,
  vec3 horizonCol,
  vec3 sunCol,
  float fogDensity,
  float sunInScatter
) {
  vec3 viewVec = worldPos - camPos;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.001);
  // Exponential valley/marine mist density falloff with altitude
  float avgY = max(0.0, 0.5 * (camPos.y + worldPos.y));
  float heightFalloff = exp(-avgY / 720.0);
  float effDensity = fogDensity * mix(0.32, 1.12, heightFalloff);
  float fogFactor = clamp(1.0 - exp(-effDensity * effDensity * dist * dist), 0.0, 1.0);
  float sunAlign = max(dot(viewDir, sunDir), 0.0);
  float mieGlow = pow(sunAlign, 7.0) * sunInScatter * 0.22;
  float lowBias = 1.0 - smoothstep(-0.08, 0.35, viewDir.y);
  vec3 hazeCol = mix(fogCol, horizonCol, lowBias * 0.42) + sunCol * mieGlow;
  return mix(col, hazeCol, fogFactor);
}
`;

/** Builds a single camera-centered polar radial mesh (dense near center, coarse at horizon). */
export function createOceanRadialGeometry(maxRadius = 6600, angSegs = 72, radSegs = 84): THREE.BufferGeometry {
  const ringVerts = angSegs + 1;
  const vertCount = 1 + radSegs * ringVerts;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  normals[1] = 1;
  for (let r = 1; r <= radSegs; r++) {
    const t = r / radSegs;
    const rad = maxRadius * (0.04 * t + 0.96 * Math.pow(t, 3.2));
    for (let a = 0; a <= angSegs; a++) {
      const ang = (a / angSegs) * Math.PI * 2;
      const idx = 1 + (r - 1) * ringVerts + a;
      positions[idx * 3] = Math.cos(ang) * rad;
      positions[idx * 3 + 2] = Math.sin(ang) * rad;
      normals[idx * 3 + 1] = 1;
    }
  }
  // Winding ordered for +Y upward normals in right-handed XZ (cos, 0, sin)
  for (let a = 0; a < angSegs; a++) {
    indices.push(0, 1 + a + 1, 1 + a);
  }
  for (let r = 1; r < radSegs; r++) {
    const inner = 1 + (r - 1) * ringVerts;
    const outer = inner + ringVerts;
    for (let a = 0; a < angSegs; a++) {
      indices.push(inner + a, inner + a + 1, outer + a, inner + a + 1, outer + a + 1, outer + a);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  return geo;
}

export function createOceanShader(atmo: WorldAtmosphereUniforms): { material: THREE.ShaderMaterial } {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      ...atmo,
      uDeepColor: { value: new THREE.Color(0x072e4c) },
      uShallowColor: { value: new THREE.Color(0x115c80) },
      uSunGlitterScale: { value: 0.78 },
      uWaveScale: { value: 1.0 },
      uFoamScale: { value: 0.25 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWaveScale;
      uniform sampler2D uHeightTex;
      uniform vec2 uTerrainAnchor;
      uniform float uWorldSize;
      uniform float uHeightGrid;
      varying vec3 vWorldPos;
      ${TERRAIN_HEIGHT_GLSL}

      vec3 gerstnerOffset(vec2 p, vec2 dir, float freq, float amp, float speed, float t) {
        float phase = dot(p, dir) * freq + t * speed;
        float c = cos(phase);
        float s = sin(phase);
        return vec3(dir.x * c * amp * 0.45, s * amp, dir.y * c * amp * 0.45);
      }

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float depth = sampleDepthMeters(wp.xz);
        float dist = length(wp.xz - cameraPosition.xz);
        float swellFade = (1.0 - smoothstep(420.0, 1450.0, dist)) * smoothstep(0.5, 6.0, depth);
        float ampScale = clamp(uWaveScale, 0.35, 2.2) * swellFade;
        vec3 disp = vec3(0.0);
        if (ampScale > 0.01) {
          disp += gerstnerOffset(wp.xz, vec2(0.8211, 0.5708), 0.072, 0.52, 1.1, uTime);
          disp += gerstnerOffset(wp.xz, vec2(-0.6392, 0.7690), 0.145, 0.28, -1.42, uTime);
          disp += gerstnerOffset(wp.xz, vec2(0.3102, -0.9507), 0.34, 0.11, 2.05, uTime);
          disp += gerstnerOffset(wp.xz, vec2(-0.9207, -0.3903), 0.78, 0.05, -2.75, uTime);
          wp.xyz += disp * ampScale;
        }
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uSkyColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uSunGlitterScale;
      uniform float uWaveScale;
      uniform float uFoamScale;
      uniform float uSunInScatter;
      uniform sampler2D uHeightTex;
      uniform vec2 uTerrainAnchor;
      uniform float uWorldSize;
      uniform float uHeightGrid;
      uniform vec2 uCloudDrift;
      uniform float uCloudCoverage;
      uniform float uCloudShadowStrength;
      uniform float uRainIntensity;
      varying vec3 vWorldPos;

      ${SHADER_NOISE_GLSL}
      ${CLOUD_SHADOW_GLSL}
      ${TERRAIN_HEIGHT_GLSL}
      ${AERIAL_HAZE_GLSL}

      vec2 waveGrad(vec2 p, float t, float chop, float detailFade, float rain) {
        vec2 g = vec2(0.0);
        const vec2 d1 = vec2(0.8211, 0.5708);
        g += d1 * cos(dot(p, d1) * 0.072 + t * 1.1) * 0.044;
        const vec2 d2 = vec2(-0.6392, 0.7690);
        g += d2 * cos(dot(p, d2) * 0.145 - t * 1.42) * 0.034;
        const vec2 d3 = vec2(0.3102, -0.9507);
        g += d3 * cos(dot(p, d3) * 0.34 + t * 2.05) * 0.022;
        const vec2 d4 = vec2(-0.9207, -0.3903);
        g += d4 * cos(dot(p, d4) * 0.78 - t * 2.75) * 0.015;
        if (detailFade > 0.18) {
          float hiFade = smoothstep(0.18, 0.55, detailFade);
          const vec2 d5 = vec2(0.4789, 0.8779);
          g += d5 * cos(dot(p, d5) * 1.65 + t * 3.4) * (0.011 * hiFade);
          const vec2 d6 = vec2(-0.3609, -0.9326);
          g += d6 * cos(dot(p, d6) * 3.1 - t * 4.1) * (0.007 * hiFade);
          vec3 mic = shNoiseGrad(p * 0.55 + vec2(t * 0.45, -t * 0.32));
          g += mic.yz * (0.014 * hiFade);
          if (rain > 0.05) {
            vec2 rp = p * 0.42;
            vec2 cell = floor(rp);
            vec2 f = fract(rp) - 0.5;
            float phase = fract(shHash(cell) + t * 1.6);
            float rad = phase * 0.48;
            float d = length(f);
            float ring = sin((d - rad) * 38.0) * exp(-abs(d - rad) * 18.0) * (1.0 - phase);
            vec2 rDir = f / max(d, 0.02);
            g += rDir * (ring * 0.045 * rain * hiFade);
          }
        }
        return g * chop;
      }

      void main() {
        vec3 viewVec = cameraPosition - vWorldPos;
        float dist = length(viewVec);
        vec3 V = viewVec / max(dist, 0.001);

        float depth = sampleDepthMeters(vWorldPos.xz);
        float shallowMask = 1.0 - smoothstep(0.4, 9.5, depth);
        float shoreDamp = mix(1.0, 0.55, shallowMask);

        float detailFade = 1.0 / (1.0 + dist * 0.0008);
        vec2 grad = waveGrad(vWorldPos.xz, uTime, uWaveScale * shoreDamp, detailFade, uRainIntensity) * detailFade;
        vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));

        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = mix(0.032, 0.94, pow(1.0 - NdotV, 5.0));

        float cloudShadow = sampleCloudShadow(vWorldPos.xz, uSunDir, uCloudDrift, uCloudCoverage, uCloudShadowStrength);
        float mtnShadow = sampleTerrainSelfShadow(vec3(vWorldPos.x, 0.0, vWorldPos.z), uSunDir);
        float litMask = cloudShadow * mtnShadow;

        // Directional sky/horizon/sun/cloud azimuth reflection dome
        vec3 R = reflect(-V, N);
        float skyElev = smoothstep(0.0, 0.52, max(R.y, 0.0));
        float horizonBand = pow(1.0 - clamp(R.y, 0.0, 1.0), 4.0);
        float sunAz = max(dot(normalize(vec3(R.x, max(R.y, 0.02), R.z)), uSunDir), 0.0);
        vec3 skyRefl = mix(uHorizonColor, uSkyColor, skyElev);
        skyRefl += uSunColor * (pow(sunAz, 6.0) * uSunInScatter * 0.28 + horizonBand * 0.08 * uSunInScatter);
        // Subtle reflected high cloud wisps
        if (R.y > 0.04 && uCloudCoverage > 0.05) {
          vec2 cUv = R.xz / max(R.y, 0.08) * 0.35 - uCloudDrift * 1.4;
          float cMask = smoothstep(0.54, 0.8, shNoise(cUv) * 0.6 + shNoise(cUv * 2.2) * 0.4) * smoothstep(0.04, 0.24, R.y);
          skyRefl = mix(skyRefl, mix(uHorizonColor, uSunColor * 0.6 + vec3(0.45), 0.5), cMask * 0.28 * uCloudCoverage);
        }

        // Coastal turquoise lagoon + animated seabed caustics + wave subsurface scatter
        float sunWrap = max(dot(N, uSunDir) * 0.5 + 0.5, 0.0);
        float sss = pow(max(dot(V, normalize(-uSunDir + N * 0.38)), 0.0), 4.0) * 0.24 * uSunGlitterScale;
        vec3 lagoonCol = mix(uShallowColor, vec3(0.04, 0.42, 0.47), 0.54);
        if (depth < 5.5 && detailFade > 0.08) {
          vec2 cp = vWorldPos.xz * 0.22;
          float c1 = shNoise(cp + vec2(uTime * 0.28, -uTime * 0.19));
          float c2 = shNoise(cp * 1.45 - vec2(uTime * 0.22, uTime * 0.31));
          float caustic = pow(clamp(1.0 - abs(c1 - c2) * 2.2, 0.0, 1.0), 3.0);
          float cMask = (1.0 - smoothstep(0.4, 5.5, depth)) * litMask * detailFade;
          lagoonCol += vec3(0.14, 0.28, 0.26) * caustic * cMask * 0.55;
        }
        vec3 baseTone = mix(uDeepColor, lagoonCol, shallowMask * 0.86);
        vec3 waterBase = mix(baseTone, uShallowColor, 0.14 + 0.38 * sunWrap * litMask) + uShallowColor * sss * litMask;

        // Shoreline surf waves & frothy swash foam
        float surfLine = 0.0;
        float swashEdge = 0.0;
        if (depth < 3.4) {
          float surfNoise = shNoise(vWorldPos.xz * 0.14 + vec2(uTime * 0.18, -uTime * 0.12));
          float surfBand = sin(depth * 3.8 - uTime * 2.5 + surfNoise * 3.4);
          surfLine = smoothstep(0.45, 0.96, surfBand) * (1.0 - smoothstep(0.3, 3.2, depth));
          swashEdge = (1.0 - smoothstep(0.0, 0.65, depth)) * (0.45 + 0.55 * surfNoise);
        }

        // Open-water whitecaps on energetic crests
        float slopeSteep = length(grad) / max(0.001, detailFade);
        float whitecap = 0.0;
        if (uFoamScale > 0.01 && detailFade > 0.05 && slopeSteep > 0.045) {
          float capNoise = shNoise(vWorldPos.xz * 0.26 - vec2(uTime * 0.35, uTime * 0.22));
          whitecap = smoothstep(0.095, 0.165, slopeSteep + capNoise * 0.05) * uFoamScale * detailFade;
        }
        float foam = clamp(max(surfLine * 0.72 + swashEdge * 0.65, whitecap), 0.0, 0.92);
        vec3 foamColor = mix(uHorizonColor * 0.85, vec3(0.92, 0.96, 1.0), 0.78) * (0.55 + 0.45 * litMask);

        // Dual-lobe sun glitter path
        vec3 hSum = uSunDir + V;
        vec3 H = hSum / max(length(hSum), 1e-4);
        float NdotH = max(dot(N, H), 0.0);
        float specTight = min(pow(NdotH, 340.0) * 3.4, 2.3);
        float specBroad = pow(NdotH, 40.0) * 0.2;
        vec3 specular = uSunColor * (specTight + specBroad) * uSunGlitterScale * litMask * (1.0 - foam * 0.8);

        vec3 color = mix(waterBase, skyRefl, fresnel * (1.0 - foam * 0.75)) + specular;
        color = mix(color, foamColor, foam);
        color = applyAerialPerspective(
          color,
          vWorldPos,
          cameraPosition,
          uSunDir,
          uFogColor,
          uHorizonColor,
          uSunColor,
          uFogDensity,
          uSunInScatter
        );

        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { material };
}

export function enhanceTerrainMaterial(mat: THREE.MeshStandardMaterial, atmo: WorldAtmosphereUniforms): void {
  mat.customProgramCacheKey = () => 'terrain-pbr-v5';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, atmo);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTerrWorldPos;
varying vec3 vTerrWorldNormal;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vTerrWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vTerrWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform vec3 uHorizonColor;
uniform float uFogDensity;
uniform vec2 uCloudDrift;
uniform float uCloudCoverage;
uniform float uCloudShadowStrength;
uniform float uSunInScatter;
uniform float uTime;
uniform float uVolcanoPulse;
uniform float uWetness;
uniform sampler2D uHeightTex;
uniform vec2 uTerrainAnchor;
uniform float uWorldSize;
uniform float uHeightGrid;
varying vec3 vTerrWorldPos;
varying vec3 vTerrWorldNormal;
${SHADER_NOISE_GLSL}
${CLOUD_SHADOW_GLSL}
${TERRAIN_HEIGHT_GLSL}
${AERIAL_HAZE_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
vec3 tWorldNorm = normalize(vTerrWorldNormal);
float tSlope = 1.0 - clamp(tWorldNorm.y, 0.0, 1.0);
float tH = vTerrWorldPos.y;
float tViewDist = length(cameraPosition - vTerrWorldPos);
float tMacro = shNoise(vTerrWorldPos.xz * 0.018);
vec3 tGradMid = shNoiseGrad(vTerrWorldPos.xz * 0.085);
float tFineFade = 1.0 - smoothstep(550.0, 1050.0, tViewDist);
vec3 tGradFine = tFineFade > 0.01 ? shNoiseGrad(vTerrWorldPos.xz * 0.48) : vec3(0.5, 0.0, 0.0);
float tMid = tGradMid.x;
float tFine = mix(0.5, tGradFine.x, tFineFade);
float tPyreDist = length(vTerrWorldPos.xz - vec2(4800.0, 4800.0));
vec2 tA52Delta = max(vec2(0.0), abs(vTerrWorldPos.xz - vec2(-4745.0, 4400.0)) - vec2(235.0, 470.0)) / 220.0;
float tArea52Mask = 1.0 - smoothstep(0.35, 1.0, length(tA52Delta));
float tWetSand = 1.0 - smoothstep(0.0, 1.6, tH);
float tCliffMix = 0.0;
float tSnowMask = 0.0;
float tForestUnder = 0.0;

// Heightmap Laplacian cavity/ridge AO grounding valleys, gullies & sharp peaks
float tCell = uWorldSize / max(uHeightGrid - 1.0, 1.0);
float tH0 = sampleTerrainElev(vTerrWorldPos.xz);
float tHAvg = 0.25 * (
  sampleTerrainElev(vTerrWorldPos.xz + vec2(tCell, 0.0)) +
  sampleTerrainElev(vTerrWorldPos.xz - vec2(tCell, 0.0)) +
  sampleTerrainElev(vTerrWorldPos.xz + vec2(0.0, tCell)) +
  sampleTerrainElev(vTerrWorldPos.xz - vec2(0.0, tCell))
);
float tCavityAO = clamp(1.0 - (tHAvg - tH0) * 0.055, 0.72, 1.06);

if (tPyreDist < 950.0 && tH > 16.0) {
  vec3 basaltCol = vec3(0.042, 0.052, 0.072) * (0.85 + 0.3 * tMid);
  vec3 ashCol = vec3(0.11, 0.085, 0.075);
  vec3 pyreGreen = vec3(0.028, 0.092, 0.030);
  vec3 pyreBase = mix(pyreGreen, basaltCol, smoothstep(42.0, 108.0, tH));
  pyreBase = mix(pyreBase, ashCol, smoothstep(0.16, 0.36, tSlope) * 0.6);
  float pulseBoost = 1.0 + 1.35 * clamp(uVolcanoPulse, 0.0, 1.0);
  if (tPyreDist < 210.0 && tH < 285.0) {
    float lavaMask = 1.0 - smoothstep(148.0, 222.0, tH);
    float crustWeb = smoothstep(0.32, 0.72, shNoise(vTerrWorldPos.xz * 0.055 + vec2(uTime * 0.08, -uTime * 0.06)));
    vec3 lavaCol = mix(vec3(0.28, 0.04, 0.006), vec3(1.05, 0.28, 0.02), lavaMask * (0.45 + 0.55 * crustWeb));
    pyreBase = mix(pyreBase, lavaCol, 1.0 - smoothstep(185.0, 285.0, tH));
    totalEmissiveRadiance += vec3(2.4, 0.52, 0.07) * lavaMask * (0.4 + 0.6 * crustWeb) * pulseBoost;
  }
  if (tPyreDist >= 175.0 && tPyreDist < 620.0 && tH > 68.0) {
    float pyreAng = atan(vTerrWorldPos.z - 4800.0, vTerrWorldPos.x - 4800.0);
    float flowWarp = (tMacro - 0.5) * 0.65 + (tMid - 0.5) * 0.30;
    float chan = pow(max(0.0, sin((pyreAng + flowWarp) * 4.0 + 0.5)), 14.0);
    float flowWave = 0.58 + 0.42 * sin(tPyreDist * 0.065 - uTime * 1.6);
    float lavaRiver = chan * (1.0 - smoothstep(290.0, 385.0, tH)) * smoothstep(68.0, 145.0, tH) * flowWave;
    pyreBase = mix(pyreBase, vec3(0.95, 0.22, 0.02), clamp(lavaRiver * 0.85, 0.0, 1.0));
    totalEmissiveRadiance += vec3(1.75, 0.38, 0.03) * lavaRiver * (0.7 + 0.9 * uVolcanoPulse);
  }
  diffuseColor.rgb = pyreBase;
  tCliffMix = smoothstep(0.16, 0.42, tSlope) * 0.65;
} else {
  float hVar = tH + (tMacro - 0.5) * 26.0 + (tMid - 0.5) * 9.0;
  float couloir = (tH > 22.0 || hVar > 220.0) ? shNoise(vTerrWorldPos.xz * 0.044 + vec2(tMacro * 2.2, -tMid * 1.4)) : 0.5;
  float forestBand = smoothstep(26.0, 82.0, hVar) * (1.0 - smoothstep(195.0, 255.0, hVar));
  float canopyNoise = 0.5;
  float standDapple = 0.5;
  if (forestBand > 0.01 && tArea52Mask < 0.99) {
    canopyNoise = smoothstep(0.24, 0.78, shNoise(vTerrWorldPos.xz * 0.16 + vec2(tMacro * 1.8, tMid * 1.4)));
    standDapple = smoothstep(0.30, 0.74, shNoise(vTerrWorldPos.xz * 0.038));
    tForestUnder = forestBand * (1.0 - smoothstep(0.16, 0.36, tSlope)) * (1.0 - tArea52Mask);
  }
  vec3 sandCol = vec3(0.42, 0.35, 0.22);
  vec3 meadowWarm = vec3(0.068, 0.165, 0.042);
  vec3 meadowRich = vec3(0.036, 0.112, 0.028);
  vec3 meadowCol = mix(meadowRich, meadowWarm, smoothstep(0.28, 0.74, tMacro));
  // Richer forest needle floor so instanced conifers sit naturally grounded in shadow
  vec3 forestBase = mix(vec3(0.011, 0.038, 0.014), vec3(0.024, 0.072, 0.022), canopyNoise);
  vec3 forestCol = mix(forestBase, forestBase * 1.28 + vec3(0.006, 0.014, 0.003), standDapple * 0.45);
  vec3 alpineCol = mix(vec3(0.095, 0.105, 0.072), vec3(0.17, 0.168, 0.155), smoothstep(210.0, 290.0, hVar));
  vec3 snowCol = mix(vec3(0.76, 0.84, 0.93), vec3(0.89, 0.92, 0.97), smoothstep(0.35, 0.85, tWorldNorm.y));

  vec3 col = mix(sandCol, meadowCol, smoothstep(1.2, 5.2, tH + (tMid - 0.5) * 1.8));
  col = mix(col, forestCol, smoothstep(28.0, 84.0, hVar));
  col = mix(col, alpineCol, smoothstep(195.0, 255.0, hVar));

  // Triplanar-style vertical cliff stratification eliminating vertical UV stretch on steep peaks
  tCliffMix = smoothstep(0.14, 0.36, tSlope) * smoothstep(24.0, 82.0, tH);
  float triRock = tCliffMix > 0.02
    ? mix(
        shNoise(vec2(vTerrWorldPos.z * 0.095, tH * 0.16)),
        shNoise(vec2(vTerrWorldPos.x * 0.095, tH * 0.16)),
        abs(tWorldNorm.z) / max(abs(tWorldNorm.x) + abs(tWorldNorm.z), 0.001)
      )
    : 0.5;
  float strata = 0.70 + 0.36 * sin(tH * 0.24 + triRock * 4.8 + tMacro * 3.8);
  float ribShade = 0.74 + 0.34 * couloir;
  vec3 graniteDark = vec3(0.14, 0.148, 0.162);
  vec3 graniteWarm = vec3(0.245, 0.228, 0.205);
  vec3 rockLinear = mix(graniteDark, graniteWarm, smoothstep(0.28, 0.76, triRock * 0.6 + tMid * 0.4)) * strata * ribShade;
  col = mix(col, rockLinear, tCliffMix);

  float snowAlt = smoothstep(255.0, 320.0, hVar + (couloir - 0.5) * 24.0);
  float snowSlopeKeep = 1.0 - smoothstep(0.18, 0.40, tSlope);
  tSnowMask = snowAlt * snowSlopeKeep;
  col = mix(col, snowCol, tSnowMask);

  if (tArea52Mask > 0.001) {
    vec3 alkaliPlaya = mix(vec3(0.41, 0.35, 0.24), vec3(0.50, 0.43, 0.31), smoothstep(0.25, 0.78, tMacro));
    vec3 desertScrub = mix(vec3(0.37, 0.27, 0.17), vec3(0.33, 0.20, 0.12), smoothstep(20.0, 44.0, tH));
    vec3 desertCol = mix(alkaliPlaya, desertScrub, clamp(smoothstep(19.5, 29.0, tH) + smoothstep(0.05, 0.22, tSlope), 0.0, 1.0));
    desertCol = mix(desertCol, vec3(0.28, 0.18, 0.12) * strata, smoothstep(0.15, 0.38, tSlope) * 0.75);
    col = mix(col, desertCol, tArea52Mask);
    tCliffMix = mix(tCliffMix, smoothstep(0.16, 0.38, tSlope) * 0.7, tArea52Mask);
    tSnowMask *= (1.0 - tArea52Mask);
  }

  // Slight darkening in wet storm ground + forest understory floor
  float wetDark = mix(1.0, 0.76, uWetness * (1.0 - tSnowMask) * (1.0 - smoothstep(0.28, 0.48, tSlope)));
  col *= mix(1.0, 0.54, tWetSand) * wetDark * mix(1.0, 0.80, tForestUnder * 0.65);
  diffuseColor.rgb = col;
}
diffuseColor.rgb *= (0.84 + 0.32 * (0.48 * tMacro + 0.32 * tMid + 0.20 * tFine)) * tCavityAO;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.82, tCliffMix);
roughnessFactor = mix(roughnessFactor, 0.52, tSnowMask);
roughnessFactor = mix(roughnessFactor, 0.18, tWetSand);
roughnessFactor = mix(roughnessFactor, 0.36, uWetness * (1.0 - tSnowMask) * (1.0 - smoothstep(0.18, 0.42, tSlope)) * 0.65);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
float tNormFade = 1.0 / (1.0 + tViewDist * 0.0018);
vec2 tWorldGrad = (tGradMid.yz * 0.085 * 1.75 + tGradFine.yz * (0.48 * 0.56 * tFineFade)) * mix(0.35, 1.18, tCliffMix);
vec3 tPerturbWorld = normalize(vec3(tWorldNorm.x - tWorldGrad.x, tWorldNorm.y, tWorldNorm.z - tWorldGrad.y));
vec3 tPerturbView = normalize((viewMatrix * vec4(tPerturbWorld, 0.0)).xyz);
normal = normalize(mix(normal, tPerturbView, 0.74 * tNormFade));`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `float tCloudShadow = sampleCloudShadow(
  vTerrWorldPos.xz,
  uSunDir,
  uCloudDrift,
  uCloudCoverage,
  uCloudShadowStrength
);
float tMtnShadow = sampleTerrainSelfShadow(vTerrWorldPos, uSunDir);
float tShadowMul = tCloudShadow * tMtnShadow;
reflectedLight.directDiffuse *= tShadowMul;
reflectedLight.directSpecular *= tShadowMul;
// Subtle snow grazing micro-sparkle under direct sun
if (tSnowMask > 0.2 && tViewDist < 650.0) {
  float glz = shHash(floor(vTerrWorldPos.xz * 2.2));
  reflectedLight.directSpecular += uSunColor * smoothstep(0.96, 1.0, glz) * tSnowMask * tShadowMul * 0.28 * (1.0 - smoothstep(180.0, 650.0, tViewDist));
}
#include <lights_fragment_end>`,
      )
      .replace(
        '#include <fog_fragment>',
        `gl_FragColor.rgb = applyAerialPerspective(
  gl_FragColor.rgb,
  vTerrWorldPos,
  cameraPosition,
  uSunDir,
  uFogColor,
  uHorizonColor,
  uSunColor,
  uFogDensity,
  uSunInScatter
);`,
      );
  };
}

/** Upgrades instanced forest/rock materials with terrain-window fade, wind sway, translucency, cloud/mountain shadows & haze. */
export function enhanceScatterMaterial(
  mat: THREE.MeshLambertMaterial | THREE.MeshStandardMaterial,
  atmo: WorldAtmosphereUniforms,
  cacheKey: string,
  opts: { advanced: boolean; isFoliage?: boolean },
): void {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, atmo);
    const isFoliage = Boolean(opts.isFoliage);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec2 uTerrainAnchor;
uniform float uTime;
uniform vec2 uWindVec;
${opts.advanced ? 'varying vec3 vScWorldPos;\nvarying float vScLocalY;' : ''}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec2 scWorldXZ = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xz;
  float scEdge = max(abs(scWorldXZ.x - uTerrainAnchor.x), abs(scWorldXZ.y - uTerrainAnchor.y));
  transformed *= 1.0 - smoothstep(1960.0, 2140.0, scEdge);
  ${
    opts.advanced && isFoliage
      ? `float swayMask = clamp(transformed.y * 0.14, 0.0, 1.0);
  float swayPhase = uTime * 1.45 + dot(scWorldXZ, vec2(0.08, 0.06));
  float windLen = clamp(length(uWindVec), 0.8, 12.0);
  transformed.xz += normalize(uWindVec + vec2(0.001)) * (sin(swayPhase) * 0.11 + cos(swayPhase * 1.7) * 0.04) * swayMask * min(windLen * 0.25, 1.5);`
      : ''
  }
#endif`,
      );
    if (!opts.advanced) return;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
#ifdef USE_INSTANCING
  vScWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vScWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
vScLocalY = position.y;`,
    );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform vec3 uHorizonColor;
uniform float uFogDensity;
uniform vec2 uCloudDrift;
uniform float uCloudCoverage;
uniform float uCloudShadowStrength;
uniform float uSunInScatter;
uniform sampler2D uHeightTex;
uniform vec2 uTerrainAnchor;
uniform float uWorldSize;
uniform float uHeightGrid;
varying vec3 vScWorldPos;
varying float vScLocalY;
${SHADER_NOISE_GLSL}
${CLOUD_SHADOW_GLSL}
${TERRAIN_HEIGHT_GLSL}
${AERIAL_HAZE_GLSL}`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `float scCloud = sampleCloudShadow(vScWorldPos.xz, uSunDir, uCloudDrift, uCloudCoverage, uCloudShadowStrength);
float scMtn = sampleTerrainSelfShadow(vScWorldPos, uSunDir);
float scShadow = scCloud * scMtn;
reflectedLight.directDiffuse *= scShadow;
reflectedLight.directSpecular *= scShadow;
${
  isFoliage
    ? `vec3 scViewDir = normalize(vScWorldPos - cameraPosition);
float scBack = pow(clamp(dot(scViewDir, uSunDir), 0.0, 1.0), 3.0);
float scCanopyAO = mix(0.66, 1.06, smoothstep(0.0, 6.5, vScLocalY));
reflectedLight.directDiffuse *= scCanopyAO;
reflectedLight.indirectDiffuse *= mix(0.74, 1.02, smoothstep(0.0, 5.5, vScLocalY));
reflectedLight.directDiffuse += diffuseColor.rgb * uSunColor * (scBack * scShadow * 0.34);`
    : ''
}
#include <lights_fragment_end>`,
      )
      .replace(
        '#include <fog_fragment>',
        `gl_FragColor.rgb = applyAerialPerspective(
  gl_FragColor.rgb,
  vScWorldPos,
  cameraPosition,
  uSunDir,
  uFogColor,
  uHorizonColor,
  uSunColor,
  uFogDensity,
  uSunInScatter
);`,
      );
  };
}

/** Patches opaque world StandardMaterials with unified Advanced aerial haze and optional storm puddle wetness. */
export function applyWorldMaterialPatch(
  mat: THREE.MeshStandardMaterial,
  atmo: WorldAtmosphereUniforms,
  cacheKey: string,
  wet = false,
): void {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, atmo);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vAdvWorldPos;`)
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vec4 advWp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  advWp = instanceMatrix * advWp;
#endif
vAdvWorldPos = (modelMatrix * advWp).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform vec3 uHorizonColor;
uniform float uFogDensity;
uniform float uSunInScatter;
uniform float uAdvEnabled;
${wet ? 'uniform float uWetness;\nuniform float uRainIntensity;\nuniform float uTime;' : ''}
varying vec3 vAdvWorldPos;
${SHADER_NOISE_GLSL}
${AERIAL_HAZE_GLSL}`,
      )
      .replace(
        '#include <fog_fragment>',
        `if (uAdvEnabled > 0.5) {
  gl_FragColor.rgb = applyAerialPerspective(
    gl_FragColor.rgb,
    vAdvWorldPos,
    cameraPosition,
    uSunDir,
    uFogColor,
    uHorizonColor,
    uSunColor,
    uFogDensity,
    uSunInScatter
  );
} else {
  #include <fog_fragment>
}`,
      );
    if (wet) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
float wPuddle = 0.0;
if (uAdvEnabled > 0.5 && uWetness > 0.01) {
  float wn = shNoise(vAdvWorldPos.xz * 0.045) * 0.62 + shNoise(vAdvWorldPos.xz * 0.14 + vec2(3.1, -1.7)) * 0.38;
  wPuddle = smoothstep(0.68 - uWetness * 0.32, 0.84 - uWetness * 0.28, wn) * uWetness;
  diffuseColor.rgb *= mix(1.0, 0.58, uWetness * 0.65 + wPuddle * 0.35);
}`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
if (uAdvEnabled > 0.5 && uWetness > 0.01) {
  roughnessFactor = mix(roughnessFactor, 0.36, uWetness * 0.7);
  roughnessFactor = mix(roughnessFactor, 0.06, wPuddle);
}`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
if (uAdvEnabled > 0.5 && uRainIntensity > 0.05 && wPuddle > 0.15) {
  vec2 wpR = vAdvWorldPos.xz * 0.75;
  vec2 rc = floor(wpR);
  vec2 rf = fract(wpR) - 0.5;
  float rph = fract(shHash(rc) + uTime * 2.1);
  float rd = length(rf);
  float rr = sin((rd - rph * 0.45) * 42.0) * exp(-abs(rd - rph * 0.45) * 18.0) * (1.0 - rph);
  vec2 rg = (rf / max(rd, 0.02)) * rr * 0.06 * uRainIntensity * wPuddle;
  normal = normalize(normal + vec3(rg.x, 0.0, rg.y));
}`,
        );
    }
  };
}

export function createCumulusCloudMaterial(
  cloudPuff: THREE.Texture,
  atmo: WorldAtmosphereUniforms,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: cloudPuff },
      uTime: atmo.uTime,
      uSunDir: atmo.uSunDir,
      uSunColor: atmo.uSunColor,
      uFogColor: atmo.uFogColor,
      uHorizonColor: atmo.uHorizonColor,
      uFogDensity: atmo.uFogDensity,
      uSunInScatter: atmo.uSunInScatter,
      uLightningFlash: atmo.uLightningFlash,
      uCloudTop: { value: new THREE.Color(0xf8fafc) },
      uCloudMid: { value: new THREE.Color(0xd8e6f3) },
      uCloudBase: { value: new THREE.Color(0x9cb4cc) },
      uOpacity: { value: 0.74 },
      uSimple: { value: 1 },
      uDepthTex: { value: FALLBACK_DEPTH_TEX },
      uInvRes: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
      uNear: { value: 0.85 },
      uFar: { value: 6200 },
      uSoftDepthEnabled: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec2 aPuffData;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vRight;
      varying vec3 vUp;
      varying vec3 vToCam;
      varying float vLayer;
      varying float vViewDist;
      varying float vViewZ;
      void main() {
        vUv = uv;
        vLayer = aPuffData.y;
        #ifdef USE_INSTANCING
          vec4 wpCenter = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float sx = length((modelMatrix * instanceMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
          float sy = length((modelMatrix * instanceMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
        #else
          vec4 wpCenter = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float sx = 1.0;
          float sy = 1.0;
        #endif
        vec3 toCam = cameraPosition - wpCenter.xyz;
        float dist = length(toCam);
        vec3 viewDir = toCam / max(dist, 0.001);
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        float ca = cos(aPuffData.x);
        float sa = sin(aPuffData.x);
        vec2 rot = vec2(position.x * ca - position.y * sa, position.x * sa + position.y * ca);
        vec3 worldPos = wpCenter.xyz + right * (rot.x * sx) + up * (rot.y * sy);
        vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
        vWorldPos = worldPos;
        vRight = right;
        vUp = up;
        vToCam = viewDir;
        vViewDist = dist;
        vViewZ = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform sampler2D uDepthTex;
      uniform vec2 uInvRes;
      uniform float uNear;
      uniform float uFar;
      uniform float uSoftDepthEnabled;
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uCloudTop;
      uniform vec3 uCloudMid;
      uniform vec3 uCloudBase;
      uniform vec3 uFogColor;
      uniform vec3 uHorizonColor;
      uniform float uFogDensity;
      uniform float uSunInScatter;
      uniform float uLightningFlash;
      uniform float uOpacity;
      uniform float uSimple;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vRight;
      varying vec3 vUp;
      varying vec3 vToCam;
      varying float vLayer;
      varying float vViewDist;
      varying float vViewZ;

      ${SHADER_NOISE_GLSL}
      ${DEPTH_SOFT_GLSL}
      ${AERIAL_HAZE_GLSL}

      void main() {
        vec4 tex = texture2D(uMap, vUv);
        float flyFade = smoothstep(14.0, 72.0, vViewDist);
        float alpha = tex.a * uOpacity * flyFade;
        if (alpha < 0.015) discard;

        if (uSimple < 0.5 && uSoftDepthEnabled > 0.5) {
          float sceneRaw = texture2D(uDepthTex, gl_FragCoord.xy * uInvRes).r;
          float sceneZ = sceneRaw >= 0.9999 ? 1e6 : linearizeDepth(sceneRaw, uNear, uFar);
          float depthFade = clamp((sceneZ - vViewZ) / 28.0, 0.0, 1.0);
          alpha *= depthFade;
          if (alpha < 0.012) discard;
        }

        vec2 p = vUv * 2.0 - 1.0;
        float zDome = sqrt(max(0.05, 1.0 - clamp(dot(p, p), 0.0, 1.0) * 0.72));
        vec3 puffNormal = normalize(vRight * p.x + vUp * (p.y + (vLayer - 0.35) * 0.45) + vToCam * zDome);

        if (uSimple < 0.5) {
          // FBM billow erosion & normal relief for crisp close-up cumulus edges
          vec2 np = vUv * 4.4 + vWorldPos.xz * 0.008 + vec2(uTime * 0.014, -uTime * 0.009);
          vec3 g1 = shNoiseGrad(np);
          float g2 = shNoise(np * 2.35 + vec2(3.7, -1.9));
          float billow = g1.x * 0.65 + g2 * 0.35;
          float erode = smoothstep(0.18, 0.62, tex.a + (billow - 0.5) * 0.58);
          alpha *= mix(0.62, 1.24, erode);
          if (alpha < 0.012) discard;
          puffNormal = normalize(puffNormal + (vRight * g1.y + vUp * g1.z) * 0.32);

          // Beer-Powder multi-scattering approximation + crisp sunlit tops & shadowed bases
          float sunDot = dot(puffNormal, uSunDir);
          float optical = clamp(tex.a * 1.45 + (1.0 - vLayer) * 0.58, 0.0, 2.0);
          float beer = exp(-optical * 1.3);
          float powder = 1.0 - exp(-optical * 2.6);
          float scatter = clamp(mix(beer, beer * powder * 2.35, 0.55) + max(sunDot, 0.0) * 0.48, 0.0, 1.0);
          float heightShade = clamp(vLayer * 0.56 + (vUv.y - 0.5) * 0.34 + scatter * 0.54, 0.0, 1.0);
          vec3 cloudCol = mix(uCloudBase, uCloudMid, smoothstep(0.08, 0.52, heightShade));
          cloudCol = mix(cloudCol, uCloudTop * 1.08, smoothstep(0.48, 0.88, heightShade));

          float forwardDot = max(dot(-vToCam, uSunDir), 0.0);
          float silver = pow(forwardDot, 7.0) * (1.0 - tex.a * 0.62) * 1.05 * uSunInScatter;
          cloudCol += uSunColor * silver;
          cloudCol += vec3(0.62, 0.78, 1.0) * (uLightningFlash * 0.85 * (1.0 - vLayer * 0.5));
          cloudCol = applyAerialPerspective(
            cloudCol,
            vWorldPos,
            cameraPosition,
            uSunDir,
            uFogColor,
            uHorizonColor,
            uSunColor,
            uFogDensity * 0.82,
            uSunInScatter
          );
          gl_FragColor = vec4(cloudCol, clamp(alpha, 0.0, 0.96));
        } else {
          float sunWrap = clamp(dot(puffNormal, uSunDir) * 0.52 + 0.54, 0.0, 1.0);
          float heightShade = clamp(vLayer * 0.65 + (vUv.y - 0.5) * 0.35 + sunWrap * 0.45, 0.0, 1.0);
          vec3 cloudCol = mix(uCloudBase, uCloudMid, smoothstep(0.05, 0.55, heightShade));
          cloudCol = mix(cloudCol, uCloudTop, smoothstep(0.52, 0.95, heightShade));
          float simpleFog = clamp(1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist), 0.0, 1.0);
          cloudCol = mix(cloudCol, uFogColor, simpleFog * 0.85);
          gl_FragColor = vec4(cloudCol, alpha);
        }
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

const FRESNEL_VIEW_VERT_GLSL = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewPos;
void main() {
  vUv = uv;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mvPos.xyz;
  vNormalView = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mvPos;
}
`;

export function createAfterburnerMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPower: { value: 1 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: FRESNEL_VIEW_VERT_GLSL,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uPower;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 V = normalize(vViewPos);
        float rim = clamp(abs(dot(normalize(vNormalView), V)), 0.0, 1.0);
        float radial = pow(rim, 1.15);
        float axial = smoothstep(0.0, 0.08, vUv.y) * pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.35);
        float diamonds = 0.55 + 0.45 * sin(vUv.y * 24.0 - uTime * 36.0);
        float flicker = 0.9 + 0.1 * sin(uTime * 88.0 + vUv.x * 12.56);
        float coreMask = (1.0 - smoothstep(0.08, 0.55, vUv.y)) * pow(rim, 2.2);
        vec3 outerCol = vec3(5.8, 2.1, 0.35);
        vec3 innerCol = vec3(4.8, 6.8, 9.2);
        vec3 col = mix(outerCol, innerCol, coreMask * (0.65 + 0.35 * diamonds));
        float alpha = axial * radial * (0.45 + 0.55 * diamonds) * flicker * clamp(0.4 + 0.6 * uPower, 0.0, 1.0);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

export function createLandingBeamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uIntensity: { value: 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: FRESNEL_VIEW_VERT_GLSL,
    fragmentShader: /* glsl */ `
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 V = normalize(vViewPos);
        float edge = pow(clamp(abs(dot(normalize(vNormalView), V)), 0.0, 1.0), 1.55);
        float axial = smoothstep(0.0, 0.85, vUv.y) * (1.0 - smoothstep(0.93, 1.0, vUv.y));
        float alpha = edge * axial * uIntensity;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(vec3(1.0, 0.905, 0.672) * (1.2 + uIntensity * 1.4), alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

export function createWingtipVaporMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0 } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: FRESNEL_VIEW_VERT_GLSL,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 V = normalize(vViewPos);
        float rim = pow(clamp(abs(dot(normalize(vNormalView), V)), 0.0, 1.0), 1.15);
        float axial = smoothstep(0.0, 0.55, vUv.y) * (1.0 - smoothstep(0.88, 1.0, vUv.y));
        float alpha = uOpacity * rim * axial;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(0.95, 0.97, 1.0, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Refines Preetham Sky clouds into wispy high-altitude cirrus and bounds radiance for AgX/bloom. */
export function applyBoundedSkyRadiance(sky: { material: THREE.ShaderMaterial }): void {
  sky.material.fragmentShader = sky.material.fragmentShader
    .replace(
      'float elevation = mix( 1.0, 0.1, cloudElevation );\n\t\t\t\tvec2 cloudUV = direction.xz / ( direction.y * elevation );\n\t\t\t\tcloudUV *= cloudScale;\n\t\t\t\tcloudUV += time * cloudSpeed;\n\n\t\t\t\t// Cloud density field\n\t\t\t\tfloat evolve = time * cloudSpeed * 300.0;\n\t\t\t\tfloat cloudNoise = clamp( fbm( cloudUV * 1000.0, evolve ) * 0.7 + 0.5, 0.0, 1.0 );\n\n\t\t\t\t// Large-scale coverage variation: clear gaps next to dense banks\n\t\t\t\tfloat region = noise( cloudUV * 300.0 ) * 0.37 + 0.5;\n\t\t\t\tfloat cov = clamp( cloudCoverage + ( region - 0.5 ) * 0.6, 0.0, 1.0 );\n\n\t\t\t\t// Carve clouds where noise rises above the coverage level\n\t\t\t\tfloat threshold = 1.0 - cov;\n\t\t\t\tfloat cloudMask = smoothstep( threshold, threshold + 0.3, cloudNoise );',
      `// Anisotropic high-altitude wispy cirrus layer complementing 3D fly-through cumulus
				float elevation = mix( 0.75, 0.24, cloudElevation );
				vec2 cloudUV = direction.xz / ( max( direction.y, 0.035 ) * elevation );
				cloudUV *= cloudScale * 0.72;
				cloudUV += time * cloudSpeed * vec2( 1.4, 0.45 );
				vec2 cirrusStretch = vec2( cloudUV.x * 1.15, cloudUV.y * 2.95 ) * 900.0;
				vec2 warp = vec2( noise( cirrusStretch * 0.35 ), noise( cirrusStretch * 0.35 + vec2( 7.3, 2.1 ) ) ) * 0.85;
				float evolve = time * cloudSpeed * 180.0;
				float cloudNoise = clamp( fbm( cirrusStretch + warp, evolve ) * 0.62 + 0.48, 0.0, 1.0 );
				float region = noise( cloudUV * 260.0 ) * 0.45 + 0.5;
				float cov = clamp( cloudCoverage * 0.68 + ( region - 0.5 ) * 0.42, 0.0, 0.82 );
				float threshold = 1.0 - cov;
				float cloudMask = smoothstep( threshold, threshold + 0.34, cloudNoise ) * smoothstep( 0.02, 0.14, direction.y );`,
    )
    .replace(
      'gl_FragColor = vec4( texColor, 1.0 );',
      `
      float sunMask = clamp(sundisc, 0.0, 1.0);
      float skyLum = max(texColor.r, max(texColor.g, texColor.b));
      float shoulderStart = mix(0.88, 1.55, sunMask);
      float capLimit = mix(1.45, 2.55, sunMask);
      if (skyLum > shoulderStart) {
        float ex = skyLum - shoulderStart;
        float span = capLimit - shoulderStart;
        float mapped = shoulderStart + (span * ex) / (span + ex);
        texColor *= mapped / max(skyLum, 0.0001);
      }
      gl_FragColor = vec4( texColor, 1.0 );
    `,
    );
  sky.material.needsUpdate = true;
}

export function createMountainWaterMaterial(atmo: WorldAtmosphereUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: atmo.uTime,
      uSunDir: atmo.uSunDir,
      uSunColor: atmo.uSunColor,
      uSkyColor: atmo.uSkyColor,
      uHorizonColor: atmo.uHorizonColor,
      uFogColor: atmo.uFogColor,
      uFogDensity: atmo.uFogDensity,
      uSunInScatter: atmo.uSunInScatter,
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aFlowSlope;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vSlope;
      void main() {
        vUv = uv;
        vSlope = aFlowSlope;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uSunInScatter;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vSlope;

      ${SHADER_NOISE_GLSL}
      ${AERIAL_HAZE_GLSL}

      void main() {
        vec3 viewVec = cameraPosition - vWorldPos;
        float viewLen = length(viewVec);
        vec3 V = viewVec / max(viewLen, 0.001);
        vec3 N = normalize(vWorldNormal);
        float flowSpeed = mix(0.25, 3.6, vSlope);
        vec2 flowUv = vec2(vUv.x * 2.4, vUv.y * 0.14 - uTime * flowSpeed);
        vec3 n1 = shNoiseGrad(flowUv * 4.5 + vWorldPos.xz * 0.06);
        vec3 n2 = shNoiseGrad(flowUv * 11.0 - vec2(0.0, uTime * flowSpeed * 1.4));

        vec3 pertN = normalize(N + vec3(n1.y + n2.y * 0.5, 0.0, n1.z + n2.z * 0.5) * mix(0.09, 0.24, vSlope));
        float fresnel = mix(0.08, 0.88, pow(clamp(1.0 - max(dot(pertN, V), 0.0), 0.0, 1.0), 4.0));

        vec3 R = reflect(-V, pertN);
        vec3 skyRefl = mix(uHorizonColor, uSkyColor, smoothstep(0.0, 0.6, max(R.y, 0.0)));

        vec3 glacialDeep = vec3(0.028, 0.22, 0.27);
        vec3 glacialShallow = vec3(0.075, 0.42, 0.45);
        float bankEdge = 1.0 - smoothstep(0.18, 0.5, abs(vUv.x - 0.5));
        vec3 baseWater = mix(glacialDeep, glacialShallow, 0.42 + 0.35 * n1.x + bankEdge * 0.25);

        float whitewaterNoise = shNoise(vec2(vUv.x * 8.0, vUv.y * 0.32 - uTime * (1.2 + vSlope * 4.2)));
        float rapids = smoothstep(0.15, 0.55, vSlope) * smoothstep(0.44, 0.80, whitewaterNoise + n2.x * 0.32);
        float cascade = smoothstep(0.58, 0.85, vSlope) * (0.68 + 0.32 * whitewaterNoise);
        float bankFoam = smoothstep(0.40, 0.50, abs(vUv.x - 0.5)) * smoothstep(0.08, 0.4, vSlope) * 0.55;
        float foam = clamp(max(max(rapids, cascade), bankFoam), 0.0, 0.94);

        vec3 halfVec = uSunDir + V;
        float halfLen = length(halfVec);
        vec3 H = halfLen > 0.001 ? halfVec / halfLen : pertN;
        float spec = min(pow(clamp(dot(pertN, H), 0.0, 1.0), 180.0) * 1.8, 1.5);
        vec3 waterCol = mix(baseWater, skyRefl, fresnel * 0.68) + uSunColor * spec * (1.0 - foam);
        vec3 foamCol = mix(uHorizonColor * 0.88, vec3(0.92, 0.96, 1.0), 0.82);
        vec3 col = mix(waterCol, foamCol, foam);

        col = applyAerialPerspective(
          col,
          vWorldPos,
          cameraPosition,
          uSunDir,
          uFogColor,
          uHorizonColor,
          uSunColor,
          uFogDensity,
          uSunInScatter
        );

        gl_FragColor = vec4(col, mix(0.86, 0.96, foam));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

const FULLSCREEN_VERT_GLSL = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Half-res fused depth-only SSAO (R) and depth-occluded crepuscular sun shafts (G). */
export function createDepthFxShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDepth: { value: FALLBACK_DEPTH_TEX },
      uNear: { value: 0.85 },
      uFar: { value: 6200 },
      uTanHalfFov: { value: Math.tan((65 * Math.PI) / 360) },
      uAspect: { value: 16 / 9 },
      uSunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
      uSunShaftStrength: { value: 0 },
    },
    depthWrite: false,
    depthTest: false,
    vertexShader: FULLSCREEN_VERT_GLSL,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDepth;
      uniform float uNear;
      uniform float uFar;
      uniform float uTanHalfFov;
      uniform float uAspect;
      uniform vec2 uSunScreenPos;
      uniform float uSunShaftStrength;
      varying vec2 vUv;

      ${DEPTH_SOFT_GLSL}

      vec3 viewPosFromUv(vec2 uv, float linearZ) {
        vec2 ndc = uv * 2.0 - 1.0;
        return vec3(ndc.x * uAspect * uTanHalfFov * linearZ, ndc.y * uTanHalfFov * linearZ, -linearZ);
      }

      void main() {
        float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        float rawDepth = texture2D(tDepth, vUv).r;
        float ao = 1.0;
        if (rawDepth < 0.9995) {
          float centerZ = linearizeDepth(rawDepth, uNear, uFar);
          float distFade = 1.0 - smoothstep(45.0, 210.0, centerZ);
          if (distFade > 0.01) {
            vec3 P = viewPosFromUv(vUv, centerZ);
            vec3 N = normalize(cross(dFdx(P), dFdy(P)));
            float radiusM = clamp(centerZ * 0.042, 0.45, 5.2);
            float projScale = radiusM / max(centerZ * uTanHalfFov * 2.0, 0.1);
            float occ = 0.0;
            float baseAng = ign * 6.2831853;
            for (int i = 0; i < 8; i++) {
              float fi = float(i) + 0.5;
              float r = sqrt(fi / 8.0) * projScale;
              float ang = baseAng + fi * 2.3999632;
              vec2 suv = vUv + vec2(cos(ang) / uAspect, sin(ang)) * r;
              if (suv.x > 0.002 && suv.x < 0.998 && suv.y > 0.002 && suv.y < 0.998) {
                float sRaw = texture2D(tDepth, suv).r;
                if (sRaw < 0.9995) {
                  float sZ = linearizeDepth(sRaw, uNear, uFar);
                  vec3 d = viewPosFromUv(suv, sZ) - P;
                  float dl = length(d);
                  float rangeCheck = 1.0 - smoothstep(radiusM * 0.5, radiusM * 2.2, dl);
                  float nd = max(0.0, dot(N, d / max(dl, 1e-4)) - 0.12);
                  occ += nd * rangeCheck;
                }
              }
            }
            ao = clamp(1.0 - (occ / 8.0) * 1.65 * distFade, 0.35, 1.0);
          }
        }

        // 16-tap depth-occluded radial sun shafts (mountains, wings, cockpit frames block rays)
        float shaft = 0.0;
        if (uSunShaftStrength > 0.002) {
          vec2 delta = (uSunScreenPos - vUv) * (0.85 / 16.0);
          vec2 suv = vUv + delta * ign;
          float weight = 1.0;
          float acc = 0.0;
          for (int i = 0; i < 16; i++) {
            if (suv.x >= 0.0 && suv.x <= 1.0 && suv.y >= 0.0 && suv.y <= 1.0) {
              float sRaw = texture2D(tDepth, suv).r;
              float skyOpen = step(0.9996, sRaw);
              acc += skyOpen * weight;
            }
            suv += delta;
            weight *= 0.94;
          }
          float sunDist = length((vUv - uSunScreenPos) * vec2(uAspect, 1.0));
          float radialFall = exp(-sunDist * 1.85);
          shaft = clamp((acc / 11.5) * radialFall * uSunShaftStrength, 0.0, 1.0);
        }

        gl_FragColor = vec4(ao, shaft, 1.0, 1.0);
      }
    `,
  });
}

/** 1-pass 9-tap depth-bilateral blur keeping SSAO and sun shaft silhouettes sharp. */
export function createDepthFxBlurMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDepthFx: { value: null },
      tDepth: { value: FALLBACK_DEPTH_TEX },
      uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
      uNear: { value: 0.85 },
      uFar: { value: 6200 },
    },
    depthWrite: false,
    depthTest: false,
    vertexShader: FULLSCREEN_VERT_GLSL,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDepthFx;
      uniform sampler2D tDepth;
      uniform vec2 uTexelSize;
      uniform float uNear;
      uniform float uFar;
      varying vec2 vUv;
      ${DEPTH_SOFT_GLSL}

      void main() {
        float cZ = linearizeDepth(texture2D(tDepth, vUv).r, uNear, uFar);
        vec2 sum = texture2D(tDepthFx, vUv).rg * 0.24;
        float wSum = 0.24;
        float tol = max(cZ * 0.08, 0.8);
        vec2 offsets[8];
        offsets[0] = vec2(1.5, 0.0);
        offsets[1] = vec2(-1.5, 0.0);
        offsets[2] = vec2(0.0, 1.5);
        offsets[3] = vec2(0.0, -1.5);
        offsets[4] = vec2(2.0, 2.0);
        offsets[5] = vec2(-2.0, 2.0);
        offsets[6] = vec2(2.0, -2.0);
        offsets[7] = vec2(-2.0, -2.0);
        for (int i = 0; i < 8; i++) {
          vec2 uv = vUv + offsets[i] * uTexelSize;
          float sZ = linearizeDepth(texture2D(tDepth, uv).r, uNear, uFar);
          float w = (i < 4 ? 0.12 : 0.07) * exp(-abs(sZ - cZ) / tol);
          sum += texture2D(tDepthFx, uv).rg * w;
          wSum += w;
        }
        gl_FragColor = vec4(sum / max(wSum, 1e-4), 1.0, 1.0);
      }
    `,
  });
}

/** Composites SSAO onto opaque linear HDR scene pixels while skipping sky and bright emissives. */
export function createSceneAoCompositeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tColor: { value: null },
      tDepth: { value: FALLBACK_DEPTH_TEX },
      tDepthFx: { value: null },
    },
    depthWrite: false,
    depthTest: false,
    vertexShader: FULLSCREEN_VERT_GLSL,
    fragmentShader: /* glsl */ `
      uniform sampler2D tColor;
      uniform sampler2D tDepth;
      uniform sampler2D tDepthFx;
      varying vec2 vUv;
      void main() {
        vec4 base = texture2D(tColor, vUv);
        float rawD = texture2D(tDepth, vUv).r;
        if (rawD < 0.9995) {
          float ao = texture2D(tDepthFx, vUv).r;
          float lum = max(base.r, max(base.g, base.b));
          float emissiveProtect = smoothstep(0.95, 2.2, lum);
          base.rgb *= mix(ao, 1.0, emissiveProtect);
        }
        gl_FragColor = base;
      }
    `,
  });
}

/** Final output pass: afterburner heat shimmer, occluded god rays/corona, AgX tone map, aviation grading & dithering. */
export function createAtmosphericPostMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      tDepth: { value: FALLBACK_DEPTH_TEX },
      tDepthFx: { value: null },
      uSunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
      uSunColor: { value: new THREE.Color(0xfff5e4) },
      uSunGlare: { value: 0 },
      uAspect: { value: 16 / 9 },
      uVignette: { value: 0.14 },
      uTime: { value: 0 },
      uHeatStart: { value: new THREE.Vector2(0.5, 0.5) },
      uHeatEnd: { value: new THREE.Vector2(0.5, 0.5) },
      uHeatRadius: { value: 0.03 },
      uHeatDepth: { value: 0.5 },
      uHeatStrength: { value: 0 },
    },
    depthWrite: false,
    depthTest: false,
    vertexShader: FULLSCREEN_VERT_GLSL,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform sampler2D tDepth;
      uniform sampler2D tDepthFx;
      uniform vec2 uSunScreenPos;
      uniform vec3 uSunColor;
      uniform float uSunGlare;
      uniform float uAspect;
      uniform float uVignette;
      uniform float uTime;
      uniform vec2 uHeatStart;
      uniform vec2 uHeatEnd;
      uniform float uHeatRadius;
      uniform float uHeatDepth;
      uniform float uHeatStrength;
      varying vec2 vUv;

      ${SHADER_NOISE_GLSL}

      void main() {
        vec2 sampleUv = vUv;
        if (uHeatStrength > 0.01) {
          vec2 asp = vec2(uAspect, 1.0);
          vec2 pa = (vUv - uHeatStart) * asp;
          vec2 ba = (uHeatEnd - uHeatStart) * asp;
          float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
          float distSeg = length(pa - ba * h);
          float radAtH = uHeatRadius * mix(0.65, 1.85, h);
          float plumeMask = (1.0 - smoothstep(0.0, radAtH, distSeg)) * smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.75, 1.0, h));
          if (plumeMask > 0.01) {
            float rawD = texture2D(tDepth, vUv).r;
            if (rawD >= uHeatDepth - 0.025) {
              vec2 nUv = vUv * vec2(26.0, 18.0) - normalize(ba + vec2(1e-4)) * (uTime * 16.0);
              float n1 = shNoise(nUv) - 0.5;
              float n2 = shNoise(nUv * 1.9 + vec2(4.2, -3.1)) - 0.5;
              vec2 wobble = vec2(n1, n2) * (0.0055 * plumeMask * uHeatStrength);
              sampleUv = clamp(vUv + wobble, vec2(0.001), vec2(0.999));
            }
          }
        }

        vec4 base = texture2D(tDiffuse, sampleUv);
        if (uSunGlare > 0.001) {
          float shafts = texture2D(tDepthFx, vUv).g;
          float sunVis = 0.25 * (
            step(0.9996, texture2D(tDepth, clamp(uSunScreenPos + vec2(0.006, 0.0), 0.0, 1.0)).r) +
            step(0.9996, texture2D(tDepth, clamp(uSunScreenPos - vec2(0.006, 0.0), 0.0, 1.0)).r) +
            step(0.9996, texture2D(tDepth, clamp(uSunScreenPos + vec2(0.0, 0.008), 0.0, 1.0)).r) +
            step(0.9996, texture2D(tDepth, clamp(uSunScreenPos - vec2(0.0, 0.008), 0.0, 1.0)).r)
          );
          vec2 d = (vUv - uSunScreenPos) * vec2(uAspect, 1.0);
          float r = length(d);
          float halo = (exp(-r * 10.5) * 0.14 + exp(-r * 28.0) * 0.26) * sunVis;
          float streak = exp(-abs(d.y) * 44.0) * exp(-abs(d.x) * 8.0) * 0.07 * sunVis;
          base.rgb += uSunColor * (halo + streak + shafts * 0.42) * uSunGlare;
        }

        vec2 vc = vUv - 0.5;
        base.rgb *= clamp(1.0 - dot(vc, vc) * uVignette, 0.78, 1.0);

        gl_FragColor = base;
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        // Subtle crisp aviation contrast curve + triangular 8-bit anti-banding dithering
        gl_FragColor.rgb = mix(
          gl_FragColor.rgb,
          gl_FragColor.rgb * gl_FragColor.rgb * (3.0 - 2.0 * gl_FragColor.rgb),
          0.14
        );
        float dither = (shHash(gl_FragCoord.xy) + shHash(gl_FragCoord.xy + 19.19) - 1.0) * (1.0 / 255.0);
        gl_FragColor.rgb = clamp(gl_FragColor.rgb + dither, 0.0, 1.0);
      }
    `,
  });
}

interface NightSkyExtras {
  group: THREE.Group;
  setMode(mode: 'day' | 'sunset' | 'night', moonDir: THREE.Vector3, dayStarOpacity?: number): void;
  step(dt: number, showMeteors: boolean): void;
  dispose(): void;
}

export function createNightSkyExtras(glowTexture: THREE.Texture): NightSkyExtras {
  const group = new THREE.Group();

  const starCount = 1600;
  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);
  const seeds = new Float32Array(starCount * 2);
  const rand = createRng(7719);

  for (let i = 0; i < starCount; i++) {
    const theta = rand() * Math.PI * 2;
    const u = 0.04 + rand() * 0.96;
    const rXZ = Math.sqrt(1 - u * u);
    const radius = 4000;
    positions[i * 3] = Math.cos(theta) * rXZ * radius;
    positions[i * 3 + 1] = u * radius;
    positions[i * 3 + 2] = Math.sin(theta) * rXZ * radius;

    const brightness = 0.48 + Math.pow(rand(), 2.1) * 0.95;
    const tint = rand();
    if (tint < 0.22) {
      colors[i * 3] = brightness * 0.78;
      colors[i * 3 + 1] = brightness * 0.9;
      colors[i * 3 + 2] = brightness * 1.12;
    } else if (tint > 0.84) {
      colors[i * 3] = brightness * 1.12;
      colors[i * 3 + 1] = brightness * 0.92;
      colors[i * 3 + 2] = brightness * 0.72;
    } else {
      colors[i * 3] = brightness;
      colors[i * 3 + 1] = brightness;
      colors[i * 3 + 2] = brightness;
    }
    seeds[i * 2] = rand() * Math.PI * 2;
    seeds[i * 2 + 1] = 1.6 + rand() * 1.8;
  }

  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  starGeo.setAttribute('aStarSeed', new THREE.BufferAttribute(seeds, 2));
  const starMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aStarSeed;
      uniform float uTime;
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        vColor = color;
        vTwinkle = 0.76 + 0.24 * sin(uTime * 2.2 + aStarSeed.x);
        gl_PointSize = aStarSeed.y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = dot(c, c) * 4.0;
        if (d > 1.0) discard;
        float soft = pow(1.0 - d, 1.4);
        gl_FragColor = vec4(vColor * vTwinkle, soft * uOpacity);
      }
    `,
  });
  const stars = new THREE.Points(starGeo, starMat);
  stars.frustumCulled = false;

  // Faint diagonal Milky Way dust band visible at night and high stratosphere
  const milkyGeo = new THREE.SphereGeometry(4150, 24, 16);
  const milkyMat = new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec3 vDir;
      ${SHADER_NOISE_GLSL}
      void main() {
        float plane = abs(dot(vDir, normalize(vec3(0.42, 0.56, -0.71))));
        float band = exp(-plane * plane * 14.0) * smoothstep(0.02, 0.28, vDir.y);
        float dust = shNoise(vDir.xz * 7.5 + vDir.y * 4.0) * 0.65 + shNoise(vDir.xy * 15.0) * 0.35;
        float lane = 0.55 + 0.45 * smoothstep(0.28, 0.78, dust);
        vec3 col = mix(vec3(0.08, 0.12, 0.24), vec3(0.22, 0.24, 0.36), dust);
        float a = band * lane * uOpacity * 0.36;
        if (a < 0.002) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
  });
  const milkyWay = new THREE.Mesh(milkyGeo, milkyMat);
  milkyWay.frustumCulled = false;

  // Shaded moon disc with subtle lunar maria and soft gibbous terminator
  const moonGeo = new THREE.CircleGeometry(82, 28);
  const moonMat = new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0.95 } },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec2 vUv;
      ${SHADER_NOISE_GLSL}
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float z = sqrt(1.0 - r2);
        vec3 n = vec3(p.x, p.y, z);
        float lit = smoothstep(-0.22, 0.48, dot(n, normalize(vec3(0.55, 0.32, 0.77))));
        float maria = shNoise(p * 3.1 + vec2(1.4, -0.8)) * 0.65 + shNoise(p * 7.2) * 0.35;
        vec3 surf = mix(vec3(0.72, 0.78, 0.88), vec3(1.22, 1.28, 1.42), smoothstep(0.28, 0.76, maria));
        vec3 col = surf * mix(0.14, 1.15, lit);
        gl_FragColor = vec4(col, uOpacity * smoothstep(0.0, 0.08, 1.0 - sqrt(r2)));
      }
    `,
  });
  const moon = new THREE.Mesh(moonGeo, moonMat);
  moon.frustumCulled = false;

  const moonHaloMat = makeHaloMat(glowTexture, 0xbae6fd, 0.34, false);
  const moonHalo = new THREE.Sprite(moonHaloMat);
  moonHalo.scale.setScalar(580);
  moon.add(moonHalo);

  const meteorCoords = new Float32Array(6);
  const meteorGeo = new THREE.BufferGeometry();
  const meteorAttr = new THREE.BufferAttribute(meteorCoords, 3);
  meteorGeo.setAttribute('position', meteorAttr);
  const meteorMat = new THREE.LineBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const meteorLine = new THREE.Line(meteorGeo, meteorMat);
  meteorLine.frustumCulled = false;
  meteorLine.visible = false;

  const auroraGeo = new THREE.CylinderGeometry(3500, 3500, 950, 48, 8, true, Math.PI * 0.65, Math.PI * 0.7);
  const auroraMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uOpacity: { value: 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 pos = position;
        pos.z += sin(uv.x * 16.0 + uTime * 0.35) * 95.0 + cos(uv.x * 9.0 - uTime * 0.22) * 55.0;
        pos.x += sin(uv.x * 11.0 + uTime * 0.28) * 65.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      varying vec2 vUv;
      ${SHADER_NOISE_GLSL}
      void main() {
        float edgeX = sin(vUv.x * 3.14159265);
        edgeX *= edgeX;
        float warp = shNoise(vec2(vUv.x * 12.0 + uTime * 0.04, 1.7)) * 0.14;
        float y = clamp(vUv.y - warp, 0.0, 1.0);
        // Delicate tall striated aurora ribbon fading softly at bottom and high into space
        float vertFade = smoothstep(0.08, 0.28, y) * (1.0 - smoothstep(0.32, 0.96, y));
        float fineRays = shNoise(vec2(vUv.x * 68.0 + uTime * 0.12, y * 1.6)) * 0.65
          + shNoise(vec2(vUv.x * 145.0 - uTime * 0.09, y * 2.2)) * 0.35;
        float waveBand = smoothstep(0.32, 0.85, shNoise(vec2(vUv.x * 9.0 + uTime * 0.05, 0.3)));
        float ray = smoothstep(0.34, 0.88, fineRays) * (0.45 + 0.55 * waveBand);
        vec3 lowCol = vec3(0.10, 0.88, 0.58);
        vec3 midCol = vec3(0.16, 0.72, 0.84);
        vec3 highCol = vec3(0.42, 0.26, 0.92);
        vec3 col = mix(lowCol, midCol, smoothstep(0.18, 0.45, y));
        col = mix(col, highCol, smoothstep(0.45, 0.82, y));
        float alpha = edgeX * vertFade * ray * uOpacity * 0.26;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(col * 1.35, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const auroraCurtain = new THREE.Mesh(auroraGeo, auroraMat);
  auroraCurtain.position.set(0, 1320, 0);
  auroraCurtain.frustumCulled = false;

  let meteorAge = -1;
  let meteorCooldown = 4.5;
  let lastMoonX = NaN;
  let lastMoonY = NaN;
  let lastMoonZ = NaN;
  const meteorStart = new THREE.Vector3();
  const meteorDir = new THREE.Vector3();

  group.add(milkyWay, stars, moon, auroraCurtain, meteorLine);
  group.visible = false;

  return {
    group,
    setMode(mode, moonDir, dayStarOpacity = 0): void {
      const targetStarOpacity =
        mode === 'night'
          ? 0.94
          : mode === 'sunset'
            ? clamp(dayStarOpacity, 0.18, 0.92)
            : clamp(dayStarOpacity, 0, 0.88);
      const auroraTarget = mode === 'night' ? 1.0 : Math.max(0, (dayStarOpacity - 0.32) / 0.56);
      (auroraMat.uniforms.uOpacity.value as number) = auroraTarget;
      auroraCurtain.visible = auroraTarget > 0.02;
      (milkyMat.uniforms.uOpacity.value as number) = mode === 'night' ? 0.95 : targetStarOpacity * 0.7;
      if (mode === 'day' && targetStarOpacity <= 0.02) {
        group.visible = false;
        meteorLine.visible = false;
        return;
      }
      group.visible = true;
      (starMat.uniforms.uOpacity.value as number) = targetStarOpacity;
      moon.visible = mode === 'night';
      if (mode === 'night') {
        const len = Math.hypot(moonDir.x, moonDir.y, moonDir.z) || 1;
        const nx = moonDir.x / len;
        const ny = moonDir.y / len;
        const nz = moonDir.z / len;
        if (Math.abs(nx - lastMoonX) > 1e-4 || Math.abs(ny - lastMoonY) > 1e-4 || Math.abs(nz - lastMoonZ) > 1e-4) {
          lastMoonX = nx;
          lastMoonY = ny;
          lastMoonZ = nz;
          moon.position.set(nx * 3800, ny * 3800, nz * 3800);
          moon.lookAt(group.position);
        }
      }
    },
    step(dt, showMeteors): void {
      if (group.visible && dt > 0) {
        (starMat.uniforms.uTime.value as number) += dt;
      }
      if (auroraCurtain.visible && dt > 0) {
        (auroraMat.uniforms.uTime.value as number) += dt;
      }
      if (!showMeteors) {
        meteorLine.visible = false;
        return;
      }
      if (dt <= 0) return;
      if (meteorAge < 0) {
        meteorCooldown -= dt;
        meteorLine.visible = false;
        if (meteorCooldown <= 0) {
          const az = rand() * Math.PI * 2;
          const el = 0.35 + rand() * 0.55;
          const r = 3650;
          meteorStart.set(Math.cos(az) * Math.cos(el) * r, Math.sin(el) * r, Math.sin(az) * Math.cos(el) * r);
          meteorDir
            .set(-Math.sin(az) * 0.75 + 0.2, -0.55, Math.cos(az) * 0.75)
            .normalize()
            .multiplyScalar(820);
          meteorAge = 0;
          meteorCooldown = 7 + rand() * 7;
        }
        return;
      }
      meteorAge += dt;
      const dur = 0.65;
      if (meteorAge >= dur) {
        meteorAge = -1;
        meteorLine.visible = false;
        return;
      }
      const frac = meteorAge / dur;
      const headT = frac;
      const tailT = Math.max(0, frac - 0.28);
      meteorCoords[0] = meteorStart.x + meteorDir.x * tailT;
      meteorCoords[1] = meteorStart.y + meteorDir.y * tailT;
      meteorCoords[2] = meteorStart.z + meteorDir.z * tailT;
      meteorCoords[3] = meteorStart.x + meteorDir.x * headT;
      meteorCoords[4] = meteorStart.y + meteorDir.y * headT;
      meteorCoords[5] = meteorStart.z + meteorDir.z * headT;
      meteorAttr.needsUpdate = true;
      meteorMat.opacity = Math.sin(frac * Math.PI) * 0.95;
      meteorLine.visible = true;
    },
    dispose(): void {
      disposeObjectTree(group);
    },
  };
}

interface MachConeVisual {
  mesh: THREE.Mesh;
  update(mach: number, crashed: boolean, elapsed: number): void;
}

export function createMachCone(): MachConeVisual {
  const geo = new THREE.ConeGeometry(2.35, 4.4, 28, 1, true);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0, 2.2);

  const mat = new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0 }, uTime: { value: 0 } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: FRESNEL_VIEW_VERT_GLSL,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 V = normalize(vViewPos);
        float rim = clamp(1.0 - abs(dot(normalize(vNormalView), V)), 0.0, 1.0);
        float axialFade = smoothstep(0.0, 0.32, vUv.y) * (1.0 - smoothstep(0.35, 1.0, vUv.y));
        float shimmer = 0.85 + 0.15 * sin(vUv.x * 38.0 + uTime * 28.0);
        float alpha = uOpacity * axialFade * pow(rim, 1.35) * shimmer;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(0.92, 0.96, 1.0, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(0, 0.05, 0.3);
  mesh.visible = false;

  return {
    mesh,
    update(mach: number, crashed: boolean, elapsed: number): void {
      const dist = Math.abs(mach - 1.0);
      const strength = crashed ? 0 : Math.max(0, 1 - dist / 0.065);
      mesh.visible = strength > 0.02;
      if (mesh.visible) {
        (mat.uniforms.uOpacity.value as number) = strength * 0.42;
        (mat.uniforms.uTime.value as number) = elapsed;
        const s = 0.92 + strength * 0.2;
        mesh.scale.set(s, s, 0.9 + strength * 0.25);
      }
    },
  };
}
