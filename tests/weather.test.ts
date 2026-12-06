import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { createAmbientState } from '../src/ambient';
import { createInitialState, stepPhysics } from '../src/physics';
import { AIRFIELDS } from '../src/terrain';
import { sampleLocalWind, WEATHER_PRESETS } from '../src/weather';

const [VLY] = AIRFIELDS;

describe('dynamic weather, gusts, and hawk-marked thermals', () => {
  test('exposes 5 weather presets including THERMALS and LOW FOG', () => {
    expect(WEATHER_PRESETS.length).toBe(5);
    expect(WEATHER_PRESETS.map((p) => p.label)).toEqual([
      'CALM',
      '8KT HDW',
      '15KT XW',
      'THERMALS',
      'LOW FOG',
    ]);
    const fog = WEATHER_PRESETS[4];
    expect(fog.fogScale).toBeGreaterThan(2.5);
    expect(fog.cloudDropM).toBeGreaterThan(100);
  });

  test('produces strong upward thermal lift inside hawk flock columns and boosts Skyhawk climb', () => {
    const ambient = createAmbientState();
    const hawkFlock = ambient.flocks.find((f) => f.kind === 'hawk');
    expect(hawkFlock).toBeDefined();

    const thermals = WEATHER_PRESETS[3];
    const windInThermal = new Vector3();
    const strengthInside = sampleLocalWind(
      thermals,
      5,
      new Vector3(hawkFlock!.center.x, 300, hawkFlock!.center.z),
      ambient,
      windInThermal,
    );
    expect(strengthInside).toBeGreaterThan(0.8);
    expect(windInThermal.y).toBeGreaterThan(3.5);

    const windFar = new Vector3();
    const strengthOutside = sampleLocalWind(thermals, 5, new Vector3(-3000, 300, 3000), ambient, windFar);
    expect(strengthOutside).toBe(0);
    expect(windFar.y).toBe(0);

    // Compare idle-glide Skyhawk sink rate in calm air vs inside hawk thermal
    const calmPlane = createInitialState(VLY, 'prop');
    const thermalPlane = createInitialState(VLY, 'prop');
    for (const p of [calmPlane, thermalPlane]) {
      p.onGround = false;
      p.position.set(hawkFlock!.center.x, 320, hawkFlock!.center.z);
      p.velocity.set(0, 0, -45);
    }

    const input = { pitch: 0, roll: 0, yaw: 0, throttle: 0.2, flaps: 0, brake: false, trim: 0 };
    const calmWind = new Vector3();
    for (let i = 0; i < 180; i++) {
      stepPhysics(calmPlane, input, 1 / 120, { wind: calmWind });
      sampleLocalWind(thermals, i / 120, thermalPlane.position, ambient, windInThermal);
      stepPhysics(thermalPlane, input, 1 / 120, { wind: windInThermal });
    }
    expect(thermalPlane.position.y).toBeGreaterThan(calmPlane.position.y + 2.5);
  });
});
