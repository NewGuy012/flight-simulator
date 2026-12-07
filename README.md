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
| `A` / `D` or `←` / `→` | Roll left / right | `Space` / `Enter` · `/` / `4` | Fire AIM-9 missile · Dorsal turret (`F-16 Jet`) |
| `Q` / `E` | Rudder left / right | `5` / `.` · `Backspace` | Deploy flares · Rearm F-16 missiles & flares (or stop on runway/deck) |
| `Z` / `X`, `Ctrl` / `Shift`, `-` / `=`, `PgUp` / `PgDn` | Throttle down / up (`>80%` Jet Afterburner) | `L` / `Y` | Toggle Flight Assist / Airshow Smoke |
| `[` / `]` (`\`) | Pitch trim (reset / level) | `J` / `U` | Switch aircraft (`C172`/`F-16`) / Toggle Traffic & Birds |
| `Drag` / `Scroll` | Camera free-look / chase zoom | `C` / `1-3` / `T` / `V` / `N` | Cam (`Chase`/`Cockpit`/`Tower`) / Time / Weather / Airfield & `CVN-71` |
| `Dbl` / `Right` / `Mid-Click` | Recenter camera look | `K` / `M` / `I` (`Esc`) | Graphics (`Simple` default) / Sound / 15s Flyby Replay |
| `F` / `R` / `P` / `H` | Flaps / Reset / Pause / Help | `O` / `Tab` / `G` | Missions (`Prop` & `Jet`) / Cycle target (`Shift+Tab` Auto) / Minimap |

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
