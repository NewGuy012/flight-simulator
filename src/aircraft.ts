import { clampFinite, DEG2RAD, RAD2DEG } from './math';

export type AircraftId = 'prop' | 'float' | 'jet' | 'hornet' | 'vtol' | 'blackbird';
export type AircraftGroupId = 'prop' | 'fighter' | 'special';

export interface AircraftGroup {
  readonly id: AircraftGroupId;
  readonly label: string;
}

export const AIRCRAFT_GROUPS: readonly AircraftGroup[] = [
  { id: 'prop', label: 'PROP & BUSH' },
  { id: 'fighter', label: 'FIGHTER JETS' },
  { id: 'special', label: 'AREA 52' },
];

export interface AircraftRatings {
  readonly speed: number; // 0..100
  readonly agility: number; // 0..100
  readonly thrust: number; // 0..100
  readonly range: number; // 0..100
}

export interface AircraftProfile {
  readonly fullName: string;
  readonly role: string;
  readonly classTag: string;
  readonly tagline: string;
  readonly handlingTip: string;
  readonly ratings: AircraftRatings;
}

export interface AircraftBriefing {
  readonly id: AircraftId;
  readonly locked: boolean;
  readonly hudLabel: string;
  readonly fullName: string;
  readonly role: string;
  readonly classTag: string;
  readonly tagline: string;
  readonly handlingTip: string;
  readonly ratings: AircraftRatings;
  readonly specs: readonly { readonly label: string; readonly value: string }[];
  readonly badges: readonly string[];
}

interface WeaponHardpoint {
  readonly offset: readonly [number, number, number]; // local meters relative to CG
  readonly railDrop: boolean; // false for wingtip rails, true for underwing pylons
}

export interface AircraftDef {
  readonly id: AircraftId;
  readonly group: AircraftGroupId;
  readonly hudLabel: string;
  readonly defaultAirfieldId?: string;
  readonly vtolMaxNozzleDeg: number;
  readonly vtolHoverThrust: number;
  readonly vtolRcsPitchAuth: number;
  readonly vtolRcsRollAuth: number;
  readonly vtolRcsYawAuth: number;
  readonly mass: number; // kg
  readonly wingArea: number; // m^2
  readonly groundEffectSpan: number; // m
  readonly gearHeight: number; // m from CG to wheels
  readonly maxThrust: number; // N (dry/max thrust for prop, dry military thrust for jet)
  readonly afterburnerThrust: number; // additional N at full afterburner (0 for prop)
  readonly afterburnerThreshold: number; // throttle fraction where AB engages (1 for prop)
  readonly thrustSpeedFalloff: number;
  readonly thrustSpeedRef: number; // m/s
  readonly thrustFactorMin: number;
  readonly thrustFactorMax: number;
  readonly thrustAltitudeExp: number; // density exponent for altitude thrust lapse (0 = sea-level curve)
  readonly cl0: number;
  readonly clAlpha: number; // per rad
  readonly clFlaps: number;
  readonly stallAoaRad: number;
  readonly stallFalloffRate: number;
  readonly stallMinFactor: number;
  readonly stallDragCoeff: number;
  readonly cd0: number;
  readonly cdFlaps: number;
  readonly cdAirbrake: number;
  readonly inducedK: number;
  readonly sideForceCoeff: number;
  readonly waveDragMachStart: number;
  readonly waveDragCoeff: number;
  readonly qDynRef: number; // Pa
  readonly groundElevSpeedStart: number; // m/s
  readonly groundElevSpeedSpan: number; // m/s
  readonly groundPitchTorque: number;
  readonly groundMaxPitchRad: number;
  readonly alphaTrimBase: number; // rad
  readonly alphaTrimSpan: number; // rad
  readonly pitchAuth: number;
  readonly pitchStab: number;
  readonly pitchDamp: number;
  readonly rollAuth: number;
  readonly dihedral: number;
  readonly rollDamp: number;
  readonly yawAuth: number;
  readonly yawStab: number;
  readonly bankYawCoupling: number;
  readonly yawDamp: number;
  readonly maxG: number | null; // optional fly-by-wire high-speed G limiter
  readonly brakeMu: number;
  readonly maxSafeDescentMps: number;
  readonly assistSoftBankRad: number;
  readonly assistMaxBankRad: number;
  readonly assistSoftPitchRad: number;
  readonly assistMaxPitchRad: number;
  readonly assistAoaProtectDeg: number;
  readonly assistAoaProtectSpanDeg: number;
  readonly chaseDist: number;
  readonly chaseElev: number;
  readonly cockpitEye: readonly [number, number, number];
  readonly cockpitBasePitch: number;
  readonly shadowRadius: number;
  readonly windAudioRefKt: number;
  readonly missileHardpoints: readonly WeaponHardpoint[];
  readonly turretMount: readonly [number, number, number] | null; // local dorsal turret pivot offset (null for civilian)
  readonly gunCapacity: number; // turret rounds (0 if unarmed)
  readonly flareCapacity: number; // countermeasure salvos (0 if unequipped)
  readonly flareDispensers: readonly (readonly [number, number, number])[]; // local aft dispenser offsets
  readonly fuelCapacityKg: number; // internal fuel mass (kg), included in nominal mass at 100% fuel
  readonly fuelBurnIdleKgPerSec: number; // kg/s at 0% throttle
  readonly fuelBurnMaxDryKgPerSec: number; // kg/s at max dry/mil throttle
  readonly fuelBurnAbKgPerSec: number; // extra kg/s at full afterburner (0 if no AB)
  readonly canAerialRefuel: boolean;
  readonly canWaterLand?: boolean;
  readonly secret?: boolean;
  readonly profile: AircraftProfile;
}

export const AIRCRAFT: readonly AircraftDef[] = [
  {
    id: 'prop',
    group: 'prop',
    hudLabel: 'C172 PROP',
    vtolMaxNozzleDeg: 0,
    vtolHoverThrust: 0,
    vtolRcsPitchAuth: 0,
    vtolRcsRollAuth: 0,
    vtolRcsYawAuth: 0,
    mass: 1100,
    wingArea: 16.2,
    groundEffectSpan: 11,
    gearHeight: 1.35,
    maxThrust: 3700,
    afterburnerThrust: 0,
    afterburnerThreshold: 1,
    thrustSpeedFalloff: 0.55,
    thrustSpeedRef: 85,
    thrustFactorMin: 0.15,
    thrustFactorMax: 1.15,
    thrustAltitudeExp: 0,
    cl0: 0.24,
    clAlpha: 5.2,
    clFlaps: 0.45,
    stallAoaRad: 16 * DEG2RAD,
    stallFalloffRate: 2.4,
    stallMinFactor: 0.25,
    stallDragCoeff: 0.35,
    cd0: 0.042,
    cdFlaps: 0.045,
    cdAirbrake: 0,
    inducedK: 0.054,
    sideForceCoeff: 0.75,
    waveDragMachStart: 2,
    waveDragCoeff: 0,
    qDynRef: 420,
    groundElevSpeedStart: 14,
    groundElevSpeedSpan: 14,
    groundPitchTorque: 1.8,
    groundMaxPitchRad: 0.23,
    alphaTrimBase: 0.024,
    alphaTrimSpan: 0.09,
    pitchAuth: 1.95,
    pitchStab: 2.3,
    pitchDamp: 3.5,
    rollAuth: 2.8,
    dihedral: 0.14,
    rollDamp: 4.1,
    yawAuth: 1.2,
    yawStab: 2.9,
    bankYawCoupling: 0.32,
    yawDamp: 3.2,
    maxG: null,
    brakeMu: 0.36,
    maxSafeDescentMps: 7.5,
    assistSoftBankRad: 28 * DEG2RAD,
    assistMaxBankRad: 38 * DEG2RAD,
    assistSoftPitchRad: 12 * DEG2RAD,
    assistMaxPitchRad: 18 * DEG2RAD,
    assistAoaProtectDeg: 13,
    assistAoaProtectSpanDeg: 3,
    chaseDist: Math.hypot(3.1, 11.2),
    chaseElev: Math.atan2(3.1, 11.2),
    cockpitEye: [0, 0.46, -0.50],
    cockpitBasePitch: -6.5 * DEG2RAD,
    shadowRadius: 3.8,
    windAudioRefKt: 110,
    missileHardpoints: [],
    turretMount: null,
    gunCapacity: 0,
    flareCapacity: 0,
    flareDispensers: [],
    fuelCapacityKg: 160,
    fuelBurnIdleKgPerSec: 0.025,
    fuelBurnMaxDryKgPerSec: 0.45,
    fuelBurnAbKgPerSec: 0,
    canAerialRefuel: false,
    profile: {
      fullName: 'Skyhawk 172',
      role: 'Light Piston Trainer & Water Bomber',
      classTag: 'PISTON · PROP',
      tagline: 'Forgiving high-wing trainer built for bush strips, canyon runs, and firefighting water drops.',
      handlingTip: 'Rotate cleanly around 55 kt with 1 flap notch (F). Press 8 for Fire Ops or catch the 3-wire challenge.',
      ratings: { speed: 24, agility: 52, thrust: 22, range: 64 },
    },
  },
  {
    id: 'float',
    group: 'prop',
    hudLabel: 'BEAVER FLOAT',
    vtolMaxNozzleDeg: 0,
    vtolHoverThrust: 0,
    vtolRcsPitchAuth: 0,
    vtolRcsRollAuth: 0,
    vtolRcsYawAuth: 0,
    mass: 1650,
    wingArea: 23.2,
    groundEffectSpan: 14.6,
    gearHeight: 1.75,
    maxThrust: 6100,
    afterburnerThrust: 0,
    afterburnerThreshold: 1,
    thrustSpeedFalloff: 0.5,
    thrustSpeedRef: 90,
    thrustFactorMin: 0.2,
    thrustFactorMax: 1.15,
    thrustAltitudeExp: 0,
    cl0: 0.3,
    clAlpha: 5.5,
    clFlaps: 0.56,
    stallAoaRad: 17 * DEG2RAD,
    stallFalloffRate: 2.2,
    stallMinFactor: 0.28,
    stallDragCoeff: 0.36,
    cd0: 0.048,
    cdFlaps: 0.05,
    cdAirbrake: 0,
    inducedK: 0.05,
    sideForceCoeff: 0.78,
    waveDragMachStart: 2,
    waveDragCoeff: 0,
    qDynRef: 420,
    groundElevSpeedStart: 13,
    groundElevSpeedSpan: 14,
    groundPitchTorque: 1.85,
    groundMaxPitchRad: 0.23,
    alphaTrimBase: 0.024,
    alphaTrimSpan: 0.09,
    pitchAuth: 1.9,
    pitchStab: 2.4,
    pitchDamp: 3.6,
    rollAuth: 2.65,
    dihedral: 0.16,
    rollDamp: 4.1,
    yawAuth: 1.25,
    yawStab: 3.0,
    bankYawCoupling: 0.32,
    yawDamp: 3.3,
    maxG: null,
    brakeMu: 0.32,
    maxSafeDescentMps: 8.5,
    assistSoftBankRad: 28 * DEG2RAD,
    assistMaxBankRad: 40 * DEG2RAD,
    assistSoftPitchRad: 13 * DEG2RAD,
    assistMaxPitchRad: 19 * DEG2RAD,
    assistAoaProtectDeg: 14,
    assistAoaProtectSpanDeg: 3,
    chaseDist: Math.hypot(3.3, 12.2),
    chaseElev: Math.atan2(3.3, 12.2),
    cockpitEye: [0, 0.50, -0.50],
    cockpitBasePitch: -6.5 * DEG2RAD,
    shadowRadius: 4.4,
    windAudioRefKt: 115,
    missileHardpoints: [],
    turretMount: null,
    gunCapacity: 0,
    flareCapacity: 0,
    flareDispensers: [],
    fuelCapacityKg: 260,
    fuelBurnIdleKgPerSec: 0.035,
    fuelBurnMaxDryKgPerSec: 0.65,
    fuelBurnAbKgPerSec: 0,
    canAerialRefuel: false,
    canWaterLand: true,
    profile: {
      fullName: 'Beaver Floatplane',
      role: 'Amphibious Bush & Maritime Patrol',
      classTag: 'AMPHIBIOUS · FLOAT',
      tagline: 'Twin-pontoon utility bush plane capable of landing on open ocean straits and skimming firefighting refills.',
      handlingTip: 'Touch down gently on water (< 75 kt) to scoop and taxi across the strait, or use flaps (F) on short strips.',
      ratings: { speed: 28, agility: 56, thrust: 32, range: 72 },
    },
  },
  {
    id: 'jet',
    group: 'fighter',
    hudLabel: 'F-16 JET',
    vtolMaxNozzleDeg: 0,
    vtolHoverThrust: 0,
    vtolRcsPitchAuth: 0,
    vtolRcsRollAuth: 0,
    vtolRcsYawAuth: 0,
    mass: 9500,
    wingArea: 28.0,
    groundEffectSpan: 10.0,
    gearHeight: 1.55,
    maxThrust: 58000,
    afterburnerThrust: 64000,
    afterburnerThreshold: 0.8,
    thrustSpeedFalloff: 0.08,
    thrustSpeedRef: 420,
    thrustFactorMin: 0.85,
    thrustFactorMax: 1.12,
    thrustAltitudeExp: 0.65,
    cl0: 0.03,
    clAlpha: 3.8,
    clFlaps: 0.62,
    stallAoaRad: 24 * DEG2RAD,
    stallFalloffRate: 1.9,
    stallMinFactor: 0.3,
    stallDragCoeff: 0.42,
    cd0: 0.028,
    cdFlaps: 0.065,
    cdAirbrake: 0.11,
    inducedK: 0.11,
    sideForceCoeff: 0.85,
    waveDragMachStart: 0.8,
    waveDragCoeff: 0.032,
    qDynRef: 1800,
    groundElevSpeedStart: 36,
    groundElevSpeedSpan: 26,
    groundPitchTorque: 2.2,
    groundMaxPitchRad: 0.22,
    alphaTrimBase: 0.008,
    alphaTrimSpan: 0.08,
    pitchAuth: 3.2,
    pitchStab: 2.6,
    pitchDamp: 3.8,
    rollAuth: 6.2,
    dihedral: 0.04,
    rollDamp: 4.6,
    yawAuth: 1.5,
    yawStab: 3.4,
    bankYawCoupling: 0.22,
    yawDamp: 3.6,
    maxG: 9.0,
    brakeMu: 0.54,
    maxSafeDescentMps: 8.5,
    assistSoftBankRad: 52 * DEG2RAD,
    assistMaxBankRad: 68 * DEG2RAD,
    assistSoftPitchRad: 28 * DEG2RAD,
    assistMaxPitchRad: 42 * DEG2RAD,
    assistAoaProtectDeg: 19,
    assistAoaProtectSpanDeg: 5,
    chaseDist: Math.hypot(3.6, 15.2),
    chaseElev: Math.atan2(3.6, 15.2),
    cockpitEye: [0, 0.76, -2.68],
    cockpitBasePitch: -3.8 * DEG2RAD,
    shadowRadius: 4.9,
    windAudioRefKt: 420,
    missileHardpoints: [
      { offset: [-5.08, 0.02, 1.15], railDrop: false },
      { offset: [5.08, 0.02, 1.15], railDrop: false },
      { offset: [-3.35, -0.22, 1.05], railDrop: true },
      { offset: [3.35, -0.22, 1.05], railDrop: true },
      { offset: [-2.25, -0.24, 0.75], railDrop: true },
      { offset: [2.25, -0.24, 0.75], railDrop: true },
    ],
    turretMount: [0, 0.72, -0.35],
    gunCapacity: 180,
    flareCapacity: 12,
    flareDispensers: [
      [-0.52, -0.28, 3.45],
      [0.52, -0.28, 3.45],
    ],
    fuelCapacityKg: 3100,
    fuelBurnIdleKgPerSec: 0.25,
    fuelBurnMaxDryKgPerSec: 11.5,
    fuelBurnAbKgPerSec: 19.5,
    canAerialRefuel: true,
    profile: {
      fullName: 'Viper F-16',
      role: 'Supersonic Multirole Fighter',
      classTag: 'SUPERSONIC · JET',
      tagline: 'High-G fly-by-wire air superiority fighter armed with AIM-9 missiles, dorsal cannon, and flares.',
      handlingTip: 'Push past 80% throttle for afterburner. Press Tab to designate targets, Space for AIM-9, and 5 for flares.',
      ratings: { speed: 84, agility: 96, thrust: 82, range: 54 },
    },
  },
  {
    id: 'hornet',
    group: 'fighter',
    hudLabel: 'F/A-18E',
    defaultAirfieldId: 'CVN',
    vtolMaxNozzleDeg: 0,
    vtolHoverThrust: 0,
    vtolRcsPitchAuth: 0,
    vtolRcsRollAuth: 0,
    vtolRcsYawAuth: 0,
    mass: 14600,
    wingArea: 46.5,
    groundEffectSpan: 13.6,
    gearHeight: 1.72,
    maxThrust: 106000,
    afterburnerThrust: 90000,
    afterburnerThreshold: 0.8,
    thrustSpeedFalloff: 0.07,
    thrustSpeedRef: 430,
    thrustFactorMin: 0.86,
    thrustFactorMax: 1.15,
    thrustAltitudeExp: 0.62,
    cl0: 0.04,
    clAlpha: 4.1,
    clFlaps: 0.72,
    stallAoaRad: 32 * DEG2RAD,
    stallFalloffRate: 1.4,
    stallMinFactor: 0.36,
    stallDragCoeff: 0.38,
    cd0: 0.026,
    cdFlaps: 0.068,
    cdAirbrake: 0.13,
    inducedK: 0.095,
    sideForceCoeff: 0.9,
    waveDragMachStart: 0.82,
    waveDragCoeff: 0.028,
    qDynRef: 1850,
    groundElevSpeedStart: 34,
    groundElevSpeedSpan: 24,
    groundPitchTorque: 2.3,
    groundMaxPitchRad: 0.23,
    alphaTrimBase: 0.01,
    alphaTrimSpan: 0.08,
    pitchAuth: 3.4,
    pitchStab: 2.8,
    pitchDamp: 3.9,
    rollAuth: 5.8,
    dihedral: 0.03,
    rollDamp: 4.5,
    yawAuth: 1.75,
    yawStab: 3.6,
    bankYawCoupling: 0.2,
    yawDamp: 3.8,
    maxG: 8.0,
    brakeMu: 0.62,
    maxSafeDescentMps: 10.5,
    assistSoftBankRad: 54 * DEG2RAD,
    assistMaxBankRad: 70 * DEG2RAD,
    assistSoftPitchRad: 30 * DEG2RAD,
    assistMaxPitchRad: 44 * DEG2RAD,
    assistAoaProtectDeg: 26,
    assistAoaProtectSpanDeg: 5,
    chaseDist: Math.hypot(3.9, 16.5),
    chaseElev: Math.atan2(3.9, 16.5),
    cockpitEye: [0, 0.84, -3.1],
    cockpitBasePitch: -3.6 * DEG2RAD,
    shadowRadius: 6.2,
    windAudioRefKt: 430,
    missileHardpoints: [
      { offset: [-6.3, 0.04, 1.35], railDrop: false },
      { offset: [6.3, 0.04, 1.35], railDrop: false },
      { offset: [-4.1, -0.24, 1.05], railDrop: true },
      { offset: [4.1, -0.24, 1.05], railDrop: true },
      { offset: [-2.75, -0.26, 0.72], railDrop: true },
      { offset: [2.75, -0.26, 0.72], railDrop: true },
    ],
    turretMount: [0, 0.68, -0.55],
    gunCapacity: 240,
    flareCapacity: 16,
    flareDispensers: [
      [-0.68, -0.28, 3.85],
      [0.68, -0.28, 3.85],
    ],
    fuelCapacityKg: 6780,
    fuelBurnIdleKgPerSec: 0.4,
    fuelBurnMaxDryKgPerSec: 16.0,
    fuelBurnAbKgPerSec: 28.5,
    canAerialRefuel: true,
    profile: {
      fullName: 'F/A-18E Super Hornet',
      role: 'Carrier Strike Fighter · Top Gun',
      classTag: 'CARRIER · STRIKE',
      tagline: 'Twin-engine naval strike fighter with extreme high-AoA authority, carrier tailhook, 6 AIM-9 rails, and dual F414 afterburners.',
      handlingTip: 'Launch off CVN-71 with full afterburner. High-AoA LERX powers through steep canyon turns; drop flaps on final for 3-wire traps.',
      ratings: { speed: 88, agility: 94, thrust: 92, range: 76 },
    },
  },
  {
    id: 'vtol',
    group: 'fighter',
    hudLabel: 'F-35B VTOL',
    defaultAirfieldId: 'CVN',
    vtolMaxNozzleDeg: 90,
    vtolHoverThrust: 155000,
    vtolRcsPitchAuth: 2.35,
    vtolRcsRollAuth: 3.1,
    vtolRcsYawAuth: 1.85,
    mass: 13400,
    wingArea: 42.7,
    groundEffectSpan: 10.7,
    gearHeight: 1.65,
    maxThrust: 82000,
    afterburnerThrust: 72000,
    afterburnerThreshold: 0.8,
    thrustSpeedFalloff: 0.09,
    thrustSpeedRef: 410,
    thrustFactorMin: 0.84,
    thrustFactorMax: 1.12,
    thrustAltitudeExp: 0.65,
    cl0: 0.04,
    clAlpha: 3.7,
    clFlaps: 0.68,
    stallAoaRad: 25 * DEG2RAD,
    stallFalloffRate: 1.8,
    stallMinFactor: 0.34,
    stallDragCoeff: 0.4,
    cd0: 0.031,
    cdFlaps: 0.068,
    cdAirbrake: 0.12,
    inducedK: 0.105,
    sideForceCoeff: 0.88,
    waveDragMachStart: 0.82,
    waveDragCoeff: 0.034,
    qDynRef: 1800,
    groundElevSpeedStart: 34,
    groundElevSpeedSpan: 24,
    groundPitchTorque: 2.2,
    groundMaxPitchRad: 0.22,
    alphaTrimBase: 0.01,
    alphaTrimSpan: 0.08,
    pitchAuth: 3.0,
    pitchStab: 2.7,
    pitchDamp: 3.9,
    rollAuth: 5.4,
    dihedral: 0.05,
    rollDamp: 4.5,
    yawAuth: 1.5,
    yawStab: 3.4,
    bankYawCoupling: 0.2,
    yawDamp: 3.6,
    maxG: 7.5,
    brakeMu: 0.58,
    maxSafeDescentMps: 9.0,
    assistSoftBankRad: 48 * DEG2RAD,
    assistMaxBankRad: 64 * DEG2RAD,
    assistSoftPitchRad: 26 * DEG2RAD,
    assistMaxPitchRad: 40 * DEG2RAD,
    assistAoaProtectDeg: 20,
    assistAoaProtectSpanDeg: 5,
    chaseDist: Math.hypot(3.8, 15.8),
    chaseElev: Math.atan2(3.8, 15.8),
    cockpitEye: [0, 0.82, -2.55],
    cockpitBasePitch: -3.5 * DEG2RAD,
    shadowRadius: 5.2,
    windAudioRefKt: 420,
    missileHardpoints: [
      { offset: [-5.12, 0.0, 1.3], railDrop: false },
      { offset: [5.12, 0.0, 1.3], railDrop: false },
      { offset: [-3.2, -0.25, 1.1], railDrop: true },
      { offset: [3.2, -0.25, 1.1], railDrop: true },
    ],
    turretMount: [0, 0.74, -0.25],
    gunCapacity: 150,
    flareCapacity: 12,
    flareDispensers: [
      [-0.56, -0.28, 3.6],
      [0.56, -0.28, 3.6],
    ],
    fuelCapacityKg: 3800,
    fuelBurnIdleKgPerSec: 0.3,
    fuelBurnMaxDryKgPerSec: 13.5,
    fuelBurnAbKgPerSec: 20.0,
    canAerialRefuel: true,
    profile: {
      fullName: 'Lightning F-35B',
      role: 'STOVL Carrier Strike Fighter',
      classTag: 'STOVL · CARRIER',
      tagline: 'Thrust-vectoring naval fighter launching off CVN-71 with vertical hover, gun, and Sidewinder pylons.',
      handlingTip: "Cycle nozzle angle with 9 (or ; / ') from 0° cruise to 45° short takeoff and 90° vertical carrier hover.",
      ratings: { speed: 78, agility: 84, thrust: 88, range: 62 },
    },
  },
  {
    id: 'blackbird',
    group: 'special',
    hudLabel: 'X-52 BLACKBIRD',
    vtolMaxNozzleDeg: 0,
    vtolHoverThrust: 0,
    vtolRcsPitchAuth: 0,
    vtolRcsRollAuth: 0,
    vtolRcsYawAuth: 0,
    mass: 24000,
    wingArea: 95.0,
    groundEffectSpan: 17.0,
    gearHeight: 1.85,
    maxThrust: 148000,
    afterburnerThrust: 210000,
    afterburnerThreshold: 0.72,
    thrustSpeedFalloff: -0.25,
    thrustSpeedRef: 700,
    thrustFactorMin: 0.9,
    thrustFactorMax: 1.55,
    thrustAltitudeExp: 0.22,
    cl0: 0.025,
    clAlpha: 3.1,
    clFlaps: 0.42,
    stallAoaRad: 22 * DEG2RAD,
    stallFalloffRate: 1.8,
    stallMinFactor: 0.35,
    stallDragCoeff: 0.36,
    cd0: 0.011,
    cdFlaps: 0.055,
    cdAirbrake: 0.095,
    inducedK: 0.085,
    sideForceCoeff: 0.85,
    waveDragMachStart: 1.12,
    waveDragCoeff: 0.0042,
    qDynRef: 2400,
    groundElevSpeedStart: 42,
    groundElevSpeedSpan: 28,
    groundPitchTorque: 2.0,
    groundMaxPitchRad: 0.2,
    alphaTrimBase: 0.01,
    alphaTrimSpan: 0.06,
    pitchAuth: 2.6,
    pitchStab: 2.8,
    pitchDamp: 3.9,
    rollAuth: 4.5,
    dihedral: 0.03,
    rollDamp: 4.8,
    yawAuth: 1.4,
    yawStab: 3.6,
    bankYawCoupling: 0.18,
    yawDamp: 3.8,
    maxG: 7.5,
    brakeMu: 0.56,
    maxSafeDescentMps: 8.5,
    assistSoftBankRad: 48 * DEG2RAD,
    assistMaxBankRad: 64 * DEG2RAD,
    assistSoftPitchRad: 24 * DEG2RAD,
    assistMaxPitchRad: 36 * DEG2RAD,
    assistAoaProtectDeg: 18,
    assistAoaProtectSpanDeg: 4,
    chaseDist: Math.hypot(4.2, 18.5),
    chaseElev: Math.atan2(4.2, 18.5),
    cockpitEye: [0, 0.92, -3.45],
    cockpitBasePitch: -3.2 * DEG2RAD,
    shadowRadius: 7.2,
    windAudioRefKt: 520,
    missileHardpoints: [],
    turretMount: null,
    gunCapacity: 0,
    flareCapacity: 16,
    flareDispensers: [
      [-1.1, -0.25, 5.2],
      [1.1, -0.25, 5.2],
    ],
    fuelCapacityKg: 9200,
    fuelBurnIdleKgPerSec: 0.65,
    fuelBurnMaxDryKgPerSec: 22.0,
    fuelBurnAbKgPerSec: 34.0,
    canAerialRefuel: true,
    secret: true,
    profile: {
      fullName: 'X-52 Blackbird',
      role: 'High-Altitude Mach 3+ Recon Prototype',
      classTag: 'HYPERSONIC · RECON',
      tagline: 'Classified twin-ramjet Area 52 testbed engineered for stratospheric cruise beyond Mach 3.',
      handlingTip: 'Climb above 10,000 ft in afterburner for peak Mach. Unarmed—use flares (5) and raw velocity to evade.',
      ratings: { speed: 100, agility: 64, thrust: 100, range: 94 },
    },
  },
];

export const DEFAULT_AIRCRAFT: AircraftDef = AIRCRAFT[0];

const AIRCRAFT_BY_ID: Record<AircraftId, AircraftDef> = {
  prop: AIRCRAFT[0],
  float: AIRCRAFT[1],
  jet: AIRCRAFT[2],
  hornet: AIRCRAFT[3],
  vtol: AIRCRAFT[4],
  blackbird: AIRCRAFT[5],
};

export function getAircraftDef(id: AircraftId): AircraftDef {
  return Object.hasOwn(AIRCRAFT_BY_ID, id) ? AIRCRAFT_BY_ID[id] : DEFAULT_AIRCRAFT;
}

export function isJetClass(id: AircraftId): boolean {
  return id === 'jet' || id === 'hornet' || id === 'vtol' || id === 'blackbird';
}

export function isWaterBomberCapable(id: AircraftId): boolean {
  return id === 'prop' || Boolean(AIRCRAFT_BY_ID[id].canWaterLand);
}

export function isArmedAircraft(id: AircraftId): boolean {
  const ac = AIRCRAFT_BY_ID[id];
  return ac.missileHardpoints.length > 0 || ac.turretMount !== null;
}

export function computeThrottleSplit(
  aircraft: AircraftDef,
  throttle: number,
): { dryFrac: number; abFrac: number } {
  const t = clampFinite(throttle, 0, 1, 0);
  if (aircraft.afterburnerThrust > 0 && aircraft.afterburnerThreshold > 0 && aircraft.afterburnerThreshold < 1) {
    return {
      dryFrac: clampFinite(t / aircraft.afterburnerThreshold, 0, 1, 0),
      abFrac: clampFinite((t - aircraft.afterburnerThreshold) / (1 - aircraft.afterburnerThreshold), 0, 1, 0),
    };
  }
  return { dryFrac: t, abFrac: 0 };
}

/** Computes instantaneous fuel burn rate (kg/s) for an aircraft at the given throttle [0..1]. */
export function computeFuelBurnKgPerSec(aircraft: AircraftDef, throttle: number): number {
  const { dryFrac, abFrac } = computeThrottleSplit(aircraft, throttle);
  return (
    aircraft.fuelBurnIdleKgPerSec +
    dryFrac * (aircraft.fuelBurnMaxDryKgPerSec - aircraft.fuelBurnIdleKgPerSec) +
    abFrac * aircraft.fuelBurnAbKgPerSec
  );
}

/** Resolves default departure index when switching to an aircraft (e.g., F-35B -> CVN-71, non-jet off deck -> VLY). */
export function resolveDefaultDepartureIndex(
  aircraft: AircraftDef,
  currentAirfieldIdx: number,
  carrierIdx: number,
): number {
  if (aircraft.defaultAirfieldId === 'CVN') return carrierIdx;
  if (!Number.isInteger(currentAirfieldIdx) || currentAirfieldIdx < 0 || currentAirfieldIdx > carrierIdx) return 0;
  if (!isJetClass(aircraft.id) && currentAirfieldIdx >= carrierIdx) return 0;
  return currentAirfieldIdx;
}

function formatThrustSpec(ac: AircraftDef): string {
  const dryKn = ac.maxThrust / 1000;
  if (ac.afterburnerThrust > 0) {
    const abKn = (ac.maxThrust + ac.afterburnerThrust) / 1000;
    return `${Math.round(dryKn)}/${Math.round(abKn)} kN AB`;
  }
  return `${dryKn < 10 ? dryKn.toFixed(1) : Math.round(dryKn)} kN`;
}

/** Returns pilot briefing card metadata for an aircraft, redacting secret aircraft until unlocked. */
export function getAircraftBriefing(ac: AircraftDef, unlocked: boolean): AircraftBriefing {
  if (ac.secret && !unlocked) {
    return {
      id: ac.id,
      locked: true,
      hudLabel: 'CLASSIFIED',
      fullName: 'CLASSIFIED PROTOTYPE',
      role: 'AREA 52 · CLEARANCE REQUIRED',
      classTag: 'RESTRICTED',
      tagline:
        'Encrypted flight dossier. Locate the unmarked desert strip in the far southwest archipelago or enter transponder clearance 0051.',
      handlingTip: 'Unlock via Area 52 discovery in Free Flight or dial SQK 0051 on the transponder.',
      ratings: { speed: 0, agility: 0, thrust: 0, range: 0 },
      specs: [
        { label: 'MASS', value: '??? KG' },
        { label: 'THRUST', value: 'CLASSIFIED' },
        { label: 'FUEL', value: '??? KG' },
        { label: 'LIMIT', value: 'RESTRICTED' },
      ],
      badges: ['CLASSIFIED', 'AREA 52', 'SQUAWK 0051'],
    };
  }

  const badges: string[] = [];
  if (ac.missileHardpoints.length > 0) badges.push(`AIM-9 × ${ac.missileHardpoints.length}`);
  if (ac.gunCapacity > 0) badges.push(`GUN × ${ac.gunCapacity}`);
  if (ac.flareCapacity > 0) badges.push(`FLARES × ${ac.flareCapacity}`);
  if (ac.vtolMaxNozzleDeg > 0) badges.push(`STOVL 0-${ac.vtolMaxNozzleDeg}°`);
  if (ac.defaultAirfieldId === 'CVN') badges.push('CARRIER OPS');
  if (ac.canWaterLand) badges.push('WATER LANDING');
  if (isWaterBomberCapable(ac.id)) badges.push('WATER BOMBER');
  if (ac.canAerialRefuel) badges.push('AERIAL REFUEL');
  if (ac.afterburnerThrust > 0) badges.push('AFTERBURNER');
  if (ac.id === 'blackbird') badges.push('MACH 3+ RECON');

  return {
    id: ac.id,
    locked: false,
    hudLabel: ac.hudLabel,
    fullName: ac.profile.fullName,
    role: ac.profile.role,
    classTag: ac.profile.classTag,
    tagline: ac.profile.tagline,
    handlingTip: ac.profile.handlingTip,
    ratings: ac.profile.ratings,
    specs: [
      { label: 'MASS', value: `${Math.round(ac.mass).toLocaleString('en-US')} KG` },
      { label: 'THRUST', value: formatThrustSpec(ac) },
      { label: 'FUEL', value: `${Math.round(ac.fuelCapacityKg).toLocaleString('en-US')} KG` },
      {
        label: 'LIMIT',
        value: ac.maxG !== null ? `MAX ${ac.maxG.toFixed(1)}G` : `STALL ${Math.round(ac.stallAoaRad * RAD2DEG)}°`,
      },
    ],
    badges,
  };
}
