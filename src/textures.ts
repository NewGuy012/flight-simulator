import * as THREE from 'three';
import { clamp, createRng } from './math';

export interface ProceduralTextures {
  runwayAlbedo: THREE.CanvasTexture;
  runwayNormal: THREE.CanvasTexture;
  runwayRoughness: THREE.CanvasTexture;
  runwaySkid: THREE.CanvasTexture;
  terrainDetail: THREE.CanvasTexture;
  aircraftPanelAlbedo: THREE.CanvasTexture;
  aircraftPanelNormal: THREE.CanvasTexture;
  aircraftPanelRoughness: THREE.CanvasTexture;
  stealthPanelAlbedo: THREE.CanvasTexture;
  stealthPanelNormal: THREE.CanvasTexture;
  stealthPanelRoughness: THREE.CanvasTexture;
  jetInsignia: THREE.CanvasTexture;
  cloudPuff: THREE.CanvasTexture;
  smokePuff: THREE.CanvasTexture;
  glowHalo: THREE.CanvasTexture;
  targetDeck: THREE.CanvasTexture;
  carrierDeck: THREE.CanvasTexture;
  carrierIsland71: THREE.CanvasTexture;
  corrugatedBump: THREE.CanvasTexture;
  getRunwayNumberTexture(label: string): THREE.CanvasTexture;
  dispose(): void;
}

function makeCanvas(
  width: number,
  height: number,
): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to create 2D canvas context');
  return { canvas, ctx };
}

function configureTexture(
  canvas: HTMLCanvasElement,
  repeat: boolean,
  srgb: boolean,
  anisotropy: number,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  if (srgb) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.anisotropy = anisotropy;
  return tex;
}

function fillSolidImage(data: Uint8ClampedArray, r: number, g: number, b: number): void {
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
}

function fillRectPixels(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x: number,
  y: number,
  rw: number,
  rh: number,
  r: number,
  g: number,
  b: number,
): void {
  const x0 = Math.max(0, x | 0);
  const y0 = Math.max(0, y | 0);
  const x1 = Math.min(w, Math.ceil(x + rw));
  const y1 = Math.min(h, Math.ceil(y + rh));
  for (let py = y0; py < y1; py++) {
    let off = (py * w + x0) * 4;
    for (let px = x0; px < x1; px++) {
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      off += 4;
    }
  }
}

function blendRectPixels(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x: number,
  y: number,
  rw: number,
  rh: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
  wrap = false,
): void {
  const invA = 1 - alpha;
  const x0 = x | 0;
  const y0 = y | 0;
  const x1 = Math.ceil(x + rw);
  const y1 = Math.ceil(y + rh);
  for (let py = y0; py < y1; py++) {
    const sy = wrap ? ((py % h) + h) % h : py;
    if (!wrap && (sy < 0 || sy >= h)) continue;
    const rowOff = sy * w;
    for (let px = x0; px < x1; px++) {
      const sx = wrap ? ((px % w) + w) % w : px;
      if (!wrap && (sx < 0 || sx >= w)) continue;
      const off = (rowOff + sx) * 4;
      data[off] = (data[off] * invA + r * alpha + 0.5) | 0;
      data[off + 1] = (data[off + 1] * invA + g * alpha + 0.5) | 0;
      data[off + 2] = (data[off + 2] * invA + b * alpha + 0.5) | 0;
    }
  }
}

/** Sets RGB of fully transparent pixels to foreground tint to prevent bilinear dark fringes. */
function bleedTransparentRgb(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
): void {
  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
  ctx.putImageData(img, 0, 0);
}

function createRunwayTextures(anisotropy: number): {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
  skid: THREE.CanvasTexture;
} {
  const size = 512;
  const { canvas: albedoC, ctx: albedoCtx } = makeCanvas(size, size);
  const { ctx: bumpCtx } = makeCanvas(size, size);
  const { canvas: roughC, ctx: roughCtx } = makeCanvas(size, size);
  const rand = createRng(9012);

  const albedoImg = albedoCtx.createImageData(size, size);
  const bumpImg = bumpCtx.createImageData(size, size);
  const roughImg = roughCtx.createImageData(size, size);
  // Sun-bleached weathered charcoal asphalt (reads realistically under AgX instead of crushing black)
  fillSolidImage(albedoImg.data, 68, 73, 81);
  fillSolidImage(bumpImg.data, 128, 128, 128);
  fillSolidImage(roughImg.data, 222, 222, 222);

  // Subtle broad pavement patchiness from repaving & moisture aging
  for (let i = 0; i < 64; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const rw = 24 + rand() * 88;
    const rh = 36 + rand() * 140;
    const dv = (56 + rand() * 30) | 0;
    const dr = (196 + rand() * 44) | 0;
    blendRectPixels(albedoImg.data, size, size, x, y, rw, rh, dv, dv + 3, dv + 7, 0.22, true);
    blendRectPixels(roughImg.data, size, size, x, y, rw, rh, dr, dr, dr, 0.24, true);
  }

  // Mineral aggregate speckle & tar surface variation via direct pixel writes
  for (let i = 0; i < 20000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1 + rand() * 2.2;
    const v = (52 + rand() * 42) | 0;
    fillRectPixels(albedoImg.data, size, size, x, y, w, w, v, v + 2, v + 5);

    const b = (102 + rand() * 58) | 0;
    fillRectPixels(bumpImg.data, size, size, x, y, w, w, b, b, b);
    const rv = (205 + rand() * 44) | 0;
    fillRectPixels(roughImg.data, size, size, x, y, w, w, rv, rv, rv);
  }
  albedoCtx.putImageData(albedoImg, 0, 0);
  bumpCtx.putImageData(bumpImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  // Sun-faded longitudinal wheel paths & slightly darker oil-track centerline
  const trackGrad = albedoCtx.createLinearGradient(0, 0, size, 0);
  trackGrad.addColorStop(0, 'rgba(38,42,49,0.22)');
  trackGrad.addColorStop(0.26, 'rgba(104,110,120,0.14)');
  trackGrad.addColorStop(0.5, 'rgba(30,34,40,0.26)');
  trackGrad.addColorStop(0.74, 'rgba(104,110,120,0.14)');
  trackGrad.addColorStop(1, 'rgba(38,42,49,0.22)');
  albedoCtx.fillStyle = trackGrad;
  albedoCtx.fillRect(0, 0, size, size);

  const roughTrackGrad = roughCtx.createLinearGradient(0, 0, size, 0);
  roughTrackGrad.addColorStop(0, 'rgba(235,235,235,0.2)');
  roughTrackGrad.addColorStop(0.26, 'rgba(150,150,150,0.28)');
  roughTrackGrad.addColorStop(0.5, 'rgba(156,156,156,0.32)');
  roughTrackGrad.addColorStop(0.74, 'rgba(150,150,150,0.28)');
  roughTrackGrad.addColorStop(1, 'rgba(235,235,235,0.2)');
  roughCtx.fillStyle = roughTrackGrad;
  roughCtx.fillRect(0, 0, size, size);

  // Transverse expansion seams & subtle longitudinal tarred cracks
  for (let y = 32; y < size; y += 128) {
    albedoCtx.fillStyle = 'rgba(26, 29, 35, 0.36)';
    albedoCtx.fillRect(0, y, size, 2.2);
    bumpCtx.fillStyle = 'rgb(54, 54, 54)';
    bumpCtx.fillRect(0, y, size, 2.2);
    roughCtx.fillStyle = 'rgb(140, 140, 140)';
    roughCtx.fillRect(0, y, size, 3);
  }
  for (let c = 0; c < 10; c++) {
    let cx = 24 + rand() * (size - 48);
    albedoCtx.strokeStyle = 'rgba(24, 27, 32, 0.42)';
    albedoCtx.lineWidth = 1.6;
    bumpCtx.strokeStyle = 'rgb(64, 64, 64)';
    bumpCtx.lineWidth = 1.8;
    roughCtx.strokeStyle = 'rgb(142, 142, 142)';
    roughCtx.lineWidth = 2.6;
    albedoCtx.beginPath();
    bumpCtx.beginPath();
    roughCtx.beginPath();
    albedoCtx.moveTo(cx, 0);
    bumpCtx.moveTo(cx, 0);
    roughCtx.moveTo(cx, 0);
    for (let y = 32; y <= size; y += 32) {
      cx = clamp(cx + (rand() - 0.5) * 14, 20, size - 20);
      albedoCtx.lineTo(cx, y);
      bumpCtx.lineTo(cx, y);
      roughCtx.lineTo(cx, y);
    }
    albedoCtx.stroke();
    bumpCtx.stroke();
    roughCtx.stroke();
  }

  // Weathered white shoulder border strips
  albedoCtx.fillStyle = 'rgba(214, 220, 228, 0.68)';
  albedoCtx.fillRect(10, 0, 8, size);
  albedoCtx.fillRect(size - 18, 0, 8, size);

  // Tapered touchdown rubber skid overlay
  const { canvas: skidC, ctx: skidCtx } = makeCanvas(256, 256);
  for (let i = 0; i < 56; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const x = 128 + side * (12 + rand() * 38);
    const y = 12 + rand() * 96;
    const len = 58 + rand() * 124;
    const w = 1.8 + rand() * 3.8;
    const grad = skidCtx.createLinearGradient(0, y, 0, y + len);
    const alpha = 0.08 + rand() * 0.18;
    grad.addColorStop(0, 'rgba(18, 20, 24, 0)');
    grad.addColorStop(0.16, `rgba(18, 20, 24, ${alpha})`);
    grad.addColorStop(0.78, `rgba(22, 24, 28, ${alpha * 0.6})`);
    grad.addColorStop(1, 'rgba(22, 24, 28, 0)');
    skidCtx.fillStyle = grad;
    skidCtx.fillRect(x, y, w, len);
  }

  return {
    albedo: configureTexture(albedoC, true, true, anisotropy),
    normal: configureTexture(heightCanvasToNormalCanvas(bumpCtx, size, 1.9), true, false, anisotropy),
    roughness: configureTexture(roughC, true, false, anisotropy),
    skid: configureTexture(skidC, false, true, anisotropy),
  };
}

/** Converts a grayscale height canvas into a tileable tangent-space normal map. */
function heightCanvasToNormalCanvas(
  srcCtx: CanvasRenderingContext2D,
  size: number,
  strength: number,
): HTMLCanvasElement {
  const src = srcCtx.getImageData(0, 0, size, size).data;
  const { canvas: normC, ctx: normCtx } = makeCanvas(size, size);
  const out = normCtx.createImageData(size, size);
  const d = out.data;
  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = ((y - 1) & mask) * size;
    const y0 = y * size;
    const yp = ((y + 1) & mask) * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const dx = (src[(y0 + xp) * 4] - src[(y0 + xm) * 4]) * (strength / 255);
      const dy = (src[(yp + x) * 4] - src[(ym + x) * 4]) * (strength / 255);
      const invLen = 1 / Math.hypot(dx, dy, 1);
      const o = (y0 + x) * 4;
      d[o] = clamp(Math.round((-dx * invLen * 0.5 + 0.5) * 255), 0, 255);
      d[o + 1] = clamp(Math.round((dy * invLen * 0.5 + 0.5) * 255), 0, 255);
      d[o + 2] = clamp(Math.round((invLen * 0.5 + 0.5) * 255), 0, 255);
      d[o + 3] = 255;
    }
  }
  normCtx.putImageData(out, 0, 0);
  return normC;
}

function createAircraftPanelMaps(anisotropy: number): {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const size = 512;
  const { canvas: albedoC, ctx: albedoCtx } = makeCanvas(size, size);
  const { ctx: bumpCtx } = makeCanvas(size, size);
  const { canvas: roughC, ctx: roughCtx } = makeCanvas(size, size);
  const rand = createRng(4421);

  bumpCtx.fillStyle = '#888888';
  bumpCtx.fillRect(0, 0, size, size);

  // Neutral-white-centered albedo weathering + per-panel sheen variation & airflow oil streaks
  const albedoImg = albedoCtx.createImageData(size, size);
  const roughImg = roughCtx.createImageData(size, size);
  fillSolidImage(albedoImg.data, 246, 246, 247);
  fillSolidImage(roughImg.data, 122, 122, 122);
  const step = 128;
  for (let py = 0; py < size; py += step) {
    for (let px = 0; px < size; px += step) {
      const panelTone = (108 + rand() * 32) | 0;
      const albTone = (232 + rand() * 21) | 0;
      fillRectPixels(roughImg.data, size, size, px, py, step, step, panelTone, panelTone, panelTone);
      fillRectPixels(albedoImg.data, size, size, px, py, step, step, albTone, albTone, albTone + 2);
    }
  }
  for (let i = 0; i < 3200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 14 + rand() * 48;
    const v = (106 + rand() * 36) | 0;
    const av = (228 + rand() * 24) | 0;
    blendRectPixels(roughImg.data, size, size, x, y, len, 1.5, v, v, v, 0.35, true);
    blendRectPixels(albedoImg.data, size, size, x, y, len, 1.5, av, av, av, 0.16, true);
  }
  for (let i = 0; i < 90; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 2 + rand() * 5;
    const h = 24 + rand() * 64;
    blendRectPixels(roughImg.data, size, size, x, y, w, h, 168, 168, 168, 0.16, true);
    blendRectPixels(albedoImg.data, size, size, x, y, w, h, 198, 194, 186, 0.16, true);
  }
  albedoCtx.putImageData(albedoImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  // Beveled panel grid seams, secondary access hatches & crisp fastener rivet rows
  bumpCtx.strokeStyle = 'rgb(158, 158, 158)';
  bumpCtx.lineWidth = 4;
  albedoCtx.strokeStyle = 'rgba(130, 136, 146, 0.36)';
  albedoCtx.lineWidth = 3.2;
  for (let p = 0; p <= size; p += step) {
    bumpCtx.beginPath();
    bumpCtx.moveTo(p, 0);
    bumpCtx.lineTo(p, size);
    bumpCtx.moveTo(0, p);
    bumpCtx.lineTo(size, p);
    bumpCtx.stroke();

    albedoCtx.beginPath();
    albedoCtx.moveTo(p, 0);
    albedoCtx.lineTo(p, size);
    albedoCtx.moveTo(0, p);
    albedoCtx.lineTo(size, p);
    albedoCtx.stroke();
  }
  bumpCtx.strokeStyle = 'rgb(34, 34, 34)';
  bumpCtx.lineWidth = 2.4;
  roughCtx.strokeStyle = 'rgb(186, 186, 186)';
  roughCtx.lineWidth = 2.4;
  albedoCtx.strokeStyle = 'rgba(92, 98, 108, 0.42)';
  albedoCtx.lineWidth = 1.6;
  for (let p = 0; p <= size; p += step) {
    bumpCtx.beginPath();
    bumpCtx.moveTo(p, 0);
    bumpCtx.lineTo(p, size);
    bumpCtx.moveTo(0, p);
    bumpCtx.lineTo(size, p);
    bumpCtx.stroke();

    roughCtx.beginPath();
    roughCtx.moveTo(p, 0);
    roughCtx.lineTo(p, size);
    roughCtx.moveTo(0, p);
    roughCtx.lineTo(size, p);
    roughCtx.stroke();

    albedoCtx.beginPath();
    albedoCtx.moveTo(p, 0);
    albedoCtx.lineTo(p, size);
    albedoCtx.moveTo(0, p);
    albedoCtx.lineTo(size, p);
    albedoCtx.stroke();
  }

  bumpCtx.strokeStyle = 'rgb(56, 56, 56)';
  bumpCtx.lineWidth = 1.6;
  roughCtx.strokeStyle = 'rgb(164, 164, 164)';
  roughCtx.lineWidth = 2.0;
  albedoCtx.strokeStyle = 'rgba(116, 122, 132, 0.34)';
  albedoCtx.lineWidth = 1.4;
  for (let p = step / 2; p < size; p += step) {
    bumpCtx.strokeRect(p - 28, 28, 56, 44);
    bumpCtx.strokeRect(24, p - 20, 48, 40);
    roughCtx.strokeRect(p - 28, 28, 56, 44);
    roughCtx.strokeRect(24, p - 20, 48, 40);
    albedoCtx.strokeRect(p - 28, 28, 56, 44);
    albedoCtx.strokeRect(24, p - 20, 48, 40);
  }

  bumpCtx.fillStyle = 'rgb(206, 206, 206)';
  albedoCtx.fillStyle = 'rgba(105, 110, 120, 0.25)';
  for (let gx = 0; gx < size; gx += step) {
    for (let gy = 0; gy < size; gy += step) {
      for (let d = 10; d < step; d += 14) {
        bumpCtx.fillRect(gx + d, gy + 5, 2.2, 2.2);
        bumpCtx.fillRect(gx + 5, gy + d, 2.2, 2.2);
        albedoCtx.fillRect(gx + d, gy + 5, 1.8, 1.8);
        albedoCtx.fillRect(gx + 5, gy + d, 1.8, 1.8);
      }
    }
  }

  return {
    albedo: configureTexture(albedoC, true, true, anisotropy),
    normal: configureTexture(heightCanvasToNormalCanvas(bumpCtx, size, 2.4), true, false, anisotropy),
    roughness: configureTexture(roughC, true, false, anisotropy),
  };
}

function createStealthPanelMaps(anisotropy: number): {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const size = 512;
  const { canvas: albedoC, ctx: albedoCtx } = makeCanvas(size, size);
  const { ctx: bumpCtx } = makeCanvas(size, size);
  const { canvas: roughC, ctx: roughCtx } = makeCanvas(size, size);
  const rand = createRng(5535);

  // Satin Have Glass V radar-absorbent base + composite sheen patches
  bumpCtx.fillStyle = '#848484';
  bumpCtx.fillRect(0, 0, size, size);
  const albedoImg = albedoCtx.createImageData(size, size);
  const roughImg = roughCtx.createImageData(size, size);
  fillSolidImage(albedoImg.data, 240, 242, 246);
  fillSolidImage(roughImg.data, 102, 102, 102);
  for (let i = 0; i < 1600; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 10 + rand() * 32;
    const h = 8 + rand() * 22;
    const v = (88 + rand() * 30) | 0;
    const av = (224 + rand() * 24) | 0;
    blendRectPixels(roughImg.data, size, size, x, y, w, h, v, v, v, 0.42, true);
    blendRectPixels(albedoImg.data, size, size, x, y, w, h, av, av + 1, av + 3, 0.24, true);
  }
  albedoCtx.putImageData(albedoImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  const drawSawtoothSeam = (ctx: CanvasRenderingContext2D, yBase: number, stroke: string, lineW: number): void => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineW;
    ctx.beginPath();
    ctx.moveTo(0, yBase);
    for (let x = 0; x <= size; x += 64) {
      ctx.lineTo(x + 32, yBase - 20);
      ctx.lineTo(x + 64, yBase);
    }
    ctx.stroke();
  };

  for (const y of [88, 256, 424]) {
    drawSawtoothSeam(albedoCtx, y, 'rgba(255,255,255,0.42)', 10.0);
    drawSawtoothSeam(albedoCtx, y, 'rgba(135,144,158,0.42)', 2.0);
    drawSawtoothSeam(bumpCtx, y, 'rgb(162,162,162)', 6.5);
    drawSawtoothSeam(bumpCtx, y, 'rgb(38,38,38)', 2.4);
    drawSawtoothSeam(roughCtx, y, 'rgb(156,156,156)', 12.0);
  }

  roughCtx.strokeStyle = 'rgb(152,152,152)';
  roughCtx.lineWidth = 9.0;
  bumpCtx.strokeStyle = 'rgb(154,154,154)';
  bumpCtx.lineWidth = 5.0;
  albedoCtx.strokeStyle = 'rgba(255,255,255,0.34)';
  albedoCtx.lineWidth = 8.0;
  for (const x of [128, 384]) {
    bumpCtx.beginPath();
    bumpCtx.moveTo(x, 0);
    bumpCtx.lineTo(x, size);
    bumpCtx.stroke();
    roughCtx.beginPath();
    roughCtx.moveTo(x, 0);
    roughCtx.lineTo(x, size);
    roughCtx.stroke();
    albedoCtx.beginPath();
    albedoCtx.moveTo(x, 0);
    albedoCtx.lineTo(x, size);
    albedoCtx.stroke();
  }
  bumpCtx.strokeStyle = 'rgb(44,44,44)';
  bumpCtx.lineWidth = 2.0;
  albedoCtx.strokeStyle = 'rgba(130,138,150,0.4)';
  albedoCtx.lineWidth = 1.6;
  for (const x of [128, 384]) {
    bumpCtx.beginPath();
    bumpCtx.moveTo(x, 0);
    bumpCtx.lineTo(x, size);
    bumpCtx.stroke();
    albedoCtx.beginPath();
    albedoCtx.moveTo(x, 0);
    albedoCtx.lineTo(x, size);
    albedoCtx.stroke();
  }
  for (const [cx, cy] of [
    [64, 172],
    [320, 340],
    [192, 44],
    [448, 216],
  ] as const) {
    for (const [ctx, stroke, lw] of [
      [bumpCtx, 'rgb(46,46,46)', 2.2],
      [roughCtx, 'rgb(146,146,146)', 6.4],
      [albedoCtx, 'rgba(255,255,255,0.32)', 5.6],
      [albedoCtx, 'rgba(130,138,152,0.4)', 1.5],
    ] as const) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(cx, cy - 22);
      ctx.lineTo(cx + 30, cy);
      ctx.lineTo(cx, cy + 22);
      ctx.lineTo(cx - 30, cy);
      ctx.closePath();
      ctx.stroke();
    }
  }

  return {
    albedo: configureTexture(albedoC, true, true, anisotropy),
    normal: configureTexture(heightCanvasToNormalCanvas(bumpCtx, size, 2.2), true, false, anisotropy),
    roughness: configureTexture(roughC, true, false, anisotropy),
  };
}

function createJetInsigniaTexture(anisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const { canvas, ctx } = makeCanvas(w, h);

  const cx = w * 0.5;
  const cy = h * 0.5;
  const barW = 72;
  const barH = 26;

  // Low-vis tactical US star-and-bar national insignia
  ctx.fillStyle = 'rgba(203, 213, 225, 0.82)';
  ctx.strokeStyle = 'rgba(30, 41, 59, 0.72)';
  ctx.lineWidth = 4;

  for (const sx of [-1, 1] as const) {
    const bx = sx < 0 ? cx - 40 - barW : cx + 40;
    ctx.fillRect(bx, cy - barH * 0.5, barW, barH);
    ctx.strokeRect(bx, cy - barH * 0.5, barW, barH);
    ctx.fillStyle = 'rgba(51, 65, 85, 0.68)';
    ctx.fillRect(bx + 3, cy - 3.5, barW - 6, 7);
    ctx.fillStyle = 'rgba(203, 213, 225, 0.82)';
  }

  ctx.beginPath();
  ctx.arc(cx, cy, 40, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(30, 41, 59, 0.85)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(203, 213, 225, 0.85)';
  ctx.stroke();

  // 5-point star
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 33 : 13;
    const a = -Math.PI * 0.5 + (i * Math.PI) / 5;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(226, 232, 240, 0.9)';
  ctx.fill();

  return configureTexture(canvas, false, true, anisotropy);
}

function createTerrainDetailTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const rand = createRng(6241);

  ctx.fillStyle = '#edf0eb';
  ctx.fillRect(0, 0, size, size);

  const drawWrapped = (cx: number, cy: number, r: number, draw: (px: number, py: number) => void): void => {
    for (const ox of [-size, 0, size]) {
      if (cx + ox + r < 0 || cx + ox - r > size) continue;
      for (const oy of [-size, 0, size]) {
        if (cy + oy + r < 0 || cy + oy - r > size) continue;
        draw(cx + ox, cy + oy);
      }
    }
  };

  // Soft low-frequency mottled patches so tiled terrain never shows a repeating grid
  for (let i = 0; i < 95; i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const r = 16 + rand() * 30;
    const shade = Math.floor(214 + rand() * 41);
    const alpha = 0.08 + rand() * 0.09;
    drawWrapped(cx, cy, r, (px, py) => {
      const g = ctx.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, `rgba(${shade},${shade + 2},${shade - 2},${alpha})`);
      g.addColorStop(1, `rgba(${shade},${shade + 2},${shade - 2},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // Fine mineral & turf speckle for close-up ground speed cue (wrapped direct pixel blend)
  const detailImg = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < 3600; i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const w = 1.2 + rand() * 2.2;
    const v = (196 + rand() * 58) | 0;
    blendRectPixels(detailImg.data, size, size, cx, cy, w, w, v, v + 1, v - 2, 0.22, true);
  }
  ctx.putImageData(detailImg, 0, 0);

  const tex = configureTexture(canvas, true, true, anisotropy);
  tex.repeat.set(56, 56);
  return tex;
}

function createPuffTexture(size: number, lobes: number, seed: number, coreAlpha: number): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const rand = createRng(seed);
  const cx = size * 0.5;
  const cy = size * 0.5;

  // Overlapping soft radial lobes create irregular organic cloud/smoke silhouettes
  for (let i = 0; i < lobes; i++) {
    const angle = (i / lobes) * Math.PI * 2 + (rand() - 0.5) * 0.6;
    const dist = i === 0 ? 0 : size * (0.08 + rand() * 0.14);
    const lx = cx + Math.cos(angle) * dist;
    const ly = cy + Math.sin(angle) * dist;
    const radius = size * (i === 0 ? 0.42 : 0.23 + rand() * 0.14);
    const g = ctx.createRadialGradient(lx, ly, radius * 0.08, lx, ly, radius);
    const a = i === 0 ? coreAlpha : coreAlpha * (0.55 + rand() * 0.25);
    g.addColorStop(0, `rgba(255, 255, 255, ${a})`);
    g.addColorStop(0.5, `rgba(248, 250, 252, ${a * 0.45})`);
    g.addColorStop(1, 'rgba(248, 250, 252, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(lx, ly, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  bleedTransparentRgb(ctx, size, size, 248, 250, 252);

  return configureTexture(canvas, false, true, 1);
}

function createGlowHaloTexture(): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  const cx = size * 0.5;
  const g = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
  g.addColorStop(0, 'rgba(255, 255, 255, 1)');
  g.addColorStop(0.18, 'rgba(255, 255, 255, 0.75)');
  g.addColorStop(0.45, 'rgba(255, 255, 255, 0.22)');
  g.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return configureTexture(canvas, false, true, 1);
}

function createTargetDeckTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  ctx.fillStyle = '#475569';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, size - 8, size - 8);

  const cx = size * 0.5;
  const cy = size * 0.5;
  for (const [r, col] of [
    [94, '#f8fafc'],
    [70, '#ef4444'],
    [46, '#f8fafc'],
    [22, '#ef4444'],
  ] as const) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return configureTexture(canvas, false, true, anisotropy);
}

function createCarrierDeckTexture(anisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 1024;
  const { canvas, ctx } = makeCanvas(w, h);
  const rand = createRng(7171);

  // Non-skid maritime slate flight deck base + tonal grit via direct pixel buffer
  const deckImg = ctx.createImageData(w, h);
  fillSolidImage(deckImg.data, 54, 62, 74);
  for (let i = 0; i < 4800; i++) {
    const shade = 40 + ((rand() * 30) | 0);
    fillRectPixels(
      deckImg.data,
      w,
      h,
      rand() * w,
      rand() * h,
      2 + rand() * 5,
      2 + rand() * 9,
      shade,
      shade + 5,
      shade + 13,
    );
  }
  ctx.putImageData(deckImg, 0, 0);

  // JBD & catapult exhaust grime
  const bowWash = ctx.createLinearGradient(0, 120, 0, 520);
  bowWash.addColorStop(0, 'rgba(15, 20, 28, 0.28)');
  bowWash.addColorStop(0.5, 'rgba(18, 22, 30, 0.42)');
  bowWash.addColorStop(1, 'rgba(20, 25, 34, 0)');
  ctx.fillStyle = bowWash;
  ctx.fillRect(140, 120, 230, 400);

  // Heavy arresting wire rubber tire skids aft (stern half)
  for (let i = 0; i < 220; i++) {
    const x = 115 + rand() * 225;
    const y = 590 + rand() * 395;
    ctx.fillStyle = `rgba(11, 14, 20, ${0.14 + rand() * 0.28})`;
    ctx.fillRect(x, y, 2 + rand() * 3, 24 + rand() * 68);
  }

  // Painted yellow deck perimeter & red warning edges
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(46, 36);
  ctx.lineTo(46, h - 22);
  ctx.moveTo(w - 64, 36);
  ctx.lineTo(w - 64, h - 22);
  ctx.stroke();

  // Angled landing area markings + white/yellow edge striping
  ctx.save();
  ctx.translate(232, 740);
  ctx.rotate(-0.11);
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.85)';
  ctx.lineWidth = 4;
  ctx.strokeRect(-98, -248, 196, 488);
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.88)';
  ctx.setLineDash([18, 14]);
  ctx.beginPath();
  ctx.moveTo(-106, -248);
  ctx.lineTo(-106, 240);
  ctx.moveTo(106, -248);
  ctx.lineTo(106, 240);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // Catapult shuttle tracks forward (Cat 1 & Cat 2)
  for (const cx of [224, 294]) {
    ctx.fillStyle = '#111827';
    ctx.fillRect(cx - 4, 34, 8, 365);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.65)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - 7, 34);
    ctx.lineTo(cx - 7, 399);
    ctx.moveTo(cx + 7, 34);
    ctx.lineTo(cx + 7, 399);
    ctx.stroke();
  }

  // Red/white fantail ramp hazard chevrons at stern
  for (let i = 0; i < 16; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#dc2626' : '#f8fafc';
    ctx.fillRect(60 + i * 24, h - 18, 20, 12);
  }

  // Bow hull number 71
  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
  ctx.font = 'bold 64px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('71', 260, 108);
  ctx.fillStyle = 'rgba(248, 250, 252, 0.92)';
  ctx.fillText('71', 258, 105);
  ctx.restore();

  return configureTexture(canvas, false, true, anisotropy);
}

function createCarrierIsland71Texture(anisotropy: number): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(128, 128);
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 8, 112, 112);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 72px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('71', 64, 68);
  return configureTexture(canvas, false, true, anisotropy);
}

function createCorrugatedBumpTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  for (let x = 0; x < size; x++) {
    const shade = Math.round(128 + Math.sin((x / size) * Math.PI * 16) * 78);
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.fillRect(x, 0, 1, size);
  }
  ctx.fillStyle = 'rgb(70, 70, 70)';
  ctx.fillRect(0, 62, size, 3);
  return configureTexture(canvas, true, false, anisotropy);
}

function createRunwayNumberTexture(label: string, anisotropy: number): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(128, 128);
  ctx.save();
  ctx.translate(64, 66);
  ctx.scale(0.82, 1.28);
  ctx.fillStyle = 'rgba(241, 245, 249, 0.9)';
  ctx.font = 'bold 74px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 0, 0);
  ctx.restore();
  bleedTransparentRgb(ctx, 128, 128, 241, 245, 249);
  return configureTexture(canvas, false, true, anisotropy);
}

export function createProceduralTextures(maxAnisotropy = 4): ProceduralTextures {
  const aniso = clamp(maxAnisotropy, 1, 8);
  const runway = createRunwayTextures(aniso);
  const terrainDetail = createTerrainDetailTexture(aniso);
  const panel = createAircraftPanelMaps(aniso);
  const stealthPanel = createStealthPanelMaps(aniso);
  const jetInsignia = createJetInsigniaTexture(aniso);
  const cloudPuff = createPuffTexture(256, 11, 707, 0.62);
  const smokePuff = createPuffTexture(128, 6, 808, 0.6);
  const glowHalo = createGlowHaloTexture();
  const targetDeck = createTargetDeckTexture(aniso);
  const carrierDeck = createCarrierDeckTexture(aniso);
  const carrierIsland71 = createCarrierIsland71Texture(aniso);
  const corrugatedBump = createCorrugatedBumpTexture(aniso);
  const runwayNumberCache = new Map<string, THREE.CanvasTexture>();

  const all = [
    runway.albedo,
    runway.normal,
    runway.roughness,
    runway.skid,
    terrainDetail,
    panel.albedo,
    panel.normal,
    panel.roughness,
    stealthPanel.albedo,
    stealthPanel.normal,
    stealthPanel.roughness,
    jetInsignia,
    cloudPuff,
    smokePuff,
    glowHalo,
    targetDeck,
    carrierDeck,
    carrierIsland71,
    corrugatedBump,
  ];

  return {
    runwayAlbedo: runway.albedo,
    runwayNormal: runway.normal,
    runwayRoughness: runway.roughness,
    runwaySkid: runway.skid,
    terrainDetail,
    aircraftPanelAlbedo: panel.albedo,
    aircraftPanelNormal: panel.normal,
    aircraftPanelRoughness: panel.roughness,
    stealthPanelAlbedo: stealthPanel.albedo,
    stealthPanelNormal: stealthPanel.normal,
    stealthPanelRoughness: stealthPanel.roughness,
    jetInsignia,
    cloudPuff,
    smokePuff,
    glowHalo,
    targetDeck,
    carrierDeck,
    carrierIsland71,
    corrugatedBump,
    getRunwayNumberTexture(label: string): THREE.CanvasTexture {
      let tex = runwayNumberCache.get(label);
      if (!tex) {
        tex = createRunwayNumberTexture(label, aniso);
        runwayNumberCache.set(label, tex);
        all.push(tex);
      }
      return tex;
    },
    dispose(): void {
      for (const tex of all) {
        tex.dispose();
      }
    },
  };
}
