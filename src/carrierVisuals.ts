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
import { createExtrudedShape, disposeObjectTree } from './meshUtils';
import type { FlightState } from './physics';
import { createShipWakeMaterial, type WorldAtmosphereUniforms } from './shaders';
import type { ProceduralTextures } from './textures';

interface CarrierVisuals {
  setSimpleMode(simple: boolean): void;
  update(carrier: CarrierState, state: FlightState, hideIsland?: boolean, renderLagSec?: number, dt?: number): void;
  dispose(): void;
}

export function createCarrierVisuals(
  scene: THREE.Scene,
  textures: ProceduralTextures,
  atmo?: WorldAtmosphereUniforms,
): CarrierVisuals {
  const root = new THREE.Group();
  scene.add(root);

  const hullMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.72, metalness: 0.35 });
  const hullDarkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.78, metalness: 0.25 });
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x881d1d, roughness: 0.82, metalness: 0.15 });
  const deckEdgeMat = new THREE.MeshStandardMaterial({ color: 0x293241, roughness: 0.88, metalness: 0.1 });
  const deckTopMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.carrierDeck,
    roughness: 0.9,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  deckTopMat.name = 'wet-surface';
  const stripeMat = new THREE.MeshStandardMaterial({
    color: 0xd4dce6,
    roughness: 0.8,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const foulMat = new THREE.MeshStandardMaterial({
    color: 0xeab308,
    roughness: 0.78,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const wireMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.45, metalness: 0.7 });
  const islandMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.62, metalness: 0.34 });
  const radomeMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.38, metalness: 0.1 });
  const emblem71Mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.carrierIsland71,
    roughness: 0.55,
  });
  const windowMat = new THREE.MeshStandardMaterial({
    color: 0x102840,
    emissive: 0xffd27d,
    emissiveIntensity: 0.42,
    roughness: 0.16,
    metalness: 0.7,
  });
  const utilityYellowMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.52, metalness: 0.28 });
  const wakeMat = new THREE.MeshBasicMaterial({
    color: 0xdbeafe,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const wakeAdvMat = atmo ? createShipWakeMaterial(atmo) : null;
  let isSimpleMode = true;
  const datumMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
  datumMat.color.setRGB(0.3, 2.8, 0.7);
  const ballMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  ballMat.color.setRGB(3.6, 2.2, 0.25);
  const edgeLightMat = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
  edgeLightMat.color.setRGB(2.4, 2.1, 1.4);
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  beaconMat.color.setRGB(3.2, 0.35, 0.3);

  // Flared Nimitz hull, red waterline boot, bulbous bow prow, hangar bays, sponsons & catwalks
  const hullLen = CARRIER_LENGTH - 18;
  const hull = new THREE.Mesh(new THREE.BoxGeometry(34, CARRIER_DECK_Y - 1, hullLen), hullMat);
  hull.position.set(0, (CARRIER_DECK_Y - 1) / 2, 0);
  hull.receiveShadow = true;

  const boot = new THREE.Mesh(new THREE.BoxGeometry(34.6, 2.6, hullLen), bootMat);
  boot.position.set(0, 0.55, 0);

  const bowPts = [
    [-17, 0],
    [17, 0],
    [2.4, -22],
    [-2.4, -22],
  ] as const;
  const bowGeo = createExtrudedShape(bowPts, CARRIER_DECK_Y - 1.4, 'horizontal');
  const bowHull = new THREE.Mesh(bowGeo, hullMat);
  bowHull.position.set(0, (CARRIER_DECK_Y - 1.4) * 0.5, -hullLen / 2);
  const bowBootGeo = createExtrudedShape(bowPts, 2.58, 'horizontal');
  const bowBoot = new THREE.Mesh(bowBootGeo, bootMat);
  bowBoot.position.set(0, 0.55, -hullLen / 2);

  const deck = new THREE.Mesh(new THREE.BoxGeometry(CARRIER_WIDTH, 1.2, CARRIER_LENGTH), deckEdgeMat);
  deck.position.set(0, CARRIER_DECK_Y - 0.6, 0);
  deck.receiveShadow = true;

  const deckTopGeo = new THREE.PlaneGeometry(CARRIER_WIDTH - 0.1, CARRIER_LENGTH - 0.1);
  deckTopGeo.rotateX(-Math.PI / 2);
  const deckTop = new THREE.Mesh(deckTopGeo, deckTopMat);
  deckTop.position.set(0, CARRIER_DECK_Y + 0.015, 0);
  deckTop.receiveShadow = true;

  root.add(hull, boot, bowHull, bowBoot, deck, deckTop);

  // Starboard hangar bay shutters & under-sponson flare ribs
  const bayDoorGeo = new THREE.BoxGeometry(0.6, 7.5, 16);
  for (const bz of [-18, 36, 62]) {
    const door = new THREE.Mesh(bayDoorGeo, hullDarkMat);
    door.position.set(17.1, 9.2, bz);
    root.add(door);
  }
  const ribGeo = new THREE.BoxGeometry(6.8, 3.6, 1.1);
  for (let rz = -96; rz <= 96; rz += 24) {
    for (const side of [-1, 1] as const) {
      const rib = new THREE.Mesh(ribGeo, hullDarkMat);
      rib.position.set(side * 19.6, CARRIER_DECK_Y - 2.6, rz);
      rib.rotation.z = side * 0.42;
      root.add(rib);
    }
  }

  // Deck-edge catwalks (recessed 0.35 m below deck surface) & starboard aircraft elevators
  const catwalkGeo = new THREE.BoxGeometry(1.4, 0.55, CARRIER_LENGTH - 24);
  for (const cx of [-CARRIER_WIDTH / 2 - 0.6, CARRIER_WIDTH / 2 + 0.6] as const) {
    const cw = new THREE.Mesh(catwalkGeo, hullDarkMat);
    cw.position.set(cx, CARRIER_DECK_Y - 0.65, 2);
    root.add(cw);
  }
  const elevGeo = new THREE.BoxGeometry(7.2, 0.85, 18);
  const elevEdgeGeo = new THREE.BoxGeometry(7.4, 0.9, 0.5);
  for (const ez of [-24, 52]) {
    const elev = new THREE.Mesh(elevGeo, hullMat);
    elev.position.set(CARRIER_WIDTH / 2 + 2.8, CARRIER_DECK_Y - 0.45, ez);
    const frontEdge = new THREE.Mesh(elevEdgeGeo, foulMat);
    frontEdge.position.set(0, 0.04, -8.8);
    const rearEdge = new THREE.Mesh(elevEdgeGeo, foulMat);
    rearEdge.position.set(0, 0.04, 8.8);
    elev.add(frontEdge, rearEdge);
    root.add(elev);
  }

  // High-contrast center dashes & arresting wires
  const dashGeo = new THREE.PlaneGeometry(0.9, 12);
  dashGeo.rotateX(-Math.PI / 2);
  for (let z = -CARRIER_LENGTH / 2 + 18; z <= CARRIER_LENGTH / 2 - 18; z += 24) {
    const dash = new THREE.Mesh(dashGeo, stripeMat);
    dash.position.set(0, CARRIER_DECK_Y + 0.05, z);
    dash.receiveShadow = true;
    root.add(dash);
  }
  const wireGeo = new THREE.BoxGeometry(32, 0.14, 0.35);
  const sheaveGeo = new THREE.BoxGeometry(1.2, 0.22, 1.4);
  for (const along of CARRIER_WIRES_ALONG) {
    const wire = new THREE.Mesh(wireGeo, wireMat);
    wire.position.set(-2, CARRIER_DECK_Y + 0.07, -along);
    const portBox = new THREE.Mesh(sheaveGeo, hullDarkMat);
    portBox.position.set(-18.2, CARRIER_DECK_Y + 0.08, -along);
    const stbdBox = new THREE.Mesh(sheaveGeo, hullDarkMat);
    stbdBox.position.set(14.2, CARRIER_DECK_Y + 0.08, -along);
    root.add(wire, portBox, stbdBox);
  }

  // Multi-tier Nimitz Island (isolated in islandGroup for Tower/Pri-Fly hideIsland view)
  const islandGroup = new THREE.Group();
  root.add(islandGroup);

  const islandBase = new THREE.Mesh(new THREE.BoxGeometry(9.4, 12.8, 36), islandMat);
  islandBase.position.set(19.5, CARRIER_DECK_Y + 6.4, 12);
  islandBase.castShadow = true;

  const bridgeWing = new THREE.Mesh(new THREE.BoxGeometry(11.4, 2.2, 18), islandMat);
  bridgeWing.position.set(19.0, CARRIER_DECK_Y + 11.4, 6);
  const bridgeGlass = new THREE.Mesh(new THREE.BoxGeometry(10.6, 2.5, 14), windowMat);
  bridgeGlass.position.set(19.2, CARRIER_DECK_Y + 13.6, 4.5);

  const priFlyCab = new THREE.Mesh(new THREE.BoxGeometry(8.8, 2.8, 9.5), windowMat);
  priFlyCab.position.set(19.5, CARRIER_DECK_Y + 16.0, 9.5);
  const priFlyRoof = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.85, 11.5), islandMat);
  priFlyRoof.position.set(19.5, CARRIER_DECK_Y + 17.7, 9.5);

  const funnelBase = new THREE.Mesh(new THREE.BoxGeometry(6.8, 5.2, 11.5), islandMat);
  funnelBase.position.set(19.8, CARRIER_DECK_Y + 15.2, 22.5);
  const funnelCap = new THREE.Mesh(new THREE.BoxGeometry(7.0, 1.3, 11.7), hullDarkMat);
  funnelCap.position.set(19.8, CARRIER_DECK_Y + 18.2, 22.5);

  const boardGeo = new THREE.PlaneGeometry(5.8, 5.8);
  const portBoard = new THREE.Mesh(boardGeo, emblem71Mat);
  portBoard.position.set(14.72, CARRIER_DECK_Y + 6.5, 3);
  portBoard.rotation.y = -Math.PI / 2;
  const stbdBoard = new THREE.Mesh(boardGeo, emblem71Mat);
  stbdBoard.position.set(24.28, CARRIER_DECK_Y + 6.5, 3);
  stbdBoard.rotation.y = Math.PI / 2;

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.85, 10.5, 8), islandMat);
  mast.position.set(19.5, CARRIER_DECK_Y + 23.0, 13.5);
  const yardarm = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.35, 0.45), islandMat);
  yardarm.position.set(19.5, CARRIER_DECK_Y + 24.4, 13.5);
  const sps48Radar = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.6, 0.8), stripeMat);
  sps48Radar.position.set(19.5, CARRIER_DECK_Y + 20.4, 7.5);
  sps48Radar.rotation.x = -0.22;

  const radar = new THREE.Group();
  radar.position.set(19.5, CARRIER_DECK_Y + 28.4, 13.5);
  const radarDish = new THREE.Mesh(new THREE.BoxGeometry(6.6, 1.15, 0.65), stripeMat);
  const radarPedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.55, 0.9, 8), hullDarkMat);
  radarPedestal.position.y = -0.5;
  radar.add(radarDish, radarPedestal);

  const mastBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.35, 8, 8), beaconMat);
  mastBeacon.position.set(19.5, CARRIER_DECK_Y + 29.4, 13.5);

  const satDomeGeo = new THREE.SphereGeometry(1.15, 10, 8);
  const satPedGeo = new THREE.CylinderGeometry(0.7, 0.85, 1.0, 8);
  for (const sz of [0.5, 25.5]) {
    const dome = new THREE.Mesh(satDomeGeo, radomeMat);
    dome.position.set(19.5, CARRIER_DECK_Y + 19.6, sz);
    const ped = new THREE.Mesh(satPedGeo, islandMat);
    ped.position.set(19.5, CARRIER_DECK_Y + 18.4, sz);
    islandGroup.add(dome, ped);
  }

  islandGroup.add(
    islandBase,
    bridgeWing,
    bridgeGlass,
    priFlyCab,
    priFlyRoof,
    funnelBase,
    funnelCap,
    portBoard,
    stbdBoard,
    mast,
    yardarm,
    sps48Radar,
    radar,
    mastBeacon,
  );

  const lightGeo = new THREE.BoxGeometry(0.65, 0.5, 0.65);
  for (let z = -CARRIER_LENGTH / 2 + 10; z <= CARRIER_LENGTH / 2 - 10; z += 34) {
    for (const sx of [-CARRIER_WIDTH / 2 + 0.6, CARRIER_WIDTH / 2 - 0.6] as const) {
      const l = new THREE.Mesh(lightGeo, edgeLightMat);
      l.position.set(sx, CARRIER_DECK_Y + 0.28, z);
      root.add(l);
    }
  }

  // Port LSO platform, IFLOLS optical meatball, V-bow & churning stern wakes
  const lsoDeck = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.75, 8.2), hullMat);
  lsoDeck.position.set(-CARRIER_WIDTH / 2 - 1.9, CARRIER_DECK_Y - 0.35, 50);
  const lsoScreen = new THREE.Mesh(new THREE.BoxGeometry(0.25, 1.35, 5.4), islandMat);
  lsoScreen.position.set(-CARRIER_WIDTH / 2 - 3.65, CARRIER_DECK_Y + 0.7, 50);
  const datumBar = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.45, 0.45), datumMat);
  datumBar.position.set(-CARRIER_WIDTH / 2 - 2.6, CARRIER_DECK_Y + 3.2, 48);
  const meatball = new THREE.Mesh(new THREE.SphereGeometry(0.85, 8, 8), ballMat);
  meatball.position.set(-CARRIER_WIDTH / 2 - 2.6, CARRIER_DECK_Y + 3.2, 48);
  root.add(lsoDeck, lsoScreen, datumBar, meatball);

  const wakeGeo = new THREE.PlaneGeometry(34, 155);
  wakeGeo.rotateX(-Math.PI / 2);
  const wakeAdvGeo = new THREE.PlaneGeometry(78, 260);
  wakeAdvGeo.rotateX(-Math.PI / 2);
  const wake = new THREE.Mesh(wakeGeo, wakeMat);
  wake.position.set(0, 0.12, CARRIER_LENGTH / 2 + 75);

  const wakeFoamMat = new THREE.MeshBasicMaterial({
    color: 0xf0f9ff,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const sternStreamGeo = new THREE.PlaneGeometry(5.8, 128);
  sternStreamGeo.rotateX(-Math.PI / 2);
  const sternFoamLeft = new THREE.Mesh(sternStreamGeo, wakeFoamMat);
  sternFoamLeft.position.set(-6.5, 0.16, CARRIER_LENGTH / 2 + 64);
  const sternFoamRight = new THREE.Mesh(sternStreamGeo, wakeFoamMat);
  sternFoamRight.position.set(6.5, 0.16, CARRIER_LENGTH / 2 + 64);

  const bowWaveGeo = new THREE.PlaneGeometry(4.2, 74);
  bowWaveGeo.rotateX(-Math.PI / 2);
  const bowWaveLeft = new THREE.Mesh(bowWaveGeo, wakeFoamMat);
  bowWaveLeft.position.set(-14, 0.16, -CARRIER_LENGTH / 2 + 20);
  bowWaveLeft.rotation.y = 0.28;
  const bowWaveRight = new THREE.Mesh(bowWaveGeo, wakeFoamMat);
  bowWaveRight.position.set(14, 0.16, -CARRIER_LENGTH / 2 + 20);
  bowWaveRight.rotation.y = -0.28;

  root.add(wake, sternFoamLeft, sternFoamRight, bowWaveLeft, bowWaveRight);

  // Dual hinged Jet Blast Deflectors (JBDs), Tilly deck crane, MD-3 tractor, and folded-wing F/A-18E Hornets
  const jbdMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.7, metalness: 0.5 });
  const jbdPanelGeo = new THREE.BoxGeometry(6.4, 0.25, 3.4);
  const jbdStripeGeo = new THREE.BoxGeometry(6.42, 0.28, 0.45);
  const jbdPivots: THREE.Group[] = [];
  for (const [jx, jz] of [
    [-2, -28],
    [5.8, -26],
  ] as const) {
    const jbdPivot = new THREE.Group();
    jbdPivot.position.set(jx, CARRIER_DECK_Y + 0.05, jz);
    const jbdPanel = new THREE.Mesh(jbdPanelGeo, jbdMat);
    jbdPanel.position.set(0, 0.12, -1.7);
    const jbdStripe = new THREE.Mesh(jbdStripeGeo, foulMat);
    jbdStripe.position.set(0, 0.14, -3.15);
    jbdPivot.add(jbdPanel, jbdStripe);
    root.add(jbdPivot);
    jbdPivots.push(jbdPivot);
  }

  // Tilly deck salvage crane (aft starboard) & MD-3 tow tractor (forward starboard)
  const craneBase = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.4, 4.4), utilityYellowMat);
  craneBase.position.set(18.6, CARRIER_DECK_Y + 0.7, 94);
  const craneCab = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.0, 2.2), utilityYellowMat);
  craneCab.position.set(18.6, CARRIER_DECK_Y + 2.3, 95);
  const craneBoom = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 11.5), hullDarkMat);
  craneBoom.position.set(18.6, CARRIER_DECK_Y + 4.4, 90.2);
  craneBoom.rotation.x = 0.42;
  const tractorBody = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.0, 3.2), utilityYellowMat);
  tractorBody.position.set(17.8, CARRIER_DECK_Y + 0.5, -68);
  root.add(craneBase, craneCab, craneBoom, tractorBody);

  // Sleek folded-wing F/A-18E Super Hornets parked on starboard deck (with grounded landing gear & shadows)
  const hornetGreyMat = new THREE.MeshStandardMaterial({ color: 0x8693a4, roughness: 0.44, metalness: 0.34 });
  const hornetDarkMat = new THREE.MeshStandardMaterial({ color: 0x1e2634, roughness: 0.38, metalness: 0.48 });
  const hornetBlueMat = new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.38, metalness: 0.24 });
  const hornetGlassMat = new THREE.MeshStandardMaterial({ color: 0x26445f, roughness: 0.12, metalness: 0.45 });

  const hNoseGeo = new THREE.ConeGeometry(0.46, 2.85, 14);
  hNoseGeo.rotateX(-Math.PI / 2);
  const hFuseGeo = new THREE.CylinderGeometry(0.46, 0.74, 6.4, 14);
  hFuseGeo.rotateX(-Math.PI / 2);
  hFuseGeo.scale(1.25, 0.76, 1);
  const hIntakeGeo = new THREE.BoxGeometry(0.44, 0.46, 3.2);
  const hSpineGeo = new THREE.BoxGeometry(0.56, 0.28, 4.4);
  const hCanopyGeo = new THREE.SphereGeometry(0.44, 12, 8);
  hCanopyGeo.scale(0.86, 0.72, 2.65);
  const hInnerWingGeo = createExtrudedShape(
    [
      [0.42, -1.9],
      [2.55, 0.35],
      [2.55, 1.85],
      [0.42, 1.85],
    ],
    0.11,
    'horizontal',
  );
  const hFoldTipGeo = createExtrudedShape(
    [
      [0, -0.5],
      [1.65, 0.15],
      [1.65, 0.95],
      [0, 0.95],
    ],
    0.09,
    'horizontal',
  );
  const hTailGeo = createExtrudedShape(
    [
      [-0.7, 0],
      [0.35, 0],
      [0.88, 1.65],
      [0.25, 1.65],
    ],
    0.08,
    'vertical',
  );
  const hStabGeo = createExtrudedShape(
    [
      [0.45, -0.35],
      [2.05, 0.38],
      [2.05, 0.85],
      [0.45, 0.65],
    ],
    0.075,
    'horizontal',
  );
  const hNozzleGeo = new THREE.CylinderGeometry(0.25, 0.3, 0.72, 12, 1, true);
  hNozzleGeo.rotateX(Math.PI / 2);
  const hTailCapGeo = new THREE.BoxGeometry(0.1, 0.24, 0.68);
  const hStrutGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.88, 6);
  const hWheelGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.16, 10);
  hWheelGeo.rotateZ(Math.PI / 2);

  for (const [px, pz, pyaw] of [
    [19.0, -46, 0.45],
    [19.0, 46, 0.42],
    [18.8, 72, 0.36],
  ] as const) {
    const parked = new THREE.Group();
    parked.position.set(px, CARRIER_DECK_Y + 0.98, pz);
    parked.rotation.y = pyaw;

    const fuse = new THREE.Mesh(hFuseGeo, hornetGreyMat);
    fuse.castShadow = true;
    const nose = new THREE.Mesh(hNoseGeo, hornetDarkMat);
    nose.position.set(0, -0.02, -4.6);
    const spine = new THREE.Mesh(hSpineGeo, hornetDarkMat);
    spine.position.set(0, 0.4, 0.65);
    const canopy = new THREE.Mesh(hCanopyGeo, hornetGlassMat);
    canopy.position.set(0, 0.5, -2.05);
    const noseStrut = new THREE.Mesh(hStrutGeo, hullDarkMat);
    noseStrut.position.set(0, -0.46, -2.6);
    const noseWheel = new THREE.Mesh(hWheelGeo, hullDarkMat);
    noseWheel.position.set(0, -0.76, -2.6);
    parked.add(fuse, nose, spine, canopy, noseStrut, noseWheel);

    for (const side of [-1, 1] as const) {
      const intake = new THREE.Mesh(hIntakeGeo, hornetDarkMat);
      intake.position.set(side * 0.68, -0.08, -0.15);

      const innerWing = new THREE.Mesh(hInnerWingGeo, hornetGreyMat);
      if (side < 0) innerWing.scale.x = -1;
      innerWing.position.set(0, 0.02, -0.2);

      const tip = new THREE.Mesh(hFoldTipGeo, hornetGreyMat);
      if (side < 0) tip.scale.x = -1;
      tip.position.set(side * 2.52, 0.05, 0.62);
      tip.rotation.z = side * 1.38;

      const tail = new THREE.Mesh(hTailGeo, hornetDarkMat);
      tail.position.set(side * 0.56, 0.24, 2.55);
      tail.rotation.z = -side * 0.32;

      const tailCap = new THREE.Mesh(hTailCapGeo, hornetBlueMat);
      tailCap.position.set(side * 1.06, 1.72, 3.08);
      tailCap.rotation.z = -side * 0.32;

      const stab = new THREE.Mesh(hStabGeo, hornetGreyMat);
      if (side < 0) stab.scale.x = -1;
      stab.position.set(0, -0.04, 2.75);

      const nozzle = new THREE.Mesh(hNozzleGeo, hullDarkMat);
      nozzle.position.set(side * 0.34, -0.04, 3.32);

      const mainStrut = new THREE.Mesh(hStrutGeo, hullDarkMat);
      mainStrut.position.set(side * 0.92, -0.46, 0.72);
      mainStrut.rotation.z = side * 0.22;
      const mainWheel = new THREE.Mesh(hWheelGeo, hullDarkMat);
      mainWheel.position.set(side * 1.05, -0.76, 0.72);

      parked.add(intake, innerWing, tip, tail, tailCap, stab, nozzle, mainStrut, mainWheel);
    }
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

  let curJbdAngle = 0;

  return {
    setSimpleMode(simple: boolean): void {
      isSimpleMode = simple;
      if (!simple && wakeAdvMat) {
        wake.geometry = wakeAdvGeo;
        wake.material = wakeAdvMat;
        wake.position.set(0, 0.14, CARRIER_LENGTH / 2 + 124);
      } else {
        wake.geometry = wakeGeo;
        wake.material = wakeMat;
        wake.position.set(0, 0.12, CARRIER_LENGTH / 2 + 75);
      }
    },

    update(carrier: CarrierState, state: FlightState, hideIsland = false, renderLagSec = 0, dt = 0): void {
      const sink = carrier.sunk ? carrier.sinkProgress : 0;
      root.visible = !carrier.sunk || sink < 0.99;
      if (!root.visible) return;
      root.position.set(
        carrier.position.x + carrier.velocity.x * renderLagSec,
        -26 * sink,
        carrier.position.z + carrier.velocity.z * renderLagSec,
      );
      root.rotation.x = 0.08 * sink;
      root.rotation.y = -carrier.headingRad;
      root.rotation.z = 0.24 * sink;
      islandGroup.visible = !hideIsland;
      radar.rotation.y = carrier.radarAngle;
      beaconMat.color.setRGB(Math.sin(carrier.radarAngle * 4) > 0 ? 3.2 : 0.6, 0.25, 0.2);

      const showWake = !carrier.sunk;
      const showSimpleStrips = showWake && (isSimpleMode || !wakeAdvMat);
      const foamPulse = 0.92 + 0.08 * Math.sin(carrier.radarAngle * 6);
      wake.visible = showWake;
      sternFoamLeft.visible = showSimpleStrips;
      sternFoamRight.visible = showSimpleStrips;
      bowWaveLeft.visible = showSimpleStrips;
      bowWaveRight.visible = showSimpleStrips;
      sternFoamLeft.scale.z = foamPulse;
      sternFoamRight.scale.z = foamPulse;

      const targetJbdAngle = state.onCarrier && (state.catapultArmed || state.catapultTimer > 0) ? 0.58 : 0;
      if (dt > 0) {
        const slew = 1 - Math.exp(-6.5 * dt);
        curJbdAngle += (targetJbdAngle - curJbdAngle) * slew;
        if (Math.abs(targetJbdAngle - curJbdAngle) < 0.002) curJbdAngle = targetJbdAngle;
      }
      for (const jbdPivot of jbdPivots) {
        jbdPivot.rotation.x = curJbdAngle;
      }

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
      const wakeMats = new Set<THREE.Material>([wakeMat, ...(wakeAdvMat ? [wakeAdvMat] : [])]);
      const wakeGeos = new Set<THREE.BufferGeometry>([wakeGeo, wakeAdvGeo]);
      disposeObjectTree(root, wakeMats, wakeGeos);
      for (const m of wakeMats) m.dispose();
      for (const g of wakeGeos) g.dispose();
    },
  };
}
