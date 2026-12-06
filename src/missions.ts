import { Vector3 } from 'three';
import { getAircraftDef, type AircraftId } from './aircraft';
import type { AmbientState } from './ambient';
import { CARRIER_DECK_Y, CARRIER_ID, type CarrierState } from './carrier';
import { DEG2RAD, RAD2DEG } from './math';
import { createInitialState, type FlightState } from './physics';
import { AIRFIELDS, findRunwayAt, type AirfieldDef } from './terrain';
import type { TargetKind, WeaponEvent, WeaponSystemState } from './weapons';

export type MissionTimeOfDay = 'day' | 'sunset' | 'night';

export interface MissionGate {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly headingDeg: number; // Ring facing orientation
}

export type MissionObjectiveDef =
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
      readonly label: string;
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
    };

export interface MissionSpawn {
  readonly airfieldId: string;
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

export interface MissionDef {
  readonly id: string;
  readonly title: string;
  readonly aircraftId: AircraftId;
  readonly summary: string;
  readonly timeOfDay: MissionTimeOfDay;
  readonly windIndex: number; // 0: CALM, 1: 8KT HDW, 2: 15KT XW
  readonly spawn: MissionSpawn;
  readonly targetAirfieldId: string;
  readonly requireMach?: number;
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
  completionTimeSec: number | null;
  completionScore: number | null;
}

export const FREE_FLIGHT_MISSION_ID = 'free';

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
        label: 'Destroy 3 Aerial Drones',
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
        label: 'Sink 3 Naval Barges',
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
        label: 'Destroy 2 Aerial Drones',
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
        label: 'Sink 2 Naval Barges',
      },
      {
        kind: 'land',
        airfieldIds: [CARRIER_ID],
        maxSpeedKt: 22,
        label: 'Trap on Carrier CVN-71',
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
    completionTimeSec: null,
    completionScore: null,
  };
}

export function spawnMissionFlightState(mission: MissionDef): {
  state: FlightState;
  initialThrottle: number;
  initialFlaps: number;
  targetAirfield: AirfieldDef;
} {
  const spawnAf = AIRFIELDS.find((a) => a.id === mission.spawn.airfieldId) ?? AIRFIELDS[0];
  const targetAirfield = AIRFIELDS.find((a) => a.id === mission.targetAirfieldId) ?? AIRFIELDS[0];
  const ac = getAircraftDef(mission.aircraftId);
  const state = createInitialState(spawnAf, ac);

  const air = mission.spawn.airborne;
  if (air) {
    const hRad = air.headingDeg * DEG2RAD;
    const sinH = Math.sin(hRad);
    const cosH = Math.cos(hRad);
    state.position.set(air.x, air.y, air.z);
    state.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), -hRad);
    state.velocity.set(sinH * air.speedMps, 0, -cosH * air.speedMps);
    state.angularVel.set(0, 0, 0);
    state.onGround = false;
    state.throttle = air.throttle;
    state.flaps = air.flaps ?? 0;
    state.afterburner = ac.afterburnerThrust > 0 && air.throttle > ac.afterburnerThreshold;
    state.airspeedKnots = air.speedMps * 1.943844;
    state.groundspeedKnots = state.airspeedKnots;
    state.mach = air.speedMps / 340.3;
    state.altitudeFeet = air.y * 3.28084;
    state.headingDeg = ((air.headingDeg % 360) + 360) % 360;
    return {
      state,
      initialThrottle: air.throttle,
      initialFlaps: air.flaps ?? 0,
      targetAirfield,
    };
  }

  return {
    state,
    initialThrottle: 0,
    initialFlaps: 0,
    targetAirfield,
  };
}

function distPointToSegmentSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  const rawT = abLenSq > 1e-8 ? (apx * abx + apy * aby + apz * abz) / abLenSq : 0;
  const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
  const dx = ax + abx * t - px;
  const dy = ay + aby * t - py;
  const dz = az + abz * t - pz;
  return dx * dx + dy * dy + dz * dz;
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
): { stepAdvanced: boolean; justCompleted: boolean } {
  if (rt.completed || state.crashed || dt <= 0) {
    return { stepAdvanced: false, justCompleted: false };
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
        if (ev.type === 'impact' && ev.kind === 'target' && ev.targetKind === step.targetKind) {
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
      const prox = ambient?.enabled ? ambient.nearestTraffic : null;
      if (prox?.isFormation && prox.aircraft.callsign === step.callsign) {
        rt.stepFormationSec += dt;
        if (rt.stepFormationSec >= step.durationSec) {
          rt.stepIndex++;
          rt.stepFormationSec = 0;
          stepAdvanced = true;
        }
      }
    } else if (step.kind === 'land') {
      const speedKt =
        state.onCarrier && carrier
          ? Math.hypot(state.velocity.x - carrier.velocity.x, state.velocity.z - carrier.velocity.z) * 1.943844
          : state.groundspeedKnots;
      if (state.onGround && speedKt <= step.maxSpeedKt) {
        const rw = findRunwayAt(state.position.x, state.position.z);
        const landedId = state.onCarrier ? CARRIER_ID : (rw?.id ?? null);
        const minScore = step.minScore ?? 0;
        const scoreOk = (state.lastTouchdown?.score ?? 100) >= minScore;
        if (landedId && step.airfieldIds.includes(landedId) && scoreOk) {
          rt.stepIndex++;
          rt.completionScore = state.lastTouchdown?.score ?? null;
          stepAdvanced = true;
        }
      }
    }
  }

  const allStepsDone = rt.stepIndex >= steps.length;
  const machSatisfied = !rt.mission.requireMach || rt.maxMach >= rt.mission.requireMach;
  if (allStepsDone && machSatisfied) {
    rt.completed = true;
    rt.completionTimeSec = rt.elapsedSec;
    return { stepAdvanced, justCompleted: true };
  }

  return { stepAdvanced, justCompleted: false };
}

export function getMissionObjectiveView(
  rt: MissionRuntime,
  state: FlightState,
  weapons: WeaponSystemState,
  ambient?: AmbientState,
  carrier?: CarrierState,
): MissionObjectiveView | null {
  if (rt.completed) return null;

  const steps = rt.mission.steps;
  if (rt.stepIndex >= steps.length) {
    // Steps done, waiting for Mach milestone
    const fwdX = state.position.x + Math.sin(state.headingDeg * DEG2RAD) * 1800;
    const fwdZ = state.position.z - Math.cos(state.headingDeg * DEG2RAD) * 1800;
    return {
      label: `MACH ${(rt.mission.requireMach ?? 1).toFixed(1)}`,
      x: fwdX,
      y: state.position.y,
      z: fwdZ,
      bearingDeg: state.headingDeg,
      distNm: 1.0,
      isGate: false,
      gateRadius: 0,
      gateHeadingDeg: 0,
      nextGate: null,
    };
  }

  const step = steps[rt.stepIndex];
  const calcBrgDist = (tx: number, tz: number) => {
    const dx = tx - state.position.x;
    const dz = tz - state.position.z;
    let brg = Math.atan2(dx, -dz) * RAD2DEG;
    if (brg < 0) brg += 360;
    return { brg, distNm: Math.hypot(dx, dz) / 1852 };
  };

  if (step.kind === 'gate') {
    const g = step.gate;
    const { brg, distNm } = calcBrgDist(g.x, g.z);
    const nextStep = steps[rt.stepIndex + 1];
    return {
      label: g.label,
      x: g.x,
      y: g.y,
      z: g.z,
      bearingDeg: brg,
      distNm,
      isGate: true,
      gateRadius: g.radius,
      gateHeadingDeg: g.headingDeg,
      nextGate: nextStep && nextStep.kind === 'gate' ? nextStep.gate : null,
    };
  }

  if (step.kind === 'kills') {
    let nearestTarget = null;
    let bestDist = Infinity;
    for (const t of weapons.targets) {
      if (!t.alive || t.kind !== step.targetKind) continue;
      const d = t.position.distanceTo(state.position);
      if (d < bestDist) {
        bestDist = d;
        nearestTarget = t;
      }
    }
    if (nearestTarget) {
      const { brg, distNm } = calcBrgDist(nearestTarget.position.x, nearestTarget.position.z);
      return {
        label: nearestTarget.id.toUpperCase(),
        x: nearestTarget.position.x,
        y: nearestTarget.position.y,
        z: nearestTarget.position.z,
        bearingDeg: brg,
        distNm,
        isGate: false,
        gateRadius: 0,
        gateHeadingDeg: 0,
        nextGate: null,
      };
    }
  }

  if (step.kind === 'altitude') {
    const hawk = ambient?.flocks.find((f) => f.kind === 'hawk');
    const tx = hawk ? hawk.center.x : -880;
    const tz = hawk ? hawk.center.z : -320;
    const { brg, distNm } = calcBrgDist(tx, tz);
    return {
      label: `THERMAL ${step.minAltFt}FT`,
      x: tx,
      y: step.minAltFt / 3.28084,
      z: tz,
      bearingDeg: brg,
      distNm,
      isGate: false,
      gateRadius: 0,
      gateHeadingDeg: 0,
      nextGate: null,
    };
  }

  if (step.kind === 'formation') {
    const lead = ambient?.traffic.find((t) => t.callsign === step.callsign);
    if (lead) {
      const { brg, distNm } = calcBrgDist(lead.position.x, lead.position.z);
      return {
        label: `JOIN ${lead.callsign}`,
        x: lead.position.x,
        y: lead.position.y,
        z: lead.position.z,
        bearingDeg: brg,
        distNm,
        isGate: false,
        gateRadius: 0,
        gateHeadingDeg: 0,
        nextGate: null,
      };
    }
    return null;
  }

  // Land objective (supports fixed airfields & moving CVN carrier)
  if (step.kind !== 'land') return null;
  if (step.airfieldIds.includes(CARRIER_ID) && carrier) {
    const { brg, distNm } = calcBrgDist(carrier.position.x, carrier.position.z);
    return {
      label: `TRAP ${CARRIER_ID}`,
      x: carrier.position.x,
      y: CARRIER_DECK_Y + 24,
      z: carrier.position.z,
      bearingDeg: brg,
      distNm,
      isGate: false,
      gateRadius: 0,
      gateHeadingDeg: 0,
      nextGate: null,
    };
  }
  let bestAf = AIRFIELDS.find((a) => a.id === step.airfieldIds[0]) ?? AIRFIELDS[0];
  let bestDist = Infinity;
  for (const afId of step.airfieldIds) {
    const af = AIRFIELDS.find((a) => a.id === afId);
    if (!af) continue;
    const d = Math.hypot(af.cx - state.position.x, af.cz - state.position.z);
    if (d < bestDist) {
      bestDist = d;
      bestAf = af;
    }
  }
  const { brg, distNm } = calcBrgDist(bestAf.cx, bestAf.cz);
  return {
    label: `LAND ${bestAf.id}`,
    x: bestAf.cx,
    y: bestAf.elevation + 28,
    z: bestAf.cz,
    bearingDeg: brg,
    distNm,
    isGate: false,
    gateRadius: 0,
    gateHeadingDeg: 0,
    nextGate: null,
  };
}

export function formatMissionStepText(rt: MissionRuntime): string {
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
    const noun = step.targetKind === 'drone' ? 'Drones' : 'Barges';
    return `${prefix}${noun}: ${rt.stepKills}/${step.count}`;
  }
  if (step.kind === 'altitude') {
    return `${prefix}${step.label}`;
  }
  if (step.kind === 'formation') {
    return `${prefix}${step.label} (${rt.stepFormationSec.toFixed(0)}/${step.durationSec}s)`;
  }
  return `${prefix}${step.label}`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
