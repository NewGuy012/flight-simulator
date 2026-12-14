import * as THREE from 'three';
import { getAircraftDef } from './aircraft';
import {
  CARRIER_CIWS_AFT_LOCAL,
  CARRIER_CIWS_FWD_LOCAL,
  CARRIER_DECK_Y,
  CARRIER_LENGTH,
  CARRIER_SAM_LOCAL,
  CARRIER_WIDTH,
  CARRIER_WIRES_ALONG,
  computeMeatballOffset,
  type CarrierState,
} from './carrier';
import { disposeObjectTree } from './meshUtils';
import type { FlightState } from './physics';

interface CarrierVisuals {
  update(carrier: CarrierState, state: FlightState, hideIsland?: boolean, renderLagSec?: number): void;
  dispose(): void;
}

export function createCarrierVisuals(scene: THREE.Scene): CarrierVisuals {
  const root = new THREE.Group();
  scene.add(root);

  const hullMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.72, metalness: 0.35 });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x1e2530, roughness: 0.9, metalness: 0.08 });
  const stripeMat = new THREE.MeshBasicMaterial({
    color: 0xe2e8f0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const foulMat = new THREE.MeshBasicMaterial({
    color: 0xfacc15,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const wireMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8 });
  const islandMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.65, metalness: 0.32 });
  const windowMat = new THREE.MeshStandardMaterial({
    color: 0x1e3a5f,
    emissive: 0xffd27d,
    emissiveIntensity: 0.45,
    roughness: 0.2,
    metalness: 0.6,
  });
  const wakeMat = new THREE.MeshBasicMaterial({
    color: 0xdbeafe,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const datumMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
  datumMat.color.setRGB(0.3, 2.8, 0.7);
  const ballMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  ballMat.color.setRGB(3.6, 2.2, 0.25);
  const edgeLightMat = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
  edgeLightMat.color.setRGB(2.4, 2.1, 1.4);

  const hull = new THREE.Mesh(new THREE.BoxGeometry(34, CARRIER_DECK_Y - 1, CARRIER_LENGTH - 18), hullMat);
  hull.position.set(0, (CARRIER_DECK_Y - 1) / 2, 0);
  hull.receiveShadow = true;

  const deck = new THREE.Mesh(new THREE.BoxGeometry(CARRIER_WIDTH, 1.2, CARRIER_LENGTH), deckMat);
  deck.position.set(0, CARRIER_DECK_Y - 0.6, 0);
  deck.receiveShadow = true;
  root.add(hull, deck);

  const dashGeo = new THREE.PlaneGeometry(0.9, 12);
  dashGeo.rotateX(-Math.PI / 2);
  for (let z = -CARRIER_LENGTH / 2 + 18; z <= CARRIER_LENGTH / 2 - 18; z += 24) {
    const dash = new THREE.Mesh(dashGeo, stripeMat);
    dash.position.set(0, CARRIER_DECK_Y + 0.06, z);
    root.add(dash);
  }
  const foulGeo = new THREE.PlaneGeometry(0.55, CARRIER_LENGTH - 12);
  foulGeo.rotateX(-Math.PI / 2);
  for (const sx of [-19, 15] as const) {
    const foul = new THREE.Mesh(foulGeo, foulMat);
    foul.position.set(sx, CARRIER_DECK_Y + 0.06, 0);
    root.add(foul);
  }

  const wireGeo = new THREE.BoxGeometry(32, 0.14, 0.35);
  for (const along of CARRIER_WIRES_ALONG) {
    const wire = new THREE.Mesh(wireGeo, wireMat);
    wire.position.set(-2, CARRIER_DECK_Y + 0.07, -along);
    root.add(wire);
  }

  const island = new THREE.Mesh(new THREE.BoxGeometry(9.5, 16, 36), islandMat);
  island.position.set(19.5, CARRIER_DECK_Y + 8, 12);
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(10.2, 3.2, 14), windowMat);
  bridge.position.set(19.5, CARRIER_DECK_Y + 13.5, 4);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.6, 9, 8), islandMat);
  mast.position.set(19.5, CARRIER_DECK_Y + 20.5, 14);
  const radar = new THREE.Mesh(new THREE.BoxGeometry(6.2, 1.1, 0.6), stripeMat);
  radar.position.set(19.5, CARRIER_DECK_Y + 25.2, 14);
  root.add(island, bridge, mast, radar);

  const lightGeo = new THREE.BoxGeometry(0.65, 0.5, 0.65);
  for (let z = -CARRIER_LENGTH / 2 + 10; z <= CARRIER_LENGTH / 2 - 10; z += 34) {
    for (const sx of [-CARRIER_WIDTH / 2 + 0.6, CARRIER_WIDTH / 2 - 0.6] as const) {
      const l = new THREE.Mesh(lightGeo, edgeLightMat);
      l.position.set(sx, CARRIER_DECK_Y + 0.28, z);
      root.add(l);
    }
  }

  const datumBar = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.45, 0.45), datumMat);
  datumBar.position.set(-CARRIER_WIDTH / 2 - 2.6, CARRIER_DECK_Y + 3.2, 48);
  const meatball = new THREE.Mesh(new THREE.SphereGeometry(0.85, 8, 8), ballMat);
  meatball.position.set(-CARRIER_WIDTH / 2 - 2.6, CARRIER_DECK_Y + 3.2, 48);
  root.add(datumBar, meatball);

  const wakeGeo = new THREE.PlaneGeometry(34, 150);
  wakeGeo.rotateX(-Math.PI / 2);
  const wake = new THREE.Mesh(wakeGeo, wakeMat);
  wake.position.set(0, 0.14, CARRIER_LENGTH / 2 + 72);
  root.add(wake);

  // Hinged Jet Blast Deflector (JBD) behind bow catapult spot + 3 parked starboard deck jets
  const jbdPivot = new THREE.Group();
  jbdPivot.position.set(-2, CARRIER_DECK_Y + 0.05, -28);
  const jbdMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.7, metalness: 0.5 });
  const jbdPanel = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.25, 3.4), jbdMat);
  jbdPanel.position.set(0, 0.12, -1.7);
  const jbdStripe = new THREE.Mesh(new THREE.BoxGeometry(6.82, 0.28, 0.45), foulMat);
  jbdStripe.position.set(0, 0.14, -3.15);
  jbdPivot.add(jbdPanel, jbdStripe);
  root.add(jbdPivot);

  const deckJetBodyMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.55, metalness: 0.35 });
  const deckJetDarkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.5 });
  const deckJetFuseGeo = new THREE.BoxGeometry(1.1, 0.85, 8.2);
  const deckJetWingGeo = new THREE.BoxGeometry(6.4, 0.14, 2.2);
  const deckJetCanopyGeo = new THREE.BoxGeometry(0.65, 0.45, 2.1);
  const deckJetTailGeo = new THREE.BoxGeometry(0.14, 1.5, 1.4);
  for (const pz of [-46, 48, 72]) {
    const parked = new THREE.Group();
    parked.position.set(19.0, CARRIER_DECK_Y + 0.65, pz);
    parked.rotation.y = 0.42;
    const fuse = new THREE.Mesh(deckJetFuseGeo, deckJetBodyMat);
    const wing = new THREE.Mesh(deckJetWingGeo, deckJetBodyMat);
    wing.position.set(0, -0.05, 0.4);
    const canopy = new THREE.Mesh(deckJetCanopyGeo, deckJetDarkMat);
    canopy.position.set(0, 0.52, -1.6);
    const tail = new THREE.Mesh(deckJetTailGeo, deckJetBodyMat);
    tail.position.set(0, 0.9, 3.4);
    parked.add(fuse, wing, canopy, tail);
    root.add(parked);
  }

  // Phalanx CIWS turrets (port bow & starboard stern sponsons) + Sea Sparrow SAM launcher
  const ciwsWhiteMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.4, metalness: 0.15 });
  const ciwsGunMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.7 });
  const muzzleMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });
  muzzleMat.color.setRGB(5.5, 3.2, 0.8);

  const sponsonGeo = new THREE.BoxGeometry(3.4, 1.4, 4.2);
  const domeGeo = new THREE.CylinderGeometry(0.65, 0.72, 1.9, 10);
  const domeCapGeo = new THREE.SphereGeometry(0.65, 10, 8);
  const barrelGeo = new THREE.CylinderGeometry(0.11, 0.14, 1.9, 6);
  barrelGeo.rotateX(Math.PI / 2);
  const muzzleGeo = new THREE.SphereGeometry(0.32, 6, 6);

  function buildCiwsMount(local: { along: number; y: number; lateral: number }): {
    turret: THREE.Group;
    gunPivot: THREE.Group;
    muzzle: THREE.Mesh;
  } {
    const sponson = new THREE.Mesh(sponsonGeo, hullMat);
    sponson.position.set(local.lateral, local.y - 1.1, -local.along);
    root.add(sponson);

    const turret = new THREE.Group();
    turret.position.set(local.lateral, local.y - 0.3, -local.along);
    const dome = new THREE.Mesh(domeGeo, ciwsWhiteMat);
    dome.position.set(0, 0.95, 0);
    const domeCap = new THREE.Mesh(domeCapGeo, ciwsWhiteMat);
    domeCap.position.set(0, 1.9, 0);
    turret.add(dome, domeCap);

    const gunPivot = new THREE.Group();
    gunPivot.position.set(0, 0.65, -0.5);
    const barrel = new THREE.Mesh(barrelGeo, ciwsGunMat);
    barrel.position.set(0, 0, -0.85);
    const muzzle = new THREE.Mesh(muzzleGeo, muzzleMat);
    muzzle.position.set(0, 0, -1.85);
    muzzle.visible = false;
    gunPivot.add(barrel, muzzle);
    turret.add(gunPivot);
    root.add(turret);
    return { turret, gunPivot, muzzle };
  }

  const fwdCiws = buildCiwsMount(CARRIER_CIWS_FWD_LOCAL);
  const aftCiws = buildCiwsMount(CARRIER_CIWS_AFT_LOCAL);
  const ciwsMounts = [fwdCiws, aftCiws];

  const samSponson = new THREE.Mesh(new THREE.BoxGeometry(4.2, 1.6, 5.2), hullMat);
  samSponson.position.set(CARRIER_SAM_LOCAL.lateral, CARRIER_SAM_LOCAL.y - 1.6, -CARRIER_SAM_LOCAL.along);
  const samBase = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.9, 0.9, 8), islandMat);
  samBase.position.set(CARRIER_SAM_LOCAL.lateral, CARRIER_SAM_LOCAL.y - 0.45, -CARRIER_SAM_LOCAL.along);
  const samPod = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.6, 2.8), ciwsGunMat);
  samPod.position.set(CARRIER_SAM_LOCAL.lateral, CARRIER_SAM_LOCAL.y + 0.5, -CARRIER_SAM_LOCAL.along);
  samPod.rotation.x = 0.42;
  root.add(samSponson, samBase, samPod);

  return {
    update(carrier: CarrierState, state: FlightState, hideIsland = false, renderLagSec = 0): void {
      const sink = carrier.sunk ? carrier.sinkProgress : 0;
      root.visible = !carrier.sunk || sink < 0.99;
      root.position.set(
        carrier.position.x + carrier.velocity.x * renderLagSec,
        -26 * sink,
        carrier.position.z + carrier.velocity.z * renderLagSec,
      );
      root.rotation.x = 0.08 * sink;
      root.rotation.y = -carrier.headingRad;
      root.rotation.z = 0.24 * sink;
      const showIsland = !hideIsland;
      island.visible = showIsland;
      bridge.visible = showIsland;
      mast.visible = showIsland;
      radar.visible = showIsland;
      radar.rotation.y = carrier.radarAngle;
      wake.visible = !carrier.sunk;
      jbdPivot.rotation.x = state.onCarrier && (state.catapultArmed || state.catapultTimer > 0) ? -0.58 : 0;

      const firing = carrier.ciwsFiring && !carrier.sunk;
      const flicker = Math.sin(carrier.radarAngle * 38) > 0;
      for (const mount of ciwsMounts) {
        mount.turret.rotation.y = firing ? -carrier.ciwsAimYaw : 0;
        mount.gunPivot.rotation.x = firing ? carrier.ciwsAimPitch : 0.15;
        mount.muzzle.visible = firing && flicker;
      }

      const gearH = getAircraftDef(state.aircraftId).gearHeight;
      const mb = computeMeatballOffset(state.position.x, state.position.y, state.position.z, gearH, carrier);
      meatball.visible = !carrier.sunk && mb.visible;
      datumBar.visible = !carrier.sunk && mb.visible;
      if (meatball.visible) {
        meatball.position.y = CARRIER_DECK_Y + 3.2 + mb.errorNorm * 2.2;
        if (mb.errorNorm < -0.55) {
          ballMat.color.setRGB(3.6, 0.35, 0.25); // Low = red waveoff warning
        } else {
          ballMat.color.setRGB(3.6, 2.3, 0.3);
        }
      }
    },

    dispose(): void {
      scene.remove(root);
      disposeObjectTree(root);
    },
  };
}
