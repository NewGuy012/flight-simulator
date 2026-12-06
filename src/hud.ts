import type { ControlMode } from './controls';
import { GEAR_HEIGHT, type FlightState } from './physics';
import { getActiveRunwayEnd, type AirfieldDef } from './terrain';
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
  controlMode: ControlMode;
}

export interface IlsGuidance {
  visible: boolean;
  showGlideslope: boolean;
  runwayNumber: string;
  locPx: number;
  gsPx: number;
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

/** Formats compass headings and bearings in aviation convention: 001°..360°. */
export function formatHeadingDeg(deg: number): string {
  const rounded = Math.round(deg) % 360;
  const norm = rounded < 0 ? rounded + 360 : rounded;
  return String(norm === 0 ? 360 : norm).padStart(3, '0');
}

/**
 * Computes bidirectional ILS localizer and glideslope deflections (in SVG px)
 * for whichever runway end (primary or reciprocal) matches the active approach.
 */
export function computeIlsGuidance(state: FlightState, af: AirfieldDef): IlsGuidance {
  const dx = af.cx - state.position.x;
  const dz = af.cz - state.position.z;
  const distMeters = Math.hypot(dx, dz);
  const active = getActiveRunwayEnd(state.position.x, state.position.z, state.headingDeg, af);
  const visible = !state.onGround && distMeters < 5556;

  if (!visible) {
    return {
      visible: false,
      showGlideslope: false,
      runwayNumber: active.runwayNumber,
      locPx: 0,
      gsPx: 0,
    };
  }

  // Localizer antenna at departure end keeps lateral guidance smooth through touchdown
  const distToLoc = Math.max(150, active.departureEndAlong - active.activeAlong);
  const locAngleDeg = Math.atan2(active.activeLateral, distToLoc) * RAD2DEG;
  const locPx = Math.max(-38, Math.min(38, (-locAngleDeg / 3.5) * 38));

  const approachDist = active.aimAlong - active.activeAlong;
  const showGlideslope = approachDist >= 15;
  let gsPx = 0;
  if (showGlideslope) {
    const heightAbove = Math.max(0, state.position.y - GEAR_HEIGHT - af.elevation);
    const gsAngleDeg = Math.atan2(heightAbove, approachDist) * RAD2DEG;
    const gsErrDeg = gsAngleDeg - 3.0;
    gsPx = Math.max(-38, Math.min(38, (gsErrDeg / 1.5) * 38));
  }

  return {
    visible: true,
    showGlideslope,
    runwayNumber: active.runwayNumber,
    locPx,
    gsPx,
  };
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
      const { cameraMode, timeOfDay, targetAirfield, windLabel, muted, paused, brake, controlMode } = view;

      iasEl.textContent = String(Math.round(state.airspeedKnots));
      gsEl.textContent = `GS ${Math.round(state.groundspeedKnots)} KT`;
      altEl.textContent = String(Math.round(state.altitudeFeet));
      aglEl.textContent = `${Math.round(state.aglFeet)} AGL`;

      const vsi = Math.round(state.vsiFpm / 10) * 10;
      vsiEl.textContent = `${vsi >= 0 ? '+' : ''}${vsi} FPM`;

      hdgEl.textContent = `${formatHeadingDeg(state.headingDeg)}°`;

      // Target airfield bearing, active runway designator & distance
      const dx = targetAirfield.cx - state.position.x;
      const dz = targetAirfield.cz - state.position.z;
      const distMeters = Math.hypot(dx, dz);
      const distNm = (distMeters / 1852).toFixed(1);
      let rwyBrg = Math.atan2(dx, -dz) * RAD2DEG;
      if (rwyBrg < 0) rwyBrg += 360;
      const rel = ((rwyBrg - state.headingDeg + 540) % 360) - 180;
      const arrow = Math.abs(rel) < 12 ? '▲' : rel > 0 ? '▶' : '◀';
      const ils = computeIlsGuidance(state, targetAirfield);
      rwyEl.textContent = `${targetAirfield.id} ${ils.runwayNumber} · ${formatHeadingDeg(rwyBrg)}° ${arrow} ${distNm} NM`;

      const thrPct = Math.round(state.throttle * 100);
      thrFillEl.style.width = `${thrPct}%`;
      thrValEl.textContent = `${thrPct}%`;
      trimEl.textContent = `TRM ${Math.round(state.trim * 100)}%`;

      flapsEl.textContent = state.flaps > 0.5 ? 'FLAPS DOWN' : 'FLAPS UP';
      flapsEl.classList.toggle('active', state.flaps > 0.5);

      brkEl.classList.toggle('active', brake);
      windEl.textContent = windLabel;
      windEl.classList.toggle('active', windLabel !== 'CALM');
      assistEl.textContent =
        controlMode === 'gamepad' ? 'GAMEPAD' : controlMode === 'assist' ? 'ASSIST' : 'MANUAL';
      assistEl.classList.toggle('active', controlMode === 'assist');
      assistEl.classList.toggle('gamepad', controlMode === 'gamepad');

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

      // Bidirectional ILS localizer & glideslope needles within 3 NM while airborne
      locGroupEl.setAttribute('visibility', ils.visible ? 'visible' : 'hidden');
      gsGroupEl.setAttribute('visibility', ils.visible && ils.showGlideslope ? 'visible' : 'hidden');

      if (ils.visible) {
        locNeedleEl.setAttribute('transform', `translate(${ils.locPx.toFixed(1)}, 0)`);
        if (ils.showGlideslope) {
          gsNeedleEl.setAttribute('transform', `translate(0, ${ils.gsPx.toFixed(1)})`);
        }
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
