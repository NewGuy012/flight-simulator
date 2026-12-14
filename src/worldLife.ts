import { Vector3 } from 'three';
import { isWaterBomberCapable } from './aircraft';
import type { EjectionState } from './ejection';
import { resetFirefighting, type FirefightingState } from './firefighting';
import { clamp, wrapAngleRad } from './math';
import type { FlightState } from './physics';
import { awardCustomStunt, type StuntEvent, type StuntTracker } from './stunts';
import { getTerrainHeight } from './terrain';

export interface VesselState {
  readonly id: string;
  readonly kind: 'ferry' | 'freighter' | 'sailboat';
  readonly cx: number;
  readonly cz: number;
  readonly rx: number;
  readonly rz: number;
  readonly angularSpeed: number;
  phase: number;
  readonly position: Vector3;
  headingRad: number;
}

export interface BalloonState {
  readonly cx: number;
  readonly cz: number;
  readonly baseAltM: number;
  readonly colorHex: number;
  readonly festivalOnly: boolean;
  phase: number;
  readonly position: Vector3;
  burnerActive: boolean;
  active: boolean;
}

export interface WhalePodState {
  readonly x: number;
  readonly z: number;
  phase: 'submerged' | 'breaching';
  timerSec: number;
  breachFrac: number;
  readonly breachDurationSec: number;
  readonly cooldownSec: number;
  readonly headingRad: number;
  breachPeakEmitted: boolean;
}

export interface SarHeloState {
  phase: 'dormant' | 'inbound' | 'hovering' | 'hoisting' | 'rescued';
  readonly position: Vector3;
  headingRad: number;
  rotorPhase: number;
  hoverTimerSec: number;
  hoistTimerSec: number;
  hoistFrac: number;
}

export interface SleighCameoState {
  active: boolean;
  emittedThisNight: boolean;
  readonly position: Vector3;
  headingRad: number;
  timerSec: number;
}

export interface FreeFlightDispatch {
  readonly kind: 'distress-flare' | 'spot-fire' | 'balloon-festival';
  readonly label: string;
  readonly position: Vector3;
  timerSec: number;
  flareAccSec: number;
}

export type WorldLifeEvent =
  | { readonly type: 'whale-breach'; readonly position: Vector3; readonly nearby: boolean }
  | { readonly type: 'distress-flare'; readonly position: Vector3 }
  | { readonly type: 'dispatch-started'; readonly kind: FreeFlightDispatch['kind']; readonly label: string }
  | { readonly type: 'dispatch-completed'; readonly kind: FreeFlightDispatch['kind']; readonly label: string }
  | { readonly type: 'sar-inbound' }
  | { readonly type: 'sar-hoisting' }
  | { readonly type: 'sar-rescued' }
  | { readonly type: 'sleigh-cameo' };

export interface WorldLifeState {
  elapsedSec: number;
  vessels: VesselState[];
  balloons: BalloonState[];
  whales: WhalePodState[];
  sar: SarHeloState;
  sleigh: SleighCameoState;
  dispatch: FreeFlightDispatch | null;
  dispatchCooldownSec: number;
  balloonFestivalTimerSec: number;
}

const VESSEL_SPECS: readonly {
  id: string;
  kind: VesselState['kind'];
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  speed: number;
  phase: number;
}[] = [
  { id: 'ferry-1', kind: 'ferry', cx: 2020, cz: 220, rx: 110, rz: 950, speed: 0.016, phase: 0.4 },
  { id: 'freighter-1', kind: 'freighter', cx: 1400, cz: 2100, rx: 900, rz: 380, speed: -0.011, phase: 1.9 },
  { id: 'sail-1', kind: 'sailboat', cx: 350, cz: 1950, rx: 320, rz: 160, speed: 0.024, phase: 0.8 },
  { id: 'sail-2', kind: 'sailboat', cx: -1450, cz: 1650, rx: 320, rz: 220, speed: -0.022, phase: 3.6 },
];

const BALLOON_SPECS: readonly [number, number, number, number, boolean][] = [
  [-920, -480, 190, 0xef4444, false],
  [-1180, 120, 235, 0xf59e0b, false],
  [-740, 420, 210, 0x3b82f6, false],
  [2120, -2180, 220, 0x10b981, false],
  [2480, -1620, 260, 0xa855f7, false],
  [-480, -960, 240, 0xec4899, false],
  [650, -350, 200, 0xf97316, true],
  [820, -180, 245, 0x22d3ee, true],
  [520, -510, 230, 0xfacc15, true],
  [740, -640, 265, 0x4ade80, true],
];

export const WHALE_POD_SPOTS: readonly { readonly x: number; readonly z: number; readonly headingRad: number }[] = [
  { x: -1700, z: -1800, headingRad: 0.65 },
  { x: 1650, z: 1550, headingRad: -2.1 },
];

function syncVesselPose(v: VesselState): void {
  const x = v.cx + Math.cos(v.phase) * v.rx;
  const z = v.cz + Math.sin(v.phase) * v.rz;
  const vx = -Math.sin(v.phase) * v.rx * v.angularSpeed;
  const vz = Math.cos(v.phase) * v.rz * v.angularSpeed;
  v.position.set(x, 0.2, z);
  v.headingRad = wrapAngleRad(Math.atan2(vx, -vz));
}

const _sarDelta = new Vector3();

export function createWorldLifeState(): WorldLifeState {
  const vessels: VesselState[] = VESSEL_SPECS.map((s) => {
    const v: VesselState = {
      id: s.id,
      kind: s.kind,
      cx: s.cx,
      cz: s.cz,
      rx: s.rx,
      rz: s.rz,
      angularSpeed: s.speed,
      phase: s.phase,
      position: new Vector3(),
      headingRad: 0,
    };
    syncVesselPose(v);
    return v;
  });

  const balloons: BalloonState[] = BALLOON_SPECS.map(([cx, cz, baseAltM, colorHex, festivalOnly], i) => {
    const groundY = Math.max(0, getTerrainHeight(cx, cz));
    const y = Math.max(groundY + 85, baseAltM);
    return {
      cx,
      cz,
      baseAltM: y,
      colorHex,
      festivalOnly,
      phase: i * 1.15,
      position: new Vector3(cx, y, cz),
      burnerActive: i % 2 === 0,
      active: !festivalOnly,
    };
  });

  return {
    elapsedSec: 0,
    vessels,
    balloons,
    whales: WHALE_POD_SPOTS.map((spot, i) => ({
      x: spot.x,
      z: spot.z,
      phase: 'submerged' as const,
      timerSec: i === 0 ? 8 : 21,
      breachFrac: 0,
      breachDurationSec: 3.8,
      cooldownSec: i === 0 ? 32 : 38,
      headingRad: spot.headingRad,
      breachPeakEmitted: false,
    })),
    sar: {
      phase: 'dormant',
      position: new Vector3(),
      headingRad: 0,
      rotorPhase: 0,
      hoverTimerSec: 0,
      hoistTimerSec: 0,
      hoistFrac: 0,
    },
    sleigh: {
      active: false,
      emittedThisNight: false,
      position: new Vector3(),
      headingRad: Math.PI * 0.5,
      timerSec: 0,
    },
    dispatch: null,
    dispatchCooldownSec: 65,
    balloonFestivalTimerSec: 0,
  };
}

export function resetWorldLife(wl: WorldLifeState): void {
  wl.elapsedSec = 0;
  for (let i = 0; i < wl.vessels.length; i++) {
    wl.vessels[i].phase = VESSEL_SPECS[i].phase;
    syncVesselPose(wl.vessels[i]);
  }
  for (let i = 0; i < wl.balloons.length; i++) {
    const b = wl.balloons[i];
    b.phase = i * 1.15;
    b.active = !b.festivalOnly;
    b.position.set(b.cx, b.baseAltM, b.cz);
  }
  for (let i = 0; i < wl.whales.length; i++) {
    const w = wl.whales[i];
    w.phase = 'submerged';
    w.timerSec = i === 0 ? 8 : 21;
    w.breachFrac = 0;
    w.breachPeakEmitted = false;
  }
  wl.sar.phase = 'dormant';
  wl.sar.hoverTimerSec = 0;
  wl.sar.hoistTimerSec = 0;
  wl.sar.hoistFrac = 0;
  wl.sleigh.active = false;
  wl.sleigh.emittedThisNight = false;
  wl.dispatch = null;
  wl.dispatchCooldownSec = 65;
  wl.balloonFestivalTimerSec = 0;
}

export function stepWorldLife(
  wl: WorldLifeState,
  state: FlightState,
  dt: number,
  opts: {
    eject?: EjectionState;
    firefighting?: FirefightingState;
    activeMission: boolean;
    isNight: boolean;
    monthZeroIndexed?: number;
    stunts?: StuntTracker;
    stuntEvents?: StuntEvent[];
  },
  outEvents?: WorldLifeEvent[],
): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  wl.elapsedSec += dt;

  // 1. Vessels along deep coastal shipping channels
  for (const v of wl.vessels) {
    v.phase = wrapAngleRad(v.phase + v.angularSpeed * dt);
    syncVesselPose(v);
  }

  // 2. Hot-air balloons drifting gently
  if (wl.balloonFestivalTimerSec > 0) {
    wl.balloonFestivalTimerSec = Math.max(0, wl.balloonFestivalTimerSec - dt);
  }
  for (const b of wl.balloons) {
    b.active = !b.festivalOnly || wl.balloonFestivalTimerSec > 0;
    if (!b.active) continue;
    b.phase += dt * 0.25;
    const x = b.cx + Math.sin(b.phase * 0.6) * 110;
    const z = b.cz + Math.cos(b.phase * 0.45) * 90;
    const bob = Math.sin(b.phase * 1.4) * 18;
    const groundY = Math.max(0, getTerrainHeight(x, z));
    b.position.set(x, Math.max(groundY + 70, b.baseAltM + bob), z);
    b.burnerActive = Math.cos(b.phase * 1.4) > 0.2;
  }

  // 3. Breaching Humpback Whales
  for (const w of wl.whales) {
    if (w.phase === 'submerged') {
      w.timerSec -= dt;
      if (w.timerSec <= 0) {
        w.phase = 'breaching';
        w.timerSec = 0;
        w.breachFrac = 0;
        w.breachPeakEmitted = false;
      }
    } else {
      w.timerSec += dt;
      w.breachFrac = clamp(w.timerSec / w.breachDurationSec, 0, 1);
      if (!w.breachPeakEmitted && w.breachFrac >= 0.35) {
        w.breachPeakEmitted = true;
        const nearby = Math.hypot(state.position.x - w.x, state.position.z - w.z) <= 2200;
        outEvents?.push({ type: 'whale-breach', position: new Vector3(w.x, 1, w.z), nearby });
      }
      if (w.timerSec >= w.breachDurationSec) {
        w.phase = 'submerged';
        w.timerSec = w.cooldownSec;
        w.breachFrac = 0;
      }
    }

    if (
      w.phase === 'breaching' &&
      opts.stunts &&
      !state.onGround &&
      !state.crashed &&
      !state.pilotless &&
      state.airspeedKnots <= 190 &&
      state.altitudeFeet <= 900 &&
      Math.hypot(state.position.x - w.x, state.position.z - w.z) <= 550
    ) {
      awardCustomStunt(opts.stunts, 'whale-watcher', 'WHALE WATCHER', 'STRAIT POD', 250, 30, opts.stuntEvents);
    }
  }

  // 4. Coast Guard SAR Rescue Helicopter
  const eject = opts.eject;
  if (!eject || eject.phase === 'none') {
    wl.sar.phase = 'dormant';
    wl.sar.hoistFrac = 0;
  } else {
    wl.sar.rotorPhase = (wl.sar.rotorPhase + dt * 28) % (Math.PI * 2);
    if (wl.sar.phase === 'dormant' && eject.phase === 'landed') {
      wl.sar.phase = 'inbound';
      const sx = eject.pilotPos.x + 620;
      const sz = eject.pilotPos.z + 580;
      const minStartY = Math.max(0, getTerrainHeight(sx, sz)) + 25;
      wl.sar.position.set(sx, Math.max(minStartY, eject.pilotPos.y + 85), sz);
      wl.sar.hoverTimerSec = 0;
      wl.sar.hoistTimerSec = 0;
      wl.sar.hoistFrac = 0;
      outEvents?.push({ type: 'sar-inbound' });
    } else if (wl.sar.phase === 'inbound') {
      const targetY = eject.pilotPos.y + 18;
      const dx = eject.pilotPos.x - wl.sar.position.x;
      const dy = targetY - wl.sar.position.y;
      const dz = eject.pilotPos.z - wl.sar.position.z;
      const dist = Math.hypot(dx, dy, dz);
      wl.sar.headingRad = wrapAngleRad(Math.atan2(dx, -dz));
      if (dist <= 8) {
        wl.sar.phase = 'hovering';
        wl.sar.hoverTimerSec = 1.4;
      } else {
        const speed = dist > 120 ? 64 : Math.max(12, dist * 0.75);
        _sarDelta.set(dx, dy, dz).divideScalar(dist);
        wl.sar.position.addScaledVector(_sarDelta, Math.min(dist, speed * dt));
        const minClearY = Math.max(0, getTerrainHeight(wl.sar.position.x, wl.sar.position.z)) + 16;
        if (wl.sar.position.y < minClearY) wl.sar.position.y = minClearY;
      }
    } else if (wl.sar.phase === 'hovering') {
      wl.sar.position.set(eject.pilotPos.x, eject.pilotPos.y + 18, eject.pilotPos.z);
      wl.sar.hoverTimerSec -= dt;
      if (wl.sar.hoverTimerSec <= 0) {
        wl.sar.phase = 'hoisting';
        wl.sar.hoistTimerSec = 0;
        outEvents?.push({ type: 'sar-hoisting' });
      }
    } else if (wl.sar.phase === 'hoisting') {
      wl.sar.position.set(eject.pilotPos.x, eject.pilotPos.y + 18, eject.pilotPos.z);
      wl.sar.hoistTimerSec += dt;
      wl.sar.hoistFrac = Math.sin(clamp(wl.sar.hoistTimerSec / 4.0, 0, 1) * Math.PI);
      if (wl.sar.hoistTimerSec >= 4.0) {
        wl.sar.phase = 'rescued';
        wl.sar.hoistFrac = 0;
        outEvents?.push({ type: 'sar-rescued' });
      }
    } else if (wl.sar.phase === 'rescued') {
      // Bank gently away after pickup
      wl.sar.position.x += Math.sin(wl.sar.headingRad) * 28 * dt;
      wl.sar.position.y += 6 * dt;
      wl.sar.position.z -= Math.cos(wl.sar.headingRad) * 28 * dt;
      const minDepY = Math.max(0, getTerrainHeight(wl.sar.position.x, wl.sar.position.z)) + 20;
      if (wl.sar.position.y < minDepY) wl.sar.position.y = minDepY;
    }
  }

  // 5. December night sleigh cameo
  const month = opts.monthZeroIndexed ?? new Date().getMonth();
  if (month === 11 && opts.isNight) {
    if (!wl.sleigh.active && !wl.sleigh.emittedThisNight && !state.onGround && !state.crashed) {
      wl.sleigh.active = true;
      wl.sleigh.emittedThisNight = true;
      wl.sleigh.timerSec = 18;
      wl.sleigh.position.set(state.position.x - 1400, Math.max(420, state.position.y + 140), state.position.z - 650);
      outEvents?.push({ type: 'sleigh-cameo' });
    } else if (wl.sleigh.active) {
      wl.sleigh.timerSec -= dt;
      wl.sleigh.position.x += 175 * dt;
      wl.sleigh.position.y += Math.sin(wl.elapsedSec * 2.2) * 5 * dt;
      if (wl.sleigh.timerSec <= 0) {
        wl.sleigh.active = false;
      }
    }
  } else {
    wl.sleigh.active = false;
    if (!opts.isNight) wl.sleigh.emittedThisNight = false;
  }

  // 6. Spontaneous Free-Flight Dispatches
  const clearActiveDispatch = (): void => {
    if (wl.dispatch?.kind === 'spot-fire' && opts.firefighting?.active) {
      resetFirefighting(opts.firefighting, { active: false });
    }
    if (wl.dispatch?.kind === 'balloon-festival') {
      wl.balloonFestivalTimerSec = 0;
    }
    wl.dispatch = null;
  };

  if (opts.activeMission || state.crashed || state.pilotless) {
    clearActiveDispatch();
    return;
  }

  if (wl.dispatch) {
    wl.dispatch.timerSec -= dt;
    if (wl.dispatch.kind === 'distress-flare') {
      const sail = wl.vessels[2];
      wl.dispatch.position.copy(sail.position);
      wl.dispatch.flareAccSec += dt;
      if (wl.dispatch.flareAccSec >= 6.0) {
        wl.dispatch.flareAccSec = 0;
        outEvents?.push({ type: 'distress-flare', position: sail.position.clone() });
      }
      if (!state.onGround && Math.hypot(state.position.x - sail.position.x, state.position.z - sail.position.z) <= 360) {
        const label = wl.dispatch.label;
        wl.dispatch = null;
        wl.dispatchCooldownSec = 95;
        outEvents?.push({ type: 'dispatch-completed', kind: 'distress-flare', label });
        return;
      }
    } else if (wl.dispatch.kind === 'spot-fire') {
      if ((opts.firefighting?.extinguishedCount ?? 0) >= 1) {
        const label = wl.dispatch.label;
        clearActiveDispatch();
        wl.dispatchCooldownSec = 95;
        outEvents?.push({ type: 'dispatch-completed', kind: 'spot-fire', label });
        return;
      }
    } else if (wl.dispatch.kind === 'balloon-festival') {
      if (!state.onGround && Math.hypot(state.position.x - wl.dispatch.position.x, state.position.z - wl.dispatch.position.z) <= 650) {
        const label = wl.dispatch.label;
        wl.dispatch = null;
        wl.dispatchCooldownSec = 95;
        outEvents?.push({ type: 'dispatch-completed', kind: 'balloon-festival', label });
        return;
      }
    }

    if (wl.dispatch && wl.dispatch.timerSec <= 0) {
      clearActiveDispatch();
      wl.dispatchCooldownSec = 85;
    }
    return;
  }

  if (!state.onGround) {
    wl.dispatchCooldownSec -= dt;
    if (wl.dispatchCooldownSec <= 0) {
      wl.dispatchCooldownSec = 110;
      const roll = Math.abs(Math.sin(wl.elapsedSec * 1.73));
      if (isWaterBomberCapable(state.aircraftId) && roll < 0.45 && opts.firefighting && !opts.firefighting.active) {
        resetFirefighting(opts.firefighting, { active: true, initialLoadFrac: 1, fireIds: ['fire-vly-south'] });
        const f = opts.firefighting.fires[0];
        wl.dispatch = {
          kind: 'spot-fire',
          label: 'SPOT BRUSHFIRE',
          position: new Vector3(f ? f.x : 560, f ? f.y : 20, f ? f.z : 720),
          timerSec: 120,
          flareAccSec: 0,
        };
      } else if (roll < 0.72) {
        const sail = wl.vessels[2];
        wl.dispatch = {
          kind: 'distress-flare',
          label: 'SAILBOAT DISTRESS',
          position: sail.position.clone(),
          timerSec: 105,
          flareAccSec: 5.5,
        };
      } else {
        wl.balloonFestivalTimerSec = 95;
        wl.dispatch = {
          kind: 'balloon-festival',
          label: 'BALLOON FESTIVAL',
          position: new Vector3(680, 230, -400),
          timerSec: 95,
          flareAccSec: 0,
        };
      }
      outEvents?.push({ type: 'dispatch-started', kind: wl.dispatch.kind, label: wl.dispatch.label });
    }
  }
}
