import { Vector3 } from 'three';
import { AIRCRAFT } from './aircraft';
import { createAudio } from './audio';
import { createFlightController, deadzone, type GamepadInput } from './controls';
import { createHud, type TargetHudCue, type WaypointHudCue } from './hud';
import { RAD2DEG } from './math';
import {
  DEFAULT_MINIMAP_RANGE_IDX,
  MINIMAP_RANGES_NM,
  type MinimapOrient,
} from './minimap';
import { createInitialState, stepPhysics } from './physics';
import { AIRFIELDS, findRunwayAt, getActiveRunwayEnd } from './terrain';
import {
  clearTargetDesignation,
  createWeaponState,
  cycleTarget,
  fireMissile,
  rearmWeapons,
  resetWeapons,
  selectHudTargetCue,
  stepWeapons,
  type WeaponEvent,
} from './weapons';
import {
  createWorld,
  DEFAULT_GRAPHICS_QUALITY,
  type CameraMode,
  type GraphicsQuality,
  type ProjectedScreenPoint,
  type TimeOfDay,
} from './world';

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
  'Backspace',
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
  const weapons = createWeaponState(AIRCRAFT[aircraftIdx].id);
  let cameraIdx = 0;
  let timeIdx = 0;
  let windIdx = 0;
  let airfieldIdx = 0;
  let quality: GraphicsQuality = DEFAULT_GRAPHICS_QUALITY;
  let minimapVisible = true;
  let minimapRangeIdx = DEFAULT_MINIMAP_RANGE_IDX;
  let minimapOrient: MinimapOrient = 'heading';
  let paused = false;
  let snapNextCamera = true;
  let prevPadFlaps = false;
  let prevPadAircraft = false;
  let prevPadCam = false;
  let prevPadFire = false;
  let rafId = 0;
  let disposed = false;

  const keys = new Set<string>();
  const ac = new AbortController();
  const pendingWeaponEvents: WeaponEvent[] = [];
  const targetScreen: ProjectedScreenPoint = { x: 0, y: 0, visible: false, inFront: false };
  const targetCue: TargetHudCue = {
    kind: 'drone',
    distNm: 0,
    locked: false,
    lockStrength: 0,
    designated: false,
    screen: targetScreen,
  };
  const waypointWorldPos = new Vector3();
  const waypointScreen: ProjectedScreenPoint = { x: 0, y: 0, visible: false, inFront: false };
  const waypointCue: WaypointHudCue = {
    label: 'VLY 36',
    distNm: 0,
    bearingDeg: 0,
    screen: waypointScreen,
  };

  function resetFlight(): void {
    state = createInitialState(AIRFIELDS[airfieldIdx], AIRCRAFT[aircraftIdx]);
    resetWeapons(weapons, AIRCRAFT[aircraftIdx].id);
    pendingWeaponEvents.length = 0;
    controller.reset();
    audio.reset();
    world.resetEffects();
    world.resetCameraLook(true);
    paused = false;
    snapNextCamera = true;
  }

  function cycleAircraft(): void {
    aircraftIdx = (aircraftIdx + 1) % AIRCRAFT.length;
    resetFlight();
  }

  function setCameraModeIndex(idx: number): void {
    cameraIdx = ((idx % CAMERA_MODES.length) + CAMERA_MODES.length) % CAMERA_MODES.length;
    world.resetCameraLook(true);
    snapNextCamera = true;
  }

  function cycleCamera(): void {
    setCameraModeIndex(cameraIdx + 1);
  }

  function triggerFireMissile(): void {
    if (paused || state.crashed) return;
    fireMissile(weapons, state, pendingWeaponEvents);
  }

  function bindHudButton(id: string, onClick: (e: MouseEvent) => void): void {
    const el = document.getElementById(id);
    if (!(el instanceof HTMLButtonElement)) return;
    el.addEventListener(
      'click',
      (e) => {
        onClick(e);
        el.blur();
      },
      { signal: ac.signal },
    );
  }

  bindHudButton('hud-aircraft', () => {
    audio.unlock();
    cycleAircraft();
  });
  bindHudButton('hud-cam', () => {
    cycleCamera();
  });
  bindHudButton('hud-tod', () => {
    timeIdx = (timeIdx + 1) % TIME_MODES.length;
  });
  bindHudButton('hud-sfx', () => {
    audio.toggleMute();
  });
  bindHudButton('hud-gfx', () => {
    quality = quality === 'simple' ? 'advanced' : 'simple';
  });
  bindHudButton('hud-help-btn', () => {
    hud.toggleHelp();
  });
  bindHudButton('hud-target-mode', (e) => {
    if (state.aircraftId !== 'jet' || state.crashed) return;
    if (e.shiftKey) {
      clearTargetDesignation(weapons);
    } else {
      cycleTarget(weapons, state);
    }
  });
  bindHudButton('hud-minimap-orient', () => {
    minimapOrient = minimapOrient === 'heading' ? 'north' : 'heading';
  });
  bindHudButton('hud-minimap-zoom', () => {
    minimapRangeIdx = (minimapRangeIdx + 1) % MINIMAP_RANGES_NM.length;
  });

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    ac.abort();
    world.dispose();
    audio.dispose();
  }

  window.addEventListener('pointerdown', () => audio.unlock(), { signal: ac.signal });

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.metaKey || e.altKey) return;
      audio.unlock();
      if (PREVENT_DEFAULT_CODES.has(e.code) || (e.code === 'Tab' && state.aircraftId === 'jet')) {
        e.preventDefault();
      }
      keys.add(e.code);

      if (e.repeat) return;
      if (e.ctrlKey && !IS_MAC_PLATFORM && !NON_MAC_CTRL_SAFE_CODES.has(e.code)) return;

      let handled = true;
      switch (e.code) {
        case 'Space':
        case 'Enter':
          triggerFireMissile();
          break;
        case 'Tab':
          if (state.aircraftId === 'jet' && !state.crashed) {
            if (e.shiftKey) {
              clearTargetDesignation(weapons);
            } else {
              cycleTarget(weapons, state);
            }
          } else {
            handled = false;
          }
          break;
        case 'Backspace':
          if (state.aircraftId === 'jet' && !state.crashed) {
            rearmWeapons(weapons, state.aircraftId);
          }
          break;
        case 'KeyF':
          controller.toggleFlaps();
          break;
        case 'KeyL':
          controller.toggleAssist();
          break;
        case 'KeyC':
          cycleCamera();
          break;
        case 'Digit1':
          setCameraModeIndex(0);
          break;
        case 'Digit2':
          setCameraModeIndex(1);
          break;
        case 'Digit3':
          setCameraModeIndex(2);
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
        case 'KeyK':
          quality = quality === 'simple' ? 'advanced' : 'simple';
          break;
        case 'KeyG':
          minimapVisible = !minimapVisible;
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
      prevPadFire = false;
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

    const padFire = Boolean(pad.buttons[5]?.pressed);
    if (padFire && !prevPadFire) triggerFireMissile();
    prevPadFire = padFire;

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
        const stepEvents = stepWeapons(weapons, state, FIXED_DT, windPreset.vector);
        for (const ev of stepEvents) {
          pendingWeaponEvents.push(ev);
        }
        accumulator -= FIXED_DT;
      }

      // Auto-rearm when stopped cleanly on a runway
      if (
        state.onGround &&
        !state.crashed &&
        state.groundspeedKnots < 2 &&
        weapons.maxAmmo > 0 &&
        weapons.ammoRemaining < weapons.maxAmmo &&
        findRunwayAt(state.position.x, state.position.z) !== null
      ) {
        rearmWeapons(weapons, state.aircraftId);
      }
    }

    for (const ev of pendingWeaponEvents) {
      if (ev.type === 'launch') {
        audio.playMissileLaunch();
      } else if (ev.type === 'impact') {
        audio.playExplosion(ev.position.distanceTo(state.position), ev.kind === 'water');
      }
    }

    const activeRwy = getActiveRunwayEnd(state.position.x, state.position.z, state.headingDeg, targetAirfield);
    waypointWorldPos.set(targetAirfield.cx, targetAirfield.elevation + 26, targetAirfield.cz);
    const wpDx = waypointWorldPos.x - state.position.x;
    const wpDz = waypointWorldPos.z - state.position.z;
    let wpBrg = Math.atan2(wpDx, -wpDz) * RAD2DEG;
    if (wpBrg < 0) wpBrg += 360;
    const wpLabel = `${targetAirfield.id} ${activeRwy.runwayNumber}`;
    const wpDistNm = Math.hypot(wpDx, wpDz) / 1852;

    const activeDt = paused ? 0 : frameDt;
    world.update(state, cameraMode, activeDt, {
      input: controller.input,
      timeOfDay,
      snapCamera: snapNextCamera,
      weapons,
      weaponEvents: pendingWeaponEvents,
      windVector: windPreset.vector,
      quality,
      targetAirfield,
      waypoint: {
        label: wpLabel,
        x: waypointWorldPos.x,
        z: waypointWorldPos.z,
        bearingDeg: wpBrg,
        distNm: wpDistNm,
      },
    });
    pendingWeaponEvents.length = 0;
    snapNextCamera = false;

    const selection = selectHudTargetCue(weapons, state);
    let cueToPass: TargetHudCue | null = null;
    if (selection) {
      world.projectToScreen(selection.target.position, targetScreen);
      targetCue.kind = selection.target.kind;
      targetCue.distNm = selection.target.position.distanceTo(state.position) / 1852;
      targetCue.locked = selection.locked;
      targetCue.lockStrength = selection.lockStrength;
      targetCue.designated = selection.designated;
      cueToPass = targetCue;
    }

    world.projectToScreen(waypointWorldPos, waypointScreen);
    waypointCue.label = wpLabel;
    waypointCue.distNm = wpDistNm;
    waypointCue.bearingDeg = wpBrg;

    audio.update(state, paused, activeDt, weapons);
    hud.update(state, {
      cameraMode,
      timeOfDay,
      quality,
      targetAirfield,
      windLabel: windPreset.label,
      muted: audio.isMuted(),
      paused,
      brake: controller.input.brake,
      controlMode: controller.getControlMode(),
      weapons,
      targetCue: cueToPass,
      waypointCue,
      minimapVisible,
      minimapRangeNm: MINIMAP_RANGES_NM[minimapRangeIdx],
      minimapOrient,
    });

    rafId = requestAnimationFrame(frame);
  }

  rafId = requestAnimationFrame(frame);
}

main();
