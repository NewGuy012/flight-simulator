export type DiscoveryCategory = 'aerobatics' | 'expedition' | 'secrets';

interface DiscoveryEntry {
  readonly id: string;
  readonly title: string;
  readonly points: number;
  readonly category: DiscoveryCategory;
  readonly hint: string;
}

export const DISCOVERY_CATALOG: readonly DiscoveryEntry[] = [
  // Aerobatics (10)
  {
    id: 'barrel-roll',
    title: 'Barrel Roll',
    points: 100,
    category: 'aerobatics',
    hint: 'Roll 360° in flight — chain three fast for a bonus.',
  },
  {
    id: 'full-loop',
    title: 'Full Loop',
    points: 150,
    category: 'aerobatics',
    hint: 'Pull smoothly vertical through a 360° loop.',
  },
  {
    id: 'inverted-pass',
    title: 'Inverted Pass',
    points: 150,
    category: 'aerobatics',
    hint: 'Hold wings upside-down below 1,000 ft AGL for 2.5 s.',
  },
  {
    id: 'wave-skimmer',
    title: 'Wave Skimmer',
    points: 120,
    category: 'aerobatics',
    hint: 'Skim below 45 ft over the open strait for 3.0 s.',
  },
  {
    id: 'mach-boom',
    title: 'Sonic Boom',
    points: 200,
    category: 'aerobatics',
    hint: 'Accelerate a jet past Mach 1.0 in flight.',
  },
  {
    id: 'wingman-ace',
    title: 'Wingman Ace',
    points: 250,
    category: 'aerobatics',
    hint: 'Hold close formation alongside VIPER-2 for 10 s.',
  },
  {
    id: 'polaroid',
    title: 'Foreign Relations',
    points: 450,
    category: 'aerobatics',
    hint: 'Fly inverted within 65 m directly above VIPER-2 or a bandit.',
  },
  {
    id: 'bridge-thread',
    title: 'Needle Thread',
    points: 350,
    category: 'aerobatics',
    hint: 'Thread underneath the East Strait Suspension Bridge.',
  },
  {
    id: 'arch-thread',
    title: 'Arch Runner',
    points: 400,
    category: 'aerobatics',
    hint: 'Fly cleanly through the Coastal Sea Arch SE of Ridge Strip.',
  },
  {
    id: 'dam-skim',
    title: 'Dam Skim',
    points: 350,
    category: 'aerobatics',
    hint: 'Buzz low and fast across the Sentinel Falls Hydro Dam spillway.',
  },

  // Expedition (12)
  {
    id: 'tower-buzz',
    title: 'Tower Buzz',
    points: 150,
    category: 'expedition',
    hint: 'Buzz low and fast past Valley Control Tower.',
  },
  {
    id: 'carrier-buzz',
    title: 'Pri-Fly Spill',
    points: 200,
    category: 'expedition',
    hint: 'Streak low and fast across the CVN-71 flight deck.',
  },
  {
    id: 'hangar-park',
    title: 'Hangar Parking',
    points: 150,
    category: 'expedition',
    hint: 'Taxi safely inside Valley Hangar 2 and come to a stop.',
  },
  {
    id: 'hangar-thread',
    title: 'Barnstormer',
    points: 400,
    category: 'expedition',
    hint: 'Fly straight through the open-ended outer SW Blimp Hangar.',
  },
  {
    id: 'rig-touchdown',
    title: 'Rig Touchdown',
    points: 400,
    category: 'expedition',
    hint: 'Land and stop cleanly on the Deepwater Rig Alpha helipad.',
  },
  {
    id: 'skyline-pad',
    title: 'Skyline Pad',
    points: 350,
    category: 'expedition',
    hint: 'Land and stop cleanly on the South Bay Bayview Tower rooftop helipad.',
  },
  {
    id: 'island-hopper',
    title: 'Island Hopper',
    points: 350,
    category: 'expedition',
    hint: 'Land and stop cleanly on an outer archipelago islet.',
  },
  {
    id: 'stratosphere',
    title: 'Stratosphere',
    points: 300,
    category: 'expedition',
    hint: 'Climb above 10,000 ft MSL into the jet stream.',
  },
  {
    id: 'off-the-chart',
    title: 'Off the Chart',
    points: 250,
    category: 'expedition',
    hint: 'Fly past 5.0 NM (9,260 m) out into the oceanic squall line.',
  },
  {
    id: 'eye-of-storm',
    title: 'Eye of the Storm',
    points: 400,
    category: 'expedition',
    hint: 'Penetrate a cyclone eyewall into the calm eye.',
  },
  {
    id: 'whale-watcher',
    title: 'Whale Watcher',
    points: 250,
    category: 'expedition',
    hint: 'Fly low and slow past breaching strait humpback whales.',
  },
  {
    id: 'chute-bullseye',
    title: 'Chute Bullseye',
    points: 300,
    category: 'expedition',
    hint: 'Steer a parachute onto a runway, carrier, frigate, roof, or rim.',
  },

  // Secrets (11)
  {
    id: 'secret-base',
    title: 'You Saw Nothing',
    points: 500,
    category: 'secrets',
    hint: 'Classified desert airbase tucked in the far southwest islands...',
  },
  {
    id: 'hangar-52',
    title: 'Black Project',
    points: 550,
    category: 'secrets',
    hint: 'Taxi inside Area 52 open-bay Hangar 52 and come to a stop.',
  },
  {
    id: 'sub-level-4',
    title: 'Sub-Level 4',
    points: 600,
    category: 'secrets',
    hint: 'Hover in VTOL or park with Clearance 0051 over Area 52 southern silo hatch.',
  },
  {
    id: 'janet-escort',
    title: 'JANET Escort',
    points: 400,
    category: 'secrets',
    hint: 'Hold close formation alongside unmarked commuter flight JANET-52.',
  },
  {
    id: 'monolith-contact',
    title: 'Full of Stars',
    points: 600,
    category: 'secrets',
    hint: 'Taxi near the Area 52 obsidian monolith under cover of night.',
  },
  {
    id: 'volcano-diver',
    title: 'Crater Diver',
    points: 350,
    category: 'secrets',
    hint: 'Drop down inside Mt. Pyre volcanic caldera in flight.',
  },
  {
    id: 'volcano-steam',
    title: 'Geothermal Steam',
    points: 300,
    category: 'secrets',
    hint: 'Drop firefighting water straight into Mt. Pyre crater.',
  },
  {
    id: 'volcano-eruption',
    title: 'Wake the Giant',
    points: 500,
    category: 'secrets',
    hint: 'Send a live AIM-9 into Mt. Pyre crater.',
  },
  {
    id: 'triangle-survivor',
    title: 'Signal Survivor',
    points: 450,
    category: 'secrets',
    hint: 'Enter the NW Bermuda anomaly core (>=75% strength) and escape intact.',
  },
  {
    id: 'window-wash',
    title: 'Unsolicited Wash',
    points: 350,
    category: 'secrets',
    hint: 'Drop seawater onto Valley Control Tower or CVN-71 Pri-Fly.',
  },
  {
    id: 'c172-trap',
    title: 'Wait... A Cessna?!',
    points: 600,
    category: 'secrets',
    hint: 'Land and stop a piston C172 safely on CVN-71 flight deck.',
  },
];

const DISCOVERY_POINTS = new Map<string, number>(DISCOVERY_CATALOG.map((d) => [d.id, d.points]));
const LOGBOOK_STORAGE_KEY = 'flight-sim-logbook';
const MAX_LOGBOOK_JSON_BYTES = 16_384;

export function getDiscoveryPoints(id: string): number {
  return DISCOVERY_POINTS.get(id) ?? 0;
}

export interface LogbookState {
  readonly unlockedIds: Set<string>;
  bestCombo: number;
  totalScore: number;
  area52Unlocked: boolean;
}

export function createLogbookState(): LogbookState {
  return {
    unlockedIds: new Set<string>(),
    bestCombo: 0,
    totalScore: 0,
    area52Unlocked: false,
  };
}

export function recordDiscovery(
  logbook: LogbookState,
  id: string,
  points: number,
  combo = 1,
): { unlockedNew: boolean } {
  if (!DISCOVERY_POINTS.has(id)) {
    return { unlockedNew: false };
  }
  const safePts = Number.isFinite(points) && points > 0 ? Math.min(100000, Math.round(points)) : 0;
  const safeCombo = Number.isFinite(combo) && combo > 0 ? Math.min(99, Math.round(combo)) : 1;
  logbook.totalScore = Math.min(10_000_000, logbook.totalScore + safePts);
  logbook.bestCombo = Math.max(logbook.bestCombo, safeCombo);

  const unlockedNew = !logbook.unlockedIds.has(id);
  logbook.unlockedIds.add(id);
  if (id === 'secret-base' || id === 'monolith-contact' || id === 'hangar-52' || id === 'sub-level-4') {
    logbook.area52Unlocked = true;
  }
  return { unlockedNew };
}

export function parseLogbookJson(raw: string | null): LogbookState {
  const out = createLogbookState();
  if (typeof raw !== 'string' || raw.length > MAX_LOGBOOK_JSON_BYTES || !raw.trim()) return out;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.unlockedIds)) {
      const rawIds = obj.unlockedIds as unknown[];
      const limit = Math.min(rawIds.length, DISCOVERY_CATALOG.length * 2);
      for (let i = 0; i < limit; i++) {
        const item = rawIds[i];
        if (typeof item === 'string' && DISCOVERY_POINTS.has(item)) {
          out.unlockedIds.add(item);
        }
      }
    }
    if (typeof obj.bestCombo === 'number' && Number.isFinite(obj.bestCombo) && obj.bestCombo >= 0) {
      out.bestCombo = Math.min(99, Math.round(obj.bestCombo));
    }
    if (typeof obj.totalScore === 'number' && Number.isFinite(obj.totalScore) && obj.totalScore >= 0) {
      out.totalScore = Math.min(10_000_000, Math.round(obj.totalScore));
    }
    out.area52Unlocked =
      obj.area52Unlocked === true ||
      out.unlockedIds.has('secret-base') ||
      out.unlockedIds.has('monolith-contact') ||
      out.unlockedIds.has('hangar-52') ||
      out.unlockedIds.has('sub-level-4');
  } catch {
    return createLogbookState();
  }
  return out;
}

function resolveDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadLogbook(storage?: Storage | null): LogbookState {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return createLogbookState();
  try {
    return parseLogbookJson(target.getItem(LOGBOOK_STORAGE_KEY));
  } catch {
    return createLogbookState();
  }
}

export function saveLogbook(logbook: LogbookState, storage?: Storage | null): void {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return;
  try {
    target.setItem(
      LOGBOOK_STORAGE_KEY,
      JSON.stringify({
        unlockedIds: [...logbook.unlockedIds],
        bestCombo: logbook.bestCombo,
        totalScore: logbook.totalScore,
        area52Unlocked: logbook.area52Unlocked,
      }),
    );
  } catch {
    // Private browsing or quota full
  }
}
