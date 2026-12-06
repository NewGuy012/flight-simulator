import { Vector3 } from 'three';
import { createAudio } from './audio';
import { createHud } from './hud';
import { createInitialState, stepPhysics, type ControlInput } from './physics';
import { AIRFIELDS } from './terrain';
import { createWorld, type CameraMode, type TimeOfDay } from './world';

const FIXED_DT = 1 / 120;
const MAX_FRAME_DT = 0.05;

const CAMERA_MODES: readonly CameraMode[] = ['chase', 'cockpit', 'tower'];
const TIME_MODES: readonly TimeOfDay[] = ['day', 'sunset', 'night'];
const WIND_PRESETS = [
  { label: 'CALM', vector: new Vector3(0, 0, 0) },
  { label: '8KT HDW', vector: new Vector3(0, 0, 4.1) },
  { label: '15KT XW', vector: new Vector3(-7.7, 0, 1.5) },
] as const;

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  return Math.abs(diff) <= maxDelta ? target : current + Math.sign(diff) * maxDelta;
}

function deadzone(v: number, dz = 0.08): number {
  if (Math.abs(v) <= dz) return 0;
  return ((Math.abs(v) - dz) / (1 - dz)) * Math.sign(v);
}

function main(): void {
  const canvas = document.getElementById('sim-canvas') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('Missing #sim-canvas');

  const world = createWorld(canvas);
  const hud = createHud();
  const audio = createAudio();

  let state = createInitialState();
  let cameraIdx = 0;
  let timeIdx = 0;
  let windIdx = 0;
  let airfieldIdx = 0;
  let paused = false;
  let snapNextCamera = true;
  let prevPadFlaps = false;
  let prevPadCam = false;

  const keys = new Set<string>();
  const input: ControlInput = {
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0,
    flaps: 0,
    brake: false,
    trim: 0,
  };
  let targetFlaps = 0;
  let trimSetting = 0;

  function unlockAudioOnce(): void {
    audio.unlock();
  }

  window.addEventListener('pointerdown', unlockAudioOnce, { once: true });

  window.addEventListener('keydown', (e) => {
    audio.unlock();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    keys.add(e.code);

    if (e.repeat) return;

    switch (e.code) {
      case 'KeyF':
        targetFlaps = targetFlaps > 0.5 ? 0 : 1;
        break;
      case 'KeyC':
        cameraIdx = (cameraIdx + 1) % CAMERA_MODES.length;
        snapNextCamera = true;
        break;
      case 'KeyT':
        timeIdx = (timeIdx + 1) % TIME_MODES.length;
        break;
      case 'KeyV':
        windIdx = (windIdx + 1) % WIND_PRESETS.length;
        break;
      case 'KeyN':
        airfieldIdx = (airfieldIdx + 1) % AIRFIELDS.length;
        break;
      case 'KeyM':
        audio.toggleMute();
        break;
      case 'Backslash':
        trimSetting = 0;
        break;
      case 'KeyP':
        paused = !paused;
        break;
      case 'KeyH':
        hud.toggleHelp();
        break;
      case 'KeyR':
        state = createInitialState();
        input.pitch = 0;
        input.roll = 0;
        input.yaw = 0;
        input.throttle = 0;
        input.flaps = 0;
        input.trim = 0;
        targetFlaps = 0;
        trimSetting = 0;
        paused = false;
        snapNextCamera = true;
        break;
    }
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
  });

  window.addEventListener('blur', () => {
    keys.clear();
  });

  window.addEventListener('resize', () => {
    world.resize(window.innerWidth, window.innerHeight);
  });

  function sampleControls(dt: number): void {
    let pitchTarget =
      (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) -
      (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
    let rollTarget =
      (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
      (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    let yawTarget = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
    let padBrake = false;

    const thrRate = 0.5;
    if (keys.has('ShiftLeft') || keys.has('ShiftRight') || keys.has('Equal')) {
      input.throttle = Math.min(1, input.throttle + thrRate * dt);
    }
    if (keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('Minus')) {
      input.throttle = Math.max(0, input.throttle - thrRate * dt);
    }

    // Optional Gamepad polling (standard mapping)
    const pads = navigator.getGamepads?.();
    const pad = pads ? Array.from(pads).find((p) => p && p.connected) : undefined;
    if (pad) {
      const gpRoll = deadzone(pad.axes[0] ?? 0);
      const gpPitch = deadzone(pad.axes[1] ?? 0);
      const gpYaw = deadzone(pad.axes[2] ?? 0);

      if (rollTarget === 0) rollTarget = gpRoll;
      if (pitchTarget === 0) pitchTarget = gpPitch;
      if (yawTarget === 0) yawTarget = gpYaw;

      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;
      if (rt > 0.1) input.throttle = Math.min(1, input.throttle + rt * thrRate * dt);
      if (lt > 0.1) input.throttle = Math.max(0, input.throttle - lt * thrRate * dt);

      padBrake = Boolean(pad.buttons[0]?.pressed);

      const padFlaps = Boolean(pad.buttons[1]?.pressed);
      if (padFlaps && !prevPadFlaps) targetFlaps = targetFlaps > 0.5 ? 0 : 1;
      prevPadFlaps = padFlaps;

      const padCam = Boolean(pad.buttons[3]?.pressed);
      if (padCam && !prevPadCam) {
        cameraIdx = (cameraIdx + 1) % CAMERA_MODES.length;
        snapNextCamera = true;
      }
      prevPadCam = padCam;
    }

    if (keys.has('BracketRight')) trimSetting = Math.min(1, trimSetting + 0.35 * dt);
    if (keys.has('BracketLeft')) trimSetting = Math.max(-1, trimSetting - 0.35 * dt);

    input.pitch = moveToward(input.pitch, pitchTarget, 4.5 * dt);
    input.roll = moveToward(input.roll, rollTarget, 5.5 * dt);
    input.yaw = moveToward(input.yaw, yawTarget, 4.5 * dt);
    input.flaps = moveToward(input.flaps, targetFlaps, 1.5 * dt);
    input.trim = trimSetting;
    input.brake = keys.has('KeyB') || keys.has('Space') || padBrake;
  }

  let lastTime = performance.now();
  let accumulator = 0;

  function frame(now: number): void {
    const frameDt = Math.min(MAX_FRAME_DT, (now - lastTime) / 1000);
    lastTime = now;

    const cameraMode = CAMERA_MODES[cameraIdx];
    const timeOfDay = TIME_MODES[timeIdx];
    const windPreset = WIND_PRESETS[windIdx];
    const targetAirfield = AIRFIELDS[airfieldIdx];

    if (!paused) {
      sampleControls(frameDt);
      accumulator += frameDt;
      while (accumulator >= FIXED_DT) {
        stepPhysics(state, input, FIXED_DT, { wind: windPreset.vector });
        accumulator -= FIXED_DT;
      }
    }

    const activeDt = paused ? 0 : frameDt;
    world.update(state, cameraMode, activeDt, {
      input,
      timeOfDay,
      targetAirfield,
      snapCamera: snapNextCamera,
    });
    snapNextCamera = false;

    audio.update(state, paused, activeDt);
    hud.update(state, {
      cameraMode,
      timeOfDay,
      targetAirfield,
      windLabel: windPreset.label,
      muted: audio.isMuted(),
      paused,
      brake: input.brake,
    });

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

main();
