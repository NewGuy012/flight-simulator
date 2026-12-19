import { afterEach, describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { createAudio } from '../src/audio';
import { createSidewinderGeometries } from '../src/effects';
import {
  createBlackbirdModel,
  createHornetModel,
  createJetModel,
  createLoftedFuselage,
  createSweptControlSurface,
  createTaperedAirfoilWing,
  createVtolModel,
} from '../src/jetVisuals';
import { createNavLightMaterials, disposeObjectTree, pushRibbonQuad } from '../src/meshUtils';
import { createInitialState } from '../src/physics';
import { createStormCellState } from '../src/storm';
import { AIRFIELDS } from '../src/terrain';
import type { ProceduralTextures } from '../src/textures';
import { createWeaponState } from '../src/weapons';

function installMockAudioWindow() {
  let createdCount = 0;
  let resumeCount = 0;
  let disconnectCount = 0;
  let ctxState: 'suspended' | 'running' | 'interrupted' = 'suspended';
  let masterGainParam: ReturnType<typeof makeParam> | null = null;
  const masterGainTargets: number[] = [];
  const subGainTargets: number[] = [];
  const filterFreqs: number[] = [];
  const endedNodes: { onended: (() => void) | null }[] = [];
  let oscCount = 0;
  let isFirstGain = true;

  function makeParam(initial = 0, trackSub = false) {
    return {
      value: initial,
      setTargetAtTime(t: number) {
        if (!Number.isFinite(t)) throw new Error(`Non-finite target: ${t}`);
        if (this === masterGainParam) masterGainTargets.push(t);
        else if (trackSub) subGainTargets.push(t);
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
        frequency: makeParam(0),
        onended: null as (() => void) | null,
        connect() {},
        disconnect,
        start() {},
        stop() {},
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
        stop() {},
      };
      endedNodes.push(node);
      return node;
    }
    resume() {
      resumeCount++;
      ctxState = 'running';
      return Promise.resolve();
    }
    close() {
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
    get disconnectCount() {
      return disconnectCount;
    },
    get oscCount() {
      return oscCount;
    },
    masterGainTargets,
    subGainTargets,
    filterFreqs,
    flushEnded() {
      for (const n of endedNodes) n.onended?.();
    },
    setState(next: 'suspended' | 'running' | 'interrupted') {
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

  test('starts muted, defers AudioContext until toggled on, resumes, and handles SFX safely', () => {
    delete (globalThis as unknown as { window?: unknown }).window;
    const headless = createAudio();
    expect(headless.isMuted()).toBe(true);
    headless.unlock();
    expect(headless.toggleMute()).toBe(false);
    headless.dispose();

    const mock = installMockAudioWindow();
    const audio = createAudio();
    audio.unlock();
    expect(mock.createdCount).toBe(0);

    expect(audio.toggleMute()).toBe(false);
    expect(mock.createdCount).toBe(1);
    expect(mock.resumeCount).toBe(1);
    expect(mock.masterGainTargets.at(-1)).toBe(0.35);

    // One-shot SFX accept non-finite inputs without throwing
    audio.playMissileLaunch();
    audio.playTurretShot();
    audio.playFlarePop();
    audio.playCanopyBlow();
    audio.playEjectRocket();
    audio.playChuteOpen();
    audio.playWaterDrop();
    audio.playFireExtinguished();
    audio.playThunder(1200, 0.8);
    audio.playThunder(Number.NaN, Number.NaN);
    audio.playExplosion(Number.NaN, false);
    audio.playExplosion(200, true);
    audio.playBirdScatter();
    audio.playStuntChime();
    audio.playSonicBoom();
    audio.playRadioSquelch();
    audio.playCautionChime();
    audio.playFireBottle();
    audio.playBellyScrape();
    audio.playRefuelConnect();
    audio.playRefuelComplete();
    audio.playCatapultLaunch();
    audio.playFireworkPop(0.2);
    audio.playFireworkPop(Number.NaN);
    audio.playCameraShutter();
    audio.playFoghorn();
    audio.playWhaleSong();
    audio.playMonolithHum();
    audio.playMorsePing();

    expect(audio.toggleMute()).toBe(true);
    expect(mock.masterGainTargets.at(-1)).toBe(0);

    mock.setState('suspended');
    expect(audio.toggleMute()).toBe(false);
    expect(mock.createdCount).toBe(1);
    expect(mock.resumeCount).toBe(2);

    // Safari iOS 'interrupted' AudioContext state resumes cleanly on user unlock
    mock.setState('interrupted');
    audio.unlock();
    expect(mock.resumeCount).toBe(3);
    audio.dispose();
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
    weapons.missileWarning = true;
    const storm = createStormCellState(true);
    storm.inRain = true;
    storm.intensityAtPlayer = 0.8;

    expect(audio.toggleMute()).toBe(false);
    jet.gStrain = 0.75;
    jet.aglFeet = 60;
    jet.vsiFpm = -2000;
    audio.update(jet, false, 0.05, weapons, undefined, undefined, storm, true, undefined, 1.25);
    expect(mock.masterGainTargets.at(-1)).toBeCloseTo(0.35, 2);

    // Malformed non-finite flight telemetry clamps safely without feeding NaN to WebAudio params
    jet.airspeedKnots = Number.NaN;
    jet.altitudeFeet = Number.POSITIVE_INFINITY;
    jet.gForce = Number.NaN;
    jet.gStrain = Number.NaN;
    jet.throttle = Number.NaN;
    jet.aglFeet = 15;
    audio.update(jet, false, 0.05, weapons, undefined, undefined, storm, false, undefined, Number.NaN);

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

    const srcFiles = [...new Bun.Glob('*.ts').scanSync('src')];
    expect(srcFiles.length).toBeGreaterThan(15);
    const unsafeSinkRe =
      /\b(innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\s*\(|\beval\s*\(|new\s+Function\s*\(/;
    const allSrc = await Promise.all(srcFiles.map((f) => Bun.file(`src/${f}`).text()));
    for (const body of allSrc) {
      expect(unsafeSinkRe.test(body)).toBe(false);
    }

    // GLSL shaders must never use inverted numeric smoothstep(a, b, x) with a >= b
    const [shadersSrc, worldSrc] = await Promise.all([
      Bun.file('src/shaders.ts').text(),
      Bun.file('src/world.ts').text(),
    ]);
    const glslSmoothsteps = [
      ...shadersSrc.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g),
      ...worldSrc.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g),
    ];
    expect(glslSmoothsteps.length).toBeGreaterThan(15);
    for (const m of glslSmoothsteps) {
      expect(Number(m[1])).toBeLessThan(Number(m[2]));
    }

    const result = await Bun.build({ entrypoints: ['index.html'], minify: true });
    expect(result.success).toBe(true);
    expect(result.outputs.length).toBeGreaterThanOrEqual(4);
    expect(result.outputs.some((o) => o.path.endsWith('.svg'))).toBe(true);
  });

  test('jet procedural geometry helpers and all 4 jet models satisfy finite bounds and cockpit contracts', () => {
    const checkGeo = (geo: THREE.BufferGeometry) => {
      const pos = geo.attributes.position;
      const norm = geo.attributes.normal;
      expect(pos.count).toBeGreaterThan(12);
      expect(norm.count).toBe(pos.count);
      for (let i = 0; i < pos.count; i++) {
        expect(Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i))).toBe(true);
        expect(Number.isFinite(norm.getX(i) + norm.getY(i) + norm.getZ(i))).toBe(true);
      }
      geo.dispose();
    };

    checkGeo(
      createLoftedFuselage(
        [
          { z: -4, y: 0, rx: 0.05, ry: 0.05 },
          { z: 0, y: 0.1, rx: 0.9, ry: 0.5, chine: 0.3, flatBot: 0.6, spineH: 0.12 },
          { z: 4, y: 0, rx: 0.6, ry: 0.45 },
        ],
        16,
        true,
      ),
    );
    checkGeo(
      createTaperedAirfoilWing([
        { x: 0.8, y: 0, zLe: -2, zTe: 2, thick: 0.28 },
        { x: 5.0, y: 0, zLe: 1, zTe: 2, thick: 0.07 },
      ]),
    );

    const stubTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const textures = {
      aircraftPanelBump: stubTex,
      aircraftPanelRoughness: stubTex,
      stealthPanelBump: stubTex,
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
      let childMesh: (THREE.Mesh & { geometry: THREE.BufferGeometry }) | null = null;
      pivot.traverse((o) => {
        if (o instanceof THREE.Mesh) childMesh = o as THREE.Mesh & { geometry: THREE.BufferGeometry };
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

    // disposeObjectTree disposes mesh geometry & materials but preserves Sprite shared internal geometry
    const spriteMat = new THREE.SpriteMaterial();
    const sprite = new THREE.Sprite(spriteMat);
    const spriteGeo = (sprite as unknown as { geometry: THREE.BufferGeometry }).geometry;
    const meshGeo = new THREE.BoxGeometry(1, 1, 1);
    const meshMat = new THREE.MeshBasicMaterial();
    const disposeRoot = new THREE.Group();
    disposeRoot.add(sprite, new THREE.Mesh(meshGeo, meshMat));
    let spriteGeoDisposed = 0;
    let meshGeoDisposed = 0;
    let spriteMatDisposed = 0;
    const origSpriteGeoDispose = spriteGeo.dispose.bind(spriteGeo);
    spriteGeo.dispose = () => {
      spriteGeoDisposed++;
      origSpriteGeoDispose();
    };
    const origMeshGeoDispose = meshGeo.dispose.bind(meshGeo);
    meshGeo.dispose = () => {
      meshGeoDisposed++;
      origMeshGeoDispose();
    };
    const origSpriteMatDispose = spriteMat.dispose.bind(spriteMat);
    spriteMat.dispose = () => {
      spriteMatDisposed++;
      origSpriteMatDispose();
    };
    disposeObjectTree(disposeRoot);
    disposeObjectTree(root);
    expect(spriteGeoDisposed).toBe(0);
    expect(meshGeoDisposed).toBe(1);
    expect(spriteMatDisposed).toBe(1);
  });
});
