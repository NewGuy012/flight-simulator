import * as THREE from 'three';
import { computeThrottleSplit, getAircraftDef } from './aircraft';
import { createJetCockpit, createVtolCockpit, type CockpitInterior } from './cockpit';
import {
  createSidewinderVisual,
  type createSidewinderGeometries,
} from './effects';
import type { FailureState } from './failures';
import { clamp, DEG2RAD } from './math';
import { addBox, addMesh, type createNavLightMaterials } from './meshUtils';
import type { ControlInput, FlightState } from './physics';
import { createAfterburnerMaterial, createLandingBeamMaterial, createMachCone } from './shaders';
import type { ProceduralTextures } from './textures';
import type { WeaponSystemState } from './weapons';

export interface LandingLightAssembly {
  setPower(intensity: number, showBeam: boolean): void;
}

export interface AircraftVisual {
  root: THREE.Group;
  cabinHideable: THREE.Object3D[];
  canopyMesh?: THREE.Object3D;
  cockpit: CockpitInterior;
  landingLight: LandingLightAssembly;
  resetState?: () => void;
  updateVisuals(
    state: FlightState,
    input: ControlInput | undefined,
    dt: number,
    elapsed: number,
    weapons?: WeaponSystemState,
    inCockpit?: boolean,
    failures?: FailureState,
  ): void;
}

export interface FuselageStation {
  readonly z: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly chine?: number;
  readonly flatTop?: number;
  readonly flatBot?: number;
}

/** Smoothly lofts elliptical/chined fuselage cross-sections into a shaded manifold mesh. */
function createLoftedFuselage(stations: readonly FuselageStation[], radialSegs = 20): THREE.BufferGeometry {
  const cols = radialSegs + 1;
  const rows = stations.length;
  const positions = new Float32Array(rows * cols * 3);
  const uvs = new Float32Array(rows * cols * 2);
  const indices: number[] = [];

  for (let r = 0; r < rows; r++) {
    const st = stations[r];
    const v = r / Math.max(1, rows - 1);
    const chine = st.chine ?? 0;
    const fTop = st.flatTop ?? 0;
    const fBot = st.flatBot ?? 0;
    for (let c = 0; c < cols; c++) {
      const u = c / radialSegs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const eq = Math.pow(Math.abs(ca), 3);
      let x = ca * (st.rx + chine * eq);
      let y = sa * st.ry;
      if (sa > 0 && fTop > 0) y *= 1 - fTop * sa * 0.45;
      if (sa < 0 && fBot > 0) y *= 1 - fBot * -sa * 0.55;
      // Blend toward dorsal crest when chined
      if (chine > 0 && Math.abs(ca) > 0.7) {
        x *= 1 + chine * 0.08;
      }
      const idx = r * cols + c;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = st.y + y;
      positions[idx * 3 + 2] = st.z;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v * 2.5;
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < radialSegs; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, b, d, b, e, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Creates an extruded wing/fin/stabilator polygon with aerodynamic chamfered edges. */
function createAeroSurface(
  points: readonly (readonly [number, number])[],
  thickness: number,
  orientation: 'horizontal' | 'vertical' = 'horizontal',
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const ySign = orientation === 'horizontal' ? -1 : 1;
  shape.moveTo(points[0][0], ySign * points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], ySign * points[i][1]);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: Math.min(0.025, thickness * 0.35),
    bevelSize: Math.min(0.04, thickness * 0.5),
    bevelSegments: 2,
  });
  if (orientation === 'horizontal') {
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, -thickness / 2, 0);
  } else {
    geo.rotateY(-Math.PI / 2);
    geo.translate(thickness / 2, 0, 0);
  }
  return geo;
}

/** Adds titanium converging-diverging nozzle petals around an exhaust outlet. */
function createFeatheredNozzle(
  parent: THREE.Object3D,
  outerR: number,
  innerR: number,
  length: number,
  x: number,
  y: number,
  z: number,
  metalMat: THREE.Material,
  liningMat: THREE.Material,
  petals = 12,
): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  const core = addMesh(g, new THREE.CylinderGeometry(outerR, innerR, length, 16), liningMat, 0, 0, length * 0.45, true, false);
  core.rotation.x = -Math.PI / 2;
  const petalGeo = new THREE.BoxGeometry((Math.PI * 2 * outerR) / petals * 0.84, 0.045, length * 0.92);
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    const p = new THREE.Group();
    p.rotation.z = a;
    const flap = addMesh(p, petalGeo, metalMat, 0, (outerR + innerR) * 0.5, length * 0.46, true, false);
    flap.rotation.x = Math.atan2(outerR - innerR, length) + 0.08;
    g.add(p);
  }
  parent.add(g);
  return g;
}

/** Builds visible pilot helmet/visor, seat & HUD glass pushed cleanly to cabinHideable. */
function addCockpitCrew(
  root: THREE.Object3D,
  cabinHideable: THREE.Object3D[],
  seatY: number,
  seatZ: number,
  coamingZ: number,
  darkMat: THREE.Material,
): void {
  const suitMat = new THREE.MeshStandardMaterial({ color: 0x3b4939, roughness: 0.75 });
  const helmetMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.35 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.14, metalness: 0.8 });
  const hudMat = new THREE.MeshBasicMaterial({
    color: 0x4ade80,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  cabinHideable.push(addBox(root, 0.36, 0.56, 0.18, darkMat, 0, seatY + 0.18, seatZ + 0.24));
  cabinHideable.push(addBox(root, 0.42, 0.24, 0.24, suitMat, 0, seatY - 0.04, seatZ + 0.02));
  cabinHideable.push(addMesh(root, new THREE.SphereGeometry(0.16, 12, 10), helmetMat, 0, seatY + 0.2, seatZ - 0.02));
  cabinHideable.push(addBox(root, 0.22, 0.11, 0.14, visorMat, 0, seatY + 0.21, seatZ - 0.11));
  cabinHideable.push(addBox(root, 0.72, 0.16, 0.65, darkMat, 0, seatY - 0.14, coamingZ));
  const hud = addMesh(root, new THREE.PlaneGeometry(0.32, 0.24), hudMat, 0, seatY + 0.1, coamingZ + 0.16);
  hud.rotation.x = -0.35;
  cabinHideable.push(hud);
}

export function createLandingLight(
  root: THREE.Object3D,
  y: number,
  z: number,
  distance: number,
  targetY: number,
  targetZ: number,
): LandingLightAssembly {
  const light = new THREE.SpotLight(0xfffbeb, 0, distance, Math.PI / 7, 0.45, 1.1);
  light.position.set(0, y, z);
  const target = new THREE.Object3D();
  target.position.set(0, targetY, targetZ);
  root.add(target, light);
  light.target = target;

  const beamGeo = new THREE.CylinderGeometry(0.18, 4.2, 42, 16, 1, true);
  beamGeo.rotateX(Math.PI / 2);
  beamGeo.translate(0, 0, -21);
  const beamMat = createLandingBeamMaterial();
  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.position.set(0, y, z);
  beamMesh.rotation.x = Math.atan2(targetY - y, Math.abs(targetZ - z));
  beamMesh.visible = false;
  root.add(beamMesh);

  return {
    setPower(intensity: number, showBeam: boolean): void {
      light.intensity = intensity;
      const beamAlpha = showBeam && intensity > 0.35 ? clamp(intensity * 0.032, 0, 0.16) : 0;
      beamMesh.visible = beamAlpha > 0.004;
      if (beamMesh.visible) {
        (beamMat.uniforms.uIntensity.value as number) = beamAlpha;
      }
    },
  };
}

export function createWingtipVaporVisual(
  root: THREE.Object3D,
  mounts: readonly (readonly [number, number, number, number])[],
): { update(state: FlightState): void } {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uOpacity: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 V = normalize(vViewPos);
        float rim = pow(clamp(abs(dot(normalize(vNormalView), V)), 0.0, 1.0), 1.15);
        float axial = smoothstep(0.0, 0.55, vUv.y) * (1.0 - smoothstep(0.88, 1.0, vUv.y));
        float alpha = uOpacity * rim * axial;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(0.95, 0.97, 1.0, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const geo = new THREE.CylinderGeometry(0.04, 0.18, 6.0, 10, 1, true);
  geo.rotateX(Math.PI / 2);
  geo.translate(0, 0, 3.0);

  const ribbons = mounts.map(([x, y, z, scale]) => {
    const m = addMesh(root, geo, mat, x, y, z);
    m.scale.set(scale, scale, 1);
    m.visible = false;
    return { mesh: m, baseScale: scale };
  });

  return {
    update(state: FlightState): void {
      const intensity =
        !state.onGround && !state.crashed && state.airspeedKnots > 155
          ? clamp((Math.abs(state.gForce) - 3.2) / 3.8, 0, 0.52)
          : 0;
      (mat.uniforms.uOpacity.value as number) = intensity;
      const show = intensity > 0.02;
      const lenScale = 0.6 + intensity * 1.45;
      for (const r of ribbons) {
        r.mesh.visible = show;
        if (show) r.mesh.scale.set(r.baseScale, r.baseScale, lenScale);
      }
    },
  };
}

export function mountSidewinders(
  root: THREE.Object3D,
  hardpoints: readonly { offset: readonly [number, number, number] }[],
  bodyMat: THREE.Material,
  darkMat: THREE.Material,
  accentMat: THREE.Material,
  geos: ReturnType<typeof createSidewinderGeometries>,
): THREE.Group[] {
  return hardpoints.map((hp) => {
    const slot = createSidewinderVisual(bodyMat, darkMat, accentMat, geos);
    slot.position.set(hp.offset[0], hp.offset[1], hp.offset[2]);
    root.add(slot);
    return slot;
  });
}

export function createRetractableGear(
  root: THREE.Object3D,
  gearHeight: number,
  mat: THREE.Material,
  cfg: {
    noseRadius: number;
    noseStrutH: number;
    noseY: number;
    noseZ: number;
    noseWheelR: number;
    noseWheelW: number;
    mainRadius: number;
    mainStrutH: number;
    mainY: number;
    mainZ: number;
    mainStrutX: number;
    mainWheelX: number;
    mainTilt: number;
    mainWheelR: number;
    mainWheelW: number;
  },
): THREE.Group {
  const group = new THREE.Group();
  const noseStrut = new THREE.CylinderGeometry(cfg.noseRadius, cfg.noseRadius, cfg.noseStrutH, 8);
  const noseWheel = new THREE.CylinderGeometry(cfg.noseWheelR, cfg.noseWheelR, cfg.noseWheelW, 12);
  noseWheel.rotateZ(Math.PI / 2);
  addMesh(group, noseStrut, mat, 0, cfg.noseY, cfg.noseZ, true, false);
  addMesh(group, noseWheel, mat, 0, -gearHeight + cfg.noseWheelR, cfg.noseZ, true, false);

  const mainStrut = new THREE.CylinderGeometry(cfg.mainRadius, cfg.mainRadius, cfg.mainStrutH, 8);
  const mainWheel = new THREE.CylinderGeometry(cfg.mainWheelR, cfg.mainWheelR, cfg.mainWheelW, 12);
  mainWheel.rotateZ(Math.PI / 2);
  for (const side of [-1, 1] as const) {
    const strut = addMesh(group, mainStrut, mat, side * cfg.mainStrutX, cfg.mainY, cfg.mainZ, true, false);
    strut.rotation.z = side * cfg.mainTilt;
    addMesh(group, mainWheel, mat, side * cfg.mainWheelX, -gearHeight + cfg.mainWheelR, cfg.mainZ, true, false);
  }
  root.add(group);
  return group;
}

export function createAfterburnerAssembly(
  parent: THREE.Object3D,
  cfg: {
    glowRadius: number;
    glowPos: readonly [number, number, number];
    abPos: readonly [number, number, number];
    outerR: number;
    flameLen: number;
    innerLen: number;
    lightPos: readonly [number, number, number];
    withDiamonds?: boolean;
  },
): {
  update(
    showFlame: boolean,
    engineDead: boolean,
    throttle: number,
    powerFrac: number,
    lenFactor: number,
    baseLight: number,
    lightRange: number,
    elapsed: number,
  ): void;
} {
  const nozzleGlowMat = new THREE.MeshBasicMaterial({ color: 0x1e293b });
  addMesh(parent, new THREE.CircleGeometry(cfg.glowRadius, 14), nozzleGlowMat, cfg.glowPos[0], cfg.glowPos[1], cfg.glowPos[2]);

  const abOuterMat = createAfterburnerMaterial();
  const abInnerMat = new THREE.MeshBasicMaterial({
    color: 0xbae6fd,
    transparent: true,
    opacity: 0.88,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  abInnerMat.color.setRGB(4.6, 6.4, 8.6);

  const group = new THREE.Group();
  group.position.set(cfg.abPos[0], cfg.abPos[1], cfg.abPos[2]);
  group.visible = false;

  const outerGeo = new THREE.ConeGeometry(cfg.outerR, cfg.flameLen, 16, 1, true);
  outerGeo.rotateX(Math.PI / 2);
  outerGeo.translate(0, 0, cfg.flameLen * 0.5);
  addMesh(group, outerGeo, abOuterMat, 0, 0, 0);

  const innerGeo = new THREE.ConeGeometry(0.22, cfg.innerLen, 12, 1, true);
  innerGeo.rotateX(Math.PI / 2);
  innerGeo.translate(0, 0, cfg.innerLen * 0.5);
  addMesh(group, innerGeo, abInnerMat, 0, 0, 0);
  parent.add(group);

  const light = new THREE.PointLight(0xff7a1a, 0, 32, 1.6);
  light.position.set(cfg.lightPos[0], cfg.lightPos[1], cfg.lightPos[2]);
  parent.add(light);

  return {
    update(showFlame, engineDead, throttle, powerFrac, lenFactor, baseLight, lightRange, elapsed): void {
      if (showFlame && !engineDead) {
        const flicker = 0.9 + 0.16 * Math.sin(elapsed * 73) * Math.cos(elapsed * 119);
        group.visible = true;
        group.scale.set(0.86 + 0.17 * powerFrac, 0.86 + 0.17 * powerFrac, (0.65 + 0.65 * powerFrac) * flicker * lenFactor);
        (abOuterMat.uniforms.uTime.value as number) = elapsed;
        (abOuterMat.uniforms.uPower.value as number) = powerFrac;
        nozzleGlowMat.color.setRGB(2.6, 3.3, 4.1);
        light.intensity = (baseLight + lightRange * powerFrac) * flicker;
        return;
      }
      group.visible = false;
      light.intensity = 0;
      if (engineDead || throttle < 0.05) {
        nozzleGlowMat.color.setHex(0x1e293b);
      } else if (throttle < 0.45) {
        nozzleGlowMat.color.setRGB(0.6, 0.15, 0.03);
      } else {
        nozzleGlowMat.color.setRGB(1.8, 0.65, 0.08);
      }
    },
  };
}

export function applyControlSurfaces(
  leftFlap: THREE.Object3D,
  rightFlap: THREE.Object3D,
  leftAileron: THREE.Object3D,
  rightAileron: THREE.Object3D,
  elevator: THREE.Object3D,
  flaps: number,
  rollDefl: number,
  pitchDefl: number,
  flapScale: number,
  aileronScale: number,
  elevScale: number,
): void {
  leftFlap.rotation.x = flaps * flapScale;
  rightFlap.rotation.x = flaps * flapScale;
  leftAileron.rotation.x = rollDefl * aileronScale;
  rightAileron.rotation.x = -rollDefl * aileronScale;
  elevator.rotation.x = -pitchDefl * elevScale;
}

export function createHingedBox(
  parent: THREE.Object3D,
  width: number,
  height: number,
  chord: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
): THREE.Group {
  const pivot = new THREE.Group();
  pivot.position.set(x, y, z);
  addBox(pivot, width, height, chord, mat, 0, 0, chord / 2, true, true);
  parent.add(pivot);
  return pivot;
}

export function addWingtipNavLights(
  root: THREE.Object3D,
  xOffset: number,
  y: number,
  z: number,
  navMats: ReturnType<typeof createNavLightMaterials>,
): void {
  const navGeo = new THREE.SphereGeometry(0.08, 8, 8);
  addMesh(root, navGeo, navMats.redNavMat, -xOffset, y, z);
  addMesh(root, navGeo, navMats.greenNavMat, xOffset, y, z);
}

interface AircraftTurretVisual {
  yawPivot: THREE.Group;
  pitchPivot: THREE.Group;
  muzzleFlash: THREE.Group;
}

export function createAircraftTurretVisual(
  parent: THREE.Object3D,
  mount: readonly [number, number, number],
  housingMat: THREE.Material,
  barrelMat: THREE.Material,
): AircraftTurretVisual {
  const group = new THREE.Group();
  group.position.set(mount[0], mount[1], mount[2]);
  parent.add(group);

  addMesh(group, new THREE.CylinderGeometry(0.18, 0.24, 0.08, 12), housingMat, 0, 0.04, 0, true, false);

  const yawPivot = new THREE.Group();
  yawPivot.position.set(0, 0.08, 0);
  group.add(yawPivot);

  addMesh(yawPivot, new THREE.CylinderGeometry(0.14, 0.16, 0.12, 12), housingMat, 0, 0.06, 0.02, true, false);
  addBox(yawPivot, 0.22, 0.1, 0.24, housingMat, 0, 0.07, 0.03, true, false);

  const pitchPivot = new THREE.Group();
  pitchPivot.position.set(0, 0.09, -0.02);
  yawPivot.add(pitchPivot);

  addBox(pitchPivot, 0.15, 0.09, 0.22, barrelMat, 0, 0, 0, true, false);
  const barrelGeo = new THREE.CylinderGeometry(0.018, 0.022, 0.52, 8);
  barrelGeo.rotateX(Math.PI / 2);
  addMesh(pitchPivot, barrelGeo, barrelMat, -0.045, 0, -0.32, false, false);
  addMesh(pitchPivot, barrelGeo, barrelMat, 0.045, 0, -0.32, false, false);

  const muzzleFlash = new THREE.Group();
  muzzleFlash.position.set(0, 0, -0.6);
  muzzleFlash.visible = false;
  pitchPivot.add(muzzleFlash);

  const flashMat = new THREE.MeshBasicMaterial({
    color: 0xfde047,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  flashMat.color.setRGB(4.5, 3.1, 0.8);
  const flashConeGeo = new THREE.ConeGeometry(0.065, 0.28, 6);
  flashConeGeo.rotateX(-Math.PI / 2);
  addMesh(muzzleFlash, flashConeGeo, flashMat, -0.045, 0, -0.1, false, false);
  addMesh(muzzleFlash, flashConeGeo, flashMat, 0.045, 0, -0.1, false, false);

  return { yawPivot, pitchPivot, muzzleFlash };
}

export function updateAircraftTurretVisual(
  turret: AircraftTurretVisual,
  weapons: WeaponSystemState | undefined,
  crashed: boolean,
  elapsed: number,
): void {
  turret.yawPivot.rotation.y = -(weapons?.turretYaw ?? 0);
  turret.pitchPivot.rotation.x = weapons?.turretPitch ?? 0;
  const firing = !crashed && Boolean(weapons?.turretFiring);
  if (firing) {
    const pulse = (Math.sin(elapsed * 95) + 1) * 0.5;
    turret.muzzleFlash.visible = pulse > 0.22;
    turret.muzzleFlash.scale.set(0.85 + pulse * 0.5, 0.85 + pulse * 0.5, 0.8 + pulse * 0.8);
  } else {
    turret.muzzleFlash.visible = false;
  }
}

function makePanelMaterial(color: number, roughness: number, metalness: number, textures: ProceduralTextures): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    bumpMap: textures.aircraftPanelBump,
    bumpScale: 0.022,
    roughnessMap: textures.aircraftPanelRoughness,
    envMapIntensity: 1.18,
  });
}

function makeCanopyMaterial(color: number, emissive: number, opacity: number): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    emissive,
    roughness: 0.06,
    metalness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    reflectivity: 0.96,
    envMapIntensity: 1.45,
    transparent: true,
    opacity,
  });
}

/** X-52 Blackbird (Darkstar hypersonic scramjet testbed). */
export function createBlackbirdModel(
  textures: ProceduralTextures,
  navMats: ReturnType<typeof createNavLightMaterials>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const bbDef = getAircraftDef('blackbird');

  const black = makePanelMaterial(0x111827, 0.52, 0.44, textures);
  const slate = makePanelMaterial(0x283242, 0.45, 0.55, textures);
  const redTrim = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.38, metalness: 0.24 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x0b1019, roughness: 0.32, metalness: 0.88, envMapIntensity: 1.25 });
  const glass = makeCanopyMaterial(0x0b1220, 0x08101c, 0.58);

  const fuseGeo = createLoftedFuselage(
    [
      { z: -9.8, y: 0.02, rx: 0.04, ry: 0.03 },
      { z: -7.8, y: 0.03, rx: 0.42, ry: 0.24, chine: 0.35, flatBot: 0.6 },
      { z: -5.4, y: 0.08, rx: 0.64, ry: 0.38, chine: 0.68, flatBot: 0.7 },
      { z: -3.2, y: 0.18, rx: 0.72, ry: 0.48, chine: 0.82, flatBot: 0.7 },
      { z: 0.0, y: 0.08, rx: 0.78, ry: 0.54, chine: 0.65, flatBot: 0.65 },
      { z: 3.4, y: 0.05, rx: 0.72, ry: 0.48, chine: 0.3, flatBot: 0.5 },
      { z: 5.2, y: 0.04, rx: 0.55, ry: 0.38, flatBot: 0.4 },
    ],
    22,
  );
  cabinHideable.push(addMesh(root, fuseGeo, black, 0, 0, 0, true, true));
  addMesh(root, new THREE.ConeGeometry(0.055, 1.35, 8), slate, 0, 0.02, -10.35).rotation.x = -Math.PI / 2;

  const canopy = addMesh(root, new THREE.SphereGeometry(0.46, 16, 10), glass, 0, 0.64, -3.55);
  canopy.scale.set(0.84, 0.54, 2.75);
  cabinHideable.push(canopy);
  cabinHideable.push(addBox(root, 0.14, 0.16, 1.2, darkMetal, 0, 0.72, -4.45));
  addCockpitCrew(root, cabinHideable, 0.68, -3.45, -4.05, darkMetal);
  cabinHideable.push(addBox(root, 0.85, 0.26, 3.8, black, 0, 0.46, -1.5));
  cabinHideable.push(addBox(root, 0.22, 0.07, 4.8, redTrim, 0, 0.56, 1.0));

  // Double-swept Darkstar delta wings & chine strakes
  const wingGeo = createAeroSurface(
    [
      [-0.78, -5.6],
      [-1.55, -0.7],
      [-5.45, 4.3],
      [-5.45, 5.1],
      [-0.85, 5.1],
      [0.85, 5.1],
      [5.45, 5.1],
      [5.45, 4.3],
      [1.55, -0.7],
      [0.78, -5.6],
    ],
    0.14,
  );
  addMesh(root, wingGeo, black, 0, -0.02, 0.15, true, true);
  const leftElevon = createHingedBox(root, 2.1, 0.08, 0.55, -2.5, -0.02, 5.2, slate);
  const rightElevon = createHingedBox(root, 2.1, 0.08, 0.55, 2.5, -0.02, 5.2, slate);
  const leftOuter = createHingedBox(root, 1.4, 0.08, 0.45, -4.4, -0.02, 5.1, slate);
  const rightOuter = createHingedBox(root, 1.4, 0.08, 0.45, 4.4, -0.02, 5.1, slate);

  // Twin scramjet/turbo-ramjet nacelles, shock spikes, inward-canted stealth tails & feathered burners
  const afterburners: ReturnType<typeof createAfterburnerAssembly>[] = [];
  const rudders: THREE.Group[] = [];
  const tailGeo = createAeroSurface(
    [
      [-0.4, 0],
      [0.85, 2.15],
      [1.65, 2.15],
      [1.35, 0],
    ],
    0.1,
    'vertical',
  );
  for (const side of [-1, 1] as const) {
    const nx = side * 2.65;
    const nac = addMesh(root, new THREE.CylinderGeometry(0.54, 0.62, 7.6, 14), black, nx, 0.04, 1.2, true, true);
    nac.rotation.x = Math.PI / 2;
    const cowl = addMesh(root, new THREE.CylinderGeometry(0.5, 0.55, 1.4, 14), slate, nx, 0.04, -2.2, true, false);
    cowl.rotation.x = Math.PI / 2;
    const spike = addMesh(root, new THREE.ConeGeometry(0.28, 1.45, 12), darkMetal, nx, 0.04, -2.98);
    spike.rotation.x = -Math.PI / 2;
    createFeatheredNozzle(root, 0.52, 0.42, 0.72, nx, 0.04, 4.88, darkMetal, slate, 12);

    const finPivot = new THREE.Group();
    finPivot.position.set(nx, 0.48, 3.6);
    finPivot.rotation.z = side * 0.34;
    addMesh(finPivot, tailGeo, black, 0, 0, 0, true, true);
    addBox(finPivot, 0.12, 0.22, 1.0, redTrim, 0, 2.02, 1.22);
    const rud = createHingedBox(finPivot, 0.08, 1.75, 0.4, 0, 1.15, 1.48, slate);
    finPivot.add(rud);
    root.add(finPivot);
    rudders.push(rud);

    afterburners.push(
      createAfterburnerAssembly(root, {
        glowPos: [nx, 0.04, 5.38],
        glowRadius: 0.42,
        abPos: [nx, 0.04, 5.42],
        outerR: 0.45,
        flameLen: 4.6,
        innerLen: 2.6,
        withDiamonds: true,
        lightPos: [nx, 0.1, 6.5],
      }),
    );
  }

  addWingtipNavLights(root, 5.45, 0.02, 4.7, navMats);
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.08, 8, 8), navMats.strobeMat, 0, 0.72, 3.2);
  const landingGear = createRetractableGear(root, bbDef.gearHeight, darkMetal, {
    noseRadius: 0.05,
    noseStrutH: 1.2,
    noseY: -0.68,
    noseZ: -4.2,
    noseWheelR: 0.22,
    noseWheelW: 0.16,
    mainRadius: 0.06,
    mainStrutH: 1.35,
    mainY: -0.78,
    mainZ: 1.5,
    mainStrutX: 1.8,
    mainWheelX: 1.85,
    mainTilt: 0.05,
    mainWheelR: 0.3,
    mainWheelW: 0.22,
  });
  const machCone = createMachCone();
  machCone.mesh.position.set(0, 0.04, 0.5);
  root.add(machCone.mesh);

  const wingtipVapor = createWingtipVaporVisual(root, [
    [-5.45, 0.0, 4.9, 1.0],
    [5.45, 0.0, 4.9, 1.0],
  ]);

  const landingLight = createLandingLight(root, -0.5, -5.2, 340, -4.6, -54);
  const cockpit = createJetCockpit();
  cockpit.group.position.set(0, 0.16, -0.77);
  root.add(cockpit.group);

  let gearDeploy = 1;
  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpit,
    landingLight,
    updateVisuals(state, input, dt, elapsed, _weapons, inCockpit = false, failures): void {
      const pitchDefl = -(input?.pitch ?? 0) * 0.34;
      const rollDefl = (input?.roll ?? 0) * 0.38;
      const flapDefl = state.flaps * 0.09;
      leftElevon.rotation.x = flapDefl + pitchDefl + rollDefl * 0.65;
      rightElevon.rotation.x = flapDefl + pitchDefl - rollDefl * 0.65;
      leftOuter.rotation.x = pitchDefl * 0.75 + rollDefl;
      rightOuter.rotation.x = pitchDefl * 0.75 - rollDefl;
      for (const r of rudders) r.rotation.y = (input?.yaw ?? 0) * 0.35;
      dorsalStrobe.visible = !state.crashed && elapsed % 1.2 < 0.08;
      if (dt > 0) {
        const wantGear = !failures?.gearJam && (state.onGround || state.aglFeet < 90 || state.flaps > 0.25);
        gearDeploy += ((wantGear ? 1 : 0) - gearDeploy) * (1 - Math.exp(-4.5 * dt));
      }
      landingGear.visible = gearDeploy > 0.03;
      landingGear.scale.set(1, Math.max(0.05, gearDeploy), 1);
      const dead = state.crashed || Boolean(failures?.engineOut) || state.fuel <= 0;
      const abFrac = state.afterburner ? Math.max(0.15, computeThrottleSplit(bbDef, state.throttle).abFrac) : 0;
      for (const ab of afterburners) ab.update(state.afterburner, dead, state.throttle, abFrac, 1.2, 4.0, 6.2, elapsed);
      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
    },
    resetState(): void {
      gearDeploy = 1;
    },
  };
}

/** F-16C Viper (Top Gun: Maverick squadron tactical grey + black/gold flash). */
export function createJetModel(
  textures: ProceduralTextures,
  navMats: ReturnType<typeof createNavLightMaterials>,
  sidewinderGeos: ReturnType<typeof createSidewinderGeometries>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const jetDef = getAircraftDef('jet');

  const bodyLight = makePanelMaterial(0x95a1af, 0.42, 0.36, textures);
  const bodyMid = makePanelMaterial(0x5e6977, 0.46, 0.4, textures);
  const viperBlack = new THREE.MeshStandardMaterial({ color: 0x171c24, roughness: 0.42, metalness: 0.38 });
  const radomeMat = new THREE.MeshStandardMaterial({ color: 0x2e3744, roughness: 0.5, metalness: 0.22 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x141b26, roughness: 0.32, metalness: 0.82, envMapIntensity: 1.25 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.4, metalness: 0.22 });
  const brakeInnerMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.5, metalness: 0.15 });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.25 });
  const canopyMat = makeCanopyMaterial(0x886a38, 0x16120a, 0.6);

  const fuseGeo = createLoftedFuselage(
    [
      { z: -7.45, y: -0.05, rx: 0.04, ry: 0.04 },
      { z: -5.4, y: -0.04, rx: 0.48, ry: 0.42 },
      { z: -3.5, y: 0.02, rx: 0.68, ry: 0.54, flatBot: 0.4 },
      { z: -1.4, y: 0.04, rx: 0.88, ry: 0.62, chine: 0.22, flatBot: 0.5 },
      { z: 1.6, y: 0.02, rx: 0.9, ry: 0.64, chine: 0.15, flatBot: 0.45 },
      { z: 3.8, y: 0.0, rx: 0.74, ry: 0.56 },
      { z: 4.8, y: -0.02, rx: 0.56, ry: 0.52 },
    ],
    20,
  );
  cabinHideable.push(addMesh(root, fuseGeo, bodyLight, 0, 0, 0, true, true));

  const radome = addMesh(root, new THREE.ConeGeometry(0.47, 2.05, 16), radomeMat, 0, -0.045, -6.42, true, true);
  radome.rotation.x = -Math.PI / 2;
  const pitot = addMesh(root, new THREE.CylinderGeometry(0.022, 0.032, 0.75, 6), darkMetal, 0, -0.05, -7.82);
  pitot.rotation.x = -Math.PI / 2;
  const spine = addBox(root, 0.5, 0.34, 5.2, viperBlack, 0, 0.52, 1.3, true, true);
  cabinHideable.push(spine);

  // Signature ventral oval F-16 chin intake + centerline external drop tank
  addBox(root, 0.96, 0.44, 3.8, bodyMid, 0, -0.58, -1.65, true, true);
  addBox(root, 0.86, 0.34, 0.16, darkMetal, 0, -0.58, -3.58);
  addBox(root, 0.98, 0.08, 0.55, viperBlack, 0, -0.35, -3.55, true, true);
  const dropTank = addMesh(root, new THREE.CylinderGeometry(0.24, 0.24, 3.3, 12), bodyMid, 0, -0.82, 0.55, true, true);
  dropTank.rotation.x = Math.PI / 2;
  addMesh(root, new THREE.ConeGeometry(0.24, 0.65, 12), radomeMat, 0, -0.82, -1.42).rotation.x = -Math.PI / 2;

  // Golden-tinted framed bubble canopy + visible pilot & HUD
  const canopy = addMesh(root, new THREE.SphereGeometry(0.58, 18, 12), canopyMat, 0, 0.52, -2.55, true, false);
  canopy.scale.set(0.9, 0.76, 2.85);
  cabinHideable.push(canopy);
  cabinHideable.push(addBox(root, 0.76, 0.08, 0.14, viperBlack, 0, 0.74, -2.1));
  addCockpitCrew(root, cabinHideable, 0.48, -2.68, -3.88, darkMetal);

  const wingGeo = createAeroSurface(
    [
      [-0.64, -3.85],
      [-1.12, -1.55],
      [-4.98, 1.05],
      [-4.98, 1.95],
      [-1.02, 1.95],
      [-0.78, 2.35],
      [0.78, 2.35],
      [1.02, 1.95],
      [4.98, 1.95],
      [4.98, 1.05],
      [1.12, -1.55],
      [0.64, -3.85],
    ],
    0.12,
  );
  addMesh(root, wingGeo, bodyLight, 0, 0.02, 0, true, true);

  addBox(root, 0.58, 0.13, 0.78, accentMat, -4.45, 0.02, 1.48);
  addBox(root, 0.58, 0.13, 0.78, accentMat, 4.45, 0.02, 1.48);

  const leftFlap = createHingedBox(root, 1.38, 0.08, 0.42, -1.82, 0.02, 1.95, bodyMid);
  const rightFlap = createHingedBox(root, 1.38, 0.08, 0.42, 1.82, 0.02, 1.95, bodyMid);
  const leftAileron = createHingedBox(root, 1.98, 0.08, 0.36, -3.65, 0.02, 1.95, bodyLight);
  const rightAileron = createHingedBox(root, 1.98, 0.08, 0.36, 3.65, 0.02, 1.95, bodyLight);

  addWingtipNavLights(root, 5.08, 0.11, 0.85, navMats);
  for (const side of [-1, 1] as const) {
    addBox(root, 0.09, 0.14, 1.95, darkMetal, side * 4.98, 0.02, 1.38, true, true);
    addBox(root, 0.08, 0.24, 1.35, bodyMid, side * 3.35, -0.09, 1.0, true, true);
    addBox(root, 0.08, 0.26, 1.55, bodyMid, side * 2.25, -0.1, 0.72, true, true);
  }
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.075, 8, 8), navMats.strobeMat, 0, 3.3, 4.18);
  const missileSlots = mountSidewinders(root, jetDef.missileHardpoints, missileMat, darkMetal, accentMat, sidewinderGeos);

  const elevator = new THREE.Group();
  elevator.position.set(0, -0.04, 3.85);
  addMesh(elevator, createAeroSurface([[-0.72, -0.58], [-2.88, 0.58], [-2.88, 1.24], [-0.72, 0.92]], 0.09), bodyMid, 0, 0, 0, true, true);
  addMesh(elevator, createAeroSurface([[0.72, -0.58], [0.72, 0.92], [2.88, 1.24], [2.88, 0.58]], 0.09), bodyMid, 0, 0, 0, true, true);
  root.add(elevator);

  const vTailGeo = createAeroSurface([[1.45, 0.52], [3.78, 3.28], [4.55, 3.28], [4.55, 0.45]], 0.13, 'vertical');
  addMesh(root, vTailGeo, viperBlack, 0, 0, 0, true, true);
  addMesh(root, createAeroSurface([[3.48, 2.95], [3.78, 3.28], [4.55, 3.28], [4.55, 2.95]], 0.145, 'vertical'), accentMat, 0, 0, 0);
  addBox(root, 0.26, 0.3, 1.25, bodyMid, 0, 0.52, 4.35, true, false);

  const rudder = new THREE.Group();
  rudder.position.set(0, 0, 4.55);
  addMesh(rudder, createAeroSurface([[0, 0.58], [0, 3.12], [0.52, 3.0], [0.58, 0.64]], 0.09, 'vertical'), bodyLight, 0, 0, 0, true, true);
  root.add(rudder);

  for (const side of [-1, 1] as const) {
    const strake = addBox(root, 0.06, 0.48, 1.65, bodyMid, side * 0.44, -0.56, 3.55, true, false);
    strake.rotation.z = side * 0.42;
  }

  const createAirbrake = (side: -1 | 1): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.62, 0.02, 3.92);
    addBox(pivot, 0.07, 0.34, 0.88, bodyMid, 0, 0, 0.44, true, false);
    addBox(pivot, 0.02, 0.28, 0.78, brakeInnerMat, -side * 0.035, 0, 0.44);
    root.add(pivot);
    return pivot;
  };
  const leftAirbrake = createAirbrake(-1);
  const rightAirbrake = createAirbrake(1);

  createFeatheredNozzle(root, 0.56, 0.44, 0.88, 0, -0.02, 4.75, darkMetal, bodyMid, 12);
  const afterburner = createAfterburnerAssembly(root, {
    glowRadius: 0.4,
    glowPos: [0, -0.02, 5.58],
    abPos: [0, -0.02, 5.56],
    outerR: 0.41,
    flameLen: 4.9,
    innerLen: 3.1,
    lightPos: [0, 0.1, 7.2],
    withDiamonds: true,
  });

  const machCone = createMachCone();
  root.add(machCone.mesh);
  const wingtipVapor = createWingtipVaporVisual(root, [
    [-5.08, 0.02, 2.35, 1.0],
    [5.08, 0.02, 2.35, 1.0],
    [-1.15, 0.1, -0.8, 0.72],
    [1.15, 0.1, -0.8, 0.72],
  ]);

  const landingGear = createRetractableGear(root, jetDef.gearHeight, darkMetal, {
    noseRadius: 0.045,
    noseStrutH: 0.96,
    noseY: -0.84,
    noseZ: -3.25,
    noseWheelR: 0.23,
    noseWheelW: 0.14,
    mainRadius: 0.055,
    mainStrutH: 1.15,
    mainY: -0.82,
    mainZ: 0.85,
    mainStrutX: 1.12,
    mainWheelX: 1.32,
    mainTilt: 0.34,
    mainWheelR: 0.28,
    mainWheelW: 0.18,
  });

  const landingLight = createLandingLight(root, -0.72, -3.55, 320, -3.4, -46);
  let gearDeploy = 1;
  let airbrakeDeploy = 0;
  const turret = jetDef.turretMount ? createAircraftTurretVisual(root, jetDef.turretMount, bodyMid, darkMetal) : null;
  const cockpit = createJetCockpit();
  root.add(cockpit.group);

  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpit,
    landingLight,
    updateVisuals(state, input, dt, elapsed, weapons, inCockpit = false, failures): void {
      applyControlSurfaces(leftFlap, rightFlap, leftAileron, rightAileron, elevator, state.flaps, input?.roll ?? 0, input?.pitch ?? 0, 0.5, 0.4, 0.34);
      rudder.rotation.y = (input?.yaw ?? 0) * 0.38;
      dorsalStrobe.visible = !state.crashed && elapsed % 1.2 < 0.08;
      if (turret) updateAircraftTurretVisual(turret, weapons, state.crashed, elapsed);

      if (weapons && weapons.aircraftId === 'jet') {
        for (let i = 0; i < missileSlots.length; i++) {
          missileSlots[i].visible = Boolean(weapons.ammoMask[i]);
        }
      }

      const abBrakeTarget = state.airbrake ? 1 : 0;
      const stepDt = dt > 0 ? dt : 0;
      if (stepDt > 0) {
        airbrakeDeploy += (abBrakeTarget - airbrakeDeploy) * (1 - Math.exp(-10 * stepDt));
        const wantGear = !failures?.gearJam && (state.onGround || state.aglFeet < 75 || state.flaps > 0.25);
        gearDeploy += ((wantGear ? 1 : 0) - gearDeploy) * (1 - Math.exp(-4.5 * stepDt));
      }
      leftAirbrake.rotation.y = -airbrakeDeploy * 0.65;
      rightAirbrake.rotation.y = airbrakeDeploy * 0.65;
      landingGear.visible = gearDeploy > 0.03;
      landingGear.scale.set(1, Math.max(0.05, gearDeploy), 1);

      const jetEngineDead = state.crashed || Boolean(failures?.engineOut) || state.fuel <= 0;
      const abFrac = state.afterburner ? Math.max(0.15, computeThrottleSplit(jetDef, state.throttle).abFrac) : 0;
      afterburner.update(state.afterburner, jetEngineDead, state.throttle, abFrac, 1, 4.5, 6.5, elapsed);
      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
    },
    resetState(): void {
      gearDeploy = 1;
      airbrakeDeploy = 0;
    },
  };
}

/** F/A-18E Super Hornet (Top Gun: Maverick Hero Carrier Strike Fighter). */
export function createHornetModel(
  textures: ProceduralTextures,
  navMats: ReturnType<typeof createNavLightMaterials>,
  sidewinderGeos: ReturnType<typeof createSidewinderGeometries>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const hornetDef = getAircraftDef('hornet');

  const bodyGhost = makePanelMaterial(0x8894a3, 0.42, 0.36, textures);
  const bodySlate = makePanelMaterial(0x525d6b, 0.46, 0.4, textures);
  const maverickBlack = new THREE.MeshStandardMaterial({ color: 0x161b23, roughness: 0.4, metalness: 0.42 });
  const maverickBlue = new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.38, metalness: 0.25 });
  const maverickGold = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.35, metalness: 0.4 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x131922, roughness: 0.32, metalness: 0.84, envMapIntensity: 1.25 });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.25 });
  const hookStripeMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 });
  const canopyMat = makeCanopyMaterial(0x3f6482, 0x0e1d2b, 0.62);

  // Sleek Super Hornet lofted fuselage with wide twin-engine aft section + pointed radome
  const fuseGeo = createLoftedFuselage(
    [
      { z: -8.1, y: -0.02, rx: 0.04, ry: 0.04 },
      { z: -6.1, y: 0.0, rx: 0.5, ry: 0.44 },
      { z: -4.1, y: 0.08, rx: 0.72, ry: 0.56, flatBot: 0.5 },
      { z: -1.6, y: 0.08, rx: 1.02, ry: 0.62, chine: 0.35, flatBot: 0.55 },
      { z: 1.8, y: 0.05, rx: 1.12, ry: 0.6, chine: 0.2, flatBot: 0.5 },
      { z: 4.3, y: 0.02, rx: 0.94, ry: 0.52, flatBot: 0.4 },
    ],
    22,
  );
  cabinHideable.push(addMesh(root, fuseGeo, bodyGhost, 0, 0, 0, true, true));

  const radome = addMesh(root, new THREE.ConeGeometry(0.49, 2.0, 16), bodySlate, 0, -0.01, -7.1, true, true);
  radome.rotation.x = -Math.PI / 2;
  const dorsalSpine = addBox(root, 0.58, 0.34, 5.8, maverickBlack, 0, 0.54, 1.15, true, true);
  cabinHideable.push(dorsalSpine);
  cabinHideable.push(addBox(root, 0.28, 0.08, 4.9, maverickBlue, 0, 0.72, 1.35));

  // Twin rectangular angled caret intakes & wide LERX strakes + centerline drop tank
  for (const side of [-1, 1] as const) {
    addBox(root, 0.66, 0.68, 4.4, bodySlate, side * 0.98, -0.14, 0.1, true, true);
    addBox(root, 0.52, 0.54, 0.16, darkMetal, side * 0.98, -0.14, -2.14);
    addBox(root, 0.7, 0.12, 0.65, maverickBlack, side * 0.98, 0.24, -1.9);
  }
  const cTank = addMesh(root, new THREE.CylinderGeometry(0.28, 0.28, 3.6, 12), bodySlate, 0, -0.78, 0.3, true, true);
  cTank.rotation.x = Math.PI / 2;
  addMesh(root, new THREE.ConeGeometry(0.28, 0.75, 12), maverickBlack, 0, -0.78, -1.85).rotation.x = -Math.PI / 2;

  // Long framed Super Hornet canopy + visible pilot & windscreen bow
  const canopy = addMesh(root, new THREE.SphereGeometry(0.6, 18, 12), canopyMat, 0, 0.56, -2.95, true, false);
  canopy.scale.set(0.92, 0.76, 3.05);
  cabinHideable.push(canopy);
  cabinHideable.push(addBox(root, 0.78, 0.08, 0.14, maverickBlack, 0, 0.78, -2.25));
  addCockpitCrew(root, cabinHideable, 0.56, -3.1, -4.3, darkMetal);

  // Wide Super Hornet swept wings with sweeping LERX + Maverick wingtip flashes
  const wingGeo = createAeroSurface(
    [
      [-0.78, -4.15],
      [-1.55, -1.35],
      [-6.15, 1.15],
      [-6.15, 2.15],
      [-1.18, 2.25],
      [1.18, 2.25],
      [6.15, 2.15],
      [6.15, 1.15],
      [1.55, -1.35],
      [0.78, -4.15],
    ],
    0.13,
  );
  addMesh(root, wingGeo, bodyGhost, 0, 0.04, 0, true, true);
  for (const side of [-1, 1] as const) {
    addBox(root, 0.75, 0.14, 0.85, maverickBlue, side * 5.55, 0.04, 1.62);
    addBox(root, 0.18, 0.15, 0.85, maverickGold, side * 5.1, 0.04, 1.62);
    addBox(root, 0.09, 0.14, 2.0, darkMetal, side * 6.24, 0.04, 1.5, true, true);
    addBox(root, 0.08, 0.26, 1.45, bodySlate, side * 4.1, -0.1, 1.02, true, true);
    addBox(root, 0.08, 0.28, 1.65, bodySlate, side * 2.75, -0.11, 0.7, true, true);
  }

  const leftFlap = createHingedBox(root, 1.85, 0.09, 0.46, -2.15, 0.04, 2.22, bodySlate);
  const rightFlap = createHingedBox(root, 1.85, 0.09, 0.46, 2.15, 0.04, 2.22, bodySlate);
  const leftAileron = createHingedBox(root, 2.2, 0.08, 0.38, -4.55, 0.04, 2.15, bodyGhost);
  const rightAileron = createHingedBox(root, 2.2, 0.08, 0.38, 4.55, 0.04, 2.15, bodyGhost);
  addWingtipNavLights(root, 6.26, 0.12, 1.0, navMats);
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.08, 8, 8), navMats.strobeMat, 0, 0.74, 2.8);

  const missileSlots = mountSidewinders(root, hornetDef.missileHardpoints, missileMat, darkMetal, maverickBlue, sidewinderGeos);

  // Swept twin horizontal stabilators + twin outward-canted Super Hornet vertical tails
  const elevator = new THREE.Group();
  elevator.position.set(0, -0.02, 4.05);
  addMesh(elevator, createAeroSurface([[-0.92, -0.62], [-3.4, 0.65], [-3.4, 1.38], [-0.92, 1.0]], 0.1), bodySlate, 0, 0, 0, true, true);
  addMesh(elevator, createAeroSurface([[0.92, -0.62], [0.92, 1.0], [3.4, 1.38], [3.4, 0.65]], 0.1), bodySlate, 0, 0, 0, true, true);
  root.add(elevator);

  const vTailGeo = createAeroSurface([[1.4, 0.38], [3.35, 2.95], [4.38, 2.95], [4.55, 0.35]], 0.11, 'vertical');
  const vTipGeo = createAeroSurface([[3.02, 2.52], [3.35, 2.95], [4.38, 2.95], [4.42, 2.52]], 0.125, 'vertical');
  const rudders: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const finGroup = new THREE.Group();
    finGroup.position.set(side * 0.86, 0.25, 0.25);
    finGroup.rotation.z = -side * 0.34;
    addMesh(finGroup, vTailGeo, maverickBlack, 0, 0, 0, true, true);
    addMesh(finGroup, vTipGeo, maverickBlue, 0, 0, 0);
    addBox(finGroup, 0.135, 0.12, 1.05, maverickGold, 0, 2.46, 3.7);
    const rud = createHingedBox(finGroup, 0.08, 1.9, 0.4, 0, 1.48, 4.35, bodyGhost);
    rudders.push(rud);
    root.add(finGroup);
  }

  // Articulated carrier arrestor tailhook between dual F414 feathered nozzles
  const hookPivot = new THREE.Group();
  hookPivot.position.set(0, -0.35, 3.55);
  addBox(hookPivot, 0.12, 0.12, 1.9, darkMetal, 0, 0, 0.95);
  addBox(hookPivot, 0.14, 0.14, 0.55, hookStripeMat, 0, -0.02, 1.55);
  addBox(hookPivot, 0.22, 0.22, 0.22, maverickBlack, 0, -0.06, 1.92);
  root.add(hookPivot);

  const afterburners: ReturnType<typeof createAfterburnerAssembly>[] = [];
  for (const side of [-1, 1] as const) {
    const nx = side * 0.5;
    createFeatheredNozzle(root, 0.48, 0.38, 0.84, nx, -0.01, 4.38, darkMetal, bodySlate, 12);
    afterburners.push(
      createAfterburnerAssembly(root, {
        glowRadius: 0.34,
        glowPos: [nx, -0.01, 5.18],
        abPos: [nx, -0.01, 5.16],
        outerR: 0.36,
        flameLen: 4.5,
        innerLen: 2.8,
        lightPos: [nx, 0.08, 6.4],
        withDiamonds: true,
      }),
    );
  }

  const machCone = createMachCone();
  root.add(machCone.mesh);
  const wingtipVapor = createWingtipVaporVisual(root, [
    [-6.24, 0.04, 2.35, 1.05],
    [6.24, 0.04, 2.35, 1.05],
    [-1.4, 0.14, -0.6, 0.78],
    [1.4, 0.14, -0.6, 0.78],
  ]);

  const landingGear = createRetractableGear(root, hornetDef.gearHeight, darkMetal, {
    noseRadius: 0.05,
    noseStrutH: 1.05,
    noseY: -0.92,
    noseZ: -3.7,
    noseWheelR: 0.24,
    noseWheelW: 0.18,
    mainRadius: 0.06,
    mainStrutH: 1.25,
    mainY: -0.88,
    mainZ: 1.05,
    mainStrutX: 1.32,
    mainWheelX: 1.56,
    mainTilt: 0.32,
    mainWheelR: 0.3,
    mainWheelW: 0.2,
  });

  const landingLight = createLandingLight(root, -0.7, -3.9, 320, -3.4, -46);
  let gearDeploy = 1;
  let hookDeploy = 0;
  const turret = hornetDef.turretMount ? createAircraftTurretVisual(root, hornetDef.turretMount, bodySlate, darkMetal) : null;
  const cockpit = createJetCockpit();
  // Align F-16 cockpit eye [0, 0.76, -2.68] to F/A-18E eye [0, 0.84, -3.1]
  cockpit.group.position.set(0, 0.08, -0.42);
  root.add(cockpit.group);

  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpit,
    landingLight,
    updateVisuals(state, input, dt, elapsed, weapons, inCockpit = false, failures): void {
      applyControlSurfaces(leftFlap, rightFlap, leftAileron, rightAileron, elevator, state.flaps, input?.roll ?? 0, input?.pitch ?? 0, 0.52, 0.42, 0.36);
      const yawDefl = input?.yaw ?? 0;
      for (const r of rudders) r.rotation.y = yawDefl * 0.38;
      dorsalStrobe.visible = !state.crashed && elapsed % 1.2 < 0.08;
      if (turret) updateAircraftTurretVisual(turret, weapons, state.crashed, elapsed);

      if (weapons && weapons.aircraftId === 'hornet') {
        for (let i = 0; i < missileSlots.length; i++) {
          missileSlots[i].visible = Boolean(weapons.ammoMask[i]);
        }
      }

      const stepDt = dt > 0 ? dt : 0;
      if (stepDt > 0) {
        const wantGear = !failures?.gearJam && (state.onGround || state.aglFeet < 85 || state.flaps > 0.25);
        gearDeploy += ((wantGear ? 1 : 0) - gearDeploy) * (1 - Math.exp(-4.5 * stepDt));
        const wantHook = state.flaps > 0.25 || (state.onCarrier && state.aglFeet < 40);
        hookDeploy += ((wantHook ? 1 : 0) - hookDeploy) * (1 - Math.exp(-6 * stepDt));
      }
      hookPivot.rotation.x = hookDeploy * 0.62;
      landingGear.visible = gearDeploy > 0.03;
      landingGear.scale.set(1, Math.max(0.05, gearDeploy), 1);

      const engineDead = state.crashed || Boolean(failures?.engineOut) || state.fuel <= 0;
      const abFrac = state.afterburner ? Math.max(0.15, computeThrottleSplit(hornetDef, state.throttle).abFrac) : 0;
      for (const ab of afterburners) ab.update(state.afterburner, engineDead, state.throttle, abFrac, 1.0, 3.8, 5.5, elapsed);
      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
    },
    resetState(): void {
      gearDeploy = 1;
      hookDeploy = 0;
    },
  };
}

/** F-35B Lightning II (Naval Panther Stealth STOVL). */
export function createVtolModel(
  textures: ProceduralTextures,
  navMats: ReturnType<typeof createNavLightMaterials>,
  sidewinderGeos: ReturnType<typeof createSidewinderGeometries>,
): AircraftVisual {
  const root = new THREE.Group();
  const cabinHideable: THREE.Object3D[] = [];
  const vtolDef = getAircraftDef('vtol');

  const stealthBody = makePanelMaterial(0x4b5563, 0.46, 0.38, textures);
  const stealthTrim = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.42, envMapIntensity: 1.1 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x161e2b, roughness: 0.32, metalness: 0.82, envMapIntensity: 1.25 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.38, metalness: 0.28 });
  const missileMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.25 });
  const canopyMat = makeCanopyMaterial(0x8c703b, 0x16120a, 0.65);

  const fuseGeo = createLoftedFuselage(
    [
      { z: -7.4, y: -0.02, rx: 0.04, ry: 0.03 },
      { z: -5.3, y: 0.0, rx: 0.56, ry: 0.42, chine: 0.25, flatBot: 0.65 },
      { z: -3.2, y: 0.03, rx: 0.86, ry: 0.56, chine: 0.38, flatBot: 0.7 },
      { z: 0.0, y: 0.02, rx: 1.12, ry: 0.62, chine: 0.28, flatBot: 0.68 },
      { z: 3.3, y: 0.0, rx: 0.88, ry: 0.54, flatBot: 0.55 },
      { z: 4.5, y: -0.03, rx: 0.62, ry: 0.5 },
    ],
    18,
  );
  cabinHideable.push(addMesh(root, fuseGeo, stealthBody, 0, 0, 0, true, true));

  const nose = addMesh(root, new THREE.ConeGeometry(0.54, 2.1, 6), stealthTrim, 0, -0.01, -6.35, true, true);
  nose.rotation.x = -Math.PI / 2;

  for (const side of [-1, 1] as const) {
    addBox(root, 0.46, 0.56, 3.6, stealthTrim, side * 0.88, -0.1, -1.65, true, true);
    addBox(root, 0.36, 0.46, 0.14, darkMetal, side * 0.88, -0.1, -3.48);
  }

  const canopy = addMesh(root, new THREE.SphereGeometry(0.62, 18, 12), canopyMat, 0, 0.52, -2.55, true, false);
  canopy.scale.set(0.94, 0.76, 2.75);
  cabinHideable.push(canopy);
  cabinHideable.push(addBox(root, 0.78, 0.08, 0.14, stealthTrim, 0, 0.76, -2.0));
  addCockpitCrew(root, cabinHideable, 0.5, -2.65, -3.85, darkMetal);

  addBox(root, 0.86, 0.12, 1.25, darkMetal, 0, 0.48, -1.05);
  const liftFanGlowMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const liftFanNozzleMat = new THREE.MeshBasicMaterial({ color: 0x1e293b });
  addMesh(root, new THREE.CircleGeometry(0.38, 12), liftFanGlowMat, 0, 0.55, -1.05).rotation.x = -Math.PI / 2;
  addMesh(root, new THREE.CircleGeometry(0.42, 12), liftFanNozzleMat, 0, -0.58, -1.05).rotation.x = Math.PI / 2;

  const liftFanDoorPivot = new THREE.Group();
  liftFanDoorPivot.position.set(0, 0.54, -1.68);
  addBox(liftFanDoorPivot, 0.92, 0.08, 1.28, stealthBody, 0, 0.04, 0.64, true, true);
  root.add(liftFanDoorPivot);
  cabinHideable.push(liftFanDoorPivot);

  const wingGeo = createAeroSurface(
    [
      [-0.75, -2.65],
      [-1.18, -1.15],
      [-5.05, 0.9],
      [-5.05, 1.95],
      [-1.08, 2.15],
      [1.08, 2.15],
      [5.05, 1.95],
      [5.05, 0.9],
      [1.18, -1.15],
      [0.75, -2.65],
    ],
    0.12,
  );
  addMesh(root, wingGeo, stealthBody, 0, 0.02, 0, true, true);

  const leftFlap = createHingedBox(root, 1.55, 0.08, 0.42, -1.9, 0.02, 2.02, stealthTrim);
  const rightFlap = createHingedBox(root, 1.55, 0.08, 0.42, 1.9, 0.02, 2.02, stealthTrim);
  const leftAileron = createHingedBox(root, 1.85, 0.08, 0.36, -3.75, 0.02, 1.96, stealthBody);
  const rightAileron = createHingedBox(root, 1.85, 0.08, 0.36, 3.75, 0.02, 1.96, stealthBody);
  addWingtipNavLights(root, 5.12, 0.06, 1.0, navMats);
  const dorsalStrobe = addMesh(root, new THREE.SphereGeometry(0.075, 8, 8), navMats.strobeMat, 0, 0.56, 2.4);

  const missileSlots = mountSidewinders(root, vtolDef.missileHardpoints, missileMat, darkMetal, accentMat, sidewinderGeos);

  const elevator = new THREE.Group();
  elevator.position.set(0, -0.02, 3.65);
  addMesh(elevator, createAeroSurface([[-0.8, -0.5], [-2.9, 0.55], [-2.9, 1.2], [-0.8, 0.9]], 0.09), stealthTrim, 0, 0, 0, true, true);
  addMesh(elevator, createAeroSurface([[0.8, -0.5], [0.8, 0.9], [2.9, 1.2], [2.9, 0.55]], 0.09), stealthTrim, 0, 0, 0, true, true);
  root.add(elevator);

  const vFinGeo = createAeroSurface([[1.35, 0.35], [3.35, 2.75], [4.25, 2.75], [4.35, 0.35]], 0.11, 'vertical');
  const vStripeGeo = createAeroSurface([[2.95, 2.42], [3.35, 2.75], [4.25, 2.75], [4.28, 2.42]], 0.125, 'vertical');
  const rudders: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const finGroup = new THREE.Group();
    finGroup.position.set(side * 0.72, 0.15, 0.2);
    finGroup.rotation.z = -side * 0.28;
    addMesh(finGroup, vFinGeo, stealthTrim, 0, 0, 0, true, true);
    addMesh(finGroup, vStripeGeo, accentMat, 0, 0, 0);
    const r = createHingedBox(finGroup, 0.08, 1.9, 0.38, 0, 1.45, 4.1, stealthBody);
    rudders.push(r);
    root.add(finGroup);
  }

  const nozzlePivot = new THREE.Group();
  nozzlePivot.position.set(0, -0.04, 4.45);
  root.add(nozzlePivot);
  createFeatheredNozzle(nozzlePivot, 0.56, 0.45, 0.96, 0, 0, 0.05, darkMetal, stealthTrim, 12);

  const afterburner = createAfterburnerAssembly(nozzlePivot, {
    glowRadius: 0.42,
    glowPos: [0, 0, 1.0],
    abPos: [0, 0, 0.96],
    outerR: 0.42,
    flameLen: 4.6,
    innerLen: 3.0,
    lightPos: [0, 0, 2.4],
  });

  const machCone = createMachCone();
  root.add(machCone.mesh);
  const wingtipVapor = createWingtipVaporVisual(root, [
    [-5.05, 0.04, 1.95, 1.0],
    [5.05, 0.04, 1.95, 1.0],
    [-1.25, 0.1, -0.6, 0.7],
    [1.25, 0.1, -0.6, 0.7],
  ]);

  const landingGear = createRetractableGear(root, vtolDef.gearHeight, darkMetal, {
    noseRadius: 0.05,
    noseStrutH: 1.02,
    noseY: -0.88,
    noseZ: -3.15,
    noseWheelR: 0.24,
    noseWheelW: 0.15,
    mainRadius: 0.06,
    mainStrutH: 1.2,
    mainY: -0.86,
    mainZ: 0.9,
    mainStrutX: 1.22,
    mainWheelX: 1.4,
    mainTilt: 0.3,
    mainWheelR: 0.3,
    mainWheelW: 0.19,
  });

  const landingLight = createLandingLight(root, -0.65, -3.45, 320, -3.4, -46);
  let gearDeploy = 1;
  const turret = vtolDef.turretMount ? createAircraftTurretVisual(root, vtolDef.turretMount, stealthTrim, darkMetal) : null;
  const cockpit = createVtolCockpit();
  root.add(cockpit.group);

  return {
    root,
    cabinHideable,
    canopyMesh: canopy,
    cockpit,
    landingLight,
    updateVisuals(state, input, dt, elapsed, weapons, inCockpit = false, failures): void {
      applyControlSurfaces(leftFlap, rightFlap, leftAileron, rightAileron, elevator, state.flaps, input?.roll ?? 0, input?.pitch ?? 0, 0.5, 0.4, 0.34);
      const yawDefl = input?.yaw ?? 0;
      for (const r of rudders) r.rotation.y = yawDefl * 0.36;
      dorsalStrobe.visible = !state.crashed && elapsed % 1.2 < 0.08;
      if (turret) updateAircraftTurretVisual(turret, weapons, state.crashed, elapsed);

      if (weapons && weapons.aircraftId === 'vtol') {
        for (let i = 0; i < missileSlots.length; i++) {
          missileSlots[i].visible = Boolean(weapons.ammoMask[i]);
        }
      }

      const stepDt = dt > 0 ? dt : 0;
      if (stepDt > 0) {
        const wantGear =
          !failures?.gearJam &&
          (state.onGround || state.aglFeet < 85 || state.flaps > 0.25 || (state.nozzleDeg ?? 0) >= 35);
        gearDeploy += ((wantGear ? 1 : 0) - gearDeploy) * (1 - Math.exp(-4.5 * stepDt));
      }
      landingGear.visible = gearDeploy > 0.03;
      landingGear.scale.set(1, Math.max(0.05, gearDeploy), 1);

      const nozDeg = clamp(state.nozzleDeg ?? 0, 0, 90);
      const nozFrac = clamp(nozDeg / 90, 0, 1);
      liftFanDoorPivot.rotation.x = -nozFrac * 1.15;
      nozzlePivot.rotation.x = nozDeg * DEG2RAD;

      const engineDead = state.crashed || Boolean(failures?.engineOut) || state.fuel <= 0;
      if (nozDeg > 15 && !engineDead && state.throttle > 0.1) {
        const liftGlow = clamp(nozFrac * state.throttle * 1.4, 0.2, 1.5);
        liftFanGlowMat.color.setRGB(0.25 * liftGlow, 0.7 * liftGlow, 1.1 * liftGlow);
        liftFanNozzleMat.color.setRGB(1.8 * liftGlow, 0.85 * liftGlow, 0.25 * liftGlow);
      } else {
        liftFanGlowMat.color.setHex(0x0f172a);
        liftFanNozzleMat.color.setHex(0x1e293b);
      }

      const showJetFlame = !engineDead && (state.afterburner || (nozDeg >= 30 && state.throttle > 0.35));
      const powerFrac = state.afterburner
        ? Math.max(0.25, computeThrottleSplit(vtolDef, state.throttle).abFrac)
        : clamp(state.throttle * 0.72, 0.2, 0.75);
      const lenFactor = nozDeg >= 45 ? 0.42 : 1.0;
      afterburner.update(showJetFlame, engineDead, state.throttle, powerFrac, lenFactor, 3.8, 5.5, elapsed);
      machCone.update(state.mach, state.crashed || inCockpit, elapsed);
      wingtipVapor.update(state);
    },
    resetState(): void {
      gearDeploy = 1;
    },
  };
}
