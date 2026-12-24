<div align="center">
  <img src="./logo.svg" alt="Flight Simulator Logo" width="88" height="88" />
  <h1>Flight Simulator</h1>
  <p>Browser-based 3D 6-DOF flight simulator powered by Bun, Three.js, and TypeScript.</p>

  <p>
    <a href="https://flight-simulator.juyoung-m-yoo.workers.dev/"><img src="https://img.shields.io/badge/Live-Play_Now-f38020?style=for-the-badge&logo=cloudflareworkers&logoColor=white" alt="Play Live" /></a>
    <img src="https://img.shields.io/github/actions/workflow/status/NewGuy012/flight-simulator/ci.yml?style=for-the-badge&label=CI" alt="CI" />
    <img src="https://img.shields.io/badge/Bun-1.5+-000000?style=for-the-badge&logo=bun&logoColor=fbf0df" alt="Bun" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178c6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Three.js-WebGL-049ef4?style=for-the-badge&logo=threedotjs&logoColor=white" alt="Three.js" />
  </p>

  <p>
    <img src="./screenshot.png" alt="Flight Simulator — F-35B Lightning II over Archipelago" width="840" />
  </p>
</div>

## Quick Start

Play directly in your browser at **[flight-simulator.juyoung-m-yoo.workers.dev](https://flight-simulator.juyoung-m-yoo.workers.dev/)**, or run locally with [Bun](https://bun.sh/):

```bash
bun install
bun run dev
```

## Features

- **6 Aircraft**: `Skyhawk 172` (trainer & water bomber), `Beaver Floatplane` (amphibious), `Viper F-16` (supersonic), `F/A-18E Super Hornet` (carrier strike), `Lightning F-35B` (STOVL hover), and an unlockable `X-52 Blackbird` (Mach 3+).
- **20 Missions & Free Flight**: Canyon runs, wildfire water drops, `CVN-71` carrier catapult launches & wire landings, `TEXACO-1` aerial refueling, and air-to-air combat.
- **Living World & Logbook (`F2`)**: Dynamic weather & storms, live day/night/aurora cycle, moving ships & alpine wildlife, stunt combos (`×5`), and 33 discoveries.
- **Zero-Asset Procedural Engine**: All 3D aircraft, cockpits, terrain, shaders, and Web Audio SFX are generated in TypeScript — plus 15s flyby replay (`I`) and mission ghosts (`7`).

## Controls

Press `H` in-game for the full interactive key reference.

| Action                           | Keys                                                                                   |
| :------------------------------- | :------------------------------------------------------------------------------------- |
| **Pitch / Roll / Yaw**           | `W` `S` / `A` `D` (or Arrow keys) / `Q` `E`                                            |
| **Throttle**                     | `X` / `Z` (also `Shift` / `Ctrl`, `=` / `-`, `PgUp` / `PgDn`) — afterburner `>80%`     |
| **Flaps / Brakes & Airbrake**    | `F` / `B` _(CVN catapult: hold `B` + full throttle, release)_                          |
| **Trim / VTOL Nozzle** (`F-35B`) | `[` `]` (`\` reset) · `;` `'` (`9` presets)                                            |
| **Fire AIM-9 / Water Drop**      | `Space` or `Enter` (`8` toggle/drop water bomber on `C172`/`Beaver`)                   |
| **Turret / Flares / Target**     | `/` or `4` (turret) · `5` or `.` (flares) · `Tab` (`Shift+Tab` clear)                  |
| **Refuel & Rearm / Eject**       | `Backspace` (when landed) · `0` × 2 (eject; `Space`/`Enter` chute)                     |
| **Camera & Free-Look**           | `C` or `1`–`3` (`6` missile cam) · `Drag` look · `Scroll` zoom · `Dbl/Right/Mid-Click` |
| **Missions / Map / Logbook**     | `O` / `G` (`Shift+G` minimap) / `F2` (Logbook)                                         |

- **Aircraft & World**: `J` aircraft · `N` departure / `CVN-71` · `T` time (`Shift+T` live) · `V` weather · `U` traffic (`Shift+U` `VIPER-2`)
- **Sim & Display**: `L` FBW assist · `K` graphics (`Simple`/`Advanced`) · `M` sound · `I` 15s replay · `7` ghost · `Y` smoke (`Shift+Y` color) · `` ` `` drills · `F1` clean HUD · `P`/`Esc` pause · `R` reset
- **Gamepad**: `Left Stick` pitch/roll · `Right Stick X` yaw · `RT`/`LT` throttle · `A` brake · `B` flaps · `LB` flares · `RB` missile · `X` aircraft · `Y` camera

## Scripts

```bash
bun run dev                  # Start local HMR dev server
bun fmt --no-script --check  # Verify code formatting
bun check --no-script        # Strict TypeScript type check
bun run lint                 # Type-aware lint (zero warnings)
bun test                     # Run headless unit & contract tests
bun run build                # Build production bundle to dist/ (+ _headers)
bun run preview              # Preview dist/ locally with Wrangler
bun run deploy               # Build and deploy to Cloudflare Workers
```

## Architecture

New to the codebase? See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the system layers, 120 Hz simulation loop, module map, and design conventions.
