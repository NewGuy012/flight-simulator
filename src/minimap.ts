import { isArmedAircraft, isJetClass } from './aircraft';
import type { AmbientState } from './ambient';
import { carrierToAirfieldDef, syncCarrierAirfieldDef, type CarrierState } from './carrier';
import type { FirefightingState } from './firefighting';
import { drawAnnulus, drawDiamondPin, drawOwnAircraftSymbol, drawRotatedRect, ensureCanvasSize } from './gauges';
import type { GhostTrack } from './ghost';
import { CONTAINER_PORT_SPEC, ELEVATED_HELIPADS, HYDRO_DAM_SPEC } from './civilization';
import { BLIMP_HANGAR_SPEC, BRIDGE_SPEC, LIGHTHOUSE_SPEC, SCENIC_ROADS, SEA_ARCH_SPEC } from './landmarks';
import type { WorldLifeState } from './worldLife';
import { DEG2RAD, M_TO_FEET, NM_TO_METERS } from './math';
import type { MissionObjectiveView } from './missions';
import type { FlightState } from './physics';
import type { RefuelState } from './refuel';
import {
  CYCLONE_EYEWALL_IN_M,
  CYCLONE_EYEWALL_OUT_M,
  CYCLONE_OUTER_RADIUS_M,
  type StormCellState,
} from './storm';
import {
  AIRFIELDS,
  AREA_52_PAVED_ZONES,
  AREA_52_POS,
  AREA_52_RESTRICTED_RADIUS_M,
  getAirfieldAirportId,
  getTerrainHeight,
  RDG_PAVED_ZONES,
  VLY_PAVED_ZONES,
  type AirfieldDef,
} from './terrain';
import {
  getLockedTarget,
  SEEKER_CONE_DEG,
  SEEKER_MAX_RANGE_M,
  TARGET_COLORS,
  type WeaponSystemState,
} from './weapons';

export type MinimapOrient = 'heading' | 'north';

export const MINIMAP_RANGES_NM = [1.5, 3, 6] as const;
export const DEFAULT_MINIMAP_RANGE_IDX = 1; // 3 NM

export const CACHE_GRID = 112;
export const CACHE_ROWS_PER_STEP = 14; // 112 / 8 frames
const CACHE_COVERAGE_SCALE = 1.45;
const CACHE_REBUILD_DRIFT = 0.22;
const _seenAirportLabels = new Set<string>();
const MINIMAP_PAVED_ZONES = [VLY_PAVED_ZONES, RDG_PAVED_ZONES, AREA_52_PAVED_ZONES] as const;

interface MinimapPoint {
  x: number;
  y: number;
  inRange: boolean;
  clampedX: number;
  clampedY: number;
  bearingRad: number;
}

interface MinimapViewState {
  rangeNm: number;
  orient: MinimapOrient;
  targetAirfield: AirfieldDef;
  viewportWidth?: number;
  paused?: boolean;
  weapons?: WeaponSystemState;
  ambient?: AmbientState;
  carrier?: CarrierState;
  firefighting?: FirefightingState;
  refuel?: RefuelState;
  storm?: StormCellState;
  missionObjective?: MissionObjectiveView | null;
  customWaypoint?: { label: string; x: number; z: number } | null;
  worldLife?: WorldLifeState;
  ghost?: {
    active: boolean;
    x: number;
    z: number;
    track?: GhostTrack | null;
  } | null;
}

interface MinimapController {
  update(state: FlightState, view: MinimapViewState): void;
}

/** Projects world (wx, wz) relative to aircraft into 2D minimap pixels (0 bearing = top). */
export function worldToMinimap(
  wx: number,
  wz: number,
  acX: number,
  acZ: number,
  headingDeg: number,
  orient: MinimapOrient,
  cx: number,
  cy: number,
  radiusPx: number,
  rangeMeters: number,
  clampRadiusPx = radiusPx,
  out?: MinimapPoint,
): MinimapPoint {
  const dx = wx - acX;
  const dz = wz - acZ;

  let relX = dx;
  let relY = dz;
  if (orient === 'heading') {
    const h = headingDeg * DEG2RAD;
    const cosH = Math.cos(h);
    const sinH = Math.sin(h);
    relX = dx * cosH + dz * sinH;
    relY = -dx * sinH + dz * cosH;
  }

  const scale = radiusPx / Math.max(1, rangeMeters);
  const sx = relX * scale;
  const sy = relY * scale;
  const distPx = Math.hypot(sx, sy);
  const clampScale = distPx > 1e-4 ? Math.min(1, clampRadiusPx / distPx) : 0;

  if (out) {
    out.x = cx + sx;
    out.y = cy + sy;
    out.inRange = distPx <= clampRadiusPx;
    out.clampedX = cx + sx * clampScale;
    out.clampedY = cy + sy * clampScale;
    out.bearingRad = Math.atan2(sx, -sy);
    return out;
  }
  return {
    x: cx + sx,
    y: cy + sy,
    inRange: distPx <= clampRadiusPx,
    clampedX: cx + sx * clampScale,
    clampedY: cy + sy * clampScale,
    bearingRad: Math.atan2(sx, -sy),
  };
}

function writeTerrainPixel(out: Uint8ClampedArray, idx: number, heightM: number): void {
  let r: number;
  let g: number;
  let b: number;

  if (heightM <= -5) {
    r = 7;
    g = 22;
    b = 38;
  } else if (heightM <= 0) {
    r = 12;
    g = 36;
    b = 52;
  } else if (heightM <= 5) {
    r = 40;
    g = 114;
    b = 104;
  } else if (heightM <= 55) {
    r = 24;
    g = 72;
    b = 58;
  } else if (heightM <= 185) {
    r = 38;
    g = 86;
    b = 62;
  } else if (heightM <= 305) {
    const t = (heightM - 185) / 120;
    r = Math.round(38 + t * 52);
    g = Math.round(86 + t * 18);
    b = Math.round(62 + t * 44);
  } else {
    const t = Math.min(1, (heightM - 305) / 260);
    r = Math.round(90 + t * 112);
    g = Math.round(104 + t * 112);
    b = Math.round(106 + t * 124);
  }

  out[idx] = r;
  out[idx + 1] = g;
  out[idx + 2] = b;
  out[idx + 3] = 255;
}

function drawRimChevron(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  bearingRad: number,
  color: string,
  size = 5.5,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(bearingRad);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size * 0.72, size * 1.35);
  ctx.lineTo(0, size * 0.95);
  ctx.lineTo(size * 0.72, size * 1.35);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawTrafficMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rotRad: number,
  relAltHundreds: number,
  color: string,
  withLeader: boolean,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotRad);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(0, -3.5);
  ctx.lineTo(3.2, 0);
  ctx.lineTo(0, 3.5);
  ctx.lineTo(-3.2, 0);
  ctx.closePath();
  ctx.stroke();
  if (withLeader) {
    ctx.beginPath();
    ctx.moveTo(0, -3.5);
    ctx.lineTo(0, -6.5);
    ctx.stroke();
  }
  ctx.restore();

  if (Math.abs(relAltHundreds) <= 99) {
    const sign = relAltHundreds > 0 ? '+' : relAltHundreds < 0 ? '-' : '';
    ctx.font = '700 7.5px ui-monospace, monospace';
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${sign}${String(Math.abs(relAltHundreds)).padStart(2, '0')}`, x + 5, y - 3);
  }
}

/** Renders a slice [startRow, endRow) of the minimap terrain cache into RGBA pixel output. */
export function renderMinimapTerrainRows(
  out: Uint8ClampedArray,
  grid: number,
  centerX: number,
  centerZ: number,
  rangeMeters: number,
  startRow: number,
  endRow: number,
): void {
  const halfSpan = rangeMeters * CACHE_COVERAGE_SCALE;
  const step = (halfSpan * 2) / grid;
  const minX = centerX - halfSpan + step * 0.5;
  const minZ = centerZ - halfSpan + step * 0.5;
  const r0 = Math.max(0, startRow);
  const r1 = Math.min(grid, endRow);
  for (let py = r0; py < r1; py++) {
    const wz = minZ + py * step;
    const rowOffset = py * grid * 4;
    for (let px = 0; px < grid; px++) {
      writeTerrainPixel(out, rowOffset + px * 4, getTerrainHeight(minX + px * step, wz));
    }
  }
}

export function createMinimap(canvas: HTMLCanvasElement): MinimapController {
  const cacheCanvas = document.createElement('canvas');
  cacheCanvas.width = CACHE_GRID;
  cacheCanvas.height = CACHE_GRID;
  const cacheCtx = cacheCanvas.getContext('2d');
  const stagingImg = cacheCtx ? cacheCtx.createImageData(CACHE_GRID, CACHE_GRID) : null;

  let cacheReady = false;
  let cacheCenterX = 0;
  let cacheCenterZ = 0;
  let cacheRangeM = 0;
  let rebuilding = false;
  let rebuildRow = 0;
  let pendingCenterX = 0;
  let pendingCenterZ = 0;
  let pendingRangeM = 0;
  let carrierAirfield: ReturnType<typeof carrierToAirfieldDef> | null = null;
  const runwaysWithCarrier: AirfieldDef[] = [...AIRFIELDS];
  const projA: MinimapPoint = { x: 0, y: 0, inRange: false, clampedX: 0, clampedY: 0, bearingRad: 0 };
  const projB: MinimapPoint = { x: 0, y: 0, inRange: false, clampedX: 0, clampedY: 0, bearingRad: 0 };
  let lastPausedSig = '';
  const roadBounds = SCENIC_ROADS.map((road) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [px, pz] of road.points) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    return { road, minX, maxX, minZ, maxZ };
  });

  function rebuildTerrainCacheSync(acX: number, acZ: number, rangeMeters: number): void {
    if (!cacheCtx || !stagingImg) return;
    renderMinimapTerrainRows(stagingImg.data, CACHE_GRID, acX, acZ, rangeMeters, 0, CACHE_GRID);
    cacheCtx.putImageData(stagingImg, 0, 0);
    cacheReady = true;
    cacheCenterX = acX;
    cacheCenterZ = acZ;
    cacheRangeM = rangeMeters;
    rebuilding = false;
    rebuildRow = 0;
  }

  function stepAmortizedTerrainCache(acX: number, acZ: number, rangeMeters: number): void {
    if (!cacheCtx || !stagingImg) return;
    const drift = Math.hypot(acX - cacheCenterX, acZ - cacheCenterZ);
    if (!cacheReady || cacheRangeM !== rangeMeters || drift > rangeMeters * (CACHE_COVERAGE_SCALE - 1)) {
      rebuildTerrainCacheSync(acX, acZ, rangeMeters);
      return;
    }
    if (!rebuilding && drift > rangeMeters * CACHE_REBUILD_DRIFT) {
      rebuilding = true;
      rebuildRow = 0;
      pendingCenterX = acX;
      pendingCenterZ = acZ;
      pendingRangeM = rangeMeters;
    }
    if (!rebuilding) return;

    const nextRow = Math.min(CACHE_GRID, rebuildRow + CACHE_ROWS_PER_STEP);
    renderMinimapTerrainRows(
      stagingImg.data,
      CACHE_GRID,
      pendingCenterX,
      pendingCenterZ,
      pendingRangeM,
      rebuildRow,
      nextRow,
    );
    rebuildRow = nextRow;
    if (rebuildRow >= CACHE_GRID) {
      cacheCtx.putImageData(stagingImg, 0, 0);
      cacheCenterX = pendingCenterX;
      cacheCenterZ = pendingCenterZ;
      cacheRangeM = pendingRangeM;
      rebuilding = false;
      rebuildRow = 0;
    }
  }

  return {
    update(state: FlightState, view: MinimapViewState): void {
      const vw = view.viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);
      const cssSize = vw <= 720 ? 92 : vw <= 1240 ? 108 : 124;
      const rangeMeters = Math.max(500, view.rangeNm * NM_TO_METERS);
      const acX = state.position.x;
      const acZ = state.position.z;

      if (view.paused && cacheReady && !rebuilding && cacheRangeM === rangeMeters) {
        const dprKey = Math.round(Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1) * 100);
        const wp = view.customWaypoint;
        const mObj = view.missionObjective;
        const pSig = `${cssSize}|${dprKey}|${view.rangeNm}|${view.orient}|${Math.round(acX)}|${Math.round(acZ)}|${Math.round(state.headingDeg * 2)}|${state.aircraftId}|${view.targetAirfield.id}|${wp ? `${Math.round(wp.x)}:${Math.round(wp.z)}` : ''}|${mObj ? `${Math.round(mObj.x)}:${Math.round(mObj.z)}` : ''}|${view.storm?.active ? 1 : 0}|${view.ambient?.enabled ? 1 : 0}`;
        if (pSig === lastPausedSig) return;
        lastPausedSig = pSig;
      } else {
        lastPausedSig = '';
      }

      const ctx = ensureCanvasSize(canvas, cssSize, cssSize);
      if (!ctx) return;

      const headingRad = state.headingDeg * DEG2RAD;
      const headingUp = view.orient === 'heading';
      const mapRotRad = headingUp ? -headingRad : 0;
      const cosH = headingUp ? Math.cos(headingRad) : 1;
      const sinH = headingUp ? Math.sin(headingRad) : 0;

      stepAmortizedTerrainCache(acX, acZ, rangeMeters);

      const cx = cssSize * 0.5;
      const cy = cssSize * 0.5;
      const radiusPx = cssSize * 0.5 - 3;
      const pxPerMeter = radiusPx / rangeMeters;
      const visLimitM = rangeMeters * 1.15;

      const project = (wx: number, wz: number, pad = 3, out = projA): MinimapPoint => {
        const dx = wx - acX;
        const dz = wz - acZ;
        const relX = headingUp ? dx * cosH + dz * sinH : dx;
        const relY = headingUp ? -dx * sinH + dz * cosH : dz;
        const sx = relX * pxPerMeter;
        const sy = relY * pxPerMeter;
        const distPx = Math.hypot(sx, sy);
        const clampR = radiusPx - pad;
        const clampScale = distPx > 1e-4 ? Math.min(1, clampR / distPx) : 0;
        out.x = cx + sx;
        out.y = cy + sy;
        out.inRange = distPx <= clampR;
        out.clampedX = cx + sx * clampScale;
        out.clampedY = cy + sy * clampScale;
        out.bearingRad = Math.atan2(sx, -sy);
        return out;
      };

      const drawDotGroup = (
        items: readonly { readonly active: boolean; readonly position: { readonly x: number; readonly z: number } }[],
        radius: number,
        color: string,
      ): void => {
        ctx.fillStyle = color;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (!item.active) continue;
          const pt = project(item.position.x, item.position.z, 2);
          if (!pt.inRange) continue;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      };

      let runways: readonly AirfieldDef[] = AIRFIELDS;
      if (view.carrier) {
        if (!carrierAirfield) {
          carrierAirfield = carrierToAirfieldDef(view.carrier);
          runwaysWithCarrier.push(carrierAirfield);
        } else {
          syncCarrierAirfieldDef(view.carrier, carrierAirfield);
        }
        runways = runwaysWithCarrier;
      }

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
      ctx.clip();

      ctx.fillStyle = '#071626';
      ctx.fillRect(0, 0, cssSize, cssSize);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(mapRotRad);

      if (cacheReady) {
        const halfSpan = rangeMeters * CACHE_COVERAGE_SCALE;
        ctx.drawImage(
          cacheCanvas,
          (cacheCenterX - halfSpan - acX) * pxPerMeter,
          (cacheCenterZ - halfSpan - acZ) * pxPerMeter,
          halfSpan * 2 * pxPerMeter,
          halfSpan * 2 * pxPerMeter,
        );
      }

      // Area 52 R-4808N restricted airspace ring & runway strip (range-culled)
      const a52Dx = AREA_52_POS.x - acX;
      const a52Dz = AREA_52_POS.z - acZ;
      if (Math.abs(a52Dx) <= visLimitM + AREA_52_RESTRICTED_RADIUS_M && Math.abs(a52Dz) <= visLimitM + AREA_52_RESTRICTED_RADIUS_M) {
        ctx.save();
        ctx.strokeStyle = 'rgba(248, 113, 113, 0.65)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(a52Dx * pxPerMeter, a52Dz * pxPerMeter, AREA_52_RESTRICTED_RADIUS_M * pxPerMeter, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      for (const zoneList of MINIMAP_PAVED_ZONES) {
        for (const z of zoneList) {
          const zRad = Math.max(z.width, z.length) * 0.5 + visLimitM;
          if (Math.abs(z.cx - acX) > zRad || Math.abs(z.cz - acZ) > zRad) continue;
          drawRotatedRect(
            ctx,
            (z.cx - acX) * pxPerMeter,
            (z.cz - acZ) * pxPerMeter,
            z.headingDeg * DEG2RAD,
            Math.max(2, z.width * pxPerMeter),
            Math.max(2, z.length * pxPerMeter),
            'rgba(100, 116, 139, 0.45)',
          );
        }
      }

      if (Math.abs(a52Dx) <= visLimitM + AREA_52_POS.length * 0.5 && Math.abs(a52Dz) <= visLimitM + AREA_52_POS.length * 0.5) {
        drawRotatedRect(
          ctx,
          a52Dx * pxPerMeter,
          a52Dz * pxPerMeter,
          0,
          Math.max(3, AREA_52_POS.width * pxPerMeter),
          Math.max(9, AREA_52_POS.length * pxPerMeter),
          '#c084fc',
        );
      }

      for (const af of runways) {
        const isCarrier = af.id === 'CVN';
        if (isCarrier && view.carrier?.sunk) continue;
        const isSelected = af.id === view.targetAirfield.id;
        const carrierHostile = isCarrier && (view.carrier?.alertTimer ?? 0) > 0;
        const rw = Math.max(3, af.width * pxPerMeter);
        const rl = Math.max(9, af.length * pxPerMeter);
        const rx = (af.cx - acX) * pxPerMeter;
        const ry = (af.cz - acZ) * pxPerMeter;
        const rRot = af.headingDeg * DEG2RAD;

        if (isSelected) {
          ctx.save();
          ctx.translate(rx, ry);
          ctx.rotate(rRot);
          ctx.strokeStyle = 'rgba(74, 222, 128, 0.38)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(0, -rl * 1.05);
          ctx.lineTo(0, rl * 1.05);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
        drawRotatedRect(ctx, rx, ry, rRot, rw, rl, carrierHostile ? '#ef4444' : isSelected ? '#4ade80' : '#cbd5e1');
      }
      ctx.restore();

      ctx.strokeStyle = 'rgba(148, 197, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, radiusPx * 0.5, 0, Math.PI * 2);
      ctx.moveTo(cx - radiusPx, cy);
      ctx.lineTo(cx + radiusPx, cy);
      ctx.moveTo(cx, cy - radiusPx);
      ctx.lineTo(cx, cy + radiusPx);
      ctx.stroke();

      const isJet = isJetClass(state.aircraftId);
      const weapons = view.weapons;

      if (isJet && weapons && weapons.ammoRemaining > 0 && !state.onGround && !state.crashed) {
        const coneCenter = (view.orient === 'heading' ? 0 : headingRad) - Math.PI * 0.5;
        const coneHalf = SEEKER_CONE_DEG * DEG2RAD;
        const coneR = Math.min(radiusPx, SEEKER_MAX_RANGE_M * pxPerMeter);
        const lockedTarget = getLockedTarget(weapons);
        const fullLock = lockedTarget !== null && weapons.lockStrength >= 0.98;

        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, coneR, coneCenter - coneHalf, coneCenter + coneHalf);
        ctx.closePath();
        ctx.fillStyle = fullLock
          ? 'rgba(248, 113, 113, 0.16)'
          : lockedTarget
            ? 'rgba(251, 191, 36, 0.14)'
            : 'rgba(103, 232, 249, 0.08)';
        ctx.fill();
        ctx.strokeStyle = fullLock
          ? 'rgba(248, 113, 113, 0.45)'
          : lockedTarget
            ? 'rgba(251, 191, 36, 0.4)'
            : 'rgba(103, 232, 249, 0.28)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      ctx.font = '700 9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      _seenAirportLabels.clear();
      const targetAirportId = getAirfieldAirportId(view.targetAirfield);
      for (const af of runways) {
        if (af.id === 'CVN' && view.carrier?.sunk) continue;
        const afLabel = getAirfieldAirportId(af);
        if (_seenAirportLabels.has(afLabel)) continue;
        _seenAirportLabels.add(afLabel);
        const isSelected = afLabel === targetAirportId;
        const carrierHostile = af.id === 'CVN' && (view.carrier?.alertTimer ?? 0) > 0;
        const pt = project(af.cx, af.cz, 2);
        if (pt.inRange) {
          ctx.fillStyle = 'rgba(11, 18, 28, 0.72)';
          ctx.fillRect(pt.x - 12, pt.y + 5, 24, 10);
          ctx.fillStyle = carrierHostile ? '#fca5a5' : isSelected ? '#4ade80' : '#cbd5e1';
          ctx.fillText(afLabel, pt.x, pt.y + 10);
        } else if (isSelected && (view.missionObjective || !view.customWaypoint)) {
          drawRimChevron(ctx, pt.clampedX, pt.clampedY, pt.bearingRad, '#4ade80', 5.5);
        }
      }
      const a52Lbl = project(AREA_52_POS.x, AREA_52_POS.z, 2);
      if (a52Lbl.inRange) {
        ctx.fillStyle = 'rgba(11, 18, 28, 0.72)';
        ctx.fillRect(a52Lbl.x - 12, a52Lbl.y + 5, 24, 10);
        ctx.fillStyle = '#c084fc';
        ctx.fillText('A52', a52Lbl.x, a52Lbl.y + 10);
      }

      // Coastal landmarks (Bridge span, Lighthouse, Sea Arch, Blimp Hangar)
      const brA = project(BRIDGE_SPEC.startX, BRIDGE_SPEC.startZ, 6, projA);
      const brB = project(BRIDGE_SPEC.endX, BRIDGE_SPEC.endZ, 6, projB);
      if (brA.inRange || brB.inRange) {
        ctx.strokeStyle = 'rgba(248, 113, 113, 0.78)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(brA.x, brA.y);
        ctx.lineTo(brB.x, brB.y);
        ctx.stroke();
      }
      const lhPt = project(LIGHTHOUSE_SPEC.cx, LIGHTHOUSE_SPEC.cz, 6);
      if (lhPt.inRange) {
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(lhPt.x, lhPt.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      const archPt = project(SEA_ARCH_SPEC.cx, SEA_ARCH_SPEC.cz, 6);
      if (archPt.inRange) {
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(archPt.x - 2.5, archPt.y - 2.5, 5, 5);
      }
      const bhPt = project(BLIMP_HANGAR_SPEC.cx, BLIMP_HANGAR_SPEC.cz, 6);
      if (bhPt.inRange) {
        ctx.fillStyle = '#fbbf24';
        ctx.fillRect(bhPt.x - 2.5, bhPt.y - 2.5, 5, 5);
      }

      // Scenic roads & key civilization infrastructure (Port, Dam, Helipads)
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1;
      for (const rb of roadBounds) {
        if (acX + visLimitM < rb.minX || acX - visLimitM > rb.maxX || acZ + visLimitM < rb.minZ || acZ - visLimitM > rb.maxZ) {
          continue;
        }
        ctx.beginPath();
        const pts = rb.road.points;
        for (let i = 0; i < pts.length; i++) {
          const rp = project(pts[i][0], pts[i][1], 0);
          if (i === 0) ctx.moveTo(rp.x, rp.y);
          else ctx.lineTo(rp.x, rp.y);
        }
        ctx.stroke();
      }
      const damPt = project(HYDRO_DAM_SPEC.cx, HYDRO_DAM_SPEC.cz, 6);
      if (damPt.inRange) {
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(damPt.x - 3, damPt.y - 1.5, 6, 3);
      }
      const portPt = project(CONTAINER_PORT_SPEC.cx, CONTAINER_PORT_SPEC.cz, 6);
      if (portPt.inRange) {
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(portPt.x - 3.5, portPt.y - 1.5, 7, 3);
      }
      for (const pad of ELEVATED_HELIPADS) {
        const hp = project(pad.x, pad.z, 6);
        if (!hp.inRange) continue;
        ctx.strokeStyle = '#4ade80';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(hp.x - 2.5, hp.y - 2.5, 5, 5);
      }

      if (weapons) {
        const armed = isArmedAircraft(state.aircraftId);
        if (armed) {
          for (const t of weapons.targets) {
            if (!t.alive) continue;
            const pt = project(t.position.x, t.position.z);
            const isLocked = t.id === weapons.lockedTargetId;
            const isFullLock = isLocked && weapons.lockStrength >= 0.98;
            const isDesignated = t.id === weapons.designatedTargetId;
            const isTurretTracked = t.id === weapons.turretTargetId;
            const baseColor = isFullLock
              ? '#f87171'
              : isLocked
                ? '#fbbf24'
                : TARGET_COLORS[t.kind];

            if (!pt.inRange) {
              if (isDesignated || isLocked) {
                drawRimChevron(ctx, pt.clampedX, pt.clampedY, pt.bearingRad, baseColor, 5.5);
              }
              continue;
            }

            if (t.kind !== 'carrier') {
              ctx.save();
              ctx.translate(pt.x, pt.y);
              ctx.rotate(t.kind === 'radar' ? 0 : t.headingRad + mapRotRad);
              ctx.fillStyle = baseColor;
              if (t.kind === 'drone' || t.kind === 'bandit') {
                const s = t.kind === 'bandit' ? 1.15 : 1.0;
                ctx.beginPath();
                ctx.moveTo(0, -4.4 * s);
                ctx.lineTo(3.4 * s, 3.4 * s);
                ctx.lineTo(0, 1.8 * s);
                ctx.lineTo(-3.4 * s, 3.4 * s);
                ctx.closePath();
                ctx.fill();
              } else if (t.kind === 'radar') {
                ctx.fillRect(-3.0, -3.0, 6.0, 6.0);
                ctx.fillStyle = '#0b121c';
                ctx.fillRect(-1.1, -1.1, 2.2, 2.2);
              } else if (t.kind === 'frigate') {
                ctx.beginPath();
                ctx.moveTo(0, -5.2);
                ctx.lineTo(2.4, -1.0);
                ctx.lineTo(2.4, 4.4);
                ctx.lineTo(-2.4, 4.4);
                ctx.lineTo(-2.4, -1.0);
                ctx.closePath();
                ctx.fill();
              } else {
                ctx.fillRect(-2.4, -3.8, 4.8, 7.6);
              }
              ctx.restore();
            }

            if (isLocked || isDesignated || isTurretTracked) {
              drawDiamondPin(ctx, pt.x, pt.y, 5.5, undefined, isLocked ? baseColor : '#67e8f9', isFullLock ? 1.8 : 1.4);
            }
          }
        }

        if (armed) {
          drawDotGroup(weapons.missiles, 2.2, '#fde047');
          drawDotGroup(weapons.playerBullets, 1.5, '#67e8f9');
        }
        drawDotGroup(weapons.flares, 1.5, '#fef08a');

        ctx.fillStyle = '#ef4444';
        for (const em of weapons.enemyMissiles) {
          if (!em.active) continue;
          const pt = project(em.position.x, em.position.z, 2);
          if (!pt.inRange) {
            drawRimChevron(ctx, pt.clampedX, pt.clampedY, pt.bearingRad, '#ef4444', 5.2);
            continue;
          }
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3.0, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (view.ambient?.enabled) {
        for (const t of view.ambient.traffic) {
          if (!t.alive) continue;
          const pt = project(t.position.x, t.position.z);
          if (!pt.inRange) continue;

          const relAltHundreds = Math.round(((t.position.y - state.position.y) * M_TO_FEET) / 100);
          const nearTraffic = t.position.distanceToSquared(state.position) < NM_TO_METERS * NM_TO_METERS;
          const tfcColor = nearTraffic ? '#67e8f9' : 'rgba(148, 197, 255, 0.85)';
          drawTrafficMarker(ctx, pt.x, pt.y, t.headingRad + mapRotRad, relAltHundreds, tfcColor, true);
        }
        for (const apt of view.ambient.airportTraffic) {
          if (!apt.alive) continue;
          const pt = project(apt.position.x, apt.position.z);
          if (!pt.inRange) continue;
          const airborne =
            apt.airportPhase === 'climbout' ||
            apt.airportPhase === 'pattern' ||
            apt.airportPhase === 'approach' ||
            apt.airportPhase === 'go-around' ||
            apt.airportPhase === 'flare';
          if (airborne) {
            const relAltHundreds = Math.round(((apt.position.y - state.position.y) * M_TO_FEET) / 100);
            drawTrafficMarker(ctx, pt.x, pt.y, apt.headingRad + mapRotRad, relAltHundreds, '#67e8f9', false);
          } else {
            ctx.fillStyle = apt.airportPhase === 'parked' ? 'rgba(148, 163, 184, 0.7)' : '#fbbf24';
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 2.4, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.textAlign = 'center';
      }

      if (view.refuel) {
        const tkr = view.refuel.tanker;
        const tpt = project(tkr.position.x, tkr.position.z);
        const tkrColor = view.refuel.mode === 'aerial' ? '#4ade80' : state.fuel <= 0.3 ? '#fbbf24' : '#38bdf8';
        if (tpt.inRange) {
          ctx.save();
          ctx.translate(tpt.x, tpt.y);
          ctx.rotate(tkr.headingRad + mapRotRad);
          ctx.strokeStyle = tkrColor;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(0, -6);
          ctx.lineTo(0, 6);
          ctx.moveTo(-6, 1.5);
          ctx.lineTo(0, -2);
          ctx.lineTo(6, 1.5);
          ctx.moveTo(-2.5, 5);
          ctx.lineTo(2.5, 5);
          ctx.stroke();
          ctx.restore();
          ctx.fillStyle = 'rgba(11, 18, 28, 0.78)';
          ctx.fillRect(tpt.x - 12, tpt.y + 7, 24, 9);
          ctx.fillStyle = tkrColor;
          ctx.font = '700 7.5px ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.fillText('TKR', tpt.x, tpt.y + 11.5);
        } else if (isJet) {
          drawRimChevron(ctx, tpt.clampedX, tpt.clampedY, tpt.bearingRad, tkrColor, 5.2);
        }
      }

      if (view.storm?.active) {
        const s = view.storm;
        const spt = project(s.centerX, s.centerZ, 0);
        const outerPx = s.outerRadiusM * pxPerMeter;
        const corePx = s.coreRadiusM * pxPerMeter;
        if (spt.inRange || Math.hypot(spt.x - cx, spt.y - cy) < radiusPx + outerPx) {
          ctx.beginPath();
          ctx.arc(spt.x, spt.y, outerPx, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(34, 197, 94, 0.22)';
          ctx.fill();

          ctx.beginPath();
          ctx.arc(spt.x, spt.y, corePx * 1.25, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(250, 204, 21, 0.28)';
          ctx.fill();

          ctx.beginPath();
          ctx.arc(spt.x, spt.y, corePx * 0.72, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(239, 68, 68, 0.34)';
          ctx.fill();

          if (s.boltActive) {
            const bpt = project(s.boltPos.x, s.boltPos.z, 2);
            if (bpt.inRange) {
              ctx.beginPath();
              ctx.arc(bpt.x, bpt.y, 4.2, 0, Math.PI * 2);
              ctx.fillStyle = '#fef08a';
              ctx.fill();
            }
          }
        }
        if (!spt.inRange) {
          drawRimChevron(ctx, spt.clampedX, spt.clampedY, spt.bearingRad, '#facc15', 5.0);
        }
      }

      if (view.storm?.offshoreActive) {
        const s = view.storm;
        const cpt = project(s.cycloneX, s.cycloneZ, 0);
        const cyOuterPx = CYCLONE_OUTER_RADIUS_M * pxPerMeter;
        const cyWallOutPx = CYCLONE_EYEWALL_OUT_M * pxPerMeter;
        const cyWallInPx = CYCLONE_EYEWALL_IN_M * pxPerMeter;
        if (Math.hypot(cpt.x - cx, cpt.y - cy) < radiusPx + cyOuterPx) {
          drawAnnulus(ctx, cpt.x, cpt.y, cyWallInPx * 0.72, cyOuterPx, 'rgba(34, 197, 94, 0.20)');
          drawAnnulus(ctx, cpt.x, cpt.y, cyWallInPx * 0.85, cyWallOutPx * 1.15, 'rgba(250, 204, 21, 0.24)');
          drawAnnulus(ctx, cpt.x, cpt.y, cyWallInPx, cyWallOutPx * 0.86, 'rgba(239, 68, 68, 0.30)');
        }
      }

      if (view.ambient?.enabled && view.ambient.ufo.active) {
        const upt = project(view.ambient.ufo.position.x, view.ambient.ufo.position.z, 3);
        if (upt.inRange) {
          drawDiamondPin(ctx, upt.x, upt.y, 3.5, undefined, '#67e8f9', 1.6);
          ctx.fillStyle = '#67e8f9';
          ctx.font = '700 7.5px ui-monospace, monospace';
          ctx.textAlign = 'left';
          ctx.fillText('UNKN', upt.x + 6, upt.y - 2);
          ctx.textAlign = 'center';
        }
      }

      if (view.worldLife) {
        const wl = view.worldLife;
        for (const v of wl.vessels) {
          const vpt = project(v.position.x, v.position.z, 2);
          if (!vpt.inRange) continue;
          ctx.fillStyle = v.kind === 'sailboat' ? 'rgba(241, 245, 249, 0.72)' : 'rgba(148, 163, 184, 0.8)';
          ctx.fillRect(vpt.x - 1.5, vpt.y - 1.5, 3, 3);
        }
        if (wl.sar.phase !== 'dormant') {
          const spt = project(wl.sar.position.x, wl.sar.position.z, 3);
          if (spt.inRange) {
            ctx.fillStyle = '#f97316';
            ctx.beginPath();
            ctx.arc(spt.x, spt.y, 3.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.font = '700 7.5px ui-monospace, monospace';
            ctx.fillText('SAR', spt.x, spt.y + 8);
          } else {
            drawRimChevron(ctx, spt.clampedX, spt.clampedY, spt.bearingRad, '#f97316', 4.8);
          }
        }
        if (wl.dispatch) {
          const dpt = project(wl.dispatch.position.x, wl.dispatch.position.z, 3);
          if (dpt.inRange) {
            ctx.strokeStyle = '#f43f5e';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(dpt.x, dpt.y, 5, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            drawRimChevron(ctx, dpt.clampedX, dpt.clampedY, dpt.bearingRad, '#f43f5e', 5.0);
          }
        }
      }

      if (view.firefighting?.active) {
        for (const fire of view.firefighting.fires) {
          if (fire.extinguished || fire.intensity <= 0.02) continue;
          const fpt = project(fire.x, fire.z, 3);
          if (!fpt.inRange) {
            drawRimChevron(ctx, fpt.clampedX, fpt.clampedY, fpt.bearingRad, '#f97316', 5.2);
            continue;
          }
          const rPx = Math.max(4.2, fire.radiusM * pxPerMeter);
          ctx.beginPath();
          ctx.arc(fpt.x, fpt.y, rPx, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(249, 115, 22, 0.34)';
          ctx.fill();
          ctx.strokeStyle = '#fb923c';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }

      const ghost = view.ghost;
      if (ghost?.track && ghost.track.samples.length > 1) {
        const samples = ghost.track.samples;
        const step = Math.max(1, Math.floor(samples.length / 90));
        ctx.save();
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        let penDown = false;
        const ghostCull = visLimitM * 1.4;
        for (let i = 0; i < samples.length; i += step) {
          const s = samples[i];
          if (Math.abs(s.x - acX) > ghostCull || Math.abs(s.z - acZ) > ghostCull) {
            penDown = false;
            continue;
          }
          const pt = project(s.x, s.z, 0);
          if (!penDown) {
            ctx.moveTo(pt.x, pt.y);
            penDown = true;
          } else {
            ctx.lineTo(pt.x, pt.y);
          }
        }
        const last = samples[samples.length - 1];
        if (penDown && Math.abs(last.x - acX) <= ghostCull && Math.abs(last.z - acZ) <= ghostCull) {
          const endPt = project(last.x, last.z, 0);
          ctx.lineTo(endPt.x, endPt.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      if (ghost?.active) {
        const gpt = project(ghost.x, ghost.z, 3);
        if (gpt.inRange) {
          ctx.beginPath();
          ctx.arc(gpt.x, gpt.y, 3.6, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(34, 211, 238, 0.85)';
          ctx.fill();
          ctx.strokeStyle = '#ecfeff';
          ctx.lineWidth = 1;
          ctx.stroke();
        } else {
          drawRimChevron(ctx, gpt.clampedX, gpt.clampedY, gpt.bearingRad, '#22d3ee', 5.0);
        }
      }

      const mObj = view.missionObjective;
      const customWp = !mObj ? view.customWaypoint : null;
      const activeCourse = mObj ?? customWp;
      if (activeCourse) {
        const pt = project(activeCourse.x, activeCourse.z);
        const strokeCol = mObj ? 'rgba(232, 121, 249, 0.7)' : 'rgba(34, 211, 238, 0.72)';
        const accentCol = mObj ? '#e879f9' : '#22d3ee';
        ctx.save();
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(pt.inRange ? pt.x : pt.clampedX, pt.inRange ? pt.y : pt.clampedY);
        if (mObj && pt.inRange && mObj.nextGate) {
          const nextPt = project(mObj.nextGate.x, mObj.nextGate.z, 3, projB);
          ctx.lineTo(nextPt.x, nextPt.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        if (pt.inRange) {
          if (mObj) {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
            ctx.strokeStyle = accentCol;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 2, 0, Math.PI * 2);
            ctx.fillStyle = '#f8fafc';
            ctx.fill();
          } else {
            drawDiamondPin(ctx, pt.x, pt.y, 3.2, accentCol);
          }
        } else {
          drawRimChevron(ctx, pt.clampedX, pt.clampedY, pt.bearingRad, accentCol, 5.8);
        }
      }

      drawOwnAircraftSymbol(ctx, cx, cy, view.orient === 'heading' ? 0 : headingRad, isJet);

      const northAngle = view.orient === 'heading' ? -headingRad : 0;
      const nx = cx + Math.sin(northAngle) * (radiusPx - 9);
      const ny = cy - Math.cos(northAngle) * (radiusPx - 9);
      ctx.fillStyle = 'rgba(11, 18, 28, 0.8)';
      ctx.beginPath();
      ctx.arc(nx, ny, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '700 8.5px ui-monospace, monospace';
      ctx.fillStyle = '#67e8f9';
      ctx.fillText('N', nx, ny + 0.5);

      ctx.restore();

      ctx.strokeStyle = 'rgba(148, 197, 255, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(103, 232, 249, 0.7)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(mapRotRad) * (radiusPx - 4.5), cy - Math.cos(mapRotRad) * (radiusPx - 4.5));
      ctx.lineTo(cx + Math.sin(mapRotRad) * radiusPx, cy - Math.cos(mapRotRad) * radiusPx);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(148, 197, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < 8; i++) {
        const a = (i * Math.PI) / 4 + mapRotRad;
        const inner = i % 2 === 0 ? radiusPx - 4.5 : radiusPx - 2.5;
        ctx.moveTo(cx + Math.sin(a) * inner, cy - Math.cos(a) * inner);
        ctx.lineTo(cx + Math.sin(a) * radiusPx, cy - Math.cos(a) * radiusPx);
      }
      ctx.stroke();
    },
  };
}
