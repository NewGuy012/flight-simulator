import {
  AIRCRAFT,
  AIRCRAFT_GROUPS,
  DEFAULT_AIRCRAFT,
  getAircraftBriefing,
  getAircraftDef,
  isArmedAircraft,
  isJetClass,
  isWaterBomberCapable,
  type AircraftGroupId,
  type AircraftId,
} from './aircraft';
import { TRAFFIC_ADVISORY_ALT_FT, TRAFFIC_ADVISORY_RANGE_M, type AmbientState } from './ambient';
import type { CarrierState } from './carrier';
import type { ControlMode } from './controls';
import { getEjectionTelemetry, isEjectionArmed, type EjectionState } from './ejection';
import { SMOKE_PALETTE_LABELS, type SmokePalette } from './effects';
import { FIRE_CUT_THROTTLE_MAX, getActiveFailureLabels, hasActiveFailure, type FailureState } from './failures';
import type { FirefightingState } from './firefighting';
import { createMsfsGauges, ensureCanvasSize, type CompassWaypoint } from './gauges';
import type { GhostTrack, TrailRecorder } from './ghost';
import { DISCOVERY_CATALOG, createLogbookState, type DiscoveryCategory, type LogbookState } from './logbook';
import {
  createWorldMap,
  setToggleBtn,
  type MapLiveData,
  type MapWaypoint,
} from './mapChart';
import { clamp, computeBearingDeg, createRng, formatHeadingDeg, NM_TO_METERS, RAD2DEG, wrapDeltaDeg } from './math';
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
import { LOW_FUEL_WARN_FRAC, type RefuelState } from './refuel';
import type { StormCellState } from './storm';
import type { StuntEvent } from './stunts';
import { getActiveRunwayEnd, getAirfieldAirportId, type AirfieldDef } from './terrain';
import { WEATHER_PRESETS } from './weather';
import type { TargetKind, WeaponSystemState } from './weapons';
import type { CameraMode, GraphicsQuality, ProjectedScreenPoint, TimeOfDay } from './world';
import type { WorldLifeState } from './worldLife';

const BEST_SCORE_KEY = 'flight-sim-best-score';

const TARGET_KIND_LABEL: Record<TargetKind, string> = {
  drone: 'DRONE',
  bandit: 'BANDIT',
  barge: 'BARGE',
  frigate: 'FRIGATE',
  radar: 'RADAR',
  carrier: 'CVN-71',
};

export interface TargetHudCue {
  kind: TargetKind;
  distNm: number;
  locked: boolean;
  lockStrength: number;
  designated: boolean;
  turretTracked?: boolean;
  hp?: number;
  maxHp?: number;
  screen: ProjectedScreenPoint;
}

export interface WaypointHudCue {
  label: string;
  distNm: number;
  bearingDeg: number;
  screen: ProjectedScreenPoint;
}

interface HudViewState {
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
  eject?: EjectionState;
  firefighting?: FirefightingState;
  refuel?: RefuelState;
  storm?: StormCellState;
  failures?: FailureState;
  emergPanelOpen?: boolean;
  smokeEnabled?: boolean;
  smokePalette?: SmokePalette;
  ghostEnabled?: boolean;
  missileCamEnabled?: boolean;
  missileCamActive?: boolean;
  ghostSplitSec?: number | null;
  ghostMinimap?: { active: boolean; x: number; z: number; track?: GhostTrack | null } | null;
  radioText?: string | null;
  radioStaticActive?: boolean;
  compassJitterDeg?: number;
  replayInfo?: { elapsedSec: number; durationSec: number; speed: number; paused: boolean } | null;
  targetCue?: TargetHudCue | null;
  waypointCue?: WaypointHudCue | null;
  mission?: MissionRuntime | null;
  missionObjective?: MissionObjectiveView | null;
  customWaypoint?: MapWaypoint | null;
  trail?: TrailRecorder | null;
  logbook?: LogbookState;
  minimapVisible?: boolean;
  minimapRangeNm?: number;
  minimapOrient?: MinimapOrient;
  cleanView?: boolean;
  nowMs?: number;
  logbookCount?: number;
  squawkCode?: string;
  squawkEntry?: string;
  squawkPanelOpen?: boolean;
  liveIsNight?: boolean;
  worldLife?: WorldLifeState;
}

export interface IlsGuidance {
  visible: boolean;
  showGlideslope: boolean;
  runwayNumber: string;
  locPx: number;
  gsPx: number;
}

interface HangarViewState {
  open: boolean;
  initialLaunch: boolean;
  selectedIdx: number;
  unlockedMask: number;
  airfieldLabel: string;
  timeLabel: string;
  weatherLabel: string;
  autoRotate: boolean;
  muted: boolean;
  quality: GraphicsQuality;
}

interface HudController {
  update(state: FlightState, view: HudViewState): void;
  setHangarView(view: HangarViewState | { open: false }): void;
  showStunt(ev: StuntEvent, nowMs?: number): void;
  toggleHelp(): void;
  isHelpOpen(): boolean;
  setMissionModalOpen(open: boolean, activeMissionId: string | null, records: Readonly<Record<string, number>>): void;
  isMissionModalOpen(): boolean;
  setLogbookModalOpen(open: boolean, logbook: LogbookState): void;
  isLogbookModalOpen(): boolean;
  setMapModalOpen(open: boolean, state?: FlightState, live?: MapLiveData): void;
  isMapModalOpen(): boolean;
  panMap(dxPx: number, dyPx: number): void;
  zoomMap(factor: number): void;
  centerMapOnAircraft(state: FlightState): void;
  cycleModalFocus(shiftHeld: boolean): boolean;
  reset(): void;
}

function getEl<T extends Element = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing HUD element #${id}`);
  return el as unknown as T;
}

export function computeIlsGuidance(state: FlightState, af: AirfieldDef): IlsGuidance {
  const distMeters = Math.hypot(af.cx - state.position.x, af.cz - state.position.z);
  const active = getActiveRunwayEnd(state.position.x, state.position.z, state.headingDeg, af);
  if (state.onGround || !Number.isFinite(distMeters) || distMeters >= 5556) {
    return { visible: false, showGlideslope: false, runwayNumber: active.runwayNumber, locPx: 0, gsPx: 0 };
  }

  // Localizer antenna at departure end keeps lateral guidance smooth through touchdown
  const distToLoc = Math.max(150, active.departureEndAlong - active.activeAlong);
  const locAngleDeg = Math.atan2(active.activeLateral, distToLoc) * RAD2DEG;
  const locPx = Number.isFinite(locAngleDeg) ? clamp((-locAngleDeg / 3.5) * 38, -38, 38) : 0;

  const approachDist = active.aimAlong - active.activeAlong;
  const showGlideslope = Number.isFinite(approachDist) && approachDist >= 15;
  let gsPx = 0;
  if (showGlideslope) {
    const gearHeight = getAircraftDef(state.aircraftId).gearHeight;
    const heightAbove = Math.max(0, state.position.y - gearHeight - af.elevation);
    const gsErrDeg = Math.atan2(heightAbove, approachDist) * RAD2DEG - 3.0;
    gsPx = Number.isFinite(gsErrDeg) ? clamp((gsErrDeg / 1.5) * 38, -38, 38) : 0;
  }

  return { visible: true, showGlideslope, runwayNumber: active.runwayNumber, locPx, gsPx };
}

export function parseBestScore(raw: string | null | undefined): number | null {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 100 ? parsed : null;
}

function loadBestScore(): number | null {
  try {
    return parseBestScore(localStorage.getItem(BEST_SCORE_KEY));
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

function makeDiv(className: string, text?: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

const textCache = new WeakMap<Element, string>();
const classCache = new WeakMap<Element, string>();
const hiddenCache = new WeakMap<HTMLElement, boolean>();
const attrCache = new WeakMap<Element, Map<string, string>>();
const transformCache = new WeakMap<HTMLElement, string>();

function setText(el: Element, text: string): void {
  if (textCache.get(el) === text) return;
  textCache.set(el, text);
  if (el.textContent !== text) el.textContent = text;
}

function setClass(el: Element, cls: string): void {
  if (classCache.get(el) === cls) return;
  classCache.set(el, cls);
  if (el.className !== cls) el.className = cls;
}

function setHidden(el: HTMLElement, hidden: boolean): void {
  if (hiddenCache.get(el) === hidden) return;
  hiddenCache.set(el, hidden);
  if (el.hidden !== hidden) el.hidden = hidden;
}

function setAttr(el: Element, name: string, val: string): void {
  let map = attrCache.get(el);
  if (!map) {
    map = new Map();
    attrCache.set(el, map);
  }
  if (map.get(name) === val) return;
  map.set(name, val);
  if (el.getAttribute(name) !== val) el.setAttribute(name, val);
}

function setTransform(el: HTMLElement, val: string): void {
  if (transformCache.get(el) === val) return;
  transformCache.set(el, val);
  if (el.style.transform !== val) el.style.transform = val;
}

function updateAmmoPill(
  el: HTMLElement,
  label: string,
  remaining: number,
  safed: boolean,
  safedText: string,
): void {
  const empty = safed || remaining <= 0;
  setText(el, safed ? safedText : empty ? `${label} EMPTY` : `${label} × ${remaining}`);
  el.classList.toggle('armed', !empty);
  el.classList.toggle('empty', empty);
}

interface HudCallbacks {
  onSelectMission: (missionId: string) => void;
  onSelectAirfield: (airfieldId: string) => void;
  onPinWaypoint: (wp: MapWaypoint) => void;
  onClearWaypoint: () => void;
  onSelectHangarAircraft: (aircraftIdx: number) => void;
}

export function createHud(callbacks: HudCallbacks, signal?: AbortSignal): HudController {
  const { onSelectMission } = callbacks;
  let cachedVw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  let cachedVh = typeof window !== 'undefined' ? window.innerHeight : 720;
  if (typeof window !== 'undefined') {
    window.addEventListener(
      'resize',
      () => {
        cachedVw = window.innerWidth;
        cachedVh = window.innerHeight;
      },
      { signal },
    );
  }
  const hudEl = getEl('hud');
  const aircraftEl = getEl('hud-aircraft');
  const missionBtnEl = getEl('hud-mission');
  const mapBtnEl = getEl('hud-map');
  const mapModalEl = getEl('hud-map-modal');
  const mapCloseBtnEl = getEl('hud-map-close');
  const rwyEl = getEl('hud-rwy');
  const brkEl = getEl('hud-brk');
  const windEl = getEl('hud-wind');
  const assistEl = getEl('hud-assist');
  const trafficBtnEl = getEl('hud-traffic');
  const smokeBtnEl = getEl('hud-smoke');
  const waterBtnEl = getEl('hud-water');
  const nozzleBtnEl = getEl('hud-nozzle');
  const ghostBtnEl = getEl('hud-ghost');
  const mcamBtnEl = getEl('hud-mcam');
  const ejectBtnEl = getEl('hud-eject');
  const emergBtnEl = getEl('hud-emerg');
  const squawkBtnEl = getEl('hud-squawk');
  const squawkPanelEl = getEl('hud-squawk-panel');
  const squawkEntryEl = getEl('hud-squawk-entry');
  const logbookBtnEl = getEl('hud-logbook');
  const logbookModalEl = getEl('hud-logbook-modal');
  const logbookCloseBtnEl = getEl('hud-logbook-close');
  const logbookStatsEl = getEl('hud-logbook-stats');
  const logbookAeroEl = getEl('hud-logbook-aero');
  const logbookExpEl = getEl('hud-logbook-exp');
  const logbookSecEl = getEl('hud-logbook-sec');
  const fireBottleBtnEl = getEl('hud-fire-bottle');
  const cautionEl = getEl('hud-caution');
  const fuelAlertEl = getEl('hud-fuel-alert');
  const emergPanelEl = getEl('hud-emerg-panel');
  const failBirdsBtnEl = getEl('hud-fail-birds');
  const failEngOutBtnEl = getEl('hud-fail-engout');
  const failFireBtnEl = getEl('hud-fail-fire');
  const failGearBtnEl = getEl('hud-fail-gear');
  const failFlapsBtnEl = getEl('hud-fail-flaps');
  const failHydBtnEl = getEl('hud-fail-hyd');
  const advisoryEl = getEl('hud-advisory');
  const weaponsEl = getEl('hud-weapons');
  const ammoEl = getEl('hud-ammo');
  const gunAmmoEl = getEl('hud-gun-ammo');
  const flaresBtnEl = getEl('hud-flares');
  const killsEl = getEl('hud-kills');
  const targetModeEl = getEl('hud-target-mode');
  const turretModeEl = getEl('hud-turret-mode');
  const camEl = getEl('hud-cam');
  const todEl = getEl('hud-tod');
  const stormBtnEl = getEl('hud-storm');
  const gfxEl = getEl('hud-gfx');
  const sfxEl = getEl('hud-sfx');
  const cleanBtnEl = getEl('hud-clean');
  const restoreBtnEl = getEl('hud-restore');
  const pauseEl = getEl('hud-pause');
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
  const missionSplitEl = getEl('hud-mission-split');
  const missionTimerEl = getEl('hud-mission-timer');
  const missionStepEl = getEl('hud-mission-step');
  const missionDoneBarEl = getEl('hud-mission-done-bar');
  const failBarEl = getEl('hud-fail-bar');
  const failToFreeEl = getEl('hud-fail-to-free');
  const missionModalEl = getEl('hud-mission-modal');
  const missionCloseBtnEl = getEl('hud-mission-close');
  const missionsPropEl = getEl('hud-missions-prop');
  const missionsJetEl = getEl('hud-missions-jet');
  const missionsVtolEl = getEl('hud-missions-vtol');
  const pipperEl = getEl<SVGGElement>('hud-pipper');
  const locGroupEl = getEl<SVGGElement>('hud-loc-group');
  const locNeedleEl = getEl<SVGPolygonElement>('hud-loc-needle');
  const gsGroupEl = getEl<SVGGElement>('hud-gs-group');
  const gsNeedleEl = getEl<SVGPolygonElement>('hud-gs-needle');
  const targetBoxEl = getEl('hud-target-box');
  const targetLabelEl = getEl('hud-target-label');
  const rwrEl = getEl('hud-rwr');
  const stallEl = getEl('hud-stall');
  const stuntEl = getEl('hud-stunt');
  const radioEl = getEl('hud-radio');
  const bannerEl = getEl('hud-banner');
  const helpBtnEl = getEl('hud-help-btn');
  const helpEl = getEl('hud-help');
  const rainCanvasEl = getEl<HTMLCanvasElement>('hud-rain-canvas');
  const gVignetteEl = getEl('hud-g-vignette');
  const hangarEl = getEl('hud-hangar');
  const hangarCountEl = getEl('hud-hangar-count');
  const hangarGroupsEl = getEl('hud-hangar-groups');
  const hangarFleetEl = getEl('hud-hangar-fleet');
  const hangarProfileEl = getEl('hud-hangar-profile');
  const hangarNameEl = getEl('hud-hangar-name');
  const hangarRoleEl = getEl('hud-hangar-role');
  const hangarClassEl = getEl('hud-hangar-class');
  const hangarTaglineEl = getEl('hud-hangar-tagline');
  const hangarBarSpeedEl = getEl('hud-hangar-bar-speed');
  const hangarValSpeedEl = getEl('hud-hangar-val-speed');
  const hangarBarAgilityEl = getEl('hud-hangar-bar-agility');
  const hangarValAgilityEl = getEl('hud-hangar-val-agility');
  const hangarBarThrustEl = getEl('hud-hangar-bar-thrust');
  const hangarValThrustEl = getEl('hud-hangar-val-thrust');
  const hangarBarRangeEl = getEl('hud-hangar-bar-range');
  const hangarValRangeEl = getEl('hud-hangar-val-range');
  const hangarSpecsEl = getEl('hud-hangar-specs');
  const hangarBadgesEl = getEl('hud-hangar-badges');
  const hangarTipEl = getEl('hud-hangar-tip');
  const hangarAirfieldEl = getEl<HTMLButtonElement>('hud-hangar-airfield');
  const hangarTodEl = getEl<HTMLButtonElement>('hud-hangar-tod');
  const hangarWeatherEl = getEl<HTMLButtonElement>('hud-hangar-weather');
  const hangarOrbitEl = getEl<HTMLButtonElement>('hud-hangar-orbit');
  const hangarSfxEl = getEl<HTMLButtonElement>('hud-hangar-sfx');
  const hangarResumeEl = getEl<HTMLButtonElement>('hud-hangar-resume');
  const hangarStartEl = getEl<HTMLButtonElement>('hud-hangar-start');

  const hudRand = createRng(909);
  const rainDrops = Array.from({ length: 44 }, (_, i) => ({
    x: hudRand(),
    y: hudRand(),
    speed: 0.75 + (i % 5) * 0.22,
    len: 14 + (i % 4) * 7,
  }));

  const minimap = createMinimap(minimapCanvasEl);
  const gauges = createMsfsGauges(compassCanvasEl, gaugesLeftCanvasEl, gaugesRightCanvasEl);
  const worldMap = createWorldMap(
    {
      canvas: getEl<HTMLCanvasElement>('hud-map-canvas'),
      cursorEl: getEl('hud-map-cursor'),
      catsEl: getEl('hud-map-cats'),
      listEl: getEl('hud-map-list'),
      inspectorTitleEl: getEl('hud-map-inspector-title'),
      inspectorBadgeEl: getEl('hud-map-inspector-badge'),
      inspectorMetaEl: getEl('hud-map-inspector-meta'),
      inspectorDescEl: getEl('hud-map-inspector-desc'),
      inspectorTipEl: getEl('hud-map-inspector-tip'),
      pinBtnEl: getEl<HTMLButtonElement>('hud-map-pin'),
      clearPinBtnEl: getEl<HTMLButtonElement>('hud-map-clear-pin'),
      focusBtnEl: getEl<HTMLButtonElement>('hud-map-focus'),
      zoomInBtnEl: getEl<HTMLButtonElement>('hud-map-zoom-in'),
      zoomOutBtnEl: getEl<HTMLButtonElement>('hud-map-zoom-out'),
      fitBtnEl: getEl<HTMLButtonElement>('hud-map-fit'),
      centerBtnEl: getEl<HTMLButtonElement>('hud-map-center'),
      layerGridBtnEl: getEl<HTMLButtonElement>('hud-map-layer-grid'),
      layerWeatherBtnEl: getEl<HTMLButtonElement>('hud-map-layer-weather'),
      layerTrafficBtnEl: getEl<HTMLButtonElement>('hud-map-layer-traffic'),
      layerTrailBtnEl: getEl<HTMLButtonElement>('hud-map-layer-trail'),
    },
    {
      onSelectAirfield: callbacks.onSelectAirfield,
      onPinWaypoint: callbacks.onPinWaypoint,
      onClearWaypoint: callbacks.onClearWaypoint,
    },
    signal,
  );
  const fallbackLogbook = createLogbookState();
  let wasOnGround = true;
  let touchdownBannerUntil = 0;
  let stuntBannerUntil = 0;
  let stuntBannerText = '';
  let lastRainMs = -1;
  let prevModalFocus: HTMLElement | null = null;
  let bestScore = loadBestScore();
  let lastHangarProfileSig = '';
  let lastHangarDockSig = '';
  const lastIdxByGroup = new Map<AircraftGroupId, number>();
  const compassWp: CompassWaypoint = { label: 'VLY', bearingDeg: 0, distNm: 0 };

  function buildMissionCards(
    activeMissionId: string | null,
    records: Readonly<Record<string, number>>,
  ): void {
    const populate = (container: Element, ...aircraftIds: AircraftId[]) => {
      const fragment = document.createDocumentFragment();
      for (const m of MISSIONS) {
        if (!aircraftIds.includes(m.aircraftId)) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `mission-item${m.id === activeMissionId ? ' active' : ''}`;

        const top = makeDiv('mission-item-top');
        const title = document.createElement('span');
        title.className = 'mission-item-name';
        title.textContent = m.title;
        top.appendChild(title);

        const bestSec = records[m.id];
        if (bestSec !== undefined) {
          const badge = document.createElement('span');
          badge.className = 'mission-item-badge';
          badge.textContent = `DONE · ${formatDuration(bestSec)}`;
          top.appendChild(badge);
        } else if (m.badge) {
          const badge = document.createElement('span');
          badge.className = 'mission-item-badge emerg';
          badge.textContent = m.badge;
          top.appendChild(badge);
        }

        const windName = WEATHER_PRESETS[m.windIndex]?.label ?? 'CALM';
        const startType = m.spawn.airborne
          ? 'AIRBORNE'
          : m.spawn.airfieldId === 'CVN'
            ? 'CARRIER'
            : 'RUNWAY';
        const craftPrefix = m.aircraftId === 'hornet' ? 'F/A-18E · ' : '';
        btn.append(
          top,
          makeDiv('mission-item-desc', m.summary),
          makeDiv('mission-item-meta', `${craftPrefix}${startType} · ${m.timeOfDay.toUpperCase()} · ${windName}`),
        );
        btn.dataset.missionId = m.id;
        fragment.appendChild(btn);
      }
      container.replaceChildren(fragment);
    };
    populate(missionsPropEl, 'prop');
    populate(missionsJetEl, 'jet', 'hornet');
    populate(missionsVtolEl, 'vtol');
  }

  missionModalEl.addEventListener(
    'click',
    (e) => {
      const btn = (e.target as Element | null)?.closest('button[data-mission-id]');
      if (!(btn instanceof HTMLButtonElement)) return;
      const missionId = btn.dataset.missionId;
      btn.blur();
      if (missionId) onSelectMission(missionId);
    },
    { signal },
  );

  hangarGroupsEl.addEventListener(
    'click',
    (e) => {
      const btn = (e.target as Element | null)?.closest('button[data-group-target-idx]');
      if (!(btn instanceof HTMLButtonElement)) return;
      const targetIdx = Number(btn.dataset.groupTargetIdx);
      btn.blur();
      if (btn.dataset.groupActive !== '1' && Number.isInteger(targetIdx)) {
        callbacks.onSelectHangarAircraft(targetIdx);
      }
    },
    { signal },
  );

  hangarFleetEl.addEventListener(
    'click',
    (e) => {
      const btn = (e.target as Element | null)?.closest('button[data-aircraft-idx]');
      if (!(btn instanceof HTMLButtonElement)) return;
      const idx = Number(btn.dataset.aircraftIdx);
      btn.blur();
      if (Number.isInteger(idx)) {
        callbacks.onSelectHangarAircraft(idx);
      }
    },
    { signal },
  );

  function buildLogbookCards(logbook: LogbookState): void {
    logbookStatsEl.textContent = `${logbook.unlockedIds.size} / ${DISCOVERY_CATALOG.length} DISCOVERIES · BEST COMBO ×${logbook.bestCombo} · TOTAL ${logbook.totalScore} PTS`;
    const populate = (container: Element, category: DiscoveryCategory) => {
      const fragment = document.createDocumentFragment();
      for (const entry of DISCOVERY_CATALOG) {
        if (entry.category !== category) continue;
        const unlocked = logbook.unlockedIds.has(entry.id);
        const card = makeDiv(`logbook-entry${unlocked ? '' : ' locked'}`);
        const top = makeDiv('mission-item-top');
        const name = document.createElement('span');
        name.className = 'mission-item-name';
        name.textContent = unlocked ? entry.title : '???';
        const badge = document.createElement('span');
        badge.className = `mission-item-badge${unlocked ? '' : ' emerg'}`;
        badge.textContent = unlocked ? `UNLOCKED · ${entry.points}` : `${entry.points} PTS`;
        top.append(name, badge);
        card.append(top, makeDiv('mission-item-desc', entry.hint));
        fragment.appendChild(card);
      }
      container.replaceChildren(fragment);
    };
    populate(logbookAeroEl, 'aerobatics');
    populate(logbookExpEl, 'expedition');
    populate(logbookSecEl, 'secrets');
  }

  function setModalOpen(modalEl: HTMLElement, closeBtnEl: HTMLElement, open: boolean): void {
    const allModals = [missionModalEl, logbookModalEl, mapModalEl];
    if (open) {
      const anyOpen = allModals.some((el) => !el.hidden);
      if (!anyOpen) {
        prevModalFocus =
          typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
      }
      for (const el of allModals) {
        if (el !== modalEl) el.hidden = true;
      }
      hangarEl.hidden = true;
      modalEl.hidden = false;
      closeBtnEl.focus?.();
      return;
    }
    modalEl.hidden = true;
    if (hudEl.classList.contains('hangar-open')) hangarEl.hidden = false;
    prevModalFocus?.focus?.();
    prevModalFocus = null;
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
        eject,
        firefighting,
        refuel,
        storm,
        failures,
        emergPanelOpen = false,
        smokeEnabled = false,
        smokePalette = 'default',
        ghostEnabled = false,
        missileCamEnabled = false,
        missileCamActive = false,
        ghostSplitSec = null,
        ghostMinimap = null,
        radioText = null,
        radioStaticActive = false,
        compassJitterDeg = 0,
        replayInfo = null,
        targetCue,
        waypointCue,
        mission,
        missionObjective,
        customWaypoint = null,
        trail = null,
        logbook,
        cleanView = false,
        logbookCount = 0,
        squawkCode = '1200',
        squawkEntry = '1200',
        squawkPanelOpen = false,
        liveIsNight = false,
        worldLife,
      } = view;
      hudEl.classList.toggle('clean-view', cleanView);
      hudEl.classList.toggle('lightning-flash', Boolean(storm && storm.nearMissTimerSec > 0 && storm.lightningFlash > 0.34));
      setAttr(cleanBtnEl, 'aria-pressed', String(cleanView));
      setHidden(restoreBtnEl, !cleanView);
      const nowMs = view.nowMs ?? performance.now();
      const acDef = getAircraftDef(state.aircraftId);
      const isJet = isJetClass(state.aircraftId);
      const isArmed = isArmedAircraft(state.aircraftId);
      const pilotOut = Boolean(eject && eject.phase !== 'none');
      const anyModalOpen = !missionModalEl.hidden || !logbookModalEl.hidden || !mapModalEl.hidden;
      const isPaused = replayInfo ? replayInfo.paused : paused && !anyModalOpen;
      document.body.classList.toggle('gfx-advanced', quality === 'advanced');

      if (!cleanView) {
        setText(aircraftEl, acDef.hudLabel);
        aircraftEl.classList.toggle('jet', isJet);

        const ils = computeIlsGuidance(state, targetAirfield);
        const afLabel = getAirfieldAirportId(targetAirfield);
        const rwyDistNm = Math.hypot(targetAirfield.cx - state.position.x, targetAirfield.cz - state.position.z) / NM_TO_METERS;
        const rwyBrg = computeBearingDeg(state.position.x, state.position.z, targetAirfield.cx, targetAirfield.cz);
        const pin = !missionObjective ? customWaypoint : null;
        const navDistNm = pin ? Math.hypot(pin.x - state.position.x, pin.z - state.position.z) / NM_TO_METERS : rwyDistNm;
        const navBrg = pin ? computeBearingDeg(state.position.x, state.position.z, pin.x, pin.z) : rwyBrg;
        const navRel = wrapDeltaDeg(state.headingDeg, navBrg);
        const navArrow = Math.abs(navRel) < 12 ? '▲' : navRel > 0 ? '▶' : '◀';
        const navTag = pin ? `PIN ${pin.label}` : `${afLabel} ${ils.runwayNumber}`;
        setText(rwyEl, `${navTag} · ${formatHeadingDeg(navBrg)}° ${navArrow} ${navDistNm.toFixed(1)} NM`);
        mapBtnEl.classList.toggle('on', Boolean(customWaypoint));

        setText(brkEl, isJet && !state.onGround ? 'AIRBRK' : 'BRK');
        brkEl.classList.toggle('active', brake);
        setText(windEl, windLabel);
        windEl.classList.toggle('active', windLabel !== 'CALM');

        setText(
          assistEl,
          controlMode === 'gamepad' ? 'GAMEPAD' : controlMode === 'assist' ? 'ASSIST' : 'MANUAL',
        );
        assistEl.classList.toggle('active', controlMode === 'assist');
        assistEl.classList.toggle('gamepad', controlMode === 'gamepad');

        const trafficOn = ambient?.enabled ?? false;
        setToggleBtn(trafficBtnEl, trafficOn, trafficOn ? 'TFC: ON' : 'TFC: OFF');
        setToggleBtn(smokeBtnEl, smokeEnabled, SMOKE_PALETTE_LABELS[smokePalette]);
        setToggleBtn(ghostBtnEl, ghostEnabled, ghostMinimap?.track ? 'GHOST' : 'TRAIL');

        setHidden(mcamBtnEl, !isArmed);
        mcamBtnEl.classList.toggle('on', missileCamEnabled && !missileCamActive);
        mcamBtnEl.classList.toggle('jet', missileCamActive);
        mcamBtnEl.classList.toggle('muted', !missileCamEnabled);
        setAttr(mcamBtnEl, 'aria-pressed', String(missileCamEnabled));

        setHidden(waterBtnEl, !isWaterBomberCapable(state.aircraftId) || pilotOut);
        setHidden(nozzleBtnEl, acDef.vtolMaxNozzleDeg <= 0 || pilotOut);
        if (!nozzleBtnEl.hidden) {
          const nozDeg = Math.round(state.nozzleDeg ?? 0);
          setText(nozzleBtnEl, `NOZ ${nozDeg}°`);
          setClass(
            nozzleBtnEl,
            nozDeg >= 75 ? 'hud-btn compact jet' : nozDeg >= 30 ? 'hud-btn compact on' : 'hud-btn compact muted',
          );
        }
        if (!waterBtnEl.hidden) {
          if (!firefighting?.active) {
            setText(waterBtnEl, 'FIRE OPS');
            setClass(waterBtnEl, 'hud-btn compact muted');
          } else if (firefighting.scooping) {
            setText(waterBtnEl, `SCOOP ${Math.round(firefighting.tankLoadFrac * 100)}%`);
            setClass(waterBtnEl, 'hud-btn compact on');
          } else if (firefighting.dropping) {
            setText(waterBtnEl, 'DROPPING');
            setClass(waterBtnEl, 'hud-btn compact jet');
          } else {
            setText(waterBtnEl, `H2O ${Math.round(firefighting.tankLoadFrac * 100)}%`);
            setClass(
              waterBtnEl,
              firefighting.tankLoadFrac > 0.05 ? 'hud-btn compact on' : 'hud-btn compact empty',
            );
          }
        }
        if (pilotOut && eject) {
          setText(ejectBtnEl, eject.phase === 'landed' ? 'CHUTE OK' : 'CHUTE');
          setClass(ejectBtnEl, 'hud-btn compact on');
        } else if (eject && isEjectionArmed(eject, nowMs)) {
          setText(ejectBtnEl, 'CONFIRM!');
          setClass(ejectBtnEl, 'hud-btn compact jet');
        } else {
          setText(ejectBtnEl, 'EJECT');
          setClass(ejectBtnEl, 'hud-btn compact empty');
        }

        const anyFail = failures ? hasActiveFailure(failures) : false;
        setClass(
          emergBtnEl,
          anyFail
            ? 'hud-btn compact empty'
            : emergPanelOpen
              ? 'hud-btn compact on'
              : 'hud-btn compact muted',
        );
        setAttr(emergBtnEl, 'aria-pressed', String(emergPanelOpen));
        const showCaution = anyFail && !pilotOut && !state.crashed;
        setHidden(cautionEl, !showCaution);
        if (showCaution && failures) {
          setText(cautionEl, `CAUTION · ${getActiveFailureLabels(failures).join(' · ')}`);
        }
        const showBottle = Boolean(failures?.engineFire && !pilotOut && !state.crashed);
        setHidden(fireBottleBtnEl, !showBottle);
        if (showBottle && failures) {
          if (failures.fireBottlesRemaining <= 0) {
            setText(fireBottleBtnEl, 'BOTTLE EMPTY');
            setClass(fireBottleBtnEl, 'hud-btn compact muted');
          } else if (state.throttle > FIRE_CUT_THROTTLE_MAX) {
            setText(fireBottleBtnEl, 'BOTTLE (CUT THR)');
            setClass(fireBottleBtnEl, 'hud-btn compact jet');
          } else {
            setText(fireBottleBtnEl, 'PULL FIRE BOTTLE');
            setClass(fireBottleBtnEl, 'hud-btn compact on');
          }
        }

        setHidden(emergPanelEl, !emergPanelOpen);
        setText(logbookBtnEl, `LOGBOOK ${logbookCount}/${DISCOVERY_CATALOG.length}`);
        setText(squawkBtnEl, `SQK ${squawkCode}`);
        setClass(
          squawkBtnEl,
          `hud-btn compact${squawkCode === '7700' || squawkCode === '7600' ? ' empty' : squawkCode === '0051' || squawkCode === '1986' ? ' on' : ''}`,
        );
        setAttr(squawkBtnEl, 'aria-expanded', String(squawkPanelOpen));
        setHidden(squawkPanelEl, !squawkPanelOpen);
        if (squawkPanelOpen) {
          setText(squawkEntryEl, squawkEntry.padEnd(4, '-'));
        }
        if (emergPanelOpen && failures) {
          for (const [el, label, active, activeClass] of [
            [failBirdsBtnEl, failures.randomEnabled ? 'BIRDS: ON' : 'BIRDS: OFF', failures.randomEnabled, 'on'],
            [failEngOutBtnEl, undefined, failures.engineOut, 'empty'],
            [failFireBtnEl, undefined, failures.engineFire, 'jet'],
            [failGearBtnEl, undefined, failures.gearJam, 'empty'],
            [failFlapsBtnEl, undefined, failures.flapJam, 'empty'],
            [failHydBtnEl, undefined, failures.hydraulicsDegraded, 'empty'],
          ] as const) {
            if (label) setText(el, label);
            setClass(el, `hud-btn compact ${active ? activeClass : 'muted'}`);
            setAttr(el, 'aria-pressed', String(Boolean(active)));
          }
        }

        const prox = trafficOn && !state.crashed ? ambient?.nearestTraffic : null;
        if (prox && prox.isFormation) {
          setHidden(advisoryEl, false);
          setClass(advisoryEl, 'pill formation');
          setText(advisoryEl, `FORM · ${prox.aircraft.callsign} · ${Math.round(prox.distanceM)}m`);
        } else if (
          prox &&
          !state.onGround &&
          prox.distanceM <= TRAFFIC_ADVISORY_RANGE_M &&
          Math.abs(prox.relAltFt) <= TRAFFIC_ADVISORY_ALT_FT
        ) {
          const altHundreds = Math.round(prox.relAltFt / 100);
          const altStr = altHundreds === 0 ? 'LVL' : `${altHundreds > 0 ? '+' : '-'}${Math.abs(altHundreds) * 100}FT`;
          setHidden(advisoryEl, false);
          setClass(advisoryEl, prox.distanceM < 450 ? 'pill active' : 'pill advisory');
          setText(advisoryEl, `TFC ${prox.clockPos} O'CK · ${altStr}`);
        } else {
          setHidden(advisoryEl, true);
        }

        if (state.fuel <= 0 && !pilotOut && !state.crashed) {
          setHidden(fuelAlertEl, false);
          setClass(fuelAlertEl, 'pill caution');
          setText(fuelAlertEl, 'FUEL EMPTY · FLAMEOUT');
        } else if (refuel?.mode === 'aerial') {
          setHidden(fuelAlertEl, false);
          setClass(fuelAlertEl, 'pill formation');
          setText(fuelAlertEl, `AAR REFUEL · ${Math.round(state.fuel * 100)}%`);
        } else if (refuel?.mode === 'ground') {
          setHidden(fuelAlertEl, false);
          setClass(fuelAlertEl, 'pill formation');
          setText(fuelAlertEl, `SERVICING · FUEL ${Math.round(state.fuel * 100)}%`);
        } else if (refuel?.approaching && !state.crashed && !pilotOut) {
          const vCue = refuel.relVerticalM > 3 ? '↓' : refuel.relVerticalM < -3 ? '↑' : '•';
          const lCue = refuel.relLateralM > 4 ? '←' : refuel.relLateralM < -4 ? '→' : '•';
          setHidden(fuelAlertEl, false);
          setClass(fuelAlertEl, 'pill advisory');
          setText(fuelAlertEl, `AAR ${Math.round(refuel.drogueDistM)}m · ${lCue}${vCue}`);
        } else if (state.fuel <= LOW_FUEL_WARN_FRAC && !state.crashed && !pilotOut) {
          setHidden(fuelAlertEl, false);
          setClass(fuelAlertEl, state.fuel <= 0.12 ? 'pill caution' : 'pill active');
          setText(fuelAlertEl, `LOW FUEL · ${Math.round(state.fuel * 100)}%`);
        } else {
          setHidden(fuelAlertEl, true);
        }

        const hasFlares = acDef.flareCapacity > 0;
        setHidden(weaponsEl, !weapons || (!isArmed && !hasFlares) || pilotOut);
        setAttr(pipperEl, 'visibility', isArmed && !pilotOut && cameraMode === 'chase' ? 'visible' : 'hidden');
        setHidden(ammoEl, !isArmed);
        setHidden(gunAmmoEl, !isArmed);
        setHidden(killsEl, !isArmed);
        setHidden(targetModeEl, !isArmed);
        setHidden(turretModeEl, !isArmed);
        if (weapons && (isArmed || hasFlares)) {
          const weaponsSafed = weapons.friendlyFirePenalty !== null;
          if (isArmed) {
            updateAmmoPill(ammoEl, 'AIM-9', weapons.ammoRemaining, weaponsSafed, 'SAFED');
            updateAmmoPill(gunAmmoEl, 'GUN', weapons.gunAmmoRemaining, weaponsSafed, 'GUN SAFED');
            setText(killsEl, `TGT ${weapons.kills}`);
            setText(
              targetModeEl,
              weapons.designatedTargetId ? weapons.designatedTargetId.toUpperCase() : 'SEEK: AUTO',
            );
            targetModeEl.classList.toggle('jet', weapons.designatedTargetId !== null);
            setText(
              turretModeEl,
              weaponsSafed
                ? 'TURRET: LOCKED'
                : weapons.turretMode === 'auto'
                  ? 'TURRET: AUTO'
                  : 'TURRET: MAN',
            );
            const turretAuto = !weaponsSafed && weapons.turretMode === 'auto';
            turretModeEl.classList.toggle('on', turretAuto);
            setAttr(turretModeEl, 'aria-pressed', String(turretAuto));
          }

          const flaresEmpty = weapons.flaresRemaining <= 0;
          const flaresUrgent = !flaresEmpty && weapons.missileWarning;
          setText(flaresBtnEl, flaresEmpty ? 'FLR EMPTY' : `FLR × ${weapons.flaresRemaining}`);
          flaresBtnEl.classList.toggle('on', !flaresEmpty && !flaresUrgent);
          flaresBtnEl.classList.toggle('jet', flaresUrgent);
          flaresBtnEl.classList.toggle('empty', flaresEmpty);
        }

        if (
          targetCue &&
          !state.crashed &&
          !pilotOut &&
          cameraMode !== 'tower' &&
          Number.isFinite(targetCue.screen.x) &&
          Number.isFinite(targetCue.screen.y)
        ) {
          setHidden(targetBoxEl, false);
          const w = cachedVw;
          const h = cachedVh;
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
          const tx = clamp(sx, 68, Math.max(68, w - 68)).toFixed(1);
          const ty = clamp(sy, 64, Math.max(64, h - 84)).toFixed(1);
          setTransform(targetBoxEl, `translate3d(${tx}px, ${ty}px, 0) translate(-50%, -50%)`);

          const fullLock = targetCue.locked && targetCue.lockStrength >= 0.98;
          setClass(
            targetBoxEl,
            fullLock
              ? 'target-box locked'
              : targetCue.locked
                ? 'target-box tracking'
                : targetCue.designated || targetCue.turretTracked
                  ? 'target-box designated'
                  : 'target-box',
          );

          const kindLabel = TARGET_KIND_LABEL[targetCue.kind];
          const hpTag =
            targetCue.maxHp && targetCue.maxHp > 1 && targetCue.hp !== undefined
              ? ` ${targetCue.hp}/${targetCue.maxHp}`
              : '';
          const prefix = fullLock
            ? targetCue.kind === 'carrier'
              ? `LOCK ${kindLabel}`
              : 'LOCK'
            : targetCue.locked
              ? targetCue.kind === 'carrier'
                ? `TRK ${kindLabel}`
                : 'TRK'
              : targetCue.designated
                ? `TGT ${kindLabel}`
                : targetCue.turretTracked
                  ? `GUN ${kindLabel}`
                  : kindLabel;
          setText(targetLabelEl, `${prefix}${hpTag} · ${targetCue.distNm.toFixed(1)} NM`);
        } else {
          setHidden(targetBoxEl, true);
        }

        if (
          waypointCue &&
          ((!state.onGround && !state.crashed) || (pilotOut && eject?.phase === 'chute')) &&
          cameraMode !== 'tower' &&
          waypointCue.screen.inFront &&
          Number.isFinite(waypointCue.screen.x) &&
          Number.isFinite(waypointCue.screen.y) &&
          waypointCue.distNm >= 0.1
        ) {
          const w = cachedVw;
          const h = cachedVh;
          setHidden(waypointPinEl, false);
          const wx = clamp(waypointCue.screen.x, 70, Math.max(70, w - 70)).toFixed(1);
          const wy = clamp(waypointCue.screen.y, 72, Math.max(72, h - 165)).toFixed(1);
          setTransform(waypointPinEl, `translate3d(${wx}px, ${wy}px, 0) translate(-50%, -100%)`);
          setText(waypointNameEl, waypointCue.label);
          setText(
            waypointDistEl,
            `${waypointCue.distNm < 0.5 ? waypointCue.distNm.toFixed(2) : waypointCue.distNm.toFixed(1)} NM`,
          );
        } else {
          setHidden(waypointPinEl, true);
        }

        if (mission) {
          setText(missionBtnEl, `MSN: ${mission.mission.title.toUpperCase()}`);
          const msnTitle = `${mission.mission.title} — Select mission (O)`;
          if (missionBtnEl.title !== msnTitle) missionBtnEl.title = msnTitle;
          missionBtnEl.classList.add('on');
          setHidden(missionCardEl, false);
          setText(missionTitleEl, mission.mission.title.toUpperCase());
          setText(missionTimerEl, formatDuration(mission.completionTimeSec ?? mission.elapsedSec));
          if (ghostEnabled && ghostSplitSec !== null && !mission.completed && !mission.failed) {
            const sign = ghostSplitSec <= 0 ? '-' : '+';
            setHidden(missionSplitEl, false);
            setText(missionSplitEl, `${sign}${Math.abs(ghostSplitSec).toFixed(1)}s`);
            missionSplitEl.classList.toggle('behind', ghostSplitSec > 0);
          } else {
            setHidden(missionSplitEl, true);
          }
          const distPart = missionObjective ? ` (${missionObjective.distNm.toFixed(1)} NM)` : '';
          setText(missionStepEl, `${formatMissionStepText(mission)}${distPart}`);
        } else {
          setText(missionBtnEl, 'MISSIONS');
          if (missionBtnEl.title !== 'Select mission (O)') missionBtnEl.title = 'Select mission (O)';
          missionBtnEl.classList.remove('on');
          setHidden(missionCardEl, true);
          setHidden(missionSplitEl, true);
        }

        const showMinimap = view.minimapVisible ?? true;
        setHidden(minimapEl, !showMinimap);
        if (showMinimap && !anyModalOpen) {
          const rangeNm = view.minimapRangeNm ?? MINIMAP_RANGES_NM[DEFAULT_MINIMAP_RANGE_IDX];
          const orient = view.minimapOrient ?? 'heading';
          setText(minimapOrientEl, orient === 'heading' ? 'HDG' : 'N-UP');
          setText(minimapZoomEl, `${rangeNm} NM`);
          minimap.update(state, {
            rangeNm,
            orient,
            targetAirfield,
            viewportWidth: cachedVw,
            paused: isPaused,
            weapons,
            ambient,
            carrier,
            firefighting,
            refuel,
            storm,
            missionObjective,
            customWaypoint,
            worldLife,
            ghost: ghostEnabled ? ghostMinimap : null,
          });
        }

        setText(camEl, `CAM: ${pilotOut && cameraMode === 'cockpit' ? 'HELMET' : cameraMode.toUpperCase()}`);
        camEl.classList.toggle('on', cameraMode === 'cockpit');
        setText(todEl, timeOfDay === 'live' ? (liveIsNight ? 'LIVE ☾' : 'LIVE ☀') : timeOfDay.toUpperCase());
        todEl.classList.toggle('on', timeOfDay === 'live');
        const stormOn = Boolean(storm?.active);
        setText(stormBtnEl, stormOn ? 'STORM: ON' : 'STORM');
        setClass(stormBtnEl, stormOn ? 'hud-btn compact jet' : 'hud-btn compact muted');
        setAttr(stormBtnEl, 'aria-pressed', String(stormOn));
        setText(gfxEl, quality === 'simple' ? 'GFX: SIMPLE' : 'GFX: ADVANCED');
        gfxEl.classList.toggle('on', quality === 'advanced');
        setToggleBtn(sfxEl, !muted, muted ? 'SOUND: OFF' : 'SOUND: ON');
        sfxEl.classList.toggle('attn', muted && !pilotOut && (!state.onGround || state.throttle > 0.05));
        setText(pauseEl, isPaused ? 'RESUME' : 'PAUSE');
        pauseEl.classList.toggle('jet', isPaused);
        setAttr(pauseEl, 'aria-pressed', String(isPaused));

        setAttr(locGroupEl, 'visibility', ils.visible ? 'visible' : 'hidden');
        setAttr(gsGroupEl, 'visibility', ils.visible && ils.showGlideslope ? 'visible' : 'hidden');
        if (ils.visible) {
          setAttr(locNeedleEl, 'transform', `translate(${ils.locPx.toFixed(1)}, 0)`);
          if (ils.showGlideslope) {
            setAttr(gsNeedleEl, 'transform', `translate(0, ${ils.gsPx.toFixed(1)})`);
          }
        }

        const showMissileRwr = !state.crashed && !pilotOut && Boolean(weapons?.missileWarning);
        const showCiwsRwr = !state.crashed && !pilotOut && !showMissileRwr && Boolean(weapons?.ciwsWarning);
        setHidden(rwrEl, !showMissileRwr && !showCiwsRwr);
        if (showMissileRwr) {
          setClass(rwrEl, 'hud-rwr');
          setText(
            rwrEl,
            isJet && (weapons?.flaresRemaining ?? 0) > 0
              ? 'MISSILE WARNING · FLARES (5/.) & BREAK!'
              : 'MISSILE WARNING · BREAK!',
          );
        } else if (showCiwsRwr) {
          setClass(rwrEl, 'hud-rwr ciws');
          setText(rwrEl, 'CIWS FIRE · EVADE!');
        }

        setHidden(stallEl, !state.stalling || pilotOut);
        const showStuntNow = (!state.crashed || pilotOut) && Boolean(stuntBannerText) && nowMs < stuntBannerUntil;
        setHidden(stuntEl, !showStuntNow);
        if (showStuntNow) {
          setText(stuntEl, stuntBannerText);
        }

        setHidden(radioEl, !radioText);
        radioEl.classList.toggle('static', Boolean(radioStaticActive));
        if (radioText) {
          setText(radioEl, radioStaticActive ? `⚡ [STATIC] ${radioText}` : `📻 ${radioText}`);
        }

        if (!anyModalOpen) {
          if (waypointCue) {
            compassWp.label = waypointCue.label;
            compassWp.bearingDeg = waypointCue.bearingDeg;
            compassWp.distNm = waypointCue.distNm;
          } else {
            compassWp.label = `${afLabel} ${ils.runwayNumber}`;
            compassWp.bearingDeg = rwyBrg;
            compassWp.distNm = rwyDistNm;
          }
          gauges.update(state, compassWp, ils, bestScore, refuel?.mode ?? 'none', compassJitterDeg);
        }
      }

      if (!mapModalEl.hidden) {
        worldMap.update(state, {
          targetAirfield,
          customWaypoint,
          logbook: logbook ?? fallbackLogbook,
          carrier,
          refuel,
          storm,
          ambient,
          worldLife,
          firefighting,
          trail,
          ghostTrack: ghostMinimap?.track ?? null,
          missionObjective,
        });
      }

      const showRainOverlay = Boolean(cameraMode === 'cockpit' && !pilotOut && storm?.inRain);
      setHidden(rainCanvasEl, !showRainOverlay);
      if (showRainOverlay && storm) {
        const rw = Math.max(320, Math.round(cachedVw));
        const rh = Math.max(240, Math.round(cachedVh));
        const rainPausedUnchanged = isPaused && lastRainMs >= 0 && rainCanvasEl.width === rw && rainCanvasEl.height === rh;
        if (!rainPausedUnchanged) {
          const rCtx = ensureCanvasSize(rainCanvasEl, rw, rh, 1);
          if (rCtx) {
            const count = Math.max(8, Math.round(rainDrops.length * clamp(storm.intensityAtPlayer, 0.2, 1)));
            const dtRain = lastRainMs >= 0 && !isPaused ? clamp((nowMs - lastRainMs) * 0.001, 0, 0.05) : 0;
            lastRainMs = nowMs;
            const speedScale = 0.5 + clamp(state.airspeedKnots / 220, 0, 1.5);
            rCtx.strokeStyle = `rgba(203, 213, 225, ${(0.22 + storm.intensityAtPlayer * 0.28).toFixed(2)})`;
            rCtx.lineWidth = 1.4;
            rCtx.beginPath();
            for (let i = 0; i < count; i++) {
              const d = rainDrops[i];
              if (dtRain > 0) d.y = (d.y + dtRain * d.speed * speedScale) % 1;
              const px = d.x * rw;
              const py = d.y * rh;
              const dx = (d.x - 0.5) * 18 * speedScale;
              const dy = -d.len * (0.65 + speedScale * 0.55);
              rCtx.moveTo(px, py);
              rCtx.lineTo(px + dx, py + dy);
            }
            rCtx.stroke();
          }
        }
      } else {
        lastRainMs = -1;
        if (rainCanvasEl.width !== 0 || rainCanvasEl.height !== 0) {
          rainCanvasEl.width = 0;
          rainCanvasEl.height = 0;
        }
      }

      const strain = !pilotOut && !state.crashed && Number.isFinite(state.gStrain) ? clamp(state.gStrain!, -1, 1) : 0;
      const absStrain = Math.abs(strain);
      if (absStrain > 0.08) {
        setHidden(gVignetteEl, false);
        setClass(gVignetteEl, strain >= 0 ? 'hud-g-vignette blackout' : 'hud-g-vignette redout');
        const nextOp = String(clamp((absStrain - 0.08) / 0.92, 0, 0.94).toFixed(2));
        if (gVignetteEl.style.opacity !== nextOp) gVignetteEl.style.opacity = nextOp;
      } else {
        setHidden(gVignetteEl, true);
        if (gVignetteEl.style.opacity !== '0') gVignetteEl.style.opacity = '0';
      }

      if (replayInfo) {
        touchdownBannerUntil = 0;
      } else {
        if (!wasOnGround && state.onGround && !state.crashed && state.lastTouchdown) {
          touchdownBannerUntil = nowMs + 5000;
          if (state.lastTouchdown.onRunway && (bestScore === null || state.lastTouchdown.score > bestScore)) {
            bestScore = state.lastTouchdown.score;
            saveBestScore(bestScore);
          }
        }
        if (!state.onGround) {
          touchdownBannerUntil = 0;
        }
        wasOnGround = state.onGround;
      }

      let bannerClass = '';
      let bannerText = '';
      const missionCompleted = Boolean(mission?.completed);
      const missionFailed = Boolean(mission?.failed);
      const friendlyFire = weapons?.friendlyFirePenalty ?? null;
      const failBannerActive = missionFailed || Boolean(friendlyFire);
      if (replayInfo) {
        bannerClass = 'hud-banner pause';
        const pauseTag = replayInfo.paused ? ' [PAUSED]' : '';
        bannerText = `REPLAY${pauseTag} · ${replayInfo.speed}× · ${replayInfo.elapsedSec.toFixed(1)}s/${replayInfo.durationSec.toFixed(1)}s · Space Pause · ←/→ Scrub · ,/. Speed · I/Esc Exit`;
      } else if (pilotOut && eject) {
        if (eject.phase === 'canopy' || eject.phase === 'rocket') {
          bannerClass = 'hud-banner pause';
          bannerText = 'EJECTION SEQUENCE — SEPARATING';
        } else if (eject.phase === 'chute') {
          const tel = getEjectionTelemetry(eject, carrier, weapons?.targets);
          bannerClass = 'hud-banner pause';
          bannerText = `PARACHUTE · ${Math.round(tel.aglFeet)} FT AGL · ${tel.fpm} FPM · A/D Steer · S Flare · W Dive`;
        } else {
          const surf =
            eject.landedSurface === 'carrier'
              ? 'CVN-71 DECK'
              : eject.landedSurface === 'frigate'
                ? 'FRIGATE DECK'
                : eject.landedSurface === 'runway'
                  ? 'RUNWAY'
                  : eject.landedSurface === 'water'
                    ? 'AT SEA'
                    : 'ISLAND';
          bannerClass = 'hud-banner touchdown';
          bannerText = `SAFE EJECTION · TOUCHDOWN (${surf}) — Press R to Reset`;
        }
      } else if (state.crashed) {
        bannerClass = 'hud-banner crash';
        const crashHead = state.crashReason ?? 'CRASHED';
        bannerText = mission
          ? `MISSION FAILED${state.crashReason ? ` · ${state.crashReason}` : ''} — Press R to Retry`
          : `${crashHead} — Press R to Reset`;
      } else if (failBannerActive) {
        bannerClass = 'hud-banner crash';
        const failHead = mission?.failReason ?? friendlyFire ?? 'FRIENDLY FIRE';
        bannerText = mission
          ? `MISSION FAILED · ${failHead} — Press R to Retry`
          : `SORTIE FAILED · ${failHead} — Press R to Retry`;
      } else if (missionCompleted && mission) {
        bannerClass = 'hud-banner touchdown';
        const scorePart = mission.completionScore !== null ? ` · Landing ${mission.completionScore}/100` : '';
        bannerText = `MISSION COMPLETE · ${mission.mission.title} · ${formatDuration(mission.completionTimeSec ?? mission.elapsedSec)}${scorePart}`;
      } else if (paused && !anyModalOpen) {
        bannerClass = 'hud-banner pause';
        bannerText = 'PAUSED — Press P or Esc to Resume';
      } else if (state.catapultArmed) {
        bannerClass = 'hud-banner pause';
        bannerText = 'CATAPULT ARMED — Release B to Launch';
      } else if (nowMs < touchdownBannerUntil && state.lastTouchdown) {
        const td = state.lastTouchdown;
        const clInfo = td.onRunway ? ` · ±${td.centerlineErrorM.toFixed(1)}m CL` : '';
        bannerClass = 'hud-banner touchdown';
        bannerText = `${td.grade} · ${td.score}/100 · ${td.fpm} FPM${clInfo}`;
      } else if (missileCamActive) {
        bannerClass = 'hud-banner pause';
        bannerText = 'MISSILE CAM · Tracking AIM-9 (6 to exit)';
      }
      setHidden(bannerEl, !bannerText);
      if (bannerText) {
        setClass(bannerEl, bannerClass);
        setText(bannerEl, bannerText);
      }
      if (!cleanView) {
        const chuteDescending = pilotOut && eject?.phase !== 'landed';
        setHidden(missionDoneBarEl, Boolean(replayInfo) || !missionCompleted || state.crashed || failBannerActive || pilotOut);
        const showFailBar = Boolean(!replayInfo && !chuteDescending && ((mission && state.crashed) || failBannerActive));
        setHidden(failBarEl, !showFailBar);
        setHidden(failToFreeEl, !mission);
      }
    },

    setHangarView(view: HangarViewState | { open: false }): void {
      const modalCovering = !missionModalEl.hidden || !logbookModalEl.hidden || !mapModalEl.hidden;
      hudEl.classList.toggle('hangar-open', view.open);
      const nextHangarHidden = !view.open || modalCovering;
      if (hangarEl.hidden !== nextHangarHidden) hangarEl.hidden = nextHangarHidden;
      if (!view.open) {
        lastHangarDockSig = '';
        return;
      }
      hudEl.classList.remove('lightning-flash');

      document.body.classList.toggle('gfx-advanced', view.quality === 'advanced');

      const safeIdx = clamp(Math.round(view.selectedIdx), 0, AIRCRAFT.length - 1);
      const selectedAc = AIRCRAFT[safeIdx] ?? DEFAULT_AIRCRAFT;
      const selectedUnlocked = !selectedAc.secret || ((view.unlockedMask >> safeIdx) & 1) === 1;
      const selectedBriefing = getAircraftBriefing(selectedAc, selectedUnlocked);

      const profileSig = `${safeIdx}:${view.unlockedMask}`;
      if (profileSig !== lastHangarProfileSig) {
        lastHangarProfileSig = profileSig;
        lastIdxByGroup.set(selectedAc.group, safeIdx);

        let unlockedCount = 0;
        const groupsFrag = document.createDocumentFragment();
        const fleetFrag = document.createDocumentFragment();
        for (const group of AIRCRAFT_GROUPS) {
          const groupIndices: number[] = [];
          let groupUnlocked = 0;
          for (let i = 0; i < AIRCRAFT.length; i++) {
            const ac = AIRCRAFT[i];
            if (ac.group !== group.id) continue;
            groupIndices.push(i);
            if (!ac.secret || ((view.unlockedMask >> i) & 1) === 1) groupUnlocked++;
          }
          if (groupIndices.length === 0) continue;
          unlockedCount += groupUnlocked;

          const isActiveGroup = group.id === selectedAc.group;
          const groupAllLocked = groupUnlocked === 0;

          const groupBtn = document.createElement('button');
          groupBtn.type = 'button';
          groupBtn.className = `hangar-group-btn${isActiveGroup ? ' active' : ''}${groupAllLocked ? ' locked' : ''}`;
          groupBtn.textContent = group.label;
          groupBtn.setAttribute('aria-pressed', String(isActiveGroup));
          const remembered = lastIdxByGroup.get(group.id);
          const targetIdx =
            remembered !== undefined && groupIndices.includes(remembered) ? remembered : groupIndices[0];
          groupBtn.dataset.groupTargetIdx = String(targetIdx);
          groupBtn.dataset.groupActive = isActiveGroup ? '1' : '0';
          groupsFrag.appendChild(groupBtn);

          if (!isActiveGroup) continue;

          const groupEl = makeDiv(
            `hangar-fleet-group${groupAllLocked ? ' locked' : ''}`,
          );
          groupEl.setAttribute('role', 'group');
          groupEl.setAttribute('aria-label', group.label);
          groupEl.appendChild(makeDiv('hangar-fleet-group-label', group.label));

          const itemsRow = makeDiv('hangar-fleet-group-items');
          for (const i of groupIndices) {
            const ac = AIRCRAFT[i];
            const unlocked = !ac.secret || ((view.unlockedMask >> i) & 1) === 1;
            const b = getAircraftBriefing(ac, unlocked);
            const fleetTag = b.locked
              ? 'LOCKED'
              : ac.id === 'blackbird'
                ? 'MACH 3+'
                : ac.vtolMaxNozzleDeg > 0
                  ? 'STOVL'
                  : ac.defaultAirfieldId === 'CVN'
                    ? 'CVN'
                    : isJetClass(ac.id)
                      ? 'JET'
                      : ac.canWaterLand
                        ? 'FLOAT'
                        : 'PROP';

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `hangar-fleet-item${i === safeIdx ? ' active' : ''}${b.locked ? ' locked' : ''}`;
            btn.setAttribute('role', 'option');
            btn.setAttribute('aria-selected', String(i === safeIdx));
            btn.title = b.locked ? 'AREA 52 · CLEARANCE' : b.role;
            btn.dataset.aircraftIdx = String(i);
            btn.append(makeDiv('hangar-fleet-name', b.hudLabel), makeDiv('hangar-fleet-tag', fleetTag));
            itemsRow.appendChild(btn);
          }
          groupEl.appendChild(itemsRow);
          fleetFrag.appendChild(groupEl);
        }
        hangarCountEl.textContent = `${unlockedCount} / ${AIRCRAFT.length}`;
        hangarGroupsEl.replaceChildren(groupsFrag);
        hangarFleetEl.replaceChildren(fleetFrag);

        hangarProfileEl.classList.toggle('locked', selectedBriefing.locked);
        hangarNameEl.textContent = selectedBriefing.fullName;
        hangarRoleEl.textContent = selectedBriefing.role;
        hangarClassEl.textContent = selectedBriefing.classTag;
        hangarClassEl.className = `hangar-class-badge${selectedBriefing.locked ? ' locked' : isJetClass(selectedBriefing.id) ? ' jet' : ''}`;
        hangarTaglineEl.textContent = selectedBriefing.tagline;

        for (const [barEl, valEl, rating] of [
          [hangarBarSpeedEl, hangarValSpeedEl, selectedBriefing.ratings.speed],
          [hangarBarAgilityEl, hangarValAgilityEl, selectedBriefing.ratings.agility],
          [hangarBarThrustEl, hangarValThrustEl, selectedBriefing.ratings.thrust],
          [hangarBarRangeEl, hangarValRangeEl, selectedBriefing.ratings.range],
        ] as const) {
          barEl.style.transform = `scaleX(${(clamp(rating, 0, 100) / 100).toFixed(3)})`;
          valEl.textContent = selectedBriefing.locked ? '--' : String(rating);
        }

        const specFrag = document.createDocumentFragment();
        for (const spec of selectedBriefing.specs) {
          const cell = makeDiv('hangar-spec-cell');
          cell.append(makeDiv('hangar-spec-label', spec.label), makeDiv('hangar-spec-val', spec.value));
          specFrag.appendChild(cell);
        }
        hangarSpecsEl.replaceChildren(specFrag);

        const badgeFrag = document.createDocumentFragment();
        for (const badge of selectedBriefing.badges) {
          badgeFrag.appendChild(
            makeDiv(`hangar-badge${selectedBriefing.locked ? ' locked' : ''}`, badge),
          );
        }
        hangarBadgesEl.replaceChildren(badgeFrag);
        hangarTipEl.textContent = selectedBriefing.handlingTip;
      }

      const dockSig = `${view.initialLaunch}:${selectedBriefing.locked}:${view.airfieldLabel}:${view.timeLabel}:${view.weatherLabel}:${view.autoRotate}:${view.muted}`;
      if (dockSig !== lastHangarDockSig) {
        lastHangarDockSig = dockSig;
        hangarAirfieldEl.textContent = `DEP: ${view.airfieldLabel}`;
        hangarTodEl.textContent = `TIME: ${view.timeLabel}`;
        hangarTodEl.classList.toggle('on', view.timeLabel.startsWith('LIVE'));
        hangarWeatherEl.textContent = `WX: ${view.weatherLabel}`;
        hangarWeatherEl.classList.toggle('on', view.weatherLabel !== 'CALM');
        setToggleBtn(hangarOrbitEl, view.autoRotate, view.autoRotate ? 'ORBIT: ON' : 'ORBIT: OFF');
        setToggleBtn(hangarSfxEl, !view.muted, view.muted ? 'SOUND: OFF' : 'SOUND: ON');
        hangarResumeEl.hidden = view.initialLaunch;
        hangarStartEl.disabled = selectedBriefing.locked;
        hangarStartEl.textContent = selectedBriefing.locked
          ? 'LOCKED · DISCOVER AREA 52'
          : view.initialLaunch
            ? 'START FLIGHT'
            : 'LAUNCH FLIGHT';
      }
    },

    showStunt(ev: StuntEvent, nowMs = performance.now()): void {
      const comboSuffix = (ev.combo ?? 1) > 1 ? ` (×${ev.combo})` : '';
      stuntBannerText = `★ ${ev.title} · ${ev.detail} · +${ev.points}${comboSuffix}`;
      stuntBannerUntil = nowMs + 3400;
    },

    toggleHelp(): void {
      const nextOpen = helpEl.hidden;
      helpEl.hidden = !nextOpen;
      helpBtnEl.setAttribute('aria-expanded', String(nextOpen));
    },

    isHelpOpen(): boolean {
      return !helpEl.hidden;
    },

    setMissionModalOpen(
      open: boolean,
      activeMissionId: string | null,
      records: Readonly<Record<string, number>>,
    ): void {
      if (open) buildMissionCards(activeMissionId, records);
      setModalOpen(missionModalEl, missionCloseBtnEl, open);
    },

    isMissionModalOpen(): boolean {
      return !missionModalEl.hidden;
    },

    setLogbookModalOpen(open: boolean, logbook: LogbookState): void {
      if (open) buildLogbookCards(logbook);
      setModalOpen(logbookModalEl, logbookCloseBtnEl, open);
    },

    isLogbookModalOpen(): boolean {
      return !logbookModalEl.hidden;
    },

    setMapModalOpen(open: boolean, state?: FlightState, live?: MapLiveData): void {
      setModalOpen(mapModalEl, mapCloseBtnEl, open);
      worldMap.setOpen(open, state, live);
    },

    isMapModalOpen(): boolean {
      return !mapModalEl.hidden;
    },

    panMap(dxPx: number, dyPx: number): void {
      worldMap.panByScreenDelta(dxPx, dyPx);
    },

    zoomMap(factor: number): void {
      worldMap.zoomByFactor(factor);
    },

    centerMapOnAircraft(state: FlightState): void {
      worldMap.centerOnAircraft(state);
    },

    cycleModalFocus(shiftHeld: boolean): boolean {
      const modal = [missionModalEl, logbookModalEl, mapModalEl].find((el) => !el.hidden);
      if (!modal) return false;
      const focusables = Array.from(
        modal.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      ).filter((el) => !el.hidden && el.closest('[hidden]') === null);
      if (focusables.length === 0) return true;
      const curIdx =
        typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? focusables.indexOf(document.activeElement)
          : -1;
      const nextIdx =
        curIdx < 0
          ? shiftHeld
            ? focusables.length - 1
            : 0
          : (curIdx + (shiftHeld ? -1 : 1) + focusables.length) % focusables.length;
      focusables[nextIdx].focus();
      return true;
    },

    reset(): void {
      touchdownBannerUntil = 0;
      stuntBannerUntil = 0;
      stuntBannerText = '';
      wasOnGround = true;
      lastRainMs = -1;
    },
  };
}
