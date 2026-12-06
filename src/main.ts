import { Vector3 } from 'three';
import { createAudio } from './audio';
import { createFlightController, deadzone, type GamepadInput } from './controls';
import { createHud } from './hud';
import { createInitialState, stepPhysics } from './physics';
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

const PREVENT_DEFAULT_CODES = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'PageUp',
  'PageDown',
  'Slash',
]);

const NON_MAC_CTRL_SAFE_CODES = new Set(['KeyM', 'Backslash']);
const IS_MAC_PLATFORM =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

function main(): void {
  const canvas = document.getElementById('sim-canvas') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('Missing #sim-canvas');

  const world = createWorld(canvas);
  const hud = createHud();
  const audio = createAudio();
  const controller = createFlightController();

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

  function unlockAudioOnce(): void {
    audio.unlock();
  }

  window.addEventListener('pointerdown', unlockAudioOnce, { once: true });

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.altKey) return;
    audio.unlock();
    if (PREVENT_DEFAULT_CODES.has(e.code)) {
      e.preventDefault();
    }
    keys.add(e.code);

    if (e.repeat) return;
    if (e.ctrlKey && !IS_MAC_PLATFORM && !NON_MAC_CTRL_SAFE_CODES.has(e.code)) return;

    let handled = true;
    switch (e.code) {
      case 'KeyF':
        controller.toggleFlaps();
        break;
      case 'KeyL':
        controller.toggleAssist();
        break;
      case 'KeyC':
        cameraIdx = (cameraIdx + 1) % CAMERA_MODES.length;
        world.resetCameraLook(true);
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
        controller.resetTrim();
        break;
      case 'KeyP':
        paused = !paused;
        break;
      case 'KeyH':
        hud.toggleHelp();
        break;
      case 'KeyR':
        state = createInitialState(AIRFIELDS[airfieldIdx]);
        controller.reset();
        audio.reset();
        world.resetCameraLook(true);
        paused = false;
        snapNextCamera = true;
        break;
      default:
        handled = false;
        break;
    }
    if (handled && e.ctrlKey) {
      e.preventDefault();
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

  function sampleGamepad(): GamepadInput | undefined {
    const pads = navigator.getGamepads?.();
    const pad = pads ? Array.from(pads).find((p) => p && p.connected) : undefined;
    if (!pad) {
      prevPadFlaps = false;
      prevPadCam = false;
      return undefined;
    }

    const padFlaps = Boolean(pad.buttons[1]?.pressed);
    if (padFlaps && !prevPadFlaps) controller.toggleFlaps();
    prevPadFlaps = padFlaps;

    const padCam = Boolean(pad.buttons[3]?.pressed);
    if (padCam && !prevPadCam) {
      cameraIdx = (cameraIdx + 1) % CAMERA_MODES.length;
      world.resetCameraLook(true);
      snapNextCamera = true;
    }
    prevPadCam = padCam;

    return {
      roll: deadzone(pad.axes[0] ?? 0),
      pitch: deadzone(pad.axes[1] ?? 0),
      yaw: deadzone(pad.axes[2] ?? 0),
      throttleUp: pad.buttons[7]?.value ?? 0,
      throttleDown: pad.buttons[6]?.value ?? 0,
      brake: Boolean(pad.buttons[0]?.pressed),
    };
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
      const padInput = sampleGamepad();
      accumulator += frameDt;
      while (accumulator >= FIXED_DT) {
        controller.step(state, keys, FIXED_DT, padInput);
        stepPhysics(state, controller.input, FIXED_DT, { wind: windPreset.vector });
        accumulator -= FIXED_DT;
      }
    }

    const activeDt = paused ? 0 : frameDt;
    world.update(state, cameraMode, activeDt, {
      input: controller.input,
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
      brake: controller.input.brake,
      controlMode: controller.getControlMode(),
    });

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

main();
