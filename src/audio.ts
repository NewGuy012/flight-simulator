import type { FlightState } from './physics';

export interface AudioController {
  unlock(): void;
  update(state: FlightState, paused: boolean, dt: number): void;
  toggleMute(): boolean;
  isMuted(): boolean;
  reset(): void;
  dispose(): void;
}

export function createAudio(): AudioController {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let engineOsc1: OscillatorNode | null = null;
  let engineOsc2: OscillatorNode | null = null;
  let engineFilter: BiquadFilterNode | null = null;
  let engineGain: GainNode | null = null;
  let windGain: GainNode | null = null;
  let windFilter: BiquadFilterNode | null = null;
  let stallOsc: OscillatorNode | null = null;
  let stallGain: GainNode | null = null;

  let muted = false;
  let wasOnGround = true;
  let stallTimer = 0;

  function initGraph(): void {
    if (ctx || typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    ctx = new AudioCtx();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.35;
    master.connect(ctx.destination);

    // Engine / propeller rumble (detuned sawtooth + triangle through lowpass)
    engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 180;
    engineGain = ctx.createGain();
    engineGain.gain.value = 0;

    engineOsc1 = ctx.createOscillator();
    engineOsc1.type = 'sawtooth';
    engineOsc1.frequency.value = 46;

    engineOsc2 = ctx.createOscillator();
    engineOsc2.type = 'triangle';
    engineOsc2.frequency.value = 92;

    engineOsc1.connect(engineFilter);
    engineOsc2.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(master);
    engineOsc1.start();
    engineOsc2.start();

    // Wind rush (looped white noise through bandpass)
    const bufferSize = ctx.sampleRate * 2;
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;

    windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 650;
    windFilter.Q.value = 0.7;

    windGain = ctx.createGain();
    windGain.gain.value = 0;

    noise.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    noise.start();

    // Stall warning horn
    stallOsc = ctx.createOscillator();
    stallOsc.type = 'square';
    stallOsc.frequency.value = 1040;
    stallGain = ctx.createGain();
    stallGain.gain.value = 0;
    stallOsc.connect(stallGain);
    stallGain.connect(master);
    stallOsc.start();
  }

  function playTouchdown(crashed: boolean): void {
    if (!ctx || !master || muted || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = crashed ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(crashed ? 120 : 620, now);
    osc.frequency.exponentialRampToValueAtTime(crashed ? 38 : 190, now + (crashed ? 0.35 : 0.09));

    gain.gain.setValueAtTime(crashed ? 0.45 : 0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (crashed ? 0.4 : 0.1));

    osc.connect(gain);
    gain.connect(master);
    osc.start(now);
    osc.stop(now + (crashed ? 0.42 : 0.12));
  }

  return {
    unlock(): void {
      initGraph();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume();
      }
    },

    update(state: FlightState, paused: boolean, dt: number): void {
      if (!ctx || !master || !engineOsc1 || !engineOsc2 || !engineFilter || !engineGain || !windGain || !windFilter || !stallGain) {
        wasOnGround = state.onGround;
        return;
      }

      if (!wasOnGround && state.onGround) {
        playTouchdown(state.crashed);
      }
      wasOnGround = state.onGround;

      const now = ctx.currentTime;
      const active = !paused && !state.crashed && ctx.state === 'running' && !muted;

      master.gain.setTargetAtTime(muted ? 0 : 0.35, now, 0.04);

      if (!active) {
        engineGain.gain.setTargetAtTime(0, now, 0.05);
        windGain.gain.setTargetAtTime(0, now, 0.05);
        stallGain.gain.setTargetAtTime(0, now, 0.03);
        return;
      }

      const rpmFreq = 42 + state.throttle * 74 + Math.min(24, state.airspeedKnots * 0.16);
      engineOsc1.frequency.setTargetAtTime(rpmFreq, now, 0.06);
      engineOsc2.frequency.setTargetAtTime(rpmFreq * 2.01, now, 0.06);
      engineFilter.frequency.setTargetAtTime(140 + state.throttle * 340, now, 0.06);
      engineGain.gain.setTargetAtTime(0.11 + state.throttle * 0.2, now, 0.06);

      const speedNorm = Math.min(1.4, state.airspeedKnots / 110);
      windFilter.frequency.setTargetAtTime(420 + speedNorm * 520, now, 0.08);
      windGain.gain.setTargetAtTime(0.015 + speedNorm * speedNorm * 0.16, now, 0.08);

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
      if (ctx) {
        void ctx.close();
        ctx = null;
      }
    },
  };
}
