import { Vector3 } from 'three';
import {
  clamp,
  computeBearingDeg,
  DEG2RAD,
  distPointToSegmentSq,
  GRAVITY,
  M_TO_FEET,
  moveToward,
  NM_TO_METERS,
  normalizeDeg,
  projectHeadingCoords,
  RAD2DEG,
  wrapAngleRad,
  wrapDeltaDeg,
} from './math';
import type { FlightState } from './physics';
import type { RefuelState } from './refuel';
import type { TargetEntity } from './weapons';
import {
  AIRFIELDS,
  getLocalRunwayCoords,
  getRunwayNumber,
  getTerrainHeight,
  heavyRunwayLocalToWorld,
  VLY_INTERSECTION,
  type AirfieldDef,
} from './terrain';

type TrafficKind = 'ga-prop' | 'twin-prop' | 'airliner' | 'widebody-airliner' | 'patrol-jet';
type BirdKind = 'gull' | 'hawk';

type AirportTrafficPhase =
  | 'parked'
  | 'taxi-out'
  | 'hold-short'
  | 'lineup'
  | 'takeoff-roll'
  | 'climbout'
  | 'pattern'
  | 'approach'
  | 'go-around'
  | 'flare'
  | 'rollout'
  | 'taxi-in';

type GroundVehicleKind = 'fuel-truck' | 'ops-van' | 'baggage-tug';

const BIRD_SCATTER_RADIUS_M = 175;
const BIRD_EXPLOSION_SCATTER_RADIUS_M = 450;
export const TRAFFIC_ADVISORY_RANGE_M = NM_TO_METERS;
export const TRAFFIC_ADVISORY_ALT_FT = 1200;
const TRAFFIC_FORMATION_DIST_M = 260;
const TRAFFIC_FORMATION_ALT_FT = 350;
const TRAFFIC_FORMATION_HDG_DEG = 35;
const AIRPORT_ELEV = AIRFIELDS[0].elevation;

export interface TrafficAircraftBase {
  readonly id: string;
  readonly callsign: string;
  readonly kind: TrafficKind;
  readonly position: Vector3;
  readonly velocity: Vector3;
  headingRad: number;
  pitchRad: number;
  bankRad: number;
  speedMps: number;
  readonly liveryHex: number;
  readonly accentHex: number;
  readonly hasContrail: boolean;
  strobeOn: boolean;
  beaconPulse: number;
  propAngle: number;
  contrailAcc: number;
  readonly hitRadius: number;
  readonly maxBulletHits: number;
  bulletHits: number;
  alive: boolean;
}

interface TrafficAircraft extends TrafficAircraftBase {
  phase: number;
  readonly basePhase: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly baseAlt: number;
  readonly altAmp: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly angularSpeed: number;
}

export interface AirportTrafficAircraft extends TrafficAircraftBase {
  readonly specIndex: number;
  readonly runwayId: 'VLY' | 'VLY-H';
  airportPhase: AirportTrafficPhase;
  gearDeploy: number;
  landingLightsOn: boolean;
  phaseTimerSec: number;
  routeIndex: number;
  patternIdx: number;
  holdShortEntered: boolean;
  approachCleared: boolean;
}

export interface GroundVehicle {
  readonly id: string;
  readonly kind: GroundVehicleKind;
  readonly position: Vector3;
  readonly velocity: Vector3;
  headingRad: number;
  speedMps: number;
  readonly maxSpeedMps: number;
  beaconPulse: number;
  yielding: boolean;
  readonly hitRadius: number;
  readonly route: readonly (readonly [number, number])[];
  routeIndex: number;
}

export interface BirdEntity {
  readonly index: number;
  readonly kind: BirdKind;
  readonly position: Vector3;
  readonly velocity: Vector3;
  headingRad: number;
  pitchRad: number;
  bankRad: number;
  flapPhase: number;
  readonly baseFlapFreq: number;
  flapAngleRad: number;
  readonly scale: number;
  readonly radialFrac: number;
  readonly phaseOffset: number;
  readonly altOffset: number;
  readonly scatterDirAngle: number;
  readonly soarBias: number;
}

interface BirdFlock {
  readonly kind: BirdKind;
  readonly center: Vector3;
  readonly baseX: number;
  readonly baseZ: number;
  readonly clearanceM: number;
  readonly orbitRadius: number;
  readonly orbitSpeed: number;
  readonly basePhase: number;
  phase: number;
  scatterTimer: number;
  scatterDurationSec: number;
  scatterCooldown: number;
  readonly scatterOrigin: Vector3;
  readonly birds: BirdEntity[];
}

interface TrafficProximity {
  readonly aircraft: TrafficAircraftBase;
  readonly distanceM: number;
  readonly relAltFt: number;
  readonly clockPos: number;
  readonly isFormation: boolean;
}

export type AmbientEvent =
  | {
      readonly type: 'flock-scatter';
    }
  | {
      readonly type: 'ai-touchdown';
      readonly position: Vector3;
      readonly callsign: string;
      readonly heavy: boolean;
    }
  | {
      readonly type: 'atc-chatter';
      readonly sender: string;
      readonly text: string;
      readonly urgent?: boolean;
    }
  | {
      readonly type: 'ufo-sighting';
    }
  | {
      readonly type: 'wingman-kill';
      readonly position: Vector3;
      readonly targetKind: 'drone' | 'bandit';
    };

interface UfoFlybyState {
  active: boolean;
  readonly position: Vector3;
  readonly velocity: Vector3;
  timerSec: number;
  cooldownSec: number;
}

export interface AmbientState {
  enabled: boolean;
  elapsedSec: number;
  traffic: TrafficAircraft[];
  airportTraffic: AirportTrafficAircraft[];
  groundVehicles: GroundVehicle[];
  flocks: BirdFlock[];
  nearestTraffic: TrafficProximity | null;
  ufo: UfoFlybyState;
  viperMode: 'orbit' | 'wingman' | 'engaging';
  viperRejoinSec: number;
  viperSmokeOn: boolean;
  viperTargetId: string | null;
  viperEngageTimerSec: number;
}

interface TrafficSpec {
  id: string;
  callsign: string;
  kind: TrafficKind;
  centerX: number;
  centerZ: number;
  baseAlt: number;
  altAmp: number;
  radiusX: number;
  radiusZ: number;
  angularSpeed: number;
  phase: number;
  liveryHex: number;
  accentHex: number;
  hasContrail: boolean;
}

interface FlockSpec {
  kind: BirdKind;
  baseX: number;
  baseZ: number;
  clearanceM: number;
  orbitRadius: number;
  orbitSpeed: number;
  phase: number;
  count: number;
}

const TRAFFIC_SPECS: readonly TrafficSpec[] = [
  {
    id: 'tfc-skyhawk-vly',
    callsign: 'N172V',
    kind: 'ga-prop',
    centerX: 1650,
    centerZ: -1150,
    baseAlt: 460,
    altAmp: 25,
    radiusX: 1500,
    radiusZ: 1350,
    angularSpeed: 0.032,
    phase: 0.6,
    liveryHex: 0xf8fafc,
    accentHex: 0x0284c7,
    hasContrail: false,
  },
  {
    id: 'tfc-airliner',
    callsign: 'A320',
    kind: 'airliner',
    centerX: 400,
    centerZ: -700,
    baseAlt: 1850,
    altAmp: 40,
    radiusX: 4200,
    radiusZ: 3400,
    angularSpeed: 0.044,
    phase: 3.8,
    liveryHex: 0xf8fafc,
    accentHex: 0x2563eb,
    hasContrail: true,
  },
  {
    id: 'tfc-patrol',
    callsign: 'VIPER-2',
    kind: 'patrol-jet',
    centerX: 450,
    centerZ: -1850,
    baseAlt: 860,
    altAmp: 60,
    radiusX: 2050,
    radiusZ: 1350,
    angularSpeed: -0.095,
    phase: 4.9,
    liveryHex: 0x64748b,
    accentHex: 0xf59e0b,
    hasContrail: true,
  },
  {
    id: 'tfc-janet',
    callsign: 'JANET-52',
    kind: 'airliner',
    centerX: -2400,
    centerZ: 2200,
    baseAlt: 880,
    altAmp: 45,
    radiusX: 3300,
    radiusZ: 3050,
    angularSpeed: 0.036,
    phase: 1.2,
    liveryHex: 0xf8fafc,
    accentHex: 0xdc2626,
    hasContrail: true,
  },
];

interface AirportTrafficSpec {
  readonly id: string;
  readonly callsign: string;
  readonly kind: TrafficKind;
  readonly runwayId: 'VLY' | 'VLY-H';
  readonly liveryHex: number;
  readonly accentHex: number;
  readonly hasContrail: boolean;
  readonly gearHeight: number;
  readonly taxiSpeed: number;
  readonly takeoffSpeed: number;
  readonly climbSpeed: number;
  readonly patternSpeed: number;
  readonly approachSpeed: number;
  readonly accelMps2: number;
  readonly decelMps2: number;
  readonly climbRateMps: number;
  readonly maxTurnRate: number;
  readonly patternAlt: number;
  readonly taxiOutRoute: readonly (readonly [number, number])[];
  readonly holdShortPoint: readonly [number, number];
  readonly lineupPoint: readonly [number, number];
  readonly patternWaypoints: readonly (readonly [number, number])[];
  readonly rolloutExitAlong: number;
  readonly taxiInRoute: readonly (readonly [number, number])[];
  readonly parkedPos: readonly [number, number];
  readonly parkedHeadingDeg: number;
  readonly parkedDurationSec: number;
  readonly initialPhase: AirportTrafficPhase;
  readonly initialPos: readonly [number, number, number];
  readonly initialHeadingDeg: number;
  readonly initialSpeed: number;
  readonly initialRouteIndex: number;
  readonly initialPatternIdx: number;
}

const PATTERN_36_WAYPOINTS: readonly (readonly [number, number])[] = [
  [-1150, -1450],
  [-1150, 450],
  [-1150, 2150],
  [-180, 2150],
];

const PATTERN_06_WAYPOINTS: readonly (readonly [number, number])[] = [
  heavyRunwayLocalToWorld(1950, -1450),
  heavyRunwayLocalToWorld(-700, -1450),
  heavyRunwayLocalToWorld(-3300, -1450),
  heavyRunwayLocalToWorld(-3300, -160),
];

const pacificStart = heavyRunwayLocalToWorld(-2910, 0);
const coastalStart = heavyRunwayLocalToWorld(220, 114);

const AIRPORT_TRAFFIC_SPECS: readonly AirportTrafficSpec[] = [
  {
    id: 'apt-pacific-412',
    callsign: 'PACIFIC 412',
    kind: 'widebody-airliner',
    runwayId: 'VLY-H',
    liveryHex: 0xf8fafc,
    accentHex: 0x0284c7,
    hasContrail: true,
    gearHeight: 3.6,
    taxiSpeed: 9.5,
    takeoffSpeed: 78,
    climbSpeed: 108,
    patternSpeed: 118,
    approachSpeed: 74,
    accelMps2: 5.2,
    decelMps2: 6.2,
    climbRateMps: 14,
    maxTurnRate: 0.34,
    patternAlt: 460,
    taxiOutRoute: [
      heavyRunwayLocalToWorld(195, 118),
      heavyRunwayLocalToWorld(110, 76),
      heavyRunwayLocalToWorld(-820, 76),
      heavyRunwayLocalToWorld(-820, 48),
    ],
    holdShortPoint: heavyRunwayLocalToWorld(-820, 48),
    lineupPoint: heavyRunwayLocalToWorld(-820, 0),
    patternWaypoints: PATTERN_06_WAYPOINTS,
    rolloutExitAlong: 280,
    taxiInRoute: [
      heavyRunwayLocalToWorld(280, 76),
      heavyRunwayLocalToWorld(280, 118),
      heavyRunwayLocalToWorld(195, 118),
      heavyRunwayLocalToWorld(195, 175),
    ],
    parkedPos: heavyRunwayLocalToWorld(195, 175),
    parkedHeadingDeg: 150,
    parkedDurationSec: 95,
    initialPhase: 'approach',
    initialPos: [
      pacificStart[0],
      AIRPORT_ELEV + 3.6 + 2150 * Math.tan(3 * DEG2RAD),
      pacificStart[1],
    ],
    initialHeadingDeg: 60,
    initialSpeed: 74,
    initialRouteIndex: 0,
    initialPatternIdx: 0,
  },
  {
    id: 'apt-coastal-208',
    callsign: 'COASTAL 208',
    kind: 'airliner',
    runwayId: 'VLY-H',
    liveryHex: 0xf1f5f9,
    accentHex: 0x16a34a,
    hasContrail: true,
    gearHeight: 2.7,
    taxiSpeed: 9.5,
    takeoffSpeed: 72,
    climbSpeed: 100,
    patternSpeed: 108,
    approachSpeed: 68,
    accelMps2: 5.8,
    decelMps2: 6.4,
    climbRateMps: 15,
    maxTurnRate: 0.38,
    patternAlt: 460,
    taxiOutRoute: [
      heavyRunwayLocalToWorld(260, 118),
      heavyRunwayLocalToWorld(120, 76),
      heavyRunwayLocalToWorld(-820, 76),
      heavyRunwayLocalToWorld(-820, 48),
    ],
    holdShortPoint: heavyRunwayLocalToWorld(-820, 48),
    lineupPoint: heavyRunwayLocalToWorld(-820, 0),
    patternWaypoints: PATTERN_06_WAYPOINTS,
    rolloutExitAlong: 280,
    taxiInRoute: [
      heavyRunwayLocalToWorld(280, 76),
      heavyRunwayLocalToWorld(280, 118),
      heavyRunwayLocalToWorld(260, 118),
      heavyRunwayLocalToWorld(260, 175),
    ],
    parkedPos: heavyRunwayLocalToWorld(260, 175),
    parkedHeadingDeg: 150,
    parkedDurationSec: 120,
    initialPhase: 'taxi-out',
    initialPos: [coastalStart[0], AIRPORT_ELEV + 2.7, coastalStart[1]],
    initialHeadingDeg: 240,
    initialSpeed: 9.5,
    initialRouteIndex: 1,
    initialPatternIdx: 0,
  },
  {
    id: 'apt-skyhawk-74',
    callsign: 'SKYHAWK 74',
    kind: 'ga-prop',
    runwayId: 'VLY',
    liveryHex: 0xfef9c3,
    accentHex: 0xdc2626,
    hasContrail: false,
    gearHeight: 1.35,
    taxiSpeed: 8.5,
    takeoffSpeed: 36,
    climbSpeed: 48,
    patternSpeed: 54,
    approachSpeed: 38,
    accelMps2: 4.4,
    decelMps2: 5.0,
    climbRateMps: 7.5,
    maxTurnRate: 0.56,
    patternAlt: 320,
    taxiOutRoute: [
      [75, 445],
      [42, 445],
      [42, 540],
      [28, 540],
    ],
    holdShortPoint: [28, 540],
    lineupPoint: [0, 540],
    patternWaypoints: PATTERN_36_WAYPOINTS,
    rolloutExitAlong: 20,
    taxiInRoute: [
      [42, -20],
      [42, 445],
      [95, 445],
    ],
    parkedPos: [95, 445],
    parkedHeadingDeg: 90,
    parkedDurationSec: 80,
    initialPhase: 'taxi-out',
    initialPos: [36, AIRPORT_ELEV + 1.35, 540],
    initialHeadingDeg: 270,
    initialSpeed: 8.5,
    initialRouteIndex: 3,
    initialPatternIdx: 0,
  },
  {
    id: 'apt-islander-5',
    callsign: 'ISLANDER 5',
    kind: 'twin-prop',
    runwayId: 'VLY',
    liveryHex: 0xe2e8f0,
    accentHex: 0x0f766e,
    hasContrail: false,
    gearHeight: 1.55,
    taxiSpeed: 9.0,
    takeoffSpeed: 46,
    climbSpeed: 62,
    patternSpeed: 68,
    approachSpeed: 48,
    accelMps2: 5.0,
    decelMps2: 5.5,
    climbRateMps: 10,
    maxTurnRate: 0.48,
    patternAlt: 320,
    taxiOutRoute: [
      [75, 390],
      [42, 390],
      [42, 540],
      [28, 540],
    ],
    holdShortPoint: [28, 540],
    lineupPoint: [0, 540],
    patternWaypoints: PATTERN_36_WAYPOINTS,
    rolloutExitAlong: 20,
    taxiInRoute: [
      [42, -20],
      [42, 390],
      [95, 390],
    ],
    parkedPos: [95, 390],
    parkedHeadingDeg: 90,
    parkedDurationSec: 105,
    initialPhase: 'pattern',
    initialPos: [-520, 210, 1650],
    initialHeadingDeg: 90,
    initialSpeed: 54,
    initialRouteIndex: 0,
    initialPatternIdx: 3,
  },
];

interface GroundVehicleSpec {
  readonly id: string;
  readonly kind: GroundVehicleKind;
  readonly maxSpeedMps: number;
  readonly hitRadius: number;
  readonly route: readonly (readonly [number, number])[];
  readonly initialIndex: number;
}

const GROUND_VEHICLE_SPECS: readonly GroundVehicleSpec[] = [
  {
    id: 'gnd-fuel-truck',
    kind: 'fuel-truck',
    maxSpeedMps: 7.2,
    hitRadius: 3.4,
    route: [
      [100, 145],
      [122, 145],
      [122, 445],
      [230, 445],
      [230, 130],
      [100, 130],
    ],
    initialIndex: 1,
  },
  {
    id: 'gnd-baggage-tug',
    kind: 'baggage-tug',
    maxSpeedMps: 6.4,
    hitRadius: 3.0,
    route: [
      heavyRunwayLocalToWorld(105, 126),
      heavyRunwayLocalToWorld(355, 126),
      heavyRunwayLocalToWorld(355, 142),
      heavyRunwayLocalToWorld(105, 142),
    ],
    initialIndex: 1,
  },
  {
    id: 'gnd-ops-van',
    kind: 'ops-van',
    maxSpeedMps: 8.4,
    hitRadius: 3.0,
    route: [
      [198, 445],
      [198, 120],
      [202, 75],
      [246, -135],
      heavyRunwayLocalToWorld(112, 102),
      heavyRunwayLocalToWorld(350, 102),
      heavyRunwayLocalToWorld(350, 118),
      heavyRunwayLocalToWorld(118, 118),
      [256, -125],
      [212, 75],
      [212, 445],
    ],
    initialIndex: 1,
  },
];

const FLOCK_SPECS: readonly FlockSpec[] = [
  {
    kind: 'gull',
    baseX: -360,
    baseZ: -1380,
    clearanceM: 48,
    orbitRadius: 190,
    orbitSpeed: 0.085,
    phase: 0.4,
    count: 8,
  },
  {
    kind: 'gull',
    baseX: 340,
    baseZ: 1320,
    clearanceM: 42,
    orbitRadius: 210,
    orbitSpeed: -0.078,
    phase: 2.0,
    count: 8,
  },
  {
    kind: 'hawk',
    baseX: -880,
    baseZ: -320,
    clearanceM: 95,
    orbitRadius: 240,
    orbitSpeed: 0.068,
    phase: 1.2,
    count: 8,
  },
  {
    kind: 'hawk',
    baseX: 840,
    baseZ: 260,
    clearanceM: 88,
    orbitRadius: 220,
    orbitSpeed: -0.072,
    phase: 4.3,
    count: 8,
  },
  {
    kind: 'hawk',
    baseX: 2620,
    baseZ: -1350,
    clearanceM: 92,
    orbitRadius: 210,
    orbitSpeed: 0.074,
    phase: 2.7,
    count: 8,
  },
];

function evalTrafficTrack(
  t: TrafficAircraft,
  phase: number,
  outPos: Vector3,
  outVel: Vector3,
  outAcc: Vector3,
): void {
  const w = t.angularSpeed;
  const c = Math.cos(phase);
  const s = Math.sin(phase);
  const s2 = Math.sin(phase * 2);
  const c2 = Math.cos(phase * 2);
  outPos.set(
    t.centerX + t.radiusX * c,
    t.baseAlt + t.altAmp * s2,
    t.centerZ + t.radiusZ * s,
  );
  outVel.set(
    -t.radiusX * w * s,
    t.altAmp * 2 * w * c2,
    t.radiusZ * w * c,
  );
  outAcc.set(
    -t.radiusX * w * w * c,
    -t.altAmp * 4 * w * w * s2,
    -t.radiusZ * w * w * s,
  );
}

const _tmpAcc = new Vector3();
const _tmpBirdPrev = new Vector3();

function syncBeaconAndStrobe(
  target: { strobeOn: boolean; beaconPulse: number },
  elapsedSec: number,
  strobePhase: number,
  beaconPhase: number,
): void {
  const strobeCycle = (elapsedSec + strobePhase) % 1.4;
  target.strobeOn = strobeCycle < 0.07 || (strobeCycle > 0.16 && strobeCycle < 0.23);
  target.beaconPulse = 0.5 + 0.5 * Math.sin(elapsedSec * 4.4 + beaconPhase);
}

function stepTurnToward(currentHdg: number, targetHdg: number, maxStepRad: number): number {
  return wrapAngleRad(currentHdg + clamp(wrapAngleRad(targetHdg - currentHdg), -maxStepRad, maxStepRad));
}

function advanceHorizontalPos(pos: Vector3, headingRad: number, dist: number): void {
  pos.x += Math.sin(headingRad) * dist;
  pos.z -= Math.cos(headingRad) * dist;
}

function syncTrafficKinematics(t: TrafficAircraft, elapsedSec: number): void {
  evalTrafficTrack(t, t.phase, t.position, t.velocity, _tmpAcc);
  const floorAlt = Math.max(0, getTerrainHeight(t.position.x, t.position.z)) + 85;
  if (t.position.y < floorAlt) {
    t.position.y = floorAlt;
  }

  const horizSq = t.velocity.x * t.velocity.x + t.velocity.z * t.velocity.z;
  const horizSpeed = Math.sqrt(horizSq);
  t.speedMps = t.velocity.length();
  t.headingRad = Math.atan2(t.velocity.x, -t.velocity.z);
  t.pitchRad = horizSpeed > 1 ? Math.atan2(t.velocity.y, horizSpeed) : 0;

  const latAccel = horizSq > 1 ? (t.velocity.x * _tmpAcc.z - t.velocity.z * _tmpAcc.x) / horizSpeed : 0;
  t.bankRad = clamp(Math.atan(latAccel / GRAVITY), -0.68, 0.68);

  syncBeaconAndStrobe(t, elapsedSec, t.basePhase * 0.21, t.basePhase);
}

function getRunwayById(id: 'VLY' | 'VLY-H'): AirfieldDef {
  return id === 'VLY-H' ? AIRFIELDS[2] : AIRFIELDS[0];
}

function isActiveRunwayPhase(phase: AirportTrafficPhase | null): boolean {
  return phase === 'lineup' || phase === 'takeoff-roll' || phase === 'flare' || phase === 'rollout';
}

function isAirportGroundPhase(phase: AirportTrafficPhase): boolean {
  return (
    phase === 'parked' ||
    phase === 'taxi-out' ||
    phase === 'hold-short' ||
    phase === 'lineup' ||
    phase === 'takeoff-roll' ||
    phase === 'rollout' ||
    phase === 'taxi-in'
  );
}

function isCraftOccupantOnRunway(
  x: number,
  y: number,
  z: number,
  speedMps: number,
  rw: AirfieldDef,
  extendedDistM: number,
): boolean {
  const { lateral, along } = getLocalRunwayCoords(x, z, rw);
  const onSurface = Math.abs(lateral) <= rw.width * 0.5 + 4 && Math.abs(along) <= rw.length * 0.5 + 20;
  if (onSurface && y <= rw.elevation + 25) return true;
  if (
    y <= rw.elevation + 110 &&
    Math.abs(lateral) <= rw.width * 0.5 + 12 &&
    along >= -(rw.length * 0.5 + extendedDistM) &&
    along <= rw.length * 0.5 + 250
  ) {
    return speedMps > 2 || along >= -(rw.length * 0.5 + 150);
  }
  return false;
}

function isRunwayOrIntersectionBusy(
  runwayId: 'VLY' | 'VLY-H',
  excludeId: string,
  player: FlightState,
  airportTraffic: readonly AirportTrafficAircraft[],
  forLanding: boolean,
): boolean {
  const ownRw = getRunwayById(runwayId);
  const otherId: 'VLY' | 'VLY-H' = runwayId === 'VLY' ? 'VLY-H' : 'VLY';
  const otherRw = getRunwayById(otherId);
  const approachLookM = forLanding ? 250 : 950;

  const checkOccupant = (
    x: number,
    y: number,
    z: number,
    speedMps: number,
    assignedRwy: string | null,
    activePhase: AirportTrafficPhase | null,
  ): boolean => {
    if (isCraftOccupantOnRunway(x, y, z, speedMps, ownRw, approachLookM)) {
      return true;
    }
    if (assignedRwy === runwayId && isActiveRunwayPhase(activePhase)) {
      return true;
    }
    const onOtherRw = isCraftOccupantOnRunway(x, y, z, speedMps, otherRw, 800);
    if (
      onOtherRw &&
      y <= ownRw.elevation + 110 &&
      Math.hypot(x - VLY_INTERSECTION.x, z - VLY_INTERSECTION.z) <= 240
    ) {
      return true;
    }
    // Moving or actively landing/taking off on the intersecting runway creates a crossing conflict
    if (onOtherRw && (speedMps > 5 || isActiveRunwayPhase(activePhase))) {
      return true;
    }
    return false;
  };

  if (!player.crashed && !player.pilotless) {
    const pSpd = Math.hypot(player.velocity.x, player.velocity.z);
    if (checkOccupant(player.position.x, player.position.y, player.position.z, pSpd, null, null)) {
      return true;
    }
  }

  for (const t of airportTraffic) {
    if (!t.alive || t.id === excludeId || t.airportPhase === 'parked') continue;
    if (checkOccupant(t.position.x, t.position.y, t.position.z, t.speedMps, t.runwayId, t.airportPhase)) {
      return true;
    }
  }

  return false;
}

function isCrossing36Busy(
  excludeId: string,
  player: FlightState,
  airportTraffic: readonly AirportTrafficAircraft[],
): boolean {
  const vly = AIRFIELDS[0];
  if (!player.crashed && !player.pilotless) {
    if (isCraftOccupantOnRunway(player.position.x, player.position.y, player.position.z, Math.hypot(player.velocity.x, player.velocity.z), vly, 750)) {
      return true;
    }
  }
  for (const t of airportTraffic) {
    if (!t.alive || t.id === excludeId || t.airportPhase === 'parked') continue;
    if (t.runwayId === 'VLY' && isActiveRunwayPhase(t.airportPhase)) {
      return true;
    }
    if (isCraftOccupantOnRunway(t.position.x, t.position.y, t.position.z, t.speedMps, vly, 750)) {
      return true;
    }
  }
  return false;
}

function hasForwardGroundConflict(
  x: number,
  z: number,
  headingRad: number,
  excludeId: string,
  player: FlightState,
  airportTraffic: readonly AirportTrafficAircraft[],
  groundVehicles: readonly GroundVehicle[],
  rangeM: number,
  includeGroundOnly: boolean,
  isGroundVehicle = false,
): boolean {
  const fwdX = Math.sin(headingRad);
  const fwdZ = -Math.cos(headingRad);
  const rightX = Math.cos(headingRad);
  const rightZ = Math.sin(headingRad);

  const checkPoint = (ox: number, oy: number, oz: number, maxLat = Infinity): boolean => {
    if (oy > AIRPORT_ELEV + 18) return false;
    const dx = ox - x;
    const dz = oz - z;
    const dist = Math.hypot(dx, dz);
    if (dist > rangeM || dist < 1e-3) return false;
    if (maxLat < Infinity) {
      const along = dx * fwdX + dz * fwdZ;
      const lat = Math.abs(dx * rightX + dz * rightZ);
      return along > -1 && lat <= maxLat;
    }
    const dot = (dx * fwdX + dz * fwdZ) / dist;
    return isGroundVehicle ? dot > 0.25 || (dist < 14 && dot > -0.2) : dot > 0.52;
  };

  if (!player.crashed && !player.pilotless && checkPoint(player.position.x, player.position.y, player.position.z)) {
    return true;
  }

  for (const other of airportTraffic) {
    if (!other.alive || other.id === excludeId) continue;
    if (includeGroundOnly && !isAirportGroundPhase(other.airportPhase)) continue;
    if (checkPoint(other.position.x, other.position.y, other.position.z)) return true;
  }
  for (const gv of groundVehicles) {
    if (gv.id === excludeId) continue;
    if (isGroundVehicle) {
      // Narrow lane corridor prevents opposing adjacent-lane vehicles from deadlocking
      if (!checkPoint(gv.position.x, gv.position.y, gv.position.z, 5.2)) continue;
      const otherFwdDot = fwdX * Math.sin(gv.headingRad) - fwdZ * Math.cos(gv.headingRad);
      if (otherFwdDot < -0.7 && excludeId > gv.id) continue;
      return true;
    }
    if (checkPoint(gv.position.x, gv.position.y, gv.position.z)) return true;
  }
  return false;
}

function syncAirportVelocity(t: AirportTrafficAircraft, climbRate = 0): void {
  const cosP = Math.cos(t.pitchRad);
  t.velocity.set(
    Math.sin(t.headingRad) * cosP * t.speedMps,
    climbRate !== 0 ? climbRate : Math.sin(t.pitchRad) * t.speedMps,
    -Math.cos(t.headingRad) * cosP * t.speedMps,
  );
}

function initAirportAircraft(t: AirportTrafficAircraft, spec: AirportTrafficSpec): void {
  t.position.set(spec.initialPos[0], spec.initialPos[1], spec.initialPos[2]);
  t.headingRad = spec.initialHeadingDeg * DEG2RAD;
  t.pitchRad = spec.initialPhase === 'approach' ? -3 * DEG2RAD : 0;
  t.bankRad = 0;
  t.speedMps = spec.initialSpeed;
  t.airportPhase = spec.initialPhase;
  t.gearDeploy = spec.initialPhase === 'pattern' || spec.initialPhase === 'approach' || isAirportGroundPhase(spec.initialPhase) ? 1 : 0;
  t.landingLightsOn = spec.initialPhase === 'approach' || spec.initialPhase === 'pattern' || spec.initialPhase === 'flare';
  t.phaseTimerSec = 0;
  t.routeIndex = spec.initialRouteIndex;
  t.patternIdx = spec.initialPatternIdx;
  t.holdShortEntered = false;
  t.approachCleared = false;
  t.bulletHits = 0;
  t.alive = true;
  t.strobeOn = false;
  t.beaconPulse = 0;
  t.propAngle = spec.initialSpeed * 0.2;
  t.contrailAcc = 0;
  syncAirportVelocity(t);
}

function stepAirportAircraft(
  t: AirportTrafficAircraft,
  ambient: AmbientState,
  player: FlightState,
  dt: number,
  outEvents?: AmbientEvent[],
): void {
  if (!t.alive) return;
  const spec = AIRPORT_TRAFFIC_SPECS[t.specIndex];
  const rw = getRunwayById(spec.runwayId);
  const rwyNum = getRunwayNumber(rw.headingDeg);
  const groundY = AIRPORT_ELEV + spec.gearHeight;

  syncBeaconAndStrobe(t, ambient.elapsedSec, t.specIndex * 0.31, t.specIndex * 1.3);
  if (t.kind === 'ga-prop' || t.kind === 'twin-prop') {
    const propRate = t.airportPhase === 'parked' ? 8 : t.speedMps < 15 ? 20 : 38;
    t.propAngle += propRate * dt;
  }

  t.phaseTimerSec += dt;

  if (t.airportPhase === 'parked') {
    t.speedMps = 0;
    t.pitchRad = 0;
    t.bankRad = 0;
    t.gearDeploy = 1;
    t.landingLightsOn = false;
    t.position.set(spec.parkedPos[0], groundY, spec.parkedPos[1]);
    t.headingRad = spec.parkedHeadingDeg * DEG2RAD;
    t.velocity.set(0, 0, 0);
    if (t.phaseTimerSec >= spec.parkedDurationSec) {
      t.airportPhase = 'taxi-out';
      t.phaseTimerSec = 0;
      t.routeIndex = 0;
      t.holdShortEntered = false;
    }
    return;
  }

  if (t.airportPhase === 'taxi-out' || t.airportPhase === 'taxi-in') {
    const route = t.airportPhase === 'taxi-out' ? spec.taxiOutRoute : spec.taxiInRoute;
    const wp = route[Math.min(t.routeIndex, route.length - 1)];
    const dx = wp[0] - t.position.x;
    const dz = wp[1] - t.position.z;
    const dist = Math.hypot(dx, dz);
    const desiredHdg = dist > 0.5 ? Math.atan2(dx, -dz) : t.headingRad;
    t.headingRad = stepTurnToward(t.headingRad, desiredHdg, 1.4 * dt);
    t.pitchRad = 0;
    t.bankRad = 0;
    t.gearDeploy = 1;
    t.landingLightsOn = false;

    let mustHold = hasForwardGroundConflict(
      t.position.x,
      t.position.z,
      t.headingRad,
      t.id,
      player,
      ambient.airportTraffic,
      ambient.groundVehicles,
      22,
      true,
    );

    // On Taxiway Bravo, hold short of crossing Runway 36/18 if 36/18 is busy
    if (spec.runwayId === 'VLY-H' && !mustHold) {
      const local36 = getLocalRunwayCoords(t.position.x, t.position.z, AIRFIELDS[0]);
      const movingToward36 = Math.sin(t.headingRad) * (-local36.lateral) > 0.2;
      if (Math.abs(local36.lateral) >= 30 && Math.abs(local36.lateral) <= 52 && Math.abs(local36.along) <= 220 && movingToward36) {
        if (isCrossing36Busy(t.id, player, ambient.airportTraffic)) {
          mustHold = true;
        }
      }
    }

    t.speedMps = mustHold
      ? moveToward(t.speedMps, 0, 10.0 * dt)
      : moveToward(t.speedMps, spec.taxiSpeed, 6.0 * dt);

    advanceHorizontalPos(t.position, t.headingRad, Math.min(dist, t.speedMps * dt));
    t.position.y = groundY;
    syncAirportVelocity(t);

    const arrivalDist = t.routeIndex < route.length - 1 ? 6 : 1.2;
    if (dist <= arrivalDist) {
      if (t.routeIndex < route.length - 1) {
        t.routeIndex++;
      } else {
        t.airportPhase = t.airportPhase === 'taxi-out' ? 'hold-short' : 'parked';
        t.phaseTimerSec = 0;
        t.speedMps = 0;
        t.velocity.set(0, 0, 0);
      }
    }
    return;
  }

  if (t.airportPhase === 'hold-short') {
    t.speedMps = 0;
    t.pitchRad = 0;
    t.bankRad = 0;
    t.gearDeploy = 1;
    t.landingLightsOn = false;
    t.position.set(spec.holdShortPoint[0], groundY, spec.holdShortPoint[1]);
    t.velocity.set(0, 0, 0);

    const busy = isRunwayOrIntersectionBusy(spec.runwayId, t.id, player, ambient.airportTraffic, false);
    if (busy) {
      if (!t.holdShortEntered) {
        t.holdShortEntered = true;
        outEvents?.push({
          type: 'atc-chatter',
          sender: 'VLY TWR',
          text: `${t.callsign}, hold short Runway ${rwyNum}, traffic on the active.`,
        });
      }
    } else {
      t.airportPhase = 'lineup';
      t.phaseTimerSec = 0;
      t.landingLightsOn = true;
      outEvents?.push({
        type: 'atc-chatter',
        sender: 'VLY TWR',
        text: `${t.callsign}, Runway ${rwyNum} cleared for takeoff.`,
      });
    }
    return;
  }

  if (t.airportPhase === 'lineup') {
    const local = getLocalRunwayCoords(t.position.x, t.position.z, rw);
    const rwyHeading = rw.headingDeg * DEG2RAD;
    let targetHdg: number;
    if (Math.abs(local.lateral) > 7.5) {
      const dx = spec.lineupPoint[0] - t.position.x;
      const dz = spec.lineupPoint[1] - t.position.z;
      targetHdg = Math.atan2(dx, -dz);
    } else {
      // Turn smoothly onto runway heading and converge onto centerline instead of orbiting lineupPoint.
      targetHdg = wrapAngleRad(rwyHeading - clamp(local.lateral * 0.14, -0.9, 0.9));
    }
    t.headingRad = stepTurnToward(t.headingRad, targetHdg, 1.25 * dt);
    t.speedMps = moveToward(t.speedMps, 7.5, 5.5 * dt);
    advanceHorizontalPos(t.position, t.headingRad, t.speedMps * dt);
    t.position.y = groundY;
    t.gearDeploy = 1;
    t.landingLightsOn = true;
    syncAirportVelocity(t);

    const alignedLocal = getLocalRunwayCoords(t.position.x, t.position.z, rw);
    const hdgDiff = Math.abs(wrapAngleRad(rwyHeading - t.headingRad));
    if (Math.abs(alignedLocal.lateral) <= 1.2 && hdgDiff < 0.06) {
      t.headingRad = rwyHeading;
      t.airportPhase = 'takeoff-roll';
      t.phaseTimerSec = 0;
    }
    return;
  }

  if (t.airportPhase === 'takeoff-roll') {
    const rwyHeading = rw.headingDeg * DEG2RAD;
    t.headingRad = rwyHeading;
    t.bankRad = 0;
    t.gearDeploy = 1;
    t.landingLightsOn = true;
    t.speedMps = moveToward(t.speedMps, spec.takeoffSpeed + 5, spec.accelMps2 * dt);
    const rotFrac = clamp((t.speedMps - spec.takeoffSpeed * 0.78) / (spec.takeoffSpeed * 0.22), 0, 1);
    t.pitchRad = rotFrac * 0.14;
    advanceHorizontalPos(t.position, rwyHeading, t.speedMps * dt);
    t.position.y = groundY;
    syncAirportVelocity(t);

    if (t.speedMps >= spec.takeoffSpeed) {
      t.airportPhase = 'climbout';
      t.phaseTimerSec = 0;
    }
    return;
  }

  if (t.airportPhase === 'climbout') {
    const rwyHeading = rw.headingDeg * DEG2RAD;
    t.headingRad = rwyHeading;
    t.bankRad = 0;
    t.speedMps = moveToward(t.speedMps, spec.climbSpeed, spec.accelMps2 * 0.65 * dt);
    t.pitchRad = moveToward(t.pitchRad, 0.16, 0.25 * dt);
    t.gearDeploy = moveToward(t.gearDeploy, 0, 0.45 * dt);
    t.landingLightsOn = t.position.y < AIRPORT_ELEV + 250;

    advanceHorizontalPos(t.position, rwyHeading, t.speedMps * dt);
    t.position.y += spec.climbRateMps * dt;
    syncAirportVelocity(t, spec.climbRateMps);

    const local = getLocalRunwayCoords(t.position.x, t.position.z, rw);
    if (local.along >= rw.length * 0.5 + 420 && t.position.y >= AIRPORT_ELEV + 135) {
      t.airportPhase = 'pattern';
      t.phaseTimerSec = 0;
      t.patternIdx = 0;
    }
    return;
  }

  if (t.airportPhase === 'pattern') {
    const wp = spec.patternWaypoints[Math.min(t.patternIdx, spec.patternWaypoints.length - 1)];
    const dx = wp[0] - t.position.x;
    const dz = wp[1] - t.position.z;
    const dist = Math.hypot(dx, dz);
    const desiredHdg = dist > 1 ? Math.atan2(dx, -dz) : t.headingRad;
    const turnErr = wrapAngleRad(desiredHdg - t.headingRad);
    const turnRate = clamp(turnErr * 1.4, -spec.maxTurnRate, spec.maxTurnRate);
    t.headingRad = wrapAngleRad(t.headingRad + turnRate * dt);
    t.bankRad = clamp((turnRate * t.speedMps) / GRAVITY, -0.52, 0.52);

    const isFinalLeg = t.patternIdx >= spec.patternWaypoints.length - 1;
    const targetSpeed = isFinalLeg ? spec.approachSpeed * 1.12 : spec.patternSpeed;
    t.speedMps = moveToward(t.speedMps, targetSpeed, 6.5 * dt);

    const groundFloor = Math.max(0, getTerrainHeight(t.position.x, t.position.z)) + 95;
    const targetAlt = Math.max(
      groundFloor,
      isFinalLeg ? AIRPORT_ELEV + spec.gearHeight + 95 : spec.patternAlt,
    );
    const altErr = targetAlt - t.position.y;
    const climbRate = clamp(altErr * 0.45, -8.5, spec.climbRateMps);
    advanceHorizontalPos(t.position, t.headingRad, t.speedMps * dt);
    t.position.y = Math.max(groundFloor - 20, t.position.y + climbRate * dt);
    t.pitchRad = clamp(Math.atan2(climbRate, Math.max(10, t.speedMps)), -0.2, 0.2);

    t.gearDeploy = moveToward(t.gearDeploy, isFinalLeg ? 1 : 0, 0.45 * dt);
    t.landingLightsOn = isFinalLeg || t.position.y < AIRPORT_ELEV + 250;
    syncAirportVelocity(t, climbRate);

    if (dist <= 165) {
      if (t.patternIdx < spec.patternWaypoints.length - 1) {
        t.patternIdx++;
      } else {
        t.airportPhase = 'approach';
        t.phaseTimerSec = 0;
        t.approachCleared = false;
      }
    }
    return;
  }

  if (t.airportPhase === 'go-around') {
    const rwyHeading = rw.headingDeg * DEG2RAD;
    t.headingRad = stepTurnToward(t.headingRad, rwyHeading, spec.maxTurnRate * dt);
    t.bankRad = moveToward(t.bankRad, 0, 1.2 * dt);
    t.speedMps = moveToward(t.speedMps, spec.climbSpeed, spec.accelMps2 * 0.85 * dt);
    t.pitchRad = moveToward(t.pitchRad, 0.16, 0.35 * dt);
    t.gearDeploy = moveToward(t.gearDeploy, 0, 0.55 * dt);
    t.landingLightsOn = t.position.y < AIRPORT_ELEV + 250;

    advanceHorizontalPos(t.position, t.headingRad, t.speedMps * dt);
    t.position.y += spec.climbRateMps * dt;
    syncAirportVelocity(t, spec.climbRateMps);

    const local = getLocalRunwayCoords(t.position.x, t.position.z, rw);
    if (t.phaseTimerSec >= 7 && t.position.y >= AIRPORT_ELEV + 155 && local.along >= rw.length * 0.5 + 250) {
      t.airportPhase = 'pattern';
      t.phaseTimerSec = 0;
      t.patternIdx = 0;
    }
    return;
  }

  if (t.airportPhase === 'approach') {
    const local = getLocalRunwayCoords(t.position.x, t.position.z, rw);
    const aimAlong = -(rw.length * 0.5 - 140);
    const distToAim = aimAlong - local.along;
    const distToThreshold = -(rw.length * 0.5) - local.along;

    if (distToThreshold <= 950 && distToThreshold >= 180) {
      if (isRunwayOrIntersectionBusy(spec.runwayId, t.id, player, ambient.airportTraffic, true)) {
        t.airportPhase = 'go-around';
        t.phaseTimerSec = 0;
        outEvents?.push({
          type: 'atc-chatter',
          sender: 'VLY TWR',
          text: `${t.callsign}, go around! Runway ${rwyNum} occupied!`,
          urgent: true,
        });
        return;
      }
      if (!t.approachCleared) {
        t.approachCleared = true;
        outEvents?.push({
          type: 'atc-chatter',
          sender: 'VLY TWR',
          text: `${t.callsign}, Runway ${rwyNum} cleared to land.`,
        });
      }
    }

    const lookAlong = clamp(local.along + Math.min(480, Math.max(140, distToAim * 0.5)), -4000, aimAlong + 200);
    const rwyH = rw.headingDeg * DEG2RAD;
    const aimX = rw.cx + lookAlong * Math.sin(rwyH);
    const aimZ = rw.cz - lookAlong * Math.cos(rwyH);
    const desiredHdg = Math.atan2(aimX - t.position.x, -(aimZ - t.position.z));
    const turnErr = wrapAngleRad(desiredHdg - t.headingRad);
    const turnRate = clamp(turnErr * 1.6, -spec.maxTurnRate, spec.maxTurnRate);
    t.headingRad = wrapAngleRad(t.headingRad + turnRate * dt);
    t.bankRad = clamp((turnRate * t.speedMps) / GRAVITY, -0.35, 0.35);

    t.speedMps = moveToward(t.speedMps, spec.approachSpeed, 5.0 * dt);
    t.gearDeploy = moveToward(t.gearDeploy, 1, 0.6 * dt);
    t.landingLightsOn = true;

    const targetY = groundY + Math.max(0, distToAim) * Math.tan(3 * DEG2RAD);
    const sinkRate = clamp((targetY - t.position.y) * 1.4, -7.5, 2.5);
    advanceHorizontalPos(t.position, t.headingRad, t.speedMps * dt);
    t.position.y = Math.max(groundY, t.position.y + sinkRate * dt);
    t.pitchRad = clamp(Math.atan2(sinkRate, Math.max(10, t.speedMps)), -0.12, 0.08);
    syncAirportVelocity(t, sinkRate);

    if (distToAim <= 140 || t.position.y <= groundY + 0.5) {
      t.airportPhase = 'flare';
      t.phaseTimerSec = 0;
    }
    return;
  }

  if (t.airportPhase === 'flare') {
    const rwyH = rw.headingDeg * DEG2RAD;
    t.headingRad = stepTurnToward(t.headingRad, rwyH, 0.8 * dt);
    t.bankRad = moveToward(t.bankRad, 0, 1.5 * dt);
    t.pitchRad = moveToward(t.pitchRad, 0.055, 0.25 * dt);
    t.speedMps = moveToward(t.speedMps, spec.approachSpeed * 0.86, 4.0 * dt);
    t.gearDeploy = 1;
    t.landingLightsOn = true;

    const descentRate = -1.6;
    advanceHorizontalPos(t.position, t.headingRad, t.speedMps * dt);
    t.position.y = Math.max(groundY, t.position.y + descentRate * dt);
    syncAirportVelocity(t, descentRate);

    const local = getLocalRunwayCoords(t.position.x, t.position.z, rw);
    if (t.position.y <= groundY + 0.05 || local.along >= -(rw.length * 0.5 - 260)) {
      t.position.y = groundY;
      t.pitchRad = 0;
      t.bankRad = 0;
      t.airportPhase = 'rollout';
      t.phaseTimerSec = 0;
      syncAirportVelocity(t);
      outEvents?.push({
        type: 'ai-touchdown',
        position: t.position.clone(),
        callsign: t.callsign,
        heavy: t.kind === 'widebody-airliner' || t.kind === 'airliner',
      });
      outEvents?.push({
        type: 'atc-chatter',
        sender: 'VLY TWR',
        text: `${t.callsign}, exit next taxiway, contact Ground.`,
      });
    }
    return;
  }

  // 'rollout'
  const rwyH = rw.headingDeg * DEG2RAD;
  const local = getLocalRunwayCoords(t.position.x, t.position.z, rw);
  const remRolloutM = Math.max(0, spec.rolloutExitAlong - local.along);
  const rolloutTargetSpd = remRolloutM > 140 ? Math.max(spec.taxiSpeed * 2.2, 22) : spec.taxiSpeed;
  const rolloutDecel = remRolloutM > 140 ? spec.decelMps2 * 0.55 : spec.decelMps2;
  t.headingRad = rwyH;
  t.pitchRad = 0;
  t.bankRad = 0;
  t.gearDeploy = 1;
  t.landingLightsOn = true;
  t.speedMps = moveToward(t.speedMps, rolloutTargetSpd, rolloutDecel * dt);
  advanceHorizontalPos(t.position, rwyH, t.speedMps * dt);
  t.position.y = groundY;
  syncAirportVelocity(t);

  const nextLocal = getLocalRunwayCoords(t.position.x, t.position.z, rw);
  if (nextLocal.along >= spec.rolloutExitAlong && t.speedMps <= spec.taxiSpeed + 2.5) {
    t.airportPhase = 'taxi-in';
    t.phaseTimerSec = 0;
    t.routeIndex = 0;
    t.landingLightsOn = false;
  }
}

function initGroundVehicle(v: GroundVehicle, spec: GroundVehicleSpec): void {
  const startPt = spec.route[0];
  const nextPt = spec.route[spec.initialIndex % spec.route.length];
  v.position.set(startPt[0], AIRPORT_ELEV, startPt[1]);
  v.headingRad = Math.atan2(nextPt[0] - startPt[0], -(nextPt[1] - startPt[1]));
  v.speedMps = spec.maxSpeedMps;
  v.routeIndex = spec.initialIndex % spec.route.length;
  v.yielding = false;
  v.beaconPulse = 0;
  v.velocity.set(
    Math.sin(v.headingRad) * v.speedMps,
    0,
    -Math.cos(v.headingRad) * v.speedMps,
  );
}

function stepGroundVehicle(
  v: GroundVehicle,
  ambient: AmbientState,
  player: FlightState,
  dt: number,
): void {
  v.beaconPulse = 0.5 + 0.5 * Math.sin(ambient.elapsedSec * 5.2 + v.hitRadius);

  const wp = v.route[v.routeIndex];
  const dx = wp[0] - v.position.x;
  const dz = wp[1] - v.position.z;
  const dist = Math.hypot(dx, dz);
  const targetHdg = dist > 0.2 ? Math.atan2(dx, -dz) : v.headingRad;
  v.headingRad = stepTurnToward(v.headingRad, targetHdg, 2.4 * dt);

  v.yielding = hasForwardGroundConflict(
    v.position.x,
    v.position.z,
    v.headingRad,
    v.id,
    player,
    ambient.airportTraffic,
    ambient.groundVehicles,
    28,
    false,
    true,
  );
  const desiredSpeed = v.yielding ? 0 : v.maxSpeedMps;
  v.speedMps = moveToward(v.speedMps, desiredSpeed, (v.yielding ? 14 : 6) * dt);

  advanceHorizontalPos(v.position, v.headingRad, Math.min(dist, v.speedMps * dt));
  v.position.y = AIRPORT_ELEV;
  v.velocity.set(
    Math.sin(v.headingRad) * v.speedMps,
    0,
    -Math.cos(v.headingRad) * v.speedMps,
  );

  if (dist <= 2.2) {
    v.routeIndex = (v.routeIndex + 1) % v.route.length;
  }
}

function syncFlockCenter(flock: BirdFlock): void {
  const cx = flock.baseX + flock.orbitRadius * Math.cos(flock.phase);
  const cz = flock.baseZ + flock.orbitRadius * 0.78 * Math.sin(flock.phase);
  const groundY = Math.max(0, getTerrainHeight(cx, cz));
  const cy = groundY + flock.clearanceM + 10 * Math.sin(flock.phase * 2);
  flock.center.set(cx, cy, cz);
}

function syncBirdKinematics(flock: BirdFlock, b: BirdEntity, dt: number, elapsedSec: number): void {
  _tmpBirdPrev.copy(b.position);

  const wobble = elapsedSec * (b.kind === 'gull' ? 1.15 : 0.75) + b.phaseOffset;
  const radiusScale = 14 + b.radialFrac * 24;
  let ox = Math.cos(wobble) * radiusScale;
  let oz = Math.sin(wobble * 1.15) * radiusScale;
  let oy = b.altOffset + Math.sin(wobble * 1.6) * 3.5;

  const scared = flock.scatterTimer > 0;
  if (scared) {
    const scatterFrac = clamp(flock.scatterTimer / Math.max(2.6, flock.scatterDurationSec), 0, 1);
    const burst = Math.sin(scatterFrac * Math.PI) * 48;
    const dx = flock.center.x - flock.scatterOrigin.x;
    const dz = flock.center.z - flock.scatterOrigin.z;
    const awayBase = Math.hypot(dx, dz) > 0.5 ? Math.atan2(dz, dx) : b.scatterDirAngle;
    const spreadAng = awayBase + (b.index - 3.5) * 0.42;
    ox += Math.cos(spreadAng) * burst;
    oz += Math.sin(spreadAng) * burst;
    oy += Math.sin(scatterFrac * Math.PI) * (10 + b.index * 1.8);
  }

  const targetX = flock.center.x + ox;
  const targetZ = flock.center.z + oz;
  const floorY = Math.max(0, getTerrainHeight(targetX, targetZ)) + 14;
  const targetY = Math.max(floorY, flock.center.y + oy);

  if (dt > 0) {
    const followAlpha = 1 - Math.exp(-(scared ? 7.5 : 3.8) * dt);
    b.position.x += (targetX - b.position.x) * followAlpha;
    b.position.y += (targetY - b.position.y) * followAlpha;
    b.position.z += (targetZ - b.position.z) * followAlpha;
    b.velocity.set(
      (b.position.x - _tmpBirdPrev.x) / dt,
      (b.position.y - _tmpBirdPrev.y) / dt,
      (b.position.z - _tmpBirdPrev.z) / dt,
    );
  } else {
    b.position.set(targetX, targetY, targetZ);
    b.velocity.set(0, 0, -10);
  }

  const horizSpeed = Math.hypot(b.velocity.x, b.velocity.z);
  if (horizSpeed > 0.4) {
    b.headingRad = Math.atan2(b.velocity.x, -b.velocity.z);
    b.pitchRad = clamp(Math.atan2(b.velocity.y, horizSpeed), -0.55, 0.55);
  }

  const orbitSign = flock.orbitSpeed >= 0 ? 1 : -1;
  b.bankRad = clamp(
    orbitSign * 0.26 + Math.cos(wobble) * 0.16 + (scared ? Math.sin(elapsedSec * 9 + b.index) * 0.35 : 0),
    -0.75,
    0.75,
  );

  const flapRate = scared ? b.baseFlapFreq * 1.85 : b.baseFlapFreq;
  b.flapPhase += flapRate * Math.PI * 2 * Math.max(0, dt);
  const soarCycle = Math.sin(elapsedSec * 0.85 + b.soarBias);
  const flapAmp = scared ? 0.68 : soarCycle > 0.15 ? 0.08 : 0.48;
  const glideDihedral = soarCycle > 0.15 && !scared ? 0.14 : 0.05;
  b.flapAngleRad = glideDihedral + Math.sin(b.flapPhase) * flapAmp;
}

const TRAFFIC_COMBAT_SPECS: Record<TrafficKind, { hitRadius: number; maxBulletHits: number }> = {
  'ga-prop': { hitRadius: 11, maxBulletHits: 3 },
  'twin-prop': { hitRadius: 13, maxBulletHits: 4 },
  'patrol-jet': { hitRadius: 13, maxBulletHits: 4 },
  airliner: { hitRadius: 20, maxBulletHits: 6 },
  'widebody-airliner': { hitRadius: 26, maxBulletHits: 8 },
};

export function createAmbientState(): AmbientState {
  const traffic: TrafficAircraft[] = TRAFFIC_SPECS.map((spec) => {
    const combat = TRAFFIC_COMBAT_SPECS[spec.kind];
    const t: TrafficAircraft = {
      ...spec,
      position: new Vector3(),
      velocity: new Vector3(),
      headingRad: 0,
      pitchRad: 0,
      bankRad: 0,
      speedMps: 0,
      basePhase: spec.phase,
      strobeOn: false,
      beaconPulse: 0,
      propAngle: spec.phase,
      contrailAcc: 0,
      hitRadius: combat.hitRadius,
      maxBulletHits: combat.maxBulletHits,
      bulletHits: 0,
      alive: true,
    };
    syncTrafficKinematics(t, 0);
    return t;
  });

  const airportTraffic: AirportTrafficAircraft[] = AIRPORT_TRAFFIC_SPECS.map((spec, idx) => {
    const combat = TRAFFIC_COMBAT_SPECS[spec.kind];
    const apt: AirportTrafficAircraft = {
      id: spec.id,
      callsign: spec.callsign,
      kind: spec.kind,
      runwayId: spec.runwayId,
      specIndex: idx,
      position: new Vector3(),
      velocity: new Vector3(),
      headingRad: 0,
      pitchRad: 0,
      bankRad: 0,
      speedMps: 0,
      liveryHex: spec.liveryHex,
      accentHex: spec.accentHex,
      hasContrail: spec.hasContrail,
      strobeOn: false,
      beaconPulse: 0,
      propAngle: 0,
      contrailAcc: 0,
      hitRadius: combat.hitRadius,
      maxBulletHits: combat.maxBulletHits,
      bulletHits: 0,
      alive: true,
      airportPhase: spec.initialPhase,
      gearDeploy: 1,
      landingLightsOn: false,
      phaseTimerSec: 0,
      routeIndex: spec.initialRouteIndex,
      patternIdx: spec.initialPatternIdx,
      holdShortEntered: false,
      approachCleared: false,
    };
    initAirportAircraft(apt, spec);
    return apt;
  });

  const groundVehicles: GroundVehicle[] = GROUND_VEHICLE_SPECS.map((spec) => {
    const gv: GroundVehicle = {
      id: spec.id,
      kind: spec.kind,
      position: new Vector3(),
      velocity: new Vector3(),
      headingRad: 0,
      speedMps: spec.maxSpeedMps,
      maxSpeedMps: spec.maxSpeedMps,
      beaconPulse: 0,
      yielding: false,
      hitRadius: spec.hitRadius,
      route: spec.route,
      routeIndex: spec.initialIndex,
    };
    initGroundVehicle(gv, spec);
    return gv;
  });

  const flocks: BirdFlock[] = FLOCK_SPECS.map(({ count, ...rest }) => {
    const flock: BirdFlock = {
      ...rest,
      center: new Vector3(),
      basePhase: rest.phase,
      scatterTimer: 0,
      scatterDurationSec: 2.6,
      scatterCooldown: 0,
      scatterOrigin: new Vector3(),
      birds: [],
    };
    syncFlockCenter(flock);
    for (let i = 0; i < count; i++) {
      const bird: BirdEntity = {
        index: i,
        kind: rest.kind,
        position: new Vector3(),
        velocity: new Vector3(),
        headingRad: 0,
        pitchRad: 0,
        bankRad: 0,
        flapPhase: i * 0.85 + rest.phase,
        baseFlapFreq: rest.kind === 'gull' ? 3.2 + (i % 3) * 0.35 : 2.3 + (i % 3) * 0.25,
        flapAngleRad: 0,
        scale: rest.kind === 'gull' ? 0.95 + (i % 3) * 0.1 : 1.18 + (i % 3) * 0.12,
        radialFrac: 0.25 + ((i * 37) % 10) / 13,
        phaseOffset: (i / count) * Math.PI * 2 + rest.phase,
        altOffset: ((i % 4) - 1.5) * 3.2,
        scatterDirAngle: (i / count) * Math.PI * 2,
        soarBias: i * 1.1 + rest.phase,
      };
      syncBirdKinematics(flock, bird, 0, 0);
      flock.birds.push(bird);
    }
    return flock;
  });

  return {
    enabled: true,
    elapsedSec: 0,
    traffic,
    airportTraffic,
    groundVehicles,
    flocks,
    nearestTraffic: null,
    ufo: {
      active: false,
      position: new Vector3(),
      velocity: new Vector3(),
      timerSec: 0,
      cooldownSec: 0,
    },
    viperMode: 'orbit',
    viperRejoinSec: 0,
    viperSmokeOn: false,
    viperTargetId: null,
    viperEngageTimerSec: 0,
  };
}

export function resetAmbient(ambient: AmbientState): void {
  ambient.elapsedSec = 0;
  ambient.nearestTraffic = null;
  ambient.ufo.active = false;
  ambient.ufo.timerSec = 0;
  ambient.ufo.cooldownSec = 0;
  ambient.viperMode = 'orbit';
  ambient.viperRejoinSec = 0;
  ambient.viperSmokeOn = false;
  ambient.viperTargetId = null;
  ambient.viperEngageTimerSec = 0;

  for (const t of ambient.traffic) {
    t.phase = t.basePhase;
    t.contrailAcc = 0;
    t.bulletHits = 0;
    t.alive = true;
    syncTrafficKinematics(t, 0);
  }
  for (const apt of ambient.airportTraffic) {
    initAirportAircraft(apt, AIRPORT_TRAFFIC_SPECS[apt.specIndex]);
  }
  for (let i = 0; i < ambient.groundVehicles.length; i++) {
    initGroundVehicle(ambient.groundVehicles[i], GROUND_VEHICLE_SPECS[i]);
  }
  for (const flock of ambient.flocks) {
    flock.phase = flock.basePhase;
    flock.scatterTimer = 0;
    flock.scatterDurationSec = 2.6;
    flock.scatterCooldown = 0;
    syncFlockCenter(flock);
    for (const bird of flock.birds) {
      syncBirdKinematics(flock, bird, 0, 0);
    }
  }
}

/** Tests world segment (a -> b) against alive AI aircraft and ground service vehicles. */
export function getAmbientTrafficCollision(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  ambient: AmbientState,
  playerRadiusM = 2.4,
): { readonly reason: string; readonly hitY: number } | null {
  if (!ambient.enabled) return null;

  let bestDistSq = Infinity;
  let bestReason: string | null = null;
  let bestY = ay;

  const checkBody = (px: number, py: number, pz: number, rSum: number, reason: string): void => {
    const dSq = distPointToSegmentSq(px, py, pz, ax, ay, az, bx, by, bz);
    if (dSq <= rSum * rSum && dSq < bestDistSq) {
      bestDistSq = dSq;
      bestReason = reason;
      bestY = Math.max(ay, py);
    }
  };

  for (const t of ambient.traffic) {
    if (!t.alive) continue;
    checkBody(t.position.x, t.position.y, t.position.z, t.hitRadius * 0.6 + playerRadiusM, `MIDAIR COLLISION WITH ${t.callsign}`);
  }

  for (const t of ambient.airportTraffic) {
    if (!t.alive) continue;
    const onGnd = isAirportGroundPhase(t.airportPhase);
    const reason = onGnd
      ? `COLLIDED WITH ${t.callsign} ON GROUND`
      : `MIDAIR COLLISION WITH ${t.callsign}`;
    checkBody(t.position.x, t.position.y, t.position.z, t.hitRadius * 0.6 + playerRadiusM, reason);
  }

  for (const v of ambient.groundVehicles) {
    checkBody(v.position.x, v.position.y + 1.4, v.position.z, v.hitRadius + playerRadiusM, 'COLLIDED WITH SERVICE VEHICLE');
  }

  return bestReason ? { reason: bestReason, hitY: bestY } : null;
}

function computeClockPosition(acHeadingDeg: number, bearingDeg: number): number {
  const rel = normalizeDeg(bearingDeg - acHeadingDeg);
  const clock = Math.round(rel / 30) % 12;
  return clock === 0 ? 12 : clock;
}

export function isInFormationWith(state: FlightState, traffic: TrafficAircraftBase): boolean {
  if (state.onGround || state.crashed || !traffic.alive) return false;
  const distanceM = traffic.position.distanceTo(state.position);
  if (distanceM > TRAFFIC_FORMATION_DIST_M) return false;
  const relAltFt = (traffic.position.y - state.position.y) * M_TO_FEET;
  if (Math.abs(relAltFt) > TRAFFIC_FORMATION_ALT_FT) return false;
  const hdgDiff = Math.abs(wrapDeltaDeg(normalizeDeg(traffic.headingRad * RAD2DEG), state.headingDeg));
  return hdgDiff <= TRAFFIC_FORMATION_HDG_DEG;
}

export function triggerUfoFlyby(
  ambient: AmbientState,
  state: FlightState,
  verticalFromMonolith = false,
  verticalOrigin?: { readonly x: number; readonly y: number; readonly z: number },
): void {
  const ufo = ambient.ufo;
  if (verticalFromMonolith) {
    ufo.active = true;
    ufo.timerSec = 3.2;
    ufo.cooldownSec = 120;
    if (verticalOrigin) {
      ufo.position.set(verticalOrigin.x, verticalOrigin.y, verticalOrigin.z);
    } else {
      ufo.position.set(state.position.x + 15, state.position.y + 45, state.position.z - 15);
    }
    ufo.velocity.set(220, 720, -180);
    return;
  }
  const hdg = state.headingDeg * DEG2RAD;
  const fwdX = Math.sin(hdg);
  const fwdZ = -Math.cos(hdg);
  const rightX = Math.cos(hdg);
  const rightZ = Math.sin(hdg);
  ufo.active = true;
  ufo.timerSec = 2.6;
  ufo.cooldownSec = 120;
  ufo.position.set(
    state.position.x + fwdX * 1200 + rightX * 1550,
    Math.max(120, state.position.y + 85),
    state.position.z + fwdZ * 1200 + rightZ * 1550,
  );
  ufo.velocity.set(-rightX * 1350 - fwdX * 180, 35, -rightZ * 1350 - fwdZ * 180);
}

const _viperGoal = new Vector3();
const _viperDelta = new Vector3();

export function commandViperWingman(
  ambient: AmbientState,
  state: FlightState,
  targets?: readonly TargetEntity[],
  outEvents?: AmbientEvent[],
): boolean {
  if (!ambient.enabled) return false;
  const viper = ambient.traffic.find((t) => t.callsign === 'VIPER-2' && t.alive);
  if (!viper) return false;

  if (ambient.viperMode === 'wingman') {
    let bestBandit: TargetEntity | null = null;
    let bestDistSq = 2500 * 2500;
    if (targets) {
      for (const t of targets) {
        if (!t.alive || (t.kind !== 'drone' && t.kind !== 'bandit')) continue;
        const dSq = t.position.distanceToSquared(state.position);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestBandit = t;
        }
      }
    }
    if (bestBandit) {
      ambient.viperMode = 'engaging';
      ambient.viperTargetId = bestBandit.id;
      ambient.viperEngageTimerSec = 10;
      ambient.viperSmokeOn = false;
      outEvents?.push({ type: 'atc-chatter', sender: 'VIPER-2', text: `Engaging ${bestBandit.kind.toUpperCase()} — Fox-2!`, urgent: true });
      return true;
    }
    ambient.viperMode = 'orbit';
    ambient.viperSmokeOn = false;
    ambient.viperRejoinSec = 0;
    outEvents?.push({ type: 'atc-chatter', sender: 'VIPER-2', text: 'Roger, breaking off wing back to CAP orbit.' });
    return true;
  }

  if (ambient.viperMode === 'engaging') {
    ambient.viperMode = 'wingman';
    ambient.viperTargetId = null;
    outEvents?.push({ type: 'atc-chatter', sender: 'VIPER-2', text: 'Aborting intercept — rejoining on your wing.' });
    return true;
  }

  if (!state.onGround && !state.crashed && !state.pilotless) {
    ambient.viperMode = 'wingman';
    ambient.viperRejoinSec = 0;
    outEvents?.push({ type: 'atc-chatter', sender: 'VIPER-2', text: 'Copy lead — sliding in on your right wing!', urgent: true });
    return true;
  }
  return false;
}

export interface WakeTurbulenceSample {
  intensity: number;
  rollTorque: number;
  senderCallsign: string | null;
}

const _wakeProjScratch = { along: 0, lateral: 0 };

function evalWakeEmitter(
  playerPos: Vector3,
  pos: Vector3,
  hdgRad: number,
  callsign: string,
  minAftM: number,
  out: WakeTurbulenceSample,
): void {
  projectHeadingCoords(playerPos.x, playerPos.z, pos.x, pos.z, Math.sin(hdgRad), Math.cos(hdgRad), _wakeProjScratch);
  const aftAlong = -_wakeProjScratch.along;
  if (aftAlong < minAftM || aftAlong > 450) return;
  const lat = _wakeProjScratch.lateral;
  if (Math.abs(lat) > 28) return;
  const dy = playerPos.y - pos.y;
  if (dy < -18 || dy > 8) return;
  const alongFrac = (aftAlong - minAftM) / (450 - minAftM);
  const latFrac = 1 - Math.abs(lat) / 28;
  const intensity = (1 - alongFrac * 0.72) * latFrac;
  if (intensity > out.intensity) {
    out.intensity = intensity;
    out.rollTorque = (lat >= 0 ? 1 : -1) * intensity * 1.45;
    out.senderCallsign = callsign;
  }
}

export function sampleWakeTurbulence(
  ambient: AmbientState | undefined,
  refuel: RefuelState | undefined,
  playerPos: Vector3,
  out?: WakeTurbulenceSample,
): WakeTurbulenceSample {
  const res = out ?? { intensity: 0, rollTorque: 0, senderCallsign: null };
  res.intensity = 0;
  res.rollTorque = 0;
  res.senderCallsign = null;

  if (ambient?.enabled) {
    for (const apt of ambient.airportTraffic) {
      if (!apt.alive || (apt.kind !== 'airliner' && apt.kind !== 'widebody-airliner')) continue;
      if (isAirportGroundPhase(apt.airportPhase)) continue;
      evalWakeEmitter(playerPos, apt.position, apt.headingRad, apt.callsign, 45, res);
    }
  }
  if (refuel?.tanker) {
    evalWakeEmitter(playerPos, refuel.tanker.position, refuel.tanker.headingRad, 'TEXACO-1', 58, res);
  }
  return res;
}

const _nearestSlotCache = new WeakMap<
  AmbientState,
  { aircraft: TrafficAircraftBase; distanceM: number; relAltFt: number; clockPos: number; isFormation: boolean }
>();

function testCloserTraffic(t: TrafficAircraftBase, playerPos: Vector3, bestDistSq: number): number {
  if (Math.abs((t.position.y - playerPos.y) * M_TO_FEET) > TRAFFIC_ADVISORY_ALT_FT) return -1;
  const dSq = t.position.distanceToSquared(playerPos);
  return dSq < bestDistSq ? dSq : -1;
}

export function stepAmbient(
  ambient: AmbientState,
  state: FlightState,
  dt: number,
  outEvents?: AmbientEvent[],
  shockwavePos?: Vector3 | null,
  smokeEnabled = false,
  targets?: readonly TargetEntity[],
): void {
  if (!ambient.enabled) {
    ambient.nearestTraffic = null;
    ambient.viperSmokeOn = false;
    return;
  }
  if (!Number.isFinite(dt) || dt <= 0) {
    return;
  }

  ambient.elapsedSec += dt;

  let bestTraffic: TrafficAircraftBase | null = null;
  let bestDistSq = Infinity;

  for (const t of ambient.traffic) {
    if (!t.alive) {
      if (t.callsign === 'VIPER-2') {
        ambient.viperMode = 'orbit';
        ambient.viperSmokeOn = false;
        ambient.viperTargetId = null;
        ambient.viperRejoinSec = 0;
      }
      continue;
    }
    t.phase += t.angularSpeed * dt;
    t.propAngle += (t.kind === 'twin-prop' ? 42 : 34) * dt;

    if (t.callsign === 'VIPER-2' && ambient.viperMode !== 'orbit') {
      if (state.onGround || state.crashed || state.pilotless || (ambient.viperMode === 'wingman' && Math.abs(state.rollDeg) > 85)) {
        ambient.viperMode = 'orbit';
        ambient.viperSmokeOn = false;
        ambient.viperTargetId = null;
        outEvents?.push({ type: 'atc-chatter', sender: 'VIPER-2', text: 'Lead maneuvering hard — breaking back to patrol orbit!' });
        syncTrafficKinematics(t, ambient.elapsedSec);
      } else if (ambient.viperMode === 'engaging') {
        ambient.viperEngageTimerSec -= dt;
        const tgt = targets?.find((tgtItem) => tgtItem.id === ambient.viperTargetId && tgtItem.alive);
        if (!tgt || ambient.viperEngageTimerSec <= 0) {
          ambient.viperMode = 'wingman';
          ambient.viperTargetId = null;
          outEvents?.push({ type: 'atc-chatter', sender: 'VIPER-2', text: 'Rejoining your right wing.' });
        } else {
          _viperDelta.copy(tgt.position).sub(t.position);
          const dist = _viperDelta.length();
          if (dist <= 135) {
            tgt.alive = false;
            tgt.hp = 0;
            tgt.bulletHits = 0;
            tgt.respawnTimer = tgt.kind === 'bandit' ? 12 : 10;
            ambient.viperMode = 'wingman';
            ambient.viperTargetId = null;
            if (tgt.kind === 'drone' || tgt.kind === 'bandit') {
              outEvents?.push({ type: 'wingman-kill', position: tgt.position.clone(), targetKind: tgt.kind });
            }
            outEvents?.push({ type: 'atc-chatter', sender: 'VIPER-2', text: 'Fox-2 splash! Target destroyed — rejoining wing!', urgent: true });
          } else {
            _viperDelta.divideScalar(dist);
            t.velocity.copy(_viperDelta).multiplyScalar(320);
            t.position.addScaledVector(t.velocity, dt);
            const minPosY = Math.max(30, Math.max(0, getTerrainHeight(t.position.x, t.position.z)) + 25);
            if (t.position.y < minPosY) t.position.y = minPosY;
            t.headingRad = wrapAngleRad(Math.atan2(t.velocity.x, -t.velocity.z));
            t.pitchRad = clamp(Math.asin(clamp(_viperDelta.y, -1, 1)), -0.6, 0.6);
            t.bankRad = clamp(Math.sin(ambient.elapsedSec * 4.2) * 0.7, -0.85, 0.85);
            t.speedMps = 320;
          }
        }
      } else {
        // Wingman slot: 28 m right, 18 m aft, +1 m alt in player's heading frame
        const hdg = state.headingDeg * DEG2RAD;
        const fwdX = Math.sin(hdg);
        const fwdZ = -Math.cos(hdg);
        const rightX = Math.cos(hdg);
        const rightZ = Math.sin(hdg);
        const goalX = state.position.x + rightX * 28 - fwdX * 18;
        const goalZ = state.position.z + rightZ * 28 - fwdZ * 18;
        const minGoalY = Math.max(30, Math.max(0, getTerrainHeight(goalX, goalZ)) + 28);
        _viperGoal.set(goalX, Math.max(minGoalY, state.position.y + 1), goalZ);
        const followAlpha = 1 - Math.exp(-3.8 * dt);
        const gap = t.position.distanceTo(_viperGoal);
        if (gap > 160) {
          _viperDelta.copy(_viperGoal).sub(t.position).divideScalar(gap);
          t.velocity.copy(_viperDelta).multiplyScalar(360);
          t.position.addScaledVector(t.velocity, dt);
          const minPosY = Math.max(30, Math.max(0, getTerrainHeight(t.position.x, t.position.z)) + 25);
          if (t.position.y < minPosY) t.position.y = minPosY;
          t.headingRad = wrapAngleRad(Math.atan2(t.velocity.x, -t.velocity.z));
          t.pitchRad = clamp(Math.asin(clamp(_viperDelta.y, -1, 1)), -0.5, 0.5);
          t.bankRad = 0;
          t.speedMps = 360;
        } else {
          t.position.lerp(_viperGoal, followAlpha);
          t.velocity.lerp(state.velocity, followAlpha);
          t.headingRad = hdg;
          t.pitchRad = state.pitchDeg * DEG2RAD;
          t.bankRad += (state.rollDeg * DEG2RAD - t.bankRad) * followAlpha;
          t.speedMps = Math.max(90, state.velocity.length());
        }
        ambient.viperSmokeOn = smokeEnabled;
      }
      syncBeaconAndStrobe(t, ambient.elapsedSec, t.basePhase * 0.21, t.basePhase);
    } else {
      syncTrafficKinematics(t, ambient.elapsedSec);
      if (t.callsign === 'VIPER-2') {
        ambient.viperSmokeOn = false;
        if (!state.onGround && !state.crashed && !state.pilotless && isInFormationWith(state, t)) {
          ambient.viperRejoinSec += dt;
          if (ambient.viperRejoinSec >= 3.0) {
            ambient.viperRejoinSec = 0;
            ambient.viperMode = 'wingman';
            outEvents?.push({ type: 'atc-chatter', sender: 'VIPER-2', text: 'Rejoined on your right wing — lead, you have the flight!', urgent: true });
          }
        } else {
          ambient.viperRejoinSec = Math.max(0, ambient.viperRejoinSec - dt * 0.5);
        }
      }
    }

    const dSq = testCloserTraffic(t, state.position, bestDistSq);
    if (dSq >= 0) {
      bestDistSq = dSq;
      bestTraffic = t;
    }
  }

  for (const apt of ambient.airportTraffic) {
    stepAirportAircraft(apt, ambient, state, dt, outEvents);
  }
  for (const gv of ambient.groundVehicles) {
    stepGroundVehicle(gv, ambient, state, dt);
  }

  for (const apt of ambient.airportTraffic) {
    if (!apt.alive || apt.airportPhase === 'parked') continue;
    if (isAirportGroundPhase(apt.airportPhase) && apt.airportPhase !== 'takeoff-roll' && apt.airportPhase !== 'rollout') {
      continue;
    }
    const dSq = testCloserTraffic(apt, state.position, bestDistSq);
    if (dSq >= 0) {
      bestDistSq = dSq;
      bestTraffic = apt;
    }
  }

  if (bestTraffic) {
    const distanceM = Math.sqrt(bestDistSq);
    const relAltFt = (bestTraffic.position.y - state.position.y) * M_TO_FEET;
    const bearingDeg = computeBearingDeg(
      state.position.x,
      state.position.z,
      bestTraffic.position.x,
      bestTraffic.position.z,
    );
    const isFormation = isInFormationWith(state, bestTraffic);
    let slot = _nearestSlotCache.get(ambient);
    if (!slot) {
      slot = {
        aircraft: bestTraffic,
        distanceM,
        relAltFt,
        clockPos: computeClockPosition(state.headingDeg, bearingDeg),
        isFormation,
      };
      _nearestSlotCache.set(ambient, slot);
    } else {
      slot.aircraft = bestTraffic;
      slot.distanceM = distanceM;
      slot.relAltFt = relAltFt;
      slot.clockPos = computeClockPosition(state.headingDeg, bearingDeg);
      slot.isFormation = isFormation;
    }
    ambient.nearestTraffic = slot;
  } else {
    ambient.nearestTraffic = null;
  }

  const playerRadiusSq = BIRD_SCATTER_RADIUS_M * BIRD_SCATTER_RADIUS_M;
  const blastRadiusSq = BIRD_EXPLOSION_SCATTER_RADIUS_M * BIRD_EXPLOSION_SCATTER_RADIUS_M;

  for (const flock of ambient.flocks) {
    flock.phase += flock.orbitSpeed * dt;
    flock.scatterTimer = Math.max(0, flock.scatterTimer - dt);
    flock.scatterCooldown = Math.max(0, flock.scatterCooldown - dt);
    syncFlockCenter(flock);

    const playerNear = !state.crashed && flock.center.distanceToSquared(state.position) <= playerRadiusSq;
    const blastNear = shockwavePos != null && flock.center.distanceToSquared(shockwavePos) <= blastRadiusSq;

    if ((playerNear || blastNear) && flock.scatterCooldown <= 0) {
      flock.scatterTimer = 2.6;
      flock.scatterDurationSec = 2.6;
      flock.scatterCooldown = 6.0;
      flock.scatterOrigin.copy(blastNear && shockwavePos ? shockwavePos : state.position);
      outEvents?.push({ type: 'flock-scatter' });
    }

    for (const bird of flock.birds) {
      syncBirdKinematics(flock, bird, dt, ambient.elapsedSec);
    }
  }

  const ufo = ambient.ufo;
  if (ufo.cooldownSec > 0) {
    ufo.cooldownSec = Math.max(0, ufo.cooldownSec - dt);
  }
  if (ufo.active) {
    ufo.position.addScaledVector(ufo.velocity, dt);
    ufo.timerSec -= dt;
    if (ufo.timerSec <= 0) {
      ufo.active = false;
      ufo.timerSec = 0;
    }
  } else if (
    dt > 0 &&
    ufo.cooldownSec <= 0 &&
    !state.crashed &&
    !state.onGround &&
    (state.altitudeFeet >= 7500 || Math.hypot(state.position.x, state.position.z) >= 4800)
  ) {
    triggerUfoFlyby(ambient, state);
    outEvents?.push({ type: 'ufo-sighting' });
  }
}
