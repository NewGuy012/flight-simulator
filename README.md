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

```bash
bun install
bun run dev
```

## Controls

| Keys | Action | Keys | Action |
| :--- | :--- | :--- | :--- |
| `W` / `S` or `↑` / `↓` | Pitch down / up | `B` / `Space` | Wheel brakes / Jet airbrake |
| `A` / `D` or `←` / `→` | Roll left / right | `L` | Toggle Flight Assist / Manual |
| `Q` / `E` | Rudder left / right | `J` | Switch aircraft (`C172 Prop` / `F-16 Jet`) |
| `Z` / `X`, `Ctrl` / `Shift`, `-` / `=`, `PgUp` / `PgDn` | Throttle down / up (`>80%` Jet Afterburner) | `C` / `T` / `V` / `N` | Cam / Time / Wind / Airfield |
| `[` / `]` (`\`) | Pitch trim (reset / level) | `M` | Mute / unmute audio |
| `Drag` / `Scroll` | Camera free-look / chase zoom | `F` / `R` / `P` / `H` | Flaps / Reset at airfield / Pause / Help |
| `Dbl` / `Right` / `Mid-Click` | Recenter camera look | | |

Supports standard USB/Bluetooth gamepads (`Left Stick` pitch/roll, `RT`/`LT` throttle, `A` brake/airbrake, `B` flaps, `X` switch aircraft, `Y` camera).

## Scripts

```bash
bun run dev    # Start local HMR dev server
bun test       # Run physics, controls, navigation & bundle tests
bun check      # Strict TypeScript check
bun run build  # Build production bundle to dist/
```

---

`#flight-simulator` `#threejs` `#webgl` `#typescript` `#bun` `#6dof`
