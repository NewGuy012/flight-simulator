import * as THREE from 'three';
import {
  CARRIER_DECK_Y,
  CARRIER_LENGTH,
  CARRIER_WIDTH,
  CARRIER_WIRES_ALONG,
  computeMeatballOffset,
  type CarrierState,
} from './carrier';
import type { FlightState } from './physics';
import { getAircraftDef } from './aircraft';

export interface CarrierVisuals {
  update(carrier: CarrierState, state: FlightState): void;
  dispose(): void;
}

/** Builds the 3D CVN-71 aircraft carrier with arresting wires, radar mast, wake, and optical meatball. */
export function createCarrierVisuals(scene: THREE.Scene): CarrierVisuals {
  const root = new THREE.Group();
  scene.add(root);

  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const hullMat = track(new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.72, metalness: 0.35 }));
  const deckMat = track(new THREE.MeshStandardMaterial({ color: 0x1e2530, roughness: 0.9, metalness: 0.08 }));
  const stripeMat = track(new THREE.MeshBasicMaterial({ color: 0xe2e8f0 }));
  const foulMat = track(new THREE.MeshBasicMaterial({ color: 0xfacc15 }));
  const wireMat = track(new THREE.MeshBasicMaterial({ color: 0x94a3b8 }));
  const islandMat = track(new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.65, metalness: 0.32 }));
  const windowMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x1e3a5f,
      emissive: 0xffd27d,
      emissiveIntensity: 0.45,
      roughness: 0.2,
      metalness: 0.6,
    }),
  );
  const wakeMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    }),
  );
  const datumMat = track(new THREE.MeshBasicMaterial({ color: 0x22c55e }));
  datumMat.color.setRGB(0.3, 2.8, 0.7);
  const ballMat = track(new THREE.MeshBasicMaterial({ color: 0xfbbf24 }));
  ballMat.color.setRGB(3.6, 2.2, 0.25);
  const edgeLightMat = track(new THREE.MeshBasicMaterial({ color: 0xfff3c4 }));
  edgeLightMat.color.setRGB(2.4, 2.1, 1.4);

  // Lower hull + flared flight deck (-Z is bow/+along, +Z is stern/-along)
  const hull = new THREE.Mesh(track(new THREE.BoxGeometry(34, CARRIER_DECK_Y - 1, CARRIER_LENGTH - 18)), hullMat);
  hull.position.set(0, (CARRIER_DECK_Y - 1) / 2, 0);
  hull.receiveShadow = true;

  const deck = new THREE.Mesh(track(new THREE.BoxGeometry(CARRIER_WIDTH, 1.2, CARRIER_LENGTH)), deckMat);
  deck.position.set(0, CARRIER_DECK_Y - 0.6, 0);
  deck.receiveShadow = true;
  root.add(hull, deck);

  // Centerline dashes & yellow foul lines
  const dashGeo = track(new THREE.PlaneGeometry(0.9, 12));
  dashGeo.rotateX(-Math.PI / 2);
  for (let z = -CARRIER_LENGTH / 2 + 18; z <= CARRIER_LENGTH / 2 - 18; z += 24) {
    const dash = new THREE.Mesh(dashGeo, stripeMat);
    dash.position.set(0, CARRIER_DECK_Y + 0.04, z);
    root.add(dash);
  }
  const foulGeo = track(new THREE.PlaneGeometry(0.55, CARRIER_LENGTH - 12));
  foulGeo.rotateX(-Math.PI / 2);
  for (const sx of [-19, 15] as const) {
    const foul = new THREE.Mesh(foulGeo, foulMat);
    foul.position.set(sx, CARRIER_DECK_Y + 0.04, 0);
    root.add(foul);
  }

  // Four arresting wires across stern touchdown zone (+Z = -along)
  const wireGeo = track(new THREE.BoxGeometry(32, 0.14, 0.35));
  for (const along of CARRIER_WIRES_ALONG) {
    const wire = new THREE.Mesh(wireGeo, wireMat);
    wire.position.set(-2, CARRIER_DECK_Y + 0.07, -along);
    root.add(wire);
  }

  // Starboard island tower + rotating radar dish
  const island = new THREE.Mesh(track(new THREE.BoxGeometry(9.5, 16, 36)), islandMat);
  island.position.set(19.5, CARRIER_DECK_Y + 8, 12);
  const bridge = new THREE.Mesh(track(new THREE.BoxGeometry(10.2, 3.2, 14)), windowMat);
  bridge.position.set(19.5, CARRIER_DECK_Y + 13.5, 4);
  const mast = new THREE.Mesh(track(new THREE.CylinderGeometry(0.35, 0.6, 9, 8)), islandMat);
  mast.position.set(19.5, CARRIER_DECK_Y + 20.5, 14);
  const radar = new THREE.Mesh(track(new THREE.BoxGeometry(6.2, 1.1, 0.6)), stripeMat);
  radar.position.set(19.5, CARRIER_DECK_Y + 25.2, 14);
  root.add(island, bridge, mast, radar);

  // Deck edge perimeter lights
  const lightGeo = track(new THREE.BoxGeometry(0.65, 0.5, 0.65));
  for (let z = -CARRIER_LENGTH / 2 + 10; z <= CARRIER_LENGTH / 2 - 10; z += 34) {
    for (const sx of [-CARRIER_WIDTH / 2 + 0.6, CARRIER_WIDTH / 2 - 0.6] as const) {
      const l = new THREE.Mesh(lightGeo, edgeLightMat);
      l.position.set(sx, CARRIER_DECK_Y + 0.28, z);
      root.add(l);
    }
  }

  // Port-side Fresnel Optical Landing System ("Meatball")
  const datumBar = new THREE.Mesh(track(new THREE.BoxGeometry(5.5, 0.45, 0.45)), datumMat);
  datumBar.position.set(-CARRIER_WIDTH / 2 - 2.6, CARRIER_DECK_Y + 3.2, 48);
  const meatball = new THREE.Mesh(track(new THREE.SphereGeometry(0.85, 8, 8)), ballMat);
  meatball.position.set(-CARRIER_WIDTH / 2 - 2.6, CARRIER_DECK_Y + 3.2, 48);
  root.add(datumBar, meatball);

  // Subtle trailing stern ocean wake
  const wakeGeo = track(new THREE.PlaneGeometry(34, 150));
  wakeGeo.rotateX(-Math.PI / 2);
  const wake = new THREE.Mesh(wakeGeo, wakeMat);
  wake.position.set(0, 0.14, CARRIER_LENGTH / 2 + 72);
  root.add(wake);

  return {
    update(carrier: CarrierState, state: FlightState): void {
      root.position.copy(carrier.position);
      root.rotation.y = -carrier.headingRad;
      radar.rotation.y = carrier.radarAngle;

      const gearH = getAircraftDef(state.aircraftId).gearHeight;
      const mb = computeMeatballOffset(state.position.x, state.position.y, state.position.z, gearH, carrier);
      meatball.visible = mb.visible;
      datumBar.visible = mb.visible;
      if (mb.visible) {
        meatball.position.y = CARRIER_DECK_Y + 3.2 + mb.errorNorm * 2.2;
        if (mb.errorNorm < -0.55) {
          ballMat.color.setRGB(3.6, 0.35, 0.25); // Low = red waveoff warning
        } else {
          ballMat.color.setRGB(3.6, 2.3, 0.3); // Amber meatball
        }
      }
    },

    dispose(): void {
      scene.remove(root);
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}
