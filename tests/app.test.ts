import { afterEach, describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { createAudio } from '../src/audio';
import { createSidewinderGeometries } from '../src/effects';
import {
  createBlackbirdModel,
  createHornetModel,
  createJetModel,
  createSweptControlSurface,
  createVtolModel,
} from '../src/jetVisuals';
import { createNavLightMaterials, disposeObjectTree, pushRibbonQuad } from '../src/meshUtils';
import { createInitialState } from '../src/physics';
import {
  applyAircraftMaterialPatch,
  applyBoundedSkyRadiance,
  applyWorldMaterialPatch,
  createAtmosphericPostMaterial,
  createCumulusCloudMaterial,
  createDepthFxBlurMaterial,
  createDepthFxShaderMaterial,
  createMountainWaterMaterial,
  createOceanRadialGeometry,
  createOceanShader,
  createRainVirgaMaterial,
  createSceneAoCompositeMaterial,
  createShipWakeMaterial,
  createStormCloudMaterial,
  createWorldAtmosphereUniforms,
  enhanceScatterMaterial,
  enhanceTerrainMaterial,
} from '../src/shaders';
import { createStormCellState } from '../src/storm';
import { AIRFIELDS, samplePavedVergeMask } from '../src/terrain';
import type { ProceduralTextures } from '../src/textures';
import { createWeaponState } from '../src/weapons';
import { encodeTerrainCavityByte, encodeTerrainElevationByte } from '../src/world';

function installMockAudioWindow(opts?: { failOnCreate?: boolean }) {
  let createdCount = 0;
  let resumeCount = 0;
  let suspendCount = 0;
  let closeCount = 0;
  let disconnectCount = 0;
  let ctxState: 'suspended' | 'running' | 'interrupted' | 'closed' = 'suspended';
  let masterGainParam: ReturnType<typeof makeParam> | null = null;
  const masterGainTargets: number[] = [];
  const subGainTargets: number[] = [];
  const filterFreqs: number[] = [];
  const oscFreqTargets: number[] = [];
  const endedNodes: { onended: (() => void) | null }[] = [];
  let oscCount = 0;
  let stoppedCount = 0;
  let isFirstGain = true;

  function makeParam(initial = 0, trackSub = false, trackFreq = false) {
    return {
      value: initial,
      setTargetAtTime(t: number) {
        if (!Number.isFinite(t)) throw new Error(`Non-finite target: ${t}`);
        if (this === masterGainParam) masterGainTargets.push(t);
        else if (trackSub) subGainTargets.push(t);
        else if (trackFreq) oscFreqTargets.push(t);
        this.value = t;
      },
      setValueAtTime(t: number) {
        if (!Number.isFinite(t)) throw new Error(`Non-finite value: ${t}`);
        this.value = t;
      },
      exponentialRampToValueAtTime(t: number) {
        if (!Number.isFinite(t)) throw new Error(`Non-finite ramp: ${t}`);
        this.value = t;
      },
    };
  }

  const disconnect = () => {
    disconnectCount++;
  };

  class MockAudioContext {
    sampleRate = 48000;
    currentTime = 1.0;
    destination = {};
    get state() {
      return ctxState;
    }
    constructor() {
      createdCount++;
      isFirstGain = true;
      masterGainParam = null;
      if (opts?.failOnCreate) throw new Error('AudioContext init failure');
    }
    createGain() {
      const first = isFirstGain;
      const gain = makeParam(0, !first);
      if (first) {
        isFirstGain = false;
        masterGainParam = gain;
      }
      return { gain, connect() {}, disconnect };
    }
    createBiquadFilter() {
      const freq = makeParam(0);
      const origSet = freq.setValueAtTime.bind(freq);
      freq.setValueAtTime = (t: number) => {
        origSet(t);
        filterFreqs.push(t);
      };
      return { type: 'lowpass', frequency: freq, Q: makeParam(0), connect() {}, disconnect };
    }
    createOscillator() {
      oscCount++;
      const node = {
        type: 'sine',
        frequency: makeParam(0, false, true),
        onended: null as (() => void) | null,
        connect() {},
        disconnect,
        start() {},
        stop() {
          stoppedCount++;
        },
      };
      endedNodes.push(node);
      return node;
    }
    createBuffer(_c: number, length: number) {
      const buf = new Float32Array(length);
      return { getChannelData: () => buf };
    }
    createBufferSource() {
      const node = {
        buffer: null,
        loop: false,
        onended: null as (() => void) | null,
        connect() {},
        disconnect,
        start() {},
        stop() {
          stoppedCount++;
        },
      };
      endedNodes.push(node);
      return node;
    }
    resume() {
      resumeCount++;
      ctxState = 'running';
      return Promise.resolve();
    }
    suspend() {
      suspendCount++;
      ctxState = 'suspended';
      return Promise.resolve();
    }
    close() {
      closeCount++;
      ctxState = 'closed';
      return Promise.resolve();
    }
  }

  (globalThis as unknown as { window?: { AudioContext: typeof MockAudioContext } }).window = {
    AudioContext: MockAudioContext,
  };

  return {
    get createdCount() {
      return createdCount;
    },
    get resumeCount() {
      return resumeCount;
    },
    get suspendCount() {
      return suspendCount;
    },
    get closeCount() {
      return closeCount;
    },
    get stoppedCount() {
      return stoppedCount;
    },
    get disconnectCount() {
      return disconnectCount;
    },
    get oscCount() {
      return oscCount;
    },
    masterGainTargets,
    subGainTargets,
    filterFreqs,
    oscFreqTargets,
    flushEnded() {
      for (const n of endedNodes) n.onended?.();
    },
    setState(next: 'suspended' | 'running' | 'interrupted' | 'closed') {
      ctxState = next;
    },
  };
}

describe('audio controller', () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window?: unknown }).window = originalWindow;
    }
  });

  test('starts muted, defers AudioContext until toggled on, resumes, recovers from failure, and disposes cleanly', async () => {
    delete (globalThis as unknown as { window?: unknown }).window;
    const headless = createAudio();
    expect(headless.isMuted()).toBe(true);
    headless.unlock();
    expect(headless.toggleMute()).toBe(false);
    headless.dispose();

    const failMock = installMockAudioWindow({ failOnCreate: true });
    const failing = createAudio();
    failing.toggleMute();
    expect(failMock.createdCount).toBe(1);
    failing.dispose();

    const mock = installMockAudioWindow();
    const audio = createAudio();
    audio.unlock();
    expect(mock.createdCount).toBe(0);

    expect(audio.toggleMute()).toBe(false);
    expect(mock.createdCount).toBe(1);
    expect(mock.resumeCount).toBe(1);
    expect(mock.masterGainTargets.at(-1)).toBe(0.35);

    // Parameterized SFX clamp non-finite inputs and allocate one-shot nodes
    const oscsBefore = mock.oscCount;
    audio.playThunder(Number.NaN, Number.NaN);
    audio.playExplosion(Number.NaN, false);
    audio.playFireworkPop(Number.NaN);
    audio.playMissileLaunch();
    expect(mock.oscCount).toBeGreaterThan(oscsBefore);

    // Mute schedules delayed suspend; quick unmute cancels it
    expect(audio.toggleMute()).toBe(true);
    expect(mock.masterGainTargets.at(-1)).toBe(0);
    expect(audio.toggleMute()).toBe(false);
    await new Promise((r) => setTimeout(r, 85));
    expect(mock.suspendCount).toBe(0);

    // Sustained mute suspends context cleanly
    expect(audio.toggleMute()).toBe(true);
    await new Promise((r) => setTimeout(r, 85));
    expect(mock.suspendCount).toBe(1);

    mock.setState('suspended');
    expect(audio.toggleMute()).toBe(false);
    expect(mock.createdCount).toBe(1);
    expect(mock.resumeCount).toBe(2);

    // Safari iOS 'interrupted' AudioContext state resumes cleanly on user unlock
    mock.setState('interrupted');
    audio.unlock();
    expect(mock.resumeCount).toBe(3);

    // Closed context is recreated cleanly on unlock
    mock.setState('closed');
    audio.unlock();
    expect(mock.createdCount).toBe(2);

    audio.dispose();
    expect(audio.isMuted()).toBe(true);
    expect(mock.closeCount).toBe(1);
    expect(mock.stoppedCount).toBeGreaterThanOrEqual(8);
    expect(mock.disconnectCount).toBeGreaterThanOrEqual(8);
  });

  test('audio.update mixes continuous telemetry, clamps NaNs, silences when paused, and cleans up onended', () => {
    const mock = installMockAudioWindow();
    const audio = createAudio();
    const jet = createInitialState(AIRFIELDS[0], 'jet');
    jet.onGround = false;
    jet.airspeedKnots = 320;
    jet.afterburner = true;
    const weapons = createWeaponState('jet');
    weapons.lockStrength = 0.85;
    weapons.lockedTargetId = 'drone-1';
    weapons.missileWarning = true;
    const storm = createStormCellState(true);
    storm.inRain = true;
    storm.intensityAtPlayer = 0.8;

    expect(audio.toggleMute()).toBe(false);
    jet.gStrain = 0.75;
    jet.aglFeet = 60;
    jet.vsiFpm = -2000;
    mock.subGainTargets.length = 0;
    mock.oscFreqTargets.length = 0;
    audio.update(jet, false, 0.05, weapons, undefined, undefined, storm, true, undefined, 1.25);
    expect(mock.subGainTargets.some((v) => v > 0)).toBe(true);
    // RWR missile warning (1560 Hz) overrides seeker lock growl
    expect(mock.oscFreqTargets).toContain(1560);

    // Malformed non-finite flight telemetry clamps safely without feeding NaN to WebAudio params
    jet.airspeedKnots = Number.NaN;
    jet.altitudeFeet = Number.POSITIVE_INFINITY;
    jet.gForce = Number.NaN;
    jet.gStrain = Number.NaN;
    jet.throttle = Number.NaN;
    jet.aglFeet = 15;
    const oscsBeforeRadalt = mock.oscCount;
    audio.update(jet, false, 0.05, weapons, undefined, undefined, storm, false, undefined, Number.NaN);
    // Radar altimeter / GPWS fires descending across 50..20 ft
    expect(mock.oscCount).toBeGreaterThan(oscsBeforeRadalt);

    // Pause suppresses touchdown/crash one-shots and silences all continuous channel gains
    const oscsBeforePause = mock.oscCount;
    jet.pilotless = true;
    jet.stalling = true;
    jet.onGround = true;
    mock.subGainTargets.length = 0;
    audio.update(jet, true, 0.05, weapons);
    expect(mock.oscCount).toBe(oscsBeforePause);
    expect(mock.subGainTargets.length).toBeGreaterThanOrEqual(8);
    expect(mock.subGainTargets.every((v) => v === 0)).toBe(true);

    // One-shot SFX disconnect their AudioNodes cleanly when playback ends
    const discBefore = mock.disconnectCount;
    audio.playCautionChime();
    audio.playExplosion(120, false);
    mock.flushEnded();
    expect(mock.disconnectCount).toBeGreaterThan(discBefore);

    // Muting mid-flight zeroes all sub-gains immediately so unmuting while paused doesn't pop
    mock.subGainTargets.length = 0;
    audio.update(jet, false, 0.05, weapons);
    mock.subGainTargets.length = 0;
    expect(audio.toggleMute()).toBe(true);
    expect(mock.subGainTargets.length).toBeGreaterThanOrEqual(8);
    expect(mock.subGainTargets.every((v) => v === 0)).toBe(true);
    expect(audio.toggleMute()).toBe(false);

    // Beaver Float water touchdown triggers splash filter (~920 Hz), not land tire chirp (2350 Hz)
    const floatPlane = createInitialState(AIRFIELDS[0], 'float');
    floatPlane.onGround = false;
    floatPlane.position.set(0, 1.75, -2000);
    audio.update(floatPlane, false, 0.02);
    mock.filterFreqs.length = 0;
    floatPlane.onGround = true;
    audio.update(floatPlane, false, 0.02);
    expect(mock.filterFreqs).toContain(920);
    expect(mock.filterFreqs).not.toContain(2350);

    audio.dispose();
  });
});

describe('HTML, security & bundle contract', () => {
  test('DOM element IDs match HTML, strict CSP/no-innerHTML hold, and production build succeeds', async () => {
    const [html, hudSrc, mainSrc] = await Promise.all([
      Bun.file('index.html').text(),
      Bun.file('src/hud.ts').text(),
      Bun.file('src/main.ts').text(),
    ]);

    const ids = new Set<string>();
    for (const m of hudSrc.matchAll(/getEl(?:<[^>]+>)?\('([^']+)'\)/g)) ids.add(m[1]);
    for (const m of mainSrc.matchAll(/(?:getElementById|bindHudButton)\('([^']+)'|\[\s*'(hud-[^']+)'/g)) {
      ids.add(m[1] ?? m[2]);
    }

    expect(ids.size).toBeGreaterThan(20);
    for (const id of ids) {
      expect(html).toContain(`id="${id}"`);
    }

    for (const directive of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self'",
      "object-src 'none'",
      "frame-src 'none'",
      "worker-src 'none'",
      "media-src 'none'",
      "form-action 'none'",
    ]) {
      expect(html).toContain(directive);
    }
    expect(html).not.toContain('unsafe-inline');
    expect(html).not.toContain(' style="');

    const srcFiles = [...new Bun.Glob('**/*.ts').scanSync('src')];
    expect(srcFiles.length).toBeGreaterThan(15);
    const unsafeSinkRe =
      /\b(innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\s*\(|\beval\s*\(|new\s+Function\s*\(/;
    const allSrc = await Promise.all(srcFiles.map((f) => Bun.file(`src/${f}`).text()));
    for (const body of allSrc) {
      expect(unsafeSinkRe.test(body)).toBe(false);
    }

    // GLSL shader blocks (including shaders.ts, effects.ts, and world.ts patches) must never invert smoothstep(a, b, x)
    const effectsSrc = await Bun.file('src/effects.ts').text();
    const shadersSrc = await Bun.file('src/shaders.ts').text();
    const glslBlocks = [
      ...[...shadersSrc.matchAll(/`([\s\S]*?)`/g)].map((m) => m[1]),
      ...[...effectsSrc.matchAll(/(?:vertexShader|fragmentShader):\s*(?:\/\* glsl \*\/\s*)?`([\s\S]*?)`/g)].map(
        (m) => m[1],
      ),
    ].join('\n');
    const glslSmoothsteps = [...glslBlocks.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g)];
    expect(glslSmoothsteps.length).toBeGreaterThanOrEqual(120);
    for (const m of glslSmoothsteps) {
      expect(Number(m[1])).toBeLessThan(Number(m[2]));
    }

    // Three.js shader-patch anchors still match installed Three.js Sky, ShaderLib.standard & ShaderLib.lambert
    const sky = new Sky();
    const origSkyFrag = sky.material.fragmentShader;
    applyBoundedSkyRadiance(sky);
    expect(sky.material.fragmentShader).not.toBe(origSkyFrag);
    expect(sky.material.fragmentShader).toContain('cirrusStretch');
    expect(sky.material.fragmentShader).toContain('capLimit');
    disposeObjectTree(sky);

    const shaderLib = (
      THREE as unknown as {
        ShaderLib: {
          standard: { vertexShader: string; fragmentShader: string };
          lambert: { vertexShader: string; fragmentShader: string };
        };
      }
    ).ShaderLib;
    const atmo = createWorldAtmosphereUniforms();
    for (const spec of [
      {
        lib: shaderLib.standard,
        patch: (m: THREE.MeshStandardMaterial) => enhanceTerrainMaterial(m, atmo),
        markers: ['sampleVergeMask', 'tPerturbView', 'tCloudShadow', 'applyAerialPerspective'],
      },
      {
        lib: shaderLib.standard,
        patch: (m: THREE.MeshStandardMaterial) =>
          enhanceScatterMaterial(m, atmo, 't-sc', { advanced: true, isFoliage: true }),
        markers: ['applyAerialPerspective'],
      },
      {
        lib: shaderLib.lambert,
        patch: (m: THREE.MeshStandardMaterial) =>
          enhanceScatterMaterial(m, atmo, 't-sc-s', { advanced: false, isFoliage: true }),
        markers: ['scEdge'],
        vertexOnly: true,
      },
      {
        lib: shaderLib.standard,
        patch: (m: THREE.MeshStandardMaterial) => applyWorldMaterialPatch(m, atmo, 't-wet', 'wet'),
        markers: ['wPuddle', 'uRainIntensity', 'mat3(viewMatrix)'],
      },
      {
        lib: shaderLib.standard,
        patch: (m: THREE.MeshStandardMaterial) => applyWorldMaterialPatch(m, atmo, 't-bld', 'building'),
        markers: ['metalnessFactor = mix(', 'roughnessFactor = mix('],
      },
      {
        lib: shaderLib.standard,
        patch: (m: THREE.MeshStandardMaterial) => applyAircraftMaterialPatch(m, atmo, 't-ac'),
        markers: ['applyAerialPerspective'],
      },
    ]) {
      const mat = new THREE.MeshStandardMaterial();
      spec.patch(mat);
      const shader = {
        vertexShader: spec.lib.vertexShader,
        fragmentShader: spec.lib.fragmentShader,
        uniforms: {} as Record<string, { value: unknown }>,
      };
      mat.onBeforeCompile?.(shader);
      expect(shader.vertexShader).not.toBe(spec.lib.vertexShader);
      if (!spec.vertexOnly) expect(shader.fragmentShader).not.toBe(spec.lib.fragmentShader);
      for (const marker of spec.markers) {
        expect(shader.fragmentShader + shader.vertexShader).toContain(marker);
      }
      if (spec.markers.includes('metalnessFactor = mix(')) {
        const roughIdx = shader.fragmentShader.indexOf('#include <roughnessmap_fragment>');
        const metalIdx = shader.fragmentShader.indexOf('#include <metalnessmap_fragment>');
        const metalAssignIdx = shader.fragmentShader.indexOf('metalnessFactor = mix(');
        expect(metalAssignIdx).toBeGreaterThan(metalIdx);
        expect(metalIdx).toBeGreaterThan(roughIdx);
      }
      mat.dispose();
    }

    // World & post-FX shaders instantiate cleanly and avoid pow(negative) in ship wake
    const stubPuff = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const oceanMat = createOceanShader(atmo).material;
    const wakeMat = createShipWakeMaterial(atmo);
    expect(wakeMat.fragmentShader).not.toContain('pow((absLat');
    for (const sm of [
      oceanMat,
      createCumulusCloudMaterial(stubPuff, atmo),
      createMountainWaterMaterial(atmo),
      createStormCloudMaterial(stubPuff, atmo),
      createRainVirgaMaterial(atmo),
      wakeMat,
    ]) {
      expect(sm.fragmentShader).toContain('applyAerialPerspective');
      sm.dispose();
    }
    for (const pm of [
      createDepthFxShaderMaterial(),
      createDepthFxBlurMaterial(),
      createSceneAoCompositeMaterial(),
      createAtmosphericPostMaterial(),
    ]) {
      expect(pm.fragmentShader.length).toBeGreaterThan(100);
      pm.dispose();
    }
    expect(createAtmosphericPostMaterial().uniforms.uRainPhase).toBeDefined();
    stubPuff.dispose();

    // RGBA elevation/cavity encoding, paved verge mask & radial ocean geometry winding (+Y upward)
    expect(encodeTerrainElevationByte(Number.NaN)).toBe(0);
    expect(encodeTerrainElevationByte(-50)).toBe(0);
    expect(encodeTerrainElevationByte(-16)).toBe(0);
    expect(encodeTerrainElevationByte(624)).toBe(255);
    expect(encodeTerrainElevationByte(700)).toBe(255);
    expect(encodeTerrainElevationByte(304)).toBeGreaterThan(encodeTerrainElevationByte(100));
    expect(encodeTerrainCavityByte(Number.NaN, 10)).toBe(204);
    expect(encodeTerrainCavityByte(50, 50)).toBe(204);
    expect(encodeTerrainCavityByte(40, 60)).toBeLessThan(encodeTerrainCavityByte(60, 40));
    expect(samplePavedVergeMask(AIRFIELDS[0].cx, AIRFIELDS[0].cz)).toBe(1);
    const vlyShoulder = samplePavedVergeMask(AIRFIELDS[0].cx + AIRFIELDS[0].width * 0.5 + 10, AIRFIELDS[0].cz);
    expect(vlyShoulder).toBeGreaterThan(0);
    expect(vlyShoulder).toBeLessThan(1);
    expect(samplePavedVergeMask(0, -3000)).toBe(0);
    const oceanGeo = createOceanRadialGeometry(1000, 12, 4);
    const oPos = oceanGeo.attributes.position;
    const oIdx = (oceanGeo as unknown as { index: { array: ArrayLike<number> } }).index.array;
    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const cross = new THREE.Vector3();
    expect(oIdx.length).toBeGreaterThan(0);
    for (let i = 0; i < oIdx.length; i += 3) {
      v0.set(oPos.getX(oIdx[i]), oPos.getY(oIdx[i]), oPos.getZ(oIdx[i]));
      v1.set(oPos.getX(oIdx[i + 1]), oPos.getY(oIdx[i + 1]), oPos.getZ(oIdx[i + 1]));
      v2.set(oPos.getX(oIdx[i + 2]), oPos.getY(oIdx[i + 2]), oPos.getZ(oIdx[i + 2]));
      expect(cross.crossVectors(v1.sub(v0), v2.sub(v0)).y).toBeGreaterThan(0);
    }
    oceanGeo.dispose();

    const result = await Bun.build({ entrypoints: ['index.html'], minify: true });
    expect(result.success).toBe(true);
    expect(result.outputs.length).toBeGreaterThanOrEqual(4);
    expect(result.outputs.some((o) => o.path.endsWith('.svg'))).toBe(true);
  });

  test('all 4 jet models satisfy finite bounds, normals, and cockpit contracts', () => {
    const stubTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const textures = {
      aircraftPanelAlbedo: stubTex,
      aircraftPanelNormal: stubTex,
      aircraftPanelRoughness: stubTex,
      stealthPanelAlbedo: stubTex,
      stealthPanelNormal: stubTex,
      stealthPanelRoughness: stubTex,
      jetInsignia: stubTex,
    } as unknown as ProceduralTextures;
    const navMats = createNavLightMaterials();
    const swGeos = createSidewinderGeometries();
    const models = [
      { id: 'vtol' as const, m: createVtolModel(textures, navMats, swGeos), kind: 'vtol' as const },
      { id: 'jet' as const, m: createJetModel(textures, navMats, swGeos), kind: 'jet' as const },
      { id: 'hornet' as const, m: createHornetModel(textures, navMats, swGeos), kind: 'jet' as const },
      { id: 'blackbird' as const, m: createBlackbirdModel(textures, navMats), kind: 'jet' as const },
    ];
    for (const { id, m, kind } of models) {
      expect(m.cockpitKind).toBe(kind);
      expect(m.canopyMesh).toBeDefined();
      expect(m.cabinHideable.length).toBeGreaterThan(3);
      expect(m.burnerLightOffset).toBeDefined();
      let meshCount = 0;
      m.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) meshCount++;
        expect(Number.isFinite(obj.position.x + obj.position.y + obj.position.z)).toBe(true);
      });
      expect(meshCount).toBeGreaterThan(15);
      const st = createInitialState(AIRFIELDS[0], id);
      st.onGround = false;
      st.throttle = 1;
      st.afterburner = true;
      st.nozzleDeg = id === 'vtol' ? 90 : 0;
      const light = m.updateVisuals(st, undefined, 0.016, 1.5, createWeaponState(id), false);
      expect(typeof light === 'number' && Number.isFinite(light) && light > 0).toBe(true);
    }
    stubTex.dispose();
  });

  test('ribbon winding, left-wing control surfaces, and sprite disposal guards hold', () => {
    // pushRibbonQuad emits CCW +Y upward-facing triangles
    const buf = { pos: [] as number[], norm: [] as number[], idx: [] as number[] };
    pushRibbonQuad(buf, 0, 10, 0, 0, 10, -20, 1, 0, 4);
    expect(buf.idx.length).toBe(6);
    const v = (i: number) => new THREE.Vector3(buf.pos[i * 3], buf.pos[i * 3 + 1], buf.pos[i * 3 + 2]);
    const cross = new THREE.Vector3();
    for (let t = 0; t < 6; t += 3) {
      const e1 = v(buf.idx[t + 1]).sub(v(buf.idx[t]));
      const e2 = v(buf.idx[t + 2]).sub(v(buf.idx[t]));
      expect(cross.crossVectors(e1, e2).y).toBeGreaterThan(0);
    }

    // Left and right swept control surfaces both trail aft (+Z) and deflect downward (-Y) for positive rotation.x
    const root = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    const rightFlap = createSweptControlSurface(root, 1.2, 4.2, 0, 1.6, 2.4, 0.8, 0.5, 0.1, mat);
    const leftFlap = createSweptControlSurface(root, -1.2, -4.2, 0, 1.6, 2.4, 0.8, 0.5, 0.1, mat);
    const sampleTeTip = (pivot: THREE.Group, rx: number): THREE.Vector3 => {
      pivot.rotation.x = rx;
      let childMesh: THREE.Mesh | null = null;
      pivot.traverse((o) => {
        if (o instanceof THREE.Mesh) childMesh = o;
      });
      const mesh = childMesh!;
      const pos = mesh.geometry.attributes.position;
      let bestZ = -Infinity;
      const best = new THREE.Vector3();
      const tmp = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        tmp
          .set(pos.getX(i), pos.getY(i), pos.getZ(i))
          .applyQuaternion(mesh.quaternion)
          .add(mesh.position)
          .applyQuaternion(pivot.quaternion)
          .add(pivot.position);
        if (tmp.z > bestZ) {
          bestZ = tmp.z;
          best.copy(tmp);
        }
      }
      return best;
    };
    const rNeutral = sampleTeTip(rightFlap, 0);
    const lNeutral = sampleTeTip(leftFlap, 0);
    expect(rNeutral.z).toBeGreaterThan(2.4);
    expect(lNeutral.z).toBeGreaterThan(2.4);
    expect(sampleTeTip(rightFlap, 0.35).y).toBeLessThan(rNeutral.y - 0.1);
    expect(sampleTeTip(leftFlap, 0.35).y).toBeLessThan(lNeutral.y - 0.1);

    // disposeObjectTree handles Sprite guard, Material[], InstancedMesh, and shared-geometry deduplication
    const spriteMat = new THREE.SpriteMaterial();
    const sprite = new THREE.Sprite(spriteMat);
    const spriteGeo = (sprite as unknown as { geometry: THREE.BufferGeometry }).geometry;
    const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
    const matA = new THREE.MeshBasicMaterial();
    const matB = new THREE.MeshBasicMaterial();
    const instMat = new THREE.MeshBasicMaterial();
    const instGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    const instMesh = new THREE.InstancedMesh(instGeo, instMat, 2);
    const multiMesh = new THREE.Mesh(sharedGeo, [matA, matB] as unknown as THREE.Material);
    const dupMesh = new THREE.Mesh(sharedGeo, matA);
    const disposeRoot = new THREE.Group();
    disposeRoot.add(sprite, multiMesh, dupMesh, instMesh);
    let spriteGeoDisposed = 0;
    let sharedGeoDisposed = 0;
    let spriteMatDisposed = 0;
    let matADisposed = 0;
    let matBDisposed = 0;
    let instDisposed = 0;
    const countDispose = (obj: { dispose(): void }, bump: () => void) => {
      const orig = obj.dispose.bind(obj);
      obj.dispose = () => {
        bump();
        orig();
      };
    };
    countDispose(spriteGeo, () => spriteGeoDisposed++);
    countDispose(sharedGeo, () => sharedGeoDisposed++);
    countDispose(spriteMat, () => spriteMatDisposed++);
    countDispose(matA, () => matADisposed++);
    countDispose(matB, () => matBDisposed++);
    countDispose(instMesh, () => instDisposed++);
    disposeObjectTree(disposeRoot);
    disposeObjectTree(root);
    expect(spriteGeoDisposed).toBe(0);
    expect(sharedGeoDisposed).toBe(1);
    expect(spriteMatDisposed).toBe(1);
    expect(matADisposed).toBe(1);
    expect(matBDisposed).toBe(1);
    expect(instDisposed).toBe(1);
  });
});
