import * as THREE from 'three';
import { createRng } from './math';
import { makeHaloMat } from './meshUtils';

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
  update(time: number, sunDir: THREE.Vector3, env?: OceanEnvUniforms): void;
}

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

      varying vec3 vWorldPos;

      // Multi-directional Gerstner-inspired surface slope sum (analytic, zero texture fetch)
      vec2 waveGrad(vec2 p, float t) {
        vec2 g = vec2(0.0);

        vec2 d1 = normalize(vec2(0.82, 0.57));
        float p1 = dot(p, d1) * 0.085 + t * 1.15;
        g += d1 * cos(p1) * 0.042;

        vec2 d2 = normalize(vec2(-0.64, 0.77));
        float p2 = dot(p, d2) * 0.17 - t * 1.45;
        g += d2 * cos(p2) * 0.032;

        vec2 d3 = normalize(vec2(0.31, -0.95));
        float p3 = dot(p, d3) * 0.42 + t * 2.1;
        g += d3 * cos(p3) * 0.022;

        vec2 d4 = normalize(vec2(-0.92, -0.39));
        float p4 = dot(p, d4) * 1.05 - t * 2.9;
        g += d4 * cos(p4) * 0.015;

        return g;
      }

      void main() {
        vec3 viewVec = cameraPosition - vWorldPos;
        float dist = length(viewVec);
        vec3 V = viewVec / max(dist, 0.001);

        // Gently damp high-frequency ripples at long range to prevent horizon shimmer
        float detailFade = 1.0 / (1.0 + dist * 0.0009);
        vec2 grad = waveGrad(vWorldPos.xz, uTime) * detailFade;
        vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));

        float NdotV = max(dot(N, V), 0.0);
        float fresnel = mix(0.035, 0.94, pow(1.0 - NdotV, 5.0));

        vec3 R = reflect(-V, N);
        vec3 skyRefl = mix(uHorizonColor, uSkyColor, smoothstep(0.0, 0.55, max(R.y, 0.0)));

        // Subsurface scatter & directional wave shading
        float sunWrap = max(dot(N, uSunDir) * 0.5 + 0.5, 0.0);
        float sss = pow(max(dot(V, normalize(-uSunDir + N * 0.35)), 0.0), 4.0) * 0.22 * uSunGlitterScale;
        vec3 waterBase = mix(uDeepColor, uShallowColor, 0.18 + 0.42 * sunWrap) + uShallowColor * sss;

        // Dual-lobe sun glitter path (HDR peak blooms subtly via UnrealBloomPass)
        vec3 H = normalize(uSunDir + V);
        float NdotH = max(dot(N, H), 0.0);
        float specTight = pow(NdotH, 320.0) * 4.5;
        float specBroad = pow(NdotH, 34.0) * 0.24;
        vec3 specular = uSunColor * (specTight + specBroad) * uSunGlitterScale;

        vec3 color = mix(waterBase, skyRefl, fresnel) + specular;

        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });

  return {
    material,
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

export function enhanceTerrainMaterial(mat: THREE.MeshStandardMaterial): void {
  mat.customProgramCacheKey = () => 'terrain-pbr-v1';
  mat.onBeforeCompile = (shader) => {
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
varying vec3 vTerrWorldPos;
varying vec3 vTerrWorldNormal;
float terrHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float terrNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(terrHash(i), terrHash(i + vec2(1.0, 0.0)), u.x),
    mix(terrHash(i + vec2(0.0, 1.0)), terrHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float terrSlope = 1.0 - clamp(vTerrWorldNormal.y, 0.0, 1.0);
float tN1 = terrNoise(vTerrWorldPos.xz * 0.035);
float tN2 = terrNoise(vTerrWorldPos.xz * 0.22);
float tN3 = terrNoise(vTerrWorldPos.xz * 1.1);
float cliffMix = smoothstep(0.14, 0.40, terrSlope) * smoothstep(2.0, 9.5, vTerrWorldPos.y);
float strata = 0.78 + 0.30 * sin(vTerrWorldPos.y * 0.36 + tN1 * 4.2);
vec3 rockLinear = vec3(0.17, 0.18, 0.20) * strata;
diffuseColor.rgb = mix(diffuseColor.rgb, rockLinear, cliffMix);
float wetSand = 1.0 - smoothstep(0.0, 1.8, vTerrWorldPos.y);
diffuseColor.rgb *= mix(1.0, 0.56, wetSand);
diffuseColor.rgb *= 0.85 + 0.30 * (0.55 * tN1 + 0.30 * tN2 + 0.15 * tN3);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float wetFactor = 1.0 - smoothstep(0.0, 1.4, vTerrWorldPos.y);
roughnessFactor = mix(roughnessFactor, 0.24, wetFactor);`,
      );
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
            ? Math.max(0.18, Math.min(0.92, dayStarOpacity))
            : Math.min(0.88, Math.max(0, dayStarOpacity));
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
      if (!showMeteors || dt <= 0) {
        meteorLine.visible = false;
        return;
      }
      if (meteorAge < 0) {
        meteorCooldown -= dt;
        meteorLine.visible = false;
        if (meteorCooldown <= 0) {
          const az = rand() * Math.PI * 2;
          const el = 0.35 + rand() * 0.55;
          const r = 3650;
          meteorStart.set(Math.cos(az) * Math.cos(el) * r, Math.sin(el) * r, Math.sin(az) * Math.cos(el) * r);
          meteorDir.set(-Math.sin(az) * 0.75 + 0.2, -0.55, Math.cos(az) * 0.75).normalize().multiplyScalar(820);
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
      starGeo.dispose();
      starMat.dispose();
      moonGeo.dispose();
      moonMat.dispose();
      moonHaloMat.dispose();
      meteorGeo.dispose();
      meteorMat.dispose();
      auroraGeo.dispose();
      auroraMat.dispose();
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
    vertexShader: /* glsl */ `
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
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 V = normalize(vViewPos);
        float rim = 1.0 - abs(dot(normalize(vNormalView), V));
        float axialFade = smoothstep(0.0, 0.32, vUv.y) * smoothstep(1.0, 0.35, vUv.y);
        float shimmer = 0.85 + 0.15 * sin(vUv.x * 38.0 + uTime * 28.0);
        float alpha = uOpacity * axialFade * pow(rim, 1.35) * shimmer;
        gl_FragColor = vec4(0.92, 0.96, 1.0, alpha);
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
