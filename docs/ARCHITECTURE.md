# Architecture Overview

**Flight Simulator** is a browser-based 3D 6-DOF flight simulator built with **strict TypeScript**, **Three.js**, and **Bun**, and deployed as static assets on **Cloudflare Workers**. All 3D models, cockpits, terrain, textures, shaders, 2D gauges, and Web Audio sound effects are generated procedurally in TypeScript with zero external asset files.

---

## 1. Core Architecture

The codebase separates **headless simulation** (pure TypeScript + Three.js math types) from **presentation and audio** (WebGL, DOM/2D Canvas, Web Audio). [src/main.ts](../src/main.ts) is the single composition root connecting them.

```mermaid
flowchart TB
  subgraph Input["Entry & Input"]
    HTML["index.html + src/style.css"]
    MAIN["src/main.ts (120 Hz Loop & Router)"]
    CTRL["src/controls.ts (Keyboard / Gamepad / FBW)"]
  end

  subgraph Foundation["Foundation"]
    MATH["src/math.ts"]
    AC["src/aircraft.ts (6 Aircraft Specs)"]
    TERR["src/terrain.ts (Heightmap & Airfields)"]
  end

  subgraph Sim["Headless Simulation"]
    PHYS["src/physics.ts (6-DOF Rigid Body)"]
    ENV["Environment & Traffic (carrier, weather, storm, ambient, worldLife, landmarks, civilization)"]
    OPS["Gameplay & State (weapons, missions, firefighting, refuel, failures, ejection, stunts, logbook, radio, replay, ghost)"]
  end

  subgraph Present["Presentation & Audio"]
    WORLD["src/world.ts (Three.js Scene & Pipelines)"]
    VIS["3D Builders (cockpit, jetVisuals, effects, shaders, textures, *Visuals)"]
    HUD["src/hud.ts + 2D Canvas (gauges, minimap, mapChart)"]
    AUDIO["src/audio.ts (Web Audio Synth)"]
  end

  HTML --> MAIN
  CTRL --> MAIN
  MAIN --> PHYS
  MAIN --> ENV
  MAIN --> OPS

  Foundation --> CTRL
  Foundation --> PHYS
  Foundation --> ENV
  Foundation --> OPS

  MAIN -->|"Render snapshots"| WORLD
  MAIN -->|"HUD snapshots"| HUD
  MAIN -->|"Events + audio state"| AUDIO
  WORLD --> VIS
```

### Headless Sim vs. Presentation

- **Headless simulation modules** import only `Vector3` and `Quaternion` from `three`—never DOM, WebGL, or Web Audio APIs—so `bun test` runs them directly in milliseconds without a browser.
- **Presentation and audio modules** manage GPU meshes, particle pools, DOM/Canvas UI, and Web Audio nodes, rendering state snapshots passed each frame from [src/main.ts](../src/main.ts).

---

## 2. Frame Loop & Event Flow

[src/main.ts](../src/main.ts) decouples simulation stability from display refresh rate using a fixed-step accumulator (`FIXED_DT = 1 / 120` s, clamped `MAX_FRAME_DT = 0.05` s).

```mermaid
sequenceDiagram
  autonumber
  participant RAF as requestAnimationFrame
  participant Main as main.ts
  participant Sim as Simulation Modules
  participant World as world.ts
  participant Audio as audio.ts
  participant HUD as hud.ts

  RAF->>Main: frame(now)
  Main->>Main: Sample gamepad, pause & replay state
  alt Active Flight
    loop while accumulator >= 1/120 s
      Main->>Sim: Step carrier, storm, wind & controls
      Main->>Sim: Step 6-DOF physics, gameplay & world systems
      Main->>Sim: Record replay, trail & ghost buffers
      Sim-->>Main: Append typed events
    end
  else Replay Mode
    Main->>Sim: Sample 15s circular replay buffer
  end
  Main->>World: Render 3D scene, cockpit, effects & cameras
  Main->>Audio: Drain queued events -> SFX, radio & saves
  Main->>Audio: Update continuous engine/wind/warning audio
  Main->>HUD: Update DOM/SVG HUD, gauges & radar
```

**Event-driven routing:** Simulation modules never call audio, radio, or UI directly. Instead, they append lightweight event objects into `pending*Events` buffers that `main.ts` drains once per frame to trigger SFX, radio calls, particle bursts, and mission saves.

---

## 3. Module Map

### Root & Configuration

| Path                                                    | Purpose                                                                                                                      |
| :------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------- |
| [index.html](../index.html)                             | App shell, strict CSP header, HUD DOM skeleton, and module entry script.                                                     |
| [src/style.css](../src/style.css)                       | HUD layout, clean-view state (`F1`), overlays, modals, and responsive styling.                                               |
| [package.json](../package.json)                         | Scripts (`dev`, `build`, `preview`, `deploy`, `lint`) and dependencies (`three`, `wrangler`).                                |
| [bunfig.toml](../bunfig.toml)                           | Bun formatter config (`printWidth = 120`, `singleQuote = true`).                                                             |
| [tsconfig.json](../tsconfig.json)                       | Strict ES2022 TypeScript config (`noEmit`, `isolatedModules`, `types: []`).                                                  |
| [wrangler.jsonc](../wrangler.jsonc)                     | Cloudflare Workers static-asset deployment config (`dist/`).                                                                 |
| [.github/workflows/ci.yml](../.github/workflows/ci.yml) | CI pipeline running `bun fmt --no-script --check`, `bun check --no-script`, `bun run lint`, `bun test`, and `bun run build`. |

### Entry & Foundation

| File                                                                 | Role                                                                                                                      |
| :------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------ |
| [src/main.ts](../src/main.ts)                                        | Composition root: runtime state, input listeners, 120 Hz loop, event routing, persistence, and HMR cleanup.               |
| [src/math.ts](../src/math.ts)                                        | Deterministic PRNG, unit/heading math, orientation helpers, projection, and intersection utilities.                       |
| [src/aircraft.ts](../src/aircraft.ts)                                | Specs and briefings for all 6 aircraft (`C172`, `Beaver Float`, `F-16`, `F/A-18E`, `F-35B`, `X-52 Blackbird`).            |
| [src/terrain.ts](../src/terrain.ts)                                  | Shared heightmap (`getTerrainHeight`), airfields (`VLY`, `RDG`, `Area 52`), Mt. Pyre caldera, alpine water, and hitboxes. |
| [src/three.d.ts](../src/three.d.ts), [src/bun.d.ts](../src/bun.d.ts) | Minimal local TypeScript shims for Three.js and Bun APIs (avoids external `@types/*` packages).                           |

### Headless Simulation

| File                                          | Role                                                                                                                    |
| :-------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| [src/controls.ts](../src/controls.ts)         | Keyboard curves, gamepad deadzones, fly-by-wire `assist` vs. `manual`, flaps, trim, and VTOL nozzles.                   |
| [src/physics.ts](../src/physics.ts)           | 6-DOF aerodynamics (`stepPhysics`), fuel burn, VTOL vectoring, floats, wake roll, G-strain, and carrier catapult/wires. |
| [src/carrier.ts](../src/carrier.ts)           | Moving `CVN-71` orbit, deck motion, arresting wires, optical meatball guidance, and hull hitboxes.                      |
| [src/weather.ts](../src/weather.ts)           | Wind presets, gusts, thermal/crater/wildfire updrafts, jet stream, and Bermuda magnetic anomaly.                        |
| [src/storm.ts](../src/storm.ts)               | Moving thunderstorm cell, offshore cyclone/squall line, wind shear, lightning, and thunder events.                      |
| [src/ambient.ts](../src/ambient.ts)           | AI air traffic (`VIPER-2` wingman, `JANET-52`, airport ops), service vehicles, birds, wake turbulence, and TCAS.        |
| [src/civilization.ts](../src/civilization.ts) | Collision boxes, elevated helipads, rail/gondola kinematics, and clearing checks for cities, ports, dams, and outposts. |
| [src/landmarks.ts](../src/landmarks.ts)       | Coastal landmark geometry/sensors (bridge, sea arch, lighthouse, blimp hangar, ghost carrier, signal lamp, roads).      |
| [src/worldLife.ts](../src/worldLife.ts)       | Deep-water vessels, hot-air balloons, whales, alpine wildlife, SAR helicopter rescues, and free-flight dispatches.      |
| [src/weapons.ts](../src/weapons.ts)           | IR seeker lock, AIM-9 missiles, dorsal turret, flares, evasive bandits, `CVN-71` defenses, and ground/special targets.  |
| [src/missions.ts](../src/missions.ts)         | 20 mission definitions (`MISSIONS`) and step progression across gate, landing, combat, escort, and firefighting tasks.  |
| [src/firefighting.ts](../src/firefighting.ts) | Water-bomber skimming refills, drop ballistics, wildfire suppression, and volcano/tower interactions.                   |
| [src/refuel.ts](../src/refuel.ts)             | `TEXACO-1` aerial refueling orbit/envelope and runway/`CVN-71` ground servicing.                                        |
| [src/failures.ts](../src/failures.ts)         | Emergency drills, bird strikes, Halon fire extinguisher, and gear/flap-jam landing rules.                               |
| [src/ejection.ts](../src/ejection.ts)         | Double-tap zero-zero ejection sequence, steerable parachute descent, and pilotless aircraft ballistics.                 |
| [src/stunts.ts](../src/stunts.ts)             | Real-time stunt/secret detection and `×1`–`×5` combo multiplier across all 33 discoveries.                              |
| [src/logbook.ts](../src/logbook.ts)           | 33-entry discovery catalog, combo/score state, and Area 52 `X-52` unlock persistence.                                   |
| [src/radio.ts](../src/radio.ts)               | Cooldown-gated ATC/AWACS/LSO radio queue, timed callouts, and `7600` NORDO suppression.                                 |
| [src/replay.ts](../src/replay.ts)             | 30 Hz, 15-second circular replay buffer with scrub and variable-speed flyby playback.                                   |
| [src/ghost.ts](../src/ghost.ts)               | Mission ghost recording/interpolation, live split deltas, 3D flight trail, and `localStorage` persistence.              |

### Presentation & Audio

| File                                                                                                                                                                                                     | Role                                                                                                                                                                      |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [src/world.ts](../src/world.ts)                                                                                                                                                                          | Three.js scene, `simple`/`advanced` pipelines, cameras, solar cycle, RGBA heightmap (elevation/cavity AO/verge), fluted conifers, cumulus/virga, and cockpit host.        |
| [src/jetVisuals.ts](../src/jetVisuals.ts)                                                                                                                                                                | Procedural 3D fighter/supersonic models (`F-16`, `F/A-18E`, `F-35B`, `X-52`), canopies, nozzles, gear, and control surfaces.                                              |
| [src/cockpit.ts](../src/cockpit.ts)                                                                                                                                                                      | Three shared 3D cockpit templates (Prop/Float, Jet, VTOL) with `simple` Lambert vs. `advanced` PBR swap, glazed displays, night emissive glow, and canopy charms.         |
| [src/effects.ts](../src/effects.ts)                                                                                                                                                                      | Ring-buffered `InstancedMesh` particle puffs, tracers, flares, missiles, and pooled dynamic lights.                                                                       |
| [src/shaders.ts](../src/shaders.ts)                                                                                                                                                                      | Custom GLSL for ocean waves, mountain water, terrain v6, scatter v3, clouds/storm/virga, Kelvin wakes, night sky/aurora, plumes, world/building facades, and post-FX/AgX. |
| [src/textures.ts](../src/textures.ts)                                                                                                                                                                    | Procedural 2D canvas and `ImageData` maps for runway normal/roughness, aircraft/stealth weathering albedo/normal maps, insignia, cloud/smoke sprites, and barges.         |
| [src/meshUtils.ts](../src/meshUtils.ts)                                                                                                                                                                  | Shared geometry/ribbon/polyline/runway-deck/halo-point helpers, helipad/hangar builders, AI aircraft helpers, and recursive disposal (`disposeObjectTree`).               |
| [src/airportVisuals.ts](../src/airportVisuals.ts), [src/carrierVisuals.ts](../src/carrierVisuals.ts), [src/refuelVisuals.ts](../src/refuelVisuals.ts), [src/ambientVisuals.ts](../src/ambientVisuals.ts) | 3D builders and per-frame updaters for airfields, `CVN-71`, `TEXACO-1`, and ambient traffic/birds.                                                                        |
| [src/landmarkVisuals.ts](../src/landmarkVisuals.ts), [src/civilizationVisuals.ts](../src/civilizationVisuals.ts), [src/worldLifeVisuals.ts](../src/worldLifeVisuals.ts)                                  | 3D builders and per-frame updaters for coastal landmarks, civilization structures, and ocean/alpine life.                                                                 |
| [src/hud.ts](../src/hud.ts)                                                                                                                                                                              | `WeakMap`-memoized DOM/SVG HUD controller (hangar view, missions, logbook, transponder, cues, ILS, and Simple-mode-only rain overlay).                                    |
| [src/gauges.ts](../src/gauges.ts)                                                                                                                                                                        | Dirty-checked 2D canvas HSI compass rose and scrolling airspeed/altitude/engine tape clusters.                                                                            |
| [src/minimap.ts](../src/minimap.ts)                                                                                                                                                                      | 2D moving-map radar (`heading`-up / `north`-up) with chunk-rendered terrain bitmap and live traffic markers.                                                              |
| [src/mapChart.ts](../src/mapChart.ts)                                                                                                                                                                    | Interactive world aviation chart modal (`G`) with `rAF`-chunked relief bitmap, landmark catalog, and waypoint pinning.                                                    |
| [src/audio.ts](../src/audio.ts)                                                                                                                                                                          | Procedural Web Audio synthesizer for engines, afterburner, wind, rain, stall/seeker warnings, and one-shot SFX.                                                           |

---

## 4. Key Design Conventions

- **Data-driven aircraft & flight modes:** Swapping `AircraftDef` in [src/aircraft.ts](../src/aircraft.ts) changes aerodynamics, floats, VTOL thrust vectoring, and loadouts without altering [src/physics.ts](../src/physics.ts). [src/controls.ts](../src/controls.ts) shapes keyboard input and toggles fly-by-wire `assist` (default) vs. raw `manual` (`L`).
- **Single terrain truth & moving carrier:** Both physics/weapon collisions and 3D terrain meshes call `getTerrainHeight(x, z)` in [src/terrain.ts](../src/terrain.ts). `carrierToAirfieldDef` in [src/carrier.ts](../src/carrier.ts) exposes moving `CVN-71` as a live airfield for navigation, ILS/meatball cues, and landings.
- **Runtime quality tiers (`K`):** `getQualityRenderConfig` in [src/world.ts](../src/world.ts) toggles between `simple` (default: `pixelRatio = 1`, `ACESFilmicToneMapping`, no shadows or post-FX, flat ocean, and dynamic point/spot lights disabled) and `advanced` (direct 5-pass WebGL2 `AgX` pipeline without `EffectComposer`: 4x MSAA half-float `sceneTarget` with resolved `DepthTexture` -> half-res SSAO/sun-shafts + bilateral blur -> AO composite + Layer 1 soft-depth clouds/puffs/HUD glass -> `UnrealBloomPass` -> `atmosphericMat` shimmer/canopy Fresnel/rain/AgX/grading/dithering, plus dynamic `Sky`/`PMREMGenerator`, `PCFShadowMap`, animated GLSL ocean), disposing targets when returning to `simple`.
- **Zero-allocation hot loops & clean teardown:** Hot paths reuse module-scoped `Vector3`/`Quaternion` scratch objects, fixed-size `InstancedMesh`/particle pools, dirty-checked/chunked 2D canvases, and layout-free DOM setters. Listeners bind via `AbortController`, and [src/main.ts](../src/main.ts) registers `import.meta.hot.dispose` for clean WebGL and Web Audio HMR teardown.
- **Strict CSP & validated storage:** [index.html](../index.html) forbids inline scripts, inline styles, and `eval`; [tests/app.test.ts](../tests/app.test.ts) enforces zero `innerHTML`/`eval` sinks. `localStorage` payloads (mission records, quality, logbook, best score, ghost tracks) validate structure, types, and bounds and fail safely.

---

## 5. Development Workflow & Tests

```bash
bun install      # Install Three.js & Wrangler
bun run dev      # Start local HMR dev server
bun fmt --no-script --check  # Verify code formatting
bun check --no-script        # Strict TypeScript type check
bun run lint     # Type-aware lint (max-warnings=0)
bun test         # Run all 6 unit & contract test suites
bun run build    # Build production bundle into dist/
bun run preview  # Preview dist/ locally via Wrangler
bun run deploy   # Build and publish to Cloudflare Workers
```

### Test Suite (`tests/`)

Because simulation logic has no DOM/WebGL dependencies, `bun test` executes all suites directly without a browser:

| Test File                                               | Coverage                                                                                                                                               |
| :------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| [tests/physics.test.ts](../tests/physics.test.ts)       | Terrain heightmap, runway/landmark/helipad collisions, all 6 flight envelopes, wake/thermals, failures, and `CVN-71` deck ops.                         |
| [tests/controls.test.ts](../tests/controls.test.ts)     | Keyboard curves, `applySoftLimit`, gamepad deadzones, `assist`/`manual` modes, flaps, trim, and VTOL nozzles.                                          |
| [tests/weapons.test.ts](../tests/weapons.test.ts)       | Seeker lock cones, AIM-9 guidance, loadouts, flare spoofing/eviction, dorsal turret, `CVN-71` defenses, and target damage.                             |
| [tests/gameplay.test.ts](../tests/gameplay.test.ts)     | All 20 missions, ambient traffic/wingman, 33-entry logbook, landmarks/civilization/wildlife, firefighting, refuel, ejection, replay, ghost, and radio. |
| [tests/navigation.test.ts](../tests/navigation.test.ts) | Aviation math, ILS/PAPI guidance, cameras, minimap & world chart projections, pose interpolation, gauges, and quality configs.                         |
| [tests/app.test.ts](../tests/app.test.ts)               | Web Audio mixer/mute/pause lifecycle, HTML/HUD ID parity, strict CSP & unsafe-sink checks, shader/mesh contracts, and `Bun.build`.                     |
