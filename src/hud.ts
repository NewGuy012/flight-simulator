import { GEAR_HEIGHT, type FlightState } from './physics';
import { getLocalRunwayCoords, type AirfieldDef } from './terrain';
import type { CameraMode, TimeOfDay } from './world';

const RAD2DEG = 180 / Math.PI;
const BEST_SCORE_KEY = 'flight-sim-best-score';

export interface HudViewState {
  cameraMode: CameraMode;
  timeOfDay: TimeOfDay;
  targetAirfield: AirfieldDef;
  windLabel: string;
  muted: boolean;
  paused: boolean;
  brake: boolean;
  assist: boolean;
}

export interface HudController {
  update(state: FlightState, view: HudViewState): void;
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

function loadBestScore(): number | null {
  try {
    const raw = localStorage.getItem(BEST_SCORE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function saveBestScore(score: number): void {
  try {
    localStorage.setItem(BEST_SCORE_KEY, String(score));
  } catch {
    // Ignore storage restriction errors
  }
}

export function createHud(): HudController {
  const iasEl = getEl('hud-ias');
  const gsEl = getEl('hud-gs');
  const altEl = getEl('hud-alt');
  const aglEl = getEl('hud-agl');
  const vsiEl = getEl('hud-vsi');
  const bestEl = getEl('hud-best');
  const hdgEl = getEl('hud-hdg');
  const rwyEl = getEl('hud-rwy');
  const thrFillEl = getEl('hud-thr-fill');
  const thrValEl = getEl('hud-thr-val');
  const trimEl = getEl('hud-trim');
  const flapsEl = getEl('hud-flaps');
  const brkEl = getEl('hud-brk');
  const windEl = getEl('hud-wind');
  const assistEl = getEl('hud-assist');
  const camEl = getEl('hud-cam');
  const todEl = getEl('hud-tod');
  const sfxEl = getEl('hud-sfx');
  const horizonEl = getEl<SVGGElement>('hud-horizon');
  const locGroupEl = getEl<SVGGElement>('hud-loc-group');
  const locNeedleEl = getEl<SVGPolygonElement>('hud-loc-needle');
  const gsGroupEl = getEl<SVGGElement>('hud-gs-group');
  const gsNeedleEl = getEl<SVGPolygonElement>('hud-gs-needle');
  const stallEl = getEl('hud-stall');
  const bannerEl = getEl('hud-banner');
  const helpEl = getEl('hud-help');

  let wasOnGround = true;
  let touchdownBannerUntil = 0;
  let bestScore = loadBestScore();

  return {
    update(state: FlightState, view: HudViewState): void {
      const { cameraMode, timeOfDay, targetAirfield, windLabel, muted, paused, brake, assist } = view;

      iasEl.textContent = String(Math.round(state.airspeedKnots));
      gsEl.textContent = `GS ${Math.round(state.groundspeedKnots)} KT`;
      altEl.textContent = String(Math.round(state.altitudeFeet));
      aglEl.textContent = `${Math.round(state.aglFeet)} AGL`;

      const vsi = Math.round(state.vsiFpm / 10) * 10;
      vsiEl.textContent = `${vsi >= 0 ? '+' : ''}${vsi} FPM`;

      hdgEl.textContent = `${pad3(state.headingDeg)}°`;

      // Target airfield bearing & distance
      const dx = targetAirfield.cx - state.position.x;
      const dz = targetAirfield.cz - state.position.z;
      const distMeters = Math.hypot(dx, dz);
      const distNm = (distMeters / 1852).toFixed(1);
      let rwyBrg = Math.atan2(dx, -dz) * RAD2DEG;
      if (rwyBrg < 0) rwyBrg += 360;
      const rel = ((rwyBrg - state.headingDeg + 540) % 360) - 180;
      const arrow = Math.abs(rel) < 12 ? '▲' : rel > 0 ? '▶' : '◀';
      rwyEl.textContent = `${targetAirfield.id} ${pad3(rwyBrg)}° ${arrow} ${distNm} NM`;

      const thrPct = Math.round(state.throttle * 100);
      thrFillEl.style.width = `${thrPct}%`;
      thrValEl.textContent = `${thrPct}%`;
      trimEl.textContent = `TRM ${Math.round(state.trim * 100)}%`;

      flapsEl.textContent = state.flaps > 0.5 ? 'FLAPS DOWN' : 'FLAPS UP';
      flapsEl.classList.toggle('active', state.flaps > 0.5);

      brkEl.classList.toggle('active', brake);
      windEl.textContent = windLabel;
      windEl.classList.toggle('active', windLabel !== 'CALM');
      assistEl.textContent = assist ? 'ASSIST' : 'MANUAL';
      assistEl.classList.toggle('active', assist);

      camEl.textContent = `CAM: ${cameraMode.toUpperCase()}`;
      todEl.textContent = timeOfDay.toUpperCase();
      sfxEl.textContent = muted ? 'MUTE' : 'SFX';
      sfxEl.classList.toggle('muted', muted);

      // Artificial horizon pitch & roll
      const pitchPx = Math.max(-75, Math.min(75, state.pitchDeg * 2.5));
      horizonEl.setAttribute(
        'transform',
        `rotate(${(-state.rollDeg).toFixed(2)}) translate(0, ${pitchPx.toFixed(2)})`,
      );

      // ILS localizer & glideslope needles within 3 NM while airborne
      const showIls = !state.onGround && distMeters < 5556;
      const vis = showIls ? 'visible' : 'hidden';
      locGroupEl.setAttribute('visibility', vis);
      gsGroupEl.setAttribute('visibility', vis);

      if (showIls) {
        const { lateral, along } = getLocalRunwayCoords(state.position.x, state.position.z, targetAirfield);
        const aimAlong = -targetAirfield.length / 2 + 140;
        const distToAim = Math.max(80, Math.abs(aimAlong - along));
        const locAngleDeg = Math.atan2(lateral, distToAim) * RAD2DEG;
        const locPx = Math.max(-38, Math.min(38, (-locAngleDeg / 5) * 38));
        locNeedleEl.setAttribute('transform', `translate(${locPx.toFixed(1)}, 0)`);

        const approachDist = Math.max(40, aimAlong - along);
        const heightAbove = Math.max(0, state.position.y - GEAR_HEIGHT - targetAirfield.elevation);
        const gsAngleDeg = Math.atan2(heightAbove, approachDist) * RAD2DEG;
        const gsErrDeg = gsAngleDeg - 3.0;
        const gsPx = Math.max(-38, Math.min(38, (gsErrDeg / 1.5) * 38));
        gsNeedleEl.setAttribute('transform', `translate(0, ${gsPx.toFixed(1)})`);
      }

      stallEl.hidden = !state.stalling;

      // Detect fresh safe touchdown for scored banner & best score persistence
      if (!wasOnGround && state.onGround && !state.crashed && state.lastTouchdown) {
        touchdownBannerUntil = performance.now() + 5000;
        if (state.lastTouchdown.onRunway && (bestScore === null || state.lastTouchdown.score > bestScore)) {
          bestScore = state.lastTouchdown.score;
          saveBestScore(bestScore);
        }
      }
      if (!state.onGround) {
        touchdownBannerUntil = 0;
      }
      wasOnGround = state.onGround;

      bestEl.textContent = bestScore !== null ? `BEST ${bestScore}` : 'BEST --';

      if (state.crashed) {
        bannerEl.hidden = false;
        bannerEl.className = 'hud-banner crash';
        bannerEl.textContent = 'CRASHED — Press R to Reset';
      } else if (paused) {
        bannerEl.hidden = false;
        bannerEl.className = 'hud-banner pause';
        bannerEl.textContent = 'PAUSED — Press P to Resume';
      } else if (performance.now() < touchdownBannerUntil && state.lastTouchdown) {
        const td = state.lastTouchdown;
        const clInfo = td.onRunway ? ` · ±${td.centerlineErrorM.toFixed(1)}m CL` : '';
        bannerEl.hidden = false;
        bannerEl.className = 'hud-banner touchdown';
        bannerEl.textContent = `${td.grade} · ${td.score}/100 · ${td.fpm} FPM${clInfo}`;
      } else {
        bannerEl.hidden = true;
      }
    },

    toggleHelp(): void {
      helpEl.hidden = !helpEl.hidden;
    },
  };
}
