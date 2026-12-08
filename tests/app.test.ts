import { afterEach, describe, expect, test } from 'bun:test';
import { createAudio } from '../src/audio';

function installMockAudioWindow() {
  let createdCount = 0;
  let resumeCount = 0;
  let ctxState: 'suspended' | 'running' = 'suspended';
  let masterGainParam: ReturnType<typeof makeParam> | null = null;
  const masterGainTargets: number[] = [];
  let isFirstGain = true;

  function makeParam(initial = 0) {
    return {
      value: initial,
      setTargetAtTime(t: number) {
        if (this === masterGainParam) masterGainTargets.push(t);
        this.value = t;
      },
      setValueAtTime(t: number) {
        this.value = t;
      },
      exponentialRampToValueAtTime(t: number) {
        this.value = t;
      },
    };
  }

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
      const gain = makeParam(0);
      if (isFirstGain) {
        isFirstGain = false;
        masterGainParam = gain;
      }
      return { gain, connect() {} };
    }
    createBiquadFilter() {
      return { type: 'lowpass', frequency: makeParam(0), Q: makeParam(0), connect() {} };
    }
    createOscillator() {
      return { type: 'sine', frequency: makeParam(0), connect() {}, start() {}, stop() {} };
    }
    createBuffer(_c: number, length: number) {
      const buf = new Float32Array(length);
      return { getChannelData: () => buf };
    }
    createBufferSource() {
      return { buffer: null, loop: false, connect() {}, start() {}, stop() {} };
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
    masterGainTargets,
    setState(next: 'suspended' | 'running') {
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

    expect(audio.toggleMute()).toBe(true);
    expect(mock.masterGainTargets.at(-1)).toBe(0);

    mock.setState('suspended');
    expect(audio.toggleMute()).toBe(false);
    expect(mock.createdCount).toBe(1);
    expect(mock.resumeCount).toBe(2);
    audio.dispose();
  });
});

describe('HTML, security & bundle contract', () => {
  test('DOM element IDs match HTML, strict CSP/no-innerHTML hold, and production build succeeds', async () => {
    const [html, css, hudSrc, mainSrc] = await Promise.all([
      Bun.file('index.html').text(),
      Bun.file('src/style.css').text(),
      Bun.file('src/hud.ts').text(),
      Bun.file('src/main.ts').text(),
    ]);

    const ids = new Set<string>();
    for (const m of hudSrc.matchAll(/getEl(?:<[^>]+>)?\('([^']+)'\)/g)) ids.add(m[1]);
    for (const m of mainSrc.matchAll(/(?:getElementById|bindHudButton)\('([^']+)'/g)) ids.add(m[1]);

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
    const unsafeSinkRe = /\b(innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\s*\(|\beval\s*\(|new\s+Function\s*\(/;
    const allSrc = await Promise.all(srcFiles.map((f) => Bun.file(`src/${f}`).text()));
    for (const body of allSrc) {
      expect(unsafeSinkRe.test(body)).toBe(false);
    }

    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="./logo.svg" />');
    expect(html).toContain('SOUND: OFF');
    expect(html).toContain('id="hud-fuel-alert"');
    expect(html).toContain('id="hud-gun-ammo"');
    expect(html).toContain('id="hud-clean"');
    expect(html).toContain('id="hud-restore"');
    expect(css).toContain('.hud.clean-view .gauge-cluster-left');
    expect(css).toContain('.hud.clean-view .gauge-cluster-right');
    expect(css).toContain('.hud.clean-view .hud-compass');
    expect(css).toContain('.hud.clean-view .hud-minimap');
    expect(css).toContain('.hud.clean-view .hud-top');
    const hudTopBlock = css.match(/\.hud-top\s*\{[^}]+\}/)?.[0] ?? '';
    expect(hudTopBlock).toContain('flex-wrap: nowrap');
    expect(html).toContain('class="hud-top-group"');
    expect(mainSrc).toContain('let ghostEnabled = false;');
    expect(mainSrc).toContain('let cleanView = false;');
    expect(mainSrc).toContain("'F1'");

    const result = await Bun.build({ entrypoints: ['index.html'], minify: true });
    expect(result.success).toBe(true);
    expect(result.outputs.length).toBeGreaterThanOrEqual(4);
    expect(result.outputs.some((o) => o.path.endsWith('.svg'))).toBe(true);
  });
});
