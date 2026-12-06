import * as THREE from 'three';
import { getAircraftDef } from './aircraft';
import { clamp } from './math';
import type { FlightState } from './physics';
import type { ProceduralTextures } from './textures';
import type { TargetEntity, WeaponEvent, WeaponSystemState } from './weapons';

const MAX_ACTIVE_MISSILES = 12;
const MAX_PUFFS = 640;
const MAX_EXPLOSIONS = 8;
const _tmpVec = new THREE.Vector3();

interface PuffSlot {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  startScale: number;
  endScale: number;
  r0: number;
  g0: number;
  b0: number;
  r1: number;
  g1: number;
  b1: number;
  drag: number;
  buoyancy: number;
}

interface ExplosionSlot {
  active: boolean;
  age: number;
  duration: number;
  isWater: boolean;
  core: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  light: THREE.PointLight;
}

interface MissileVisualSlot {
  root: THREE.Group;
  plume: THREE.Group;
  halo: THREE.Sprite;
}

interface TargetVisualSlot {
  id: string;
  kind: 'drone' | 'barge';
  root: THREE.Group;
  prop?: THREE.Object3D;
  smokeAcc: number;
}

export interface EffectsManager {
  handleEvents(events: readonly WeaponEvent[], aircraftPos: THREE.Vector3): void;
  update(
    weapons: WeaponSystemState,
    state: FlightState,
    cameraPos: THREE.Vector3,
    dt: number,
    elapsed: number,
  ): void;
  getCameraShakeOffset(dt: number, out: THREE.Vector3): void;
  reset(): void;
  dispose(): void;
}

// Shared AIM-9 Sidewinder geometry & material builder for both wing rails and active projectiles
export function createSidewinderVisual(
  bodyMat: THREE.Material,
  darkMat: THREE.Material,
  bandMat: THREE.Material,
): THREE.Group {
  const group = new THREE.Group();

  const bodyGeo = new THREE.CylinderGeometry(0.068, 0.068, 2.35, 10);
  bodyGeo.rotateX(-Math.PI / 2);
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.castShadow = true;
  group.add(body);

  const noseGeo = new THREE.ConeGeometry(0.068, 0.28, 10);
  noseGeo.rotateX(-Math.PI / 2);
  const nose = new THREE.Mesh(noseGeo, darkMat);
  nose.position.set(0, 0, -1.31);
  group.add(nose);

  const bandGeo = new THREE.CylinderGeometry(0.071, 0.071, 0.12, 10);
  bandGeo.rotateX(-Math.PI / 2);
  const band = new THREE.Mesh(bandGeo, bandMat);
  band.position.set(0, 0, -0.55);
  group.add(band);

  // Forward guidance canards + aft stabilizer fins
  const canardH = new THREE.BoxGeometry(0.32, 0.018, 0.16);
  const canardV = new THREE.BoxGeometry(0.018, 0.32, 0.16);
  const finH = new THREE.BoxGeometry(0.42, 0.022, 0.26);
  const finV = new THREE.BoxGeometry(0.022, 0.42, 0.26);

  for (const [geo, z] of [
    [canardH, -0.82],
    [canardV, -0.82],
    [finH, 0.94],
    [finV, 0.94],
  ] as const) {
    const m = new THREE.Mesh(geo, darkMat);
    m.position.set(0, 0, z);
    group.add(m);
  }

  return group;
}

export function createEffectsManager(scene: THREE.Scene, textures: ProceduralTextures): EffectsManager {
  const root = new THREE.Group();
  scene.add(root);

  const missileBodyMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.25 });
  const missileDarkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.6 });
  const missileBandMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.2 });

  const plumeOuterGeo = new THREE.ConeGeometry(0.18, 2.2, 8);
  plumeOuterGeo.rotateX(Math.PI / 2);
  plumeOuterGeo.translate(0, 0, 1.1);
  const plumeOuterMat = new THREE.MeshBasicMaterial({
    color: 0xff8a1a,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  plumeOuterMat.color.setRGB(3.2, 1.3, 0.25);

  const plumeInnerGeo = new THREE.ConeGeometry(0.09, 1.15, 8);
  plumeInnerGeo.rotateX(Math.PI / 2);
  plumeInnerGeo.translate(0, 0, 0.58);
  const plumeInnerMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  plumeInnerMat.color.setRGB(3.8, 3.3, 2.1);

  const haloMat = new THREE.SpriteMaterial({
    map: textures.glowHalo,
    color: 0xffaa44,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  haloMat.color.setRGB(2.5, 1.4, 0.45);

  const missileSlots: MissileVisualSlot[] = [];
  for (let i = 0; i < MAX_ACTIVE_MISSILES; i++) {
    const mGroup = createSidewinderVisual(missileBodyMat, missileDarkMat, missileBandMat);
    const plume = new THREE.Group();
    plume.position.set(0, 0, 1.2);
    plume.add(new THREE.Mesh(plumeOuterGeo, plumeOuterMat), new THREE.Mesh(plumeInnerGeo, plumeInnerMat));
    const halo = new THREE.Sprite(haloMat);
    halo.scale.setScalar(2.4);
    plume.add(halo);
    mGroup.add(plume);
    mGroup.visible = false;
    root.add(mGroup);
    missileSlots.push({ root: mGroup, plume, halo });
  }

  const missileLight = new THREE.PointLight(0xff8c2b, 0, 85, 1.4);
  root.add(missileLight);

  // Instanced puff pool (missile smoke, fireballs, ocean spray, tire smoke)
  const puffGeo = new THREE.IcosahedronGeometry(1, 1);
  const puffMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.95,
    metalness: 0.0,
    envMapIntensity: 0.65,
  });
  const puffsMesh = new THREE.InstancedMesh(puffGeo, puffMat, MAX_PUFFS);
  puffsMesh.frustumCulled = false;
  puffsMesh.count = 0;
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color(0xffffff);
  const tmpColor2 = new THREE.Color(0xffffff);
  for (let i = 0; i < MAX_PUFFS; i++) {
    puffsMesh.setMatrixAt(i, dummy.matrix);
    puffsMesh.setColorAt(i, tmpColor);
  }
  root.add(puffsMesh);

  const puffs: PuffSlot[] = [];

  function spawnPuff(opts: {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    life: number;
    startScale: number;
    endScale: number;
    c0: [number, number, number];
    c1: [number, number, number];
    drag?: number;
    buoyancy?: number;
  }): void {
    if (puffs.length >= MAX_PUFFS) {
      // Recycle oldest slot
      puffs.shift();
    }
    puffs.push({
      x: opts.x,
      y: opts.y,
      z: opts.z,
      vx: opts.vx,
      vy: opts.vy,
      vz: opts.vz,
      age: 0,
      life: opts.life,
      startScale: opts.startScale,
      endScale: opts.endScale,
      r0: opts.c0[0],
      g0: opts.c0[1],
      b0: opts.c0[2],
      r1: opts.c1[0],
      g1: opts.c1[1],
      b1: opts.c1[2],
      drag: opts.drag ?? 1.6,
      buoyancy: opts.buoyancy ?? 1.8,
    });
  }

  // Explosion flash & shockwave pool
  const coreGeo = new THREE.SphereGeometry(1, 12, 10);
  const ringGeo = new THREE.RingGeometry(0.68, 1.0, 28);
  ringGeo.rotateX(-Math.PI / 2);

  const explosions: ExplosionSlot[] = [];
  for (let i = 0; i < MAX_EXPLOSIONS; i++) {
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffaa44,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.visible = false;

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffedd5,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.visible = false;

    const light = new THREE.PointLight(0xff8c2b, 0, 220, 1.3);
    root.add(core, ring, light);
    explosions.push({
      active: false,
      age: 0,
      duration: 1,
      isWater: false,
      core,
      coreMat,
      ring,
      ringMat,
      light,
    });
  }

  // Target visual templates
  const droneBodyMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.35, metalness: 0.25 });
  const droneStripeMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4, metalness: 0.1 });
  const droneDarkMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5, metalness: 0.7 });
  const droneBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff4500 });
  droneBeaconMat.color.setRGB(2.6, 0.85, 0.15);

  const bargeHullMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.65, metalness: 0.55 });
  const bargeDeckMat = new THREE.MeshStandardMaterial({
    map: textures.targetDeck,
    roughness: 0.75,
    metalness: 0.15,
  });
  const bargeBeaconMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  bargeBeaconMat.color.setRGB(2.4, 1.6, 0.25);

  const targetVisuals = new Map<string, TargetVisualSlot>();

  function buildTargetSlot(t: TargetEntity): TargetVisualSlot {
    const group = new THREE.Group();
    if (t.kind === 'drone') {
      const fuseGeo = new THREE.CylinderGeometry(0.42, 0.28, 5.4, 10);
      fuseGeo.rotateX(-Math.PI / 2);
      const fuse = new THREE.Mesh(fuseGeo, droneBodyMat);
      fuse.castShadow = true;

      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.4, 10), droneStripeMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(0, 0, -3.4);

      const wing = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.12, 1.15), droneBodyMat);
      wing.position.set(0, 0.12, -0.3);
      wing.castShadow = true;

      const tipStripeL = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.14, 1.17), droneStripeMat);
      tipStripeL.position.set(-3.2, 0.12, -0.3);
      const tipStripeR = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.14, 1.17), droneStripeMat);
      tipStripeR.position.set(3.2, 0.12, -0.3);

      const vTail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.35, 0.9), droneStripeMat);
      vTail.position.set(0, 0.72, 2.25);

      const hTail = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.09, 0.65), droneBodyMat);
      hTail.position.set(0, 0.15, 2.3);

      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 8), droneBeaconMat);
      beacon.position.set(0, 0.45, 0.1);

      const prop = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.12, 0.05), droneDarkMat);
      prop.position.set(0, 0, 2.8);

      group.add(fuse, nose, wing, tipStripeL, tipStripeR, vTail, hTail, beacon, prop);
      root.add(group);
      return { id: t.id, kind: t.kind, root: group, prop, smokeAcc: 0 };
    }

    const hull = new THREE.Mesh(new THREE.BoxGeometry(11, 2.2, 26), bargeHullMat);
    hull.position.set(0, 0.9, 0);
    hull.castShadow = true;
    hull.receiveShadow = true;

    const deck = new THREE.Mesh(new THREE.PlaneGeometry(10.2, 24.5), bargeDeckMat);
    deck.rotation.x = -Math.PI / 2;
    deck.position.set(0, 2.04, 0);
    deck.receiveShadow = true;

    const tower = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.4, 3.6), bargeHullMat);
    tower.position.set(0, 3.2, 8.8);
    tower.castShadow = true;

    const beaconGeo = new THREE.SphereGeometry(0.32, 8, 8);
    for (const [bx, bz] of [
      [-4.8, -11.6],
      [4.8, -11.6],
      [-4.8, 11.6],
      [4.8, 11.6],
    ] as const) {
      const b = new THREE.Mesh(beaconGeo, bargeBeaconMat);
      b.position.set(bx, 2.3, bz);
      group.add(b);
    }

    group.add(hull, deck, tower);
    root.add(group);
    return { id: t.id, kind: t.kind, root: group, smokeAcc: 0 };
  }

  let shakeIntensity = 0;
  let shakeTime = 0;
  let wasOnGround = true;
  let contrailAcc = 0;
  let missileSmokeAcc = 0;

  function triggerExplosion(pos: THREE.Vector3, isWater: boolean, distToAircraft: number): void {
    let slot = explosions.find((e) => !e.active);
    if (!slot) slot = explosions[0];

    slot.active = true;
    slot.age = 0;
    slot.duration = isWater ? 1.0 : 1.15;
    slot.isWater = isWater;

    slot.core.position.copy(pos);
    slot.core.visible = !isWater;
    slot.core.scale.setScalar(1.2);
    slot.coreMat.color.setRGB(3.8, 2.0, 0.55);
    slot.coreMat.opacity = 1;

    slot.ring.position.set(pos.x, isWater ? 0.25 : pos.y + 0.35, pos.z);
    slot.ring.visible = true;
    slot.ring.scale.setScalar(1.5);
    slot.ringMat.color.setHex(isWater ? 0xe0f2fe : 0xffedd5);
    slot.ringMat.opacity = 0.85;

    slot.light.position.set(pos.x, pos.y + 4, pos.z);
    slot.light.intensity = isWater ? 0 : 28;

    shakeIntensity = Math.max(shakeIntensity, clamp(1.35 / (1 + distToAircraft * 0.0045), 0.04, 0.75));

    if (isWater) {
      for (let i = 0; i < 20; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 4 + Math.random() * 14;
        spawnPuff({
          x: pos.x + (Math.random() - 0.5) * 4,
          y: 0.6,
          z: pos.z + (Math.random() - 0.5) * 4,
          vx: Math.cos(ang) * spd,
          vy: 14 + Math.random() * 26,
          vz: Math.sin(ang) * spd,
          life: 0.9 + Math.random() * 0.7,
          startScale: 2.0 + Math.random() * 1.5,
          endScale: 5.5 + Math.random() * 3.5,
          c0: [0.95, 0.98, 1.0],
          c1: [0.75, 0.86, 0.94],
          drag: 1.9,
          buoyancy: -18,
        });
      }
      return;
    }

    // Fiery core puffs that cool to dark smoke plume
    for (let i = 0; i < 26; i++) {
      const theta = Math.random() * Math.PI * 2;
      const upBias = 0.2 + Math.random() * 0.95;
      const spd = 8 + Math.random() * 24;
      const fiery = i < 16;
      spawnPuff({
        x: pos.x + (Math.random() - 0.5) * 3,
        y: pos.y + 1.2 + Math.random() * 2,
        z: pos.z + (Math.random() - 0.5) * 3,
        vx: Math.cos(theta) * spd * (1 - upBias * 0.45),
        vy: spd * upBias + 6,
        vz: Math.sin(theta) * spd * (1 - upBias * 0.45),
        life: fiery ? 1.4 + Math.random() * 1.1 : 2.2 + Math.random() * 1.4,
        startScale: 2.5 + Math.random() * 2.0,
        endScale: 9.0 + Math.random() * 6.5,
        c0: fiery ? [3.2, 1.35, 0.22] : [0.22, 0.2, 0.19],
        c1: [0.11, 0.11, 0.12],
        drag: 2.4,
        buoyancy: 6.5,
      });
    }
  }

  return {
    handleEvents(events, aircraftPos): void {
      for (const ev of events) {
        if (ev.type === 'launch') {
          shakeIntensity = Math.max(shakeIntensity, 0.14);
          for (let i = 0; i < 8; i++) {
            spawnPuff({
              x: ev.position.x - ev.direction.x * (1.2 + i * 0.4),
              y: ev.position.y - ev.direction.y * (1.2 + i * 0.4),
              z: ev.position.z - ev.direction.z * (1.2 + i * 0.4),
              vx: -ev.direction.x * (8 + Math.random() * 10) + (Math.random() - 0.5) * 4,
              vy: -ev.direction.y * 8 + (Math.random() - 0.5) * 4,
              vz: -ev.direction.z * (8 + Math.random() * 10) + (Math.random() - 0.5) * 4,
              life: 1.5 + Math.random() * 0.8,
              startScale: 0.7,
              endScale: 3.4,
              c0: [1.3, 1.1, 0.85],
              c1: [0.65, 0.68, 0.72],
              drag: 2.6,
              buoyancy: 1.2,
            });
          }
        } else if (ev.type === 'impact') {
          const dist = ev.position.distanceTo(aircraftPos);
          triggerExplosion(ev.position, ev.kind === 'water', dist);
        }
      }
    },

    update(weapons, state, _cameraPos, dt, elapsed): void {
      const stepDt = dt > 0 ? dt : 0;

      // Sync active missile meshes & spawn dense rocket smoke trail
      let primaryBurning: THREE.Vector3 | null = null;
      const emitSmoke = stepDt > 0;
      missileSmokeAcc += stepDt;
      const spawnSmokeThisFrame = emitSmoke && missileSmokeAcc >= 1 / 90;
      if (spawnSmokeThisFrame) missileSmokeAcc = 0;

      for (let i = 0; i < MAX_ACTIVE_MISSILES; i++) {
        const slot = missileSlots[i];
        const m = weapons.missiles[i];
        if (!m || !m.active) {
          slot.root.visible = false;
          continue;
        }
        slot.root.visible = true;
        slot.root.position.copy(m.position);
        slot.root.quaternion.copy(m.quaternion);

        const burning = m.burnRemaining > 0;
        slot.plume.visible = burning;
        if (burning) {
          const flicker = 0.85 + 0.25 * Math.sin(elapsed * 85 + i * 2.1);
          slot.plume.scale.set(0.9 + 0.15 * flicker, 0.9 + 0.15 * flicker, 0.85 + 0.35 * flicker);
          if (!primaryBurning) primaryBurning = m.position;

          if (spawnSmokeThisFrame) {
            _tmpVec.set(0, 0, 1.5).applyQuaternion(m.quaternion).add(m.position);
            spawnPuff({
              x: _tmpVec.x + (Math.random() - 0.5) * 0.25,
              y: _tmpVec.y + (Math.random() - 0.5) * 0.25,
              z: _tmpVec.z + (Math.random() - 0.5) * 0.25,
              vx: (Math.random() - 0.5) * 2.2,
              vy: 0.6 + Math.random() * 1.2,
              vz: (Math.random() - 0.5) * 2.2,
              life: 3.6 + Math.random() * 1.4,
              startScale: 0.45,
              endScale: 3.2,
              c0: [0.98, 0.94, 0.88],
              c1: [0.68, 0.72, 0.78],
              drag: 2.2,
              buoyancy: 0.9,
            });
          }
        }
      }

      if (primaryBurning) {
        missileLight.position.copy(primaryBurning);
        missileLight.intensity = 7.5;
      } else {
        missileLight.intensity = 0;
      }

      // Sync target drones & naval barges
      for (const t of weapons.targets) {
        let slot = targetVisuals.get(t.id);
        if (!slot) {
          slot = buildTargetSlot(t);
          targetVisuals.set(t.id, slot);
        }
        slot.root.visible = t.alive;
        if (!t.alive) continue;

        slot.root.position.copy(t.position);
        if (t.kind === 'drone') {
          slot.root.rotation.y = -t.headingRad;
          slot.root.rotation.z = t.angularSpeed > 0 ? -0.32 : 0.32;
          if (slot.prop && stepDt > 0) {
            slot.prop.rotation.z += 36 * stepDt;
          }
          slot.smokeAcc += stepDt;
          if (slot.smokeAcc >= 0.08) {
            slot.smokeAcc = 0;
            spawnPuff({
              x: t.position.x,
              y: t.position.y,
              z: t.position.z,
              vx: (Math.random() - 0.5) * 1.2,
              vy: 0.3,
              vz: (Math.random() - 0.5) * 1.2,
              life: 3.0,
              startScale: 0.55,
              endScale: 2.2,
              c0: [0.98, 0.98, 0.98],
              c1: [0.8, 0.85, 0.9],
              drag: 1.5,
              buoyancy: 0.4,
            });
          }
        } else {
          slot.root.rotation.y = -t.headingRad;
          slot.root.rotation.z = 0.03 * Math.sin(elapsed * 1.6 + t.phase);
          slot.root.rotation.x = 0.02 * Math.cos(elapsed * 1.3 + t.phase);
        }
      }

      // Touchdown tire smoke & high-altitude F-16 contrails
      if (!wasOnGround && state.onGround && !state.crashed && stepDt > 0) {
        const gearY = getAircraftDef(state.aircraftId).gearHeight;
        for (const side of [-1, 1] as const) {
          _tmpVec.set(side * 1.1, -gearY + 0.25, 0.4).applyQuaternion(state.quaternion);
          for (let k = 0; k < 3; k++) {
            spawnPuff({
              x: state.position.x + _tmpVec.x + (Math.random() - 0.5) * 0.4,
              y: state.position.y + _tmpVec.y,
              z: state.position.z + _tmpVec.z + (Math.random() - 0.5) * 0.4,
              vx: state.velocity.x * 0.2 + (Math.random() - 0.5) * 3,
              vy: 0.8 + Math.random() * 1.6,
              vz: state.velocity.z * 0.2 + (Math.random() - 0.5) * 3,
              life: 1.1,
              startScale: 0.38,
              endScale: 1.8,
              c0: [0.92, 0.94, 0.96],
              c1: [0.76, 0.78, 0.82],
              drag: 2.8,
              buoyancy: 1.1,
            });
          }
        }
      }
      wasOnGround = state.onGround;

      if (state.aircraftId === 'jet' && !state.crashed && !state.onGround && state.altitudeFeet > 3800 && stepDt > 0) {
        contrailAcc += stepDt;
        if (contrailAcc >= 0.045) {
          contrailAcc = 0;
          _tmpVec.set(0, -0.02, 6.2).applyQuaternion(state.quaternion).add(state.position);
          spawnPuff({
            x: _tmpVec.x,
            y: _tmpVec.y,
            z: _tmpVec.z,
            vx: 0,
            vy: 0,
            vz: 0,
            life: 4.5,
            startScale: 0.5,
            endScale: 3.8,
            c0: [0.96, 0.98, 1.0],
            c1: [0.85, 0.9, 0.96],
            drag: 1.2,
            buoyancy: 0.15,
          });
        }
      }

      // Step & upload instanced puff pool
      if (stepDt > 0) {
        let write = 0;
        for (let i = 0; i < puffs.length; i++) {
          const p = puffs[i];
          p.age += stepDt;
          if (p.age >= p.life) continue;
          const damp = Math.exp(-p.drag * stepDt);
          p.vx *= damp;
          p.vz *= damp;
          p.vy = p.vy * damp + p.buoyancy * stepDt;
          p.x += p.vx * stepDt;
          p.y += p.vy * stepDt;
          p.z += p.vz * stepDt;
          puffs[write++] = p;
        }
        puffs.length = write;
      }

      puffsMesh.count = puffs.length;
      for (let i = 0; i < puffs.length; i++) {
        const p = puffs[i];
        const t = p.age / p.life;
        // Expand quickly, then taper down to zero cleanly in the final 35% of life
        const grow = Math.min(1, t / 0.65);
        const fadeOut = t > 0.65 ? Math.max(0.01, 1 - (t - 0.65) / 0.35) : 1;
        const s = (p.startScale + (p.endScale - p.startScale) * grow) * fadeOut;
        dummy.position.set(p.x, p.y, p.z);
        dummy.scale.setScalar(s);
        dummy.rotation.x = i * 0.7;
        dummy.rotation.y = i * 1.1;
        dummy.updateMatrix();
        puffsMesh.setMatrixAt(i, dummy.matrix);

        const colT = Math.min(1, t * 1.45);
        tmpColor.setRGB(p.r0, p.g0, p.b0);
        tmpColor2.setRGB(p.r1, p.g1, p.b1);
        tmpColor.lerp(tmpColor2, colT);
        puffsMesh.setColorAt(i, tmpColor);
      }
      puffsMesh.instanceMatrix.needsUpdate = true;
      if (puffsMesh.instanceColor) puffsMesh.instanceColor.needsUpdate = true;

      // Update active explosion flashes & shockwaves
      for (const e of explosions) {
        if (!e.active) continue;
        e.age += stepDt;
        const frac = e.age / e.duration;
        if (frac >= 1) {
          e.active = false;
          e.core.visible = false;
          e.ring.visible = false;
          e.light.intensity = 0;
          continue;
        }

        if (!e.isWater) {
          const coreFrac = clamp(frac / 0.42, 0, 1);
          e.core.visible = coreFrac < 1;
          e.core.scale.setScalar(1.5 + coreFrac * 18);
          e.coreMat.opacity = (1 - coreFrac) * 0.95;
          e.light.intensity = Math.max(0, 28 * (1 - frac * 2.2));
        }

        const ringFrac = clamp(frac / 0.75, 0, 1);
        e.ring.visible = ringFrac < 1;
        e.ring.scale.setScalar(2 + ringFrac * (e.isWater ? 26 : 38));
        e.ringMat.opacity = (1 - ringFrac) * 0.75;
      }
    },

    getCameraShakeOffset(dt, out): void {
      if (shakeIntensity <= 0.002 || dt <= 0) {
        out.set(0, 0, 0);
        shakeIntensity = 0;
        return;
      }
      shakeTime += dt;
      shakeIntensity *= Math.exp(-5.5 * dt);
      out.set(
        Math.sin(shakeTime * 57) * shakeIntensity,
        Math.cos(shakeTime * 71) * shakeIntensity * 0.85,
        Math.sin(shakeTime * 43) * shakeIntensity * 0.5,
      );
    },

    reset(): void {
      puffs.length = 0;
      puffsMesh.count = 0;
      shakeIntensity = 0;
      wasOnGround = true;
      contrailAcc = 0;
      missileSmokeAcc = 0;
      missileLight.intensity = 0;
      for (const s of missileSlots) s.root.visible = false;
      for (const e of explosions) {
        e.active = false;
        e.core.visible = false;
        e.ring.visible = false;
        e.light.intensity = 0;
      }
    },

    dispose(): void {
      missileBodyMat.dispose();
      missileDarkMat.dispose();
      missileBandMat.dispose();
      plumeOuterGeo.dispose();
      plumeOuterMat.dispose();
      plumeInnerGeo.dispose();
      plumeInnerMat.dispose();
      haloMat.dispose();
      puffGeo.dispose();
      puffMat.dispose();
      coreGeo.dispose();
      ringGeo.dispose();
      for (const e of explosions) {
        e.coreMat.dispose();
        e.ringMat.dispose();
      }
      droneBodyMat.dispose();
      droneStripeMat.dispose();
      droneDarkMat.dispose();
      droneBeaconMat.dispose();
      bargeHullMat.dispose();
      bargeDeckMat.dispose();
      bargeBeaconMat.dispose();
    },
  };
}
