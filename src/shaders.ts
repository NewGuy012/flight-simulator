import * as THREE from 'three';
import { clamp, createRng } from './math';
import { disposeObjectTree, makeHaloMat } from './meshUtils';

interface OceanEnvUniforms {
  deepColor: number;
  shallowColor: number;
  skyColor: number;
  horizonColor: number;
  fogColor: number;
  fogDensity: number;
  sunColor: number;
  sunGlitterScale: number;
}

interface OceanController {
  material: THREE.ShaderMaterial;
  setHeightField(tex: THREE.Texture, anchorX: number, anchorZ: number, worldSize: number, gridSize?: number): void;
  setCloudDrift(driftX: number, driftZ: number): void;
  update(time: number, sunDir: THREE.Vector3, env?: OceanEnvUniforms): void;
}

const SHADER_NOISE_GLSL = /* glsl */ `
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

const AERIAL_HAZE_GLSL = /* glsl */ `
vec3 applyAerialPerspective(
  vec3 col,
  vec3 worldPos,
  vec3 camPos,
  vec3 sunDir,
  vec3 fogCol,
  vec3 sunCol,
  float fogDensity,
  float sunInScatter
) {
  vec3 viewVec = worldPos - camPos;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.001);
  float avgY = max(0.0, 0.5 * (camPos.y + worldPos.y));
  float altScale = mix(1.0, 0.42, clamp(avgY / 2600.0, 0.0, 1.0));
  float effDensity = fogDensity * altScale;
  float fogFactor = clamp(1.0 - exp(-effDensity * effDensity * dist * dist), 0.0, 1.0);
  float sunAlign = pow(max(dot(viewDir, sunDir), 0.0), 8.0);
  vec3 hazeCol = fogCol + sunCol * (sunAlign * sunInScatter * 0.18);
  return mix(col, hazeCol, fogFactor);
}
`;

const FALLBACK_HEIGHT_TEX = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
FALLBACK_HEIGHT_TEX.needsUpdate = true;

export function createOceanShader(): OceanController {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.3).normalize() },
      uSunColor: { value: new THREE.Color(0xfff5e4) },
      uDeepColor: { value: new THREE.Color(0x0b3a5b) },
      uShallowColor: { value: new THREE.Color(0x146c8e) },
      uSkyColor: { value: new THREE.Color(0x63a9dc) },
      uHorizonColor: { value: new THREE.Color(0xbce0f4) },
      uFogColor: { value: new THREE.Color(0x9fcce5) },
      uFogDensity: { value: 0.00032 },
      uSunGlitterScale: { value: 1.0 },
      uWaveScale: { value: 1.0 },
      uFoamScale: { value: 0.25 },
      uSunInScatter: { value: 0.5 },
      uHeightTex: { value: FALLBACK_HEIGHT_TEX },
      uTerrainAnchor: { value: new THREE.Vector2(0, 0) },
      uWorldSize: { value: 4400 },
      uHeightGrid: { value: 221 },
      uCloudDrift: { value: new THREE.Vector2(0, 0) },
      uCloudCoverage: { value: 0.32 },
      uCloudShadowStrength: { value: 0.36 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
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

      varying vec3 vWorldPos;

      ${SHADER_NOISE_GLSL}
      ${CLOUD_SHADOW_GLSL}
      ${AERIAL_HAZE_GLSL}

      // 6-component directional slope sum + fBM micro-ripples scaled by sea state & view distance
      vec2 waveGrad(vec2 p, float t, float chop, float detailFade) {
        vec2 g = vec2(0.0);

        const vec2 d1 = vec2(0.8211, 0.5708);
        g += d1 * cos(dot(p, d1) * 0.072 + t * 1.1) * 0.042;

        const vec2 d2 = vec2(-0.6392, 0.7690);
        g += d2 * cos(dot(p, d2) * 0.145 - t * 1.42) * 0.032;

        const vec2 d3 = vec2(0.3102, -0.9507);
        g += d3 * cos(dot(p, d3) * 0.34 + t * 2.05) * 0.022;

        const vec2 d4 = vec2(-0.9207, -0.3903);
        g += d4 * cos(dot(p, d4) * 0.78 - t * 2.75) * 0.015;

        if (detailFade > 0.18) {
          float hiFade = smoothstep(0.18, 0.55, detailFade);
          const vec2 d5 = vec2(0.4789, 0.8779);
          g += d5 * cos(dot(p, d5) * 1.65 + t * 3.4) * (0.010 * hiFade);

          const vec2 d6 = vec2(-0.3609, -0.9326);
          g += d6 * cos(dot(p, d6) * 3.1 - t * 4.1) * (0.006 * hiFade);

          vec3 mic = shNoiseGrad(p * 0.55 + vec2(t * 0.45, -t * 0.32));
          g += mic.yz * (0.012 * hiFade);
        }

        return g * chop;
      }

      float sampleDepthMeters(vec2 worldXZ) {
        vec2 rel = (worldXZ - uTerrainAnchor) / uWorldSize + 0.5;
        float edge =
          smoothstep(0.0, 0.035, rel.x) * (1.0 - smoothstep(0.965, 1.0, rel.x)) *
          smoothstep(0.0, 0.035, rel.y) * (1.0 - smoothstep(0.965, 1.0, rel.y));
        if (edge <= 0.001) return 12.0;
        vec2 uv = (clamp(rel, 0.0, 1.0) * (uHeightGrid - 1.0) + 0.5) / uHeightGrid;
        float normH = texture2D(uHeightTex, uv).r;
        float seabedY = normH * 16.0 - 12.0;
        return mix(12.0, max(0.0, -seabedY), edge);
      }

      void main() {
        vec3 viewVec = cameraPosition - vWorldPos;
        float dist = length(viewVec);
        vec3 V = viewVec / max(dist, 0.001);

        float depth = sampleDepthMeters(vWorldPos.xz);
        float shallowMask = 1.0 - smoothstep(0.4, 9.5, depth);
        float shoreDamp = mix(1.0, 0.55, shallowMask);

        float detailFade = 1.0 / (1.0 + dist * 0.00085);
        vec2 grad = waveGrad(vWorldPos.xz, uTime, uWaveScale * shoreDamp, detailFade) * detailFade;
        vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));

        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = mix(0.032, 0.94, pow(1.0 - NdotV, 5.0));

        vec3 R = reflect(-V, N);
        float horizonGlow = pow(max(dot(normalize(vec3(R.x, max(R.y, 0.02), R.z)), uSunDir), 0.0), 8.0);
        vec3 skyRefl = mix(uHorizonColor, uSkyColor, smoothstep(0.0, 0.55, max(R.y, 0.0)));
        skyRefl += uSunColor * (horizonGlow * uSunInScatter * 0.22);

        float cloudShadow = sampleCloudShadow(
          vWorldPos.xz,
          uSunDir,
          uCloudDrift,
          uCloudCoverage,
          uCloudShadowStrength
        );

        // Coastal turquoise lagoon tint + subsurface wave scatter
        float sunWrap = max(dot(N, uSunDir) * 0.5 + 0.5, 0.0);
        float sss = pow(max(dot(V, normalize(-uSunDir + N * 0.38)), 0.0), 4.0) * 0.22 * uSunGlitterScale;
        vec3 lagoonCol = mix(uShallowColor, vec3(0.04, 0.38, 0.44), 0.50);
        vec3 baseTone = mix(uDeepColor, lagoonCol, shallowMask * 0.85);
        vec3 waterBase = mix(baseTone, uShallowColor, 0.14 + 0.38 * sunWrap * cloudShadow) + uShallowColor * sss * cloudShadow;

        // Animated shoreline surf waves & frothy swash foam (skip on deep open ocean)
        float surfLine = 0.0;
        float swashEdge = 0.0;
        if (depth < 3.4) {
          float surfNoise = shNoise(vWorldPos.xz * 0.14 + vec2(uTime * 0.18, -uTime * 0.12));
          float surfBand = sin(depth * 3.8 - uTime * 2.5 + surfNoise * 3.4);
          surfLine = smoothstep(0.45, 0.96, surfBand) * (1.0 - smoothstep(0.3, 3.2, depth));
          swashEdge = (1.0 - smoothstep(0.0, 0.65, depth)) * (0.45 + 0.55 * surfNoise);
        }

        // Open-water whitecaps on energetic crests (skip on calm/distant water)
        float slopeSteep = length(grad) / max(0.001, detailFade);
        float whitecap = 0.0;
        if (uFoamScale > 0.01 && detailFade > 0.05 && slopeSteep > 0.045) {
          float capNoise = shNoise(vWorldPos.xz * 0.26 - vec2(uTime * 0.35, uTime * 0.22));
          whitecap = smoothstep(0.095, 0.165, slopeSteep + capNoise * 0.05) * uFoamScale * detailFade;
        }
        float foam = clamp(max(surfLine * 0.72 + swashEdge * 0.65, whitecap), 0.0, 0.92);
        vec3 foamColor = mix(uHorizonColor * 0.85, vec3(0.92, 0.96, 1.0), 0.78) * (0.55 + 0.45 * cloudShadow);

        // Dual-lobe sun glitter path modulated by cloud shadow (soft-capped below bloom threshold)
        vec3 hSum = uSunDir + V;
        vec3 H = hSum / max(length(hSum), 1e-4);
        float NdotH = max(dot(N, H), 0.0);
        float specTight = min(pow(NdotH, 320.0) * 3.2, 2.15);
        float specBroad = pow(NdotH, 38.0) * 0.18;
        vec3 specular = uSunColor * (specTight + specBroad) * uSunGlitterScale * cloudShadow * (1.0 - foam * 0.8);

        vec3 color = mix(waterBase, skyRefl, fresnel * (1.0 - foam * 0.75)) + specular;
        color = mix(color, foamColor, foam);
        color = applyAerialPerspective(
          color,
          vWorldPos,
          cameraPosition,
          uSunDir,
          uFogColor,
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

  return {
    material,
    setHeightField(tex: THREE.Texture, anchorX: number, anchorZ: number, worldSize: number, gridSize?: number): void {
      material.uniforms.uHeightTex.value = tex;
      (material.uniforms.uTerrainAnchor.value as THREE.Vector2).set(anchorX, anchorZ);
      (material.uniforms.uWorldSize.value as number) = worldSize;
      if (gridSize !== undefined) (material.uniforms.uHeightGrid.value as number) = gridSize;
    },
    setCloudDrift(driftX: number, driftZ: number): void {
      (material.uniforms.uCloudDrift.value as THREE.Vector2).set(driftX, driftZ);
    },
    update(time: number, sunDir: THREE.Vector3, env?: OceanEnvUniforms): void {
      (material.uniforms.uTime.value as number) = time;
      (material.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir).normalize();
      if (env) {
        (material.uniforms.uDeepColor.value as THREE.Color).setHex(env.deepColor);
        (material.uniforms.uShallowColor.value as THREE.Color).setHex(env.shallowColor);
        (material.uniforms.uSkyColor.value as THREE.Color).setHex(env.skyColor);
        (material.uniforms.uHorizonColor.value as THREE.Color).setHex(env.horizonColor);
        (material.uniforms.uFogColor.value as THREE.Color).setHex(env.fogColor);
        (material.uniforms.uFogDensity.value as number) = env.fogDensity;
        (material.uniforms.uSunColor.value as THREE.Color).setHex(env.sunColor);
        (material.uniforms.uSunGlitterScale.value as number) = env.sunGlitterScale;
      }
    },
  };
}

interface TerrainShaderController {
  update(env: {
    sunDir: THREE.Vector3;
    sunColor: number;
    fogColor: number;
    fogDensity: number;
    cloudDriftX: number;
    cloudDriftZ: number;
    cloudCoverage: number;
    cloudShadowStrength: number;
    sunInScatter: number;
    timeSec?: number;
    volcanoPulse?: number;
  }): void;
}

export function enhanceTerrainMaterial(mat: THREE.MeshStandardMaterial): TerrainShaderController {
  const uniforms = {
    uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.3).normalize() },
    uSunColor: { value: new THREE.Color(0xfff5e4) },
    uFogColor: { value: new THREE.Color(0x9ac8e4) },
    uFogDensity: { value: 0.00023 },
    uCloudDrift: { value: new THREE.Vector2(0, 0) },
    uCloudCoverage: { value: 0.32 },
    uCloudShadowStrength: { value: 0.36 },
    uSunInScatter: { value: 0.5 },
    uTime: { value: 0 },
    uVolcanoPulse: { value: 0 },
  };

  mat.customProgramCacheKey = () => 'terrain-pbr-v4';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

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
uniform float uFogDensity;
uniform vec2 uCloudDrift;
uniform float uCloudCoverage;
uniform float uCloudShadowStrength;
uniform float uSunInScatter;
uniform float uTime;
uniform float uVolcanoPulse;
varying vec3 vTerrWorldPos;
varying vec3 vTerrWorldNormal;
${SHADER_NOISE_GLSL}
${CLOUD_SHADOW_GLSL}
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
  float forestBand = smoothstep(28.0, 84.0, hVar) * (1.0 - smoothstep(195.0, 255.0, hVar));
  float canopyNoise = 0.5;
  float standDapple = 0.5;
  if (forestBand > 0.01 && tArea52Mask < 0.99) {
    canopyNoise = smoothstep(0.24, 0.78, shNoise(vTerrWorldPos.xz * 0.16 + vec2(tMacro * 1.8, tMid * 1.4)));
    standDapple = smoothstep(0.32, 0.74, shNoise(vTerrWorldPos.xz * 0.038));
  }
  vec3 sandCol = vec3(0.42, 0.35, 0.22);
  vec3 meadowWarm = vec3(0.064, 0.162, 0.042);
  vec3 meadowRich = vec3(0.038, 0.118, 0.030);
  vec3 meadowCol = mix(meadowRich, meadowWarm, smoothstep(0.28, 0.74, tMacro));
  vec3 forestBase = mix(vec3(0.015, 0.052, 0.019), vec3(0.028, 0.088, 0.026), canopyNoise);
  vec3 forestCol = mix(forestBase, forestBase * 1.32 + vec3(0.008, 0.018, 0.004), standDapple * 0.5);
  vec3 alpineCol = mix(vec3(0.095, 0.105, 0.072), vec3(0.17, 0.168, 0.155), smoothstep(210.0, 290.0, hVar));
  vec3 snowCol = mix(vec3(0.76, 0.84, 0.93), vec3(0.88, 0.91, 0.96), smoothstep(0.35, 0.85, tWorldNorm.y));

  vec3 col = mix(sandCol, meadowCol, smoothstep(1.2, 5.2, tH + (tMid - 0.5) * 1.8));
  col = mix(col, forestCol, smoothstep(28.0, 84.0, hVar));
  col = mix(col, alpineCol, smoothstep(195.0, 255.0, hVar));

  float strata = 0.72 + 0.34 * sin(tH * 0.22 + tMacro * 5.2 + tMid * 1.6);
  float ribShade = 0.78 + 0.32 * couloir;
  vec3 graniteDark = vec3(0.155, 0.162, 0.175);
  vec3 graniteWarm = vec3(0.24, 0.225, 0.205);
  vec3 rockLinear = mix(graniteDark, graniteWarm, smoothstep(0.3, 0.75, tMid)) * strata * ribShade;
  tCliffMix = smoothstep(0.14, 0.36, tSlope) * smoothstep(24.0, 82.0, tH);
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

  col *= mix(1.0, 0.54, tWetSand);
  diffuseColor.rgb = col;
}
diffuseColor.rgb *= 0.84 + 0.32 * (0.48 * tMacro + 0.32 * tMid + 0.20 * tFine);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.84, tCliffMix);
roughnessFactor = mix(roughnessFactor, 0.56, tSnowMask);
roughnessFactor = mix(roughnessFactor, 0.18, tWetSand);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
float tNormFade = 1.0 / (1.0 + tViewDist * 0.0018);
vec2 tWorldGrad = (tGradMid.yz * 0.085 * 1.7 + tGradFine.yz * (0.48 * 0.52 * tFineFade)) * mix(0.32, 1.05, tCliffMix);
vec3 tPerturbWorld = normalize(vec3(tWorldNorm.x - tWorldGrad.x, tWorldNorm.y, tWorldNorm.z - tWorldGrad.y));
vec3 tPerturbView = normalize((viewMatrix * vec4(tPerturbWorld, 0.0)).xyz);
normal = normalize(mix(normal, tPerturbView, 0.72 * tNormFade));`,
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
reflectedLight.directDiffuse *= tCloudShadow;
reflectedLight.directSpecular *= tCloudShadow;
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
  uSunColor,
  uFogDensity,
  uSunInScatter
);`,
      );
  };

  return {
    update(env): void {
      uniforms.uSunDir.value.copy(env.sunDir).normalize();
      uniforms.uSunColor.value.setHex(env.sunColor);
      uniforms.uFogColor.value.setHex(env.fogColor);
      uniforms.uFogDensity.value = env.fogDensity;
      uniforms.uCloudDrift.value.set(env.cloudDriftX, env.cloudDriftZ);
      uniforms.uCloudCoverage.value = env.cloudCoverage;
      uniforms.uCloudShadowStrength.value = env.cloudShadowStrength;
      uniforms.uSunInScatter.value = env.sunInScatter;
      if (env.timeSec !== undefined) uniforms.uTime.value = env.timeSec;
      if (env.volcanoPulse !== undefined) uniforms.uVolcanoPulse.value = env.volcanoPulse;
    },
  };
}

export function createCumulusCloudMaterial(cloudPuff: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: cloudPuff },
      uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.3).normalize() },
      uSunColor: { value: new THREE.Color(0xfff5e4) },
      uCloudTop: { value: new THREE.Color(0xffffff) },
      uCloudMid: { value: new THREE.Color(0xe2ecf6) },
      uCloudBase: { value: new THREE.Color(0xb0c4d8) },
      uFogColor: { value: new THREE.Color(0x9ac8e4) },
      uFogDensity: { value: 0.00023 },
      uSunInScatter: { value: 0.5 },
      uOpacity: { value: 0.72 },
      uSimple: { value: 0 },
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
        vWorldPos = worldPos;
        vRight = right;
        vUp = up;
        vToCam = viewDir;
        vViewDist = dist;
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uCloudTop;
      uniform vec3 uCloudMid;
      uniform vec3 uCloudBase;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uSunInScatter;
      uniform float uOpacity;
      uniform float uSimple;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vRight;
      varying vec3 vUp;
      varying vec3 vToCam;
      varying float vLayer;
      varying float vViewDist;

      ${AERIAL_HAZE_GLSL}

      void main() {
        vec4 tex = texture2D(uMap, vUv);
        float flyFade = smoothstep(14.0, 72.0, vViewDist);
        float alpha = tex.a * uOpacity * flyFade;
        if (alpha < 0.015) discard;

        vec2 p = vUv * 2.0 - 1.0;
        float zDome = sqrt(max(0.05, 1.0 - clamp(dot(p, p), 0.0, 1.0) * 0.72));
        vec3 puffNormal = normalize(vRight * p.x + vUp * (p.y + (vLayer - 0.35) * 0.45) + vToCam * zDome);

        float sunWrap = clamp(dot(puffNormal, uSunDir) * 0.52 + 0.54, 0.0, 1.0);
        float heightShade = clamp(vLayer * 0.65 + (vUv.y - 0.5) * 0.35 + sunWrap * 0.45, 0.0, 1.0);
        vec3 cloudCol = mix(uCloudBase, uCloudMid, smoothstep(0.05, 0.55, heightShade));
        cloudCol = mix(cloudCol, uCloudTop, smoothstep(0.52, 0.95, heightShade));

        if (uSimple < 0.5) {
          float forwardDot = max(dot(-vToCam, uSunDir), 0.0);
          float silver = pow(forwardDot, 7.0) * (1.0 - tex.a * 0.68) * 0.95 * uSunInScatter;
          cloudCol += uSunColor * silver;
          cloudCol = applyAerialPerspective(
            cloudCol,
            vWorldPos,
            cameraPosition,
            uSunDir,
            uFogColor,
            uSunColor,
            uFogDensity * 0.82,
            uSunInScatter
          );
        } else {
          float simpleFog = clamp(1.0 - exp(-uFogDensity * uFogDensity * vViewDist * vViewDist), 0.0, 1.0);
          cloudCol = mix(cloudCol, uFogColor, simpleFog * 0.85);
        }

        gl_FragColor = vec4(cloudCol, alpha);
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
    uniforms: {
      uTime: { value: 0 },
      uPower: { value: 1 },
    },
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
    uniforms: {
      uIntensity: { value: 0 },
    },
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
    uniforms: {
      uOpacity: { value: 0 },
    },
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

/** Caps Preetham Sky horizon/sky radiance below HDR bloom threshold to prevent whiteout glare. */
export function applyBoundedSkyRadiance(sky: { material: THREE.ShaderMaterial }): void {
  sky.material.fragmentShader = sky.material.fragmentShader.replace(
    'gl_FragColor = vec4( texColor, 1.0 );',
    `
      float sunMask = clamp(sundisc, 0.0, 1.0);
      float skyLum = max(texColor.r, max(texColor.g, texColor.b));
      float shoulderStart = mix(0.76, 1.35, sunMask);
      float capLimit = mix(1.24, 2.25, sunMask);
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

export function createMountainWaterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.64, 0.62, 0.45).normalize() },
      uSunColor: { value: new THREE.Color(0xfff5e4) },
      uSkyColor: { value: new THREE.Color(0x3a82c4) },
      uHorizonColor: { value: new THREE.Color(0x9bc8e8) },
      uFogColor: { value: new THREE.Color(0x7fb4dc) },
      uFogDensity: { value: 0.00014 },
      uSunInScatter: { value: 0.14 },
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

        // Glacial mountain tarn teal vs oxygenated stream foam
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
          uSunColor,
          uFogDensity,
          uSunInScatter
        );

        float alpha = mix(0.86, 0.96, foam);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

export function createAtmosphericPostShader(): {
  uniforms: {
    tDiffuse: { value: THREE.Texture | null };
    uSunScreenPos: { value: THREE.Vector2 };
    uSunColor: { value: THREE.Color };
    uSunGlare: { value: number };
    uAspect: { value: number };
    uVignette: { value: number };
  };
  vertexShader: string;
  fragmentShader: string;
} {
  return {
    uniforms: {
      tDiffuse: { value: null },
      uSunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
      uSunColor: { value: new THREE.Color(0xfff5e4) },
      uSunGlare: { value: 0 },
      uAspect: { value: 16 / 9 },
      uVignette: { value: 0.16 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform vec2 uSunScreenPos;
      uniform vec3 uSunColor;
      uniform float uSunGlare;
      uniform float uAspect;
      uniform float uVignette;
      varying vec2 vUv;
      void main() {
        vec4 base = texture2D(tDiffuse, vUv);
        if (uSunGlare > 0.001) {
          vec2 d = (vUv - uSunScreenPos) * vec2(uAspect, 1.0);
          float r = length(d);
          float halo = exp(-r * 9.5) * 0.14 + exp(-r * 26.0) * 0.24;
          float streak = exp(-abs(d.y) * 42.0) * exp(-abs(d.x) * 7.5) * 0.08;
          base.rgb += uSunColor * (halo + streak) * uSunGlare;
        }
        vec2 vc = vUv - 0.5;
        float vig = 1.0 - dot(vc, vc) * uVignette;
        base.rgb *= clamp(vig, 0.74, 1.0);
        gl_FragColor = base;
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  };
}

interface NightSkyExtras {
  group: THREE.Group;
  setMode(mode: 'day' | 'sunset' | 'night', moonDir: THREE.Vector3, dayStarOpacity?: number): void;
  step(dt: number, showMeteors: boolean): void;
  dispose(): void;
}

export function createNightSkyExtras(glowTexture: THREE.Texture): NightSkyExtras {
  const group = new THREE.Group();

  const starCount = 1400;
  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);
  const rand = createRng(7719);

  for (let i = 0; i < starCount; i++) {
    const theta = rand() * Math.PI * 2;
    const u = 0.04 + rand() * 0.96; // keep above horizon
    const rXZ = Math.sqrt(1 - u * u);
    const radius = 4000;
    positions[i * 3] = Math.cos(theta) * rXZ * radius;
    positions[i * 3 + 1] = u * radius;
    positions[i * 3 + 2] = Math.sin(theta) * rXZ * radius;

    const brightness = 0.45 + Math.pow(rand(), 2.2) * 0.9;
    const tint = rand();
    if (tint < 0.2) {
      colors[i * 3] = brightness * 0.8;
      colors[i * 3 + 1] = brightness * 0.9;
      colors[i * 3 + 2] = brightness * 1.1;
    } else if (tint > 0.85) {
      colors[i * 3] = brightness * 1.1;
      colors[i * 3 + 1] = brightness * 0.92;
      colors[i * 3 + 2] = brightness * 0.72;
    } else {
      colors[i * 3] = brightness;
      colors[i * 3 + 1] = brightness;
      colors[i * 3 + 2] = brightness;
    }
  }

  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const starMat = new THREE.PointsMaterial({
    size: 2.0,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const stars = new THREE.Points(starGeo, starMat);
  stars.frustumCulled = false;

  const moonGeo = new THREE.CircleGeometry(78, 24);
  const moonMat = new THREE.MeshBasicMaterial({
    color: 0xeef6ff,
    fog: false,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });
  moonMat.color.setRGB(1.35, 1.4, 1.55);
  const moon = new THREE.Mesh(moonGeo, moonMat);
  moon.frustumCulled = false;

  const moonHaloMat = makeHaloMat(glowTexture, 0xbae6fd, 0.35, false);
  const moonHalo = new THREE.Sprite(moonHaloMat);
  moonHalo.scale.setScalar(560);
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
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
    },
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
        float wave = sin(uv.x * 16.0 + uTime * 0.35) * 95.0 + cos(uv.x * 9.0 - uTime * 0.22) * 55.0;
        pos.z += wave;
        pos.x += sin(uv.x * 11.0 + uTime * 0.28) * 65.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float edgeX = sin(vUv.x * 3.14159265);
        float vertFade = pow(clamp(vUv.y, 0.0, 1.0), 0.75) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
        float fold1 = 0.5 + 0.5 * sin(vUv.x * 26.0 + uTime * 0.6 + sin(vUv.x * 8.0) * 2.0);
        float fold2 = 0.5 + 0.5 * cos(vUv.x * 41.0 - uTime * 0.45);
        float ray = smoothstep(0.15, 0.92, fold1 * 0.65 + fold2 * 0.35);
        vec3 lowCol = vec3(0.14, 0.95, 0.58);
        vec3 highCol = vec3(0.42, 0.34, 0.96);
        vec3 col = mix(lowCol, highCol, smoothstep(0.2, 0.88, vUv.y));
        float alpha = edgeX * vertFade * ray * uOpacity * 0.36;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(col * 1.4, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const auroraCurtain = new THREE.Mesh(auroraGeo, auroraMat);
  auroraCurtain.position.set(0, 1480, 0);
  auroraCurtain.frustumCulled = false;

  let meteorAge = -1;
  let meteorCooldown = 4.5;
  let lastMoonX = NaN;
  let lastMoonY = NaN;
  let lastMoonZ = NaN;
  const meteorStart = new THREE.Vector3();
  const meteorDir = new THREE.Vector3();

  group.add(stars, moon, auroraCurtain, meteorLine);
  group.visible = false;

  return {
    group,
    setMode(mode, moonDir, dayStarOpacity = 0): void {
      const targetStarOpacity =
        mode === 'night'
          ? 0.92
          : mode === 'sunset'
            ? clamp(dayStarOpacity, 0.18, 0.92)
            : clamp(dayStarOpacity, 0, 0.88);
      const auroraTarget = mode === 'night' ? 1.0 : Math.max(0, (dayStarOpacity - 0.32) / 0.56);
      (auroraMat.uniforms.uOpacity.value as number) = auroraTarget;
      auroraCurtain.visible = auroraTarget > 0.02;
      if (mode === 'day' && targetStarOpacity <= 0.02) {
        group.visible = false;
        meteorLine.visible = false;
        return;
      }
      group.visible = true;
      starMat.opacity = targetStarOpacity;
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
  // Point cone tip forward (-Z) and skirt flare backward (+Z)
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0, 2.2);

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uOpacity: { value: 0 },
      uTime: { value: 0 },
    },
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
      // Peaks around Mach 1.0 (0.94 .. 1.07)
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
