import * as THREE from 'three';
import { createRng } from './math';

export interface ProceduralTextures {
  runwayAlbedo: THREE.CanvasTexture;
  runwayBump: THREE.CanvasTexture;
  runwaySkid: THREE.CanvasTexture;
  terrainDetail: THREE.CanvasTexture;
  aircraftPanelBump: THREE.CanvasTexture;
  aircraftPanelRoughness: THREE.CanvasTexture;
  cloudPuff: THREE.CanvasTexture;
  smokePuff: THREE.CanvasTexture;
  glowHalo: THREE.CanvasTexture;
  targetDeck: THREE.CanvasTexture;
  dispose(): void;
}

function makeCanvas(width: number, height: number): {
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
  tex.needsUpdate = true;
  return tex;
}

function createRunwayTextures(anisotropy: number): {
  albedo: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  skid: THREE.CanvasTexture;
} {
  const size = 512;
  const { canvas: albedoC, ctx: albedoCtx } = makeCanvas(size, size);
  const { canvas: bumpC, ctx: bumpCtx } = makeCanvas(size, size);
  const rand = createRng(9012);

  albedoCtx.fillStyle = '#252930';
  albedoCtx.fillRect(0, 0, size, size);
  bumpCtx.fillStyle = '#808080';
  bumpCtx.fillRect(0, 0, size, size);

  // Mineral aggregate speckle & tar surface variation
  for (let i = 0; i < 18000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1 + rand() * 2.2;
    const v = Math.floor(26 + rand() * 34);
    albedoCtx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    albedoCtx.fillRect(x, y, w, w);

    const b = Math.floor(105 + rand() * 55);
    bumpCtx.fillStyle = `rgb(${b},${b},${b})`;
    bumpCtx.fillRect(x, y, w, w);
  }

  // Subtle longitudinal pavement wear & centerline oil track
  const trackGrad = albedoCtx.createLinearGradient(0, 0, size, 0);
  trackGrad.addColorStop(0, 'rgba(18,20,24,0.22)');
  trackGrad.addColorStop(0.25, 'rgba(42,47,55,0.08)');
  trackGrad.addColorStop(0.5, 'rgba(15,17,22,0.24)');
  trackGrad.addColorStop(0.75, 'rgba(42,47,55,0.08)');
  trackGrad.addColorStop(1, 'rgba(18,20,24,0.22)');
  albedoCtx.fillStyle = trackGrad;
  albedoCtx.fillRect(0, 0, size, size);

  // Transverse expansion seams
  for (let y = 32; y < size; y += 128) {
    albedoCtx.fillStyle = 'rgba(12, 14, 18, 0.35)';
    albedoCtx.fillRect(0, y, size, 2);
    bumpCtx.fillStyle = 'rgb(60, 60, 60)';
    bumpCtx.fillRect(0, y, size, 2);
  }

  // Crisp weathered white shoulder border strips
  albedoCtx.fillStyle = 'rgba(226, 232, 240, 0.72)';
  albedoCtx.fillRect(10, 0, 8, size);
  albedoCtx.fillRect(size - 18, 0, 8, size);

  // Touchdown rubber skid overlay
  const { canvas: skidC, ctx: skidCtx } = makeCanvas(256, 256);
  skidCtx.clearRect(0, 0, 256, 256);
  for (let i = 0; i < 42; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const x = 128 + side * (16 + rand() * 34);
    const y = 16 + rand() * 90;
    const len = 55 + rand() * 115;
    const w = 2.5 + rand() * 3.5;
    const grad = skidCtx.createLinearGradient(0, y, 0, y + len);
    const alpha = 0.14 + rand() * 0.22;
    grad.addColorStop(0, 'rgba(10, 12, 15, 0)');
    grad.addColorStop(0.18, `rgba(10, 12, 15, ${alpha})`);
    grad.addColorStop(0.82, `rgba(12, 14, 18, ${alpha * 0.65})`);
    grad.addColorStop(1, 'rgba(12, 14, 18, 0)');
    skidCtx.fillStyle = grad;
    skidCtx.fillRect(x, y, w, len);
  }

  return {
    albedo: configureTexture(albedoC, true, true, anisotropy),
    bump: configureTexture(bumpC, true, false, anisotropy),
    skid: configureTexture(skidC, false, true, anisotropy),
  };
}

function createAircraftPanelMaps(anisotropy: number): {
  bump: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const size = 256;
  const { canvas: bumpC, ctx: bumpCtx } = makeCanvas(size, size);
  const { canvas: roughC, ctx: roughCtx } = makeCanvas(size, size);
  const rand = createRng(4421);

  bumpCtx.fillStyle = '#888888';
  bumpCtx.fillRect(0, 0, size, size);
  roughCtx.fillStyle = '#7c7c7c';
  roughCtx.fillRect(0, 0, size, size);

  // Subtle brushed aluminum grain
  for (let i = 0; i < 1200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 10 + rand() * 30;
    const v = Math.floor(110 + rand() * 35);
    roughCtx.fillStyle = `rgb(${v},${v},${v})`;
    roughCtx.fillRect(x, y, len, 1);
  }

  // Panel grid seams & fastener rivets
  const step = 64;
  bumpCtx.strokeStyle = 'rgb(70, 70, 70)';
  bumpCtx.lineWidth = 1.5;
  roughCtx.strokeStyle = 'rgb(165, 165, 165)';
  roughCtx.lineWidth = 1.5;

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
  }

  bumpCtx.fillStyle = 'rgb(168, 168, 168)';
  for (let gx = 0; gx < size; gx += step) {
    for (let gy = 0; gy < size; gy += step) {
      for (let d = 8; d < step; d += 12) {
        bumpCtx.fillRect(gx + d, gy + 3, 1.5, 1.5);
        bumpCtx.fillRect(gx + 3, gy + d, 1.5, 1.5);
      }
    }
  }

  return {
    bump: configureTexture(bumpC, true, false, anisotropy),
    roughness: configureTexture(roughC, true, false, anisotropy),
  };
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

  // Fine mineral & turf speckle for close-up ground speed cue
  for (let i = 0; i < 3600; i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const w = 1.2 + rand() * 2.2;
    const v = Math.floor(196 + rand() * 58);
    ctx.fillStyle = `rgba(${v},${v + 1},${v - 2},0.22)`;
    drawWrapped(cx, cy, w, (px, py) => {
      ctx.fillRect(px, py, w, w);
    });
  }

  const tex = configureTexture(canvas, true, true, anisotropy);
  tex.repeat.set(56, 56);
  return tex;
}

function createPuffTexture(size: number, lobes: number, seed: number, coreAlpha: number): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const rand = createRng(seed);
  const cx = size * 0.5;
  const cy = size * 0.5;

  ctx.clearRect(0, 0, size, size);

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

export function createProceduralTextures(maxAnisotropy = 4): ProceduralTextures {
  const aniso = Math.max(1, Math.min(8, maxAnisotropy));
  const runway = createRunwayTextures(aniso);
  const terrainDetail = createTerrainDetailTexture(aniso);
  const panel = createAircraftPanelMaps(aniso);
  const cloudPuff = createPuffTexture(256, 11, 707, 0.62);
  const smokePuff = createPuffTexture(128, 6, 808, 0.6);
  const glowHalo = createGlowHaloTexture();
  const targetDeck = createTargetDeckTexture(aniso);

  const all = [
    runway.albedo,
    runway.bump,
    runway.skid,
    terrainDetail,
    panel.bump,
    panel.roughness,
    cloudPuff,
    smokePuff,
    glowHalo,
    targetDeck,
  ];

  return {
    runwayAlbedo: runway.albedo,
    runwayBump: runway.bump,
    runwaySkid: runway.skid,
    terrainDetail,
    aircraftPanelBump: panel.bump,
    aircraftPanelRoughness: panel.roughness,
    cloudPuff,
    smokePuff,
    glowHalo,
    targetDeck,
    dispose(): void {
      for (const tex of all) {
        tex.dispose();
      }
    },
  };
}
