<div align="center">
  <img src="./logo.svg" alt="Flight Simulator Logo" width="88" height="88" />
  <h1>Flight Simulator</h1>
  <p>Ultra-slim 3D 6-DOF flight simulator powered by Bun and Three.js.</p>
  <p><strong>Live App:</strong> <a href="https://flight-simulator.juyoung-m-yoo.workers.dev/">https://flight-simulator.juyoung-m-yoo.workers.dev/</a></p>

  <p>
    <a href="https://flight-simulator.juyoung-m-yoo.workers.dev/"><img src="https://img.shields.io/badge/Live-Play_Now-f38020?style=for-the-badge&logo=cloudflareworkers&logoColor=white" alt="Play Live" /></a>
    <img src="https://img.shields.io/github/actions/workflow/status/NewGuy012/flight-simulator/ci.yml?style=for-the-badge&label=CI" alt="CI" />
    <img src="https://img.shields.io/badge/Bun-1.4+-000000?style=for-the-badge&logo=bun&logoColor=fbf0df" alt="Bun" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178c6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Three.js-WebGL-049ef4?style=for-the-badge&logo=threedotjs&logoColor=white" alt="Three.js" />
    <img src="https://img.shields.io/badge/Physics-6--DOF-0f766e?style=for-the-badge" alt="6-DOF Physics" />
  </p>

  <p>
    <img src="./screenshot.png" alt="Flight Simulator — F-35B Lightning II over Archipelago" width="840" />
  </p>
</div>

## Quick Start

> [!TIP]
> **The app is live now!** Fly directly in your browser at **[https://flight-simulator.juyoung-m-yoo.workers.dev/](https://flight-simulator.juyoung-m-yoo.workers.dev/)**, or clone and run it locally via Bun below.

```bash
bun install
bun run dev
```

## Controls

| Keys | Action | Keys | Action |
| :--- | :--- | :--- | :--- |
| `W` / `S` or `↑` / `↓` | Pitch down / up | `B` | Brakes / Airbrake (CVN catapult: hold + throttle, release) |
| `A` / `D` or `←` / `→` | Roll left / right | `Space` / `Enter` · `/` / `4` | Fire AIM-9 / Water drop (`C172`/`Beaver`) · Dorsal turret (`F-16`/`F/A-18E`/`F-35B`) |
| `Q` / `E` | Rudder left / right | `5` / `.` · `Backspace` | Deploy flares · Landed ground refuel/rearm (`TEXACO-1` aerial at 4,800 ft) |
| `Z` / `X`, `Ctrl` / `Shift`, `-` / `=`, `PgDn` / `PgUp`, Num `-` / `+` | Throttle (`>80%` AB; `X-52 >72%`) | `;` / `'` / `9` | Vector VTOL nozzle (`F-35B`) / Cycle `0°`/`45°`/`90°` |
| `[` / `]` (`\`) | Pitch trim (reset / level) | `8` · `0`×2 | Water bomber toggle/drop (`C172`/`Beaver`) · Zero-zero eject (`W`/`A`/`D`/`S`, `Space` chute) |
| `Drag` / `Scroll` · `Dbl`/`Right`/`Mid-Click` | Free-look / Zoom · Recenter | `J` / `U` (`Shift+U`) / `L` / `Y` (`Shift+Y`) | Aircraft (`C172`/`Beaver`/`F-16`/`F/A-18E`/`F-35B`/`X-52`) / Traffic & `VIPER-2` / Assist / Smoke & Palette |
| `C` / `1-3` / `6` | Cam (`Chase`/`Cockpit`/`Tower`) / Missile Cam | `T` (`Shift+T`) / `V` / `N` | Time (`Day`/`Sunset`/`Night`/`Live`) / Weather & Storm / Airfield & `CVN-71` |
| `F` / `R` / `P` (`Esc`) / `H` | Flaps / Reset / Pause / Help | `K` / `M` / `7` / `` ` `` | Graphics (`Simple` default) / Sound / Ghost & Trail / Emergency Drills |
| `O` / `Tab` / `G` (`Shift+G`, `+`/`-`, Arrows, `C`) / `F1` / `F2` | Missions / Target (`Shift+Tab` clear) / World Map (`Shift+G` HUD minimap, zoom, pan, center) / Clean View / Logbook (`SQK` in HUD dock) | `I` (`Space`, `,`/`.`, `←`/`→`, `Esc`) | 15s Flyby Replay (pause, speed, scrub, exit) |

Supports standard USB/Bluetooth gamepads (`Left Stick` pitch/roll, `Right Stick X` rudder yaw, `RT`/`LT` throttle, `A` brake/airbrake, `B` flaps, `LB` flares, `RB` fire missile, `X` switch aircraft, `Y` camera).

## Highlights

- **6 Distinct Aircraft**: Piston `C172 Skyhawk`, amphibious ocean-landing `Beaver Float`, supersonic Mach 1.25+ armed `F-16 Viper`, twin-engine carrier/high-AoA `F/A-18E Super Hornet`, STOVL hover `F-35B Lightning`, and secret Mach 3+ `X-52 Blackbird` (unlocked via Area 52 discovery or Transponder `SQK 0051`).
- **33-Entry Discovery Logbook & Stunt Combos (`F2`)**: Chain aerobatics up to `×5`, thread coastal bridges/sea arches/blimp hangars, skim Sentinel Falls Hydro Dam (`Dam Skim`), land on elevated helipads (`Rig Touchdown`, `Skyline Pad`), trigger volcano steam or AIM-9 eruptions at Mt. Pyre Caldera, explore the Area 52 desert military base (`R-4808N`, Hangar 52, Sub-Level 4 silo, Obsidian Monolith, and `JANET-52`), and enter special transponder squawks (`7700`, `7600`, `0051`, `1986`).
- **Living Archipelago, Civilization & Dynamic Skies**: South Bay skyline & container port, Sentinel Falls Dam, coastal passenger rail, ski gondola & outer fjord outposts; cruising cruise ship, ferry, freighter, trawlers, harbor tug & sailboats; drifting hot-air balloons, breaching strait whales, alpine tarns & creeks with bald/golden eagles, V-formation geese, valley elk, mountain goats, wolf packs & bears; Coast Guard SAR helicopter rescues, free-flight dispatches (plus a December-night sleigh cameo), `LIVE` solar cycle, G-squashing cockpit charms, celebratory fireworks, and Aurora Borealis under night/clear skies.

## Scripts

```bash
bun run dev      # Start local HMR dev server
bun test         # Run physics, controls, weapons, gameplay, navigation & app tests
bun check        # Strict TypeScript check
bun run lint     # Type-aware lint (zero warnings)
bun run build    # Build production bundle to dist/
bun run preview  # Preview production build locally with Wrangler
bun run deploy   # Build and deploy to Cloudflare Workers
```

## Architecture

New to the codebase? Read [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for a high-level overview of the system layers, module map, 120 Hz simulation loop, and engineering conventions.

---

`#flight-simulator` `#threejs` `#webgl` `#typescript` `#bun` `#6dof`
