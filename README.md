<div align="center">
  <img src="./logo.svg" alt="Flight Simulator Logo" width="88" height="88" />
  <h1>Flight Simulator</h1>
  <p>Ultra-slim 3D 6-DOF flight simulator powered by Bun and Three.js.</p>

  <p>
    <img src="https://img.shields.io/github/actions/workflow/status/NewGuy012/flight-simulator/ci.yml?style=for-the-badge&label=CI" alt="CI" />
    <img src="https://img.shields.io/badge/Bun-1.4+-000000?style=for-the-badge&logo=bun&logoColor=fbf0df" alt="Bun" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178c6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Three.js-WebGL-049ef4?style=for-the-badge&logo=threedotjs&logoColor=white" alt="Three.js" />
    <img src="https://img.shields.io/badge/Physics-6--DOF-0f766e?style=for-the-badge" alt="6-DOF Physics" />
  </p>

  <p>
    <img src="./screenshot.png" alt="Flight Simulator Screenshot" width="840" />
  </p>
</div>

## Quick Start

> [!NOTE]
> Local only for now — clone and run it locally via Bun to fly in your browser.

```bash
bun install
bun run dev
```

## Controls

| Keys | Action | Keys | Action |
| :--- | :--- | :--- | :--- |
| `W` / `S` or `↑` / `↓` | Pitch down / up | `B` | Brakes / Airbrake (CVN catapult: hold + throttle, release) |
| `A` / `D` or `←` / `→` | Roll left / right | `Space` / `Enter` · `/` / `4` | Fire AIM-9 missile · Dorsal turret (`F-16`/`F-35B`) |
| `Q` / `E` | Rudder left / right | `5` / `.` · `Backspace` | Deploy flares · Landed ground refuel/rearm (`TEXACO-1` aerial at 4,800 ft) |
| `Z` / `X`, `Ctrl` / `Shift`, `-` / `=`, `PgUp` / `PgDn` | Throttle (`>80%` Afterburner) | `;` / `'` / `9` | Vector VTOL nozzle (`F-35B`) / Cycle `0°`/`45°`/`90°` |
| `[` / `]` (`\`) | Pitch trim (reset / level) | `8` · `0`×2 | Skyhawk water bomber scoop/drop · Zero-zero eject (`A`/`D`/`S` chute) |
| `Drag` / `Scroll` · `Dbl`/`Right`/`Mid-Click` | Free-look / Zoom · Recenter | `J` / `U` / `L` / `Y` | Aircraft (`C172`/`F-16`/`F-35B`) / Traffic & Birds / Assist / Smoke |
| `C` / `1-3` / `6` | Cam (`Chase`/`Cockpit`/`Tower`) / Missile Cam | `T` / `V` / `N` | Time / Weather & Storm cell / Airfield & `CVN-71` |
| `F` / `R` / `P` (`Esc`) / `H` | Flaps / Reset / Pause / Help | `K` / `M` / `7` / `` ` `` | Graphics (`Simple` default) / Sound / Ghost & Trail / Emergency Drills |
| `O` / `Tab` / `G` | Missions (`Prop`/`Jet`/`VTOL`) / Target (`Shift+Tab` clear) / Minimap | `I` (`Space`, `,`/`.`, `←`/`→`, `Esc`) | 15s Flyby Replay (pause, speed, scrub, exit) |

Supports standard USB/Bluetooth gamepads (`Left Stick` pitch/roll, `RT`/`LT` throttle, `A` brake/airbrake, `B` flaps, `LB` flares, `RB` fire missile, `X` switch aircraft, `Y` camera).

## Scripts

```bash
bun run dev    # Start local HMR dev server
bun test       # Run physics, controls, weapons, gameplay, navigation & app tests
bun check      # Strict TypeScript check
bun run lint   # Type-aware lint (zero warnings)
bun run build  # Build production bundle to dist/
```

---

`#flight-simulator` `#threejs` `#webgl` `#typescript` `#bun` `#6dof`
