import { afterEach, describe, expect, test } from 'bun:test';
import { createAudio } from '../src/audio';

interface MockAudioContextHandle {
  readonly createdCount: number;
  readonly resumeCount: number;
  readonly masterGainTargets: number[];
  setState(next: 'suspended' | 'running'): void;
}

function installMockAudioWindow(): MockAudioContextHandle {
  let createdCount = 0;
  let resumeCount = 0;
  let ctxState: 'suspended' | 'running' = 'suspended';
  const masterGainTargets: number[] = [];
  let isFirstGain = true;

  function makeParam(initial = 0) {
    return {
      value: initial,
      setTargetAtTime(target: number) {
        if (this === masterGainParam) {
          masterGainTargets.push(target);
        }
        this.value = target;
      },
      setValueAtTime(target: number) {
        this.value = target;
      },
      exponentialRampToValueAtTime(target: number) {
        this.value = target;
      },
    };
  }

  let masterGainParam: ReturnType<typeof makeParam> | null = null;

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

    createBuffer(_channels: number, length: number) {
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

  test('starts muted by default and toggles cleanly without window', () => {
    delete (globalThis as unknown as { window?: unknown }).window;
    const audio = createAudio();
    expect(audio.isMuted()).toBe(true);

    audio.unlock();
    expect(audio.isMuted()).toBe(true);

    expect(audio.toggleMute()).toBe(false);
    expect(audio.isMuted()).toBe(false);

    audio.reset();
    expect(audio.isMuted()).toBe(false);

    expect(audio.toggleMute()).toBe(true);
    expect(audio.isMuted()).toBe(true);
    audio.dispose();
  });

  test('defers AudioContext creation while muted and initializes/resumes when toggled on', () => {
    const mock = installMockAudioWindow();
    const audio = createAudio();

    expect(audio.isMuted()).toBe(true);
    audio.unlock();
    expect(mock.createdCount).toBe(0);
    expect(mock.resumeCount).toBe(0);

    // Toggling sound on creates and resumes the AudioContext and sets unmuted gain
    expect(audio.toggleMute()).toBe(false);
    expect(audio.isMuted()).toBe(false);
    expect(mock.createdCount).toBe(1);
    expect(mock.resumeCount).toBe(1);
    expect(mock.masterGainTargets.at(-1)).toBe(0.35);

    // Toggling sound off mutes master gain
    expect(audio.toggleMute()).toBe(true);
    expect(audio.isMuted()).toBe(true);
    expect(mock.masterGainTargets.at(-1)).toBe(0);

    // Toggling back on resumes if suspended without recreating the graph
    mock.setState('suspended');
    expect(audio.toggleMute()).toBe(false);
    expect(mock.createdCount).toBe(1);
    expect(mock.resumeCount).toBe(2);
    expect(mock.masterGainTargets.at(-1)).toBe(0.35);

    audio.dispose();
  });
});
