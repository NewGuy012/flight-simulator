import { describe, expect, test } from 'bun:test';
import { computeIlsGuidance, formatHeadingDeg } from '../src/hud';
import { createInitialState, GEAR_HEIGHT } from '../src/physics';
import { AIRFIELDS, getRunwayNumber } from '../src/terrain';

describe('heading & runway formatting', () => {
  test('formats compass headings in aviation 001..360 convention', () => {
    expect(formatHeadingDeg(0)).toBe('360');
    expect(formatHeadingDeg(360)).toBe('360');
    expect(formatHeadingDeg(359.7)).toBe('360');
    expect(formatHeadingDeg(0.4)).toBe('360');
    expect(formatHeadingDeg(0.6)).toBe('001');
    expect(formatHeadingDeg(90)).toBe('090');
    expect(formatHeadingDeg(-1)).toBe('359');
  });

  test('computes runway designators for primary and reciprocal headings', () => {
    expect(getRunwayNumber(0)).toBe('36');
    expect(getRunwayNumber(180)).toBe('18');
    expect(getRunwayNumber(90)).toBe('09');
    expect(getRunwayNumber(270)).toBe('27');
  });
});

describe('bidirectional ILS guidance', () => {
  test('guides primary Runway 36 approach at VLY with accurate LOC and GS signs', () => {
    const vly = AIRFIELDS[0];
    const state = createInitialState(vly);
    state.onGround = false;
    state.headingDeg = 358;

    // 1000m before aiming point (aimZ = +460 -> z = +1460), right of centerline (+35m), on 3° glidepath
    const approachDist = 1000;
    const onSlopeY = vly.elevation + GEAR_HEIGHT + approachDist * Math.tan((3 * Math.PI) / 180);
    state.position.set(35, onSlopeY, 460 + approachDist);

    const ils = computeIlsGuidance(state, vly);
    expect(ils.visible).toBe(true);
    expect(ils.showGlideslope).toBe(true);
    expect(ils.runwayNumber).toBe('36');
    // Right of centerline -> needle deflects left (< 0, fly left)
    expect(ils.locPx).toBeLessThan(-5);
    // On 3° glideslope -> near 0
    expect(Math.abs(ils.gsPx)).toBeLessThan(0.5);

    // Higher than 3° -> needle deflects down (> 0, fly down)
    state.position.y = onSlopeY + 20;
    expect(computeIlsGuidance(state, vly).gsPx).toBeGreaterThan(10);

    // Lower than 3° -> needle deflects up (< 0, fly up)
    state.position.y = onSlopeY - 20;
    expect(computeIlsGuidance(state, vly).gsPx).toBeLessThan(-10);
  });

  test('guides reciprocal Runway 18 approach at VLY with non-inverted LOC and valid GS', () => {
    const vly = AIRFIELDS[0];
    const state = createInitialState(vly);
    state.onGround = false;
    state.headingDeg = 180; // Southbound into Runway 18

    // 1000m north of RWY 18 aiming point (z = -460 -> z = -1460)
    // x = +35 is East, which is LEFT of centerline when facing South -> needle must deflect RIGHT (> 0)
    const approachDist = 1000;
    const onSlopeY = vly.elevation + GEAR_HEIGHT + approachDist * Math.tan((3 * Math.PI) / 180);
    state.position.set(35, onSlopeY, -460 - approachDist);

    const ils = computeIlsGuidance(state, vly);
    expect(ils.visible).toBe(true);
    expect(ils.showGlideslope).toBe(true);
    expect(ils.runwayNumber).toBe('18');
    expect(ils.locPx).toBeGreaterThan(5);
    expect(Math.abs(ils.gsPx)).toBeLessThan(0.5);

    // Passing beyond the aiming point hides glideslope while keeping localizer smooth
    state.position.set(0, vly.elevation + GEAR_HEIGHT + 15, 0);
    const overRunway = computeIlsGuidance(state, vly);
    expect(overRunway.visible).toBe(true);
    expect(overRunway.showGlideslope).toBe(false);
    expect(Math.abs(overRunway.locPx)).toBeLessThan(0.5);
  });

  test('supports rotated airfield RDG Runway 09 and reciprocal Runway 27', () => {
    const rdg = AIRFIELDS[1];
    const state = createInitialState(rdg);
    state.onGround = false;

    // RWY 09 (Eastbound): aim point is cx - 360 + 140 = cx - 220; 800m west -> cx - 1020
    const approachDist = 800;
    const onSlopeY = rdg.elevation + GEAR_HEIGHT + approachDist * Math.tan((3 * Math.PI) / 180);
    state.headingDeg = 90;
    state.position.set(rdg.cx - 220 - approachDist, onSlopeY, rdg.cz + 30); // South = right of RWY 09
    const rwy09 = computeIlsGuidance(state, rdg);
    expect(rwy09.runwayNumber).toBe('09');
    expect(rwy09.showGlideslope).toBe(true);
    expect(rwy09.locPx).toBeLessThan(-5); // Right of centerline -> fly left
    expect(Math.abs(rwy09.gsPx)).toBeLessThan(0.5);

    // RWY 27 (Westbound): aim point is cx + 220; 800m east -> cx + 1020
    state.headingDeg = 270;
    state.position.set(rdg.cx + 220 + approachDist, onSlopeY, rdg.cz + 30); // South = left of RWY 27
    const rwy27 = computeIlsGuidance(state, rdg);
    expect(rwy27.runwayNumber).toBe('27');
    expect(rwy27.showGlideslope).toBe(true);
    expect(rwy27.locPx).toBeGreaterThan(5); // Left of centerline -> fly right
    expect(Math.abs(rwy27.gsPx)).toBeLessThan(0.5);
  });
});
