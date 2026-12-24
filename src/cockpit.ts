import * as THREE from 'three';
import { isArmedAircraft } from './aircraft';
import type { AmbientState } from './ambient';
import { CARRIER_ID, type CarrierState } from './carrier';
import { clamp, DEG2RAD, formatHeadingDeg } from './math';
import { addPart, disposeObjectTree } from './meshUtils';
import type { ControlInput, FlightState } from './physics';
import { getFuelColor, type RefuelState } from './refuel';
import { AIRFIELDS, getAirfieldAirportId, type AirfieldDef } from './terrain';
import { TARGET_COLORS, type WeaponSystemState } from './weapons';

function drawFuelBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  frac: number,
  color: string,
  bg: string,
): void {
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x + 1, y + 1, Math.round((w - 2) * frac), h - 2);
}

export interface CockpitWaypointInfo {
  label: string;
  x: number;
  z: number;
  distNm: number;
}

export interface CockpitInterior {
  group: THREE.Group;
  hudOverlayMeshes: readonly THREE.Object3D[];
  setSimpleMode(simple: boolean): void;
  setNightGlow(duskNightFrac: number): void;
  update(
    state: FlightState,
    input: ControlInput | undefined,
    targetAirfield: AirfieldDef,
    weapons: WeaponSystemState | undefined,
    waypoint: CockpitWaypointInfo | undefined,
    nowMs: number,
    ambient?: AmbientState,
    carrier?: CarrierState,
    refuel?: RefuelState,
    refreshPanels?: boolean,
    forceRefresh?: boolean,
  ): void;
  dispose(): void;
}

function createCockpitMatTracker(panelNormal?: THREE.Texture) {
  const entries: {
    simple: THREE.MeshLambertMaterial | THREE.MeshBasicMaterial;
    adv: THREE.MeshStandardMaterial;
    meshes: THREE.Mesh[];
  }[] = [];
  const allMats = new Set<THREE.Material>();
  const glowMats: { mat: THREE.MeshStandardMaterial; base: number }[] = [];
  const make = (
    color: number,
    roughness: number,
    metalness: number,
    envMapIntensity = 0.9,
    emissive = 0,
    emissiveBase = 0,
    normalStrength = 0,
  ): THREE.MeshLambertMaterial => {
    const simple = new THREE.MeshLambertMaterial({ color });
    const adv = new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness,
      envMapIntensity,
      emissive,
      emissiveIntensity: 0,
      ...(panelNormal && normalStrength > 0
        ? { normalMap: panelNormal, normalScale: new THREE.Vector2(normalStrength, normalStrength) }
        : {}),
    });
    entries.push({ simple, adv, meshes: [] });
    allMats.add(simple);
    allMats.add(adv);
    if (emissiveBase > 0) glowMats.push({ mat: adv, base: emissiveBase });
    return simple;
  };
  const makeDisplay = (map: THREE.Texture): THREE.MeshBasicMaterial => {
    const simple = new THREE.MeshBasicMaterial({ map });
    // Glazed instrument glass reflects sky/cockpit subtly while keeping emissive symbology crisp
    const adv = new THREE.MeshStandardMaterial({
      color: 0x060a10,
      emissive: 0xffffff,
      emissiveMap: map,
      emissiveIntensity: 1.0,
      roughness: 0.14,
      metalness: 0.06,
      envMapIntensity: 0.55,
    });
    entries.push({ simple, adv, meshes: [] });
    allMats.add(simple);
    allMats.add(adv);
    return simple;
  };
  const bind = (group: THREE.Group): void => {
    const bySimple = new Map(entries.map((e) => [e.simple, e]));
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const entry = bySimple.get(obj.material as THREE.MeshLambertMaterial | THREE.MeshBasicMaterial);
        if (entry) entry.meshes.push(obj);
      }
    });
  };
  return {
    make,
    makeDisplay,
    bind,
    setSimpleMode: (simple: boolean): void => {
      for (const e of entries) {
        const mat = simple ? e.simple : e.adv;
        for (const m of e.meshes) m.material = mat;
      }
    },
    setNightGlow: (frac: number): void => {
      const f = clamp(frac, 0, 1);
      for (const g of glowMats) g.mat.emissiveIntensity = g.base * f;
    },
    allMats,
    dispose: (): void => {
      for (const m of allMats) m.dispose();
    },
  };
}

function makePanelCanvas(
  width: number,
  height: number,
): {
  ctx: CanvasRenderingContext2D | null;
  texture: THREE.CanvasTexture;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  return { ctx, texture };
}

function buildDashboardDuck(parent: THREE.Object3D, x: number, y: number, z: number): THREE.Group {
  const pivot = new THREE.Group();
  pivot.position.set(x, y, z);
  const yellowMat = new THREE.MeshLambertMaterial({ color: 0xfacc15 });
  const orangeMat = new THREE.MeshLambertMaterial({ color: 0xf97316 });
  const eyeMat = new THREE.MeshLambertMaterial({ color: 0x0f172a });
  const body = addPart(pivot, new THREE.SphereGeometry(0.022, 10, 8), yellowMat, 0, 0.018, 0);
  body.scale.set(0.95, 0.82, 1.2);
  addPart(pivot, new THREE.SphereGeometry(0.015, 10, 8), yellowMat, 0, 0.04, -0.012);
  addPart(pivot, new THREE.ConeGeometry(0.007, 0.014, 6), orangeMat, 0, 0.039, -0.029, -Math.PI / 2, 0, 0);
  addPart(pivot, new THREE.SphereGeometry(0.0025, 6, 6), eyeMat, -0.009, 0.044, -0.022);
  addPart(pivot, new THREE.SphereGeometry(0.0025, 6, 6), eyeMat, 0.009, 0.044, -0.022);
  parent.add(pivot);
  return pivot;
}

function buildCanopyCharm(
  parent: THREE.Object3D,
  cordMat: THREE.Material,
  x: number,
  y: number,
  z: number,
  accentHex = 0xf59e0b,
): THREE.Group {
  const pivot = new THREE.Group();
  pivot.position.set(x, y, z);
  const tagMat = new THREE.MeshLambertMaterial({ color: accentHex });
  addPart(pivot, new THREE.CylinderGeometry(0.0015, 0.0015, 0.055, 6), cordMat, 0, -0.027, 0);
  addPart(pivot, new THREE.BoxGeometry(0.022, 0.014, 0.004), tagMat, 0, -0.058, 0);
  addPart(pivot, new THREE.BoxGeometry(0.034, 0.006, 0.004), cordMat, 0, -0.058, 0.001);
  parent.add(pivot);
  return pivot;
}

function updateCockpitCharmMotion(
  charm: THREE.Object3D,
  state: FlightState,
  input: ControlInput | undefined,
  nowMs: number,
  isHanging: boolean,
): void {
  const safeG = Number.isFinite(state.gForce) ? state.gForce : 1;
  const gBob = clamp((safeG - 1) * 0.0035, -0.008, 0.012);
  const vib = (state.throttle > 0.1 || state.stalling ? 0.012 : 0.002) * Math.sin(nowMs * 0.028);
  const rollAngle = clamp(-state.rollDeg * DEG2RAD * 0.45 + (input?.yaw ?? 0) * 0.25, -0.55, 0.55);
  const pitchAngle = clamp(state.pitchDeg * DEG2RAD * 0.35 + (safeG - 1) * 0.06, -0.4, 0.45);
  if (isHanging) {
    charm.rotation.z = rollAngle + vib * 1.8;
    charm.rotation.x = -pitchAngle + gBob * 8;
  } else {
    charm.rotation.z = -rollAngle * 0.5 + vib;
    charm.rotation.x = pitchAngle * 0.65;
    const squash = clamp(1 - (safeG - 1) * 0.04, 0.72, 1.15);
    charm.scale.set(1 / Math.sqrt(squash), squash, 1 / Math.sqrt(squash));
  }
}

function drawDialBezel(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, label?: string): void {
  ctx.fillStyle = '#0d1014';
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#68645c';
  ctx.lineWidth = 2.4;
  ctx.stroke();

  ctx.strokeStyle = '#2c2f36';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r - 2.5, 0, Math.PI * 2);
  ctx.stroke();

  if (label) {
    ctx.fillStyle = '#9ca3af';
    ctx.font = '700 7px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + r * 0.44);
  }
}

function drawDialTicks(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  count: number,
  startRad = -Math.PI / 2,
  spanRad = Math.PI * 2,
): void {
  ctx.strokeStyle = '#e5e7eb';
  for (let pass = 0; pass < 2; pass++) {
    const major = pass === 0;
    const inner = r - (major ? 6 : 4);
    ctx.lineWidth = major ? 1.4 : 0.9;
    ctx.beginPath();
    for (let i = pass; i <= count; i += 2) {
      const a = startRad + (i / count) * spanRad;
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);
      ctx.moveTo(cx + cosA * inner, cy + sinA * inner);
      ctx.lineTo(cx + cosA * (r - 2), cy + sinA * (r - 2));
    }
    ctx.stroke();
  }
}

function drawDialNeedle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  angleRad: number,
  len: number,
  color = '#f8fafc',
  width = 2,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(cx - Math.cos(angleRad) * 4, cy - Math.sin(angleRad) * 4);
  ctx.lineTo(cx + Math.cos(angleRad) * len, cy + Math.sin(angleRad) * len);
  ctx.stroke();
  ctx.fillStyle = '#d1d5db';
  ctx.beginPath();
  ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
  ctx.fill();
}

function drawAnalogAttitudeGyro(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  pitchDeg: number,
  rollDeg: number,
): void {
  drawDialBezel(ctx, cx, cy, r);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 3, 0, Math.PI * 2);
  ctx.clip();

  ctx.translate(cx, cy);
  ctx.rotate(-rollDeg * DEG2RAD);
  const pitchOffset = clamp(pitchDeg * 0.9, -r * 0.55, r * 0.55);
  ctx.translate(0, pitchOffset);

  ctx.fillStyle = '#0284c7';
  ctx.fillRect(-r * 1.5, -r * 1.8, r * 3, r * 1.8);
  ctx.fillStyle = '#7c3f18';
  ctx.fillRect(-r * 1.5, 0, r * 3, r * 1.8);

  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-r * 1.2, 0);
  ctx.lineTo(r * 1.2, 0);
  ctx.stroke();

  ctx.lineWidth = 1;
  for (const d of [-10, 10]) {
    const py = -d * 0.9;
    ctx.beginPath();
    ctx.moveTo(-7, py);
    ctx.lineTo(7, py);
    ctx.stroke();
  }
  ctx.restore();

  // Fixed orange Cessna miniature gull-wing symbol
  ctx.strokeStyle = '#f97316';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(cx - 12, cy);
  ctx.lineTo(cx - 5, cy);
  ctx.lineTo(cx, cy + 3.5);
  ctx.lineTo(cx + 5, cy);
  ctx.lineTo(cx + 12, cy);
  ctx.stroke();
}

const _seenRadarAirports = new Set<string>();
const _radarPt = { x: 0, y: 0 };

function drawMiniRadar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  state: FlightState,
  targetAirfield: AirfieldDef,
  weapons: WeaponSystemState | undefined,
  waypoint: CockpitWaypointInfo | undefined,
  ambient?: AmbientState,
  carrier?: CarrierState,
  vintageStyle = false,
  refuel?: RefuelState,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = vintageStyle ? '#0b1812' : '#04120c';
  ctx.fill();
  ctx.strokeStyle = vintageStyle ? '#5c6654' : '#1e3a2f';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.clip();

  ctx.strokeStyle = vintageStyle ? 'rgba(134, 239, 172, 0.18)' : 'rgba(74, 222, 128, 0.24)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.5, 0, Math.PI * 2);
  ctx.moveTo(cx - r, cy);
  ctx.lineTo(cx + r, cy);
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx, cy + r);
  ctx.stroke();

  const rangeM = 5500;
  const pxPerM = r / rangeM;
  const hRad = state.headingDeg * DEG2RAD;
  const cosH = Math.cos(hRad);
  const sinH = Math.sin(hRad);

  const projectPt = (wx: number, wz: number): void => {
    const dx = wx - state.position.x;
    const dz = wz - state.position.z;
    const rx = dx * cosH + dz * sinH;
    const ry = -dx * sinH + dz * cosH;
    _radarPt.x = cx + rx * pxPerM;
    _radarPt.y = cy + ry * pxPerM;
  };

  _seenRadarAirports.clear();
  const targetAirportId = getAirfieldAirportId(targetAirfield);
  for (const af of AIRFIELDS) {
    projectPt(af.cx, af.cz);
    const ax = _radarPt.x;
    const ay = _radarPt.y;
    const label = getAirfieldAirportId(af);
    const isSel = af.id === targetAirfield.id;
    ctx.fillStyle = isSel ? '#4ade80' : '#94a3b8';
    ctx.fillRect(ax - 3.5, ay - 3.5, 7, 7);
    if (!_seenRadarAirports.has(label)) {
      _seenRadarAirports.add(label);
      ctx.fillStyle = label === targetAirportId ? '#4ade80' : '#94a3b8';
      ctx.font = '700 8px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, ax, ay + 11);
    }
  }
  if (carrier && !carrier.sunk) {
    projectPt(carrier.position.x, carrier.position.z);
    const cxPt = _radarPt.x;
    const cyPt = _radarPt.y;
    ctx.fillStyle = carrier.alertTimer > 0 ? '#ef4444' : targetAirfield.id === CARRIER_ID ? '#4ade80' : '#38bdf8';
    ctx.fillRect(cxPt - 2.5, cyPt - 4, 5, 8);
    ctx.font = '700 8px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(CARRIER_ID, cxPt, cyPt + 11);
  }

  if (waypoint) {
    projectPt(waypoint.x, waypoint.z);
    const wx = _radarPt.x;
    const wy = _radarPt.y;
    ctx.strokeStyle = vintageStyle ? 'rgba(251, 191, 36, 0.8)' : 'rgba(232, 121, 249, 0.8)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(wx, wy);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = vintageStyle ? '#fbbf24' : '#e879f9';
    ctx.beginPath();
    ctx.arc(wx, wy, 3.6, 0, Math.PI * 2);
    ctx.fill();
  }

  if (weapons && isArmedAircraft(state.aircraftId)) {
    for (const t of weapons.targets) {
      if (!t.alive || t.kind === 'carrier') continue;
      projectPt(t.position.x, t.position.z);
      const tx = _radarPt.x;
      const ty = _radarPt.y;
      const locked = t.id === weapons.lockedTargetId;
      ctx.fillStyle = locked ? '#ef4444' : TARGET_COLORS[t.kind];
      ctx.beginPath();
      ctx.arc(tx, ty, locked ? 4 : 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const em of weapons.enemyMissiles) {
      if (!em.active) continue;
      projectPt(em.position.x, em.position.z);
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(_radarPt.x, _radarPt.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (ambient?.enabled) {
    ctx.strokeStyle = '#67e8f9';
    ctx.lineWidth = 1.2;
    for (const list of [ambient.traffic, ambient.airportTraffic] as const) {
      for (const t of list) {
        if (!t.alive) continue;
        if ('airportPhase' in t && t.airportPhase === 'parked') continue;
        projectPt(t.position.x, t.position.z);
        const tx = _radarPt.x;
        const ty = _radarPt.y;
        ctx.beginPath();
        ctx.moveTo(tx, ty - 3.5);
        ctx.lineTo(tx + 3.5, ty);
        ctx.lineTo(tx, ty + 3.5);
        ctx.lineTo(tx - 3.5, ty);
        ctx.closePath();
        ctx.stroke();
      }
    }
  }

  if (refuel) {
    projectPt(refuel.tanker.position.x, refuel.tanker.position.z);
    const tx = _radarPt.x;
    const ty = _radarPt.y;
    ctx.strokeStyle = refuel.mode === 'aerial' ? '#4ade80' : '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(tx - 4, ty);
    ctx.lineTo(tx + 4, ty);
    ctx.moveTo(tx, ty - 4);
    ctx.lineTo(tx, ty + 4);
    ctx.stroke();
    ctx.fillStyle = refuel.mode === 'aerial' ? '#4ade80' : '#38bdf8';
    ctx.font = '700 7px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('TKR', tx, ty + 10);
  }

  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 5);
  ctx.lineTo(cx + 3.8, cy + 4);
  ctx.lineTo(cx - 3.8, cy + 4);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function createPropCockpit(panelNormal?: THREE.Texture): CockpitInterior {
  const group = new THREE.Group();
  group.visible = false;

  const mats = createCockpitMatTracker(panelNormal);
  // Classic warm 1970s Skyhawk 172 general aviation palette (Lambert in Simple, PBR in Advanced)
  const cabinCreamMat = mats.make(0xe6decb, 0.78, 0.04, 0.72, 0x2c2214, 0.14);
  const panelTanMat = mats.make(0xc8bfa8, 0.68, 0.06, 0.78, 0x453118, 0.24, 0.08);
  const walnutMat = mats.make(0x6b4226, 0.36, 0.06, 0.95);
  const leatherMat = mats.make(0x261d17, 0.62, 0.04, 0.75, 0, 0, 0.08);
  const charcoalMat = mats.make(0x1a1d22, 0.85, 0.08, 0.55);
  const chromeMat = mats.make(0xd1d5db, 0.18, 0.88, 1.35);
  const throttleKnobMat = mats.make(0xdc2626, 0.38, 0.12, 0.95);

  // Cabin floor, cream door panels, walnut window sills
  const sideWallGeo = new THREE.BoxGeometry(0.06, 0.54, 1.35);
  const walnutSillGeo = new THREE.BoxGeometry(0.08, 0.045, 1.25);
  const aPillarGeo = new THREE.BoxGeometry(0.036, 0.49, 0.04);
  const bPillarGeo = new THREE.BoxGeometry(0.045, 0.45, 0.05);
  addPart(group, new THREE.BoxGeometry(1.06, 0.06, 1.35), charcoalMat, 0, -0.22, -0.55);
  addPart(group, sideWallGeo, cabinCreamMat, -0.53, 0.04, -0.55);
  addPart(group, sideWallGeo, cabinCreamMat, 0.53, 0.04, -0.55);
  addPart(group, walnutSillGeo, walnutMat, -0.5, 0.27, -0.55);
  addPart(group, walnutSillGeo, walnutMat, 0.5, 0.27, -0.55);

  // Instrument panel face + molded brown leather glare shield (low profile for cowling visibility)
  addPart(group, new THREE.BoxGeometry(1.02, 0.32, 0.1), panelTanMat, 0, 0.14, -1.06);
  addPart(group, new THREE.BoxGeometry(1.04, 0.026, 0.17), leatherMat, 0, 0.296, -1.02, -0.05, 0, 0);

  // Slim windshield A-pillars, raised roof brow, and compact header-mounted magnetic compass
  addPart(group, aPillarGeo, cabinCreamMat, -0.485, 0.49, -0.895, 0.62, 0, -0.03);
  addPart(group, aPillarGeo, cabinCreamMat, 0.485, 0.49, -0.895, 0.62, 0, 0.03);
  addPart(group, new THREE.BoxGeometry(1.0, 0.04, 0.42), cabinCreamMat, 0, 0.7, -0.56);
  addPart(group, bPillarGeo, cabinCreamMat, -0.51, 0.495, -0.42, 0, 0, -0.1);
  addPart(group, bPillarGeo, cabinCreamMat, 0.51, 0.495, -0.42, 0, 0, 0.1);

  addPart(group, new THREE.BoxGeometry(0.048, 0.032, 0.038), charcoalMat, 0, 0.655, -0.78);
  addPart(group, new THREE.BoxGeometry(0.036, 0.016, 0.008), chromeMat, 0, 0.655, -0.76);

  // Wide single analog six-pack + retro radio stack canvas
  const panelCanvas = makePanelCanvas(512, 168);
  const panelMat = mats.makeDisplay(panelCanvas.texture);
  addPart(group, new THREE.PlaneGeometry(0.92, 0.245), panelMat, 0, 0.165, -1.008);

  // Visible switch toggles along lower sub-panel edge
  const switchGeo = new THREE.CylinderGeometry(0.004, 0.004, 0.022, 6);
  for (let i = -3; i <= 2; i++) {
    addPart(group, switchGeo, chromeMat, -0.26 + i * 0.032, 0.032, -0.985, 0.5);
  }

  // Dual sculpted Cessna ram's-horn control yokes (positioned visibly in lower frame corners)
  const yokeShaftGeo = new THREE.CylinderGeometry(0.017, 0.017, 0.22, 10);
  const yokeBarGeo = new THREE.BoxGeometry(0.22, 0.028, 0.024);
  const yokeGripGeo = new THREE.BoxGeometry(0.03, 0.105, 0.026);
  const yokeCapGeo = new THREE.BoxGeometry(0.075, 0.044, 0.03);
  function createYokeAssembly(xPos: number): { slide: THREE.Group; wheel: THREE.Group } {
    const slide = new THREE.Group();
    slide.position.set(xPos, 0.125, -0.9);
    group.add(slide);

    addPart(slide, yokeShaftGeo, chromeMat, 0, 0, -0.07, Math.PI / 2);
    const wheel = new THREE.Group();
    wheel.position.set(0, 0, 0.04);
    slide.add(wheel);

    addPart(wheel, yokeBarGeo, leatherMat, 0, -0.015, 0);
    addPart(wheel, yokeGripGeo, leatherMat, -0.102, 0.03, 0, 0, 0, 0.12);
    addPart(wheel, yokeGripGeo, leatherMat, 0.102, 0.03, 0, 0, 0, -0.12);
    addPart(wheel, yokeCapGeo, walnutMat, 0, -0.01, 0.005);
    return { slide, wheel };
  }

  const leftYoke = createYokeAssembly(-0.23);
  const rightYoke = createYokeAssembly(0.23);

  // Center throttle plunger & white flaps lever between yokes
  addPart(group, new THREE.BoxGeometry(0.16, 0.09, 0.16), charcoalMat, 0.04, 0.06, -0.92);
  const throttleRod = new THREE.Group();
  throttleRod.position.set(0.01, 0.088, -0.92);
  addPart(throttleRod, new THREE.CylinderGeometry(0.008, 0.008, 0.12, 8), chromeMat, 0, 0, 0.04, Math.PI / 2);
  addPart(throttleRod, new THREE.SphereGeometry(0.021, 10, 8), throttleKnobMat, 0, 0, 0.095);
  group.add(throttleRod);

  const flapsLever = new THREE.Group();
  flapsLever.position.set(0.075, 0.088, -0.9);
  addPart(flapsLever, new THREE.BoxGeometry(0.012, 0.068, 0.014), chromeMat, 0, 0.025, 0);
  addPart(flapsLever, new THREE.BoxGeometry(0.024, 0.018, 0.024), cabinCreamMat, 0, 0.058, 0);
  group.add(flapsLever);

  const dashDuck = buildDashboardDuck(group, 0.24, 0.308, -0.97);
  mats.bind(group);
  let lastPropPanelMs = -Infinity;
  let lastPropAircraftId = '';

  return {
    group,
    hudOverlayMeshes: [],
    setSimpleMode: mats.setSimpleMode,
    setNightGlow: mats.setNightGlow,
    update(
      state,
      input,
      targetAirfield,
      weapons,
      waypoint,
      nowMs,
      ambient,
      carrier,
      refuel,
      refreshPanels = true,
      forceRefresh = false,
    ): void {
      if (!group.visible) return;

      const pitchIn = input?.pitch ?? 0;
      const rollIn = input?.roll ?? 0;
      leftYoke.slide.position.z = -0.9 + pitchIn * 0.05;
      leftYoke.wheel.rotation.z = -rollIn * 0.68;
      rightYoke.slide.position.z = -0.9 + pitchIn * 0.05;
      rightYoke.wheel.rotation.z = -rollIn * 0.68;
      throttleRod.position.z = -0.92 - state.throttle * 0.065;
      flapsLever.rotation.x = -0.35 + state.flaps * 0.85;
      if (!refreshPanels) return;
      updateCockpitCharmMotion(dashDuck, state, input, nowMs, false);
      if (
        !forceRefresh &&
        state.aircraftId === lastPropAircraftId &&
        nowMs - lastPropPanelMs < 33 &&
        nowMs >= lastPropPanelMs
      ) {
        return;
      }
      lastPropPanelMs = nowMs;
      lastPropAircraftId = state.aircraftId;

      const ctx = panelCanvas.ctx;
      if (!ctx) return;

      // Brushed cream-tan aluminum Cessna panel backdrop + dark shock-mounted gauge plate
      ctx.fillStyle = '#cfc5b2';
      ctx.fillRect(0, 0, 512, 168);
      ctx.fillStyle = '#1e1d1a';
      ctx.fillRect(10, 8, 224, 152);
      ctx.strokeStyle = '#6b655a';
      ctx.lineWidth = 2;
      ctx.strokeRect(10, 8, 224, 152);

      // Six-Pack Round Analog Gauges
      const r = 30;
      const cols = [52, 122, 192];
      const rows = [46, 120];

      // 1. Airspeed Indicator (ASI)
      drawDialBezel(ctx, cols[0], rows[0], r, 'KTS');
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(cols[0], rows[0], r - 5, -Math.PI * 0.2, Math.PI * 0.72);
      ctx.stroke();
      ctx.strokeStyle = '#eab308';
      ctx.beginPath();
      ctx.arc(cols[0], rows[0], r - 5, Math.PI * 0.72, Math.PI * 1.15);
      ctx.stroke();
      drawDialTicks(ctx, cols[0], rows[0], r - 3, 10, -Math.PI * 0.42, Math.PI * 1.68);
      drawDialNeedle(
        ctx,
        cols[0],
        rows[0],
        -Math.PI * 0.42 + clamp(state.airspeedKnots / 180, 0, 1.05) * Math.PI * 1.65,
        r - 7,
      );

      // 2. Vacuum Attitude Gyro
      drawAnalogAttitudeGyro(ctx, cols[1], rows[0], r, state.pitchDeg, state.rollDeg);

      // 3. Altimeter
      drawDialBezel(ctx, cols[2], rows[0], r, 'ALT');
      drawDialTicks(ctx, cols[2], rows[0], r - 3, 10, -Math.PI / 2, Math.PI * 2);
      const thousands = (state.altitudeFeet / 1000) % 10;
      const hundreds = (state.altitudeFeet % 1000) / 1000;
      drawDialNeedle(ctx, cols[2], rows[0], -Math.PI / 2 + (thousands / 10) * Math.PI * 2, r - 14, '#cbd5e1', 3);
      drawDialNeedle(ctx, cols[2], rows[0], -Math.PI / 2 + hundreds * Math.PI * 2, r - 7, '#f8fafc', 1.8);

      // 4. Turn Coordinator & Inclinometer Slip Ball
      drawDialBezel(ctx, cols[0], rows[1], r, 'TURN');
      ctx.save();
      ctx.translate(cols[0], rows[1] - 4);
      ctx.rotate(clamp(-state.rollDeg * 0.45 * DEG2RAD, -0.5, 0.5));
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-14, 0);
      ctx.lineTo(14, 0);
      ctx.moveTo(0, -6);
      ctx.lineTo(0, 2);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#e5e7eb';
      ctx.fillRect(cols[0] - 11, rows[1] + 9, 22, 6);
      ctx.fillStyle = '#111827';
      ctx.beginPath();
      ctx.arc(cols[0] + clamp((input?.yaw ?? 0) * 6, -7, 7), rows[1] + 12, 2.5, 0, Math.PI * 2);
      ctx.fill();

      // 5. Directional Gyro Compass Rose
      drawDialBezel(ctx, cols[1], rows[1], r);
      ctx.save();
      ctx.translate(cols[1], rows[1]);
      ctx.rotate(-state.headingDeg * DEG2RAD);
      drawDialTicks(ctx, 0, 0, r - 3, 12, -Math.PI / 2, Math.PI * 2);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 8px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N', 0, -r + 12);
      ctx.fillText('E', r - 12, 0);
      ctx.fillText('S', 0, r - 12);
      ctx.fillText('W', -r + 12, 0);
      ctx.restore();
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.moveTo(cols[1], rows[1] - r + 8);
      ctx.lineTo(cols[1] - 3.5, rows[1] - r + 2);
      ctx.lineTo(cols[1] + 3.5, rows[1] - r + 2);
      ctx.closePath();
      ctx.fill();

      // 6. Vertical Speed Indicator (VSI)
      drawDialBezel(ctx, cols[2], rows[1], r, 'VSI');
      drawDialTicks(ctx, cols[2], rows[1], r - 3, 8, Math.PI * 0.25, Math.PI * 1.5);
      const vsiNorm = clamp(state.vsiFpm / 2000, -1, 1);
      drawDialNeedle(ctx, cols[2], rows[1], Math.PI + vsiNorm * Math.PI * 0.72, r - 7);

      // Center RPM Tachometer & Fuel / Radio Stack Column
      drawDialBezel(ctx, 276, 46, 26, 'RPM');
      drawDialTicks(ctx, 276, 46, 23, 8, Math.PI * 0.75, Math.PI * 1.45);
      const rpmFrac = state.fuel <= 0 ? 0 : 0.2 + state.throttle * 0.8;
      drawDialNeedle(ctx, 276, 46, Math.PI * 0.75 + rpmFrac * Math.PI * 1.4, 19, '#fbbf24');

      const propFuelFrac = clamp(state.fuel, 0, 1);
      const propFuelColor = getFuelColor(propFuelFrac, refuel !== undefined && refuel.mode !== 'none');
      ctx.fillStyle = '#18181b';
      ctx.fillRect(244, 80, 66, 80);
      ctx.strokeStyle = '#52525b';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(244, 80, 66, 80);
      ctx.fillStyle = propFuelColor;
      ctx.font = '700 8.5px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`FUEL ${Math.round(propFuelFrac * 100)}%`, 248, 93);
      drawFuelBar(ctx, 248, 99, 58, 7, propFuelFrac, propFuelColor, '#09090b');
      ctx.fillStyle = '#ef4444';
      ctx.fillText('COM 118.4', 248, 120);
      ctx.fillStyle = '#f59e0b';
      ctx.fillText('NAV 113.8', 248, 135);
      ctx.fillStyle = '#d6d3d1';
      ctx.fillText(`FLP ${Math.round(state.flaps * 30)}°`, 248, 150);

      // Right Moving Map GPS Unit (beveled plastic bezel)
      ctx.fillStyle = '#27272a';
      ctx.fillRect(320, 10, 182, 148);
      ctx.strokeStyle = '#52525b';
      ctx.strokeRect(320, 10, 182, 148);
      drawMiniRadar(ctx, 388, 84, 62, state, targetAirfield, weapons, waypoint, ambient, carrier, true, refuel);
      ctx.fillStyle = '#e7e5e4';
      ctx.font = '700 9px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`HDG ${formatHeadingDeg(state.headingDeg)}°`, 454, 28);
      ctx.fillStyle = '#86efac';
      ctx.fillText(`${Math.round(state.aglFeet)}`, 454, 52);
      ctx.fillStyle = '#9ca3af';
      ctx.font = '700 7px ui-monospace, monospace';
      ctx.fillText('AGL FT', 454, 63);
      if (waypoint) {
        ctx.fillStyle = '#fbbf24';
        ctx.font = '700 8px ui-monospace, monospace';
        ctx.fillText(waypoint.label, 454, 118);
        ctx.fillText(`${waypoint.distNm.toFixed(1)} NM`, 454, 132);
      }

      panelCanvas.texture.needsUpdate = true;
    },
    dispose(): void {
      disposeObjectTree(group, mats.allMats);
      mats.dispose();
      panelCanvas.texture.dispose();
    },
  };
}

function addMfdWithBezel(
  parent: THREE.Object3D,
  screenMat: THREE.Material,
  bezelMat: THREE.Material,
  buttonMat: THREE.Material,
  x: number,
  y: number,
  z: number,
  rx: number,
  ry: number,
): void {
  const mfd = new THREE.Group();
  mfd.position.set(x, y, z);
  mfd.rotation.x = rx;
  mfd.rotation.y = ry;
  parent.add(mfd);

  addPart(mfd, new THREE.BoxGeometry(0.25, 0.25, 0.022), bezelMat, 0, 0, -0.014);
  addPart(mfd, new THREE.PlaneGeometry(0.205, 0.205), screenMat, 0, 0, 0.001);

  const btnGeo = new THREE.BoxGeometry(0.015, 0.015, 0.01);
  const btnMesh = new THREE.InstancedMesh(btnGeo, buttonMat, 20);
  const btnDummy = new THREE.Object3D();
  let btnIdx = 0;
  for (let i = -2; i <= 2; i++) {
    const off = i * 0.038;
    for (const [bx, by] of [
      [off, 0.114],
      [off, -0.114],
      [-0.114, off],
      [0.114, off],
    ] as const) {
      btnDummy.position.set(bx, by, -0.002);
      btnDummy.updateMatrix();
      btnMesh.setMatrixAt(btnIdx++, btnDummy.matrix);
    }
  }
  btnMesh.instanceMatrix.needsUpdate = true;
  btnMesh.computeBoundingSphere();
  mfd.add(btnMesh);
}

export function createJetCockpit(panelNormal?: THREE.Texture): CockpitInterior {
  const group = new THREE.Group();
  group.visible = false;

  const mats = createCockpitMatTracker(panelNormal);
  // Modern F-16 stealth composite + titanium canopy optics + tactical alert colors
  const compositeMat = mats.make(0x0c1118, 0.88, 0.12, 0.55, 0, 0, 0.08);
  const consoleMat = mats.make(0x161f2c, 0.72, 0.18, 0.65, 0x0f3b2a, 0.22, 0.06);
  const titaniumMat = mats.make(0x3b495e, 0.34, 0.72, 1.25, 0, 0, 0.09);
  const osbButtonMat = mats.make(0x2b394d, 0.55, 0.35, 0.8, 0x14532d, 0.32);
  const gripMat = mats.make(0x090c11, 0.78, 0.08, 0.55);
  const ejectYellowMat = mats.make(0xfacc15, 0.44, 0.14, 0.9);
  const accentMat = mats.make(0xf59e0b, 0.42, 0.22, 0.95, 0xb45309, 0.24);
  const rwrEyebrowMat = new THREE.MeshBasicMaterial({ color: 0x1e293b });
  const hudLensMat = new THREE.MeshBasicMaterial({
    color: 0x22c55e,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });

  // Narrow reclined fighter cockpit tub, sloping wrap-around side consoles & high sill rails
  addPart(group, new THREE.BoxGeometry(0.76, 0.08, 1.35), compositeMat, 0, 0.14, -2.95);
  const ftrConsoleGeo = new THREE.BoxGeometry(0.19, 0.24, 1.3);
  const ftrSillGeo = new THREE.BoxGeometry(0.055, 0.05, 1.55);
  addPart(group, ftrConsoleGeo, consoleMat, -0.3, 0.36, -2.95, 0, 0, 0.14);
  addPart(group, ftrConsoleGeo, consoleMat, 0.3, 0.36, -2.95, 0, 0, -0.14);
  addPart(group, ftrSillGeo, titaniumMat, -0.39, 0.56, -2.92);
  addPart(group, ftrSillGeo, titaniumMat, 0.39, 0.56, -2.92);

  // Sloped stealth glare shield, protruding nose cowl & center cockpit bulkhead
  addPart(group, new THREE.BoxGeometry(0.78, 0.4, 0.12), compositeMat, 0, 0.42, -3.44);
  addPart(group, new THREE.BoxGeometry(0.74, 0.042, 0.22), compositeMat, 0, 0.635, -3.42, -0.06, 0, 0);
  addPart(group, new THREE.BoxGeometry(0.84, 0.26, 1.35), consoleMat, 0, 0.36, -4.18, -0.18, 0, 0);

  // Frameless bubble canopy arch behind head (NO center windshield post!)
  const canopyStrutGeo = new THREE.BoxGeometry(0.04, 0.48, 0.055);
  addPart(group, canopyStrutGeo, titaniumMat, -0.4, 0.76, -2.26, -0.25, 0, 0.18);
  addPart(group, canopyStrutGeo, titaniumMat, 0.4, 0.76, -2.26, -0.25, 0, -0.18);
  addPart(group, new THREE.BoxGeometry(0.68, 0.04, 0.06), titaniumMat, 0, 1.0, -2.28);

  // Sculpted wide-angle F-16 HUD projector cradle, glowing collimator lens & dual titanium brackets
  addPart(group, new THREE.BoxGeometry(0.28, 0.055, 0.18), compositeMat, 0, 0.65, -3.35);
  addPart(group, new THREE.CircleGeometry(0.08, 20), hudLensMat, 0, 0.68, -3.34, -Math.PI / 2, 0, 0);
  const hudStrutGeo = new THREE.BoxGeometry(0.02, 0.24, 0.12);
  addPart(group, hudStrutGeo, titaniumMat, -0.175, 0.79, -3.32, -0.28, 0, 0);
  addPart(group, hudStrutGeo, titaniumMat, 0.175, 0.79, -3.32, -0.28, 0, 0);

  // RWR / Master Caution angled eyebrow warning bars flanking HUD base
  const rwrEyebrowGeo = new THREE.BoxGeometry(0.11, 0.024, 0.035);
  addPart(group, rwrEyebrowGeo, rwrEyebrowMat, -0.22, 0.64, -3.31, -0.35, 0.15, 0);
  addPart(group, rwrEyebrowGeo, rwrEyebrowMat, 0.22, 0.64, -3.31, -0.35, -0.15, 0);

  // Protruding Up-Front Controller (ICP) keypad block beneath HUD
  addPart(group, new THREE.BoxGeometry(0.165, 0.135, 0.075), compositeMat, 0, 0.56, -3.34, -0.14, 0, 0);

  // Yellow-and-black ejection seat handle peeking at lower center
  addPart(group, new THREE.BoxGeometry(0.075, 0.018, 0.02), ejectYellowMat, 0, 0.405, -3.2);
  addPart(group, new THREE.BoxGeometry(0.025, 0.02, 0.022), gripMat, 0, 0.405, -3.198);

  // Visible HOTAS right-hand side stick & left-hand AB slide throttle in lower viewport corners
  const stickPivot = new THREE.Group();
  stickPivot.position.set(0.25, 0.49, -2.97);
  addPart(stickPivot, new THREE.CylinderGeometry(0.017, 0.022, 0.15, 8), gripMat, 0, 0.07, 0);
  addPart(stickPivot, new THREE.BoxGeometry(0.04, 0.055, 0.05), gripMat, 0, 0.135, 0.004);
  addPart(stickPivot, new THREE.BoxGeometry(0.016, 0.016, 0.016), accentMat, 0, 0.16, -0.016);
  group.add(stickPivot);

  const throttlePivot = new THREE.Group();
  throttlePivot.position.set(-0.26, 0.515, -2.98);
  addPart(throttlePivot, new THREE.CylinderGeometry(0.014, 0.016, 0.08, 8), titaniumMat, 0, 0.02, 0);
  addPart(throttlePivot, new THREE.BoxGeometry(0.075, 0.046, 0.085), gripMat, 0.008, 0.055, 0);
  group.add(throttlePivot);

  // Dynamic fighter display canvases: Holographic HUD + DED Up-Front Controller + 2 Angled OSB MFDs
  const hudGlassCanvas = makePanelCanvas(256, 256);
  const icpCanvas = makePanelCanvas(256, 128);
  const leftMfdCanvas = makePanelCanvas(256, 256);
  const rightMfdCanvas = makePanelCanvas(256, 256);

  const hudGlassMat = new THREE.MeshBasicMaterial({
    map: hudGlassCanvas.texture,
    transparent: true,
    opacity: 0.94,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const icpMat = mats.makeDisplay(icpCanvas.texture);
  const leftMfdMat = mats.makeDisplay(leftMfdCanvas.texture);
  const rightMfdMat = mats.makeDisplay(rightMfdCanvas.texture);

  const jetHudGlass = addPart(group, new THREE.PlaneGeometry(0.32, 0.27), hudGlassMat, 0, 0.79, -3.31, -0.28, 0, 0);
  addPart(group, new THREE.PlaneGeometry(0.145, 0.095), icpMat, 0, 0.575, -3.298, -0.14, 0, 0);
  addMfdWithBezel(group, leftMfdMat, titaniumMat, osbButtonMat, -0.225, 0.46, -3.32, -0.1, 0.15);
  addMfdWithBezel(group, rightMfdMat, titaniumMat, osbButtonMat, 0.225, 0.46, -3.32, -0.1, -0.15);
  const jetCharm = buildCanopyCharm(group, titaniumMat, 0.155, 0.87, -3.22, 0xf59e0b);
  mats.bind(group);
  let lastJetMfdMs = -Infinity;
  let lastJetMfdAircraftId = '';

  return {
    group,
    hudOverlayMeshes: [jetHudGlass],
    setSimpleMode: mats.setSimpleMode,
    setNightGlow: mats.setNightGlow,
    update(
      state,
      input,
      targetAirfield,
      weapons,
      waypoint,
      nowMs,
      ambient,
      carrier,
      refuel,
      refreshPanels = true,
      forceRefresh = false,
    ): void {
      if (!group.visible) return;

      const pitchIn = input?.pitch ?? 0;
      const rollIn = input?.roll ?? 0;
      stickPivot.rotation.x = pitchIn * 0.25;
      stickPivot.rotation.z = -rollIn * 0.3;
      throttlePivot.position.z = -2.94 - state.throttle * 0.1;
      if (!refreshPanels) return;
      updateCockpitCharmMotion(jetCharm, state, input, nowMs, true);

      const threatActive = Boolean(weapons && (weapons.missileWarning || weapons.ciwsWarning));
      if (threatActive) {
        const blink = ((nowMs / 180) | 0) % 2 === 0;
        rwrEyebrowMat.color.setHex(blink ? 0xef4444 : 0x7f1d1d);
      } else if (state.afterburner) {
        rwrEyebrowMat.color.setHex(0xf59e0b);
      } else {
        rwrEyebrowMat.color.setHex(0x166534);
      }

      // 1. Wide-Angle Green F-16 HUD Combiner Glass
      const hCtx = hudGlassCanvas.ctx;
      if (hCtx) {
        hCtx.clearRect(0, 0, 256, 256);

        hCtx.save();
        hCtx.translate(128, 128);
        hCtx.rotate(-state.rollDeg * DEG2RAD);
        hCtx.translate(0, clamp(state.pitchDeg * 2.2, -90, 90));
        hCtx.strokeStyle = 'rgba(74, 222, 128, 0.92)';
        hCtx.lineWidth = 2;
        hCtx.beginPath();
        hCtx.moveTo(-88, 0);
        hCtx.lineTo(-22, 0);
        hCtx.moveTo(22, 0);
        hCtx.lineTo(88, 0);
        hCtx.stroke();

        hCtx.lineWidth = 1.4;
        for (const deg of [-15, 15, 30]) {
          const y = -deg * 2.2;
          hCtx.setLineDash(deg < 0 ? [5, 4] : []);
          hCtx.beginPath();
          hCtx.moveTo(-44, y);
          hCtx.lineTo(-18, y);
          hCtx.moveTo(18, y);
          hCtx.lineTo(44, y);
          hCtx.stroke();
        }
        hCtx.setLineDash([]);
        hCtx.restore();

        // FPM velocity vector & gun boresight cross
        const fpmY = clamp(128 + state.aoaDeg * 2.2, 68, 192);
        hCtx.strokeStyle = 'rgba(74, 222, 128, 0.95)';
        hCtx.lineWidth = 1.6;
        hCtx.beginPath();
        hCtx.arc(128, fpmY, 10, 0, Math.PI * 2);
        hCtx.moveTo(110, fpmY);
        hCtx.lineTo(118, fpmY);
        hCtx.moveTo(138, fpmY);
        hCtx.lineTo(146, fpmY);
        hCtx.moveTo(128, fpmY - 17);
        hCtx.lineTo(128, fpmY - 10);
        hCtx.stroke();

        hCtx.strokeStyle = 'rgba(74, 222, 128, 0.85)';
        hCtx.lineWidth = 1.5;
        hCtx.strokeRect(10, 112, 46, 24);
        hCtx.strokeRect(200, 112, 46, 24);
        hCtx.fillStyle = '#4ade80';
        hCtx.font = '700 14px ui-monospace, monospace';
        hCtx.textAlign = 'center';
        hCtx.textBaseline = 'middle';
        hCtx.fillText(String(Math.round(state.airspeedKnots)), 33, 124);
        hCtx.fillText(String(Math.round(state.altitudeFeet)), 223, 124);

        hCtx.font = '700 12px ui-monospace, monospace';
        hCtx.fillText(`${formatHeadingDeg(state.headingDeg)}°`, 128, 22);
        hCtx.fillText(`M${state.mach.toFixed(2)}  ${state.gForce.toFixed(1)}G`, 128, 232);
        if (state.afterburner) {
          hCtx.fillStyle = '#fbbf24';
          hCtx.fillText('AB', 33, 150);
        }
        if (state.fuel <= 0) {
          hCtx.fillStyle = '#f87171';
          hCtx.fillText('NO FUEL', 128, 206);
        } else if (state.fuel <= 0.2) {
          hCtx.fillStyle = '#fbbf24';
          hCtx.fillText(`BINGO ${Math.round(state.fuel * 100)}%`, 128, 206);
        }
        if (weapons?.lockedTargetId) {
          hCtx.fillStyle = weapons.lockStrength >= 0.98 ? '#f87171' : '#fbbf24';
          hCtx.fillText(weapons.lockStrength >= 0.98 ? 'SHOOT' : 'TRK', 223, 150);
        }
        hudGlassCanvas.texture.needsUpdate = true;
      }

      // Throttle auxiliary ICP + Left/Right MFD texture uploads to ~18 Hz while HUD stays 60 Hz
      if (
        !forceRefresh &&
        state.aircraftId === lastJetMfdAircraftId &&
        nowMs - lastJetMfdMs < 55 &&
        nowMs >= lastJetMfdMs
      ) {
        return;
      }
      lastJetMfdMs = nowMs;
      lastJetMfdAircraftId = state.aircraftId;

      // 2. Center ICP / DED Emerald Readout
      const iCtx = icpCanvas.ctx;
      if (iCtx) {
        iCtx.fillStyle = '#031209';
        iCtx.fillRect(0, 0, 256, 128);
        iCtx.strokeStyle = '#166534';
        iCtx.lineWidth = 3;
        iCtx.strokeRect(4, 4, 248, 120);

        iCtx.fillStyle = '#4ade80';
        iCtx.font = '700 20px ui-monospace, monospace';
        iCtx.textAlign = 'left';
        const ammoStr = weapons ? `AIM9 x${weapons.ammoRemaining}` : 'NAV';
        iCtx.fillText(`A-A  ${ammoStr}`, 16, 34);
        iCtx.fillStyle = threatActive ? '#fbbf24' : weapons?.turretMode === 'auto' ? '#67e8f9' : '#4ade80';
        const gunStr = String(weapons?.gunAmmoRemaining ?? 0);
        iCtx.fillText(`GUN ${gunStr}  FLR ${weapons?.flaresRemaining ?? 0}`, 16, 66);

        iCtx.fillStyle = state.fuel <= 0.2 ? '#fbbf24' : threatActive ? '#f87171' : '#4ade80';
        iCtx.fillText(
          threatActive
            ? '!! RWR THREAT !!'
            : state.fuel <= 0
              ? '!! FUEL EMPTY !!'
              : waypoint
                ? `STPT ${waypoint.label}`
                : `TAC ${getAirfieldAirportId(targetAirfield)}`,
          16,
          102,
        );
        icpCanvas.texture.needsUpdate = true;
      }

      // 3. Left MFD: Stores Management (SMS) & Engine/Fuel Bars
      const lCtx = leftMfdCanvas.ctx;
      if (lCtx) {
        lCtx.fillStyle = '#040a10';
        lCtx.fillRect(0, 0, 256, 256);

        lCtx.fillStyle = '#4ade80';
        lCtx.font = '700 12px ui-monospace, monospace';
        lCtx.textAlign = 'center';
        lCtx.fillText('SMS / ENGINE', 128, 22);

        // Delta F-16 planform wireframe & live missile station markers
        lCtx.strokeStyle = '#334155';
        lCtx.lineWidth = 2;
        lCtx.beginPath();
        lCtx.moveTo(82, 38);
        lCtx.lineTo(82, 128);
        lCtx.moveTo(22, 108);
        lCtx.lineTo(82, 66);
        lCtx.lineTo(142, 108);
        lCtx.closePath();
        lCtx.stroke();

        const stationCoords: readonly [number, number][] = [
          [20, 108],
          [144, 108],
          [42, 108],
          [122, 108],
          [60, 104],
          [104, 104],
        ];
        for (let i = 0; i < stationCoords.length; i++) {
          const [sx, sy] = stationCoords[i];
          const armed = !weapons || Boolean(weapons.ammoMask[i]);
          lCtx.fillStyle = armed ? '#4ade80' : '#334155';
          lCtx.fillRect(sx - 4, sy - 6, 8, 12);
        }
        // Dorsal turret diamond on fuselage spine
        lCtx.fillStyle = weapons?.turretFiring ? '#facc15' : weapons?.turretMode === 'auto' ? '#67e8f9' : '#94a3b8';
        lCtx.beginPath();
        lCtx.arc(82, 82, 5.5, 0, Math.PI * 2);
        lCtx.fill();

        // Engine RPM, G-LD, and FUEL vertical bars on right half
        const thrFrac = state.fuel <= 0 ? 0 : clamp(state.throttle, 0, 1);
        const jetFuelFrac = clamp(state.fuel, 0, 1);
        const jetFuelCol = getFuelColor(jetFuelFrac, refuel !== undefined && refuel.mode !== 'none');
        lCtx.fillStyle = '#0f172a';
        lCtx.fillRect(160, 44, 20, 96);
        lCtx.fillRect(190, 44, 20, 96);
        lCtx.fillRect(220, 44, 20, 96);
        lCtx.fillStyle = state.afterburner ? '#f59e0b' : '#4ade80';
        lCtx.fillRect(162, 138 - thrFrac * 90, 16, thrFrac * 90);
        lCtx.fillStyle = '#38bdf8';
        const gFrac = clamp(Math.abs(state.gForce) / 9, 0, 1);
        lCtx.fillRect(192, 138 - gFrac * 90, 16, gFrac * 90);
        lCtx.fillStyle = jetFuelCol;
        lCtx.fillRect(222, 138 - jetFuelFrac * 90, 16, jetFuelFrac * 90);

        lCtx.fillStyle = '#94a3b8';
        lCtx.font = '700 9.5px ui-monospace, monospace';
        lCtx.fillText('RPM', 170, 152);
        lCtx.fillText('G-LD', 200, 152);
        lCtx.fillStyle = jetFuelCol;
        lCtx.fillText('FUEL', 230, 152);

        lCtx.fillStyle = '#0b1522';
        lCtx.fillRect(14, 168, 228, 74);
        lCtx.textAlign = 'left';
        lCtx.font = '700 12.5px ui-monospace, monospace';
        lCtx.fillStyle = state.fuel <= 0 ? '#ef4444' : state.afterburner ? '#fbbf24' : '#4ade80';
        lCtx.fillText(
          `THR ${Math.round(thrFrac * 100)}% ${state.fuel <= 0 ? 'OUT' : state.afterburner ? 'AB' : 'MIL'}  FUEL ${Math.round(jetFuelFrac * 100)}%`,
          22,
          190,
        );
        lCtx.fillStyle = '#67e8f9';
        const mfdGun = String(weapons?.gunAmmoRemaining ?? 0);
        lCtx.fillText(`GUN ${mfdGun}  FLR ${weapons?.flaresRemaining ?? 0}`, 22, 212);
        if (weapons) {
          lCtx.fillStyle = weapons.lockedTargetId ? '#ef4444' : '#4ade80';
          lCtx.fillText(
            weapons.lockedTargetId
              ? `LOCK ${weapons.lockedTargetId.toUpperCase()} · K${weapons.kills}`
              : `TURRET ${weapons.turretMode.toUpperCase()} · SPLASH ${weapons.kills}`,
            22,
            232,
          );
        }
        leftMfdCanvas.texture.needsUpdate = true;
      }

      // 4. Right MFD: FCR / HSD Tactical Scope
      const rCtx = rightMfdCanvas.ctx;
      if (rCtx) {
        rCtx.fillStyle = '#040a10';
        rCtx.fillRect(0, 0, 256, 256);
        drawMiniRadar(rCtx, 128, 122, 100, state, targetAirfield, weapons, waypoint, ambient, carrier, false, refuel);
        rCtx.fillStyle = '#4ade80';
        rCtx.font = '700 11px ui-monospace, monospace';
        rCtx.textAlign = 'center';
        rCtx.fillText(
          waypoint
            ? `HSD · ${waypoint.label} ${waypoint.distNm.toFixed(1)}NM`
            : `FCR · ${getAirfieldAirportId(targetAirfield)}`,
          128,
          240,
        );
        rightMfdCanvas.texture.needsUpdate = true;
      }
    },
    dispose(): void {
      disposeObjectTree(group, mats.allMats);
      mats.dispose();
      hudGlassCanvas.texture.dispose();
      icpCanvas.texture.dispose();
      leftMfdCanvas.texture.dispose();
      rightMfdCanvas.texture.dispose();
    },
  };
}

export function createVtolCockpit(panelNormal?: THREE.Texture): CockpitInterior {
  const group = new THREE.Group();
  group.visible = false;

  const mats = createCockpitMatTracker(panelNormal);
  const compositeMat = mats.make(0x0b1017, 0.88, 0.14, 0.55, 0, 0, 0.08);
  const consoleMat = mats.make(0x151e2b, 0.68, 0.22, 0.7, 0x0c344c, 0.24, 0.06);
  const titaniumMat = mats.make(0x3b495e, 0.32, 0.74, 1.28, 0, 0, 0.09);
  const gripMat = mats.make(0x090c11, 0.78, 0.08, 0.55);
  const ejectYellowMat = mats.make(0xfacc15, 0.44, 0.14, 0.9);
  const hmdGlassMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.055,
    depthWrite: false,
  });

  // Cockpit tub, sloped side consoles, panoramic dash & forward nose
  addPart(group, new THREE.BoxGeometry(0.8, 0.08, 1.35), compositeMat, 0, 0.14, -2.82);
  const vtolConsoleGeo = new THREE.BoxGeometry(0.2, 0.24, 1.3);
  const vtolSillGeo = new THREE.BoxGeometry(0.055, 0.05, 1.5);
  addPart(group, vtolConsoleGeo, consoleMat, -0.32, 0.36, -2.82, 0, 0, 0.12);
  addPart(group, vtolConsoleGeo, consoleMat, 0.32, 0.36, -2.82, 0, 0, -0.12);
  addPart(group, vtolSillGeo, titaniumMat, -0.41, 0.57, -2.82);
  addPart(group, vtolSillGeo, titaniumMat, 0.41, 0.57, -2.82);
  addPart(group, new THREE.BoxGeometry(0.82, 0.38, 0.12), compositeMat, 0, 0.44, -3.32);
  addPart(group, new THREE.BoxGeometry(0.78, 0.04, 0.22), compositeMat, 0, 0.65, -3.3, -0.05, 0, 0);
  addPart(group, new THREE.BoxGeometry(0.88, 0.24, 1.3), consoleMat, 0, 0.36, -4.05, -0.18, 0, 0);

  // Stealth canopy bow arch framing F-35B panoramic view
  const vtolArchGeo = new THREE.BoxGeometry(0.04, 0.48, 0.055);
  addPart(group, vtolArchGeo, titaniumMat, -0.41, 0.78, -2.18, -0.24, 0, 0.18);
  addPart(group, vtolArchGeo, titaniumMat, 0.41, 0.78, -2.18, -0.24, 0, -0.18);
  addPart(group, new THREE.BoxGeometry(0.68, 0.04, 0.06), titaniumMat, 0, 1.02, -2.2);

  // Animated right-hand side-stick & STOVL throttle
  const vtolStickPivot = new THREE.Group();
  vtolStickPivot.position.set(0.31, 0.45, -2.92);
  addPart(vtolStickPivot, new THREE.BoxGeometry(0.036, 0.14, 0.04), gripMat, 0, 0.07, 0, 0.16, 0, -0.05);
  group.add(vtolStickPivot);
  const thrBlock = addPart(group, new THREE.BoxGeometry(0.075, 0.055, 0.1), gripMat, -0.31, 0.49, -2.96);
  addPart(group, new THREE.BoxGeometry(0.05, 0.04, 0.05), ejectYellowMat, 0, 0.2, -3.02);

  // Panoramic F-35 Glass Display (PCD) + Helmet HMD HUD
  const pcdCanvas = makePanelCanvas(512, 224);
  const pcdMat = mats.makeDisplay(pcdCanvas.texture);
  addPart(group, new THREE.BoxGeometry(0.68, 0.29, 0.02), consoleMat, 0, 0.47, -3.24, -0.22, 0, 0);
  addPart(group, new THREE.PlaneGeometry(0.64, 0.25), pcdMat, 0, 0.47, -3.225, -0.22, 0, 0);

  const hudCanvas = makePanelCanvas(256, 192);
  const hudMat = new THREE.MeshBasicMaterial({
    map: hudCanvas.texture,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const vtolHmdGlass = addPart(group, new THREE.PlaneGeometry(0.32, 0.24), hmdGlassMat, 0, 0.78, -3.26, -0.18, 0, 0);
  const vtolHudGlass = addPart(group, new THREE.PlaneGeometry(0.28, 0.21), hudMat, 0, 0.78, -3.255, -0.18, 0, 0);
  const vtolCharm = buildCanopyCharm(group, titaniumMat, 0.155, 0.89, -3.18, 0x38bdf8);
  mats.bind(group);
  let lastPcdMs = -Infinity;
  let lastPcdAircraftId = '';

  return {
    group,
    hudOverlayMeshes: [vtolHmdGlass, vtolHudGlass],
    setSimpleMode: mats.setSimpleMode,
    setNightGlow: mats.setNightGlow,
    update(
      state,
      input,
      targetAirfield,
      weapons,
      waypoint,
      nowMs,
      ambient,
      carrier,
      refuel,
      refreshPanels = true,
      forceRefresh = false,
    ): void {
      if (!group.visible) return;
      vtolStickPivot.rotation.x = (input?.pitch ?? 0) * 0.22;
      vtolStickPivot.rotation.z = -(input?.roll ?? 0) * 0.26;
      thrBlock.position.z = -2.86 - state.throttle * 0.2;
      if (!refreshPanels) return;
      updateCockpitCharmMotion(vtolCharm, state, input, nowMs, true);

      const nozDeg = Math.round(state.nozzleDeg ?? 0);
      const inHoverMode = nozDeg >= 25;

      // 1. Wide HMD / HUD combiner
      const hCtx = hudCanvas.ctx;
      if (hCtx) {
        hCtx.clearRect(0, 0, 256, 192);
        hCtx.strokeStyle = '#67e8f9';
        hCtx.fillStyle = '#67e8f9';
        hCtx.lineWidth = 2;

        // Dynamic pitching & rolling HMD horizon pitch ladder
        const cy = 96;
        const rollRad = -state.rollDeg * DEG2RAD;
        const pitchPx = clamp(state.pitchDeg * 2.2, -46, 46);
        hCtx.save();
        hCtx.translate(128, cy);
        hCtx.rotate(rollRad);
        hCtx.beginPath();
        hCtx.moveTo(-78, pitchPx);
        hCtx.lineTo(-18, pitchPx);
        hCtx.moveTo(18, pitchPx);
        hCtx.lineTo(78, pitchPx);
        for (const deg of [-10, 10]) {
          const ly = pitchPx - deg * 2.2;
          if (Math.abs(ly) > 58) continue;
          hCtx.moveTo(-42, ly);
          hCtx.lineTo(-20, ly);
          hCtx.moveTo(20, ly);
          hCtx.lineTo(42, ly);
        }
        hCtx.stroke();
        hCtx.restore();
        hCtx.beginPath();
        hCtx.arc(128, cy, 6, 0, Math.PI * 2);
        hCtx.stroke();

        hCtx.font = '700 16px ui-monospace, monospace';
        hCtx.textAlign = 'left';
        hCtx.fillText(`${Math.round(state.airspeedKnots)}`, 14, 48);
        hCtx.textAlign = 'right';
        hCtx.fillText(`${Math.round(state.altitudeFeet)}`, 242, 48);

        hCtx.font = '700 13px ui-monospace, monospace';
        hCtx.textAlign = 'left';
        hCtx.fillStyle = inHoverMode ? '#fbbf24' : '#4ade80';
        hCtx.fillText(`NOZ ${nozDeg}°`, 14, 174);
        hCtx.textAlign = 'center';
        if (state.fuel <= 0) {
          hCtx.fillStyle = '#f87171';
          hCtx.fillText('NO FUEL', 128, 152);
        } else if (state.fuel <= 0.2) {
          hCtx.fillStyle = '#fbbf24';
          hCtx.fillText(`BINGO ${Math.round(state.fuel * 100)}%`, 128, 152);
        }
        hCtx.textAlign = 'right';
        hCtx.fillStyle = '#67e8f9';
        hCtx.fillText(`M${state.mach.toFixed(2)}  ${state.gForce.toFixed(1)}G`, 242, 174);

        if (inHoverMode) {
          // Hover velocity vector cue projected into heading-aligned aircraft axes
          const hRad = state.headingDeg * DEG2RAD;
          const sinH = Math.sin(hRad);
          const cosH = Math.cos(hRad);
          const vRight = state.velocity.x * cosH + state.velocity.z * sinH;
          const vFwd = state.velocity.x * sinH - state.velocity.z * cosH;
          const vx = clamp(vRight * 2.2, -45, 45);
          const vz = clamp(-vFwd * 2.2, -32, 32);
          hCtx.strokeStyle = '#4ade80';
          hCtx.beginPath();
          hCtx.arc(128 + vx, cy + vz, 9, 0, Math.PI * 2);
          hCtx.stroke();
        }
        hudCanvas.texture.needsUpdate = true;
      }

      // Throttle Panoramic Cockpit Display (PCD) uploads to ~18 Hz while HMD stays 60 Hz
      if (!forceRefresh && state.aircraftId === lastPcdAircraftId && nowMs - lastPcdMs < 55 && nowMs >= lastPcdMs) {
        return;
      }
      lastPcdMs = nowMs;
      lastPcdAircraftId = state.aircraftId;

      // 2. Panoramic Cockpit Display (PCD): Left STOVL/Engine, Center SMS, Right Radar
      const pCtx = pcdCanvas.ctx;
      if (pCtx) {
        pCtx.fillStyle = '#040a12';
        pCtx.fillRect(0, 0, 512, 224);
        pCtx.strokeStyle = '#1e293b';
        pCtx.lineWidth = 2;
        pCtx.strokeRect(4, 4, 504, 216);
        pCtx.beginPath();
        pCtx.moveTo(170, 8);
        pCtx.lineTo(170, 216);
        pCtx.moveTo(320, 8);
        pCtx.lineTo(320, 216);
        pCtx.stroke();

        // Left pane: STOVL nozzle vector dial & lift fan status
        pCtx.fillStyle = '#67e8f9';
        pCtx.font = '700 12px ui-monospace, monospace';
        pCtx.textAlign = 'center';
        pCtx.fillText('STOVL VECTOR', 85, 24);

        const arcCx = 85;
        const arcCy = 86;
        pCtx.strokeStyle = '#334155';
        pCtx.lineWidth = 5;
        pCtx.beginPath();
        pCtx.arc(arcCx, arcCy, 38, 0, Math.PI * 0.5);
        pCtx.stroke();

        const nozRad = clamp(nozDeg, 0, 90) * DEG2RAD;
        pCtx.strokeStyle = inHoverMode ? '#fbbf24' : '#4ade80';
        pCtx.beginPath();
        pCtx.arc(arcCx, arcCy, 38, 0, nozRad);
        pCtx.stroke();

        pCtx.strokeStyle = '#f8fafc';
        pCtx.lineWidth = 3;
        pCtx.beginPath();
        pCtx.moveTo(arcCx, arcCy);
        pCtx.lineTo(arcCx + Math.cos(nozRad) * 34, arcCy + Math.sin(nozRad) * 34);
        pCtx.stroke();

        pCtx.fillStyle = inHoverMode ? '#fbbf24' : '#4ade80';
        pCtx.font = '700 18px ui-monospace, monospace';
        pCtx.fillText(`${nozDeg}°`, 85, 152);
        pCtx.font = '700 11px ui-monospace, monospace';
        pCtx.fillStyle = state.afterburner ? '#fbbf24' : '#94a3b8';
        pCtx.fillText(`THR ${Math.round(state.throttle * 100)}% ${state.afterburner ? 'AB' : 'DRY'}`, 85, 176);
        pCtx.fillStyle = nozDeg > 15 ? '#4ade80' : '#64748b';
        pCtx.fillText(nozDeg > 15 ? 'LIFT FAN: OPEN' : 'LIFT FAN: STOWED', 85, 198);

        // Center pane: Weapons, Fuel & Systems
        const vtolFuelFrac = clamp(state.fuel, 0, 1);
        const vtolFuelCol = getFuelColor(vtolFuelFrac, refuel !== undefined && refuel.mode !== 'none');
        pCtx.fillStyle = '#67e8f9';
        pCtx.font = '700 12px ui-monospace, monospace';
        pCtx.fillText('SMS / TACTICAL', 245, 24);
        pCtx.font = '700 13px ui-monospace, monospace';
        pCtx.textAlign = 'left';
        pCtx.fillStyle = '#4ade80';
        pCtx.fillText(`AIM-9X: ${weapons?.ammoRemaining ?? 4}`, 184, 52);
        pCtx.fillStyle = weapons?.turretMode === 'auto' ? '#67e8f9' : '#94a3b8';
        pCtx.fillText(
          `GUN: ${weapons?.gunAmmoRemaining ?? 150} (${weapons?.turretMode === 'auto' ? 'A' : 'M'})`,
          184,
          76,
        );
        pCtx.fillStyle = '#4ade80';
        pCtx.fillText(`FLARES: ${weapons?.flaresRemaining ?? 12}`, 184, 100);
        pCtx.fillStyle = vtolFuelCol;
        pCtx.fillText(`FUEL: ${Math.round(vtolFuelFrac * 100)}%`, 184, 126);
        drawFuelBar(pCtx, 184, 134, 122, 8, vtolFuelFrac, vtolFuelCol, '#0f172a');
        pCtx.fillStyle = weapons?.lockedTargetId ? '#f87171' : '#4ade80';
        pCtx.fillText(
          weapons?.lockedTargetId ? `LOCK ${weapons.lockedTargetId.toUpperCase()}` : 'SEEK: SCAN',
          184,
          164,
        );
        pCtx.fillStyle = '#cbd5e1';
        pCtx.fillText(waypoint ? `WPT: ${waypoint.label}` : `TAC: ${getAirfieldAirportId(targetAirfield)}`, 184, 196);

        // Right pane: HSD Radar
        drawMiniRadar(pCtx, 416, 112, 86, state, targetAirfield, weapons, waypoint, ambient, carrier, false, refuel);
        if (input && input.brake) {
          pCtx.fillStyle = '#fbbf24';
          pCtx.font = '700 10px ui-monospace, monospace';
          pCtx.textAlign = 'right';
          pCtx.fillText('BRK', 498, 24);
        }
        pcdCanvas.texture.needsUpdate = true;
      }
    },
    dispose(): void {
      disposeObjectTree(group, mats.allMats);
      mats.dispose();
      pcdCanvas.texture.dispose();
      hudCanvas.texture.dispose();
    },
  };
}
