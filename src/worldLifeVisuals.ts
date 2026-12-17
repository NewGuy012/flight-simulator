import * as THREE from 'three';
import { clamp } from './math';
import { addBox, addMesh, createBirdFlockRig, disposeObjectTree, updateBirdFlockRig } from './meshUtils';
import type { WorldLifeState } from './worldLife';

interface WorldLifeVisuals {
  setVisible(visible: boolean): void;
  update(wl: WorldLifeState, duskNightFrac: number, focusPos?: THREE.Vector3, renderLagSec?: number): void;
  dispose(): void;
}

export function createWorldLifeVisuals(scene: THREE.Scene): WorldLifeVisuals {
  const root = new THREE.Group();
  root.visible = false;

  // Shared materials
  const navyHullMat = new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.7 });
  const rustHullMat = new THREE.MeshStandardMaterial({ color: 0x7f1d1d, roughness: 0.8 });
  const whiteHullMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.55 });
  const sailMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.8, side: THREE.DoubleSide });
  const cabinGlowMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  const basketMat = new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.9 });
  const whaleMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.1 });
  const splashMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.65, depthWrite: false, side: THREE.DoubleSide });
  const eagleMat = new THREE.MeshStandardMaterial({ color: 0x452b18, roughness: 0.72, flatShading: true });
  const baldWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.72, flatShading: true });
  const gooseMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.76, flatShading: true });
  const elkMat = new THREE.MeshStandardMaterial({ color: 0x8b5a34, roughness: 0.85, flatShading: true });
  const antlerMat = new THREE.MeshStandardMaterial({ color: 0xd6c3a5, roughness: 0.78 });
  const goatMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.88, flatShading: true });
  const bearMat = new THREE.MeshStandardMaterial({ color: 0x3b2416, roughness: 0.9, flatShading: true });
  const wolfMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.86, flatShading: true });

  // 3b. Mountain Wildlife (InstancedMeshes: Bald & Golden Eagles, V-Geese, Elk + Legs/Antlers, Goats, Bears, Wolves)
  const MAX_EAGLES = 20;
  const MAX_GEESE = 32;
  const MAX_ELK = 32;
  const MAX_GOATS = 20;
  const MAX_BEARS = 10;
  const MAX_WOLVES = 18;
  const _wDummy = new THREE.Object3D();

  const eagleRig = createBirdFlockRig(root, MAX_EAGLES, eagleMat, 1.55);
  const eagleBaldHeadMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.28, 6, 5), baldWhiteMat, MAX_EAGLES);
  const eagleBaldTailMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.68, 0.08, 0.55), baldWhiteMat, MAX_EAGLES);

  const geeseRig = createBirdFlockRig(root, MAX_GEESE, gooseMat, 1.25);
  const gooseWhiteMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.32, 0.24, 0.65), baldWhiteMat, MAX_GEESE);

  const elkBodyGeo = new THREE.BoxGeometry(0.88, 0.98, 2.4);
  const elkHeadGeo = new THREE.BoxGeometry(0.42, 0.96, 0.72);
  const elkAntlerGeo = new THREE.BoxGeometry(1.35, 0.62, 0.24);
  const elkLegGeo = new THREE.BoxGeometry(0.68, 0.85, 1.65);
  const elkBodyMesh = new THREE.InstancedMesh(elkBodyGeo, elkMat, MAX_ELK);
  const elkHeadMesh = new THREE.InstancedMesh(elkHeadGeo, elkMat, MAX_ELK);
  const elkAntlerMesh = new THREE.InstancedMesh(elkAntlerGeo, antlerMat, MAX_ELK);
  const elkLegMesh = new THREE.InstancedMesh(elkLegGeo, bearMat, MAX_ELK);

  const goatBodyGeo = new THREE.BoxGeometry(0.6, 0.7, 1.48);
  const goatHornGeo = new THREE.ConeGeometry(0.08, 0.48, 5);
  const goatLegGeo = new THREE.BoxGeometry(0.46, 0.55, 1.05);
  const goatBodyMesh = new THREE.InstancedMesh(goatBodyGeo, goatMat, MAX_GOATS);
  const goatHornMesh = new THREE.InstancedMesh(goatHornGeo, antlerMat, MAX_GOATS);
  const goatLegMesh = new THREE.InstancedMesh(goatLegGeo, antlerMat, MAX_GOATS);

  const bearBodyGeo = new THREE.BoxGeometry(1.24, 1.18, 2.52);
  const bearHeadGeo = new THREE.BoxGeometry(0.74, 0.68, 0.8);
  const bearBodyMesh = new THREE.InstancedMesh(bearBodyGeo, bearMat, MAX_BEARS);
  const bearHeadMesh = new THREE.InstancedMesh(bearHeadGeo, bearMat, MAX_BEARS);

  const wolfBodyGeo = new THREE.BoxGeometry(0.56, 0.66, 1.78);
  const wolfHeadGeo = new THREE.BoxGeometry(0.36, 0.38, 0.64);
  const wolfTailGeo = new THREE.ConeGeometry(0.14, 0.72, 5);
  wolfTailGeo.rotateX(Math.PI * 0.42);
  const wolfLegGeo = new THREE.BoxGeometry(0.44, 0.58, 1.28);
  const wolfBodyMesh = new THREE.InstancedMesh(wolfBodyGeo, wolfMat, MAX_WOLVES);
  const wolfHeadMesh = new THREE.InstancedMesh(wolfHeadGeo, wolfMat, MAX_WOLVES);
  const wolfTailMesh = new THREE.InstancedMesh(wolfTailGeo, wolfMat, MAX_WOLVES);
  const wolfLegMesh = new THREE.InstancedMesh(wolfLegGeo, eagleMat, MAX_WOLVES);

  for (const im of [
    eagleBaldHeadMesh,
    eagleBaldTailMesh,
    gooseWhiteMesh,
    elkBodyMesh,
    elkHeadMesh,
    elkAntlerMesh,
    elkLegMesh,
    goatBodyMesh,
    goatHornMesh,
    goatLegMesh,
    bearBodyMesh,
    bearHeadMesh,
    wolfBodyMesh,
    wolfHeadMesh,
    wolfTailMesh,
    wolfLegMesh,
  ]) {
    im.frustumCulled = false;
    im.count = 0;
    root.add(im);
  }

  // 1. Vessels (matching createWorldLifeState vessels order: ferry, freighter, sail-1, sail-2, cruise, trawler-1, trawler-2, tug)
  const vesselGroups: THREE.Group[] = [];
  const vesselWakes: THREE.Mesh[] = [];
  const wakeMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const makeWake = (grp: THREE.Group, w: number, l: number, zOff: number): void => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0.14, 0, -w * 0.5, 0.14, l, w * 0.5, 0.14, l], 3),
    );
    geo.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3),
    );
    const wake = new THREE.Mesh(geo, wakeMat);
    wake.position.set(0, 0, zOff);
    grp.add(wake);
    vesselWakes.push(wake);
  };

  const ferryGrp = new THREE.Group();
  addBox(ferryGrp, 10, 2.8, 32, navyHullMat, 0, 1.0, 0, true, true);
  addBox(ferryGrp, 8.2, 3.4, 21, whiteHullMat, 0, 4.1, 0, true, true);
  addBox(ferryGrp, 8.4, 1.1, 18, cabinGlowMat, 0, 4.2, 0);
  addBox(ferryGrp, 5.2, 2.2, 6.5, whiteHullMat, 0, 6.8, -2);
  makeWake(ferryGrp, 13, 34, 15);
  vesselGroups.push(ferryGrp);

  const freighterGrp = new THREE.Group();
  addBox(freighterGrp, 13, 4.0, 54, rustHullMat, 0, 1.4, 0, true, true);
  addBox(freighterGrp, 10.5, 6.2, 9, whiteHullMat, 0, 6.2, 18, true, true);
  const containerGeo = new THREE.BoxGeometry(4.4, 3.2, 11);
  const containerColors = [0xef4444, 0x3b82f6, 0xf59e0b, 0x10b981, 0x6366f1, 0xeab308];
  for (let i = 0; i < 6; i++) {
    const colMat = new THREE.MeshStandardMaterial({ color: containerColors[i], roughness: 0.6 });
    const side = i % 2 === 0 ? -2.8 : 2.8;
    const row = Math.floor(i / 2);
    addMesh(freighterGrp, containerGeo, colMat, side, 4.8, -14 + row * 12);
  }
  makeWake(freighterGrp, 16, 46, 26);
  vesselGroups.push(freighterGrp);

  const sailGeo = new THREE.BufferGeometry();
  sailGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 2.4, 0, 9.6, 2.4, 0, 0.5, -2.8], 3),
  );
  sailGeo.setAttribute(
    'normal',
    new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3),
  );
  const sailHullGeo = new THREE.BoxGeometry(2.6, 1.3, 9.2);
  const sailMastGeo = new THREE.BoxGeometry(0.22, 11, 0.22);
  const sailLightGeo = new THREE.SphereGeometry(0.32, 6, 6);
  for (let i = 0; i < 2; i++) {
    const sailGrp = new THREE.Group();
    addMesh(sailGrp, sailHullGeo, whiteHullMat, 0, 0.5, 0, true, false);
    addMesh(sailGrp, sailMastGeo, basketMat, 0, 5.8, -0.4);
    addMesh(sailGrp, sailGeo, sailMat, 0, 1.2, -0.2);
    addMesh(sailGrp, sailLightGeo, cabinGlowMat, 0, 11.4, -0.4);
    makeWake(sailGrp, 4.5, 13, 4.4);
    vesselGroups.push(sailGrp);
  }

  // Coastal Cruise Ship
  const cruiseGrp = new THREE.Group();
  addBox(cruiseGrp, 15, 4.4, 72, navyHullMat, 0, 1.6, 0, true, true);
  addBox(cruiseGrp, 13.4, 5.4, 54, whiteHullMat, 0, 6.2, 2, true, true);
  addBox(cruiseGrp, 11.4, 3.6, 40, whiteHullMat, 0, 10.6, 2, false, true);
  addBox(cruiseGrp, 13.8, 2.2, 48, cabinGlowMat, 0, 6.8, 2);
  addBox(cruiseGrp, 11.8, 1.4, 34, cabinGlowMat, 0, 10.8, 2);
  addBox(cruiseGrp, 3.2, 4.2, 4.4, rustHullMat, 0, 14.2, 12);
  makeWake(cruiseGrp, 18, 60, 35);
  vesselGroups.push(cruiseGrp);

  // 2 Fishing Trawlers
  for (let i = 0; i < 2; i++) {
    const trwGrp = new THREE.Group();
    addBox(trwGrp, 6.2, 2.2, 20, navyHullMat, 0, 0.8, 0, true, false);
    addBox(trwGrp, 4.8, 3.2, 6.4, whiteHullMat, 0, 3.2, -4.5, false, false);
    addBox(trwGrp, 5.0, 1.0, 4.2, cabinGlowMat, 0, 3.4, -4.5);
    addBox(trwGrp, 0.4, 6.8, 0.4, basketMat, 0, 5.2, 3.5);
    makeWake(trwGrp, 7.5, 22, 9.5);
    vesselGroups.push(trwGrp);
  }

  // Harbor Tugboat
  const tugGrp = new THREE.Group();
  addBox(tugGrp, 6.4, 2.2, 15.5, rustHullMat, 0, 0.9, 0, true, false);
  addBox(tugGrp, 4.4, 3.6, 5.4, whiteHullMat, 0, 3.4, -1.5, false, false);
  addBox(tugGrp, 4.6, 1.0, 4.0, cabinGlowMat, 0, 3.9, -1.5);
  addBox(tugGrp, 0.5, 3.4, 0.5, navyHullMat, 0, 6.6, -1.0);
  makeWake(tugGrp, 8.2, 20, 7.5);
  vesselGroups.push(tugGrp);

  for (const vg of vesselGroups) root.add(vg);

  // 2. Hot-Air Balloons (7 slots matching BALLOON_SPECS, synced dynamically from b.colorHex)
  const balloonSlots: { group: THREE.Group; envMat: THREE.MeshStandardMaterial; burnerMat: THREE.MeshBasicMaterial; lastHex: number }[] = [];
  const envelopeGeo = new THREE.SphereGeometry(6.8, 12, 9);
  const basketGeo = new THREE.BoxGeometry(1.9, 1.5, 1.9);
  const burnerGeo = new THREE.SphereGeometry(0.95, 8, 8);
  for (let i = 0; i < 7; i++) {
    const bGrp = new THREE.Group();
    const envMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72 });
    const env = addMesh(bGrp, envelopeGeo, envMat, 0, 7.5, 0, false, false);
    env.scale.set(1, 1.26, 1);
    addMesh(bGrp, basketGeo, basketMat, 0, -2.5, 0);
    const burnerMat = new THREE.MeshBasicMaterial({ color: 0xfb923c });
    addMesh(bGrp, burnerGeo, burnerMat, 0, -0.3, 0);
    bGrp.visible = false;
    root.add(bGrp);
    balloonSlots.push({ group: bGrp, envMat, burnerMat, lastHex: -1 });
  }

  // 3. Breaching Whales (2 pods)
  const whaleSlots: { group: THREE.Group; body: THREE.Group; ring: THREE.Mesh }[] = [];
  const whaleTorsoGeo = new THREE.SphereGeometry(1.7, 10, 8);
  const whaleFlukeGeo = new THREE.BoxGeometry(5.2, 0.35, 1.8);
  const whaleFinGeo = new THREE.BoxGeometry(4.4, 0.25, 1.4);
  const whaleSplashGeo = new THREE.RingGeometry(4.5, 7.5, 16);
  for (let i = 0; i < 2; i++) {
    const podGrp = new THREE.Group();
    const body = new THREE.Group();
    const torso = addMesh(body, whaleTorsoGeo, whaleMat, 0, 0, 0, false, false);
    torso.scale.set(1.15, 1.15, 4.2);
    addMesh(body, whaleFlukeGeo, whaleMat, 0, 0, 6.2);
    addMesh(body, whaleFinGeo, whaleMat, 0, -0.4, -1.6);
    const ring = addMesh(podGrp, whaleSplashGeo, splashMat, 0, 0.25, 0);
    ring.rotation.x = -Math.PI * 0.5;
    podGrp.add(body);
    podGrp.visible = false;
    root.add(podGrp);
    whaleSlots.push({ group: podGrp, body, ring });
  }

  // 4. Coast Guard SAR Rescue Helicopter
  const sarGrp = new THREE.Group();
  const cgOrangeMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.45 });
  const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.6 });
  addBox(sarGrp, 2.3, 2.1, 7.4, whiteHullMat, 0, 0.8, 0, true, false);
  addBox(sarGrp, 2.42, 0.9, 2.4, cgOrangeMat, 0, 0.8, -0.4);
  addBox(sarGrp, 0.7, 0.8, 5.4, whiteHullMat, 0, 1.1, 6.0);
  addBox(sarGrp, 2.2, 0.16, 4.2, darkMetalMat, 0, -0.5, -0.2);

  const rotorHub = new THREE.Group();
  rotorHub.position.set(0, 2.2, 0.2);
  addBox(rotorHub, 12.2, 0.08, 0.34, darkMetalMat, 0, 0, 0);
  addBox(rotorHub, 0.34, 0.08, 12.2, darkMetalMat, 0, 0, 0);
  sarGrp.add(rotorHub);

  const searchMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0.24,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const searchCone = addMesh(sarGrp, new THREE.ConeGeometry(7.5, 22, 12, 1, true), searchMat, 0, -10.5, -1.2);
  const hoistCable = addBox(sarGrp, 0.12, 18, 0.12, darkMetalMat, 1.1, -9, -0.4);
  const hoistBasket = addBox(sarGrp, 1.1, 0.7, 1.1, cgOrangeMat, 1.1, -18, -0.4);
  sarGrp.visible = false;
  root.add(sarGrp);

  // 5. December Night Sleigh Cameo
  const sleighGrp = new THREE.Group();
  addBox(sleighGrp, 2.4, 1.4, 5.2, cgOrangeMat, 0, 0, 0);
  const noseMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  noseMat.color.setRGB(4.5, 0.35, 0.35);
  addMesh(sleighGrp, new THREE.SphereGeometry(1.1, 8, 8), noseMat, 0, 0.4, -7.8);
  const reindeerGeo = new THREE.SphereGeometry(0.42, 6, 6);
  for (let i = 1; i <= 3; i++) {
    addMesh(sleighGrp, reindeerGeo, cabinGlowMat, (i % 2 === 0 ? -0.9 : 0.9), 0.3, -2.8 - i * 1.4);
  }
  sleighGrp.rotation.y = -Math.PI * 0.5;
  sleighGrp.visible = false;
  root.add(sleighGrp);

  let lastGroundWildlifeSec = -1;
  let groundWildlifeCulled = false;
  let airBirdsCulled = false;
  const airBirdMeshes = [
    eagleRig.bodyMesh,
    eagleRig.leftWingMesh,
    eagleRig.rightWingMesh,
    eagleBaldHeadMesh,
    eagleBaldTailMesh,
    geeseRig.bodyMesh,
    geeseRig.leftWingMesh,
    geeseRig.rightWingMesh,
    gooseWhiteMesh,
  ];
  const groundWildlifeMeshes = [
    elkBodyMesh,
    elkHeadMesh,
    elkAntlerMesh,
    elkLegMesh,
    goatBodyMesh,
    goatHornMesh,
    goatLegMesh,
    bearBodyMesh,
    bearHeadMesh,
    wolfBodyMesh,
    wolfHeadMesh,
    wolfTailMesh,
    wolfLegMesh,
  ];

  scene.add(root);

  return {
    setVisible(visible: boolean): void {
      root.visible = visible;
    },

    update(wl: WorldLifeState, duskNightFrac: number, focusPos?: THREE.Vector3, renderLagSec = 0): void {
      root.visible = true;
      const night = clamp(duskNightFrac, 0, 1);
      const cabinScale = 0.25 + night * 2.2;
      cabinGlowMat.color.setRGB(cabinScale * 1.15, cabinScale * 1.0, cabinScale * 0.42);
      wakeMat.opacity = Math.max(0.14, 0.38 - night * 0.2);

      for (let i = 0; i < wl.vessels.length && i < vesselGroups.length; i++) {
        const v = wl.vessels[i];
        const vLagX = -Math.sin(v.phase) * v.rx * v.angularSpeed * renderLagSec;
        const vLagZ = Math.cos(v.phase) * v.rz * v.angularSpeed * renderLagSec;
        vesselGroups[i].position.set(v.position.x + vLagX, v.position.y, v.position.z + vLagZ);
        vesselGroups[i].rotation.y = -v.headingRad;
        if (i < vesselWakes.length) {
          const farWake = focusPos
            ? Math.hypot(v.position.x - focusPos.x, v.position.z - focusPos.z) > 3600 || focusPos.y > 1400
            : false;
          vesselWakes[i].visible = !farWake;
          if (!farWake) {
            vesselWakes[i].scale.set(1, 1, 0.92 + 0.12 * Math.sin(wl.elapsedSec * 2.4 + i));
          }
        }
      }

      for (let i = 0; i < wl.balloons.length && i < balloonSlots.length; i++) {
        const b = wl.balloons[i];
        const slot = balloonSlots[i];
        slot.group.visible = b.active;
        if (!b.active) continue;
        if (b.colorHex !== slot.lastHex) {
          slot.envMat.color.setHex(b.colorHex);
          slot.lastHex = b.colorHex;
        }
        slot.group.position.copy(b.position);
        if (b.burnerActive) {
          slot.burnerMat.color.setRGB(3.4, 1.65, 0.35);
        } else {
          slot.burnerMat.color.setRGB(0.4, 0.25, 0.15);
        }
      }

      for (let i = 0; i < wl.whales.length && i < whaleSlots.length; i++) {
        const w = wl.whales[i];
        const slot = whaleSlots[i];
        if (w.phase === 'submerged') {
          slot.group.visible = false;
          continue;
        }
        slot.group.visible = true;
        slot.group.position.set(w.x, 0, w.z);
        slot.group.rotation.y = -w.headingRad;
        const f = w.breachFrac;
        const arcY = Math.sin(f * Math.PI) * 14.5 - 3.5;
        slot.body.position.set(0, arcY, (f - 0.5) * 12);
        slot.body.rotation.x = (0.5 - f) * 1.45;
        slot.body.rotation.z = f * 1.8;
        slot.ring.scale.setScalar(0.8 + f * 2.4);
      }

      // 3b. Alpine Wildlife Instances
      const distHome = focusPos ? Math.hypot(focusPos.x - 600, focusPos.z) : 0;
      const showAirBirds = !focusPos || (focusPos.y <= 1400 && distHome < 4200);
      if (!showAirBirds) {
        if (!airBirdsCulled) {
          for (const m of airBirdMeshes) m.count = 0;
          airBirdsCulled = true;
        }
      } else {
        airBirdsCulled = false;
        const eagleCount = Math.min(MAX_EAGLES, wl.eagles.length);
        updateBirdFlockRig(eagleRig, wl.eagles, eagleCount, 0, 1, true);
        let baldCount = 0;
        for (let i = 0; i < eagleCount; i++) {
          const e = wl.eagles[i];
          if (!e.isBald) continue;
          const fwdX = Math.sin(e.headingRad);
          const fwdZ = -Math.cos(e.headingRad);
          _wDummy.position.set(e.position.x + fwdX * 0.85, e.position.y + 0.08, e.position.z + fwdZ * 0.85);
          _wDummy.rotation.set(0, -e.headingRad, -e.bankRad, 'YXZ');
          _wDummy.scale.setScalar(1);
          _wDummy.updateMatrix();
          eagleBaldHeadMesh.setMatrixAt(baldCount, _wDummy.matrix);

          _wDummy.position.set(e.position.x - fwdX * 0.92, e.position.y + 0.02, e.position.z - fwdZ * 0.92);
          _wDummy.updateMatrix();
          eagleBaldTailMesh.setMatrixAt(baldCount++, _wDummy.matrix);
        }
        eagleBaldHeadMesh.count = baldCount;
        eagleBaldTailMesh.count = baldCount;
        if (baldCount > 0) {
          eagleBaldHeadMesh.instanceMatrix.needsUpdate = true;
          eagleBaldTailMesh.instanceMatrix.needsUpdate = true;
        }

        const geeseCount = Math.min(MAX_GEESE, wl.geese.length);
        updateBirdFlockRig(geeseRig, wl.geese, geeseCount, 0, 1, true);
        gooseWhiteMesh.count = geeseCount;
        for (let i = 0; i < geeseCount; i++) {
          const g = wl.geese[i];
          const fwdX = Math.sin(g.headingRad);
          const fwdZ = -Math.cos(g.headingRad);
          _wDummy.position.set(g.position.x + fwdX * 0.55, g.position.y + 0.06, g.position.z + fwdZ * 0.55);
          _wDummy.rotation.set(0, -g.headingRad, -g.bankRad, 'YXZ');
          _wDummy.scale.setScalar(1);
          _wDummy.updateMatrix();
          gooseWhiteMesh.setMatrixAt(i, _wDummy.matrix);
        }
        if (geeseCount > 0) gooseWhiteMesh.instanceMatrix.needsUpdate = true;
      }

      const showGroundWildlife = !focusPos || (focusPos.y <= 950 && distHome < 3400);
      if (!showGroundWildlife) {
        if (!groundWildlifeCulled) {
          for (const m of groundWildlifeMeshes) m.count = 0;
          groundWildlifeCulled = true;
        }
      } else if (
        groundWildlifeCulled ||
        distHome < 900 ||
        wl.elapsedSec < lastGroundWildlifeSec ||
        wl.elapsedSec - lastGroundWildlifeSec >= 0.05 ||
        lastGroundWildlifeSec < 0
      ) {
        groundWildlifeCulled = false;
        lastGroundWildlifeSec = wl.elapsedSec;
        const elkCount = Math.min(MAX_ELK, wl.elk.length);
        elkBodyMesh.count = elkCount;
        elkHeadMesh.count = elkCount;
        elkLegMesh.count = elkCount;
        let stagCount = 0;
        for (let i = 0; i < elkCount; i++) {
          const k = wl.elk[i];
          const bob = Math.abs(Math.sin(k.stridePhase)) * 0.2;
          _wDummy.position.set(k.position.x, k.position.y + 1.24 + bob, k.position.z);
          _wDummy.rotation.set(0, -k.headingRad, Math.sin(k.stridePhase) * 0.04);
          _wDummy.scale.setScalar(1.0);
          _wDummy.updateMatrix();
          elkBodyMesh.setMatrixAt(i, _wDummy.matrix);

          _wDummy.position.set(k.position.x, k.position.y + 0.44 + bob * 0.4, k.position.z);
          _wDummy.rotation.set(0, -k.headingRad, 0);
          _wDummy.updateMatrix();
          elkLegMesh.setMatrixAt(i, _wDummy.matrix);

          const fwdX = Math.sin(k.headingRad);
          const fwdZ = -Math.cos(k.headingRad);
          _wDummy.position.set(k.position.x + fwdX * 1.18, k.position.y + 1.9 + bob, k.position.z + fwdZ * 1.18);
          _wDummy.rotation.set(-0.22, -k.headingRad, 0, 'YXZ');
          _wDummy.updateMatrix();
          elkHeadMesh.setMatrixAt(i, _wDummy.matrix);

          if (k.isStag) {
            _wDummy.position.set(k.position.x + fwdX * 1.14, k.position.y + 2.62 + bob, k.position.z + fwdZ * 1.14);
            _wDummy.rotation.set(-0.18, -k.headingRad, 0, 'YXZ');
            _wDummy.updateMatrix();
            elkAntlerMesh.setMatrixAt(stagCount++, _wDummy.matrix);
          }
        }
        elkAntlerMesh.count = stagCount;
        if (elkCount > 0) {
          elkBodyMesh.instanceMatrix.needsUpdate = true;
          elkHeadMesh.instanceMatrix.needsUpdate = true;
          elkLegMesh.instanceMatrix.needsUpdate = true;
          if (stagCount > 0) elkAntlerMesh.instanceMatrix.needsUpdate = true;
        }

        const goatCount = Math.min(MAX_GOATS, wl.goats.length);
        goatBodyMesh.count = goatCount;
        goatHornMesh.count = goatCount;
        goatLegMesh.count = goatCount;
        for (let i = 0; i < goatCount; i++) {
          const g = wl.goats[i];
          const hop = Math.abs(Math.sin(g.stridePhase)) * (g.alertSec > 0 ? 0.34 : 0.15);
          _wDummy.position.set(g.position.x, g.position.y + 0.78 + hop, g.position.z);
          _wDummy.rotation.set(0, -g.headingRad, 0);
          _wDummy.scale.setScalar(1.0);
          _wDummy.updateMatrix();
          goatBodyMesh.setMatrixAt(i, _wDummy.matrix);

          _wDummy.position.set(g.position.x, g.position.y + 0.28 + hop * 0.5, g.position.z);
          _wDummy.updateMatrix();
          goatLegMesh.setMatrixAt(i, _wDummy.matrix);

          const fwdX = Math.sin(g.headingRad);
          const fwdZ = -Math.cos(g.headingRad);
          _wDummy.position.set(g.position.x + fwdX * 0.58, g.position.y + 1.32 + hop, g.position.z + fwdZ * 0.58);
          _wDummy.rotation.set(-0.35, -g.headingRad, 0, 'YXZ');
          _wDummy.updateMatrix();
          goatHornMesh.setMatrixAt(i, _wDummy.matrix);
        }
        if (goatCount > 0) {
          goatBodyMesh.instanceMatrix.needsUpdate = true;
          goatHornMesh.instanceMatrix.needsUpdate = true;
          goatLegMesh.instanceMatrix.needsUpdate = true;
        }

        const bearCount = Math.min(MAX_BEARS, wl.bears.length);
        bearBodyMesh.count = bearCount;
        bearHeadMesh.count = bearCount;
        for (let i = 0; i < bearCount; i++) {
          const b = wl.bears[i];
          const rear = b.rearFrac;
          const sway = Math.sin(b.stridePhase) * 0.06 * (1 - rear);
          const pitch = rear * 1.02;
          const lift = rear * 0.75;
          _wDummy.position.set(b.position.x, b.position.y + 0.88 + lift, b.position.z);
          _wDummy.rotation.set(pitch, -b.headingRad, sway, 'YXZ');
          _wDummy.scale.setScalar(1.0);
          _wDummy.updateMatrix();
          bearBodyMesh.setMatrixAt(i, _wDummy.matrix);

          const fwdX = Math.sin(b.headingRad);
          const fwdZ = -Math.cos(b.headingRad);
          const fwdDist = 1.45 * (1 - rear * 0.62);
          _wDummy.position.set(
            b.position.x + fwdX * fwdDist,
            b.position.y + 1.15 + rear * 1.55,
            b.position.z + fwdZ * fwdDist,
          );
          _wDummy.rotation.set(0.1 - rear * 0.25, -b.headingRad, 0, 'YXZ');
          _wDummy.updateMatrix();
          bearHeadMesh.setMatrixAt(i, _wDummy.matrix);
        }
        if (bearCount > 0) {
          bearBodyMesh.instanceMatrix.needsUpdate = true;
          bearHeadMesh.instanceMatrix.needsUpdate = true;
        }

        const wolfCount = Math.min(MAX_WOLVES, wl.wolves.length);
        wolfBodyMesh.count = wolfCount;
        wolfHeadMesh.count = wolfCount;
        wolfTailMesh.count = wolfCount;
        wolfLegMesh.count = wolfCount;
        for (let i = 0; i < wolfCount; i++) {
          const w = wl.wolves[i];
          const bound = Math.abs(Math.sin(w.stridePhase)) * (w.alertSec > 0 ? 0.24 : 0.12);
          const fwdX = Math.sin(w.headingRad);
          const fwdZ = -Math.cos(w.headingRad);
          _wDummy.position.set(w.position.x, w.position.y + 0.78 + bound, w.position.z);
          _wDummy.rotation.set(Math.sin(w.stridePhase) * 0.08, -w.headingRad, 0, 'YXZ');
          _wDummy.scale.setScalar(1);
          _wDummy.updateMatrix();
          wolfBodyMesh.setMatrixAt(i, _wDummy.matrix);

          _wDummy.position.set(w.position.x, w.position.y + 0.3 + bound * 0.4, w.position.z);
          _wDummy.rotation.set(0, -w.headingRad, 0);
          _wDummy.updateMatrix();
          wolfLegMesh.setMatrixAt(i, _wDummy.matrix);

          _wDummy.position.set(w.position.x + fwdX * 0.98, w.position.y + 1.05 + bound, w.position.z + fwdZ * 0.98);
          _wDummy.rotation.set(-0.08, -w.headingRad, 0, 'YXZ');
          _wDummy.updateMatrix();
          wolfHeadMesh.setMatrixAt(i, _wDummy.matrix);

          _wDummy.position.set(w.position.x - fwdX * 1.05, w.position.y + 0.72 + bound, w.position.z - fwdZ * 1.05);
          _wDummy.rotation.set(0.25, -w.headingRad, 0, 'YXZ');
          _wDummy.updateMatrix();
          wolfTailMesh.setMatrixAt(i, _wDummy.matrix);
        }
        if (wolfCount > 0) {
          wolfBodyMesh.instanceMatrix.needsUpdate = true;
          wolfHeadMesh.instanceMatrix.needsUpdate = true;
          wolfTailMesh.instanceMatrix.needsUpdate = true;
          wolfLegMesh.instanceMatrix.needsUpdate = true;
        }
      }

      if (wl.sar.phase === 'dormant') {
        sarGrp.visible = false;
      } else {
        sarGrp.visible = true;
        if (wl.sar.phase === 'rescued' && renderLagSec !== 0) {
          sarGrp.position.set(
            wl.sar.position.x + Math.sin(wl.sar.headingRad) * 28 * renderLagSec,
            wl.sar.position.y + 6 * renderLagSec,
            wl.sar.position.z - Math.cos(wl.sar.headingRad) * 28 * renderLagSec,
          );
        } else {
          sarGrp.position.copy(wl.sar.position);
        }
        sarGrp.rotation.y = -wl.sar.headingRad;
        rotorHub.rotation.y = wl.sar.rotorPhase + 28 * renderLagSec;
        const beamOn = wl.sar.phase === 'hovering' || wl.sar.phase === 'hoisting' || duskNightFrac > 0.35;
        searchCone.visible = beamOn;
        searchMat.opacity = wl.sar.phase === 'hovering' || wl.sar.phase === 'hoisting' ? 0.32 : 0.16;
        const hFrac = wl.sar.hoistFrac;
        hoistCable.visible = hFrac > 0.02;
        hoistBasket.visible = hFrac > 0.02;
        if (hFrac > 0.02) {
          const drop = hFrac * 18;
          hoistCable.scale.set(1, hFrac, 1);
          hoistCable.position.y = -drop * 0.5;
          hoistBasket.position.y = -drop;
        }
      }

      sleighGrp.visible = wl.sleigh.active;
      if (wl.sleigh.active) {
        sleighGrp.position.set(
          wl.sleigh.position.x + 175 * renderLagSec,
          wl.sleigh.position.y,
          wl.sleigh.position.z,
        );
      }
    },

    dispose(): void {
      scene.remove(root);
      disposeObjectTree(root);
    },
  };
}
