import { getAircraftDef } from './aircraft';
import { TRAFFIC_ADVISORY_RANGE_M, type AmbientState } from './ambient';
import type { CarrierState } from './carrier';
import type { ControlMode } from './controls';
import { createMsfsGauges, type CompassWaypoint } from './gauges';
import { clamp, RAD2DEG } from './math';
import {
  createMinimap,
  DEFAULT_MINIMAP_RANGE_IDX,
  MINIMAP_RANGES_NM,
  type MinimapOrient,
} from './minimap';
import {
  formatDuration,
  formatMissionStepText,
  MISSIONS,
  type MissionObjectiveView,
  type MissionRuntime,
} from './missions';
import type { FlightState } from './physics';
import type { StuntEvent } from './stunts';
import { getActiveRunwayEnd, type AirfieldDef } from './terrain';
import { WEATHER_PRESETS } from './weather';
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

export interface WaypointHudCue {
  label: string;
  distNm: number;
  bearingDeg: number;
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
  ambient?: AmbientState;
  carrier?: CarrierState;
  smokeEnabled?: boolean;
  radioText?: string | null;
  replayInfo?: { elapsedSec: number; durationSec: number } | null;
  targetCue?: TargetHudCue | null;
  waypointCue?: WaypointHudCue | null;
  mission?: MissionRuntime | null;
  missionObjective?: MissionObjectiveView | null;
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
  showStunt(ev: StuntEvent): void;
  toggleHelp(): void;
  setMissionModalOpen(open: boolean, activeMissionId: string | null, records: Readonly<Record<string, number>>): void;
  isMissionModalOpen(): boolean;
  renderMissionList(
    activeMissionId: string | null,
    records: Readonly<Record<string, number>>,
    onSelectMission: (missionId: string) => void,
  ): void;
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
  const missionBtnEl = getEl('hud-mission');
  const rwyEl = getEl('hud-rwy');
  const brkEl = getEl('hud-brk');
  const windEl = getEl('hud-wind');
  const assistEl = getEl('hud-assist');
  const trafficBtnEl = getEl('hud-traffic');
  const smokeBtnEl = getEl('hud-smoke');
  const advisoryEl = getEl('hud-advisory');
  const weaponsEl = getEl('hud-weapons');
  const ammoEl = getEl('hud-ammo');
  const killsEl = getEl('hud-kills');
  const targetModeEl = getEl('hud-target-mode');
  const camEl = getEl('hud-cam');
  const todEl = getEl('hud-tod');
  const gfxEl = getEl('hud-gfx');
  const sfxEl = getEl('hud-sfx');
  const compassCanvasEl = getEl<HTMLCanvasElement>('hud-compass-canvas');
  const gaugesLeftCanvasEl = getEl<HTMLCanvasElement>('hud-gauges-left-canvas');
  const gaugesRightCanvasEl = getEl<HTMLCanvasElement>('hud-gauges-right-canvas');
  const minimapEl = getEl('hud-minimap');
  const minimapCanvasEl = getEl<HTMLCanvasElement>('hud-minimap-canvas');
  const minimapOrientEl = getEl('hud-minimap-orient');
  const minimapZoomEl = getEl('hud-minimap-zoom');
  const waypointPinEl = getEl('hud-waypoint-pin');
  const waypointNameEl = getEl('hud-waypoint-name');
  const waypointDistEl = getEl('hud-waypoint-dist');
  const missionCardEl = getEl('hud-mission-card');
  const missionTitleEl = getEl('hud-mission-title');
  const missionTimerEl = getEl('hud-mission-timer');
  const missionStepEl = getEl('hud-mission-step');
  const missionDoneBarEl = getEl('hud-mission-done-bar');
  const missionModalEl = getEl('hud-mission-modal');
  const missionsPropEl = getEl('hud-missions-prop');
  const missionsJetEl = getEl('hud-missions-jet');
  const pipperEl = getEl<SVGGElement>('hud-pipper');
  const locGroupEl = getEl<SVGGElement>('hud-loc-group');
  const locNeedleEl = getEl<SVGPolygonElement>('hud-loc-needle');
  const gsGroupEl = getEl<SVGGElement>('hud-gs-group');
  const gsNeedleEl = getEl<SVGPolygonElement>('hud-gs-needle');
  const targetBoxEl = getEl('hud-target-box');
  const targetLabelEl = getEl('hud-target-label');
  const stallEl = getEl('hud-stall');
  const stuntEl = getEl('hud-stunt');
  const radioEl = getEl('hud-radio');
  const bannerEl = getEl('hud-banner');
  const helpEl = getEl('hud-help');

  const minimap = createMinimap(minimapCanvasEl);
  const gauges = createMsfsGauges(compassCanvasEl, gaugesLeftCanvasEl, gaugesRightCanvasEl);
  let wasOnGround = true;
  let touchdownBannerUntil = 0;
  let stuntBannerUntil = 0;
  let stuntBannerText = '';
  let bestScore = loadBestScore();
  let lastMinimapDrawAt = 0;
  let lastMinimapRange = -1;
  let lastMinimapOrient: MinimapOrient | null = null;
  let lastGaugeDrawAt = 0;
  let lastMissionRenderId: string | null | undefined = undefined;
  let missionSelectCallback: ((missionId: string) => void) | null = null;
  const compassWp: CompassWaypoint = { label: 'VLY', bearingDeg: 0, distNm: 0 };

  function buildMissionCards(
    activeMissionId: string | null,
    records: Readonly<Record<string, number>>,
  ): void {
    const populate = (container: Element, aircraftId: 'prop' | 'jet') => {
      container.innerHTML = '';
      for (const m of MISSIONS) {
        if (m.aircraftId !== aircraftId) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `mission-item${m.id === activeMissionId ? ' active' : ''}`;
        const bestSec = records[m.id];
        const badge = bestSec !== undefined ? `<span class="mission-item-badge">DONE · ${formatDuration(bestSec)}</span>` : '';
        const windName = WEATHER_PRESETS[m.windIndex]?.label ?? 'CALM';
        const startType = m.spawn.airborne ? 'AIRBORNE' : 'RUNWAY';
        btn.innerHTML = `
          <div class="mission-item-top">
            <span class="mission-item-name">${m.title}</span>
            ${badge}
          </div>
          <div class="mission-item-desc">${m.summary}</div>
          <div class="mission-item-meta">${startType} · ${m.timeOfDay.toUpperCase()} · ${windName}</div>
        `;
        btn.addEventListener('click', () => {
          missionSelectCallback?.(m.id);
          btn.blur();
        });
        container.appendChild(btn);
      }
    };
    populate(missionsPropEl, 'prop');
    populate(missionsJetEl, 'jet');
  }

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
        ambient,
        carrier,
        smokeEnabled = false,
        radioText = null,
        replayInfo = null,
        targetCue,
        waypointCue,
        mission,
        missionObjective,
      } = view;
      const acDef = getAircraftDef(state.aircraftId);
      const isJet = state.aircraftId === 'jet';

      aircraftEl.textContent = acDef.hudLabel;
      aircraftEl.classList.toggle('jet', isJet);

      const dx = targetAirfield.cx - state.position.x;
      const dz = targetAirfield.cz - state.position.z;
      const rwyDistNm = Math.hypot(dx, dz) / 1852;
      let rwyBrg = Math.atan2(dx, -dz) * RAD2DEG;
      if (rwyBrg < 0) rwyBrg += 360;
      const rel = ((rwyBrg - state.headingDeg + 540) % 360) - 180;
      const arrow = Math.abs(rel) < 12 ? '▲' : rel > 0 ? '▶' : '◀';
      const ils = computeIlsGuidance(state, targetAirfield);
      rwyEl.textContent = `${targetAirfield.id} ${ils.runwayNumber} · ${formatHeadingDeg(rwyBrg)}° ${arrow} ${rwyDistNm.toFixed(1)} NM`;

      brkEl.textContent = isJet && !state.onGround ? 'AIRBRK' : 'BRK';
      brkEl.classList.toggle('active', brake);
      windEl.textContent = windLabel;
      windEl.classList.toggle('active', windLabel !== 'CALM');

      assistEl.textContent =
        controlMode === 'gamepad' ? 'GAMEPAD' : controlMode === 'assist' ? 'ASSIST' : 'MANUAL';
      assistEl.classList.toggle('active', controlMode === 'assist');
      assistEl.classList.toggle('gamepad', controlMode === 'gamepad');

      const trafficOn = ambient?.enabled ?? false;
      trafficBtnEl.textContent = trafficOn ? 'TFC: ON' : 'TFC: OFF';
      trafficBtnEl.classList.toggle('on', trafficOn);
      trafficBtnEl.classList.toggle('muted', !trafficOn);

      smokeBtnEl.classList.toggle('on', smokeEnabled);
      smokeBtnEl.classList.toggle('muted', !smokeEnabled);

      const prox = trafficOn && !state.crashed ? ambient?.nearestTraffic : null;
      if (prox && prox.isFormation) {
        advisoryEl.hidden = false;
        advisoryEl.className = 'pill formation';
        advisoryEl.textContent = `FORM · ${prox.aircraft.callsign} · ${Math.round(prox.distanceM)}m`;
      } else if (prox && !state.onGround && prox.distanceM <= TRAFFIC_ADVISORY_RANGE_M) {
        const altHundreds = Math.round(prox.relAltFt / 100);
        const altStr = altHundreds === 0 ? 'LVL' : `${altHundreds > 0 ? '+' : '-'}${Math.abs(altHundreds) * 100}FT`;
        advisoryEl.hidden = false;
        advisoryEl.className = prox.distanceM < 450 ? 'pill active' : 'pill advisory';
        advisoryEl.textContent = `TFC ${prox.clockPos} O'CK · ${altStr}`;
      } else {
        advisoryEl.hidden = true;
      }

      weaponsEl.hidden = !isJet || !weapons;
      pipperEl.setAttribute('visibility', isJet && cameraMode === 'chase' ? 'visible' : 'hidden');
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

      // World POI / Waypoint pin (like MSFS floating landmark marker)
      if (
        waypointCue &&
        !state.onGround &&
        !state.crashed &&
        cameraMode !== 'tower' &&
        waypointCue.screen.inFront &&
        waypointCue.distNm >= 0.1
      ) {
        const w = window.innerWidth;
        const h = window.innerHeight;
        const px = clamp(waypointCue.screen.x, 70, Math.max(70, w - 70));
        const py = clamp(waypointCue.screen.y, 72, Math.max(72, h - 165));
        waypointPinEl.hidden = false;
        waypointPinEl.style.left = `${px.toFixed(1)}px`;
        waypointPinEl.style.top = `${py.toFixed(1)}px`;
        waypointNameEl.textContent = waypointCue.label;
        waypointDistEl.textContent = `${waypointCue.distNm.toFixed(2)} NM`;
      } else {
        waypointPinEl.hidden = true;
      }

      // Active Mission Tracker Card
      if (mission) {
        missionBtnEl.textContent = `MSN: ${mission.mission.title.toUpperCase()}`;
        missionBtnEl.classList.add('on');
        missionCardEl.hidden = false;
        missionTitleEl.textContent = mission.mission.title.toUpperCase();
        missionTimerEl.textContent = formatDuration(mission.completionTimeSec ?? mission.elapsedSec);
        const distPart = missionObjective ? ` (${missionObjective.distNm.toFixed(1)} NM)` : '';
        missionStepEl.textContent = `${formatMissionStepText(mission)}${distPart}`;
      } else {
        missionBtnEl.textContent = 'MISSIONS';
        missionBtnEl.classList.remove('on');
        missionCardEl.hidden = true;
      }

      const nowMs = performance.now();
      const showMinimap = view.minimapVisible ?? true;
      minimapEl.hidden = !showMinimap;
      if (showMinimap) {
        const rangeNm = view.minimapRangeNm ?? MINIMAP_RANGES_NM[DEFAULT_MINIMAP_RANGE_IDX];
        const orient = view.minimapOrient ?? 'heading';
        minimapOrientEl.textContent = orient === 'heading' ? 'HDG' : 'N-UP';
        minimapZoomEl.textContent = `${rangeNm} NM`;
        const minimapIntervalMs = quality === 'simple' ? 65 : 0;
        if (
          nowMs - lastMinimapDrawAt >= minimapIntervalMs ||
          rangeNm !== lastMinimapRange ||
          orient !== lastMinimapOrient ||
          lastMissionRenderId !== (mission?.mission.id ?? null)
        ) {
          lastMinimapDrawAt = nowMs;
          lastMinimapRange = rangeNm;
          lastMinimapOrient = orient;
          lastMissionRenderId = mission?.mission.id ?? null;
          minimap.update(state, { rangeNm, orient, targetAirfield, weapons, ambient, carrier, missionObjective });
        }
      }

      camEl.textContent = `CAM: ${cameraMode.toUpperCase()}`;
      camEl.classList.toggle('on', cameraMode === 'cockpit');
      todEl.textContent = timeOfDay.toUpperCase();
      gfxEl.textContent = quality === 'simple' ? 'GFX: SIMPLE' : 'GFX: ADVANCED';
      gfxEl.classList.toggle('on', quality === 'advanced');
      document.body.classList.toggle('gfx-advanced', quality === 'advanced');
      sfxEl.textContent = muted ? 'SOUND: OFF' : 'SOUND: ON';
      sfxEl.classList.toggle('muted', muted);
      sfxEl.classList.toggle('on', !muted);
      sfxEl.setAttribute('aria-pressed', String(!muted));

      locGroupEl.setAttribute('visibility', ils.visible ? 'visible' : 'hidden');
      gsGroupEl.setAttribute('visibility', ils.visible && ils.showGlideslope ? 'visible' : 'hidden');
      if (ils.visible) {
        locNeedleEl.setAttribute('transform', `translate(${ils.locPx.toFixed(1)}, 0)`);
        if (ils.showGlideslope) {
          gsNeedleEl.setAttribute('transform', `translate(0, ${ils.gsPx.toFixed(1)})`);
        }
      }

      stallEl.hidden = !state.stalling;
      const showStuntNow = !state.crashed && Boolean(stuntBannerText) && nowMs < stuntBannerUntil;
      stuntEl.hidden = !showStuntNow;
      if (showStuntNow) {
        stuntEl.textContent = stuntBannerText;
      }

      radioEl.hidden = !radioText;
      if (radioText) {
        radioEl.textContent = `📻 ${radioText}`;
      }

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

      if (waypointCue) {
        compassWp.label = waypointCue.label;
        compassWp.bearingDeg = waypointCue.bearingDeg;
        compassWp.distNm = waypointCue.distNm;
      } else {
        compassWp.label = `${targetAirfield.id} ${ils.runwayNumber}`;
        compassWp.bearingDeg = rwyBrg;
        compassWp.distNm = rwyDistNm;
      }

      const gaugeIntervalMs = quality === 'simple' ? 36 : 0;
      if (nowMs - lastGaugeDrawAt >= gaugeIntervalMs) {
        lastGaugeDrawAt = nowMs;
        gauges.update(state, compassWp, ils, bestScore);
      }

      let bannerClass = '';
      let bannerText = '';
      const missionCompleted = Boolean(mission?.completed);
      if (replayInfo) {
        bannerClass = 'hud-banner pause';
        bannerText = `REPLAY · ${replayInfo.elapsedSec.toFixed(1)}s / ${replayInfo.durationSec.toFixed(1)}s · C Cam · I/Esc Exit`;
      } else if (state.crashed) {
        bannerClass = 'hud-banner crash';
        bannerText = mission ? 'MISSION FAILED — Press R to Retry' : 'CRASHED — Press R to Reset';
      } else if (missionCompleted && mission) {
        bannerClass = 'hud-banner touchdown';
        const scorePart = mission.completionScore !== null ? ` · Landing ${mission.completionScore}/100` : '';
        bannerText = `MISSION COMPLETE · ${mission.mission.title} · ${formatDuration(mission.completionTimeSec ?? mission.elapsedSec)}${scorePart}`;
      } else if (paused && missionModalEl.hidden) {
        bannerClass = 'hud-banner pause';
        bannerText = 'PAUSED — Press P to Resume';
      } else if (state.catapultArmed) {
        bannerClass = 'hud-banner pause';
        bannerText = 'CATAPULT ARMED — Release B to Launch';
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
      missionDoneBarEl.hidden = !missionCompleted || state.crashed;
    },

    showStunt(ev: StuntEvent): void {
      stuntBannerText = `★ ${ev.title} · ${ev.detail} · +${ev.points}`;
      stuntBannerUntil = performance.now() + 3400;
    },

    toggleHelp(): void {
      helpEl.hidden = !helpEl.hidden;
    },

    setMissionModalOpen(
      open: boolean,
      activeMissionId: string | null,
      records: Readonly<Record<string, number>>,
    ): void {
      if (open) {
        buildMissionCards(activeMissionId, records);
      }
      missionModalEl.hidden = !open;
    },

    isMissionModalOpen(): boolean {
      return !missionModalEl.hidden;
    },

    renderMissionList(
      activeMissionId: string | null,
      records: Readonly<Record<string, number>>,
      onSelectMission: (missionId: string) => void,
    ): void {
      missionSelectCallback = onSelectMission;
      buildMissionCards(activeMissionId, records);
    },
  };
}
