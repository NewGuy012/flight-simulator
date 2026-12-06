import { getAircraftDef } from './aircraft';
import type { ControlMode } from './controls';
import { clamp, RAD2DEG } from './math';
import {
  createMinimap,
  DEFAULT_MINIMAP_RANGE_IDX,
  MINIMAP_RANGES_NM,
  type MinimapOrient,
} from './minimap';
import type { FlightState } from './physics';
import { getActiveRunwayEnd, type AirfieldDef } from './terrain';
import type { TargetKind, WeaponSystemState } from './weapons';
import type { CameraMode, GraphicsQuality, ProjectedScreenPoint, TimeOfDay } from './world';

const BEST_SCORE_KEY = 'flight-sim-best-score';

export interface TargetHudCue {
  kind: TargetKind;
  distNm: number;
  locked: boolean;
  lockStrength: number;
  designated: boolean;
  screen: ProjectedScreenPoint;
}

export interface HudViewState {
  cameraMode: CameraMode;
  timeOfDay: TimeOfDay;
  quality?: GraphicsQuality;
  targetAirfield: AirfieldDef;
  windLabel: string;
  muted: boolean;
  paused: boolean;
  brake: boolean;
  controlMode: ControlMode;
  weapons?: WeaponSystemState;
  targetCue?: TargetHudCue | null;
  minimapVisible?: boolean;
  minimapRangeNm?: number;
  minimapOrient?: MinimapOrient;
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

// Formats headings in aviation convention: 001..360
export function formatHeadingDeg(deg: number): string {
  const rounded = Math.round(deg) % 360;
  const norm = rounded < 0 ? rounded + 360 : rounded;
  return String(norm === 0 ? 360 : norm).padStart(3, '0');
}

// Bidirectional ILS localizer/glideslope deflections (SVG px) for active approach end
export function computeIlsGuidance(state: FlightState, af: AirfieldDef): IlsGuidance {
  const distMeters = Math.hypot(af.cx - state.position.x, af.cz - state.position.z);
  const active = getActiveRunwayEnd(state.position.x, state.position.z, state.headingDeg, af);
  const visible = !state.onGround && distMeters < 5556;

  if (!visible) {
    return { visible: false, showGlideslope: false, runwayNumber: active.runwayNumber, locPx: 0, gsPx: 0 };
  }

  // Localizer antenna at departure end keeps lateral guidance smooth through touchdown
  const distToLoc = Math.max(150, active.departureEndAlong - active.activeAlong);
  const locAngleDeg = Math.atan2(active.activeLateral, distToLoc) * RAD2DEG;
  const locPx = clamp((-locAngleDeg / 3.5) * 38, -38, 38);

  const approachDist = active.aimAlong - active.activeAlong;
  const showGlideslope = approachDist >= 15;
  let gsPx = 0;
  if (showGlideslope) {
    const gearHeight = getAircraftDef(state.aircraftId).gearHeight;
    const heightAbove = Math.max(0, state.position.y - gearHeight - af.elevation);
    const gsErrDeg = Math.atan2(heightAbove, approachDist) * RAD2DEG - 3.0;
    gsPx = clamp((gsErrDeg / 1.5) * 38, -38, 38);
  }

  return { visible: true, showGlideslope, runwayNumber: active.runwayNumber, locPx, gsPx };
}

function loadBestScore(): number | null {
  try {
    const raw = localStorage.getItem(BEST_SCORE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 100 ? parsed : null;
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
  const aircraftEl = getEl('hud-aircraft');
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
  const weaponsEl = getEl('hud-weapons');
  const ammoEl = getEl('hud-ammo');
  const killsEl = getEl('hud-kills');
  const targetModeEl = getEl('hud-target-mode');
  const camEl = getEl('hud-cam');
  const todEl = getEl('hud-tod');
  const gfxEl = getEl('hud-gfx');
  const sfxEl = getEl('hud-sfx');
  const minimapEl = getEl('hud-minimap');
  const minimapCanvasEl = getEl<HTMLCanvasElement>('hud-minimap-canvas');
  const minimapOrientEl = getEl('hud-minimap-orient');
  const minimapZoomEl = getEl('hud-minimap-zoom');
  const horizonEl = getEl<SVGGElement>('hud-horizon');
  const pipperEl = getEl<SVGGElement>('hud-pipper');
  const locGroupEl = getEl<SVGGElement>('hud-loc-group');
  const locNeedleEl = getEl<SVGPolygonElement>('hud-loc-needle');
  const gsGroupEl = getEl<SVGGElement>('hud-gs-group');
  const gsNeedleEl = getEl<SVGPolygonElement>('hud-gs-needle');
  const targetBoxEl = getEl('hud-target-box');
  const targetLabelEl = getEl('hud-target-label');
  const stallEl = getEl('hud-stall');
  const bannerEl = getEl('hud-banner');
  const helpEl = getEl('hud-help');

  const minimap = createMinimap(minimapCanvasEl);
  let wasOnGround = true;
  let touchdownBannerUntil = 0;
  let bestScore = loadBestScore();
  let lastMinimapDrawAt = 0;
  let lastMinimapRange = -1;
  let lastMinimapOrient: MinimapOrient | null = null;

  return {
    update(state: FlightState, view: HudViewState): void {
      const {
        cameraMode,
        timeOfDay,
        quality = 'simple',
        targetAirfield,
        windLabel,
        muted,
        paused,
        brake,
        controlMode,
        weapons,
        targetCue,
      } = view;
      const acDef = getAircraftDef(state.aircraftId);
      const isJet = state.aircraftId === 'jet';

      aircraftEl.textContent = acDef.hudLabel;
      aircraftEl.classList.toggle('jet', isJet);

      iasEl.textContent = String(Math.round(state.airspeedKnots));
      gsEl.textContent = isJet
        ? `M ${state.mach.toFixed(2)} · ${state.gForce.toFixed(1)}G`
        : `GS ${Math.round(state.groundspeedKnots)} KT`;
      altEl.textContent = String(Math.round(state.altitudeFeet));
      aglEl.textContent = `${Math.round(state.aglFeet)} AGL`;

      const vsi = Math.round(state.vsiFpm / 10) * 10;
      vsiEl.textContent = `${vsi >= 0 ? '+' : ''}${vsi} FPM`;
      hdgEl.textContent = `${formatHeadingDeg(state.headingDeg)}°`;

      const dx = targetAirfield.cx - state.position.x;
      const dz = targetAirfield.cz - state.position.z;
      const distNm = (Math.hypot(dx, dz) / 1852).toFixed(1);
      let rwyBrg = Math.atan2(dx, -dz) * RAD2DEG;
      if (rwyBrg < 0) rwyBrg += 360;
      const rel = ((rwyBrg - state.headingDeg + 540) % 360) - 180;
      const arrow = Math.abs(rel) < 12 ? '▲' : rel > 0 ? '▶' : '◀';
      const ils = computeIlsGuidance(state, targetAirfield);
      rwyEl.textContent = `${targetAirfield.id} ${ils.runwayNumber} · ${formatHeadingDeg(rwyBrg)}° ${arrow} ${distNm} NM`;

      const thrPct = Math.round(state.throttle * 100);
      thrFillEl.style.width = `${thrPct}%`;
      thrFillEl.classList.toggle('afterburner', state.afterburner);
      thrValEl.textContent = state.afterburner ? `${thrPct}% AB` : `${thrPct}%`;
      thrValEl.classList.toggle('afterburner', state.afterburner);
      trimEl.textContent = `TRM ${Math.round(state.trim * 100)}%`;

      flapsEl.textContent = state.flaps > 0.5 ? 'FLAPS DOWN' : 'FLAPS UP';
      flapsEl.classList.toggle('active', state.flaps > 0.5);
      brkEl.textContent = isJet && !state.onGround ? 'AIRBRK' : 'BRK';
      brkEl.classList.toggle('active', brake);
      windEl.textContent = windLabel;
      windEl.classList.toggle('active', windLabel !== 'CALM');

      assistEl.textContent =
        controlMode === 'gamepad' ? 'GAMEPAD' : controlMode === 'assist' ? 'ASSIST' : 'MANUAL';
      assistEl.classList.toggle('active', controlMode === 'assist');
      assistEl.classList.toggle('gamepad', controlMode === 'gamepad');

      weaponsEl.hidden = !isJet || !weapons;
      pipperEl.setAttribute('visibility', isJet && cameraMode !== 'tower' ? 'visible' : 'hidden');
      if (isJet && weapons) {
        const empty = !weapons.unlimitedAmmo && weapons.ammoRemaining <= 0;
        ammoEl.textContent = weapons.unlimitedAmmo
          ? 'AIM-9 × ∞'
          : empty
            ? 'AIM-9 EMPTY'
            : `AIM-9 × ${weapons.ammoRemaining}`;
        ammoEl.classList.toggle('armed', !empty);
        ammoEl.classList.toggle('empty', empty);
        killsEl.textContent = `TGT ${weapons.kills}`;
        targetModeEl.textContent = weapons.designatedTargetId
          ? weapons.designatedTargetId.toUpperCase()
          : 'SEEK: AUTO';
        targetModeEl.classList.toggle('jet', weapons.designatedTargetId !== null);
      }

      if (isJet && targetCue && !state.crashed && cameraMode !== 'tower') {
        targetBoxEl.hidden = false;
        const w = window.innerWidth;
        const h = window.innerHeight;
        let sx = targetCue.screen.x;
        let sy = targetCue.screen.y;
        if (!targetCue.screen.inFront) {
          sx = w - sx;
          sy = h - sy;
          const cx = w * 0.5;
          const cy = h * 0.5;
          const vx = sx - cx;
          const vy = sy - cy;
          const len = Math.hypot(vx, vy) || 1;
          sx = cx + (vx / len) * Math.max(w, h);
          sy = cy + (vy / len) * Math.max(w, h);
        }
        const padX = 68;
        const padTop = 64;
        const padBottom = 84;
        const clampedX = clamp(sx, padX, Math.max(padX, w - padX));
        const clampedY = clamp(sy, padTop, Math.max(padTop, h - padBottom));
        targetBoxEl.style.left = `${clampedX.toFixed(1)}px`;
        targetBoxEl.style.top = `${clampedY.toFixed(1)}px`;

        const fullLock = targetCue.locked && targetCue.lockStrength >= 0.98;
        targetBoxEl.className = fullLock
          ? 'target-box locked'
          : targetCue.locked
            ? 'target-box tracking'
            : targetCue.designated
              ? 'target-box designated'
              : 'target-box';

        const kindLabel = targetCue.kind === 'drone' ? 'DRONE' : 'BARGE';
        const prefix = fullLock
          ? 'LOCK'
          : targetCue.locked
            ? 'TRK'
            : targetCue.designated
              ? `TGT ${kindLabel}`
              : kindLabel;
        targetLabelEl.textContent = `${prefix} · ${targetCue.distNm.toFixed(1)} NM`;
      } else {
        targetBoxEl.hidden = true;
      }

      const showMinimap = view.minimapVisible ?? true;
      minimapEl.hidden = !showMinimap;
      if (showMinimap) {
        const rangeNm = view.minimapRangeNm ?? MINIMAP_RANGES_NM[DEFAULT_MINIMAP_RANGE_IDX];
        const orient = view.minimapOrient ?? 'heading';
        minimapOrientEl.textContent = orient === 'heading' ? 'HDG' : 'N-UP';
        minimapZoomEl.textContent = `${rangeNm} NM`;
        const nowMs = performance.now();
        const minimapIntervalMs = quality === 'simple' ? 65 : 0;
        if (
          nowMs - lastMinimapDrawAt >= minimapIntervalMs ||
          rangeNm !== lastMinimapRange ||
          orient !== lastMinimapOrient
        ) {
          lastMinimapDrawAt = nowMs;
          lastMinimapRange = rangeNm;
          lastMinimapOrient = orient;
          minimap.update(state, { rangeNm, orient, targetAirfield, weapons });
        }
      }

      camEl.textContent = `CAM: ${cameraMode.toUpperCase()}`;
      todEl.textContent = timeOfDay.toUpperCase();
      gfxEl.textContent = quality === 'simple' ? 'GFX: SIMPLE' : 'GFX: ADVANCED';
      gfxEl.classList.toggle('on', quality === 'advanced');
      document.body.classList.toggle('gfx-advanced', quality === 'advanced');
      sfxEl.textContent = muted ? 'SOUND: OFF' : 'SOUND: ON';
      sfxEl.classList.toggle('muted', muted);
      sfxEl.classList.toggle('on', !muted);
      sfxEl.setAttribute('aria-pressed', String(!muted));

      const pitchPx = clamp(state.pitchDeg * 2.5, -75, 75);
      horizonEl.setAttribute(
        'transform',
        `rotate(${(-state.rollDeg).toFixed(2)}) translate(0, ${pitchPx.toFixed(2)})`,
      );

      locGroupEl.setAttribute('visibility', ils.visible ? 'visible' : 'hidden');
      gsGroupEl.setAttribute('visibility', ils.visible && ils.showGlideslope ? 'visible' : 'hidden');
      if (ils.visible) {
        locNeedleEl.setAttribute('transform', `translate(${ils.locPx.toFixed(1)}, 0)`);
        if (ils.showGlideslope) {
          gsNeedleEl.setAttribute('transform', `translate(0, ${ils.gsPx.toFixed(1)})`);
        }
      }

      stallEl.hidden = !state.stalling;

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

      let bannerClass = '';
      let bannerText = '';
      if (state.crashed) {
        bannerClass = 'hud-banner crash';
        bannerText = 'CRASHED — Press R to Reset';
      } else if (paused) {
        bannerClass = 'hud-banner pause';
        bannerText = 'PAUSED — Press P to Resume';
      } else if (performance.now() < touchdownBannerUntil && state.lastTouchdown) {
        const td = state.lastTouchdown;
        const clInfo = td.onRunway ? ` · ±${td.centerlineErrorM.toFixed(1)}m CL` : '';
        bannerClass = 'hud-banner touchdown';
        bannerText = `${td.grade} · ${td.score}/100 · ${td.fpm} FPM${clInfo}`;
      }
      bannerEl.hidden = !bannerText;
      if (bannerText) {
        bannerEl.className = bannerClass;
        bannerEl.textContent = bannerText;
      }
    },

    toggleHelp(): void {
      helpEl.hidden = !helpEl.hidden;
    },
  };
}
