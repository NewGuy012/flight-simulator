<div align="center">
  <img src="./logo.svg" alt="Flight Simulator Logo" width="88" height="88" />
  <h1>Flight Simulator</h1>
  <p>Ultra-slim 3D 6-DOF flight simulator powered by Bun and Three.js.</p>

  <p>
    <img src="https://img.shields.io/badge/Bun-1.4+-000000?style=for-the-badge&logo=bun&logoColor=fbf0df" alt="Bun" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178c6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Three.js-WebGL-049ef4?style=for-the-badge&logo=threedotjs&logoColor=white" alt="Three.js" />
    <img src="https://img.shields.io/badge/Physics-6--DOF-0f766e?style=for-the-badge" alt="6-DOF Physics" />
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
| `W` / `S` or `↑` / `↓` | Pitch down / up | `F` | Toggle flaps |
| `A` / `D` or `←` / `→` | Roll left / right | `B` / `Space` | Wheel brakes |
| `Q` / `E` | Rudder left / right | `C` | Chase / Cockpit view |
| `Shift` / `Ctrl` or `=` / `-` | Throttle up / down | `R` / `P` / `H` | Reset / Pause / Help |

## Scripts

```bash
bun run dev    # Start local HMR dev server
bun test       # Run physics & terrain tests
bun check      # Strict TypeScript check
bun run build  # Build production bundle to dist/
```

---

`#flight-simulator` `#threejs` `#webgl` `#typescript` `#bun` `#6dof`
