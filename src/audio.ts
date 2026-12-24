import { computeThrottleSplit, getAircraftDef, isJetClass } from './aircraft';
import type { EjectionState } from './ejection';
import type { FailureState } from './failures';
import type { FirefightingState } from './firefighting';
import { clamp } from './math';
import type { FlightState } from './physics';
import type { StormCellState } from './storm';
import { getTerrainHeight } from './terrain';
import type { WeaponSystemState } from './weapons';

interface AudioController {
  unlock(): void;
  update(
    state: FlightState,
    paused: boolean,
    dt: number,
    weapons?: WeaponSystemState,
    eject?: EjectionState,
    firefighting?: FirefightingState,
    storm?: StormCellState,
    inCockpit?: boolean,
    failures?: FailureState,
    dopplerFactor?: number,
  ): void;
  playMissileLaunch(): void;
  playTurretShot(): void;
  playFlarePop(): void;
  playCanopyBlow(): void;
  playEjectRocket(): void;
  playChuteOpen(): void;
  playWaterDrop(): void;
  playFireExtinguished(): void;
  playThunder(distanceMeters: number, intensity: number): void;
  playExplosion(distanceMeters: number, isWater: boolean): void;
  playBirdScatter(): void;
  playStuntChime(): void;
  playSonicBoom(): void;
  playRadioSquelch(): void;
  playCautionChime(): void;
  playFireBottle(): void;
  playBellyScrape(): void;
  playRefuelConnect(): void;
  playRefuelComplete(): void;
  playCatapultLaunch(): void;
  playFireworkPop(delaySec?: number): void;
  playCameraShutter(): void;
  playFoghorn(): void;
  playWhaleSong(): void;
  playMonolithHum(): void;
  playMorsePing(): void;
  toggleMute(): boolean;
  isMuted(): boolean;
  reset(): void;
  dispose(): void;
}

interface AudioGraph {
  ctx: AudioContext;
  master: GainNode;
  noiseBuffer: AudioBuffer;
  engineOsc1: OscillatorNode;
  engineOsc2: OscillatorNode;
  engineFilter: BiquadFilterNode;
  engineGain: GainNode;
  jetWhineOsc1: OscillatorNode;
  jetWhineOsc2: OscillatorNode;
  jetWhineFilter: BiquadFilterNode;
  jetWhineGain: GainNode;
  jetRoarFilter: BiquadFilterNode;
  jetRoarGain: GainNode;
  jetAbOsc: OscillatorNode;
  jetAbGain: GainNode;
  windGain: GainNode;
  windFilter: BiquadFilterNode;
  scoopGain: GainNode;
  rainGain: GainNode;
  rainFilter: BiquadFilterNode;
  strainGain: GainNode;
  strainFilter: BiquadFilterNode;
  stallGain: GainNode;
  stallOsc: OscillatorNode;
  seekerOsc: OscillatorNode;
  seekerGain: GainNode;
  noiseNode: AudioBufferSourceNode;
}

interface ToneOpts {
  type: OscillatorType;
  f0: number;
  f1?: number;
  g0: number;
  dur: number;
  delay?: number;
  stopPad?: number;
}

interface NoiseOpts {
  filterType: BiquadFilterType;
  f0: number;
  f1?: number;
  q?: number;
  g0: number;
  dur: number;
  delay?: number;
  stopPad?: number;
}

function safePos(v: number | undefined, fallback = 0): number {
  return v !== undefined && Number.isFinite(v) && v >= 0 ? v : fallback;
}

function clampAudioFreq(ctx: AudioContext, freq: number): number {
  const nyquist = Math.max(100, ctx.sampleRate * 0.49);
  return clamp(safePos(freq, 1), 1, nyquist);
}

function createOneShotGain(g: AudioGraph, startAt: number, g0: number, dur: number): GainNode {
  const gain = g.ctx.createGain();
  gain.gain.setValueAtTime(Math.max(0.001, safePos(g0, 0.001)), startAt);
  gain.gain.exponentialRampToValueAtTime(0.001, startAt + dur);
  gain.connect(g.master);
  return gain;
}

function playTone(g: AudioGraph, opts: ToneOpts): void {
  const dur = Math.max(0.01, safePos(opts.dur, 0.05));
  const now = g.ctx.currentTime + safePos(opts.delay);
  const osc = g.ctx.createOscillator();
  const gain = createOneShotGain(g, now, opts.g0, dur);
  osc.type = opts.type;
  osc.frequency.setValueAtTime(clampAudioFreq(g.ctx, opts.f0), now);
  if (opts.f1 !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(clampAudioFreq(g.ctx, opts.f1), now + dur);
  }
  osc.connect(gain);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
  osc.start(now);
  osc.stop(now + dur + safePos(opts.stopPad, 0.02));
}

function playNoise(g: AudioGraph, opts: NoiseOpts): void {
  const dur = Math.max(0.01, safePos(opts.dur, 0.05));
  const now = g.ctx.currentTime + safePos(opts.delay);
  const src = g.ctx.createBufferSource();
  src.buffer = g.noiseBuffer;
  const flt = g.ctx.createBiquadFilter();
  flt.type = opts.filterType;
  flt.frequency.setValueAtTime(clampAudioFreq(g.ctx, opts.f0), now);
  if (opts.q !== undefined && Number.isFinite(opts.q)) flt.Q.value = Math.max(0.01, opts.q);
  if (opts.f1 !== undefined) {
    flt.frequency.exponentialRampToValueAtTime(clampAudioFreq(g.ctx, opts.f1), now + dur);
  }
  const gain = createOneShotGain(g, now, opts.g0, dur);
  src.connect(flt);
  flt.connect(gain);
  src.onended = () => {
    src.disconnect();
    flt.disconnect();
    gain.disconnect();
  };
  src.start(now);
  src.stop(now + dur + safePos(opts.stopPad, 0.04));
}

const _paramCache = new WeakMap<AudioParam, number>();

function setParamTarget(param: AudioParam, value: number, now: number, tc: number, eps: number, force = false): void {
  if (!force) {
    const prev = _paramCache.get(param);
    if (prev !== undefined && Math.abs(prev - value) <= eps) return;
  }
  _paramCache.set(param, value);
  param.setTargetAtTime(value, now, tc);
}

function silenceContinuousGains(g: AudioGraph, now: number, tc = 0.04): void {
  for (const node of [
    g.engineGain,
    g.jetWhineGain,
    g.jetRoarGain,
    g.jetAbGain,
    g.windGain,
    g.scoopGain,
    g.rainGain,
    g.strainGain,
    g.stallGain,
    g.seekerGain,
  ]) {
    setParamTarget(node.gain, 0, now, tc, 0.001, true);
  }
}

const RADAR_ALT_CALLOUTS_FT = [50, 40, 30, 20, 10] as const;

export function createAudio(): AudioController {
  let graph: AudioGraph | null = null;
  let muted = true;
  let silencedAll = true;
  let muteSuspendTimer: ReturnType<typeof setTimeout> | null = null;
  let wasOnGround = true;
  let wasCrashed = false;
  let stallTimer = 0;
  let seekerTimer = 0;
  let rwrTimer = 0;
  let fireBellTimer = 0;
  let strainTimer = 0;
  let prevAglFt = 0;
  let gpwsPullUpCd = 0;
  const _audioThrottleSplit = { dryFrac: 0, abFrac: 0 };

  function clearMuteSuspendTimer(): void {
    if (muteSuspendTimer !== null) {
      clearTimeout(muteSuspendTimer);
      muteSuspendTimer = null;
    }
  }

  function initGraph(): void {
    if (graph || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioCtx();
      const master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.35;
      master.connect(ctx.destination);

      const makeChannel = (type: BiquadFilterType, freq: number, q?: number) => {
        const filter = ctx!.createBiquadFilter();
        filter.type = type;
        filter.frequency.value = freq;
        if (q !== undefined) filter.Q.value = q;
        const gain = ctx!.createGain();
        gain.gain.value = 0;
        filter.connect(gain);
        gain.connect(master);
        return { filter, gain };
      };

      const startOsc = (type: OscillatorType, freq: number, target: AudioNode): OscillatorNode => {
        const osc = ctx!.createOscillator();
        osc.type = type;
        osc.frequency.value = freq;
        osc.connect(target);
        osc.start();
        return osc;
      };

      const bufferSize = ctx.sampleRate * 2;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer;
      noise.loop = true;

      const { filter: engineFilter, gain: engineGain } = makeChannel('lowpass', 180);
      const engineOsc1 = startOsc('sawtooth', 46, engineFilter);
      const engineOsc2 = startOsc('triangle', 92, engineFilter);

      const { filter: windFilter, gain: windGain } = makeChannel('bandpass', 650, 0.7);
      const { filter: jetRoarFilter, gain: jetRoarGain } = makeChannel('lowpass', 340, 0.8);
      const { filter: scoopFilter, gain: scoopGain } = makeChannel('bandpass', 920, 0.9);
      const { filter: rainFilter, gain: rainGain } = makeChannel('bandpass', 1550, 0.6);
      const { filter: strainFilter, gain: strainGain } = makeChannel('bandpass', 420, 1.4);
      noise.connect(windFilter);
      noise.connect(jetRoarFilter);
      noise.connect(scoopFilter);
      noise.connect(rainFilter);
      noise.connect(strainFilter);
      noise.start();

      const { filter: jetWhineFilter, gain: jetWhineGain } = makeChannel('bandpass', 520, 2.0);
      const jetWhineOsc1 = startOsc('sine', 380, jetWhineFilter);
      const jetWhineOsc2 = startOsc('triangle', 570, jetWhineFilter);

      const { filter: jetAbFilter, gain: jetAbGain } = makeChannel('lowpass', 145);
      const jetAbOsc = startOsc('sawtooth', 68, jetAbFilter);

      const stallGain = ctx.createGain();
      stallGain.gain.value = 0;
      stallGain.connect(master);
      const stallOsc = startOsc('square', 1040, stallGain);

      const { filter: seekerFilter, gain: seekerGain } = makeChannel('bandpass', 900, 1.6);
      const seekerOsc = startOsc('sawtooth', 480, seekerFilter);

      graph = {
        ctx,
        master,
        noiseBuffer,
        engineOsc1,
        engineOsc2,
        engineFilter,
        engineGain,
        jetWhineOsc1,
        jetWhineOsc2,
        jetWhineFilter,
        jetWhineGain,
        jetRoarFilter,
        jetRoarGain,
        jetAbOsc,
        jetAbGain,
        windGain,
        windFilter,
        scoopGain,
        rainGain,
        rainFilter,
        strainGain,
        strainFilter,
        stallGain,
        stallOsc,
        seekerOsc,
        seekerGain,
        noiseNode: noise,
      };
    } catch {
      if (ctx) void ctx.close().catch(() => {});
    }
  }

  function getActiveGraph(): AudioGraph | null {
    return graph && !muted && graph.ctx.state === 'running' ? graph : null;
  }

  function ensureRunningGraph(): void {
    if (graph && graph.ctx.state === 'closed') {
      graph = null;
    }
    initGraph();
    if (graph && graph.ctx.state !== 'running' && graph.ctx.state !== 'closed') {
      void graph.ctx.resume().catch(() => {});
    }
  }

  return {
    unlock(): void {
      if (!muted) ensureRunningGraph();
    },

    playMissileLaunch(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'triangle', f0: 160, f1: 36, g0: 0.32, dur: 0.25 });
      playNoise(g, { filterType: 'bandpass', f0: 1650, f1: 420, q: 0.85, g0: 0.3, dur: 1.08 });
    },

    playExplosion(distanceMeters: number, isWater: boolean): void {
      const g = getActiveGraph();
      if (!g) return;
      const atten = clamp(1 / (1 + safePos(distanceMeters) * 0.0024), 0.1, 1.0);
      if (isWater) {
        playNoise(g, { filterType: 'bandpass', f0: 1150, f1: 260, q: 0.7, g0: 0.3 * atten, dur: 0.88 });
        return;
      }
      playTone(g, { type: 'sawtooth', f0: 92, f1: 24, g0: 0.36 * atten, dur: 0.58 });
      playNoise(g, { filterType: 'lowpass', f0: 420, f1: 85, g0: 0.34 * atten, dur: 1.14 });
    },

    playBirdScatter(): void {
      const g = getActiveGraph();
      if (!g) return;
      playNoise(g, { filterType: 'bandpass', f0: 1400, q: 1.6, g0: 0.055, dur: 0.28, stopPad: 0.02 });
      for (let i = 0; i < 2; i++) {
        playTone(g, {
          type: 'sine',
          f0: 2200 + i * 260,
          f1: 1480 + i * 180,
          g0: 0.032,
          dur: 0.095,
          delay: i * 0.11,
          stopPad: 0.015,
        });
      }
    },

    playStuntChime(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sine', f0: 880, g0: 0.09, dur: 0.18 });
      playTone(g, { type: 'sine', f0: 1320, g0: 0.09, dur: 0.18, delay: 0.08 });
    },

    playSonicBoom(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'triangle', f0: 115, f1: 28, g0: 0.28, dur: 0.29 });
      playTone(g, { type: 'triangle', f0: 115, f1: 28, g0: 0.28, dur: 0.29, delay: 0.08 });
      playNoise(g, { filterType: 'lowpass', f0: 340, f1: 75, g0: 0.24, dur: 0.47 });
    },

    playRadioSquelch(): void {
      const g = getActiveGraph();
      if (!g) return;
      playNoise(g, { filterType: 'bandpass', f0: 1950, q: 2.4, g0: 0.06, dur: 0.045, stopPad: 0.01 });
      playTone(g, { type: 'sine', f0: 1180, g0: 0.04, dur: 0.06, delay: 0.03, stopPad: 0.01 });
    },

    playTurretShot(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sawtooth', f0: 240, f1: 85, g0: 0.085, dur: 0.05, stopPad: 0.01 });
      playNoise(g, { filterType: 'bandpass', f0: 1550, f1: 680, q: 1.4, g0: 0.095, dur: 0.04, stopPad: 0.01 });
    },

    playFlarePop(): void {
      const g = getActiveGraph();
      if (!g) return;
      for (let i = 0; i < 2; i++) {
        const delay = i * 0.055;
        playTone(g, { type: 'triangle', f0: 290, f1: 95, g0: 0.14, dur: 0.06, delay, stopPad: 0.015 });
        playNoise(g, { filterType: 'bandpass', f0: 2400, f1: 1100, q: 1.3, g0: 0.12, dur: 0.18, delay, stopPad: 0.02 });
      }
    },

    playCanopyBlow(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sawtooth', f0: 210, f1: 54, g0: 0.34, dur: 0.14, stopPad: 0.02 });
      playNoise(g, { filterType: 'highpass', f0: 950, f1: 280, q: 0.8, g0: 0.28, dur: 0.26, stopPad: 0.03 });
    },

    playEjectRocket(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'triangle', f0: 140, f1: 48, g0: 0.32, dur: 0.35, stopPad: 0.02 });
      playNoise(g, { filterType: 'bandpass', f0: 1200, f1: 380, q: 0.7, g0: 0.34, dur: 0.88, stopPad: 0.04 });
    },

    playChuteOpen(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sine', f0: 135, f1: 42, g0: 0.24, dur: 0.16, stopPad: 0.02 });
      playNoise(g, { filterType: 'bandpass', f0: 680, f1: 240, q: 0.9, g0: 0.26, dur: 0.3, stopPad: 0.03 });
    },

    playWaterDrop(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sine', f0: 210, f1: 85, g0: 0.14, dur: 0.25, stopPad: 0.02 });
      playNoise(g, { filterType: 'bandpass', f0: 1350, f1: 480, q: 0.75, g0: 0.24, dur: 1.15, stopPad: 0.04 });
    },

    playFireExtinguished(): void {
      const g = getActiveGraph();
      if (!g) return;
      playNoise(g, { filterType: 'highpass', f0: 1800, f1: 700, q: 1.1, g0: 0.18, dur: 0.48, stopPad: 0.03 });
      playTone(g, { type: 'sine', f0: 740, g0: 0.09, dur: 0.16, delay: 0.05 });
      playTone(g, { type: 'sine', f0: 1110, g0: 0.09, dur: 0.2, delay: 0.14 });
    },

    playThunder(distanceMeters: number, intensity: number): void {
      const g = getActiveGraph();
      if (!g) return;
      const atten = clamp(
        (1 / (1 + safePos(distanceMeters) * 0.0005)) * clamp(safePos(intensity, 0.5), 0.15, 1),
        0.08,
        1,
      );
      playTone(g, { type: 'sawtooth', f0: 78, f1: 24, g0: 0.34 * atten, dur: 0.9, stopPad: 0.05 });
      playNoise(g, { filterType: 'lowpass', f0: 360, f1: 72, q: 0.7, g0: 0.38 * atten, dur: 1.85, stopPad: 0.08 });
    },

    playCautionChime(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'triangle', f0: 784, g0: 0.14, dur: 0.11 });
      playTone(g, { type: 'triangle', f0: 523, g0: 0.14, dur: 0.14, delay: 0.12 });
    },

    playFireBottle(): void {
      const g = getActiveGraph();
      if (!g) return;
      playNoise(g, { filterType: 'highpass', f0: 1650, f1: 580, q: 0.9, g0: 0.24, dur: 0.55, stopPad: 0.03 });
      playTone(g, { type: 'sine', f0: 580, f1: 860, g0: 0.09, dur: 0.18, delay: 0.06 });
    },

    playBellyScrape(): void {
      const g = getActiveGraph();
      if (!g) return;
      playNoise(g, { filterType: 'bandpass', f0: 1400, f1: 420, q: 1.2, g0: 0.28, dur: 0.75, stopPad: 0.04 });
      playTone(g, { type: 'sawtooth', f0: 140, f1: 55, g0: 0.18, dur: 0.45 });
    },

    playRefuelConnect(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'triangle', f0: 210, f1: 110, g0: 0.16, dur: 0.09, stopPad: 0.02 });
      playTone(g, { type: 'sine', f0: 660, g0: 0.08, dur: 0.1, delay: 0.05 });
    },

    playRefuelComplete(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sine', f0: 784, g0: 0.09, dur: 0.14 });
      playTone(g, { type: 'sine', f0: 1046, g0: 0.09, dur: 0.18, delay: 0.09 });
    },

    playCatapultLaunch(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sawtooth', f0: 110, f1: 42, g0: 0.24, dur: 0.35 });
      playNoise(g, { filterType: 'highpass', f0: 1500, f1: 520, q: 0.8, g0: 0.28, dur: 1.15, stopPad: 0.04 });
    },

    playFireworkPop(delaySec = 0): void {
      const g = getActiveGraph();
      if (!g) return;
      const d = safePos(delaySec);
      playTone(g, { type: 'triangle', f0: 260, f1: 68, g0: 0.14, dur: 0.14, delay: d });
      playNoise(g, {
        filterType: 'bandpass',
        f0: 2200,
        f1: 750,
        q: 1.1,
        g0: 0.16,
        dur: 0.28,
        delay: d + 0.02,
        stopPad: 0.02,
      });
    },

    playCameraShutter(): void {
      const g = getActiveGraph();
      if (!g) return;
      playNoise(g, { filterType: 'highpass', f0: 2600, q: 1.8, g0: 0.14, dur: 0.028, stopPad: 0.01 });
      playNoise(g, { filterType: 'bandpass', f0: 1900, q: 1.5, g0: 0.1, dur: 0.032, delay: 0.045, stopPad: 0.01 });
    },

    playFoghorn(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sawtooth', f0: 112, f1: 108, g0: 0.11, dur: 1.35 });
      playTone(g, { type: 'triangle', f0: 140, f1: 136, g0: 0.07, dur: 1.35 });
    },

    playWhaleSong(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sine', f0: 290, f1: 175, g0: 0.06, dur: 1.1 });
      playTone(g, { type: 'sine', f0: 215, f1: 310, g0: 0.05, dur: 0.9, delay: 0.6 });
    },

    playMonolithHum(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sawtooth', f0: 130.8, g0: 0.055, dur: 2.2 });
      playTone(g, { type: 'triangle', f0: 196.0, g0: 0.055, dur: 2.2, delay: 0.1 });
      playTone(g, { type: 'sine', f0: 277.2, g0: 0.045, dur: 2.0, delay: 0.2 });
    },

    playMorsePing(): void {
      const g = getActiveGraph();
      if (!g) return;
      playTone(g, { type: 'sine', f0: 840, g0: 0.045, dur: 0.075, stopPad: 0.01 });
      playTone(g, { type: 'sine', f0: 840, g0: 0.045, dur: 0.18, delay: 0.14, stopPad: 0.01 });
    },

    update(
      state: FlightState,
      paused: boolean,
      dt: number,
      weapons?: WeaponSystemState,
      eject?: EjectionState,
      firefighting?: FirefightingState,
      storm?: StormCellState,
      inCockpit = false,
      failures?: FailureState,
      dopplerFactor = 1.0,
    ): void {
      if (!graph) {
        wasOnGround = state.onGround;
        wasCrashed = state.crashed;
        prevAglFt = safePos(state.aglFeet);
        return;
      }

      const aglFt = safePos(state.aglFeet);
      if (paused) {
        wasOnGround = state.onGround;
        wasCrashed = state.crashed;
        prevAglFt = aglFt;
      } else {
        const crashedNow = !wasCrashed && state.crashed;
        if (crashedNow) {
          const ag = getActiveGraph();
          if (ag) {
            playTone(ag, { type: 'sawtooth', f0: 120, f1: 38, g0: 0.45, dur: 0.38 });
          }
        } else if (!wasOnGround && state.onGround) {
          const ag = getActiveGraph();
          if (ag) {
            const onWater =
              !state.onCarrier &&
              Boolean(getAircraftDef(state.aircraftId).canWaterLand) &&
              getTerrainHeight(state.position.x, state.position.z) < 0;
            if (onWater) {
              playNoise(ag, { filterType: 'bandpass', f0: 920, f1: 310, q: 0.75, g0: 0.24, dur: 0.34, stopPad: 0.03 });
              playTone(ag, { type: 'sine', f0: 110, f1: 42, g0: 0.14, dur: 0.18 });
            } else {
              // Filtered tire chirp + suspension thump (+ wire snap on carrier trap)
              playNoise(ag, { filterType: 'bandpass', f0: 2350, f1: 1450, q: 1.9, g0: 0.16, dur: 0.09, stopPad: 0.02 });
              playTone(ag, { type: 'triangle', f0: 145, f1: 44, g0: 0.22, dur: 0.13 });
              if (state.arrestingWire !== null) {
                playTone(ag, { type: 'sawtooth', f0: 360, f1: 185, g0: 0.16, dur: 0.22, delay: 0.02 });
              }
            }
          }
        }
        wasOnGround = state.onGround;
        wasCrashed = state.crashed;
      }

      const {
        ctx,
        master,
        engineOsc1,
        engineOsc2,
        engineFilter,
        engineGain,
        jetWhineOsc1,
        jetWhineOsc2,
        jetWhineFilter,
        jetWhineGain,
        jetRoarFilter,
        jetRoarGain,
        jetAbOsc,
        jetAbGain,
        windGain,
        windFilter,
        scoopGain,
        rainGain,
        rainFilter,
        strainGain,
        strainFilter,
        stallGain,
        seekerOsc,
        seekerGain,
      } = graph;
      const now = ctx.currentTime;
      const safeDt = safePos(dt);
      const doppler = Number.isFinite(dopplerFactor) ? clamp(dopplerFactor, 0.55, 1.55) : 1.0;
      const pilotOut = Boolean(eject && eject.phase !== 'none');
      const active = !paused && (!state.crashed || pilotOut) && ctx.state === 'running' && !muted;

      if (!active) {
        const masterTarget = paused || muted ? 0 : 0.35;
        if (!silencedAll) {
          setParamTarget(master.gain, masterTarget, now, 0.04, 0.001, true);
          silenceContinuousGains(graph, now, 0.04);
          silencedAll = true;
        } else {
          setParamTarget(master.gain, masterTarget, now, 0.04, 0.001);
        }
        rwrTimer = 0;
        seekerTimer = 0;
        stallTimer = 0;
        fireBellTimer = 0;
        strainTimer = 0;
        prevAglFt = aglFt;
        gpwsPullUpCd = 0;
        return;
      }
      if (silencedAll) {
        setParamTarget(master.gain, 0.35, now, 0.04, 0.001, true);
        silencedAll = false;
      }

      const acDef = getAircraftDef(state.aircraftId);
      const throttle = Number.isFinite(state.throttle) ? clamp(state.throttle, 0, 1) : 0;
      const airspeedKt = safePos(state.airspeedKnots);
      const engineAtten =
        state.crashed || failures?.engineOut || state.fuel <= 0
          ? 0
          : pilotOut && eject
            ? clamp(1 / (1 + safePos(eject.pilotPos.distanceTo(state.position)) * 0.008), 0, 1)
            : 1;

      if (isJetClass(state.aircraftId)) {
        setParamTarget(engineGain.gain, 0, now, 0.04, 0.001);

        const { dryFrac: dryNorm, abFrac } = computeThrottleSplit(acDef, throttle, _audioThrottleSplit);
        const abNorm = state.afterburner ? Math.max(0.1, abFrac) : 0;
        const nozDeg = state.nozzleDeg !== undefined && Number.isFinite(state.nozzleDeg) ? state.nozzleDeg : 0;
        const liftFanBoost = acDef.vtolMaxNozzleDeg > 0 ? clamp(nozDeg / 90, 0, 1) * 145 : 0;

        const whineFreq = (360 + dryNorm * 760 + abNorm * 140 + liftFanBoost) * doppler;
        setParamTarget(jetWhineOsc1.frequency, whineFreq, now, 0.18, 0.5);
        setParamTarget(jetWhineOsc2.frequency, whineFreq * 1.505, now, 0.18, 0.5);
        setParamTarget(jetWhineFilter.frequency, whineFreq * 1.2, now, 0.18, 0.5);
        setParamTarget(jetWhineGain.gain, (0.045 + dryNorm * 0.065) * engineAtten, now, 0.12, 0.001);

        setParamTarget(jetRoarFilter.frequency, (240 + dryNorm * 420 + abNorm * 480) * doppler, now, 0.12, 0.5);
        setParamTarget(jetRoarGain.gain, (0.05 + dryNorm * 0.18 + abNorm * 0.22) * engineAtten, now, 0.1, 0.001);

        setParamTarget(jetAbOsc.frequency, (62 + abNorm * 24) * doppler, now, 0.08, 0.25);
        setParamTarget(jetAbGain.gain, (abNorm > 0 ? 0.14 + abNorm * 0.16 : 0) * engineAtten, now, 0.07, 0.001);
      } else {
        setParamTarget(jetWhineGain.gain, 0, now, 0.04, 0.001);
        setParamTarget(jetRoarGain.gain, 0, now, 0.04, 0.001);
        setParamTarget(jetAbGain.gain, 0, now, 0.04, 0.001);

        const rpmFreq = (42 + throttle * 74 + Math.min(24, airspeedKt * 0.16)) * doppler;
        setParamTarget(engineOsc1.frequency, rpmFreq, now, 0.06, 0.25);
        setParamTarget(engineOsc2.frequency, rpmFreq * 2.01, now, 0.06, 0.5);
        setParamTarget(engineFilter.frequency, (140 + throttle * 340) * doppler, now, 0.06, 0.5);
        setParamTarget(engineGain.gain, (0.11 + throttle * 0.2) * engineAtten, now, 0.06, 0.001);
      }

      const rainInt = storm?.inRain && Number.isFinite(storm.intensityAtPlayer) ? storm.intensityAtPlayer : 0;
      const rainNorm = clamp(rainInt, 0, 1);
      setParamTarget(rainFilter.frequency, inCockpit ? 2100 : 1450, now, 0.08, 1);
      setParamTarget(rainGain.gain, rainNorm * (inCockpit ? 0.14 : 0.09), now, 0.08, 0.001);

      if (pilotOut && eject) {
        const chuteSpeed = safePos(eject.pilotVel.length());
        const chuteNorm = clamp(chuteSpeed / 45, 0, 1.1);
        setParamTarget(windFilter.frequency, 480 + chuteNorm * 420, now, 0.08, 0.5);
        setParamTarget(windGain.gain, eject.phase === 'landed' ? 0.01 : 0.035 + chuteNorm * 0.12, now, 0.08, 0.001);
        setParamTarget(scoopGain.gain, 0, now, 0.04, 0.001);
        setParamTarget(strainGain.gain, 0, now, 0.04, 0.001);
        setParamTarget(stallGain.gain, 0, now, 0.02, 0.001);
        setParamTarget(seekerGain.gain, 0, now, 0.03, 0.001);
        rwrTimer = 0;
        seekerTimer = 0;
        stallTimer = 0;
        fireBellTimer = 0;
        strainTimer = 0;
        prevAglFt = aglFt;
        gpwsPullUpCd = 0;
        return;
      }

      // G-strain rhythmic breathing cue under sustained high/negative G
      const absStrain = Number.isFinite(state.gStrain) ? clamp(Math.abs(state.gStrain!), 0, 1) : 0;
      if (absStrain > 0.32 && !state.onGround) {
        strainTimer += safeDt;
        const breath = 0.55 + 0.45 * Math.sin(strainTimer * 12.5);
        setParamTarget(strainFilter.frequency, 360 + absStrain * 320, now, 0.06, 0.5);
        setParamTarget(strainGain.gain, (absStrain - 0.32) * 0.11 * breath, now, 0.05, 0.001);
      } else {
        strainTimer = 0;
        setParamTarget(strainGain.gain, 0, now, 0.05, 0.001);
      }

      // Radar Altimeter callout pips (50..10 ft) & GPWS Pull-Up warning
      gpwsPullUpCd = Math.max(0, gpwsPullUpCd - safeDt);
      const vsi = Number.isFinite(state.vsiFpm) ? state.vsiFpm : 0;
      if (!state.onGround && safeDt > 0) {
        if (vsi < -80 && prevAglFt > aglFt && aglFt <= 55) {
          for (const th of RADAR_ALT_CALLOUTS_FT) {
            if (prevAglFt > th && aglFt <= th) {
              playTone(graph, { type: 'sine', f0: th === 10 ? 1180 : 880, g0: 0.042, dur: 0.055, stopPad: 0.01 });
              break;
            }
          }
        }
        const inHover = acDef.vtolMaxNozzleDeg > 0 && (state.nozzleDeg ?? 0) >= 35;
        if (vsi < -1800 && aglFt > 25 && aglFt < 360 && state.flaps < 0.5 && !inHover && gpwsPullUpCd <= 0) {
          gpwsPullUpCd = 1.65;
          playTone(graph, { type: 'sawtooth', f0: 440, f1: 880, g0: 0.06, dur: 0.16 });
          playTone(graph, { type: 'sawtooth', f0: 520, f1: 980, g0: 0.06, dur: 0.18, delay: 0.18 });
        }
      }
      prevAglFt = aglFt;

      setParamTarget(scoopGain.gain, firefighting?.scooping ? 0.14 : 0, now, 0.05, 0.001);

      const speedNorm = Math.min(1.4, airspeedKt / acDef.windAudioRefKt);
      const airbrakeBoost = state.airbrake ? 0.07 : 0;
      setParamTarget(windFilter.frequency, 420 + speedNorm * 520 + (state.airbrake ? 180 : 0), now, 0.08, 0.5);
      setParamTarget(windGain.gain, 0.015 + speedNorm * speedNorm * 0.16 + airbrakeBoost, now, 0.08, 0.001);

      // RWR alert overrides seeker lock growl cleanly on the shared tone channel
      if (weapons?.missileWarning || weapons?.ciwsWarning) {
        rwrTimer += safeDt;
        seekerTimer = 0;
        const rate = weapons.missileWarning ? 8 : 5;
        const rwrOn = Math.floor(rwrTimer * rate) % 2 === 0;
        if (rwrOn) {
          setParamTarget(seekerOsc.frequency, weapons.missileWarning ? 1560 : 940, now, 0.01, 1);
          setParamTarget(seekerGain.gain, weapons.missileWarning ? 0.055 : 0.036, now, 0.01, 0.001);
        } else {
          setParamTarget(seekerGain.gain, 0, now, 0.015, 0.001);
        }
      } else if (
        isJetClass(state.aircraftId) &&
        weapons &&
        weapons.ammoRemaining > 0 &&
        weapons.lockedTargetId !== null
      ) {
        rwrTimer = 0;
        seekerTimer += safeDt;
        const lockStr = Number.isFinite(weapons.lockStrength) ? clamp(weapons.lockStrength, 0, 1) : 0;
        if (lockStr >= 0.98) {
          setParamTarget(seekerOsc.frequency, 1120, now, 0.02, 1);
          setParamTarget(seekerGain.gain, 0.032, now, 0.02, 0.001);
        } else {
          const warble = 470 + lockStr * 280 + Math.sin(seekerTimer * 32) * 35;
          setParamTarget(seekerOsc.frequency, warble, now, 0.02, 1);
          setParamTarget(seekerGain.gain, 0.02, now, 0.02, 0.001);
        }
      } else {
        rwrTimer = 0;
        seekerTimer = 0;
        setParamTarget(seekerGain.gain, 0, now, 0.03, 0.001);
      }

      if (state.stalling) {
        stallTimer += safeDt;
        const beepOn = Math.floor(stallTimer * 4) % 2 === 0;
        setParamTarget(stallGain.gain, beepOn ? 0.14 : 0, now, 0.015, 0.001);
      } else {
        stallTimer = 0;
        setParamTarget(stallGain.gain, 0, now, 0.02, 0.001);
      }

      if (failures?.engineFire) {
        fireBellTimer += safeDt;
        if (fireBellTimer >= 1.15) {
          fireBellTimer = 0;
          playTone(graph, { type: 'square', f0: 880, g0: 0.045, dur: 0.09 });
          playTone(graph, { type: 'square', f0: 660, g0: 0.04, dur: 0.09, delay: 0.11 });
        }
      } else {
        fireBellTimer = 0;
      }
    },

    toggleMute(): boolean {
      muted = !muted;
      silencedAll = muted;
      clearMuteSuspendTimer();
      if (!muted) {
        ensureRunningGraph();
        if (graph) {
          setParamTarget(graph.master.gain, 0.35, graph.ctx.currentTime, 0.04, 0.001, true);
        }
      } else if (graph) {
        const now = graph.ctx.currentTime;
        setParamTarget(graph.master.gain, 0, now, 0.02, 0.001, true);
        silenceContinuousGains(graph, now, 0.02);
        const ctxRef = graph.ctx;
        if (typeof ctxRef.suspend === 'function') {
          muteSuspendTimer = setTimeout(() => {
            muteSuspendTimer = null;
            if (muted && graph?.ctx === ctxRef && ctxRef.state === 'running') {
              void ctxRef.suspend().catch(() => {});
            }
          }, 60);
        }
      }
      return muted;
    },

    isMuted(): boolean {
      return muted;
    },

    reset(): void {
      silencedAll = muted;
      wasOnGround = true;
      wasCrashed = false;
      stallTimer = 0;
      seekerTimer = 0;
      rwrTimer = 0;
      fireBellTimer = 0;
      strainTimer = 0;
      prevAglFt = 0;
      gpwsPullUpCd = 0;
    },

    dispose(): void {
      clearMuteSuspendTimer();
      if (!graph) return;
      for (const node of [
        graph.noiseNode,
        graph.engineOsc1,
        graph.engineOsc2,
        graph.jetWhineOsc1,
        graph.jetWhineOsc2,
        graph.jetAbOsc,
        graph.stallOsc,
        graph.seekerOsc,
      ]) {
        try {
          node.stop();
        } catch {
          // Ignore already stopped sources
        }
        try {
          node.disconnect();
        } catch {
          // Ignore disconnected nodes
        }
      }
      void graph.ctx.close().catch(() => {});
      graph = null;
      muted = true;
      silencedAll = true;
    },
  };
}
