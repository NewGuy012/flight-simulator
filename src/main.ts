import { Vector3 } from 'three';
import { AIRCRAFT } from './aircraft';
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
]);

const NON_MAC_CTRL_SAFE_CODES = new Set(['KeyM', 'Backslash']);
const IS_MAC_PLATFORM =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

function main(): void {
  const canvas = document.getElementById('sim-canvas');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Missing #sim-canvas');

  const world = createWorld(canvas);
  const hud = createHud();
  const audio = createAudio();
  const controller = createFlightController();

  let aircraftIdx = 0;
  let state = createInitialState(AIRFIELDS[0], AIRCRAFT[aircraftIdx]);
  let cameraIdx = 0;
  let timeIdx = 0;
  let windIdx = 0;
  let airfieldIdx = 0;
  let paused = false;
  let snapNextCamera = true;
  let prevPadFlaps = false;
  let prevPadAircraft = false;
  let prevPadCam = false;
  let rafId = 0;
  let disposed = false;

  const keys = new Set<string>();
  const ac = new AbortController();

  function resetFlight(): void {
    state = createInitialState(AIRFIELDS[airfieldIdx], AIRCRAFT[aircraftIdx]);
    controller.reset();
    audio.reset();
    world.resetCameraLook(true);
    paused = false;
    snapNextCamera = true;
  }

  function cycleAircraft(): void {
    aircraftIdx = (aircraftIdx + 1) % AIRCRAFT.length;
    resetFlight();
  }

  function cycleCamera(): void {
    cameraIdx = (cameraIdx + 1) % CAMERA_MODES.length;
    world.resetCameraLook(true);
    snapNextCamera = true;
  }

  const aircraftBtn = document.getElementById('hud-aircraft');
  if (aircraftBtn instanceof HTMLButtonElement) {
    aircraftBtn.addEventListener(
      'click',
      () => {
        audio.unlock();
        cycleAircraft();
        aircraftBtn.blur();
      },
      { signal: ac.signal },
    );
  }

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    ac.abort();
    world.dispose();
    audio.dispose();
  }

  window.addEventListener('pointerdown', () => audio.unlock(), { once: true, signal: ac.signal });

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.metaKey || e.altKey) return;
      audio.unlock();
      if (PREVENT_DEFAULT_CODES.has(e.code)) e.preventDefault();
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
          cycleCamera();
          break;
        case 'KeyJ':
          cycleAircraft();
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
          resetFlight();
          break;
        default:
          handled = false;
          break;
      }
      if (handled && e.ctrlKey) e.preventDefault();
    },
    { signal: ac.signal },
  );

  window.addEventListener('keyup', (e) => keys.delete(e.code), { signal: ac.signal });
  window.addEventListener('blur', () => keys.clear(), { signal: ac.signal });
  window.addEventListener('resize', () => world.resize(window.innerWidth, window.innerHeight), { signal: ac.signal });
  window.addEventListener('pagehide', cleanup, { signal: ac.signal });
  if (import.meta.hot) {
    import.meta.hot.dispose(cleanup);
  }

  function sampleGamepad(): GamepadInput | undefined {
    const pads = navigator.getGamepads?.();
    let pad: Gamepad | null = null;
    if (pads) {
      for (let i = 0; i < pads.length; i++) {
        const candidate = pads[i];
        if (candidate && candidate.connected) {
          pad = candidate;
          break;
        }
      }
    }
    if (!pad) {
      prevPadFlaps = false;
      prevPadAircraft = false;
      prevPadCam = false;
      return undefined;
    }

    const padFlaps = Boolean(pad.buttons[1]?.pressed);
    if (padFlaps && !prevPadFlaps) controller.toggleFlaps();
    prevPadFlaps = padFlaps;

    const padAircraft = Boolean(pad.buttons[2]?.pressed);
    if (padAircraft && !prevPadAircraft) cycleAircraft();
    prevPadAircraft = padAircraft;

    const padCam = Boolean(pad.buttons[3]?.pressed);
    if (padCam && !prevPadCam) cycleCamera();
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
    if (disposed) return;
    const frameDt = Math.max(0, Math.min(MAX_FRAME_DT, (now - lastTime) / 1000));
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

    rafId = requestAnimationFrame(frame);
  }

  rafId = requestAnimationFrame(frame);
}

main();
