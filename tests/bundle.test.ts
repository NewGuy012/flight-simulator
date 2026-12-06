import { describe, expect, test } from 'bun:test';

describe('HTML & bundle contract', () => {
  test('every HUD and canvas element ID queried in src exists in index.html', async () => {
    const [html, hudSrc, mainSrc] = await Promise.all([
      Bun.file('index.html').text(),
      Bun.file('src/hud.ts').text(),
      Bun.file('src/main.ts').text(),
    ]);

    const ids = new Set<string>();
    for (const match of hudSrc.matchAll(/getEl(?:<[^>]+>)?\('([^']+)'\)/g)) {
      ids.add(match[1]);
    }
    for (const match of mainSrc.matchAll(/getElementById\('([^']+)'\)/g)) {
      ids.add(match[1]);
    }

    expect(ids.size).toBeGreaterThan(15);
    for (const id of ids) {
      expect(html).toContain(`id="${id}"`);
    }
  });

  test('HUD exposes grouped controls legend and sound-off toggle button', async () => {
    const html = await Bun.file('index.html').text();

    expect(html).toContain('<button type="button" id="hud-sfx"');
    expect(html).toContain('SOUND: OFF');
    for (const category of ['FLIGHT', 'AIRCRAFT', 'WEAPONS', 'CAMERA', 'WORLD', 'SIM']) {
      expect(html).toContain(`<span class="help-cat">${category}</span>`);
    }
  });

  test('Bun bundles index.html for production with zero errors', async () => {
    const result = await Bun.build({
      entrypoints: ['index.html'],
      minify: true,
    });
    expect(result.success).toBe(true);
    expect(result.outputs.length).toBeGreaterThanOrEqual(2);
  });
});
