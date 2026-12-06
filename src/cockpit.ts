import * as THREE from 'three';
import type { AmbientState } from './ambient';
import { CARRIER_ID, type CarrierState } from './carrier';
import { clamp, DEG2RAD, RAD2DEG } from './math';
import type { ControlInput, FlightState } from './physics';
import { AIRFIELDS, type AirfieldDef } from './terrain';
import type { WeaponSystemState } from './weapons';

export interface CockpitWaypointInfo {
  label: string;
  x: number;
  z: number;
  bearingDeg: number;
  distNm: number;
}

export interface CockpitInterior {
  group: THREE.Group;
  update(
    state: FlightState,
    input: ControlInput | undefined,
    targetAirfield: AirfieldDef,
    weapons: WeaponSystemState | undefined,
    waypoint: CockpitWaypointInfo | undefined,
    simpleGraphics: boolean,
    nowMs: number,
    ambient?: AmbientState,
    carrier?: CarrierState,
  ): void;
  dispose(): void;
}

function makePanelCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  texture: THREE.CanvasTexture;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { canvas, ctx, texture };
}

function addPart(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.rotation.x = rx;
  mesh.rotation.y = ry;
  mesh.rotation.z = rz;
  parent.add(mesh);
  return mesh;
}

function drawMiniHorizon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  pitchDeg: number,
  rollDeg: number,
): void {
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  ctx.translate(cx, cy);
  ctx.rotate((-rollDeg * Math.PI) / 180);
  const pitchOffset = clamp(pitchDeg * 2.4, -h * 0.45, h * 0.45);
  ctx.translate(0, pitchOffset);

  ctx.fillStyle = '#0284c7';
  ctx.fillRect(-w, -h * 1.5, w * 2, h * 1.5);
  ctx.fillStyle = '#78350f';
  ctx.fillRect(-w, 0, w * 2, h * 1.5);

  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-w, 0);
  ctx.lineTo(w, 0);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(248, 250, 252, 0.78)';
  ctx.lineWidth = 1.2;
  for (const deg of [-20, -10, 10, 20]) {
    const py = -deg * 2.4;
    const hw = Math.abs(deg) === 10 ? 16 : 24;
    ctx.beginPath();
    ctx.moveTo(-hw, py);
    ctx.lineTo(hw, py);
    ctx.stroke();
  }
  ctx.restore();

  // Fixed center aircraft reticle
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(cx - 22, cy);
  ctx.lineTo(cx - 7, cy);
  ctx.lineTo(cx, cy + 5);
  ctx.lineTo(cx + 7, cy);
  ctx.lineTo(cx + 22, cy);
  ctx.stroke();
}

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
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#061522';
  ctx.fill();
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.clip();

  // Range circles
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.2)';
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

  const projectPt = (wx: number, wz: number): [number, number] => {
    const dx = wx - state.position.x;
    const dz = wz - state.position.z;
    const rx = dx * cosH + dz * sinH;
    const ry = -dx * sinH + dz * cosH;
    return [cx + rx * pxPerM, cy + ry * pxPerM];
  };

  // Airfields
  for (const af of AIRFIELDS) {
    const [ax, ay] = projectPt(af.cx, af.cz);
    ctx.fillStyle = af.id === targetAirfield.id ? '#4ade80' : '#94a3b8';
    ctx.fillRect(ax - 4, ay - 4, 8, 8);
    ctx.font = '700 10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(af.id, ax, ay + 12);
  }
  if (carrier) {
    const [cxPt, cyPt] = projectPt(carrier.position.x, carrier.position.z);
    ctx.fillStyle = targetAirfield.id === CARRIER_ID ? '#4ade80' : '#38bdf8';
    ctx.fillRect(cxPt - 3, cyPt - 5, 6, 10);
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(CARRIER_ID, cxPt, cyPt + 13);
  }

  // Waypoint route line
  if (waypoint) {
    const [wx, wy] = projectPt(waypoint.x, waypoint.z);
    ctx.strokeStyle = 'rgba(232, 121, 249, 0.75)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(wx, wy);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#e879f9';
    ctx.beginPath();
    ctx.arc(wx, wy, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Targets for Jet
  if (weapons && state.aircraftId === 'jet') {
    for (const t of weapons.targets) {
      if (!t.alive) continue;
      const [tx, ty] = projectPt(t.position.x, t.position.z);
      const locked = t.id === weapons.lockedTargetId;
      ctx.fillStyle = locked ? '#ef4444' : t.kind === 'drone' ? '#fb923c' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(tx, ty, locked ? 4 : 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Ambient traffic diamonds
  if (ambient?.enabled) {
    ctx.strokeStyle = '#67e8f9';
    ctx.lineWidth = 1.4;
    for (const t of ambient.traffic) {
      const [tx, ty] = projectPt(t.position.x, t.position.z);
      ctx.beginPath();
      ctx.moveTo(tx, ty - 4);
      ctx.lineTo(tx + 4, ty);
      ctx.lineTo(tx, ty + 4);
      ctx.lineTo(tx - 4, ty);
      ctx.closePath();
      ctx.stroke();
    }
  }

  // Ownship triangle
  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 6);
  ctx.lineTo(cx + 4.5, cy + 5);
  ctx.lineTo(cx - 4.5, cy + 5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function createPropCockpit(): CockpitInterior {
  const group = new THREE.Group();
  group.visible = false;

  const dashMat = new THREE.MeshLambertMaterial({ color: 0x161d26 });
  const trimMat = new THREE.MeshLambertMaterial({ color: 0x263140 });
  const pillarMat = new THREE.MeshLambertMaterial({ color: 0xd8dee6 });
  const leatherMat = new THREE.MeshLambertMaterial({ color: 0x1f252d });
  const woodAccentMat = new THREE.MeshLambertMaterial({ color: 0x6b4728 });
  const chromeMat = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });
  const throttleKnobMat = new THREE.MeshLambertMaterial({ color: 0xdc2626 });

  const disposables: Array<{ dispose(): void }> = [
    dashMat,
    trimMat,
    pillarMat,
    leatherMat,
    woodAccentMat,
    chromeMat,
    throttleKnobMat,
  ];
  const regGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };

  // Cabin floor, side door sills, lower firewall & glare-shield coaming (positioned around eye [0, 0.44, -0.52])
  addPart(group, regGeo(new THREE.BoxGeometry(1.06, 0.06, 1.35)), dashMat, 0, -0.22, -0.55);
  addPart(group, regGeo(new THREE.BoxGeometry(0.06, 0.56, 1.35)), trimMat, -0.53, 0.04, -0.55);
  addPart(group, regGeo(new THREE.BoxGeometry(0.06, 0.56, 1.35)), trimMat, 0.53, 0.04, -0.55);
  // Warm side trim sills like MSFS King Air / Cessna interior
  addPart(group, regGeo(new THREE.BoxGeometry(0.08, 0.05, 1.25)), woodAccentMat, -0.50, 0.30, -0.55);
  addPart(group, regGeo(new THREE.BoxGeometry(0.08, 0.05, 1.25)), woodAccentMat, 0.50, 0.30, -0.55);

  // Instrument panel backing & overhanging curved glareshield
  addPart(group, regGeo(new THREE.BoxGeometry(1.02, 0.34, 0.10)), dashMat, 0, 0.16, -1.06);
  addPart(group, regGeo(new THREE.BoxGeometry(1.04, 0.045, 0.24)), leatherMat, 0, 0.34, -1.03, -0.06, 0, 0);

  // Windshield A-pillars, center post + overhead brow & magnetic compass (matches reference Image 2!)
  addPart(group, regGeo(new THREE.BoxGeometry(0.055, 0.46, 0.055)), pillarMat, -0.49, 0.51, -0.94, 0.56, 0, -0.14);
  addPart(group, regGeo(new THREE.BoxGeometry(0.055, 0.46, 0.055)), pillarMat, 0.49, 0.51, -0.94, 0.56, 0, 0.14);
  addPart(group, regGeo(new THREE.BoxGeometry(0.04, 0.46, 0.045)), pillarMat, 0, 0.52, -0.95, 0.56, 0, 0);
  addPart(group, regGeo(new THREE.BoxGeometry(1.04, 0.06, 0.52)), pillarMat, 0, 0.69, -0.60);
  // Side window divider posts
  addPart(group, regGeo(new THREE.BoxGeometry(0.045, 0.42, 0.05)), pillarMat, -0.51, 0.49, -0.42, 0, 0, -0.1);
  addPart(group, regGeo(new THREE.BoxGeometry(0.045, 0.42, 0.05)), pillarMat, 0.51, 0.49, -0.42, 0, 0, 0.1);
  // Magnetic compass housing on top center post + resting wipers
  addPart(group, regGeo(new THREE.BoxGeometry(0.075, 0.055, 0.065)), dashMat, 0, 0.63, -0.82);
  addPart(group, regGeo(new THREE.BoxGeometry(0.012, 0.24, 0.012)), dashMat, -0.06, 0.42, -1.03, 0.54, 0, -0.34);
  addPart(group, regGeo(new THREE.BoxGeometry(0.012, 0.24, 0.012)), dashMat, 0.06, 0.42, -1.03, 0.54, 0, -0.28);

  // Dual G1000 Glass Avionics Screens (PFD left + MFD right)
  const pfdCanvas = makePanelCanvas(320, 220);
  const mfdCanvas = makePanelCanvas(320, 220);
  disposables.push(pfdCanvas.texture, mfdCanvas.texture);

  const pfdMat = new THREE.MeshBasicMaterial({ map: pfdCanvas.texture });
  const mfdMat = new THREE.MeshBasicMaterial({ map: mfdCanvas.texture });
  disposables.push(pfdMat, mfdMat);

  addPart(group, regGeo(new THREE.PlaneGeometry(0.32, 0.21)), pfdMat, -0.21, 0.21, -1.005);
  addPart(group, regGeo(new THREE.PlaneGeometry(0.32, 0.21)), mfdMat, 0.18, 0.21, -1.005);

  // Illuminated standby attitude indicator & bezels
  addPart(group, regGeo(new THREE.BoxGeometry(0.34, 0.23, 0.015)), trimMat, -0.21, 0.21, -1.014);
  addPart(group, regGeo(new THREE.BoxGeometry(0.34, 0.23, 0.015)), trimMat, 0.18, 0.21, -1.014);

  // Animated twin-horn Yokes (pilot left + co-pilot right, matching MSFS interior)
  function createYokeAssembly(xPos: number): { slide: THREE.Group; wheel: THREE.Group } {
    const slide = new THREE.Group();
    slide.position.set(xPos, 0.05, -0.88);
    group.add(slide);

    addPart(slide, regGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.28, 10)), chromeMat, 0, 0, -0.10, Math.PI / 2);
    const wheel = new THREE.Group();
    wheel.position.set(0, 0, 0.04);
    slide.add(wheel);

    addPart(wheel, regGeo(new THREE.BoxGeometry(0.24, 0.032, 0.028)), leatherMat, 0, -0.02, 0);
    addPart(wheel, regGeo(new THREE.BoxGeometry(0.032, 0.13, 0.03)), leatherMat, -0.115, 0.03, 0, 0, 0, 0.12);
    addPart(wheel, regGeo(new THREE.BoxGeometry(0.032, 0.13, 0.03)), leatherMat, 0.115, 0.03, 0, 0, 0, -0.12);
    addPart(wheel, regGeo(new THREE.BoxGeometry(0.08, 0.05, 0.034)), dashMat, 0, -0.01, 0.005);
    return { slide, wheel };
  }

  const leftYoke = createYokeAssembly(-0.22);
  const rightYoke = createYokeAssembly(0.22);

  // Center throttle & flaps quadrant
  addPart(group, regGeo(new THREE.BoxGeometry(0.14, 0.12, 0.22)), trimMat, 0.02, -0.02, -0.88);
  const throttleRod = new THREE.Group();
  throttleRod.position.set(0.0, 0.03, -0.94);
  addPart(throttleRod, regGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.12, 8)), chromeMat, 0, 0, 0.06, Math.PI / 2);
  addPart(throttleRod, regGeo(new THREE.SphereGeometry(0.02, 10, 8)), throttleKnobMat, 0, 0, 0.12);
  group.add(throttleRod);

  const flapsLever = new THREE.Group();
  flapsLever.position.set(0.055, 0.04, -0.86);
  addPart(flapsLever, regGeo(new THREE.BoxGeometry(0.012, 0.08, 0.014)), chromeMat, 0, 0.03, 0);
  addPart(flapsLever, regGeo(new THREE.BoxGeometry(0.024, 0.018, 0.024)), pillarMat, 0, 0.07, 0);
  group.add(flapsLever);

  let lastDrawAt = 0;

  return {
    group,
    update(state, input, targetAirfield, _weapons, waypoint, simpleGraphics, nowMs, ambient, carrier): void {
      if (!group.visible) return;

      // Animate flight yokes & center pedestal controls smoothly every frame
      const pitchIn = input?.pitch ?? 0;
      const rollIn = input?.roll ?? 0;
      leftYoke.slide.position.z = -0.88 + pitchIn * 0.055;
      leftYoke.wheel.rotation.z = -rollIn * 0.65;
      rightYoke.slide.position.z = -0.88 + pitchIn * 0.055;
      rightYoke.wheel.rotation.z = -rollIn * 0.65;
      throttleRod.position.z = -0.90 - state.throttle * 0.07;
      flapsLever.rotation.x = -0.35 + state.flaps * 0.85;

      const intervalMs = simpleGraphics ? 42 : 16;
      if (nowMs - lastDrawAt < intervalMs) return;
      lastDrawAt = nowMs;

      // Render PFD screen
      const pCtx = pfdCanvas.ctx;
      if (pCtx) {
        pCtx.fillStyle = '#070e18';
      pCtx.fillRect(0, 0, 320, 220);
      drawMiniHorizon(pCtx, 48, 18, 224, 152, state.pitchDeg, state.rollDeg);

      // PFD Speed & Alt strips
      pCtx.fillStyle = 'rgba(11, 18, 28, 0.86)';
      pCtx.fillRect(4, 18, 42, 152);
      pCtx.fillRect(274, 18, 42, 152);
      pCtx.fillStyle = '#67e8f9';
      pCtx.font = '700 13px ui-monospace, monospace';
      pCtx.textAlign = 'center';
      pCtx.fillText(String(Math.round(state.airspeedKnots)), 25, 96);
      pCtx.fillText(String(Math.round(state.altitudeFeet)), 295, 96);
      pCtx.fillStyle = '#94a3b8';
      pCtx.font = '700 9px ui-monospace, monospace';
      pCtx.fillText('IAS', 25, 32);
      pCtx.fillText('ALT', 295, 32);

      // Bottom Heading & VSI bar
      pCtx.fillStyle = '#0f172a';
      pCtx.fillRect(4, 176, 312, 38);
      pCtx.fillStyle = '#f8fafc';
      pCtx.font = '700 14px ui-monospace, monospace';
      const hdgNum = Math.round(((state.headingDeg % 360) + 360) % 360) || 360;
      pCtx.fillText(`HDG ${String(hdgNum).padStart(3, '0')}°`, 96, 200);
      const vsi = Math.round(state.vsiFpm / 10) * 10;
      pCtx.fillStyle = vsi >= 0 ? '#4ade80' : '#fbbf24';
      pCtx.fillText(`VS ${vsi >= 0 ? '+' : ''}${vsi}`, 232, 200);
      pfdCanvas.texture.needsUpdate = true;
      }

      // Render MFD screen (Moving Map + Engine / Flaps / Trim)
      const mCtx = mfdCanvas.ctx;
      if (mCtx) {
      mCtx.fillStyle = '#070e18';
      mCtx.fillRect(0, 0, 320, 220);
      drawMiniRadar(mCtx, 110, 110, 92, state, targetAirfield, undefined, waypoint, ambient, carrier);

      mCtx.fillStyle = '#0f172a';
      mCtx.fillRect(216, 12, 94, 196);
      mCtx.fillStyle = '#94a3b8';
      mCtx.font = '700 10px ui-monospace, monospace';
      mCtx.textAlign = 'left';
      mCtx.fillText('ENGINE', 224, 28);
      mCtx.fillStyle = '#4ade80';
      mCtx.font = '700 15px ui-monospace, monospace';
      mCtx.fillText(`${Math.round(state.throttle * 100)}%`, 224, 48);

      mCtx.fillStyle = '#94a3b8';
      mCtx.font = '700 10px ui-monospace, monospace';
      mCtx.fillText('FLAPS', 224, 78);
      mCtx.fillStyle = state.flaps > 0.5 ? '#fbbf24' : '#e2e8f0';
      mCtx.font = '700 13px ui-monospace, monospace';
      mCtx.fillText(state.flaps > 0.5 ? 'DOWN 30°' : 'UP 0°', 224, 96);

      mCtx.fillStyle = '#94a3b8';
      mCtx.font = '700 10px ui-monospace, monospace';
      mCtx.fillText('AGL', 224, 126);
      mCtx.fillStyle = '#67e8f9';
      mCtx.font = '700 13px ui-monospace, monospace';
      mCtx.fillText(`${Math.round(state.aglFeet)} FT`, 224, 144);

      if (waypoint) {
        mCtx.fillStyle = '#e879f9';
        mCtx.font = '700 10px ui-monospace, monospace';
        mCtx.fillText(waypoint.label, 224, 176);
        mCtx.fillText(`${waypoint.distNm.toFixed(1)} NM`, 224, 192);
      }
      mfdCanvas.texture.needsUpdate = true;
      }
    },
    dispose(): void {
      for (const d of disposables) d.dispose();
    },
  };
}

export function createJetCockpit(): CockpitInterior {
  const group = new THREE.Group();
  group.visible = false;

  const tubMat = new THREE.MeshLambertMaterial({ color: 0x151b24 });
  const panelMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const railMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
  const gripMat = new THREE.MeshLambertMaterial({ color: 0x0f172a });
  const accentMat = new THREE.MeshLambertMaterial({ color: 0xf59e0b });

  const disposables: Array<{ dispose(): void }> = [tubMat, panelMat, railMat, gripMat, accentMat];
  const regGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };

  // F-16 Cockpit Tub, Side Consoles & Canopy Sill Rails (eye is at [0, 0.76, -2.68])
  addPart(group, regGeo(new THREE.BoxGeometry(0.92, 0.08, 1.4)), tubMat, 0, 0.10, -2.95);
  // Forward nose deck sloping down from glareshield toward radome when fwdBody cylinder is hidden
  addPart(group, regGeo(new THREE.BoxGeometry(0.90, 0.32, 1.45)), railMat, 0, 0.30, -4.22, -0.18, 0, 0);
  addPart(group, regGeo(new THREE.BoxGeometry(0.18, 0.34, 1.35)), panelMat, -0.37, 0.30, -2.95);
  addPart(group, regGeo(new THREE.BoxGeometry(0.18, 0.34, 1.35)), panelMat, 0.37, 0.30, -2.95);
  addPart(group, regGeo(new THREE.BoxGeometry(0.05, 0.05, 1.55)), railMat, -0.45, 0.50, -2.90);
  addPart(group, regGeo(new THREE.BoxGeometry(0.05, 0.05, 1.55)), railMat, 0.45, 0.50, -2.90);

  // Instrument panel, center pedestal, and sloped glareshield
  addPart(group, regGeo(new THREE.BoxGeometry(0.84, 0.40, 0.12)), tubMat, 0, 0.42, -3.52);
  addPart(group, regGeo(new THREE.BoxGeometry(0.86, 0.05, 0.24)), gripMat, 0, 0.62, -3.48, -0.08, 0, 0);

  // Subtle curved canopy bow arch behind pilot seat so side/aft views look framed
  addPart(group, regGeo(new THREE.BoxGeometry(0.04, 0.46, 0.06)), railMat, -0.44, 0.72, -2.18, -0.25, 0, 0.16);
  addPart(group, regGeo(new THREE.BoxGeometry(0.04, 0.46, 0.06)), railMat, 0.44, 0.72, -2.18, -0.25, 0, -0.16);

  // Animated HOTAS side-stick (right) and throttle quadrant (left)
  const stickPivot = new THREE.Group();
  stickPivot.position.set(0.28, 0.46, -3.02);
  addPart(stickPivot, regGeo(new THREE.CylinderGeometry(0.016, 0.02, 0.15, 8)), gripMat, 0, 0.075, 0);
  addPart(stickPivot, regGeo(new THREE.BoxGeometry(0.036, 0.05, 0.045)), gripMat, 0, 0.14, 0.005);
  addPart(stickPivot, regGeo(new THREE.BoxGeometry(0.018, 0.018, 0.015)), accentMat, 0, 0.16, -0.015);
  group.add(stickPivot);

  const throttlePivot = new THREE.Group();
  throttlePivot.position.set(-0.34, 0.48, -2.98);
  addPart(throttlePivot, regGeo(new THREE.BoxGeometry(0.065, 0.045, 0.08)), gripMat, 0, 0.03, 0);
  group.add(throttlePivot);

  // Live HUD Combiner Glass + Left & Right MFDs
  const hudGlassCanvas = makePanelCanvas(256, 256);
  const leftMfdCanvas = makePanelCanvas(256, 256);
  const rightMfdCanvas = makePanelCanvas(256, 256);
  disposables.push(hudGlassCanvas.texture, leftMfdCanvas.texture, rightMfdCanvas.texture);

  const hudGlassMat = new THREE.MeshBasicMaterial({
    map: hudGlassCanvas.texture,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const leftMfdMat = new THREE.MeshBasicMaterial({ map: leftMfdCanvas.texture });
  const rightMfdMat = new THREE.MeshBasicMaterial({ map: rightMfdCanvas.texture });
  disposables.push(hudGlassMat, leftMfdMat, rightMfdMat);

  addPart(group, regGeo(new THREE.PlaneGeometry(0.32, 0.28)), hudGlassMat, 0, 0.78, -3.38, -0.32, 0, 0);
  addPart(group, regGeo(new THREE.PlaneGeometry(0.24, 0.22)), leftMfdMat, -0.22, 0.47, -3.455);
  addPart(group, regGeo(new THREE.PlaneGeometry(0.24, 0.22)), rightMfdMat, 0.22, 0.47, -3.455);
  // Center UFC readout block
  addPart(group, regGeo(new THREE.BoxGeometry(0.14, 0.16, 0.02)), panelMat, 0, 0.51, -3.46);

  let lastDrawAt = 0;

  return {
    group,
    update(state, input, targetAirfield, weapons, waypoint, simpleGraphics, nowMs, ambient, carrier): void {
      if (!group.visible) return;

      const pitchIn = input?.pitch ?? 0;
      const rollIn = input?.roll ?? 0;
      stickPivot.rotation.x = pitchIn * 0.28;
      stickPivot.rotation.z = -rollIn * 0.34;
      throttlePivot.position.z = -2.93 - state.throttle * 0.12;

      const intervalMs = simpleGraphics ? 42 : 16;
      if (nowMs - lastDrawAt < intervalMs) return;
      lastDrawAt = nowMs;

      // 1. Green F-16 HUD Combiner Glass
      const hCtx = hudGlassCanvas.ctx;
      if (hCtx) {
      hCtx.clearRect(0, 0, 256, 256);

      // Pitch ladder + horizon line rotated with bank
      hCtx.save();
      hCtx.translate(128, 128);
      hCtx.rotate((-state.rollDeg * Math.PI) / 180);
      hCtx.translate(0, clamp(state.pitchDeg * 2.2, -90, 90));
      hCtx.strokeStyle = 'rgba(74, 222, 128, 0.9)';
      hCtx.lineWidth = 2;
      hCtx.beginPath();
      hCtx.moveTo(-84, 0);
      hCtx.lineTo(-20, 0);
      hCtx.moveTo(20, 0);
      hCtx.lineTo(84, 0);
      hCtx.stroke();

      hCtx.lineWidth = 1.4;
      for (const deg of [-15, 15, 30]) {
        const y = -deg * 2.2;
        if (deg < 0) hCtx.setLineDash([5, 4]);
        else hCtx.setLineDash([]);
        hCtx.beginPath();
        hCtx.moveTo(-42, y);
        hCtx.lineTo(-18, y);
        hCtx.moveTo(18, y);
        hCtx.lineTo(42, y);
        hCtx.stroke();
      }
      hCtx.setLineDash([]);
      hCtx.restore();

      // Fixed F-16 waterline & boresight reticle
      hCtx.strokeStyle = 'rgba(74, 222, 128, 0.9)';
      hCtx.lineWidth = 1.6;
      hCtx.beginPath();
      hCtx.arc(128, 140, 14, 0, Math.PI * 2);
      hCtx.moveTo(106, 140);
      hCtx.lineTo(118, 140);
      hCtx.moveTo(138, 140);
      hCtx.lineTo(150, 140);
      hCtx.moveTo(128, 118);
      hCtx.lineTo(128, 128);
      hCtx.stroke();

      // Speed & Alt boxes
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
      const hdgNum = Math.round(((state.headingDeg % 360) + 360) % 360) || 360;
      hCtx.fillText(`${String(hdgNum).padStart(3, '0')}°`, 128, 22);
      hCtx.fillText(`M${state.mach.toFixed(2)}  ${state.gForce.toFixed(1)}G`, 128, 232);
      if (state.afterburner) {
        hCtx.fillStyle = '#fbbf24';
        hCtx.fillText('AB', 33, 150);
      }
      hudGlassCanvas.texture.needsUpdate = true;
      }

      // 2. Left MFD (ADI + AIM-9 Stores + Engine)
      const lCtx = leftMfdCanvas.ctx;
      if (lCtx) {
      lCtx.fillStyle = '#060c14';
      lCtx.fillRect(0, 0, 256, 256);
      drawMiniHorizon(lCtx, 18, 16, 220, 126, state.pitchDeg, state.rollDeg);

      lCtx.fillStyle = '#0f172a';
      lCtx.fillRect(14, 154, 228, 88);
      lCtx.fillStyle = '#4ade80';
      lCtx.font = '700 12px ui-monospace, monospace';
      lCtx.textAlign = 'left';
      lCtx.fillText(`THR ${Math.round(state.throttle * 100)}% ${state.afterburner ? 'AB' : 'MIL'}`, 24, 174);
      lCtx.fillStyle = '#67e8f9';
      lCtx.fillText(`AOA ${state.aoaDeg.toFixed(1)}°`, 24, 196);
      if (weapons) {
        lCtx.fillStyle = weapons.lockedTargetId ? '#ef4444' : '#4ade80';
        lCtx.fillText(
          weapons.lockedTargetId ? `LOCK: ${weapons.lockedTargetId.toUpperCase()}` : `AIM-9 READY · KILLS ${weapons.kills}`,
          24,
          220,
        );
      }
      leftMfdCanvas.texture.needsUpdate = true;
      }

      // 3. Right MFD (Tactical Radar)
      const rCtx = rightMfdCanvas.ctx;
      if (rCtx) {
      rCtx.fillStyle = '#060c14';
      rCtx.fillRect(0, 0, 256, 256);
      drawMiniRadar(rCtx, 128, 122, 100, state, targetAirfield, weapons, waypoint, ambient, carrier);
      rCtx.fillStyle = '#67e8f9';
      rCtx.font = '700 11px ui-monospace, monospace';
      rCtx.textAlign = 'center';
      rCtx.fillText(waypoint ? `${waypoint.label} · ${waypoint.distNm.toFixed(1)} NM` : `RADAR · ${targetAirfield.id}`, 128, 240);
      rightMfdCanvas.texture.needsUpdate = true;
      }
    },
    dispose(): void {
      for (const d of disposables) d.dispose();
    },
  };
}

export function computeBearingDeg(fromX: number, fromZ: number, toX: number, toZ: number): number {
  let brg = Math.atan2(toX - fromX, -(toZ - fromZ)) * RAD2DEG;
  if (brg < 0) brg += 360;
  return brg;
}
