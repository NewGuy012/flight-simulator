import { getAircraftDef } from './aircraft';
import { clamp } from './math';
import type { FlightState } from './physics';
import type { WeaponSystemState } from './weapons';

export interface AudioController {
  unlock(): void;
  update(state: FlightState, paused: boolean, dt: number, weapons?: WeaponSystemState): void;
  playMissileLaunch(): void;
  playExplosion(distanceMeters: number, isWater: boolean): void;
  playBirdScatter(): void;
  playStuntChime(): void;
  playSonicBoom(): void;
  playRadioSquelch(): void;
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
  stallGain: GainNode;
  seekerOsc: OscillatorNode;
  seekerGain: GainNode;
}

export function createAudio(): AudioController {
  let graph: AudioGraph | null = null;
  let muted = true;
  let wasOnGround = true;
  let stallTimer = 0;
  let seekerTimer = 0;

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

      // Shared looped white noise source for wind rush, jet exhaust roar, and weapon SFX
      const bufferSize = ctx.sampleRate * 2;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer;
      noise.loop = true;

      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 650;
      windFilter.Q.value = 0.7;

      const windGain = ctx.createGain();
      windGain.gain.value = 0;

      noise.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(master);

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

      const stallOsc = ctx.createOscillator();
      stallOsc.type = 'square';
      stallOsc.frequency.value = 1040;
      const stallGain = ctx.createGain();
      stallGain.gain.value = 0;
      stallOsc.connect(stallGain);
      stallGain.connect(master);
      stallOsc.start();

      // AIM-9 Sidewinder IR seeker tone
      const seekerOsc = ctx.createOscillator();
      seekerOsc.type = 'sawtooth';
      seekerOsc.frequency.value = 480;
      const seekerFilter = ctx.createBiquadFilter();
      seekerFilter.type = 'bandpass';
      seekerFilter.frequency.value = 900;
      seekerFilter.Q.value = 1.6;
      const seekerGain = ctx.createGain();
      seekerGain.gain.value = 0;
      seekerOsc.connect(seekerFilter);
      seekerFilter.connect(seekerGain);
      seekerGain.connect(master);
      seekerOsc.start();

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
        stallGain,
        seekerOsc,
        seekerGain,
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

  function ensureRunningGraph(): void {
    initGraph();
    if (graph && graph.ctx.state === 'suspended') {
      void graph.ctx.resume().catch(() => {});
    }
  }

  return {
    unlock(): void {
      if (!muted) ensureRunningGraph();
    },

    playMissileLaunch(): void {
      if (!graph || muted || graph.ctx.state !== 'running') return;
      const { ctx, master, noiseBuffer } = graph;
      const now = ctx.currentTime;

      const thump = ctx.createOscillator();
      const thumpGain = ctx.createGain();
      thump.type = 'triangle';
      thump.frequency.setValueAtTime(160, now);
      thump.frequency.exponentialRampToValueAtTime(36, now + 0.24);
      thumpGain.gain.setValueAtTime(0.32, now);
      thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      thump.connect(thumpGain);
      thumpGain.connect(master);
      thump.start(now);
      thump.stop(now + 0.28);

      const whoosh = ctx.createBufferSource();
      whoosh.buffer = noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 0.85;
      filter.frequency.setValueAtTime(1650, now);
      filter.frequency.exponentialRampToValueAtTime(420, now + 1.05);
      const wGain = ctx.createGain();
      wGain.gain.setValueAtTime(0.3, now);
      wGain.gain.exponentialRampToValueAtTime(0.001, now + 1.1);
      whoosh.connect(filter);
      filter.connect(wGain);
      wGain.connect(master);
      whoosh.start(now);
      whoosh.stop(now + 1.15);
    },

    playExplosion(distanceMeters: number, isWater: boolean): void {
      if (!graph || muted || graph.ctx.state !== 'running') return;
      const { ctx, master, noiseBuffer } = graph;
      const now = ctx.currentTime;
      const atten = clamp(1 / (1 + distanceMeters * 0.0024), 0.1, 1.0);

      if (isWater) {
        const splash = ctx.createBufferSource();
        splash.buffer = noiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.Q.value = 0.7;
        filter.frequency.setValueAtTime(1150, now);
        filter.frequency.exponentialRampToValueAtTime(260, now + 0.85);
        const sGain = ctx.createGain();
        sGain.gain.setValueAtTime(0.3 * atten, now);
        sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.9);
        splash.connect(filter);
        filter.connect(sGain);
        sGain.connect(master);
        splash.start(now);
        splash.stop(now + 0.92);
        return;
      }

      const boomOsc = ctx.createOscillator();
      const boomGain = ctx.createGain();
      boomOsc.type = 'sawtooth';
      boomOsc.frequency.setValueAtTime(92, now);
      boomOsc.frequency.exponentialRampToValueAtTime(24, now + 0.55);
      boomGain.gain.setValueAtTime(0.36 * atten, now);
      boomGain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
      boomOsc.connect(boomGain);
      boomGain.connect(master);
      boomOsc.start(now);
      boomOsc.stop(now + 0.62);

      const rumble = ctx.createBufferSource();
      rumble.buffer = noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(420, now);
      filter.frequency.exponentialRampToValueAtTime(85, now + 1.1);
      const rGain = ctx.createGain();
      rGain.gain.setValueAtTime(0.34 * atten, now);
      rGain.gain.exponentialRampToValueAtTime(0.001, now + 1.15);
      rumble.connect(filter);
      filter.connect(rGain);
      rGain.connect(master);
      rumble.start(now);
      rumble.stop(now + 1.2);
    },

    playBirdScatter(): void {
      if (!graph || muted || graph.ctx.state !== 'running') return;
      const { ctx, master, noiseBuffer } = graph;
      const now = ctx.currentTime;

      // Subtle airy wing-flutter rustle + two brief distant seabird chirps
      const flutter = ctx.createBufferSource();
      flutter.buffer = noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1400, now);
      filter.Q.value = 1.6;
      const fGain = ctx.createGain();
      fGain.gain.setValueAtTime(0.055, now);
      fGain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      flutter.connect(filter);
      filter.connect(fGain);
      fGain.connect(master);
      flutter.start(now);
      flutter.stop(now + 0.3);

      for (let i = 0; i < 2; i++) {
        const t0 = now + i * 0.11;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(2200 + i * 260, t0);
        osc.frequency.exponentialRampToValueAtTime(1480 + i * 180, t0 + 0.09);
        g.gain.setValueAtTime(0.032, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.1);
        osc.connect(g);
        g.connect(master);
        osc.start(t0);
        osc.stop(t0 + 0.11);
      }
    },

    playStuntChime(): void {
      if (!graph || muted || graph.ctx.state !== 'running') return;
      const { ctx, master } = graph;
      const now = ctx.currentTime;
      for (const [offset, freq] of [
        [0, 880],
        [0.08, 1320],
      ] as const) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + offset);
        g.gain.setValueAtTime(0.09, now + offset);
        g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.18);
        osc.connect(g);
        g.connect(master);
        osc.start(now + offset);
        osc.stop(now + offset + 0.2);
      }
    },

    playSonicBoom(): void {
      if (!graph || muted || graph.ctx.state !== 'running') return;
      const { ctx, master, noiseBuffer } = graph;
      const now = ctx.currentTime;
      for (const offset of [0, 0.08] as const) {
        const t0 = now + offset;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(115, t0);
        osc.frequency.exponentialRampToValueAtTime(28, t0 + 0.28);
        g.gain.setValueAtTime(0.28, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.3);
        osc.connect(g);
        g.connect(master);
        osc.start(t0);
        osc.stop(t0 + 0.32);
      }
      const burst = ctx.createBufferSource();
      burst.buffer = noiseBuffer;
      const flt = ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(340, now);
      flt.frequency.exponentialRampToValueAtTime(75, now + 0.45);
      const bGain = ctx.createGain();
      bGain.gain.setValueAtTime(0.24, now);
      bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      burst.connect(flt);
      flt.connect(bGain);
      bGain.connect(master);
      burst.start(now);
      burst.stop(now + 0.5);
    },

    playRadioSquelch(): void {
      if (!graph || muted || graph.ctx.state !== 'running') return;
      const { ctx, master, noiseBuffer } = graph;
      const now = ctx.currentTime;

      const sq = ctx.createBufferSource();
      sq.buffer = noiseBuffer;
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass';
      flt.frequency.setValueAtTime(1950, now);
      flt.Q.value = 2.4;
      const sGain = ctx.createGain();
      sGain.gain.setValueAtTime(0.06, now);
      sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      sq.connect(flt);
      flt.connect(sGain);
      sGain.connect(master);
      sq.start(now);
      sq.stop(now + 0.05);

      const beep = ctx.createOscillator();
      const bGain = ctx.createGain();
      beep.type = 'sine';
      beep.frequency.setValueAtTime(1180, now + 0.03);
      bGain.gain.setValueAtTime(0.04, now + 0.03);
      bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      beep.connect(bGain);
      bGain.connect(master);
      beep.start(now + 0.03);
      beep.stop(now + 0.1);
    },

    update(state: FlightState, paused: boolean, dt: number, weapons?: WeaponSystemState): void {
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
        seekerOsc,
        seekerGain,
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
        seekerGain.gain.setTargetAtTime(0, now, 0.03);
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

        if (weapons && weapons.ammoRemaining > 0 && weapons.lockedTargetId !== null) {
          seekerTimer += dt;
          if (weapons.lockStrength >= 0.98) {
            seekerOsc.frequency.setTargetAtTime(1120, now, 0.02);
            seekerGain.gain.setTargetAtTime(0.032, now, 0.02);
          } else {
            const warble = 470 + weapons.lockStrength * 280 + Math.sin(seekerTimer * 32) * 35;
            seekerOsc.frequency.setTargetAtTime(warble, now, 0.02);
            seekerGain.gain.setTargetAtTime(0.02, now, 0.02);
          }
        } else {
          seekerTimer = 0;
          seekerGain.gain.setTargetAtTime(0, now, 0.03);
        }
      } else {
        jetWhineGain.gain.setTargetAtTime(0, now, 0.04);
        jetRoarGain.gain.setTargetAtTime(0, now, 0.04);
        jetAbGain.gain.setTargetAtTime(0, now, 0.04);
        seekerGain.gain.setTargetAtTime(0, now, 0.03);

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
      if (!muted) {
        ensureRunningGraph();
        if (graph) {
          graph.master.gain.setTargetAtTime(0.35, graph.ctx.currentTime, 0.04);
        }
      } else if (graph) {
        graph.master.gain.setTargetAtTime(0, graph.ctx.currentTime, 0.02);
      }
      return muted;
    },

    isMuted(): boolean {
      return muted;
    },

    reset(): void {
      wasOnGround = true;
      stallTimer = 0;
      seekerTimer = 0;
    },

    dispose(): void {
      if (!graph) return;
      void graph.ctx.close().catch(() => {});
      graph = null;
    },
  };
}
