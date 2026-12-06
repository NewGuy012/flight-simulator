import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

describe('HTML & bundle contract', () => {
  test('every HUD and canvas element ID queried in src exists in index.html', () => {
    const html = readFileSync('index.html', 'utf8');
    const hudSrc = readFileSync('src/hud.ts', 'utf8');
    const mainSrc = readFileSync('src/main.ts', 'utf8');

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

  test('Bun bundles index.html for production with zero errors', async () => {
    const result = await Bun.build({
      entrypoints: ['index.html'],
      minify: true,
    });
    expect(result.success).toBe(true);
    expect(result.outputs.length).toBeGreaterThanOrEqual(2);
  });
});
