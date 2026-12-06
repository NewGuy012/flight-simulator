import { createHud } from './hud';
import { createInitialState, stepPhysics, type ControlInput } from './physics';
import { createWorld, type CameraMode } from './world';

const FIXED_DT = 1 / 120;
const MAX_FRAME_DT = 0.05;

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  return Math.abs(diff) <= maxDelta ? target : current + Math.sign(diff) * maxDelta;
}

function main(): void {
  const canvas = document.getElementById('sim-canvas') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('Missing #sim-canvas');

  const world = createWorld(canvas);
  const hud = createHud();

  let state = createInitialState();
  let cameraMode: CameraMode = 'chase';
  let paused = false;
  let snapNextCamera = true;

  const keys = new Set<string>();
  const input: ControlInput = {
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0,
    flaps: 0,
    brake: false,
  };
  let targetFlaps = 0;

  window.addEventListener('keydown', (e) => {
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
        cameraMode = cameraMode === 'chase' ? 'cockpit' : 'chase';
        snapNextCamera = true;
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
        targetFlaps = 0;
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
    const pitchTarget =
      (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) -
      (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
    const rollTarget =
      (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
      (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const yawTarget = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);

    const thrRate = 0.5;
    if (keys.has('ShiftLeft') || keys.has('ShiftRight') || keys.has('Equal')) {
      input.throttle = Math.min(1, input.throttle + thrRate * dt);
    }
    if (keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('Minus')) {
      input.throttle = Math.max(0, input.throttle - thrRate * dt);
    }

    input.pitch = moveToward(input.pitch, pitchTarget, 4.5 * dt);
    input.roll = moveToward(input.roll, rollTarget, 5.5 * dt);
    input.yaw = moveToward(input.yaw, yawTarget, 4.5 * dt);
    input.flaps = moveToward(input.flaps, targetFlaps, 1.5 * dt);
    input.brake = keys.has('KeyB') || keys.has('Space');
  }

  let lastTime = performance.now();
  let accumulator = 0;

  function frame(now: number): void {
    const frameDt = Math.min(MAX_FRAME_DT, (now - lastTime) / 1000);
    lastTime = now;

    if (!paused) {
      sampleControls(frameDt);
      accumulator += frameDt;
      while (accumulator >= FIXED_DT) {
        stepPhysics(state, input, FIXED_DT);
        accumulator -= FIXED_DT;
      }
    }

    world.update(state, cameraMode, paused ? 0 : frameDt, snapNextCamera);
    snapNextCamera = false;
    hud.update(state, cameraMode, paused, input.brake);

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

main();
