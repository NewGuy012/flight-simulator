import type { FlightState } from './physics';
import type { CameraMode } from './world';

const RAD2DEG = 180 / Math.PI;

export interface HudController {
  update(state: FlightState, cameraMode: CameraMode, paused: boolean, brake: boolean): void;
  toggleHelp(): void;
}

function getEl<T extends Element = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing HUD element #${id}`);
  return el as unknown as T;
}

function pad3(n: number): string {
  const rounded = Math.round(n) % 360;
  const norm = rounded < 0 ? rounded + 360 : rounded;
  return String(norm).padStart(3, '0');
}

export function createHud(): HudController {
  const iasEl = getEl('hud-ias');
  const altEl = getEl('hud-alt');
  const aglEl = getEl('hud-agl');
  const vsiEl = getEl('hud-vsi');
  const hdgEl = getEl('hud-hdg');
  const rwyEl = getEl('hud-rwy');
  const thrFillEl = getEl('hud-thr-fill');
  const thrValEl = getEl('hud-thr-val');
  const flapsEl = getEl('hud-flaps');
  const brkEl = getEl('hud-brk');
  const camEl = getEl('hud-cam');
  const horizonEl = getEl<SVGGElement>('hud-horizon');
  const stallEl = getEl('hud-stall');
  const bannerEl = getEl('hud-banner');
  const helpEl = getEl('hud-help');

  let wasOnGround = true;
  let touchdownBannerUntil = 0;

  return {
    update(state: FlightState, cameraMode: CameraMode, paused: boolean, brake: boolean): void {
      iasEl.textContent = String(Math.round(state.airspeedKnots));
      altEl.textContent = String(Math.round(state.altitudeFeet));
      aglEl.textContent = `${Math.round(state.aglFeet)} AGL`;

      const vsi = Math.round(state.vsiFpm / 10) * 10;
      vsiEl.textContent = `${vsi >= 0 ? '+' : ''}${vsi} FPM`;

      hdgEl.textContent = `${pad3(state.headingDeg)}°`;

      // Bearing & distance to airfield center (0, 0)
      const distMeters = Math.hypot(state.position.x, state.position.z);
      const distNm = (distMeters / 1852).toFixed(1);
      let rwyBrg = Math.atan2(-state.position.x, state.position.z) * RAD2DEG;
      if (rwyBrg < 0) rwyBrg += 360;
      const rel = ((rwyBrg - state.headingDeg + 540) % 360) - 180;
      const arrow = Math.abs(rel) < 12 ? '▲' : rel > 0 ? '▶' : '◀';
      rwyEl.textContent = `RWY ${pad3(rwyBrg)}° ${arrow} ${distNm} NM`;

      const thrPct = Math.round(state.throttle * 100);
      thrFillEl.style.width = `${thrPct}%`;
      thrValEl.textContent = `${thrPct}%`;

      flapsEl.textContent = state.flaps > 0.5 ? 'FLAPS DOWN' : 'FLAPS UP';
      flapsEl.classList.toggle('active', state.flaps > 0.5);

      brkEl.classList.toggle('active', brake);
      camEl.textContent = cameraMode === 'cockpit' ? 'CAM: COCKPIT' : 'CAM: CHASE';

      // Artificial horizon pitch & roll
      const pitchPx = Math.max(-75, Math.min(75, state.pitchDeg * 2.5));
      horizonEl.setAttribute(
        'transform',
        `rotate(${(-state.rollDeg).toFixed(2)}) translate(0, ${pitchPx.toFixed(2)})`,
      );

      stallEl.hidden = !state.stalling;

      // Detect fresh safe touchdown to show smoothness rating for 4 seconds
      if (!wasOnGround && state.onGround && !state.crashed && state.lastTouchdownFpm !== null) {
        touchdownBannerUntil = performance.now() + 4500;
      }
      if (!state.onGround) {
        touchdownBannerUntil = 0;
      }
      wasOnGround = state.onGround;

      if (state.crashed) {
        bannerEl.hidden = false;
        bannerEl.className = 'hud-banner crash';
        bannerEl.textContent = 'CRASHED — Press R to Reset';
      } else if (paused) {
        bannerEl.hidden = false;
        bannerEl.className = 'hud-banner pause';
        bannerEl.textContent = 'PAUSED — Press P to Resume';
      } else if (performance.now() < touchdownBannerUntil && state.lastTouchdownFpm !== null) {
        const fpm = state.lastTouchdownFpm;
        const label = fpm < 180 ? 'BUTTER TOUCHDOWN' : fpm < 450 ? 'GOOD LANDING' : 'HARD LANDING';
        bannerEl.hidden = false;
        bannerEl.className = 'hud-banner touchdown';
        bannerEl.textContent = `${label} · ${fpm} FPM`;
      } else {
        bannerEl.hidden = true;
      }
    },

    toggleHelp(): void {
      helpEl.hidden = !helpEl.hidden;
    },
  };
}
