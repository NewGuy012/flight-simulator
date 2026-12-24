import { isJetClass } from './aircraft';
import type { AmbientState } from './ambient';
import { CARRIER_DECK_Y, CARRIER_ID, type CarrierState } from './carrier';
import type { FirefightingState } from './firefighting';
import { drawAnnulus, drawDiamondPin, drawOwnAircraftSymbol, drawRotatedRect, ensureCanvasSize } from './gauges';
import { type GhostTrack, TRAIL_MAX_POINTS, type TrailRecorder } from './ghost';
import {
  CONTAINER_PORT_SPEC,
  ELEVATED_HELIPADS,
  HYDRO_DAM_SPEC,
  OBSERVATORY_SPEC,
  OFFSHORE_RIG_SPEC,
  OUTER_OUTPOSTS,
  RAIL_LINE,
  SKI_RESORT_SPEC,
} from './civilization';
import {
  BLIMP_HANGAR_SPEC,
  BRIDGE_SPEC,
  HARBOR_STRUCTURES,
  LIGHTHOUSE_SPEC,
  SCENIC_ROADS,
  SEA_ARCH_SPEC,
} from './landmarks';
import { DISCOVERY_CATALOG, type LogbookState } from './logbook';
import { clamp, clampFinite, computeBearingDeg, DEG2RAD, formatHeadingDeg, M_TO_FEET, NM_TO_METERS } from './math';
import type { MissionObjectiveView } from './missions';
import type { FlightState } from './physics';
import {
  TANKER_ALT_M,
  TANKER_CENTER_X,
  TANKER_CENTER_Z,
  TANKER_STRAIGHT_LEN,
  TANKER_TURN_RADIUS,
  type RefuelState,
} from './refuel';
import {
  CYCLONE_CENTER_X,
  CYCLONE_CENTER_Z,
  CYCLONE_EYEWALL_IN_M,
  CYCLONE_EYEWALL_OUT_M,
  CYCLONE_OUTER_RADIUS_M,
  SQUALL_START_RADIUS_M,
  type StormCellState,
} from './storm';
import {
  AIRFIELDS,
  ALL_PAVED_ZONES,
  ALPINE_CREEKS,
  ALPINE_TARNS,
  AREA_52_HANGAR_52,
  AREA_52_POS,
  AREA_52_RESTRICTED_RADIUS_M,
  AREA_52_SHELTERS,
  AREA_52_SILO_POS,
  getAirfieldAirportId,
  getArea52DesertMask,
  getTerrainHeight,
  MONOLITH_POS,
  MT_PYRE_POS,
  TOWER_LOCAL_X,
  TOWER_LOCAL_Z,
  VLY_HANGARS,
  type AirfieldDef,
} from './terrain';
import { BERMUDA_CENTER } from './weather';
import { WHALE_POD_SPOTS, type WorldLifeState } from './worldLife';

type MapLandmarkCategory = 'airfields' | 'coastal' | 'wonders' | 'secrets' | 'ops';
type MapCategoryFilter = 'all' | MapLandmarkCategory;
const CHART_HANGARS = [...VLY_HANGARS, AREA_52_HANGAR_52, ...AREA_52_SHELTERS] as const;

export interface MapWaypoint {
  readonly id: string | null;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface MapLandmarkEntry {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly category: MapLandmarkCategory;
  readonly airfieldId?: string;
  readonly x: number;
  readonly z: number;
  readonly elevationM: number;
  readonly summary: string;
  readonly tip: string;
  readonly stuntId?: string;
  readonly color: string;
}

interface ChartViewport {
  centerX: number;
  centerZ: number;
  halfSpanM: number;
}

interface MapLayerVisibility {
  grid: boolean;
  weather: boolean;
  traffic: boolean;
  trail: boolean;
}

export interface MapLiveData {
  targetAirfield: AirfieldDef;
  customWaypoint: MapWaypoint | null;
  logbook: LogbookState;
  carrier?: CarrierState;
  refuel?: RefuelState;
  storm?: StormCellState;
  ambient?: AmbientState;
  worldLife?: WorldLifeState;
  firefighting?: FirefightingState;
  trail?: TrailRecorder | null;
  ghostTrack?: GhostTrack | null;
  missionObjective?: MissionObjectiveView | null;
}

interface MapChartDomRefs {
  canvas: HTMLCanvasElement;
  cursorEl: HTMLElement;
  catsEl: HTMLElement;
  listEl: HTMLElement;
  inspectorTitleEl: HTMLElement;
  inspectorBadgeEl: HTMLElement;
  inspectorMetaEl: HTMLElement;
  inspectorDescEl: HTMLElement;
  inspectorTipEl: HTMLElement;
  pinBtnEl: HTMLButtonElement;
  clearPinBtnEl: HTMLButtonElement;
  focusBtnEl: HTMLButtonElement;
  zoomInBtnEl: HTMLButtonElement;
  zoomOutBtnEl: HTMLButtonElement;
  fitBtnEl: HTMLButtonElement;
  centerBtnEl: HTMLButtonElement;
  layerGridBtnEl: HTMLButtonElement;
  layerWeatherBtnEl: HTMLButtonElement;
  layerTrafficBtnEl: HTMLButtonElement;
  layerTrailBtnEl: HTMLButtonElement;
}

interface WorldMapController {
  setOpen(open: boolean, state?: FlightState, live?: MapLiveData): void;
  update(state: FlightState, live: MapLiveData): void;
  panByScreenDelta(dxPx: number, dyPx: number): void;
  zoomByFactor(factor: number): void;
  centerOnAircraft(state: FlightState): void;
}

const MAP_CHART_HALF_SPAN_M = 10500;
const MAP_CHART_MIN_HALF_SPAN_M = 600;
const MAP_CHART_MAX_HALF_SPAN_M = 13500;
export const MAP_CHART_DEFAULT_HALF_SPAN_M = 7200;
const MAP_CHART_BITMAP_SIZE = 560;
export const MAP_CHART_ROWS_PER_STEP = 28; // 560 / 20 frames (~4 ms/slice)
const MAP_PAN_LIMIT_M = 12500;

const CATEGORY_LABELS: Record<MapCategoryFilter, string> = {
  all: 'ALL',
  airfields: 'FIELDS',
  coastal: 'COASTAL',
  wonders: 'WONDERS',
  secrets: 'SECRETS',
  ops: 'OPS',
};

const CATEGORY_BADGE_LABELS: Record<MapLandmarkCategory, string> = {
  airfields: 'AIRFIELD',
  coastal: 'COASTAL',
  wonders: 'WONDER',
  secrets: 'SECRET',
  ops: 'OPS / WX',
};

const DISCOVERY_BY_ID = new Map(DISCOVERY_CATALOG.map((d) => [d.id, d]));

function computeHarborCenter(predicate: (h: (typeof HARBOR_STRUCTURES)[number]) => boolean): {
  x: number;
  z: number;
  y: number;
} {
  const items = HARBOR_STRUCTURES.filter(predicate);
  const sum = items.reduce((acc, h) => ({ x: acc.x + h.x, z: acc.z + h.z }), { x: 0, z: 0 });
  const n = Math.max(1, items.length);
  const x = Math.round(sum.x / n);
  const z = Math.round(sum.z / n);
  return { x, z, y: Math.max(0, Math.round(getTerrainHeight(x, z))) };
}

const SOUTH_HARBOR_CENTER = computeHarborCenter((h) => h.z > 0);
const EAST_HARBOR_CENTER = computeHarborCenter((h) => h.z < 0);

const STATIC_MAP_LANDMARKS: readonly MapLandmarkEntry[] = [
  {
    id: 'vly',
    name: 'Valley Intl Airport (VLY)',
    shortLabel: 'VLY',
    category: 'airfields',
    airfieldId: 'VLY',
    x: AIRFIELDS[0].cx,
    z: AIRFIELDS[0].cz,
    elevationM: AIRFIELDS[0].elevation,
    summary:
      'Main island hub with Runways 36/18 (1,200 m) and Heavy 06/24 (1,800 m), Watch Tower, open-bay hangars, fuel farm, and ASR radar.',
    tip: 'Buzz Control Tower >= 120 kt ("Tower Buzz") or taxi inside Hangar 2 to stop ("Hangar Parking"). Squawk 7600 for tower Aldis light signals.',
    stuntId: 'tower-buzz',
    color: '#4ade80',
  },
  {
    id: 'rdg',
    name: 'Ridge Strip (RDG)',
    shortLabel: 'RDG',
    category: 'airfields',
    airfieldId: 'RDG',
    x: AIRFIELDS[1].cx,
    z: AIRFIELDS[1].cz,
    elevationM: AIRFIELDS[1].elevation,
    summary: 'Elevated ridge-top strip (Runway 09/27, 720 m) across the East Strait northeast of Valley Intl.',
    tip: 'Short-field approach over steep coastal bluffs; full-stop touchdown services fuel & ordnance.',
    color: '#4ade80',
  },
  {
    id: 'strait-bridge',
    name: 'East Strait Suspension Bridge',
    shortLabel: 'BRIDGE',
    category: 'coastal',
    x: BRIDGE_SPEC.midX,
    z: BRIDGE_SPEC.midZ,
    elevationM: BRIDGE_SPEC.deckY,
    summary: 'Twin-tower suspension span linking Valley Island to Ridge Peninsula (deck 48 m MSL, tower peaks 122 m).',
    tip: 'Thread cleanly underneath the open-water main span (< 45 m MSL) for "Needle Thread" (350 pts).',
    stuntId: 'bridge-thread',
    color: '#f87171',
  },
  {
    id: 'sea-arch',
    name: 'Coastal Sea Arch',
    shortLabel: 'ARCH',
    category: 'coastal',
    x: SEA_ARCH_SPEC.cx,
    z: SEA_ARCH_SPEC.cz,
    elevationM: SEA_ARCH_SPEC.crownTopY,
    summary: 'Natural sea arch carving a 48 m × 36 m opening off the southeast cliffs of Ridge Peninsula.',
    tip: 'Fly right through the stone arch opening above the surf for "Arch Runner" (400 pts).',
    stuntId: 'arch-thread',
    color: '#e2e8f0',
  },
  {
    id: 'lighthouse',
    name: 'NW Point Lighthouse',
    shortLabel: 'LTHOUSE',
    category: 'coastal',
    x: LIGHTHOUSE_SPEC.cx,
    z: LIGHTHOUSE_SPEC.cz,
    elevationM: Math.max(0, Math.round(LIGHTHOUSE_SPEC.baseY + LIGHTHOUSE_SPEC.height)),
    summary: 'Coastal headland beacon on the northwest peninsula of Valley Island with rotating light sweep.',
    tip: 'Pass within 700 m below 220 m (or in fog) to trigger the coastal foghorn.',
    color: '#fde047',
  },
  {
    id: 'harbor-south',
    name: 'South Bay City & Container Port',
    shortLabel: 'S HARBOR',
    category: 'coastal',
    x: SOUTH_HARBOR_CENTER.x,
    z: SOUTH_HARBOR_CENTER.z,
    elevationM: SOUTH_HARBOR_CENTER.y,
    summary:
      'Coastal city skyline, waterfront piers, Bayview Tower rooftop helipad, and SE container port with gantry cranes.',
    tip: 'Land VTOL/STOL on Bayview Tower rooftop H ("Skyline Pad") or fly floatplanes off the sheltered marina.',
    stuntId: 'skyline-pad',
    color: '#93c5fd',
  },
  {
    id: 'offshore-rig',
    name: 'Deepwater Rig Alpha',
    shortLabel: 'OIL RIG',
    category: 'coastal',
    x: OFFSHORE_RIG_SPEC.cx,
    z: OFFSHORE_RIG_SPEC.cz,
    elevationM: OFFSHORE_RIG_SPEC.helipadY,
    summary:
      'Deep-water offshore platform west of Valley Island with gas flare boom, drilling derrick, and 26 m MSL helipad.',
    tip: 'Land & stop on the cantilevered eastern helipad (26 m MSL) for "Rig Touchdown" (400 pts).',
    stuntId: 'rig-touchdown',
    color: '#fb923c',
  },
  {
    id: 'sentinel-dam',
    name: 'Sentinel Falls Hydro Dam',
    shortLabel: 'DAM',
    category: 'coastal',
    x: HYDRO_DAM_SPEC.cx,
    z: HYDRO_DAM_SPEC.cz,
    elevationM: HYDRO_DAM_SPEC.crestY,
    summary: 'Concrete hydroelectric dam & spillway spanning Sentinel Falls canyon in northeast Valley Island.',
    tip: 'Fly low and fast (>= 70 kt) across the dam crest spillway for "Dam Skim" (350 pts).',
    stuntId: 'dam-skim',
    color: '#38bdf8',
  },
  {
    id: 'ridge-observatory',
    name: 'Ridge Summit Observatory',
    shortLabel: 'OBSERV',
    category: 'coastal',
    x: OBSERVATORY_SPEC.x,
    z: OBSERVATORY_SPEC.z,
    elevationM: Math.round(OBSERVATORY_SPEC.y + OBSERVATORY_SPEC.height),
    summary: 'High-altitude astronomical dome perched atop the northern peak of Ridge Peninsula (~254 m MSL).',
    tip: 'Dramatic mountain turnpoint north of Ridge Strip 09/27; watch for the adjacent fire lookout tower.',
    color: '#e2e8f0',
  },
  {
    id: 'ski-gondola',
    name: 'Valley Alpine Ski Gondola',
    shortLabel: 'SKI PEAK',
    category: 'coastal',
    x: SKI_RESORT_SPEC.summit.x,
    z: SKI_RESORT_SPEC.summit.z,
    elevationM: Math.round(SKI_RESORT_SPEC.summit.y),
    summary:
      'East Valley alpine ski resort & aerial gondola climbing from the East Foothill rail station to the 287 m summit chalet.',
    tip: 'Trace the moving red gondola cabins up the eastern ridge east of Valley Intl.',
    color: '#f87171',
  },
  ...OUTER_OUTPOSTS.map((o): MapLandmarkEntry => ({
    id: o.id,
    name: o.name,
    shortLabel: o.shortLabel,
    category: 'coastal',
    x: o.cx,
    z: o.cz,
    elevationM: o.elevationM,
    summary: o.summary,
    tip: o.tip,
    color: '#93c5fd',
  })),
  {
    id: 'harbor-east',
    name: 'East Strait Cove',
    shortLabel: 'E COVE',
    category: 'coastal',
    x: EAST_HARBOR_CENTER.x,
    z: EAST_HARBOR_CENTER.z,
    elevationM: EAST_HARBOR_CENTER.y,
    summary: 'Protected stone-pier hamlet nestled on the western coast of Ridge Peninsula near the bridge approach.',
    tip: 'Helpful visual reference point on final approach to Ridge Strip Runway 09.',
    color: '#93c5fd',
  },
  {
    id: 'blimp-hangar',
    name: 'Outer SW Blimp Hangar',
    shortLabel: 'BLIMP BAY',
    category: 'coastal',
    x: BLIMP_HANGAR_SPEC.cx,
    z: BLIMP_HANGAR_SPEC.cz,
    elevationM: BLIMP_HANGAR_SPEC.floorY,
    summary: 'Open-ended dirigible hangar (44 m wide × 80 m long × 26 m tall) perched on a far southwest outer island.',
    tip: 'Line up North–South and fly straight through the interior tunnel for "Barnstormer" (400 pts).',
    stuntId: 'hangar-thread',
    color: '#fbbf24',
  },
  {
    id: 'mt-pyre',
    name: 'Mt. Pyre Caldera',
    shortLabel: 'MT PYRE',
    category: 'wonders',
    x: MT_PYRE_POS.x,
    z: MT_PYRE_POS.z,
    elevationM: Math.round(getTerrainHeight(MT_PYRE_POS.x + MT_PYRE_POS.craterRadius, MT_PYRE_POS.z)),
    summary: 'Volcanic island peak in the far southeast (~425 m rim) with glowing caldera magma and rising thermals.',
    tip: '3 stunts here: dive into the crater ("Crater Diver"), drop firefighting water ("Geothermal Steam"), or send an AIM-9 inside ("Wake the Giant").',
    stuntId: 'volcano-diver',
    color: '#fb923c',
  },
  {
    id: 'whale-west',
    name: 'Whale Pod (West Strait)',
    shortLabel: 'WHALES W',
    category: 'wonders',
    x: WHALE_POD_SPOTS[0].x,
    z: WHALE_POD_SPOTS[0].z,
    elevationM: 0,
    summary: 'Deep-strait humpback whale feeding zone where breaching whales surface with ocean spray.',
    tip: 'Fly low and slow past a breaching pod to unlock "Whale Watcher" (250 pts).',
    stuntId: 'whale-watcher',
    color: '#38bdf8',
  },
  {
    id: 'whale-se',
    name: 'Whale Pod (SE Strait)',
    shortLabel: 'WHALES SE',
    category: 'wonders',
    x: WHALE_POD_SPOTS[1].x,
    z: WHALE_POD_SPOTS[1].z,
    elevationM: 0,
    summary: 'Southeast strait shipping channel frequented by breaching humpback whales.',
    tip: 'Watch for whale splashes along the shipping route toward Mt. Pyre; fly low & slow to log "Whale Watcher".',
    stuntId: 'whale-watcher',
    color: '#38bdf8',
  },
  {
    id: 'area-52',
    name: 'Area 52 Flight-Test Base',
    shortLabel: 'AREA 52',
    category: 'secrets',
    x: AREA_52_POS.x,
    z: AREA_52_POS.z,
    elevationM: AREA_52_POS.elevation,
    summary:
      'Classified Groom Lake-style desert airbase (36 m × 750 m runway 36/18, R-4808N restricted ring) in the southwest archipelago.',
    tip: 'Land cleanly for "You Saw Nothing" (500 pts · unlocks X-52 Blackbird). Squawk 0051 to light the runway and unlock ramp refuel/rearm!',
    stuntId: 'secret-base',
    color: '#c084fc',
  },
  {
    id: 'hangar-52',
    name: 'Hangar 52 (Black Project)',
    shortLabel: 'HGR 52',
    category: 'secrets',
    x: AREA_52_HANGAR_52.cx,
    z: AREA_52_HANGAR_52.cz,
    elevationM: AREA_52_POS.elevation,
    summary: 'Open-bay experimental test hangar on the east ramp housing an unmarked glowing hull.',
    tip: 'Taxi inside Hangar 52 and come to a stop (< 4 kt) to unlock "Black Project" (550 pts).',
    stuntId: 'hangar-52',
    color: '#a855f7',
  },
  {
    id: 'sub-level-4',
    name: 'Sub-Level 4 Silo Pad',
    shortLabel: 'SILO 4',
    category: 'secrets',
    x: AREA_52_SILO_POS.x,
    z: AREA_52_SILO_POS.z,
    elevationM: AREA_52_POS.elevation,
    summary: 'Recessed concrete blast-door shaft on Area 52 south apron guarding subterranean flight hardware.',
    tip: 'Hover in F-35B VTOL (< 45 kt) or park beside the doors with Clearance 0051 to unseal Sub-Level 4 (600 pts).',
    stuntId: 'sub-level-4',
    color: '#22d3ee',
  },
  {
    id: 'monolith',
    name: 'Obsidian Monolith',
    shortLabel: 'MONOLITH',
    category: 'secrets',
    x: MONOLITH_POS.x,
    z: MONOLITH_POS.z,
    elevationM: AREA_52_POS.elevation,
    summary:
      'Anomalous black monolith beside the Area 52 apron surrounded by an electromagnetic missile-deflecting field.',
    tip: 'Switch time to NIGHT (T) and taxi within 55 m of the monolith to unlock "Full of Stars" (600 pts).',
    stuntId: 'monolith-contact',
    color: '#e879f9',
  },
  {
    id: 'bermuda',
    name: 'Bermuda Magnetic Anomaly',
    shortLabel: 'BERMUDA',
    category: 'secrets',
    x: BERMUDA_CENTER.x,
    z: BERMUDA_CENTER.z,
    elevationM: 0,
    summary: '1.1 km anomalous magnetic zone in the northwest ocean causing severe compass swing and ghost sightings.',
    tip: 'Enter the anomaly core (>=75% strength) and fly clear back out intact for "Signal Survivor" (450 pts).',
    stuntId: 'triangle-survivor',
    color: '#a855f7',
  },
  {
    id: 'cyclone',
    name: 'Offshore Tropical Cyclone',
    shortLabel: 'CYCLONE',
    category: 'ops',
    x: CYCLONE_CENTER_X,
    z: CYCLONE_CENTER_Z,
    elevationM: 0,
    summary:
      'Stationary oceanic cyclone (2.8 km outer radius) north of the carrier patrol lane with intense eyewall shear.',
    tip: 'Penetrate the lightning eyewall into the calm eye center for "Eye of the Storm" (400 pts).',
    stuntId: 'eye-of-storm',
    color: '#facc15',
  },
  {
    id: 'squall-line',
    name: 'Oceanic Squall Perimeter',
    shortLabel: 'SQUALL',
    category: 'ops',
    x: 0,
    z: -Math.round(5.0 * NM_TO_METERS),
    elevationM: 0,
    summary: 'Outer ocean squall boundary surrounding the archipelago past 9,000 m (5.0 NM) from Valley Intl.',
    tip: 'Venture past 5.0 NM (9,260 m) from Valley Intl into open ocean weather for "Off the Chart" (250 pts).',
    stuntId: 'off-the-chart',
    color: '#67e8f9',
  },
];

function getChartPxPerMeter(vp: ChartViewport, widthPx: number, heightPx: number): number {
  const halfPx = Math.max(1, Math.min(widthPx, heightPx) * 0.5);
  return halfPx / Math.max(100, vp.halfSpanM);
}

/** Projects world (wx, wz) onto chart canvas pixels using the current viewport. */
export function worldToChart(
  wx: number,
  wz: number,
  vp: ChartViewport,
  widthPx: number,
  heightPx: number,
): { x: number; y: number } {
  const pxPerM = getChartPxPerMeter(vp, widthPx, heightPx);
  return {
    x: widthPx * 0.5 + (wx - vp.centerX) * pxPerM,
    y: heightPx * 0.5 + (wz - vp.centerZ) * pxPerM,
  };
}

/** Converts chart canvas pixels back into world (wx, wz) coordinates. */
export function chartToWorld(
  sx: number,
  sy: number,
  vp: ChartViewport,
  widthPx: number,
  heightPx: number,
): { x: number; z: number } {
  const pxPerM = getChartPxPerMeter(vp, widthPx, heightPx);
  return {
    x: vp.centerX + (sx - widthPx * 0.5) / pxPerM,
    z: vp.centerZ + (sy - heightPx * 0.5) / pxPerM,
  };
}

export function clampChartViewport(vp: ChartViewport): ChartViewport {
  vp.halfSpanM = clampFinite(
    vp.halfSpanM,
    MAP_CHART_MIN_HALF_SPAN_M,
    MAP_CHART_MAX_HALF_SPAN_M,
    MAP_CHART_DEFAULT_HALF_SPAN_M,
  );
  vp.centerX = clampFinite(vp.centerX, -MAP_PAN_LIMIT_M, MAP_PAN_LIMIT_M, 0);
  vp.centerZ = clampFinite(vp.centerZ, -MAP_PAN_LIMIT_M, MAP_PAN_LIMIT_M, 0);
  return vp;
}

/** Zooms the viewport around a screen pixel anchor so the point under the cursor stays fixed. */
export function zoomChartAtPoint(
  vp: ChartViewport,
  factor: number,
  anchorSx: number,
  anchorSy: number,
  widthPx: number,
  heightPx: number,
): ChartViewport {
  if (!Number.isFinite(factor) || factor <= 0 || !(widthPx > 0) || !(heightPx > 0)) {
    return clampChartViewport(vp);
  }
  const sx = Number.isFinite(anchorSx) ? anchorSx : widthPx * 0.5;
  const sy = Number.isFinite(anchorSy) ? anchorSy : heightPx * 0.5;
  const before = chartToWorld(sx, sy, vp, widthPx, heightPx);
  vp.halfSpanM = clampFinite(
    vp.halfSpanM * factor,
    MAP_CHART_MIN_HALF_SPAN_M,
    MAP_CHART_MAX_HALF_SPAN_M,
    MAP_CHART_DEFAULT_HALF_SPAN_M,
  );
  const pxPerM = getChartPxPerMeter(vp, widthPx, heightPx);
  vp.centerX = before.x - (sx - widthPx * 0.5) / pxPerM;
  vp.centerZ = before.z - (sy - heightPx * 0.5) / pxPerM;
  return clampChartViewport(vp);
}

/** Resolves all chart landmarks, fusing static catalog entries with live world units. */
export function resolveLiveLandmarkEntries(
  live?: Pick<MapLiveData, 'carrier' | 'refuel' | 'storm' | 'firefighting' | 'worldLife'>,
): MapLandmarkEntry[] {
  const entries: MapLandmarkEntry[] = [...STATIC_MAP_LANDMARKS];
  const carrier = live?.carrier;
  entries.splice(2, 0, {
    id: 'cvn-71',
    name: 'USS Nimitz (CVN-71)',
    shortLabel: 'CVN-71',
    category: 'airfields',
    airfieldId: CARRIER_ID,
    x: carrier ? carrier.position.x : 0,
    z: carrier ? carrier.position.z : -2700,
    elevationM: CARRIER_DECK_Y,
    summary: carrier?.sunk
      ? 'Carrier CVN-71 currently sunk — respawning on North Strait patrol orbit shortly.'
      : 'Nuclear aircraft carrier cruising an elliptical patrol in the North Strait with catapult & 4 arresting wires.',
    tip: 'Land & stop a piston C172 on deck for "Wait... A Cessna?!" (600 pts), or buzz Pri-Fly >= 260 kt ("Pri-Fly Spill").',
    stuntId: 'c172-trap',
    color: '#38bdf8',
  });

  const tkr = live?.refuel?.tanker;
  entries.push({
    id: 'texaco-1',
    name: 'TEXACO-1 Aerial Tanker',
    shortLabel: 'TEXACO-1',
    category: 'ops',
    x: tkr ? tkr.position.x : TANKER_CENTER_X,
    z: tkr ? tkr.position.z : TANKER_CENTER_Z,
    elevationM: Math.round(TANKER_ALT_M),
    summary: 'KC-135 refueling tanker orbiting an elongated racetrack at 4,800 ft MSL (~205 kt).',
    tip: 'Jets (F-16, F/A-18E, F-35B, X-52): close behind the trailing drogue at ~205 kt for aerial refueling.',
    color: '#38bdf8',
  });

  if (live?.storm?.active) {
    entries.push({
      id: 'storm-cell',
      name: 'Active Storm Cell',
      shortLabel: 'STORM',
      category: 'ops',
      x: live.storm.centerX,
      z: live.storm.centerZ,
      elevationM: Math.round(live.storm.baseAltM),
      summary: 'Moving severe thunderstorm cell with heavy rain, lightning strikes, and microburst downdrafts.',
      tip: 'Expect wind shear and potential lightning avionics glitch inside the red core.',
      color: '#facc15',
    });
  }

  if (live?.firefighting?.active) {
    for (let i = 0; i < live.firefighting.fires.length; i++) {
      const f = live.firefighting.fires[i];
      if (f.extinguished || f.intensity <= 0.02) continue;
      entries.push({
        id: `fire-${i}`,
        name: f.label,
        shortLabel: 'FIRE',
        category: 'ops',
        x: f.x,
        z: f.z,
        elevationM: Math.round(f.y),
        summary: 'Active island wildfire emitting strong thermal updrafts.',
        tip: 'Skim the strait in C172 or Beaver Float to scoop water, then drop overhead (Space / 8).',
        color: '#f97316',
      });
    }
  }

  if (live?.worldLife?.dispatch) {
    const d = live.worldLife.dispatch;
    entries.push({
      id: 'uscg-dispatch',
      name: `Dispatch · ${d.label}`,
      shortLabel: 'DISPATCH',
      category: 'ops',
      x: d.position.x,
      z: d.position.z,
      elevationM: Math.max(0, Math.round(d.position.y)),
      summary: 'Live Free-Flight coastal radio dispatch event active in the strait.',
      tip: 'Fly low over distress flares or balloon festivals, or extinguish spot brushfires to complete.',
      color: '#f43f5e',
    });
  }

  return entries;
}

/** Finds the closest landmark entry within maxDistPx of screen coordinates (sx, sy). */
export function hitTestChartLandmark(
  entries: readonly MapLandmarkEntry[],
  sx: number,
  sy: number,
  vp: ChartViewport,
  widthPx: number,
  heightPx: number,
  maxDistPx = 18,
): MapLandmarkEntry | null {
  let best: MapLandmarkEntry | null = null;
  let bestDistSq = maxDistPx * maxDistPx;
  for (const entry of entries) {
    const pt = worldToChart(entry.x, entry.z, vp, widthPx, heightPx);
    const dx = pt.x - sx;
    const dy = pt.y - sy;
    const dSq = dx * dx + dy * dy;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      best = entry;
    }
  }
  return best;
}

/** Renders a contiguous row slice [startRow, endRow) into RGBA output using a shared height scratch buffer. */
export function renderChartTerrainRows(
  out: Uint8ClampedArray,
  heights: Float32Array,
  size: number,
  halfWorldSpanM: number,
  startRow: number,
  endRow: number,
): void {
  const r0 = Math.max(0, startRow);
  const r1 = Math.min(size, endRow);
  if (r0 >= r1) return;
  const step = (halfWorldSpanM * 2) / size;
  const minCoord = -halfWorldSpanM + step * 0.5;
  // Sample 1 lookahead row so shoreline/slope neighbors at r1 - 1 are ready; subsequent slices reuse r0
  const sampleStart = r0 === 0 ? 0 : r0 + 1;
  const sampleEnd = Math.min(size, r1 + 1);

  for (let py = sampleStart; py < sampleEnd; py++) {
    const wz = minCoord + py * step;
    const row = py * size;
    for (let px = 0; px < size; px++) {
      heights[row + px] = getTerrainHeight(minCoord + px * step, wz);
    }
  }

  for (let py = r0; py < r1; py++) {
    const wz = minCoord + py * step;
    const row = py * size;
    for (let px = 0; px < size; px++) {
      const idx = row + px;
      const h = heights[idx];
      const off = idx * 4;
      let r: number;
      let g: number;
      let b: number;

      if (h <= 0) {
        const depthFrac = clamp(-h / 12, 0, 1);
        r = Math.round(14 - depthFrac * 7);
        g = Math.round(44 - depthFrac * 22);
        b = Math.round(64 - depthFrac * 26);

        // Crisp shallow shoreline border where ocean touches land
        const nearLand =
          (px > 0 && heights[idx - 1] > 0) ||
          (px < size - 1 && heights[idx + 1] > 0) ||
          (py > 0 && heights[idx - size] > 0) ||
          (py < size - 1 && heights[idx + size] > 0);
        if (nearLand) {
          r = 36;
          g = 112;
          b = 132;
        }
      } else {
        const wx = minCoord + px * step;
        const pyreDist = Math.hypot(wx - MT_PYRE_POS.x, wz - MT_PYRE_POS.z);

        if (pyreDist < MT_PYRE_POS.craterRadius && h < 275) {
          const lava = h < 205 ? 1 : 0.45;
          r = Math.round(145 + lava * 100);
          g = Math.round(58 + lava * 58);
          b = 20;
        } else if (h <= 3.5) {
          r = 148;
          g = 140;
          b = 104;
        } else if (getArea52DesertMask(wx, wz) > 0.15) {
          if (h <= 22) {
            r = 166;
            g = 140;
            b = 96;
          } else {
            r = 146;
            g = 108;
            b = 72;
          }
        } else if (h <= 55) {
          r = 46;
          g = 104;
          b = 70;
        } else if (h <= 185) {
          r = 54;
          g = 110;
          b = 70;
        } else if (h <= 305) {
          const t = (h - 185) / 120;
          r = Math.round(54 + t * 64);
          g = Math.round(110 + t * 14);
          b = Math.round(70 + t * 54);
        } else {
          const t = clamp((h - 305) / 260, 0, 1);
          r = Math.round(118 + t * 116);
          g = Math.round(124 + t * 118);
          b = Math.round(124 + t * 124);
        }

        // Subtle NW directional relief shading on land
        const hL = px > 0 ? heights[idx - 1] : h;
        const hR = px < size - 1 ? heights[idx + 1] : h;
        const hU = py > 0 ? heights[idx - size] : h;
        const hD = py < size - 1 ? heights[idx + size] : h;
        const slope = (hL - hR + (hU - hD)) / Math.max(1, step * 2);
        const shade = clamp(1 + slope * 0.42, 0.68, 1.32);
        r = clamp(Math.round(r * shade), 0, 255);
        g = clamp(Math.round(g * shade), 0, 255);
        b = clamp(Math.round(b * shade), 0, 255);
      }

      out[off] = r;
      out[off + 1] = g;
      out[off + 2] = b;
      out[off + 3] = 255;
    }
  }
}

function formatElevLabel(elevationM: number): string {
  if (elevationM <= 0) return 'SEA LEVEL';
  return `${Math.round(elevationM * M_TO_FEET)} FT (${Math.round(elevationM)} m)`;
}

export function setToggleBtn(el: HTMLElement, on: boolean, label?: string): void {
  if (label !== undefined && el.textContent !== label) el.textContent = label;
  el.classList.toggle('on', on);
  el.classList.toggle('muted', !on);
  const pressed = String(on);
  if (el.getAttribute('aria-pressed') !== pressed) el.setAttribute('aria-pressed', pressed);
}

export function createWorldMap(
  dom: MapChartDomRefs,
  callbacks: {
    onSelectAirfield: (airfieldId: string) => void;
    onPinWaypoint: (wp: MapWaypoint) => void;
    onClearWaypoint: () => void;
  },
  signal?: AbortSignal,
): WorldMapController {
  const { canvas } = dom;
  let bitmapCanvas: HTMLCanvasElement | null = null;
  let bitmapCtx: CanvasRenderingContext2D | null = null;
  let bitmapImg: ImageData | null = null;
  let bitmapHeights: Float32Array | null = null;
  let bitmapRow = 0;
  let bitmapRafId = 0;
  const vp: ChartViewport = { centerX: 0, centerZ: -300, halfSpanM: MAP_CHART_DEFAULT_HALF_SPAN_M };
  const layers: MapLayerVisibility = { grid: true, weather: true, traffic: true, trail: true };

  let isOpen = false;
  let activeCategory: MapCategoryFilter = 'all';
  let selectedId: string | null = 'vly';
  let customSpot: { x: number; z: number; elevationM: number } | null = null;
  let hoverWorld: { x: number; z: number; elevationM: number } | null = null;
  let lastState: FlightState | null = null;
  let lastLive: MapLiveData | null = null;
  let lastSidebarSignature = '';
  let lastListSignature = '';
  let lastCatSignature = '';
  let lastSidebarDistSignature = '';
  let sidebarRows: {
    readonly btn: HTMLButtonElement;
    readonly item: MapLandmarkEntry;
    readonly distEl: HTMLSpanElement;
  }[] = [];
  let lastDrawSignature = '';
  let uiRafId = 0;
  let pendingRedraw = false;
  let pendingHoverClientX: number | null = null;
  let pendingHoverClientY: number | null = null;

  let dragging = false;
  let dragMovedPx = 0;
  let dragStartX = 0;
  let dragStartY = 0;
  let lastPtrX = 0;
  let lastPtrY = 0;
  let activePointerId: number | null = null;
  let cachedMetrics: { left: number; top: number; rectW: number; rectH: number; w: number; h: number } | null = null;

  function stepTerrainBitmapSlice(): void {
    if (!bitmapCanvas || !bitmapCtx || !bitmapImg || !bitmapHeights || bitmapRow >= MAP_CHART_BITMAP_SIZE) {
      bitmapRafId = 0;
      return;
    }
    const start = bitmapRow;
    const end = Math.min(MAP_CHART_BITMAP_SIZE, start + MAP_CHART_ROWS_PER_STEP);
    renderChartTerrainRows(bitmapImg.data, bitmapHeights, MAP_CHART_BITMAP_SIZE, MAP_CHART_HALF_SPAN_M, start, end);
    bitmapCtx.putImageData(bitmapImg, 0, 0, 0, start, MAP_CHART_BITMAP_SIZE, end - start);
    bitmapRow = end;
    if (bitmapRow >= MAP_CHART_BITMAP_SIZE) {
      bitmapHeights = null;
      bitmapImg = null;
      bitmapRafId = 0;
    } else if (typeof requestAnimationFrame !== 'undefined') {
      bitmapRafId = requestAnimationFrame(() => {
        bitmapRafId = 0;
        stepTerrainBitmapSlice();
      });
    }
    if (isOpen && lastState && lastLive) {
      drawChart(lastState, lastLive);
    }
  }

  function ensureTerrainBitmap(): HTMLCanvasElement | null {
    if (bitmapCanvas) {
      if (bitmapRow < MAP_CHART_BITMAP_SIZE && !bitmapRafId && typeof requestAnimationFrame !== 'undefined') {
        bitmapRafId = requestAnimationFrame(() => {
          bitmapRafId = 0;
          stepTerrainBitmapSlice();
        });
      }
      return bitmapCanvas;
    }
    const off = document.createElement('canvas');
    off.width = MAP_CHART_BITMAP_SIZE;
    off.height = MAP_CHART_BITMAP_SIZE;
    const ctx = off.getContext('2d');
    if (!ctx) return null;
    bitmapCanvas = off;
    bitmapCtx = ctx;
    bitmapImg = ctx.createImageData(MAP_CHART_BITMAP_SIZE, MAP_CHART_BITMAP_SIZE);
    bitmapHeights = new Float32Array(MAP_CHART_BITMAP_SIZE * MAP_CHART_BITMAP_SIZE);
    bitmapRow = 0;
    if (typeof requestAnimationFrame === 'undefined') {
      renderChartTerrainRows(
        bitmapImg.data,
        bitmapHeights,
        MAP_CHART_BITMAP_SIZE,
        MAP_CHART_HALF_SPAN_M,
        0,
        MAP_CHART_BITMAP_SIZE,
      );
      ctx.putImageData(bitmapImg, 0, 0);
      bitmapRow = MAP_CHART_BITMAP_SIZE;
      bitmapHeights = null;
      bitmapImg = null;
    } else {
      stepTerrainBitmapSlice();
    }
    return bitmapCanvas;
  }

  function flushPendingUiFrame(): void {
    uiRafId = 0;
    if (pendingHoverClientX !== null && pendingHoverClientY !== null) {
      const m = getCanvasMetrics();
      const sx = (pendingHoverClientX - m.left) * (m.w / m.rectW);
      const sy = (pendingHoverClientY - m.top) * (m.h / m.rectH);
      pendingHoverClientX = null;
      pendingHoverClientY = null;
      const worldPt = chartToWorld(sx, sy, vp, m.w, m.h);
      hoverWorld = { x: worldPt.x, z: worldPt.z, elevationM: getTerrainHeight(worldPt.x, worldPt.z) };
      updateCursorReadout();
    }
    if (pendingRedraw) {
      pendingRedraw = false;
      redraw(true);
    }
  }

  function scheduleUiFrame(wantRedraw: boolean): void {
    if (wantRedraw) pendingRedraw = true;
    if (uiRafId !== 0) return;
    if (typeof requestAnimationFrame === 'undefined') {
      flushPendingUiFrame();
      return;
    }
    uiRafId = requestAnimationFrame(flushPendingUiFrame);
  }

  function invalidateCanvasMetrics(): void {
    cachedMetrics = null;
  }

  function getCanvasMetrics(): { left: number; top: number; rectW: number; rectH: number; w: number; h: number } {
    if (cachedMetrics) return cachedMetrics;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width || 640));
    const h = Math.max(220, Math.round(rect.height || 520));
    const metrics = {
      left: rect.left,
      top: rect.top,
      rectW: rect.width > 0 ? rect.width : w,
      rectH: rect.height > 0 ? rect.height : h,
      w,
      h,
    };
    if (isOpen && rect.width > 0 && rect.height > 0) cachedMetrics = metrics;
    return metrics;
  }

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(invalidateCanvasMetrics);
    ro.observe(canvas);
    signal?.addEventListener('abort', () => ro.disconnect(), { once: true });
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', invalidateCanvasMetrics, { signal });
  }
  const modalScroller = canvas.closest('.map-modal');
  modalScroller?.addEventListener('scroll', invalidateCanvasMetrics, { passive: true, signal });
  signal?.addEventListener(
    'abort',
    () => {
      if (bitmapRafId) {
        cancelAnimationFrame(bitmapRafId);
        bitmapRafId = 0;
      }
      if (uiRafId) {
        cancelAnimationFrame(uiRafId);
        uiRafId = 0;
      }
    },
    { once: true },
  );

  function reconcileSelectedEntry(entries: readonly MapLandmarkEntry[]): MapLandmarkEntry {
    if (selectedId !== null) {
      const exact = entries.find((e) => e.id === selectedId);
      if (exact) return exact;
      selectedId = entries[0]?.id ?? null;
    }
    return entries[0];
  }

  function buildCategoryButtons(): void {
    const frag = document.createDocumentFragment();
    for (const cat of ['all', 'airfields', 'coastal', 'wonders', 'secrets', 'ops'] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `hud-btn compact${activeCategory === cat ? ' on' : ' muted'}`;
      btn.textContent = CATEGORY_LABELS[cat];
      btn.dataset.mapCat = cat;
      btn.setAttribute('aria-pressed', String(activeCategory === cat));
      frag.appendChild(btn);
    }
    dom.catsEl.replaceChildren(frag);
  }

  function updateCursorReadout(): void {
    if (!hoverWorld || !lastState) {
      dom.cursorEl.textContent = 'DRAG PAN · WHEEL ZOOM · CLICK INSPECT · DBL-CLICK PIN';
      return;
    }
    const brg = formatHeadingDeg(
      computeBearingDeg(lastState.position.x, lastState.position.z, hoverWorld.x, hoverWorld.z),
    );
    const distNm = Math.hypot(hoverWorld.x - lastState.position.x, hoverWorld.z - lastState.position.z) / NM_TO_METERS;
    const elevStr = hoverWorld.elevationM <= 0 ? 'OCEAN' : `${Math.round(hoverWorld.elevationM * M_TO_FEET)} FT`;
    dom.cursorEl.textContent = `BRG ${brg}° · ${distNm.toFixed(1)} NM · ELEV ${elevStr}`;
  }

  function getSelectedTarget():
    { kind: 'landmark'; entry: MapLandmarkEntry } | { kind: 'custom'; x: number; z: number; elevationM: number } {
    if (customSpot && selectedId === null) {
      return { kind: 'custom', ...customSpot };
    }
    const entries = resolveLiveLandmarkEntries(lastLive ?? undefined);
    return { kind: 'landmark', entry: reconcileSelectedEntry(entries) };
  }

  function updateSidebarDom(state: FlightState, live: MapLiveData): void {
    const entries = resolveLiveLandmarkEntries(live);
    if (!(customSpot && selectedId === null)) reconcileSelectedEntry(entries);
    const filtered = activeCategory === 'all' ? entries : entries.filter((e) => e.category === activeCategory);
    const unlockedCount = live.logbook.unlockedIds.size;
    const pinSig = live.customWaypoint
      ? `${live.customWaypoint.id ?? 'c'}:${live.customWaypoint.x.toFixed(0)}:${live.customWaypoint.z.toFixed(0)}`
      : 'none';
    const selSig =
      customSpot && selectedId === null
        ? `c:${customSpot.x.toFixed(0)}:${customSpot.z.toFixed(0)}`
        : (selectedId ?? '');
    const listSig = `${activeCategory}|${unlockedCount}|${filtered.map((e) => `${e.id}:${e.name}`).join(',')}`;
    const sig = `${listSig}|${selSig}|${pinSig}|${live.targetAirfield.id}`;
    const distSig = `${Math.round(state.position.x / 50)}:${Math.round(state.position.z / 50)}`;
    const structChanged = sig !== lastSidebarSignature;
    if (!structChanged && distSig === lastSidebarDistSignature) return;
    lastSidebarSignature = sig;
    lastSidebarDistSignature = distSig;

    if (structChanged) {
      const targetAirportId = getAirfieldAirportId(live.targetAirfield);
      if (listSig !== lastListSignature) {
        lastListSignature = listSig;
        if (activeCategory !== lastCatSignature) {
          lastCatSignature = activeCategory;
          buildCategoryButtons();
        }

        const listFrag = document.createDocumentFragment();
        sidebarRows = [];
        for (const item of filtered) {
          const btn = document.createElement('button');
          btn.type = 'button';
          const isSelected = selectedId === item.id;
          const isPinned =
            live.customWaypoint?.id === item.id ||
            (!live.customWaypoint && item.airfieldId !== undefined && targetAirportId === item.airfieldId);
          btn.className = `map-dir-item${isSelected ? ' selected' : ''}${isPinned ? ' pinned' : ''}`;
          btn.dataset.mapId = item.id;
          if (isSelected) btn.setAttribute('aria-current', 'true');

          const left = document.createElement('span');
          left.className = 'map-dir-name';
          const unlocked = item.stuntId ? live.logbook.unlockedIds.has(item.stuntId) : false;
          left.textContent = unlocked ? `✓ ${item.name}` : item.name;

          const right = document.createElement('span');
          right.className = 'map-dir-dist';
          sidebarRows.push({ btn, item, distEl: right });

          btn.append(left, right);
          listFrag.appendChild(btn);
        }
        dom.listEl.replaceChildren(listFrag);
      } else {
        // Patch selection/pin classes in-place to preserve scroll position and keyboard focus
        for (const row of sidebarRows) {
          const isSelected = selectedId === row.item.id;
          const isPinned =
            live.customWaypoint?.id === row.item.id ||
            (!live.customWaypoint && row.item.airfieldId !== undefined && targetAirportId === row.item.airfieldId);
          row.btn.classList.toggle('selected', isSelected);
          row.btn.classList.toggle('pinned', isPinned);
          if (isSelected) row.btn.setAttribute('aria-current', 'true');
          else row.btn.removeAttribute('aria-current');
        }
      }
    }

    for (const row of sidebarRows) {
      const brg = formatHeadingDeg(computeBearingDeg(state.position.x, state.position.z, row.item.x, row.item.z));
      const distNm = Math.hypot(row.item.x - state.position.x, row.item.z - state.position.z) / NM_TO_METERS;
      row.distEl.textContent = `${brg}° · ${distNm.toFixed(1)} NM`;
    }

    const sel = getSelectedTarget();
    const targetX = sel.kind === 'custom' ? sel.x : sel.entry.x;
    const targetZ = sel.kind === 'custom' ? sel.z : sel.entry.z;
    const elevM = sel.kind === 'custom' ? sel.elevationM : sel.entry.elevationM;
    const brgDeg = computeBearingDeg(state.position.x, state.position.z, targetX, targetZ);
    const distNm = Math.hypot(targetX - state.position.x, targetZ - state.position.z) / NM_TO_METERS;
    dom.inspectorMetaEl.textContent = `BRG ${formatHeadingDeg(brgDeg)}° · ${distNm.toFixed(2)} NM · ${formatElevLabel(elevM)}`;

    if (!structChanged) return;

    if (sel.kind === 'custom') {
      dom.inspectorTitleEl.textContent = 'Custom Map Coordinate';
      dom.inspectorBadgeEl.textContent = 'CUSTOM SPOT';
      dom.inspectorBadgeEl.className = 'mission-item-badge';
      dom.inspectorDescEl.textContent = `World grid (${Math.round(targetX)} m E, ${Math.round(-targetZ)} m N). Pin this spot to steer toward it via your HSI compass and 3D HUD marker.`;
      dom.inspectorTipEl.textContent = 'Tip: Double-click anywhere on the chart to drop & pin a waypoint immediately.';
      dom.pinBtnEl.textContent = 'PIN WAYPOINT';
    } else {
      const e = sel.entry;
      const discovery = e.stuntId ? DISCOVERY_BY_ID.get(e.stuntId) : undefined;
      const unlocked = e.stuntId ? live.logbook.unlockedIds.has(e.stuntId) : false;
      dom.inspectorTitleEl.textContent = e.name;
      dom.inspectorBadgeEl.textContent = unlocked
        ? 'DISCOVERED'
        : discovery
          ? `${CATEGORY_BADGE_LABELS[e.category]} · ${discovery.points} PTS`
          : CATEGORY_BADGE_LABELS[e.category];
      dom.inspectorBadgeEl.className = `mission-item-badge${unlocked || e.category === 'airfields' ? '' : ' emerg'}`;
      dom.inspectorDescEl.textContent = e.summary;
      dom.inspectorTipEl.textContent = e.tip;
      dom.pinBtnEl.textContent = e.airfieldId ? 'SELECT RUNWAY' : 'PIN WAYPOINT';
    }

    dom.clearPinBtnEl.hidden = live.customWaypoint === null;
  }

  function drawChart(state: FlightState, live: MapLiveData): void {
    const { w, h } = getCanvasMetrics();
    const ctx = ensureCanvasSize(canvas, w, h);
    if (!ctx) return;

    const pxPerM = getChartPxPerMeter(vp, w, h);
    const pt = (wx: number, wz: number) => worldToChart(wx, wz, vp, w, h);

    ctx.fillStyle = '#071626';
    ctx.fillRect(0, 0, w, h);

    const terrainBmp = ensureTerrainBitmap();
    if (terrainBmp) {
      const topLeft = pt(-MAP_CHART_HALF_SPAN_M, -MAP_CHART_HALF_SPAN_M);
      const spanPx = MAP_CHART_HALF_SPAN_M * 2 * pxPerM;
      ctx.drawImage(terrainBmp, topLeft.x, topLeft.y, spanPx, spanPx);
    }

    // Alpine glacial tarns and mountain creeks overlay
    ctx.save();
    ctx.fillStyle = 'rgba(34, 184, 207, 0.72)';
    for (const tarn of ALPINE_TARNS) {
      const cPt = pt(tarn.cx, tarn.cz);
      ctx.beginPath();
      ctx.ellipse(cPt.x, cPt.y, Math.max(2, tarn.rx * pxPerM), Math.max(2, tarn.rz * pxPerM), 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const creek of ALPINE_CREEKS) {
      ctx.lineWidth = Math.max(1.5, creek.widthM * pxPerM);
      ctx.beginPath();
      creek.points.forEach(([cx, cz], i) => {
        const p = pt(cx, cz);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    }
    ctx.restore();

    if (layers.grid) {
      const vlyOrigin = pt(0, 0);
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 197, 255, 0.14)';
      ctx.lineWidth = 1;
      for (const nm of [1, 2, 3, 4, 5]) {
        const rPx = nm * NM_TO_METERS * pxPerM;
        ctx.beginPath();
        ctx.arc(vlyOrigin.x, vlyOrigin.y, rPx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = 'rgba(148, 197, 255, 0.52)';
        ctx.font = '600 9.5px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`${nm} NM`, vlyOrigin.x, vlyOrigin.y - rPx - 2);
      }
      ctx.beginPath();
      ctx.moveTo(vlyOrigin.x, 0);
      ctx.lineTo(vlyOrigin.x, h);
      ctx.moveTo(0, vlyOrigin.y);
      ctx.lineTo(w, vlyOrigin.y);
      ctx.stroke();
      ctx.restore();
    }

    if (layers.weather) {
      // Squall line perimeter (5.0 NM / 9 km)
      const sqOrigin = pt(0, 0);
      ctx.save();
      ctx.setLineDash([7, 6]);
      ctx.strokeStyle = 'rgba(103, 232, 249, 0.35)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(sqOrigin.x, sqOrigin.y, SQUALL_START_RADIUS_M * pxPerM, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Area 52 Restricted Airspace R-4808N
      const r48Pt = pt(AREA_52_POS.x, AREA_52_POS.z);
      const r48Rad = AREA_52_RESTRICTED_RADIUS_M * pxPerM;
      ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(r48Pt.x, r48Pt.y, r48Rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      if (r48Rad >= 18) {
        ctx.font = '700 8.5px ui-monospace, monospace';
        ctx.fillStyle = 'rgba(252, 165, 165, 0.9)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText('R-4808N', r48Pt.x, r48Pt.y - r48Rad - 3);
      }

      // Bermuda Magnetic Anomaly zone
      const bPt = pt(BERMUDA_CENTER.x, BERMUDA_CENTER.z);
      const bRad = BERMUDA_CENTER.radiusM * pxPerM;
      ctx.fillStyle = 'rgba(168, 85, 247, 0.14)';
      ctx.strokeStyle = 'rgba(192, 132, 252, 0.65)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(bPt.x, bPt.y, bRad, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);

      const cPt = pt(CYCLONE_CENTER_X, CYCLONE_CENTER_Z);
      drawAnnulus(
        ctx,
        cPt.x,
        cPt.y,
        CYCLONE_EYEWALL_IN_M * 0.75 * pxPerM,
        CYCLONE_OUTER_RADIUS_M * pxPerM,
        'rgba(34, 197, 94, 0.16)',
      );
      drawAnnulus(
        ctx,
        cPt.x,
        cPt.y,
        CYCLONE_EYEWALL_IN_M * pxPerM,
        CYCLONE_EYEWALL_OUT_M * pxPerM,
        'rgba(239, 68, 68, 0.25)',
      );
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.5)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(cPt.x, cPt.y, CYCLONE_EYEWALL_IN_M * pxPerM, 0, Math.PI * 2);
      ctx.stroke();

      if (live.storm?.active) {
        const sPt = pt(live.storm.centerX, live.storm.centerZ);
        ctx.beginPath();
        ctx.arc(sPt.x, sPt.y, live.storm.outerRadiusM * pxPerM, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(34, 197, 94, 0.22)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(sPt.x, sPt.y, live.storm.coreRadiusM * pxPerM, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(239, 68, 68, 0.34)';
        ctx.fill();
      }

      if (live.firefighting?.active) {
        for (const fire of live.firefighting.fires) {
          if (fire.extinguished || fire.intensity <= 0.02) continue;
          const fPt = pt(fire.x, fire.z);
          ctx.beginPath();
          ctx.arc(fPt.x, fPt.y, Math.max(5, fire.radiusM * pxPerM), 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(249, 115, 22, 0.38)';
          ctx.fill();
          ctx.strokeStyle = '#fb923c';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Scenic highways & coastal railroad
    ctx.save();
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.32)';
    ctx.lineWidth = Math.max(1.2, 8 * pxPerM);
    for (const road of SCENIC_ROADS) {
      ctx.beginPath();
      for (let i = 0; i < road.points.length; i++) {
        const rp = pt(road.points[i][0], road.points[i][1]);
        if (i === 0) ctx.moveTo(rp.x, rp.y);
        else ctx.lineTo(rp.x, rp.y);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = Math.max(1.1, 4 * pxPerM);
    ctx.beginPath();
    for (let i = 0; i < RAIL_LINE.points.length; i++) {
      const rp = pt(RAIL_LINE.points[i][0], RAIL_LINE.points[i][1]);
      if (i === 0) ctx.moveTo(rp.x, rp.y);
      else ctx.lineTo(rp.x, rp.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    for (const z of ALL_PAVED_ZONES) {
      const zPt = pt(z.cx, z.cz);
      drawRotatedRect(
        ctx,
        zPt.x,
        zPt.y,
        z.headingDeg * DEG2RAD,
        Math.max(1.5, z.width * pxPerM),
        Math.max(1.5, z.length * pxPerM),
        'rgba(148, 163, 184, 0.42)',
      );
    }
    for (const h of CHART_HANGARS) {
      if (h.width * pxPerM < 2.2) continue;
      const hPt = pt(h.cx, h.cz);
      ctx.fillStyle = h.openBay ? 'rgba(56, 189, 248, 0.7)' : 'rgba(100, 116, 139, 0.75)';
      ctx.fillRect(hPt.x - h.width * pxPerM * 0.5, hPt.y - h.depth * pxPerM * 0.5, h.width * pxPerM, h.depth * pxPerM);
    }

    for (const af of AIRFIELDS) {
      const aPt = pt(af.cx, af.cz);
      const isSelectedAf = getAirfieldAirportId(live.targetAirfield) === getAirfieldAirportId(af);
      drawRotatedRect(
        ctx,
        aPt.x,
        aPt.y,
        af.headingDeg * DEG2RAD,
        Math.max(3.5, af.width * pxPerM),
        Math.max(12, af.length * pxPerM),
        isSelectedAf && !live.customWaypoint ? '#4ade80' : '#e2e8f0',
      );
    }

    const a52Pt = pt(AREA_52_POS.x, AREA_52_POS.z);
    ctx.fillStyle = '#c084fc';
    ctx.fillRect(
      a52Pt.x - Math.max(2.5, AREA_52_POS.width * pxPerM) * 0.5,
      a52Pt.y - Math.max(9, AREA_52_POS.length * pxPerM) * 0.5,
      Math.max(2.5, AREA_52_POS.width * pxPerM),
      Math.max(9, AREA_52_POS.length * pxPerM),
    );
    const twrPt = pt(TOWER_LOCAL_X, TOWER_LOCAL_Z);
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(twrPt.x, twrPt.y, 2.5, 0, Math.PI * 2);
    ctx.fill();

    const brA = pt(BRIDGE_SPEC.startX, BRIDGE_SPEC.startZ);
    const brB = pt(BRIDGE_SPEC.endX, BRIDGE_SPEC.endZ);
    ctx.strokeStyle = '#f87171';
    ctx.lineWidth = Math.max(2, BRIDGE_SPEC.deckWidth * pxPerM);
    ctx.beginPath();
    ctx.moveTo(brA.x, brA.y);
    ctx.lineTo(brB.x, brB.y);
    ctx.stroke();

    // Container Port Quay & Elevated Helipads
    const portPt = pt(CONTAINER_PORT_SPEC.cx, CONTAINER_PORT_SPEC.cz);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
    ctx.fillRect(
      portPt.x - Math.max(4, CONTAINER_PORT_SPEC.width * pxPerM) * 0.5,
      portPt.y - Math.max(2, CONTAINER_PORT_SPEC.depth * pxPerM) * 0.5,
      Math.max(4, CONTAINER_PORT_SPEC.width * pxPerM),
      Math.max(2, CONTAINER_PORT_SPEC.depth * pxPerM),
    );
    for (const pad of ELEVATED_HELIPADS) {
      const hp = pt(pad.x, pad.z);
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, Math.max(3, pad.radiusM * pxPerM), 0, Math.PI * 2);
      ctx.stroke();
    }

    if (layers.traffic) {
      // CVN-71 patrol ellipse & deck
      if (live.carrier) {
        const cCenter = pt(live.carrier.centerX, live.carrier.centerZ);
        ctx.save();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.ellipse(
          cCenter.x,
          cCenter.y,
          live.carrier.radiusX * pxPerM,
          live.carrier.radiusZ * pxPerM,
          0,
          0,
          Math.PI * 2,
        );
        ctx.stroke();
        ctx.setLineDash([]);
        if (!live.carrier.sunk) {
          const cvnPt = pt(live.carrier.position.x, live.carrier.position.z);
          ctx.translate(cvnPt.x, cvnPt.y);
          ctx.rotate(live.carrier.headingRad);
          ctx.fillStyle = live.targetAirfield.id === CARRIER_ID ? '#4ade80' : '#38bdf8';
          ctx.fillRect(
            -Math.max(3, 24 * pxPerM),
            -Math.max(7, 130 * pxPerM),
            Math.max(6, 48 * pxPerM),
            Math.max(14, 260 * pxPerM),
          );
        }
        ctx.restore();
      }

      // TEXACO-1 racetrack orbit
      const tkPtA = pt(TANKER_CENTER_X, TANKER_CENTER_Z - TANKER_STRAIGHT_LEN * 0.5);
      const tkPtB = pt(TANKER_CENTER_X, TANKER_CENTER_Z + TANKER_STRAIGHT_LEN * 0.5);
      const tkR = TANKER_TURN_RADIUS * pxPerM;
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.arc(tkPtA.x, tkPtA.y, tkR, Math.PI, 0, false);
      ctx.lineTo(tkPtB.x + tkR, tkPtB.y);
      ctx.arc(tkPtB.x, tkPtB.y, tkR, 0, Math.PI, false);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Vessels, balloons, and ambient air traffic
      if (live.worldLife) {
        for (const v of live.worldLife.vessels) {
          const vPt = pt(v.position.x, v.position.z);
          ctx.fillStyle = v.kind === 'sailboat' ? '#f8fafc' : '#94a3b8';
          ctx.fillRect(vPt.x - 2, vPt.y - 2, 4, 4);
        }
        for (const b of live.worldLife.balloons) {
          if (!b.active) continue;
          const bPt = pt(b.position.x, b.position.z);
          ctx.fillStyle = `#${b.colorHex.toString(16).padStart(6, '0')}`;
          ctx.beginPath();
          ctx.arc(bPt.x, bPt.y, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (live.ambient?.enabled) {
        for (const t of live.ambient.traffic) {
          if (!t.alive) continue;
          const tPt = pt(t.position.x, t.position.z);
          ctx.save();
          ctx.translate(tPt.x, tPt.y);
          ctx.rotate(t.headingRad);
          ctx.strokeStyle = t.callsign === 'VIPER-2' ? '#4ade80' : '#93c5fd';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(0, -4.5);
          ctx.lineTo(3.5, 3);
          ctx.lineTo(-3.5, 3);
          ctx.closePath();
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    if (layers.trail) {
      if (live.trail && live.trail.count > 1) {
        const start = live.trail.count < TRAIL_MAX_POINTS ? 0 : live.trail.head;
        ctx.save();
        ctx.strokeStyle = 'rgba(103, 232, 249, 0.72)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        for (let i = 0; i < live.trail.count; i++) {
          const p = live.trail.points[(start + i) % TRAIL_MAX_POINTS];
          const s = pt(p.x, p.z);
          if (i === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        }
        ctx.stroke();
        ctx.restore();
      }
      if (live.ghostTrack && live.ghostTrack.samples.length > 1) {
        ctx.save();
        ctx.strokeStyle = 'rgba(232, 121, 249, 0.55)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let i = 0; i < live.ghostTrack.samples.length; i++) {
          const s = live.ghostTrack.samples[i];
          const sp = pt(s.x, s.z);
          if (i === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      if (live.missionObjective) {
        const mPt = pt(live.missionObjective.x, live.missionObjective.z);
        ctx.strokeStyle = '#e879f9';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(mPt.x, mPt.y, 7, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Landmark pins & readable labels
    const entries = resolveLiveLandmarkEntries(live);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const entry of entries) {
      if (activeCategory !== 'all' && entry.category !== activeCategory) continue;
      const p = pt(entry.x, entry.z);
      if (p.x < -40 || p.x > w + 40 || p.y < -30 || p.y > h + 30) continue;

      const isSel = selectedId === entry.id;
      const isPinned = live.customWaypoint?.id === entry.id;
      const unlocked = entry.stuntId ? live.logbook.unlockedIds.has(entry.stuntId) : false;

      if (isSel) {
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (isPinned) {
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 7.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle = entry.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, entry.category === 'airfields' ? 4.4 : 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#071626';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      const labelText = unlocked ? `${entry.shortLabel} ✓` : entry.shortLabel;
      ctx.font = isSel ? '700 10px ui-monospace, monospace' : '700 9px ui-monospace, monospace';
      const tw = ctx.measureText(labelText).width + 8;
      ctx.fillStyle = isSel ? 'rgba(15, 23, 42, 0.92)' : 'rgba(7, 22, 38, 0.78)';
      ctx.fillRect(p.x - tw * 0.5, p.y + 7, tw, 13);
      if (isSel) {
        ctx.strokeStyle = entry.color;
        ctx.lineWidth = 1;
        ctx.strokeRect(p.x - tw * 0.5, p.y + 7, tw, 13);
      }
      ctx.fillStyle = entry.color;
      ctx.fillText(labelText, p.x, p.y + 13.5);
    }

    // Active custom waypoint pin & course line from aircraft
    const acPt = pt(state.position.x, state.position.z);
    if (live.customWaypoint) {
      const wpPt = pt(live.customWaypoint.x, live.customWaypoint.z);
      ctx.save();
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.8)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(acPt.x, acPt.y);
      ctx.lineTo(wpPt.x, wpPt.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      drawDiamondPin(ctx, wpPt.x, wpPt.y, 4, '#22d3ee', '#ecfeff', 1.2);
    } else if (customSpot && selectedId === null) {
      const spPt = pt(customSpot.x, customSpot.z);
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(spPt.x, spPt.y, 7, 0, Math.PI * 2);
      ctx.moveTo(spPt.x - 10, spPt.y);
      ctx.lineTo(spPt.x + 10, spPt.y);
      ctx.moveTo(spPt.x, spPt.y - 10);
      ctx.lineTo(spPt.x, spPt.y + 10);
      ctx.stroke();
    }

    // Own aircraft marker
    drawOwnAircraftSymbol(ctx, acPt.x, acPt.y, state.headingDeg * DEG2RAD, isJetClass(state.aircraftId));

    // Compass N arrow & dynamic NM scale bar
    ctx.fillStyle = 'rgba(11, 18, 28, 0.82)';
    ctx.beginPath();
    ctx.arc(w - 24, 24, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(103, 232, 249, 0.4)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#67e8f9';
    ctx.font = '800 10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', w - 24, 24);

    const targetScaleNm = vp.halfSpanM > 9000 ? 4 : vp.halfSpanM > 4500 ? 2 : vp.halfSpanM > 2000 ? 1 : 0.5;
    const scalePx = targetScaleNm * NM_TO_METERS * pxPerM;
    const sx0 = 14;
    const sy0 = h - 16;
    ctx.fillStyle = 'rgba(11, 18, 28, 0.8)';
    ctx.fillRect(sx0 - 5, sy0 - 16, scalePx + 10, 22);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(sx0, sy0 - 4);
    ctx.lineTo(sx0, sy0);
    ctx.lineTo(sx0 + scalePx, sy0);
    ctx.lineTo(sx0 + scalePx, sy0 - 4);
    ctx.stroke();
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '700 9.5px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`${targetScaleNm} NM`, sx0 + 2, sy0 - 9);
  }

  function buildDrawSignature(state: FlightState, live: MapLiveData, w: number, h: number): string {
    const dprKey = Math.round(Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1) * 100);
    const wp = live.customWaypoint;
    const car = live.carrier;
    const obj = live.missionObjective;
    const tkr = live.refuel?.tanker;
    const dsp = live.worldLife?.dispatch;
    let trk = '';
    if (layers.traffic && live.ambient?.enabled) {
      for (let i = 0; i < live.ambient.traffic.length; i++) {
        const t = live.ambient.traffic[i];
        trk += `${t.alive ? 1 : 0}:${Math.round(t.position.x)},${Math.round(t.position.z)},${Math.round(t.headingRad * 50)};`;
      }
    }
    let vsl = '';
    if (layers.traffic && live.worldLife) {
      for (let i = 0; i < live.worldLife.vessels.length; i++) {
        const v = live.worldLife.vessels[i];
        vsl += `${Math.round(v.position.x)},${Math.round(v.position.z)};`;
      }
      vsl += '/';
      for (let i = 0; i < live.worldLife.balloons.length; i++) {
        const b = live.worldLife.balloons[i];
        vsl += `${b.active ? 1 : 0}:${Math.round(b.position.x)},${Math.round(b.position.z)};`;
      }
    }
    let fires = '';
    if (live.firefighting?.active) {
      for (let i = 0; i < live.firefighting.fires.length; i++) {
        const f = live.firefighting.fires[i];
        fires += `${f.extinguished ? 1 : 0}:${Math.round(f.intensity * 10)},`;
      }
    }
    return [
      w,
      h,
      dprKey,
      Math.round(vp.centerX),
      Math.round(vp.centerZ),
      Math.round(vp.halfSpanM),
      `${layers.grid ? 1 : 0}${layers.weather ? 1 : 0}${layers.traffic ? 1 : 0}${layers.trail ? 1 : 0}`,
      activeCategory,
      selectedId ?? '',
      customSpot ? `${Math.round(customSpot.x)}:${Math.round(customSpot.z)}` : '',
      `${Math.round(state.position.x)}:${Math.round(state.position.z)}:${Math.round(state.headingDeg)}:${state.aircraftId}`,
      getAirfieldAirportId(live.targetAirfield),
      wp ? `${wp.id ?? ''}:${Math.round(wp.x)}:${Math.round(wp.z)}` : '',
      obj ? `${Math.round(obj.x)}:${Math.round(obj.z)}` : '',
      live.storm?.active ? `${Math.round(live.storm.centerX)}:${Math.round(live.storm.centerZ)}` : '',
      fires,
      car
        ? `${car.sunk ? 1 : 0}:${Math.round(car.position.x)}:${Math.round(car.position.z)}:${Math.round(car.headingRad * 100)}`
        : '',
      tkr ? `${Math.round(tkr.position.x)}:${Math.round(tkr.position.z)}` : '',
      dsp ? `${dsp.kind}:${Math.round(dsp.position.x)}:${Math.round(dsp.position.z)}` : '',
      vsl,
      trk,
      live.trail ? `${live.trail.count}:${live.trail.head}` : '',
      live.ghostTrack?.samples.length ?? 0,
      live.logbook.unlockedIds.size,
    ].join('|');
  }

  function redraw(force = true): void {
    if (!isOpen || !lastState || !lastLive) return;
    const { w, h } = getCanvasMetrics();
    const sig = buildDrawSignature(lastState, lastLive, w, h);
    if (!force && sig === lastDrawSignature) return;
    lastDrawSignature = sig;
    updateSidebarDom(lastState, lastLive);
    drawChart(lastState, lastLive);
    updateCursorReadout();
  }

  function focusOn(wx: number, wz: number, halfSpanM?: number): void {
    vp.centerX = wx;
    vp.centerZ = wz;
    if (halfSpanM !== undefined) vp.halfSpanM = halfSpanM;
    clampChartViewport(vp);
    redraw();
  }

  function handlePinAction(): void {
    const sel = getSelectedTarget();
    if (sel.kind === 'custom') {
      callbacks.onPinWaypoint({
        id: null,
        label: `WPT ${formatHeadingDeg(lastState ? computeBearingDeg(lastState.position.x, lastState.position.z, sel.x, sel.z) : 0)}`,
        x: sel.x,
        y: Math.max(0, sel.elevationM) + 40,
        z: sel.z,
      });
    } else if (sel.entry.airfieldId) {
      callbacks.onSelectAirfield(sel.entry.airfieldId);
    } else {
      callbacks.onPinWaypoint({
        id: sel.entry.id,
        label: sel.entry.shortLabel,
        x: sel.entry.x,
        y: Math.max(0, sel.entry.elevationM) + 35,
        z: sel.entry.z,
      });
    }
    lastSidebarSignature = '';
    lastDrawSignature = '';
    scheduleUiFrame(true);
  }

  const zoomByFactor = (factor: number): void => {
    const { w, h } = getCanvasMetrics();
    zoomChartAtPoint(vp, factor, w * 0.5, h * 0.5, w, h);
    redraw();
  };

  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0) return;
      activePointerId = e.pointerId;
      canvas.setPointerCapture?.(e.pointerId);
      dragging = true;
      dragMovedPx = 0;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      lastPtrX = e.clientX;
      lastPtrY = e.clientY;
    },
    { signal },
  );

  canvas.addEventListener(
    'pointermove',
    (e) => {
      pendingHoverClientX = e.clientX;
      pendingHoverClientY = e.clientY;
      let wantRedraw = false;
      if (dragging && activePointerId === e.pointerId) {
        const m = getCanvasMetrics();
        const dx = (e.clientX - lastPtrX) * (m.w / m.rectW);
        const dy = (e.clientY - lastPtrY) * (m.h / m.rectH);
        lastPtrX = e.clientX;
        lastPtrY = e.clientY;
        dragMovedPx = Math.max(dragMovedPx, Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY));
        const pxPerM = getChartPxPerMeter(vp, m.w, m.h);
        vp.centerX -= dx / pxPerM;
        vp.centerZ -= dy / pxPerM;
        clampChartViewport(vp);
        wantRedraw = true;
      }
      scheduleUiFrame(wantRedraw);
    },
    { signal },
  );

  const selectPointAtClient = (clientX: number, clientY: number): void => {
    const m = getCanvasMetrics();
    const sx = (clientX - m.left) * (m.w / m.rectW);
    const sy = (clientY - m.top) * (m.h / m.rectH);
    const entries = resolveLiveLandmarkEntries(lastLive ?? undefined).filter(
      (entry) => activeCategory === 'all' || entry.category === activeCategory,
    );
    const hit = hitTestChartLandmark(entries, sx, sy, vp, m.w, m.h);
    if (hit) {
      selectedId = hit.id;
      customSpot = null;
    } else {
      const worldPt = chartToWorld(sx, sy, vp, m.w, m.h);
      selectedId = null;
      customSpot = {
        x: worldPt.x,
        z: worldPt.z,
        elevationM: getTerrainHeight(worldPt.x, worldPt.z),
      };
    }
  };

  const endDrag = (e: PointerEvent, allowClick: boolean): void => {
    if (!dragging || activePointerId !== e.pointerId) return;
    dragging = false;
    activePointerId = null;
    if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture?.(e.pointerId);
    if (!allowClick || dragMovedPx >= 5) return;

    selectPointAtClient(e.clientX, e.clientY);
    lastSidebarSignature = '';
    redraw();
  };

  canvas.addEventListener('pointerup', (e) => endDrag(e, true), { signal });
  canvas.addEventListener('pointercancel', (e) => endDrag(e, false), { signal });
  canvas.addEventListener(
    'pointerleave',
    () => {
      pendingHoverClientX = null;
      pendingHoverClientY = null;
      hoverWorld = null;
      updateCursorReadout();
    },
    { signal },
  );

  canvas.addEventListener(
    'dblclick',
    (e) => {
      selectPointAtClient(e.clientX, e.clientY);
      handlePinAction();
    },
    { signal },
  );

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const m = getCanvasMetrics();
      const factor = Math.exp(clamp(e.deltaY, -180, 180) * 0.0014);
      zoomChartAtPoint(
        vp,
        factor,
        (e.clientX - m.left) * (m.w / m.rectW),
        (e.clientY - m.top) * (m.h / m.rectH),
        m.w,
        m.h,
      );
      scheduleUiFrame(true);
    },
    { passive: false, signal },
  );

  dom.catsEl.addEventListener(
    'click',
    (e) => {
      const btn = (e.target as Element | null)?.closest('button');
      if (!(btn instanceof HTMLButtonElement)) return;
      const cat = btn.dataset.mapCat as MapCategoryFilter | undefined;
      if (!cat) return;
      activeCategory = cat;
      lastSidebarSignature = '';
      redraw();
      btn.blur();
    },
    { signal },
  );

  dom.listEl.addEventListener(
    'click',
    (e) => {
      const btn = (e.target as Element | null)?.closest('button');
      if (!(btn instanceof HTMLButtonElement)) return;
      const id = btn.dataset.mapId;
      if (!id) return;
      const entry = resolveLiveLandmarkEntries(lastLive ?? undefined).find((item) => item.id === id);
      if (!entry) return;
      selectedId = entry.id;
      customSpot = null;
      lastSidebarSignature = '';
      focusOn(entry.x, entry.z, Math.min(vp.halfSpanM, 3400));
      btn.blur();
    },
    { signal },
  );

  dom.pinBtnEl.addEventListener(
    'click',
    () => {
      handlePinAction();
      dom.pinBtnEl.blur();
    },
    { signal },
  );
  dom.clearPinBtnEl.addEventListener(
    'click',
    () => {
      callbacks.onClearWaypoint();
      lastSidebarSignature = '';
      lastDrawSignature = '';
      scheduleUiFrame(true);
      dom.clearPinBtnEl.blur();
    },
    { signal },
  );
  dom.focusBtnEl.addEventListener(
    'click',
    () => {
      const sel = getSelectedTarget();
      const tx = sel.kind === 'custom' ? sel.x : sel.entry.x;
      const tz = sel.kind === 'custom' ? sel.z : sel.entry.z;
      focusOn(tx, tz, Math.min(vp.halfSpanM, 2600));
      dom.focusBtnEl.blur();
    },
    { signal },
  );

  dom.zoomInBtnEl.addEventListener(
    'click',
    () => {
      zoomByFactor(0.72);
      dom.zoomInBtnEl.blur();
    },
    { signal },
  );
  dom.zoomOutBtnEl.addEventListener(
    'click',
    () => {
      zoomByFactor(1.38);
      dom.zoomOutBtnEl.blur();
    },
    { signal },
  );
  dom.fitBtnEl.addEventListener(
    'click',
    () => {
      focusOn(0, -300, MAP_CHART_DEFAULT_HALF_SPAN_M);
      dom.fitBtnEl.blur();
    },
    { signal },
  );
  dom.centerBtnEl.addEventListener(
    'click',
    () => {
      if (lastState) focusOn(lastState.position.x, lastState.position.z, Math.min(vp.halfSpanM, 3600));
      dom.centerBtnEl.blur();
    },
    { signal },
  );

  const bindLayerToggle = (btn: HTMLButtonElement, key: keyof MapLayerVisibility): void => {
    setToggleBtn(btn, layers[key]);
    btn.addEventListener(
      'click',
      () => {
        layers[key] = !layers[key];
        setToggleBtn(btn, layers[key]);
        redraw();
        btn.blur();
      },
      { signal },
    );
  };
  bindLayerToggle(dom.layerGridBtnEl, 'grid');
  bindLayerToggle(dom.layerWeatherBtnEl, 'weather');
  bindLayerToggle(dom.layerTrafficBtnEl, 'traffic');
  bindLayerToggle(dom.layerTrailBtnEl, 'trail');

  return {
    setOpen(open: boolean, state?: FlightState, live?: MapLiveData): void {
      isOpen = open;
      invalidateCanvasMetrics();
      if (state) lastState = state;
      if (live) lastLive = live;
      if (!open) {
        if (uiRafId) {
          cancelAnimationFrame(uiRafId);
          uiRafId = 0;
        }
        if (bitmapRafId) {
          cancelAnimationFrame(bitmapRafId);
          bitmapRafId = 0;
        }
        dragging = false;
        activePointerId = null;
        pendingHoverClientX = null;
        pendingHoverClientY = null;
        pendingRedraw = false;
        hoverWorld = null;
        updateCursorReadout();
        return;
      }
      lastSidebarSignature = '';
      lastListSignature = '';
      ensureTerrainBitmap();
      redraw();
    },
    update(state: FlightState, live: MapLiveData): void {
      lastState = state;
      lastLive = live;
      if (isOpen) redraw(false);
    },
    panByScreenDelta(dxPx: number, dyPx: number): void {
      const { w, h } = getCanvasMetrics();
      const pxPerM = getChartPxPerMeter(vp, w, h);
      vp.centerX += dxPx / pxPerM;
      vp.centerZ += dyPx / pxPerM;
      clampChartViewport(vp);
      redraw();
    },
    zoomByFactor,
    centerOnAircraft(state: FlightState): void {
      focusOn(state.position.x, state.position.z, Math.min(vp.halfSpanM, 3600));
    },
  };
}
