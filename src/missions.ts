import { Vector3 } from 'three';
import { getAircraftDef, type AircraftId } from './aircraft';
import { isInFormationWith, type AmbientState } from './ambient';
import {
  CARRIER_DECK_Y,
  CARRIER_ID,
  carrierToAirfieldDef,
  createCarrierState,
  getCarrierDeckVelocity,
  getRelativeDeckSpeedKt,
  type CarrierState,
} from './carrier';
import type { FailureKind, FailureState } from './failures';
import type { FirefightingState } from './firefighting';
import { computeBearingDeg, DEG2RAD, distPointToSegmentSq, M_TO_FEET, NM_TO_METERS } from './math';
import { createInitialState, syncTelemetry, type FlightState } from './physics';
import { AIRFIELDS, findRunwayAt, getAirfieldAirportId, type AirfieldDef } from './terrain';
import type { TargetKind, WeaponEvent, WeaponSystemState } from './weapons';

const _up = new Vector3(0, 1, 0);

type MissionTimeOfDay = 'day' | 'sunset' | 'night';

interface MissionGate {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly headingDeg: number; // Ring facing orientation
}

type MissionObjectiveDef =
  | {
      readonly kind: 'gate';
      readonly gate: MissionGate;
    }
  | {
      readonly kind: 'land';
      readonly airfieldIds: readonly string[];
      readonly maxSpeedKt: number;
      readonly minScore?: number;
      readonly label: string;
    }
  | {
      readonly kind: 'kills';
      readonly targetKind: TargetKind;
      readonly count: number;
    }
  | {
      readonly kind: 'altitude';
      readonly minAltFt: number;
      readonly label: string;
    }
  | {
      readonly kind: 'formation';
      readonly callsign: string;
      readonly durationSec: number;
      readonly label: string;
    }
  | {
      readonly kind: 'extinguish';
      readonly count: number;
    }
  | {
      readonly kind: 'clear-fire';
      readonly label: string;
    };

interface MissionSpawn {
  readonly airfieldId: string;
  readonly initialNozzleDeg?: number;
  readonly airborne?: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly headingDeg: number;
    readonly speedMps: number;
    readonly throttle: number;
    readonly flaps?: number;
  };
}

interface MissionDef {
  readonly id: string;
  readonly title: string;
  readonly aircraftId: AircraftId;
  readonly badge?: string;
  readonly summary: string;
  readonly timeOfDay: MissionTimeOfDay;
  readonly windIndex: number;
  readonly spawn: MissionSpawn;
  readonly targetAirfieldId: string;
  readonly requireMach?: number;
  readonly fireIds?: readonly string[];
  readonly initialWaterLoadFrac?: number;
  readonly initialFailures?: Partial<Record<FailureKind, boolean>>;
  readonly steps: readonly MissionObjectiveDef[];
}

export interface MissionObjectiveView {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly bearingDeg: number;
  readonly distNm: number;
  readonly isGate: boolean;
  readonly gateRadius: number;
  readonly gateHeadingDeg: number;
  readonly nextGate: MissionGate | null;
}

export interface MissionRuntime {
  mission: MissionDef;
  stepIndex: number;
  stepKills: number;
  stepFormationSec: number;
  elapsedSec: number;
  maxMach: number;
  completed: boolean;
  failed: boolean;
  failReason: string | null;
  completionTimeSec: number | null;
  completionScore: number | null;
}

export const MISSIONS: readonly MissionDef[] = [
  // --- Regular Plane (Skyhawk 172) Missions ---
  {
    id: 'prop-island-hop',
    title: 'Island Hopper',
    aircraftId: 'prop',
    summary: 'Take off from Valley Intl (VLY), fly two strait checkpoints, and land on Ridge Strip (RDG).',
    timeOfDay: 'day',
    windIndex: 0,
    spawn: { airfieldId: 'VLY' },
    targetAirfieldId: 'RDG',
    steps: [
      {
        kind: 'gate',
        gate: { label: 'BAY GATE', x: 0, y: 145, z: -1350, radius: 135, headingDeg: 25 },
      },
      {
        kind: 'gate',
        gate: { label: 'STRAIT GATE', x: 1150, y: 210, z: -1650, radius: 150, headingDeg: 75 },
      },
      {
        kind: 'land',
        airfieldIds: ['RDG'],
        maxSpeedKt: 12,
        label: 'Land at Ridge Strip (RDG)',
      },
    ],
  },
  {
    id: 'prop-coastal-recon',
    title: 'Coastal Survey',
    aircraftId: 'prop',
    summary: 'Cruise a 5-gate coastal and island survey circuit around Valley Island.',
    timeOfDay: 'day',
    windIndex: 1,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 0,
        y: 210,
        z: -1150,
        headingDeg: 0,
        speedMps: 49, // ~95 kt
        throttle: 0.68,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    steps: [
      {
        kind: 'gate',
        gate: { label: 'NORTH POINT', x: 0, y: 195, z: -1950, radius: 145, headingDeg: 325 },
      },
      {
        kind: 'gate',
        gate: { label: 'WEST COVE', x: -1550, y: 205, z: -550, radius: 155, headingDeg: 205 },
      },
      {
        kind: 'gate',
        gate: { label: 'SOUTH BAY', x: -250, y: 190, z: 1650, radius: 155, headingDeg: 130 },
      },
      {
        kind: 'gate',
        gate: { label: 'EAST STRAIT', x: 1850, y: 195, z: 350, radius: 155, headingDeg: 28 },
      },
      {
        kind: 'gate',
        gate: { label: 'VLY APPROACH', x: 0, y: 145, z: 1050, radius: 145, headingDeg: 0 },
      },
    ],
  },
  {
    id: 'prop-crosswind-final',
    title: 'Sunset Crosswind Final',
    aircraftId: 'prop',
    summary: 'Intercept Runway 36 final in a 15 kt crosswind at sunset and touch down cleanly on VLY.',
    timeOfDay: 'sunset',
    windIndex: 2,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 80,
        y: 185,
        z: 2250,
        headingDeg: 357,
        speedMps: 42, // ~82 kt approach
        throttle: 0.44,
        flaps: 1,
      },
    },
    targetAirfieldId: 'VLY',
    steps: [
      {
        kind: 'gate',
        gate: { label: 'ILS GATE', x: 0, y: 96, z: 1150, radius: 115, headingDeg: 0 },
      },
      {
        kind: 'land',
        airfieldIds: ['VLY'],
        maxSpeedKt: 12,
        minScore: 50,
        label: 'Land on VLY Runway 36 (Score 50+)',
      },
    ],
  },
  {
    id: 'prop-thermal-soar',
    title: 'Thermal Glider',
    aircraftId: 'prop',
    summary: 'Ride hawk-marked thermals over Valley Ridge to 1,750 ft, then land cleanly on Valley Intl.',
    timeOfDay: 'day',
    windIndex: 3, // THERMALS
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: -880,
        y: 350,
        z: -320,
        headingDeg: 10,
        speedMps: 45,
        throttle: 0.48,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    steps: [
      {
        kind: 'altitude',
        minAltFt: 1750,
        label: 'Climb to 1,750 ft in Thermals',
      },
      {
        kind: 'land',
        airfieldIds: ['VLY'],
        maxSpeedKt: 12,
        label: 'Land at Valley Intl (VLY)',
      },
    ],
  },
  {
    id: 'prop-wildfire-rescue',
    title: 'Valley Wildfire',
    aircraftId: 'prop',
    summary: 'Water bomber sortie from VLY: douse 2 Valley Island wildfires, skim the ocean to refill, and land at VLY.',
    timeOfDay: 'day',
    windIndex: 1,
    spawn: { airfieldId: 'VLY' },
    targetAirfieldId: 'VLY',
    fireIds: ['fire-vly-west', 'fire-vly-south'],
    initialWaterLoadFrac: 1,
    steps: [
      {
        kind: 'extinguish',
        count: 2,
      },
      {
        kind: 'land',
        airfieldIds: ['VLY'],
        maxSpeedKt: 12,
        label: 'Land at Valley Intl (VLY)',
      },
    ],
  },
  {
    id: 'prop-ridge-inferno',
    title: 'Sunset Ridge Inferno',
    aircraftId: 'prop',
    summary: 'Scoop ocean water in the strait at sunset, extinguish all 3 island blazes, and recover at Ridge Strip.',
    timeOfDay: 'sunset',
    windIndex: 3, // THERMALS
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 680,
        y: 165,
        z: -1450,
        headingDeg: 45,
        speedMps: 47,
        throttle: 0.68,
        flaps: 0,
      },
    },
    targetAirfieldId: 'RDG',
    fireIds: ['fire-vly-west', 'fire-vly-south', 'fire-rdg-north'],
    initialWaterLoadFrac: 0,
    steps: [
      {
        kind: 'extinguish',
        count: 3,
      },
      {
        kind: 'land',
        airfieldIds: ['RDG'],
        maxSpeedKt: 12,
        label: 'Land at Ridge Strip (RDG)',
      },
    ],
  },
  {
    id: 'prop-mayday-glide',
    title: 'Dead-Stick Miracle',
    aircraftId: 'prop',
    badge: 'EMERGENCY',
    summary: 'Engine failure south of Valley! Trim for best glide, slip to lose altitude, and land safely on Runway 36.',
    timeOfDay: 'day',
    windIndex: 1,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 0,
        y: 780,
        z: 2200,
        headingDeg: 0,
        speedMps: 44,
        throttle: 0,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    initialFailures: { engineOut: true },
    steps: [
      {
        kind: 'land',
        airfieldIds: ['VLY'],
        maxSpeedKt: 12,
        minScore: 45,
        label: 'Dead-Stick Land on VLY Runway 36',
      },
    ],
  },

  // --- Jet Fighter (Viper F-16) Missions ---
  {
    id: 'jet-bay-intercept',
    title: 'Bay Intercept',
    aircraftId: 'jet',
    summary: 'Afterburner scramble from VLY and shoot down 3 patrolling target drones with AIM-9 missiles.',
    timeOfDay: 'day',
    windIndex: 0,
    spawn: { airfieldId: 'VLY' },
    targetAirfieldId: 'VLY',
    steps: [
      {
        kind: 'kills',
        targetKind: 'drone',
        count: 3,
      },
    ],
  },
  {
    id: 'jet-harbor-strike',
    title: 'Harbor Strike',
    aircraftId: 'jet',
    summary: 'Sink 3 naval target barges across the strait at sunset, then recover at VLY or RDG.',
    timeOfDay: 'sunset',
    windIndex: 1,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 0,
        y: 480,
        z: -600,
        headingDeg: 0,
        speedMps: 175, // ~340 kt
        throttle: 0.78,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    steps: [
      {
        kind: 'kills',
        targetKind: 'barge',
        count: 3,
      },
      {
        kind: 'land',
        airfieldIds: ['VLY', 'RDG'],
        maxSpeedKt: 18,
        label: 'Recover at VLY or RDG',
      },
    ],
  },
  {
    id: 'jet-mach-canyon',
    title: 'Mach Canyon Run',
    aircraftId: 'jet',
    summary: 'Thread 5 supersonic gates across Valley & Ridge islands and break Mach 1.0.',
    timeOfDay: 'day',
    windIndex: 0,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 0,
        y: 310,
        z: 1250,
        headingDeg: 0,
        speedMps: 215, // ~418 kt
        throttle: 0.92,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    requireMach: 1.0,
    steps: [
      {
        kind: 'gate',
        gate: { label: 'GATE 1 · VLY', x: 0, y: 210, z: -100, radius: 155, headingDeg: 0 },
      },
      {
        kind: 'gate',
        gate: { label: 'GATE 2 · BAY', x: 0, y: 260, z: -1950, radius: 165, headingDeg: 35 },
      },
      {
        kind: 'gate',
        gate: { label: 'GATE 3 · STRAIT', x: 1350, y: 310, z: -2100, radius: 175, headingDeg: 85 },
      },
      {
        kind: 'gate',
        gate: { label: 'GATE 4 · RDG', x: 2400, y: 240, z: -1900, radius: 165, headingDeg: 145 },
      },
      {
        kind: 'gate',
        gate: { label: 'GATE 5 · STRAIT', x: 1850, y: 295, z: -900, radius: 175, headingDeg: 205 },
      },
    ],
  },
  {
    id: 'jet-viper-escort',
    title: 'Viper Wingman',
    aircraftId: 'jet',
    summary: 'Join close wing formation with patrol jet VIPER-2 for 8 seconds, then shoot down 2 aerial drones.',
    timeOfDay: 'day',
    windIndex: 0,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 900,
        y: 760,
        z: -2600,
        headingDeg: 225,
        speedMps: 165,
        throttle: 0.72,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    steps: [
      {
        kind: 'formation',
        callsign: 'VIPER-2',
        durationSec: 8,
        label: 'Hold Formation with VIPER-2',
      },
      {
        kind: 'kills',
        targetKind: 'drone',
        count: 2,
      },
    ],
  },
  {
    id: 'jet-carrier-trap',
    title: 'Strait Carrier Trap',
    aircraftId: 'jet',
    summary: 'Sink 2 naval barges at sunset, then follow the meatball to catch a wire on moving carrier CVN-71.',
    timeOfDay: 'sunset',
    windIndex: 1,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 0,
        y: 420,
        z: -1200,
        headingDeg: 0,
        speedMps: 170,
        throttle: 0.76,
        flaps: 0,
      },
    },
    targetAirfieldId: CARRIER_ID,
    steps: [
      {
        kind: 'kills',
        targetKind: 'barge',
        count: 2,
      },
      {
        kind: 'land',
        airfieldIds: [CARRIER_ID],
        maxSpeedKt: 22,
        label: 'Trap on Carrier CVN-71',
      },
    ],
  },
  {
    id: 'jet-bandit-sead',
    title: 'Ridge SEAD & Bandits',
    aircraftId: 'jet',
    summary: 'Destroy 2 coastal ridge radar sites, then intercept 2 high-speed aggressor bandits.',
    timeOfDay: 'day',
    windIndex: 1,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 0,
        y: 620,
        z: 900,
        headingDeg: 0,
        speedMps: 195,
        throttle: 0.82,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    steps: [
      {
        kind: 'kills',
        targetKind: 'radar',
        count: 2,
      },
      {
        kind: 'kills',
        targetKind: 'bandit',
        count: 2,
      },
    ],
  },
  {
    id: 'jet-carrier-strike',
    title: 'Carrier Strike',
    aircraftId: 'jet',
    summary: 'Sink 2 patrol frigates, then overwhelm CVN-71 Phalanx CIWS & Sea Sparrow SAM defenses to sink the carrier.',
    timeOfDay: 'sunset',
    windIndex: 0,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: 0,
        y: 780,
        z: -600,
        headingDeg: 0,
        speedMps: 215,
        throttle: 0.88,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    steps: [
      {
        kind: 'kills',
        targetKind: 'frigate',
        count: 2,
      },
      {
        kind: 'kills',
        targetKind: 'carrier',
        count: 1,
      },
    ],
  },
  {
    id: 'jet-storm-intercept',
    title: 'Storm Chaser',
    aircraftId: 'jet',
    summary: 'Fly into a drifting thunderstorm cell at sunset, shoot down 2 target drones, and recover at VLY or CVN-71.',
    timeOfDay: 'sunset',
    windIndex: 5, // STORM CELL
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: -200,
        y: 520,
        z: -400,
        headingDeg: 18,
        speedMps: 195,
        throttle: 0.82,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    steps: [
      {
        kind: 'kills',
        targetKind: 'drone',
        count: 2,
      },
      {
        kind: 'land',
        airfieldIds: ['VLY', CARRIER_ID],
        maxSpeedKt: 25,
        label: 'Recover at VLY or CVN-71',
      },
    ],
  },
  {
    id: 'jet-fire-recovery',
    title: 'Mayday: Fire & Gear Jam',
    aircraftId: 'jet',
    badge: 'EMERGENCY',
    summary: 'Airborne F-16 turbine fire with jammed landing gear! Cut throttle (<15%), fire the Halon bottle, and belly-land on VLY.',
    timeOfDay: 'sunset',
    windIndex: 1,
    spawn: {
      airfieldId: 'VLY',
      airborne: {
        x: -360,
        y: 650,
        z: 3200,
        headingDeg: 6,
        speedMps: 145,
        throttle: 0.72,
        flaps: 0,
      },
    },
    targetAirfieldId: 'VLY',
    initialFailures: { engineFire: true, gearJam: true },
    steps: [
      {
        kind: 'clear-fire',
        label: 'Cut Throttle (Z) & Pull Fire Bottle',
      },
      {
        kind: 'land',
        airfieldIds: ['VLY'],
        maxSpeedKt: 22,
        label: 'Belly-Land Safely on VLY Runway',
      },
    ],
  },

  // --- Naval Strike Fighter (F/A-18E Super Hornet) Top Gun Mission ---
  {
    id: 'hornet-maverick-canyon',
    title: 'Maverick Canyon Strike',
    aircraftId: 'hornet',
    badge: 'TOP GUN',
    summary: 'Launch off CVN-71, thread the alpine cirque tarn & pass at low level, knock out 2 radars + a 5th-gen bandit, and trap back aboard.',
    timeOfDay: 'day',
    windIndex: 1,
    spawn: { airfieldId: CARRIER_ID },
    targetAirfieldId: CARRIER_ID,
    steps: [
      {
        kind: 'gate',
        gate: { label: 'GATE 1 · FJORD MOUTH', x: 0, y: 260, z: -1350, radius: 165, headingDeg: 185 },
      },
      {
        kind: 'gate',
        gate: { label: 'GATE 2 · CIRQUE TARN', x: -760, y: 265, z: 680, radius: 130, headingDeg: 205 },
      },
      {
        kind: 'gate',
        gate: { label: 'GATE 3 · VALLEY EXIT', x: 0, y: 210, z: -300, radius: 160, headingDeg: 15 },
      },
      {
        kind: 'kills',
        targetKind: 'radar',
        count: 2,
      },
      {
        kind: 'kills',
        targetKind: 'bandit',
        count: 1,
      },
      {
        kind: 'land',
        airfieldIds: [CARRIER_ID],
        maxSpeedKt: 24,
        label: 'Catch Wire on CVN-71 Deck',
      },
    ],
  },

  // --- STOVL Jump Jet (Lightning F-35B) Missions ---
  {
    id: 'vtol-carrier-stovl',
    title: 'Carrier STOVL Patrol',
    aircraftId: 'vtol',
    summary: 'Launch from CVN-71 deck with vectoring nozzles, down 2 strait target drones, and hover-land back onto CVN-71.',
    timeOfDay: 'day',
    windIndex: 1,
    spawn: { airfieldId: CARRIER_ID, initialNozzleDeg: 45 },
    targetAirfieldId: CARRIER_ID,
    steps: [
      {
        kind: 'kills',
        targetKind: 'drone',
        count: 2,
      },
      {
        kind: 'land',
        airfieldIds: [CARRIER_ID],
        maxSpeedKt: 22,
        label: 'VTOL Land on CVN-71 Deck',
      },
    ],
  },
  {
    id: 'vtol-ridge-insert',
    title: 'Ridge VTOL Strike',
    aircraftId: 'vtol',
    summary: 'Scramble off CVN-71 at sunset, destroy 2 coastal ridge radar sites, and land vertically on Ridge Strip (RDG).',
    timeOfDay: 'sunset',
    windIndex: 0,
    spawn: { airfieldId: CARRIER_ID, initialNozzleDeg: 45 },
    targetAirfieldId: 'RDG',
    steps: [
      {
        kind: 'kills',
        targetKind: 'radar',
        count: 2,
      },
      {
        kind: 'land',
        airfieldIds: ['RDG'],
        maxSpeedKt: 20,
        label: 'VTOL Land at Ridge Strip (RDG)',
      },
    ],
  },
  {
    id: 'vtol-hyd-carrier',
    title: 'Degraded STOVL Recovery',
    aircraftId: 'vtol',
    badge: 'EMERGENCY',
    summary: 'F-35B hydraulic failure in a 15 kt strait crosswind! Anticipate sluggish controls & roll drift to hover-land on CVN-71.',
    timeOfDay: 'day',
    windIndex: 2,
    spawn: {
      airfieldId: CARRIER_ID,
      initialNozzleDeg: 0,
      airborne: {
        x: 220,
        y: 360,
        z: -1500,
        headingDeg: 0,
        speedMps: 110,
        throttle: 0.65,
        flaps: 0,
      },
    },
    targetAirfieldId: CARRIER_ID,
    initialFailures: { hydraulicsDegraded: true },
    steps: [
      {
        kind: 'land',
        airfieldIds: [CARRIER_ID],
        maxSpeedKt: 22,
        label: 'VTOL Land on CVN-71 Deck',
      },
    ],
  },
];

export function getMissionById(id: string): MissionDef | null {
  for (const m of MISSIONS) {
    if (m.id === id) return m;
  }
  return null;
}

export function createMissionRuntime(mission: MissionDef): MissionRuntime {
  return {
    mission,
    stepIndex: 0,
    stepKills: 0,
    stepFormationSec: 0,
    elapsedSec: 0,
    maxMach: 0,
    completed: false,
    failed: false,
    failReason: null,
    completionTimeSec: null,
    completionScore: null,
  };
}

function getAirfieldById(id: string): AirfieldDef | undefined {
  return AIRFIELDS.find((a) => a.id === id);
}

export function spawnMissionFlightState(
  mission: MissionDef,
  carrier?: CarrierState,
): {
  state: FlightState;
  initialThrottle: number;
  initialFlaps: number;
  initialNozzleDeg: number;
  targetAirfield: AirfieldDef;
} {
  const carrierRef = carrier ?? createCarrierState();
  const carrierAf = carrierToAirfieldDef(carrierRef);
  const spawnAf =
    mission.spawn.airfieldId === CARRIER_ID
      ? carrierAf
      : (getAirfieldById(mission.spawn.airfieldId) ?? AIRFIELDS[0]);
  const targetAirfield =
    mission.targetAirfieldId === CARRIER_ID
      ? carrierAf
      : (getAirfieldById(mission.targetAirfieldId) ?? AIRFIELDS[0]);
  const ac = getAircraftDef(mission.aircraftId);
  const state = createInitialState(spawnAf, ac);
  const initialNozzleDeg =
    mission.spawn.initialNozzleDeg ?? (ac.vtolMaxNozzleDeg > 0 && !mission.spawn.airborne ? 45 : 0);
  state.nozzleDeg = initialNozzleDeg;

  const air = mission.spawn.airborne;
  if (air) {
    const hRad = air.headingDeg * DEG2RAD;
    state.position.set(air.x, air.y, air.z);
    state.quaternion.setFromAxisAngle(_up, -hRad);
    state.velocity.set(Math.sin(hRad) * air.speedMps, 0, -Math.cos(hRad) * air.speedMps);
    state.angularVel.set(0, 0, 0);
    state.onGround = false;
    state.onCarrier = false;
    state.throttle = air.throttle;
    state.flaps = air.flaps ?? 0;
    state.afterburner = ac.afterburnerThrust > 0 && air.throttle > ac.afterburnerThreshold;
    syncTelemetry(state);
    return {
      state,
      initialThrottle: air.throttle,
      initialFlaps: air.flaps ?? 0,
      initialNozzleDeg,
      targetAirfield,
    };
  }

  if (mission.spawn.airfieldId === CARRIER_ID) {
    state.position.y = CARRIER_DECK_Y + ac.gearHeight;
    getCarrierDeckVelocity(state.position.x, state.position.z, carrierRef, state.velocity);
    state.onCarrier = true;
    syncTelemetry(state, undefined, carrierRef);
  }

  return {
    state,
    initialThrottle: 0,
    initialFlaps: 0,
    initialNozzleDeg,
    targetAirfield,
  };
}

export function stepMission(
  rt: MissionRuntime,
  state: FlightState,
  prevX: number,
  prevY: number,
  prevZ: number,
  dt: number,
  events: readonly WeaponEvent[],
  ambient?: AmbientState,
  carrier?: CarrierState,
  firefighting?: FirefightingState,
  failures?: FailureState,
): { stepAdvanced: boolean; justCompleted: boolean; justFailed: boolean } {
  if (rt.completed || rt.failed || state.crashed || !Number.isFinite(dt) || dt <= 0) {
    return { stepAdvanced: false, justCompleted: false, justFailed: false };
  }

  if (state.pilotless) {
    rt.failed = true;
    rt.failReason = 'AIRCRAFT ABANDONED (SAFE EJECTION)';
    return { stepAdvanced: false, justCompleted: false, justFailed: true };
  }

  for (const ev of events) {
    if (ev.type === 'impact' && ev.kind === 'traffic' && ev.destroyed) {
      rt.failed = true;
      rt.failReason = `SHOT DOWN TRAFFIC (${ev.trafficCallsign ?? 'CIVILIAN'})`;
      return { stepAdvanced: false, justCompleted: false, justFailed: true };
    }
  }

  rt.elapsedSec += dt;
  if (state.mach > rt.maxMach) {
    rt.maxMach = state.mach;
  }

  const steps = rt.mission.steps;
  let stepAdvanced = false;

  if (rt.stepIndex < steps.length) {
    const step = steps[rt.stepIndex];
    if (step.kind === 'gate') {
      const g = step.gate;
      const dSq = distPointToSegmentSq(
        g.x,
        g.y,
        g.z,
        prevX,
        prevY,
        prevZ,
        state.position.x,
        state.position.y,
        state.position.z,
      );
      if (dSq <= g.radius * g.radius) {
        rt.stepIndex++;
        rt.stepKills = 0;
        stepAdvanced = true;
      }
    } else if (step.kind === 'kills') {
      for (const ev of events) {
        if (
          ev.type === 'impact' &&
          ev.kind === 'target' &&
          ev.targetKind === step.targetKind &&
          ev.destroyed !== false
        ) {
          rt.stepKills++;
        }
      }
      if (rt.stepKills >= step.count) {
        rt.stepIndex++;
        rt.stepKills = 0;
        stepAdvanced = true;
      }
    } else if (step.kind === 'altitude') {
      if (!state.onGround && state.altitudeFeet >= step.minAltFt) {
        rt.stepIndex++;
        stepAdvanced = true;
      }
    } else if (step.kind === 'formation') {
      const lead = ambient?.traffic.find((t) => t.callsign === step.callsign);
      if (lead && !lead.alive) {
        rt.failed = true;
        rt.failReason = `ESCORT LOST (${step.callsign})`;
        return { stepAdvanced: false, justCompleted: false, justFailed: true };
      }
      if (ambient?.enabled && lead && isInFormationWith(state, lead)) {
        rt.stepFormationSec += dt;
        if (rt.stepFormationSec >= step.durationSec) {
          rt.stepIndex++;
          rt.stepFormationSec = 0;
          stepAdvanced = true;
        }
      }
    } else if (step.kind === 'extinguish') {
      rt.stepKills = firefighting?.extinguishedCount ?? 0;
      if (rt.stepKills >= step.count) {
        rt.stepIndex++;
        rt.stepKills = 0;
        stepAdvanced = true;
      }
    } else if (step.kind === 'clear-fire') {
      if (failures?.engineOut) {
        rt.failed = true;
        rt.failReason = 'ENGINE SEIZED — FIRE NOT EXTINGUISHED';
        return { stepAdvanced: false, justCompleted: false, justFailed: true };
      }
      if (failures && !failures.engineFire) {
        rt.stepIndex++;
        stepAdvanced = true;
      }
    } else if (step.kind === 'land') {
      const speedKt = getRelativeDeckSpeedKt(state, carrier);
      if (state.onGround && speedKt <= step.maxSpeedKt) {
        const rw = findRunwayAt(state.position.x, state.position.z);
        const landedId = state.onCarrier ? CARRIER_ID : (rw ? getAirfieldAirportId(rw) : null);
        const minScore = step.minScore ?? 0;
        const td = state.lastTouchdown;
        const touchdownOk =
          td !== null &&
          td.onRunway &&
          td.grade !== 'BOLTER' &&
          td.airfieldId === landedId &&
          td.score >= minScore;
        if (landedId && step.airfieldIds.includes(landedId) && touchdownOk) {
          rt.stepIndex++;
          rt.completionScore = td.score;
          stepAdvanced = true;
        } else if (speedKt <= 1.2 && failures?.engineOut) {
          rt.failed = true;
          rt.failReason =
            landedId && step.airfieldIds.includes(landedId) && td?.onRunway && td.score < minScore
              ? `LANDING SCORE ${td.score} < ${minScore}`
              : 'STOPPED OFF RUNWAY (ENGINE OUT)';
          return { stepAdvanced: false, justCompleted: false, justFailed: true };
        }
      }
    }
  }

  const allStepsDone = rt.stepIndex >= steps.length;
  const machSatisfied = !rt.mission.requireMach || rt.maxMach >= rt.mission.requireMach;
  if (allStepsDone && machSatisfied) {
    rt.completed = true;
    rt.completionTimeSec = rt.elapsedSec;
    return { stepAdvanced, justCompleted: true, justFailed: false };
  }

  return { stepAdvanced, justCompleted: false, justFailed: false };
}

function makeObjective(
  label: string,
  x: number,
  y: number,
  z: number,
  state: FlightState,
  gate?: { radius: number; headingDeg: number; nextGate: MissionGate | null },
): MissionObjectiveView {
  return {
    label,
    x,
    y,
    z,
    bearingDeg: computeBearingDeg(state.position.x, state.position.z, x, z),
    distNm: Math.hypot(x - state.position.x, z - state.position.z) / NM_TO_METERS,
    isGate: gate !== undefined,
    gateRadius: gate?.radius ?? 0,
    gateHeadingDeg: gate?.headingDeg ?? 0,
    nextGate: gate?.nextGate ?? null,
  };
}

export function getMissionObjectiveView(
  rt: MissionRuntime,
  state: FlightState,
  weapons: WeaponSystemState,
  ambient?: AmbientState,
  carrier?: CarrierState,
  firefighting?: FirefightingState,
): MissionObjectiveView | null {
  if (rt.completed || rt.failed) return null;

  const steps = rt.mission.steps;
  if (rt.stepIndex >= steps.length) {
    const fwdX = state.position.x + Math.sin(state.headingDeg * DEG2RAD) * NM_TO_METERS;
    const fwdZ = state.position.z - Math.cos(state.headingDeg * DEG2RAD) * NM_TO_METERS;
    return makeObjective(`MACH ${(rt.mission.requireMach ?? 1).toFixed(1)}`, fwdX, state.position.y, fwdZ, state);
  }

  const step = steps[rt.stepIndex];
  if (step.kind === 'gate') {
    const g = step.gate;
    const nextStep = steps[rt.stepIndex + 1];
    return makeObjective(g.label, g.x, g.y, g.z, state, {
      radius: g.radius,
      headingDeg: g.headingDeg,
      nextGate: nextStep && nextStep.kind === 'gate' ? nextStep.gate : null,
    });
  }

  if (step.kind === 'kills') {
    let nearestTarget = null;
    let bestDistSq = Infinity;
    for (const t of weapons.targets) {
      if (!t.alive || t.kind !== step.targetKind) continue;
      const dSq = t.position.distanceToSquared(state.position);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        nearestTarget = t;
      }
    }
    if (nearestTarget) {
      return makeObjective(
        nearestTarget.id.toUpperCase(),
        nearestTarget.position.x,
        nearestTarget.position.y,
        nearestTarget.position.z,
        state,
      );
    }
  }

  if (step.kind === 'altitude') {
    const hawk = ambient?.flocks.find((f) => f.kind === 'hawk');
    const tx = hawk ? hawk.center.x : -880;
    const tz = hawk ? hawk.center.z : -320;
    return makeObjective(`THERMAL ${step.minAltFt}FT`, tx, step.minAltFt / M_TO_FEET, tz, state);
  }

  if (step.kind === 'formation') {
    const lead = ambient?.enabled ? ambient.traffic.find((t) => t.callsign === step.callsign) : undefined;
    return lead
      ? makeObjective(`JOIN ${lead.callsign}`, lead.position.x, lead.position.y, lead.position.z, state)
      : null;
  }

  if (step.kind === 'extinguish') {
    if (firefighting && firefighting.tankLoadFrac < 0.2 && !firefighting.dropping) {
      return makeObjective('SCOOP OCEAN', 900, 12, -1900, state);
    }
    let nearestFire = null;
    let bestDistSq = Infinity;
    for (const fire of firefighting?.fires ?? []) {
      if (fire.extinguished) continue;
      const dx = fire.x - state.position.x;
      const dz = fire.z - state.position.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        nearestFire = fire;
      }
    }
    if (nearestFire) {
      return makeObjective(nearestFire.label, nearestFire.x, nearestFire.y + 35, nearestFire.z, state);
    }
  }

  if (step.kind === 'clear-fire') {
    const af = getAirfieldById(rt.mission.targetAirfieldId) ?? AIRFIELDS[0];
    return makeObjective(`FIRE DRILL → ${af.id}`, af.cx, af.elevation + 28, af.cz, state);
  }

  if (step.kind !== 'land') return null;
  let best: { label: string; x: number; y: number; z: number; dist: number } | null = null;
  for (const afId of step.airfieldIds) {
    let cand: { label: string; x: number; y: number; z: number } | null = null;
    if (afId === CARRIER_ID) {
      if (carrier && !carrier.sunk) {
        cand = { label: `TRAP ${CARRIER_ID}`, x: carrier.position.x, y: CARRIER_DECK_Y + 24, z: carrier.position.z };
      }
    } else {
      const af = getAirfieldById(afId);
      if (af) cand = { label: `LAND ${af.id}`, x: af.cx, y: af.elevation + 28, z: af.cz };
    }
    if (!cand) continue;
    const dist = Math.hypot(cand.x - state.position.x, cand.z - state.position.z);
    if (!best || dist < best.dist) best = { ...cand, dist };
  }
  if (best) return makeObjective(best.label, best.x, best.y, best.z, state);
  if (step.airfieldIds.includes(CARRIER_ID)) {
    return null;
  }
  const fallbackAf = getAirfieldById(step.airfieldIds[0]) ?? AIRFIELDS[0];
  return makeObjective(`LAND ${fallbackAf.id}`, fallbackAf.cx, fallbackAf.elevation + 28, fallbackAf.cz, state);
}

const TARGET_PLURAL_NOUN: Record<TargetKind, string> = {
  drone: 'Drones',
  bandit: 'Bandits',
  barge: 'Barges',
  frigate: 'Frigates',
  radar: 'Radars',
  carrier: 'CVN-71',
};

export function formatMissionStepText(rt: MissionRuntime): string {
  if (rt.failed) return rt.failReason ? `FAILED · ${rt.failReason}` : 'MISSION FAILED';
  if (rt.completed) return 'MISSION COMPLETE';
  const steps = rt.mission.steps;
  if (rt.stepIndex >= steps.length) {
    return `Hit Mach ${(rt.mission.requireMach ?? 1).toFixed(1)} (Peak ${rt.maxMach.toFixed(2)})`;
  }
  const step = steps[rt.stepIndex];
  const prefix = steps.length > 1 ? `Step ${rt.stepIndex + 1}/${steps.length}: ` : '';
  if (step.kind === 'gate') {
    const machHint = rt.mission.requireMach && rt.maxMach < rt.mission.requireMach ? ` · Peak M${rt.maxMach.toFixed(2)}` : '';
    return `${prefix}Fly through ${step.gate.label}${machHint}`;
  }
  if (step.kind === 'kills') {
    const noun = TARGET_PLURAL_NOUN[step.targetKind];
    return `${prefix}${noun}: ${rt.stepKills}/${step.count}`;
  }
  if (step.kind === 'formation') {
    return `${prefix}${step.label} (${rt.stepFormationSec.toFixed(0)}/${step.durationSec}s)`;
  }
  if (step.kind === 'extinguish') {
    return `${prefix}Fires Out: ${rt.stepKills}/${step.count}`;
  }
  return `${prefix}${step.label}`;
}

export function formatDuration(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseMissionRecordsJson(raw: string | null): Record<string, number> {
  const out = Object.create(null) as Record<string, number>;
  if (!raw || raw.length > 16_384) return out;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [k, v] of Object.entries(parsed)) {
      if (getMissionById(k) !== null && typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 86_400) {
        out[k] = v;
      }
    }
  } catch {
    // Ignore invalid storage payloads
  }
  return out;
}
