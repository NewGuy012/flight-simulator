import * as THREE from 'three';
import { addBox, addMesh, disposeObjectTree } from './meshUtils';
import type { WorldLifeState } from './worldLife';

interface WorldLifeVisuals {
  update(wl: WorldLifeState, duskNightFrac: number): void;
  dispose(): void;
}

export function createWorldLifeVisuals(scene: THREE.Scene): WorldLifeVisuals {
  const root = new THREE.Group();

  // Shared materials
  const navyHullMat = new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.7 });
  const rustHullMat = new THREE.MeshStandardMaterial({ color: 0x7f1d1d, roughness: 0.8 });
  const whiteHullMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.55 });
  const sailMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.8, side: THREE.DoubleSide });
  const cabinGlowMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  const basketMat = new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.9 });
  const whaleMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.1 });
  const splashMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.65, side: THREE.DoubleSide });

  // 1. Vessels (matching createWorldLifeState vessels order: ferry, freighter, sail-1, sail-2)
  const vesselGroups: THREE.Group[] = [];
  const ferryGrp = new THREE.Group();
  addBox(ferryGrp, 10, 2.8, 32, navyHullMat, 0, 1.0, 0, true, true);
  addBox(ferryGrp, 8.2, 3.4, 21, whiteHullMat, 0, 4.1, 0, true, true);
  addBox(ferryGrp, 8.4, 1.1, 18, cabinGlowMat, 0, 4.2, 0);
  addBox(ferryGrp, 5.2, 2.2, 6.5, whiteHullMat, 0, 6.8, -2);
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
    vesselGroups.push(sailGrp);
  }
  for (const vg of vesselGroups) root.add(vg);

  // 2. Hot-Air Balloons (10 slots, synced dynamically from b.colorHex)
  const balloonSlots: { group: THREE.Group; envMat: THREE.MeshStandardMaterial; burnerMat: THREE.MeshBasicMaterial; lastHex: number }[] = [];
  const envelopeGeo = new THREE.SphereGeometry(6.8, 12, 9);
  const basketGeo = new THREE.BoxGeometry(1.9, 1.5, 1.9);
  const burnerGeo = new THREE.SphereGeometry(0.95, 8, 8);
  for (let i = 0; i < 10; i++) {
    const bGrp = new THREE.Group();
    const envMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72 });
    const env = addMesh(bGrp, envelopeGeo, envMat, 0, 7.5, 0, true, false);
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
    const torso = addMesh(body, whaleTorsoGeo, whaleMat, 0, 0, 0, true, false);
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
  for (let i = 1; i <= 3; i++) {
    addMesh(sleighGrp, new THREE.SphereGeometry(0.42, 6, 6), cabinGlowMat, (i % 2 === 0 ? -0.9 : 0.9), 0.3, -2.8 - i * 1.4);
  }
  sleighGrp.rotation.y = -Math.PI * 0.5;
  sleighGrp.visible = false;
  root.add(sleighGrp);

  scene.add(root);

  return {
    update(wl: WorldLifeState, duskNightFrac: number): void {
      const cabinScale = 0.25 + Math.max(0, Math.min(1, duskNightFrac)) * 2.2;
      cabinGlowMat.color.setRGB(cabinScale * 1.15, cabinScale * 1.0, cabinScale * 0.42);

      for (let i = 0; i < wl.vessels.length && i < vesselGroups.length; i++) {
        const v = wl.vessels[i];
        vesselGroups[i].position.copy(v.position);
        vesselGroups[i].rotation.y = -v.headingRad;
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

      if (wl.sar.phase === 'dormant') {
        sarGrp.visible = false;
      } else {
        sarGrp.visible = true;
        sarGrp.position.copy(wl.sar.position);
        sarGrp.rotation.y = -wl.sar.headingRad;
        rotorHub.rotation.y = wl.sar.rotorPhase;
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
        sleighGrp.position.copy(wl.sleigh.position);
      }
    },

    dispose(): void {
      scene.remove(root);
      disposeObjectTree(root);
    },
  };
}
