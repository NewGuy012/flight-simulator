import { Vector3 } from 'three';
import type { AmbientState } from './ambient';
import { sampleFireUpdraftMps, type FirefightingState } from './firefighting';
import { clamp, smoothstep, wrapPositive } from './math';
import { sampleStormWindAndFog, type StormCellState } from './storm';
import { MT_PYRE_POS } from './terrain';

interface WeatherPreset {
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
    label: 'CALM',
    baseWind: new Vector3(0, 0, 0),
    gustAmp: 0,
    thermalPeakMps: 0,
    fogScale: 1.0,
    cloudDropM: 0,
  },
  {
    label: '8KT HDW',
    baseWind: new Vector3(0, 0, 4.1),
    gustAmp: 0,
    thermalPeakMps: 0,
    fogScale: 1.0,
    cloudDropM: 0,
  },
  {
    label: '15KT XW',
    baseWind: new Vector3(-7.7, 0, 1.5),
    gustAmp: 0,
    thermalPeakMps: 0,
    fogScale: 1.0,
    cloudDropM: 0,
  },
  {
    label: 'THERMALS',
    baseWind: new Vector3(-3.0, 0, 2.4),
    gustAmp: 2.0,
    thermalPeakMps: 4.5,
    fogScale: 1.0,
    cloudDropM: 0,
  },
  {
    label: 'LOW FOG',
    baseWind: new Vector3(-5.2, 0, 2.0),
    gustAmp: 1.5,
    thermalPeakMps: 0,
    fogScale: 3.4,
    cloudDropM: 145,
  },
  {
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

const _stormEnvScratch = { rainIntensity: 0, fogBoost: 1 };

/** Deterministic natural strombolian cycle + full eruption boost at Mt. Pyre caldera. */
export function sampleVolcanoActivity(
  elapsedSec: number,
  erupting: boolean,
): { intensity: number; burstFrac: number; ashRate: number } {
  if (erupting) {
    return { intensity: 1, burstFrac: 1, ashRate: 1 };
  }
  const t = Number.isFinite(elapsedSec) ? elapsedSec : 0;
  const periodSec = 34;
  const cycle = wrapPositive(t, periodSec) / periodSec;
  const burstFrac = cycle >= 0.66 && cycle <= 0.94 ? Math.sin(((cycle - 0.66) / 0.28) * Math.PI) : 0;
  return {
    intensity: clamp(0.28 + 0.56 * burstFrac + 0.06 * Math.sin(t * 0.9), 0.2, 0.9),
    burstFrac,
    ashRate: 0.35 + 0.55 * burstFrac,
  };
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
  const safeElapsed = Number.isFinite(elapsedSec) ? elapsedSec : 0;
  outWind.copy(preset.baseWind);

  if (preset.gustAmp > 0) {
    outWind.x += Math.sin(safeElapsed * 0.43 + pos.z * 0.001) * preset.gustAmp;
    outWind.z += Math.cos(safeElapsed * 0.31 + pos.x * 0.001) * preset.gustAmp * 0.65;
  }

  let thermalStrength = 0;
  if (preset.thermalPeakMps > 0 && ambient && pos.y >= 30 && pos.y <= THERMAL_CEILING_M) {
    const altFade = clamp((pos.y - 30) / 60, 0, 1) * clamp((THERMAL_CEILING_M - pos.y) / 140, 0, 1);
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
    const vAct = sampleVolcanoActivity(safeElapsed, erupting);
    const radial = 1 - smoothstep(0, MT_PYRE_POS.craterRadius * 1.15, pyreDist);
    const altFrac = 1 - smoothstep(460, 1500, pos.y);
    volcanoUpdraft = radial * altFrac;
    const burstWeight = Math.max(erupting ? 1 : 0, vAct.burstFrac * 0.6);
    outWind.y += volcanoUpdraft * (14.0 + 14.0 * burstWeight);
    if (erupting || vAct.burstFrac > 0.15) {
      const turb = erupting ? 1 : vAct.burstFrac * 0.65;
      outWind.x += Math.sin(safeElapsed * 5.2 + pos.z * 0.03) * 4.5 * volcanoUpdraft * turb;
      outWind.z += Math.cos(safeElapsed * 4.7 + pos.x * 0.03) * 4.5 * volcanoUpdraft * turb;
    }
  }

  // High-altitude Jet Stream river & Clear-Air Turbulence (present across all presets)
  if (pos.y > JET_STREAM_MIN_M) {
    const jetFrac = smoothstep(JET_STREAM_MIN_M, 2600, pos.y) * (1 - smoothstep(5400, 8200, pos.y));
    if (jetFrac > 0) {
      outWind.x += 22.0 * jetFrac + Math.sin(safeElapsed * 2.6 + pos.z * 0.004) * 3.1 * jetFrac;
      outWind.z += -9.0 * jetFrac + Math.cos(safeElapsed * 2.2 + pos.x * 0.004) * 2.7 * jetFrac;
      outWind.y += Math.sin(safeElapsed * 3.8 + (pos.x + pos.z) * 0.005) * 2.2 * jetFrac;
    }
  }

  if (storm && (storm.active || storm.offshoreActive)) {
    sampleStormWindAndFog(storm, pos, safeElapsed, outWind, _stormEnvScratch);
  }

  return Math.max(thermalStrength, fireUpdraft, volcanoUpdraft);
}
