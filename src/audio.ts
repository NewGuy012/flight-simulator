import { getAircraftDef } from './aircraft';
import { clamp } from './math';
import type { FlightState } from './physics';

export interface AudioController {
  unlock(): void;
  update(state: FlightState, paused: boolean, dt: number): void;
  toggleMute(): boolean;
  isMuted(): boolean;
  reset(): void;
  dispose(): void;
}

interface AudioGraph {
  ctx: AudioContext;
  master: GainNode;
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
  stallGain: GainNode;
}

export function createAudio(): AudioController {
  let graph: AudioGraph | null = null;
  let muted = false;
  let wasOnGround = true;
  let stallTimer = 0;

  function initGraph(): void {
    if (graph || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioCtx();
      const master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.35;
      master.connect(ctx.destination);

      // Prop engine rumble (detuned sawtooth + triangle through lowpass)
      const engineFilter = ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 180;
      const engineGain = ctx.createGain();
      engineGain.gain.value = 0;

      const engineOsc1 = ctx.createOscillator();
      engineOsc1.type = 'sawtooth';
      engineOsc1.frequency.value = 46;

      const engineOsc2 = ctx.createOscillator();
      engineOsc2.type = 'triangle';
      engineOsc2.frequency.value = 92;

      engineOsc1.connect(engineFilter);
      engineOsc2.connect(engineFilter);
      engineFilter.connect(engineGain);
      engineGain.connect(master);
      engineOsc1.start();
      engineOsc2.start();

      // Shared looped white noise source for wind rush & jet exhaust roar
      const bufferSize = ctx.sampleRate * 2;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer;
      noise.loop = true;

      // Wind rush (bandpass noise)
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 650;
      windFilter.Q.value = 0.7;

      const windGain = ctx.createGain();
      windGain.gain.value = 0;

      noise.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(master);

      // Jet exhaust roar (lowpass noise)
      const jetRoarFilter = ctx.createBiquadFilter();
      jetRoarFilter.type = 'lowpass';
      jetRoarFilter.frequency.value = 340;
      jetRoarFilter.Q.value = 0.8;

      const jetRoarGain = ctx.createGain();
      jetRoarGain.gain.value = 0;

      noise.connect(jetRoarFilter);
      jetRoarFilter.connect(jetRoarGain);
      jetRoarGain.connect(master);
      noise.start();

      // Jet compressor / turbine whine
      const jetWhineFilter = ctx.createBiquadFilter();
      jetWhineFilter.type = 'bandpass';
      jetWhineFilter.frequency.value = 520;
      jetWhineFilter.Q.value = 2.0;

      const jetWhineGain = ctx.createGain();
      jetWhineGain.gain.value = 0;

      const jetWhineOsc1 = ctx.createOscillator();
      jetWhineOsc1.type = 'sine';
      jetWhineOsc1.frequency.value = 380;

      const jetWhineOsc2 = ctx.createOscillator();
      jetWhineOsc2.type = 'triangle';
      jetWhineOsc2.frequency.value = 570;

      jetWhineOsc1.connect(jetWhineFilter);
      jetWhineOsc2.connect(jetWhineFilter);
      jetWhineFilter.connect(jetWhineGain);
      jetWhineGain.connect(master);
      jetWhineOsc1.start();
      jetWhineOsc2.start();

      // Afterburner deep sub-bass thunder
      const jetAbFilter = ctx.createBiquadFilter();
      jetAbFilter.type = 'lowpass';
      jetAbFilter.frequency.value = 145;

      const jetAbGain = ctx.createGain();
      jetAbGain.gain.value = 0;

      const jetAbOsc = ctx.createOscillator();
      jetAbOsc.type = 'sawtooth';
      jetAbOsc.frequency.value = 68;

      jetAbOsc.connect(jetAbFilter);
      jetAbFilter.connect(jetAbGain);
      jetAbGain.connect(master);
      jetAbOsc.start();

      // Stall warning horn
      const stallOsc = ctx.createOscillator();
      stallOsc.type = 'square';
      stallOsc.frequency.value = 1040;
      const stallGain = ctx.createGain();
      stallGain.gain.value = 0;
      stallOsc.connect(stallGain);
      stallGain.connect(master);
      stallOsc.start();

      graph = {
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
        stallGain,
      };
    } catch {
      if (ctx) void ctx.close().catch(() => {});
    }
  }

  function playTouchdown(g: AudioGraph, crashed: boolean): void {
    if (muted || g.ctx.state !== 'running') return;
    const now = g.ctx.currentTime;
    const osc = g.ctx.createOscillator();
    const gain = g.ctx.createGain();
    osc.type = crashed ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(crashed ? 120 : 620, now);
    osc.frequency.exponentialRampToValueAtTime(crashed ? 38 : 190, now + (crashed ? 0.35 : 0.09));

    gain.gain.setValueAtTime(crashed ? 0.45 : 0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (crashed ? 0.4 : 0.1));

    osc.connect(gain);
    gain.connect(g.master);
    osc.start(now);
    osc.stop(now + (crashed ? 0.42 : 0.12));
  }

  return {
    unlock(): void {
      initGraph();
      if (graph && graph.ctx.state === 'suspended') {
        void graph.ctx.resume().catch(() => {});
      }
    },

    update(state: FlightState, paused: boolean, dt: number): void {
      if (!graph) {
        wasOnGround = state.onGround;
        return;
      }

      if (!wasOnGround && state.onGround) {
        playTouchdown(graph, state.crashed);
      }
      wasOnGround = state.onGround;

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
        stallGain,
      } = graph;
      const now = ctx.currentTime;
      const active = !paused && !state.crashed && ctx.state === 'running' && !muted;

      master.gain.setTargetAtTime(muted ? 0 : 0.35, now, 0.04);

      if (!active) {
        engineGain.gain.setTargetAtTime(0, now, 0.05);
        jetWhineGain.gain.setTargetAtTime(0, now, 0.05);
        jetRoarGain.gain.setTargetAtTime(0, now, 0.05);
        jetAbGain.gain.setTargetAtTime(0, now, 0.05);
        windGain.gain.setTargetAtTime(0, now, 0.05);
        stallGain.gain.setTargetAtTime(0, now, 0.03);
        return;
      }

      const acDef = getAircraftDef(state.aircraftId);

      if (state.aircraftId === 'jet') {
        engineGain.gain.setTargetAtTime(0, now, 0.04);

        const dryNorm = clamp(state.throttle / acDef.afterburnerThreshold, 0, 1);
        const abNorm = state.afterburner
          ? clamp((state.throttle - acDef.afterburnerThreshold) / (1 - acDef.afterburnerThreshold), 0.1, 1)
          : 0;

        const whineFreq = 360 + dryNorm * 760 + abNorm * 140;
        jetWhineOsc1.frequency.setTargetAtTime(whineFreq, now, 0.18);
        jetWhineOsc2.frequency.setTargetAtTime(whineFreq * 1.505, now, 0.18);
        jetWhineFilter.frequency.setTargetAtTime(whineFreq * 1.2, now, 0.18);
        jetWhineGain.gain.setTargetAtTime(0.045 + dryNorm * 0.065, now, 0.12);

        jetRoarFilter.frequency.setTargetAtTime(240 + dryNorm * 420 + abNorm * 480, now, 0.12);
        jetRoarGain.gain.setTargetAtTime(0.05 + dryNorm * 0.18 + abNorm * 0.22, now, 0.1);

        jetAbOsc.frequency.setTargetAtTime(62 + abNorm * 24, now, 0.08);
        jetAbGain.gain.setTargetAtTime(abNorm > 0 ? 0.14 + abNorm * 0.16 : 0, now, 0.07);
      } else {
        jetWhineGain.gain.setTargetAtTime(0, now, 0.04);
        jetRoarGain.gain.setTargetAtTime(0, now, 0.04);
        jetAbGain.gain.setTargetAtTime(0, now, 0.04);

        const rpmFreq = 42 + state.throttle * 74 + Math.min(24, state.airspeedKnots * 0.16);
        engineOsc1.frequency.setTargetAtTime(rpmFreq, now, 0.06);
        engineOsc2.frequency.setTargetAtTime(rpmFreq * 2.01, now, 0.06);
        engineFilter.frequency.setTargetAtTime(140 + state.throttle * 340, now, 0.06);
        engineGain.gain.setTargetAtTime(0.11 + state.throttle * 0.2, now, 0.06);
      }

      const speedNorm = Math.min(1.4, state.airspeedKnots / acDef.windAudioRefKt);
      const airbrakeBoost = state.airbrake ? 0.07 : 0;
      windFilter.frequency.setTargetAtTime(420 + speedNorm * 520 + (state.airbrake ? 180 : 0), now, 0.08);
      windGain.gain.setTargetAtTime(0.015 + speedNorm * speedNorm * 0.16 + airbrakeBoost, now, 0.08);

      if (state.stalling) {
        stallTimer += dt;
        const beepOn = Math.floor(stallTimer * 4) % 2 === 0;
        stallGain.gain.setTargetAtTime(beepOn ? 0.14 : 0, now, 0.015);
      } else {
        stallTimer = 0;
        stallGain.gain.setTargetAtTime(0, now, 0.02);
      }
    },

    toggleMute(): boolean {
      muted = !muted;
      return muted;
    },

    isMuted(): boolean {
      return muted;
    },

    reset(): void {
      wasOnGround = true;
      stallTimer = 0;
    },

    dispose(): void {
      if (!graph) return;
      void graph.ctx.close().catch(() => {});
      graph = null;
    },
  };
}
