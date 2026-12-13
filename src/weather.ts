import { Vector3 } from 'three';
import type { AmbientState } from './ambient';
import { sampleFireUpdraftMps, type FirefightingState } from './firefighting';
import { clamp, smoothstep } from './math';
import { sampleStormWindAndFog, type StormCellState } from './storm';
import { MT_PYRE_POS } from './terrain';

interface WeatherPreset {
  readonly id: string;
  readonly label: string;
  readonly baseWind: Vector3;
  readonly gustAmp: number;
  readonly thermalPeakMps: number;
  readonly fogScale: number;
  readonly cloudDropM: number;
  readonly hasStormCell?: boolean;
}

export const WEATHER_PRESETS: readonly WeatherPreset[] = [
  {
    id: 'calm',
    label: 'CALM',
    baseWind: new Vector3(0, 0, 0),
    gustAmp: 0,
    thermalPeakMps: 0,
    fogScale: 1.0,
    cloudDropM: 0,
  },
  {
    id: 'headwind',
    label: '8KT HDW',
    baseWind: new Vector3(0, 0, 4.1),
    gustAmp: 0,
    thermalPeakMps: 0,
    fogScale: 1.0,
    cloudDropM: 0,
  },
  {
    id: 'crosswind',
    label: '15KT XW',
    baseWind: new Vector3(-7.7, 0, 1.5),
    gustAmp: 0,
    thermalPeakMps: 0,
    fogScale: 1.0,
    cloudDropM: 0,
  },
  {
    id: 'thermals',
    label: 'THERMALS',
    baseWind: new Vector3(-3.0, 0, 2.4),
    gustAmp: 2.0,
    thermalPeakMps: 4.5,
    fogScale: 1.0,
    cloudDropM: 0,
  },
  {
    id: 'fog',
    label: 'LOW FOG',
    baseWind: new Vector3(-5.2, 0, 2.0),
    gustAmp: 1.5,
    thermalPeakMps: 0,
    fogScale: 3.4,
    cloudDropM: 145,
  },
  {
    id: 'storm',
    label: 'STORM CELL',
    baseWind: new Vector3(-6.2, 0, 3.0),
    gustAmp: 2.8,
    thermalPeakMps: 0,
    fogScale: 1.45,
    cloudDropM: 75,
    hasStormCell: true,
  },
];

const THERMAL_RADIUS_M = 340;
const THERMAL_CEILING_M = 820;
const JET_STREAM_MIN_M = 1800;
export const BERMUDA_CENTER = { x: -5200, z: -4800, radiusM: 1100 } as const;

export function sampleMagneticAnomaly(x: number, z: number): number {
  const d = Math.hypot(x - BERMUDA_CENTER.x, z - BERMUDA_CENTER.z);
  return 1 - smoothstep(320, BERMUDA_CENTER.radiusM, d);
}

export function sampleLocalWind(
  preset: WeatherPreset,
  elapsedSec: number,
  pos: Vector3,
  ambient: AmbientState | undefined,
  outWind: Vector3,
  firefighting?: FirefightingState,
  storm?: StormCellState,
  erupting = false,
): number {
  outWind.copy(preset.baseWind);

  if (preset.gustAmp > 0) {
    outWind.x += Math.sin(elapsedSec * 0.43 + pos.z * 0.001) * preset.gustAmp;
    outWind.z += Math.cos(elapsedSec * 0.31 + pos.x * 0.001) * preset.gustAmp * 0.65;
  }

  let thermalStrength = 0;
  if (preset.thermalPeakMps > 0 && ambient && pos.y >= 30 && pos.y <= THERMAL_CEILING_M) {
    const altFade =
      clamp((pos.y - 30) / 60, 0, 1) * clamp((THERMAL_CEILING_M - pos.y) / 140, 0, 1);
    const rSqMax = THERMAL_RADIUS_M * THERMAL_RADIUS_M;

    for (const flock of ambient.flocks) {
      if (flock.kind !== 'hawk') continue;
      const dx = pos.x - flock.center.x;
      const dz = pos.z - flock.center.z;
      const dSq = dx * dx + dz * dz;
      if (dSq >= rSqMax) continue;
      const radial = 1 - dSq / rSqMax;
      const strength = radial * radial * altFade;
      if (strength > thermalStrength) thermalStrength = strength;
    }

    outWind.y += thermalStrength * preset.thermalPeakMps;
  }

  const fireUpdraft = sampleFireUpdraftMps(firefighting, pos);
  if (fireUpdraft > 0) {
    outWind.y += fireUpdraft * 5.5;
  }

  const pyreDist = Math.hypot(pos.x - MT_PYRE_POS.x, pos.z - MT_PYRE_POS.z);
  let volcanoUpdraft = 0;
  if (pyreDist < MT_PYRE_POS.craterRadius * 1.15 && pos.y >= 150 && pos.y <= 1500) {
    const radial = 1 - smoothstep(0, MT_PYRE_POS.craterRadius * 1.15, pyreDist);
    const altFrac = 1 - smoothstep(460, 1500, pos.y);
    volcanoUpdraft = radial * altFrac;
    outWind.y += volcanoUpdraft * (erupting ? 28.0 : 14.0);
    if (erupting) {
      outWind.x += Math.sin(elapsedSec * 5.2 + pos.z * 0.03) * 4.5 * volcanoUpdraft;
      outWind.z += Math.cos(elapsedSec * 4.7 + pos.x * 0.03) * 4.5 * volcanoUpdraft;
    }
  }

  // High-altitude Jet Stream river & Clear-Air Turbulence (present across all presets)
  if (pos.y > JET_STREAM_MIN_M) {
    const jetFrac = smoothstep(JET_STREAM_MIN_M, 2600, pos.y) * (1 - smoothstep(5400, 8200, pos.y));
    if (jetFrac > 0) {
      outWind.x += 22.0 * jetFrac + Math.sin(elapsedSec * 2.6 + pos.z * 0.004) * 3.1 * jetFrac;
      outWind.z += -9.0 * jetFrac + Math.cos(elapsedSec * 2.2 + pos.x * 0.004) * 2.7 * jetFrac;
      outWind.y += Math.sin(elapsedSec * 3.8 + (pos.x + pos.z) * 0.005) * 2.2 * jetFrac;
    }
  }

  if (storm && (storm.active || storm.offshoreActive)) {
    sampleStormWindAndFog(storm, pos, elapsedSec, outWind);
  }

  return Math.max(thermalStrength, fireUpdraft, volcanoUpdraft);
}
