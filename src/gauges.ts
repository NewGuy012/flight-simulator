import { getAircraftDef, isJetClass } from './aircraft';
import { clamp, clampFinite, DEG2RAD, formatHeadingDeg, normalizeDeg, RAD2DEG } from './math';
import type { FlightState } from './physics';
import { getFuelColor, type RefuelMode } from './refuel';
import type { IlsGuidance } from './hud';

export interface CompassWaypoint {
  label: string;
  bearingDeg: number;
  distNm: number;
}

interface AirspeedBand {
  minKt: number;
  maxKt: number;
  color: string;
}

const PROP_SPEED_BANDS: readonly AirspeedBand[] = [
  { minKt: 40, maxKt: 85, color: '#f8fafc' },
  { minKt: 48, maxKt: 129, color: '#4ade80' },
  { minKt: 129, maxKt: 163, color: '#fbbf24' },
  { minKt: 163, maxKt: 240, color: '#ef4444' },
];

const JET_SPEED_BANDS: readonly AirspeedBand[] = [
  { minKt: 135, maxKt: 620, color: '#4ade80' },
  { minKt: 620, maxKt: 760, color: '#fbbf24' },
  { minKt: 760, maxKt: 980, color: '#ef4444' },
];

const COMPASS_LABELS = new Map<number, string>([
  [0, 'N'],
  [30, '3'],
  [60, '6'],
  [90, 'E'],
  [120, '12'],
  [150, '15'],
  [180, 'S'],
  [210, '21'],
  [240, '24'],
  [270, 'W'],
  [300, '30'],
  [330, '33'],
]);

const JET_SPEED_STEP = { major: 50, minor: 25, pxPerKt: 0.72 } as const;
const PROP_SPEED_STEP = { major: 10, minor: 5, pxPerKt: 2.3 } as const;
const HIGH_ALT_STEP = { major: 200, minor: 100, pxPerFt: 0.16 } as const;
const LOW_ALT_STEP = { major: 100, minor: 50, pxPerFt: 0.34 } as const;
const FUEL_TICK_FRACS = [0.25, 0.5, 0.75] as const;
const VSI_TICK_FRACS = [-1, -0.5, 0, 0.5, 1] as const;

function getAirspeedTapeStep(isJet: boolean): {
  readonly major: number;
  readonly minor: number;
  readonly pxPerKt: number;
} {
  return isJet ? JET_SPEED_STEP : PROP_SPEED_STEP;
}

function getAltitudeTapeStep(
  isJet: boolean,
  altFt: number,
): { readonly major: number; readonly minor: number; readonly pxPerFt: number } {
  return isJet || Math.abs(altFt) > 6000 ? HIGH_ALT_STEP : LOW_ALT_STEP;
}

const canvasCtxCache = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();

export function getClampedDpr(maxDpr = 2): number {
  return Math.min(maxDpr, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
}

export function ensureCanvasSize(
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  maxDpr = 2,
): CanvasRenderingContext2D | null {
  if (!(cssW > 0) || !(cssH > 0)) return null;
  let ctx = canvasCtxCache.get(canvas);
  if (!ctx) {
    const next = canvas.getContext('2d');
    if (!next) return null;
    canvasCtxCache.set(canvas, next);
    ctx = next;
  }
  const dpr = getClampedDpr(maxDpr);
  const pw = Math.round(cssW * dpr);
  const ph = Math.round(cssH * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  return ctx;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawPanelBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  roundRectPath(ctx, 0, 0, w, h, 8);
  ctx.fillStyle = 'rgba(11, 18, 28, 0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(148, 197, 255, 0.22)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

export function drawAnnulus(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rIn: number,
  rOut: number,
  fill: string,
): void {
  ctx.beginPath();
  ctx.arc(cx, cy, rOut, 0, Math.PI * 2, false);
  ctx.arc(cx, cy, rIn, 0, Math.PI * 2, true);
  ctx.fillStyle = fill;
  ctx.fill();
}

export function drawRotatedRect(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rotRad: number,
  w: number,
  h: number,
  fill: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotRad);
  ctx.fillStyle = fill;
  ctx.fillRect(-w * 0.5, -h * 0.5, w, h);
  ctx.restore();
}

export function drawDiamondPin(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfSize: number,
  fill?: string,
  stroke?: string,
  lineWidth = 1.4,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI * 0.25);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(-halfSize, -halfSize, halfSize * 2, halfSize * 2);
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.strokeRect(-halfSize, -halfSize, halfSize * 2, halfSize * 2);
  }
  ctx.restore();
}

export function drawOwnAircraftSymbol(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rotRad: number,
  isJet: boolean,
  outline = true,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  if (rotRad !== 0) ctx.rotate(rotRad);
  ctx.beginPath();
  if (isJet) {
    ctx.moveTo(0, -8.5);
    ctx.lineTo(2.1, -2.5);
    ctx.lineTo(7.5, 2.8);
    ctx.lineTo(7.5, 4.4);
    ctx.lineTo(2.1, 3.0);
    ctx.lineTo(1.7, 6.2);
    ctx.lineTo(3.8, 7.6);
    ctx.lineTo(0, 6.4);
    ctx.lineTo(-3.8, 7.6);
    ctx.lineTo(-1.7, 6.2);
    ctx.lineTo(-2.1, 3.0);
    ctx.lineTo(-7.5, 4.4);
    ctx.lineTo(-7.5, 2.8);
    ctx.lineTo(-2.1, -2.5);
  } else {
    ctx.moveTo(0, -7.5);
    ctx.lineTo(1.4, -2.0);
    ctx.lineTo(8.0, -1.0);
    ctx.lineTo(8.0, 1.0);
    ctx.lineTo(1.4, 1.2);
    ctx.lineTo(1.1, 5.2);
    ctx.lineTo(3.4, 6.4);
    ctx.lineTo(3.4, 7.5);
    ctx.lineTo(-3.4, 7.5);
    ctx.lineTo(-3.4, 6.4);
    ctx.lineTo(-1.1, 5.2);
    ctx.lineTo(-1.4, 1.2);
    ctx.lineTo(-8.0, 1.0);
    ctx.lineTo(-8.0, -1.0);
    ctx.lineTo(-1.4, -2.0);
  }
  ctx.closePath();
  ctx.fillStyle = '#f8fafc';
  if (outline) {
    ctx.strokeStyle = '#0b121c';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  ctx.fill();
  ctx.restore();
}

function drawVerticalBarFrame(
  ctx: CanvasRenderingContext2D,
  x: number,
  top: number,
  w: number,
  h: number,
  canvasH: number,
  label: string,
  bottomText: string,
  bottomColor: string,
): void {
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '700 8.5px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + w * 0.5, 10);

  roundRectPath(ctx, x, top, w, h, 3);
  ctx.fillStyle = 'rgba(6, 10, 18, 0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = bottomColor;
  ctx.font = '600 9px ui-monospace, monospace';
  ctx.fillText(bottomText, x + w * 0.5, canvasH - 11);
}

function drawPointerBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  cy: number,
  w: number,
  h: number,
  pointDir: 'left' | 'right',
  text: string,
  accentColor = '#f8fafc',
): void {
  const halfH = h * 0.5;
  const tip = 6;
  ctx.beginPath();
  if (pointDir === 'right') {
    ctx.moveTo(x, cy - halfH);
    ctx.lineTo(x + w - tip, cy - halfH);
    ctx.lineTo(x + w, cy);
    ctx.lineTo(x + w - tip, cy + halfH);
    ctx.lineTo(x, cy + halfH);
  } else {
    ctx.moveTo(x + tip, cy - halfH);
    ctx.lineTo(x + w, cy - halfH);
    ctx.lineTo(x + w, cy + halfH);
    ctx.lineTo(x + tip, cy + halfH);
    ctx.lineTo(x, cy);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(7, 11, 18, 0.94)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(203, 213, 225, 0.65)';
  ctx.lineWidth = 1.1;
  ctx.stroke();

  ctx.fillStyle = accentColor;
  ctx.font = '700 13px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textX = pointDir === 'right' ? x + (w - tip) * 0.5 + 1 : x + tip + (w - tip) * 0.5 - 1;
  ctx.fillText(text, textX, cy + 0.5);
}

interface MsfsGaugeController {
  update(
    state: FlightState,
    waypoint: CompassWaypoint,
    ils: IlsGuidance,
    bestScore: number | null,
    refuelMode?: RefuelMode,
    compassJitterDeg?: number,
  ): void;
}

function drawScrollingTape(
  ctx: CanvasRenderingContext2D,
  title: string,
  x: number,
  w: number,
  tapeTop: number,
  tapeH: number,
  value: number,
  major: number,
  minor: number,
  pxPerUnit: number,
  align: 'left' | 'right',
  clampMinZero: boolean,
  tickFontPx: number,
  onClipped?: (tapeCy: number) => void,
): void {
  const tapeCy = tapeTop + tapeH * 0.5;
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '700 9px ui-monospace, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, x + 2, 10);

  ctx.save();
  roundRectPath(ctx, x, tapeTop, w, tapeH, 4);
  ctx.fillStyle = 'rgba(6, 10, 18, 0.62)';
  ctx.fill();
  ctx.clip();

  onClipped?.(tapeCy);

  const minVal = Math.floor((value - tapeH / (2 * pxPerUnit)) / minor) * minor;
  const startVal = clampMinZero ? Math.max(0, minVal) : minVal;
  const maxVal = Math.ceil((value + tapeH / (2 * pxPerUnit)) / minor) * minor;
  const rightAligned = align === 'right';
  const yMin = tapeTop - 6;
  const yMax = tapeTop + tapeH + 6;

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let v = startVal; v <= maxVal; v += minor) {
    if (v % major === 0) continue;
    const y = tapeCy - (v - value) * pxPerUnit;
    if (y < yMin || y > yMax) continue;
    if (rightAligned) {
      ctx.moveTo(x + w - 7, y);
      ctx.lineTo(x + w - 4, y);
    } else {
      ctx.moveTo(x + 2, y);
      ctx.lineTo(x + 6, y);
    }
  }
  ctx.stroke();

  ctx.strokeStyle = 'rgba(241, 245, 249, 0.85)';
  ctx.lineWidth = 1.3;
  ctx.fillStyle = '#e2e8f0';
  ctx.font = `600 ${tickFontPx}px ui-monospace, monospace`;
  ctx.textAlign = align;
  ctx.beginPath();
  for (let v = startVal; v <= maxVal; v += minor) {
    if (v % major !== 0) continue;
    const y = tapeCy - (v - value) * pxPerUnit;
    if (y < yMin || y > yMax) continue;
    if (rightAligned) {
      ctx.moveTo(x + w - 12, y);
      ctx.lineTo(x + w - 4, y);
      ctx.fillText(String(v), x + w - 15, y);
    } else {
      ctx.moveTo(x + 2, y);
      ctx.lineTo(x + 11, y);
      ctx.fillText(String(v), x + 14, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

export function createMsfsGauges(
  compassCanvas: HTMLCanvasElement,
  leftCanvas: HTMLCanvasElement,
  rightCanvas: HTMLCanvasElement,
): MsfsGaugeController {
  let compassBg: CanvasGradient | null = null;
  let lastCompassSig = '';
  let lastLeftSig = '';
  let lastRightSig = '';

  function drawCompass(state: FlightState, waypoint: CompassWaypoint, compassJitterDeg: number, dprKey: number): void {
    const rawHdg = Number.isFinite(state.headingDeg) ? state.headingDeg : 0;
    const rawJitter = Number.isFinite(compassJitterDeg) ? compassJitterDeg : 0;
    const hdgDeg = normalizeDeg(rawHdg + rawJitter);
    const brg = Number.isFinite(waypoint.bearingDeg) ? waypoint.bearingDeg : 0;
    const distNm = Number.isFinite(waypoint.distNm) ? waypoint.distNm : 0;
    const isJet = isJetClass(state.aircraftId);
    const glitching = Math.abs(rawJitter) > 1;
    const sig = `${dprKey}|${Math.round(hdgDeg * 5)}|${Math.round(brg * 2)}|${Math.round(distNm * 10)}|${waypoint.label}|${isJet ? 1 : 0}|${glitching ? 1 : 0}`;
    if (sig === lastCompassSig) return;
    lastCompassSig = sig;

    const size = 148;
    const ctx = ensureCanvasSize(compassCanvas, size, size);
    if (!ctx) return;

    const cx = size * 0.5;
    const cy = size * 0.5 + 8;
    const r = 56;

    if (!compassBg) {
      compassBg = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r + 6);
      compassBg.addColorStop(0, 'rgba(15, 23, 42, 0.34)');
      compassBg.addColorStop(0.75, 'rgba(15, 23, 42, 0.56)');
      compassBg.addColorStop(1, 'rgba(15, 23, 42, 0.72)');
    }
    ctx.beginPath();
    ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
    ctx.fillStyle = compassBg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Batch 60 minor ticks into 1 stroke and 12 major ticks into 1 stroke
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.5)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    for (let deg = 0; deg < 360; deg += 5) {
      if (deg % 30 === 0) continue;
      const a = (deg - hdgDeg) * DEG2RAD;
      const sinA = Math.sin(a);
      const cosA = Math.cos(a);
      const inner = deg % 10 === 0 ? r - 5 : r - 3;
      ctx.moveTo(cx + sinA * inner, cy - cosA * inner);
      ctx.lineTo(cx + sinA * r, cy - cosA * r);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(248, 250, 252, 0.92)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let deg = 0; deg < 360; deg += 30) {
      const a = (deg - hdgDeg) * DEG2RAD;
      const sinA = Math.sin(a);
      const cosA = Math.cos(a);
      ctx.moveTo(cx + sinA * (r - 8), cy - cosA * (r - 8));
      ctx.lineTo(cx + sinA * r, cy - cosA * r);
    }
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lr = r - 17;
    for (let deg = 0; deg < 360; deg += 30) {
      const lbl = COMPASS_LABELS.get(deg);
      if (!lbl) continue;
      const a = (deg - hdgDeg) * DEG2RAD;
      ctx.save();
      ctx.translate(cx + Math.sin(a) * lr, cy - Math.cos(a) * lr);
      ctx.rotate(a);
      ctx.font = deg % 90 === 0 ? '700 10.5px ui-monospace, monospace' : '600 9.5px ui-monospace, monospace';
      ctx.fillStyle = deg === 0 ? '#67e8f9' : '#f8fafc';
      ctx.fillText(lbl, 0, 0);
      ctx.restore();
    }

    const wpAngle = (brg - hdgDeg) * DEG2RAD;
    const bx = cx + Math.sin(wpAngle) * (r + 1);
    const by = cy - Math.cos(wpAngle) * (r + 1);
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(wpAngle);
    ctx.beginPath();
    ctx.moveTo(0, 3);
    ctx.lineTo(-4.5, -5.5);
    ctx.lineTo(4.5, -5.5);
    ctx.closePath();
    ctx.fillStyle = '#e879f9';
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(wpAngle);
    ctx.strokeStyle = 'rgba(232, 121, 249, 0.55)';
    ctx.lineWidth = 1.3;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, -(r - 24));
    ctx.lineTo(0, r - 24);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    drawOwnAircraftSymbol(ctx, cx, cy, 0, isJet, false);

    ctx.beginPath();
    ctx.moveTo(cx, cy - r + 2);
    ctx.lineTo(cx - 4.5, cy - r - 5);
    ctx.lineTo(cx + 4.5, cy - r - 5);
    ctx.closePath();
    ctx.fillStyle = '#f8fafc';
    ctx.fill();

    roundRectPath(ctx, cx - 23, 2, 46, 18, 4);
    ctx.fillStyle = 'rgba(9, 13, 22, 0.9)';
    ctx.fill();
    ctx.strokeStyle = glitching ? 'rgba(251, 191, 36, 0.85)' : 'rgba(203, 213, 225, 0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = glitching ? '#fbbf24' : '#f8fafc';
    ctx.font = '700 12px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${formatHeadingDeg(hdgDeg)}°`, cx, 11.5);

    ctx.font = '700 9px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('HDG', 4, 11);
    ctx.fillStyle = '#67e8f9';
    ctx.fillText(formatHeadingDeg(hdgDeg), 24, 11);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#e879f9';
    ctx.fillText(formatHeadingDeg(brg), size - 4, 11);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('BRG', size - 25, 11);

    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(11, 18, 28, 0.78)';
    roundRectPath(ctx, cx - 44, size - 15, 88, 14, 4);
    ctx.fill();
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '700 8.5px ui-monospace, monospace';
    ctx.fillText(`${waypoint.label} · ${distNm.toFixed(1)}NM`, cx, size - 7.5, 84);
  }

  function drawLeftCluster(state: FlightState, refuelMode: RefuelMode, dprKey: number): void {
    const ias = Number.isFinite(state.airspeedKnots) ? Math.max(0, state.airspeedKnots) : 0;
    const gs = Number.isFinite(state.groundspeedKnots) ? Math.max(0, state.groundspeedKnots) : 0;
    const mach = Number.isFinite(state.mach) ? state.mach : 0;
    const gForce = Number.isFinite(state.gForce) ? state.gForce : 1;
    const fuelOut = state.fuel <= 0;
    const thrFrac = fuelOut ? 0 : clampFinite(state.throttle, 0, 1, 0);
    const aoaDeg = Number.isFinite(state.aoaDeg) ? state.aoaDeg : 0;
    const fuelFrac = clampFinite(state.fuel, 0, 1, 0);
    const sig = `${dprKey}|${state.aircraftId}|${Math.round(ias * 2)}|${Math.round(gs)}|${Math.round(mach * 100)}|${Math.round(gForce * 10)}|${Math.round(thrFrac * 200)}|${state.afterburner ? 1 : 0}|${Math.round(aoaDeg * 2)}|${state.stalling ? 1 : 0}|${Math.round(fuelFrac * 200)}|${refuelMode}`;
    if (sig === lastLeftSig) return;
    lastLeftSig = sig;

    const w = 276;
    const h = 136;
    const ctx = ensureCanvasSize(leftCanvas, w, h);
    if (!ctx) return;

    const acDef = getAircraftDef(state.aircraftId);
    const isJet = isJetClass(state.aircraftId);
    drawPanelBackdrop(ctx, w, h);

    const spdX = 8;
    const spdW = 84;
    const tapeTop = 20;
    const tapeH = 92;
    const tapeCy = tapeTop + tapeH * 0.5;
    const { major, minor, pxPerKt } = getAirspeedTapeStep(isJet);

    drawScrollingTape(
      ctx,
      'AIRSPEED',
      spdX,
      spdW,
      tapeTop,
      tapeH,
      ias,
      major,
      minor,
      pxPerKt,
      'right',
      true,
      10.5,
      (cy) => {
        const bands = isJet ? JET_SPEED_BANDS : PROP_SPEED_BANDS;
        for (const b of bands) {
          const yTop = cy - (b.maxKt - ias) * pxPerKt;
          const yBot = cy - (b.minKt - ias) * pxPerKt;
          if (yBot < tapeTop || yTop > tapeTop + tapeH) continue;
          ctx.fillStyle = b.color;
          ctx.fillRect(spdX + spdW - 4, yTop, 4, yBot - yTop);
        }
      },
    );

    drawPointerBox(ctx, spdX + 4, tapeCy, 56, 22, 'right', String(Math.round(ias)));

    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 9px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(isJet ? `M ${mach.toFixed(2)} · ${gForce.toFixed(1)}G` : `GS ${Math.round(gs)} KT`, spdX + 2, h - 11);

    const engCx = 140;
    const engCy = 70;
    const engR = 26;
    const startA = Math.PI * 0.72;
    const endA = Math.PI * 2.18;
    const spanA = endA - startA;

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('ENGINE', engCx, 10);

    ctx.beginPath();
    ctx.arc(engCx, engCy, engR, startA, endA);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.stroke();

    if (isJet) {
      const abStart = startA + spanA * acDef.afterburnerThreshold;
      ctx.beginPath();
      ctx.arc(engCx, engCy, engR + 5, abStart, endA);
      ctx.strokeStyle = 'rgba(249, 115, 22, 0.75)';
      ctx.lineWidth = 2;
      ctx.lineCap = 'butt';
      ctx.stroke();
    }

    if (thrFrac > 0.005) {
      ctx.beginPath();
      ctx.arc(engCx, engCy, engR, startA, startA + spanA * thrFrac);
      ctx.strokeStyle = state.afterburner ? '#f97316' : '#4ade80';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    ctx.lineCap = 'butt';

    const needleA = startA + spanA * thrFrac;
    ctx.beginPath();
    ctx.moveTo(engCx, engCy);
    ctx.lineTo(engCx + Math.cos(needleA) * (engR + 3), engCy + Math.sin(needleA) * (engR + 3));
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = fuelOut ? '#ef4444' : state.afterburner ? '#fbbf24' : '#f8fafc';
    ctx.font = '700 12.5px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(thrFrac * 100)}%`, engCx, engCy + 19);
    ctx.fillStyle = fuelOut ? '#ef4444' : state.afterburner ? '#f97316' : '#94a3b8';
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.fillText(fuelOut ? 'NO FUEL' : state.afterburner ? 'AFTERBURNER' : isJet ? 'MIL' : 'THR', engCx, h - 11);

    const aoaX = 192;
    const aoaTop = 24;
    const aoaH = 82;
    const aoaMaxDeg = Math.max(12, acDef.stallAoaRad * RAD2DEG);
    const aoaFrac = clamp(aoaDeg / aoaMaxDeg, 0, 1);

    drawVerticalBarFrame(
      ctx,
      aoaX,
      aoaTop,
      12,
      aoaH,
      h,
      'AOA',
      `${Math.round(aoaDeg)}°`,
      state.stalling ? '#f87171' : '#94a3b8',
    );

    ctx.fillStyle = 'rgba(239, 68, 68, 0.45)';
    ctx.fillRect(aoaX + 2, aoaTop + 2, 8, aoaH * 0.25);
    ctx.fillStyle = 'rgba(251, 191, 36, 0.35)';
    ctx.fillRect(aoaX + 2, aoaTop + 2 + aoaH * 0.25, 8, aoaH * 0.2);

    const dotY = aoaTop + aoaH - 4 - aoaFrac * (aoaH - 8);
    ctx.beginPath();
    ctx.arc(aoaX + 6, dotY, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = state.stalling ? '#ef4444' : aoaFrac > 0.65 ? '#fbbf24' : '#38bdf8';
    ctx.fill();
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1;
    ctx.stroke();

    const fuelX = 234;
    const fuelW = 16;
    const fuelColor = getFuelColor(fuelFrac, refuelMode !== 'none');

    drawVerticalBarFrame(ctx, fuelX, aoaTop, fuelW, aoaH, h, 'FUEL', `${Math.round(fuelFrac * 100)}%`, fuelColor);

    const innerH = aoaH - 4;
    ctx.fillStyle = 'rgba(239, 68, 68, 0.28)';
    ctx.fillRect(fuelX + 2, aoaTop + 2 + innerH * 0.8, fuelW - 4, innerH * 0.2);

    const fillH = fuelFrac * innerH;
    if (fillH > 0.5) {
      ctx.fillStyle = fuelColor;
      ctx.fillRect(fuelX + 2, aoaTop + 2 + innerH - fillH, fuelW - 4, fillH);
    }

    ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const frac of FUEL_TICK_FRACS) {
      const ty = aoaTop + 2 + innerH * (1 - frac);
      ctx.moveTo(fuelX + 2, ty);
      ctx.lineTo(fuelX + fuelW - 2, ty);
    }
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 7.5px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillText('F', fuelX + fuelW + 4, aoaTop + 5);
    ctx.fillText('E', fuelX + fuelW + 4, aoaTop + aoaH - 4);
  }

  function drawRightCluster(state: FlightState, ils: IlsGuidance, bestScore: number | null, dprKey: number): void {
    const nozRaw = state.nozzleDeg !== undefined && Number.isFinite(state.nozzleDeg) ? state.nozzleDeg : 0;
    const nozDeg = Math.round(nozRaw);
    const flaps = clampFinite(state.flaps, 0, 1, 0);
    const trim = clampFinite(state.trim, -1, 1, 0);
    const altFt = Number.isFinite(state.altitudeFeet) ? state.altitudeFeet : 0;
    const aglFt = Number.isFinite(state.aglFeet) ? state.aglFeet : 0;
    const vsiFpm = Number.isFinite(state.vsiFpm) ? state.vsiFpm : 0;
    const sig = `${dprKey}|${state.aircraftId}|${nozDeg}|${Math.round(flaps * 50)}|${Math.round(trim * 100)}|${Math.round(altFt)}|${Math.round(aglFt)}|${Math.round(vsiFpm / 5)}|${bestScore ?? -1}|${ils.visible && ils.showGlideslope ? Math.round(ils.gsPx * 2) : 'n'}`;
    if (sig === lastRightSig) return;
    lastRightSig = sig;

    const w = 252;
    const h = 136;
    const ctx = ensureCanvasSize(rightCanvas, w, h);
    if (!ctx) return;

    const isJet = isJetClass(state.aircraftId);
    const acDef = getAircraftDef(state.aircraftId);
    drawPanelBackdrop(ctx, w, h);

    const flpX = 18;
    const barTop = 24;
    const barH = 82;
    const hasNoz = acDef.vtolMaxNozzleDeg > 0;
    const barActive = hasNoz ? nozDeg > 15 : flaps > 0.5;
    const barColor = hasNoz ? (barActive ? '#67e8f9' : '#4ade80') : barActive ? '#fbbf24' : '#4ade80';
    drawVerticalBarFrame(
      ctx,
      flpX,
      barTop,
      10,
      barH,
      h,
      hasNoz ? 'NOZ' : 'FLAPS',
      hasNoz ? `${nozDeg}°` : `${Math.round(flaps * 30)}°`,
      barActive ? (hasNoz ? '#67e8f9' : '#fbbf24') : '#94a3b8',
    );
    const barFrac = clampFinite(hasNoz ? nozRaw / acDef.vtolMaxNozzleDeg : flaps, 0, 1, 0);
    ctx.fillStyle = barColor;
    ctx.fillRect(flpX - 2, barTop + 5 + barFrac * (barH - 10) - 2, 14, 4);

    const trmX = 58;
    drawVerticalBarFrame(ctx, trmX, barTop, 10, barH, h, 'TRIM', `${Math.round(trim * 100)}%`, '#94a3b8');

    const trmMidY = barTop + barH * 0.5;
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.45)';
    ctx.beginPath();
    ctx.moveTo(trmX - 3, trmMidY);
    ctx.lineTo(trmX + 13, trmMidY);
    ctx.stroke();

    const trmY = trmMidY + trim * (barH * 0.5 - 5);
    ctx.fillStyle = '#4ade80';
    ctx.fillRect(trmX - 2, trmY - 2, 14, 4);

    const altX = 86;
    const altW = 96;
    const tapeTop = 20;
    const tapeH = 92;
    const tapeCy = tapeTop + tapeH * 0.5;
    const { major, minor, pxPerFt } = getAltitudeTapeStep(isJet, altFt);

    drawScrollingTape(ctx, 'ALTITUDE', altX, altW, tapeTop, tapeH, altFt, major, minor, pxPerFt, 'left', false, 10);

    drawPointerBox(ctx, altX + 28, tapeCy, 66, 22, 'left', String(Math.round(altFt)), '#67e8f9');
    if (ils.visible && ils.showGlideslope) {
      const gsY = clamp(tapeCy + (ils.gsPx / 38) * (tapeH * 0.42), tapeTop + 4, tapeTop + tapeH - 4);
      drawDiamondPin(ctx, altX + altW - 5, gsY, 3.0, '#4ade80');
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 9px ui-monospace, monospace';
    ctx.textAlign = 'left';
    const bestSuffix = bestScore !== null ? ` · B:${bestScore}` : '';
    ctx.fillText(`${Math.round(aglFt)} AGL${bestSuffix}`, altX + 2, h - 11);

    const vsX = 196;
    const vsW = 46;
    const vsScaleMax = isJet ? 6000 : 2000;
    const vsNorm = clamp(vsiFpm / vsScaleMax, -1, 1);
    const vsMidY = tapeTop + tapeH * 0.5;

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('VS', vsX + vsW * 0.5, 10);

    roundRectPath(ctx, vsX, tapeTop, vsW, tapeH, 4);
    ctx.fillStyle = 'rgba(6, 10, 18, 0.62)';
    ctx.fill();

    ctx.font = '600 8.5px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.fillStyle = '#94a3b8';
    ctx.beginPath();
    for (const frac of VSI_TICK_FRACS) {
      const ty = vsMidY - frac * (tapeH * 0.42);
      if (frac !== 0) {
        ctx.moveTo(vsX + 4, ty);
        ctx.lineTo(vsX + 10, ty);
      }
      const labelNum = isJet ? Math.round(frac * 6) : Math.round(frac * 20);
      ctx.fillText(String(Math.abs(labelNum)), vsX + 12, ty);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.7)';
    ctx.beginPath();
    ctx.moveTo(vsX + 4, vsMidY);
    ctx.lineTo(vsX + 10, vsMidY);
    ctx.stroke();

    const vsBarH = vsNorm * (tapeH * 0.42);
    ctx.fillStyle = vsNorm >= 0 ? '#4ade80' : '#fbbf24';
    if (vsBarH >= 0) {
      ctx.fillRect(vsX + vsW - 9, vsMidY - vsBarH, 5, vsBarH);
    } else {
      ctx.fillRect(vsX + vsW - 9, vsMidY, 5, -vsBarH);
    }
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(vsX + vsW - 12, vsMidY - vsBarH - 1.5, 10, 3);

    const vsRound = Math.round(vsiFpm / 10) * 10;
    ctx.fillStyle = vsRound >= 0 ? '#4ade80' : '#fbbf24';
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${vsRound >= 0 ? '+' : ''}${vsRound}`, vsX + vsW * 0.5, h - 11);
  }

  return {
    update(
      state: FlightState,
      waypoint: CompassWaypoint,
      ils: IlsGuidance,
      bestScore: number | null,
      refuelMode: RefuelMode = 'none',
      compassJitterDeg = 0,
    ): void {
      const dprKey = Math.round(getClampedDpr(2) * 100);
      drawCompass(state, waypoint, compassJitterDeg, dprKey);
      drawLeftCluster(state, refuelMode, dprKey);
      drawRightCluster(state, ils, bestScore, dprKey);
    },
  };
}
