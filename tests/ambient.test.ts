import { describe, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import {
  createAmbientState,
  resetAmbient,
  stepAmbient,
  type AmbientEvent,
} from '../src/ambient';
import { RAD2DEG } from '../src/math';
import { createInitialState } from '../src/physics';
import { AIRFIELDS, findRunwayAt, getTerrainHeight } from '../src/terrain';

const [VLY] = AIRFIELDS;

describe('ambient air traffic & bird flocks', () => {
  test('spawns 5 traffic aircraft and 7 flocks (56 birds) with safe terrain clearance across full orbits', () => {
    const ambient = createAmbientState();
    expect(ambient.enabled).toBe(true);
    expect(ambient.traffic.length).toBe(5);
    expect(ambient.flocks.length).toBe(7);

    const totalBirds = ambient.flocks.reduce((sum, f) => sum + f.birds.length, 0);
    expect(totalBirds).toBe(56);

    const player = createInitialState(VLY, 'prop');
    // Step through ~210 seconds in 1.5s increments to sweep full circuits
    for (let i = 0; i < 140; i++) {
      stepAmbient(ambient, player, 1.5);
      for (const t of ambient.traffic) {
        const groundY = Math.max(0, getTerrainHeight(t.position.x, t.position.z));
        expect(t.position.y).toBeGreaterThan(groundY + 75);
        expect(t.speedMps).toBeGreaterThan(30);
      }
      for (const flock of ambient.flocks) {
        expect(findRunwayAt(flock.center.x, flock.center.z)).toBeNull();
        for (const bird of flock.birds) {
          const groundY = Math.max(0, getTerrainHeight(bird.position.x, bird.position.z));
          expect(bird.position.y).toBeGreaterThanOrEqual(groundY + 13);
        }
      }
    }
  });

  test('traffic aircraft bank into turns and pulse strobes over 1.4s period', () => {
    const ambient = createAmbientState();
    const player = createInitialState(VLY, 'prop');

    const cwTraffic = ambient.traffic.find((t) => t.kind === 'ga-prop' && t.angularSpeed > 0);
    const ccwTraffic = ambient.traffic.find((t) => t.kind === 'ga-prop' && t.angularSpeed < 0);
    expect(cwTraffic).toBeDefined();
    expect(ccwTraffic).toBeDefined();

    stepAmbient(ambient, player, 0.1);
    expect(cwTraffic!.bankRad).toBeGreaterThan(0);
    expect(ccwTraffic!.bankRad).toBeLessThan(0);

    let sawStrobeOn = false;
    let sawStrobeOff = false;
    for (let i = 0; i < 40; i++) {
      stepAmbient(ambient, player, 0.04);
      if (cwTraffic!.strobeOn) sawStrobeOn = true;
      else sawStrobeOff = true;
    }
    expect(sawStrobeOn).toBe(true);
    expect(sawStrobeOff).toBe(true);
  });

  test('flying near a bird flock triggers scatter event, radial dispersion, and rapid flapping', () => {
    const ambient = createAmbientState();
    const flock = ambient.flocks[0];
    const baselineSpread =
      flock.birds.reduce((acc, b) => acc + b.position.distanceTo(flock.center), 0) / flock.birds.length;

    const jet = createInitialState(VLY, 'jet');
    jet.onGround = false;
    jet.position.copy(flock.center).add(new Vector3(45, 5, 0));

    const events: AmbientEvent[] = [];
    stepAmbient(ambient, jet, 0.05, events);

    expect(events.length).toBe(1);
    expect(events[0].type).toBe('flock-scatter');
    expect(events[0].kind).toBe(flock.kind);
    expect(ambient.flocksStartled).toBe(1);
    expect(flock.scatterTimer).toBeGreaterThan(2.0);

    // Let birds react for ~1.1s while moving away
    jet.position.add(new Vector3(0, 0, -600));
    for (let i = 0; i < 22; i++) {
      stepAmbient(ambient, jet, 0.05, events);
    }

    const scatteredSpread =
      flock.birds.reduce((acc, b) => acc + b.position.distanceTo(flock.center), 0) / flock.birds.length;
    expect(scatteredSpread).toBeGreaterThan(baselineSpread * 1.35);

    // Cooldown prevents event spam when staying inside trigger radius
    expect(events.length).toBe(1);
  });

  test('nearby explosion shockwave startles bird flocks', () => {
    const ambient = createAmbientState();
    const player = createInitialState(VLY, 'jet');
    const targetFlock = ambient.flocks[2];
    const blastPos = targetFlock.center.clone().add(new Vector3(200, 0, 0));

    const events: AmbientEvent[] = [];
    stepAmbient(ambient, player, 0.05, events, blastPos);

    expect(events.length).toBe(1);
    expect(events[0].kind).toBe(targetFlock.kind);
    expect(targetFlock.scatterTimer).toBeGreaterThan(2.0);
  });

  test('computes traffic proximity clock bearing and formation flight time', () => {
    const ambient = createAmbientState();
    const lead = ambient.traffic[4]; // patrol jet VIPER-2
    const wingman = createInitialState(VLY, 'jet');
    wingman.onGround = false;

    let leadHdgDeg = lead.headingRad * RAD2DEG;
    if (leadHdgDeg < 0) leadHdgDeg += 360;
    wingman.headingDeg = leadHdgDeg;

    // Place player 120m to lead's left so lead sits around 3 o'clock
    const rightX = Math.cos(lead.headingRad);
    const rightZ = Math.sin(lead.headingRad);
    wingman.position.set(
      lead.position.x - rightX * 120,
      lead.position.y - 10,
      lead.position.z - rightZ * 120,
    );

    stepAmbient(ambient, wingman, 0.02);
    expect(ambient.nearestTraffic).not.toBeNull();
    expect(ambient.nearestTraffic!.aircraft.id).toBe(lead.id);
    expect(ambient.nearestTraffic!.isFormation).toBe(true);
    expect(ambient.nearestTraffic!.clockPos).toBe(3);

    stepAmbient(ambient, wingman, 0.48);
    expect(ambient.formationTimeSec).toBeCloseTo(0.5, 4);

    // Disabling ambient traffic clears proximity and pauses simulation
    const savedX = lead.position.x;
    ambient.enabled = false;
    stepAmbient(ambient, wingman, 1.0);
    expect(ambient.nearestTraffic).toBeNull();
    expect(lead.position.x).toBe(savedX);

    ambient.enabled = true;
    resetAmbient(ambient);
    expect(ambient.formationTimeSec).toBe(0);
    expect(ambient.flocksStartled).toBe(0);
  });
});
