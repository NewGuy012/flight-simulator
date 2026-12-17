# Architecture Overview

Welcome to **Flight Simulator** — a browser-based 3D 6-DOF flight simulator built with **TypeScript (strict)**, **Three.js**, and **Bun**, and deployed as static assets on **Cloudflare Workers**.

This guide gives new contributors a high-level mental model of how the codebase is structured, how data flows through a frame, and the design conventions that keep the app fast, testable, and self-contained.

---

## 1. Design Philosophy & Tech Stack

| Aspect | Choice | Why It Matters |
| :--- | :--- | :--- |
| **Runtime & Bundler** | **Bun** (`bun --hot`, `bun build`, `bun test`, `bun check`, `bun lint`) | Single toolchain for HMR dev server, production bundling to `dist/`, type checking, linting, and unit tests. |
| **3D Engine** | **Three.js** (`0.187.0`) | Only runtime dependency in `package.json`; handles WebGL rendering, math (`Vector3`, `Quaternion`), and optional HDR post-processing. |
| **Assets** | **100% Procedural** | Zero external `.glb`, `.png`, `.mp3`, or font files. Aircraft, cockpits, terrain, textures, GLSL shaders, 2D gauges, and Web Audio SFX are all generated in TypeScript. |
| **Type Safety** | **Strict TypeScript + Local Shims** | `tsconfig.json` sets `"types": []` and uses lightweight local declarations ([src/three.d.ts](../src/three.d.ts), [src/bun.d.ts](../src/bun.d.ts)) instead of heavy `@types/*` packages. |
| **Hosting** | **Cloudflare Workers Static Assets** | Built with `bun run build` into `dist/` and served via [wrangler.jsonc](../wrangler.jsonc). No backend server or API. |
| **Security** | **Strict CSP & Safe DOM** | [index.html](../index.html) enforces `default-src 'self'` with no inline scripts/styles, and [tests/app.test.ts](../tests/app.test.ts) verifies zero `innerHTML`/`eval` sinks. |

---

## 2. High-Level System Architecture

The codebase separates **headless simulation logic** (pure TypeScript + `three` math primitives) from **rendering, 2D HUD, and Web Audio**. [src/main.ts](../src/main.ts) acts as the single composition root bridging them together.

```mermaid
flowchart TB
  subgraph Entry["Entry & Input"]
    HTML["index.html + src/style.css"]
    MAIN["src/main.ts (Orchestrator & 120 Hz Loop)"]
    CTRL["src/controls.ts (Keyboard / Gamepad / FBW Assist)"]
  end

  subgraph Foundation["Foundation & Static Data"]
    MATH["src/math.ts (Units, Angles, Geometry)"]
    AC["src/aircraft.ts (C172 / Beaver / F-16 / F/A-18E / F-35B / X-52)"]
    TERR["src/terrain.ts (Heightmap, Airfields, Tarns/Creeks, Area 52, Caldera)"]
  end

  subgraph Sim["Headless Simulation Subsystems"]
    PHYS["src/physics.ts (6-DOF Rigid Body, Floats & Touchdown)"]
    ENV["Environment: carrier.ts · weather.ts · storm.ts · ambient.ts · civilization.ts · landmarks.ts · worldLife.ts"]
    OPS["Gameplay: weapons.ts · missions.ts · firefighting.ts · refuel.ts · failures.ts · ejection.ts · stunts.ts · logbook.ts"]
    REC["State & Comms: radio.ts · replay.ts · ghost.ts"]
  end

  subgraph Present["Presentation & Audio"]
    WORLD["src/world.ts (Three.js Scene, Cameras, Quality Pipelines)"]
    VIS["3D Builders: cockpit.ts · jetVisuals.ts · effects.ts · shaders.ts · textures.ts · meshUtils.ts · *Visuals.ts"]
    HUD["src/hud.ts (DOM/SVG Overlay) + gauges.ts + minimap.ts + mapChart.ts"]
    AUDIO["src/audio.ts (Web Audio Procedural Synth)"]
  end

  HTML --> MAIN
  CTRL --> MAIN
  MAIN --> PHYS
  MAIN --> ENV
  MAIN --> OPS
  MAIN --> REC

  Foundation --> CTRL
  Foundation --> PHYS
  Foundation --> ENV
  Foundation --> OPS

  MAIN -->|"WorldUpdateOptions snapshot"| WORLD
  MAIN -->|"HudViewState snapshot"| HUD
  MAIN -->|"pending*Events + state"| AUDIO
  WORLD --> VIS
```

### Key Architectural Boundary: Headless Sim vs. Presentation

- **Headless simulation modules** (`physics.ts`, `controls.ts`, `carrier.ts`, `civilization.ts`, `landmarks.ts`, `worldLife.ts`, `weapons.ts`, `missions.ts`, `weather.ts`, `storm.ts`, `ambient.ts`, `firefighting.ts`, `refuel.ts`, `failures.ts`, `ejection.ts`, `stunts.ts`, `logbook.ts`, `replay.ts`, `ghost.ts`, `radio.ts`) import **only math types** (`Vector3`, `Quaternion`) from `three`. They never touch the DOM, WebGL, or Web Audio, so `bun test` executes them directly in milliseconds without a browser.
- **Visual and audio modules** (`world.ts`, `cockpit.ts`, `effects.ts`, `*Visuals.ts`, `hud.ts`, `gauges.ts`, `minimap.ts`, `mapChart.ts`, `audio.ts`) maintain GPU/UI/audio pools and render simulation state snapshots passed from `main.ts` each animation frame.

---

## 3. Repository & Module Map

### Root & Configuration

| Path | Purpose |
| :--- | :--- |
| [index.html](../index.html) | App shell, strict CSP header, HUD DOM skeleton, and `<script type="module" src="./src/main.ts">` entry. |
| [src/style.css](../src/style.css) | HUD layout, cockpit/clean-view states (`F1`), overlays, modals, and responsive styling. |
| [package.json](../package.json) | Scripts (`dev`, `build`, `preview`, `deploy`, `lint`, plus native `bun check` and `bun test`) and dependencies (`three`, `wrangler`). |
| [tsconfig.json](../tsconfig.json) | Strict ES2022 TypeScript configuration (`noEmit`, `isolatedModules`, `types: []`). |
| [wrangler.jsonc](../wrangler.jsonc) | Cloudflare Workers static asset deployment config (`bun run build` -> `./dist`). |
| [.github/workflows/ci.yml](../.github/workflows/ci.yml) | CI pipeline running `bun check`, `bun run lint`, `bun test`, and `bun run build`. |

### `src/` Modules by Layer

#### Orchestration & Foundation
| File | Role |
| :--- | :--- |
| [src/main.ts](../src/main.ts) | Composition root: owns all runtime state, input listeners, fixed-step loop, event dispatch, `localStorage` mission records, and HMR cleanup. |
| [src/math.ts](../src/math.ts) | Deterministic PRNG (`createRng`), aviation unit/heading conversions, clamping, quaternion craft orientation (`setCraftOrientation`), coordinate projection, and segment/box intersection helpers. |
| [src/aircraft.ts](../src/aircraft.ts) | Definitions (`AIRCRAFT`, `AIRCRAFT_GROUPS`) for **Skyhawk 172** (`prop`), **Beaver Float** (`float`), **Viper F-16** (`jet`), **F/A-18E Super Hornet** (`hornet`), **Lightning F-35B** (`vtol`), and secret **X-52 Blackbird** (`blackbird`): aerodynamics, float ops, supersonic wave drag, fuel burn, tailhook/hardpoints, VTOL parameters, and pre-flight briefing profiles. |
| [src/terrain.ts](../src/terrain.ts) | Procedural heightmap (`getTerrainHeight`) shared identically by terrain meshes and physics, plus `VLY` (`36`/`18` + `06`/`24`), `RDG`, Mt. Pyre caldera, outer Area 52 Groom Lake desert military base (`36/18` strip, Hangar 52, hardened shelters, ops tower, radome, Sub-Level 4 silo, Obsidian Monolith), carved alpine tarns/creeks (`ALPINE_TARNS`, `ALPINE_CREEKS`, `sampleAlpineWater`), paved taxiways, and building hitboxes. |
| [src/three.d.ts](../src/three.d.ts), [src/bun.d.ts](../src/bun.d.ts) | Minimal local type definitions for Three.js modules and Bun APIs (`bun:test`, `Bun.build`, `import.meta.hot`). |

#### Core Flight & Environment Simulation
| File | Role |
| :--- | :--- |
| [src/controls.ts](../src/controls.ts) | Progressive keyboard ramping, gamepad deadzones, fly-by-wire `assist` envelope protection vs. `manual`, flaps, pitch trim, and VTOL nozzle presets. |
| [src/physics.ts](../src/physics.ts) | 6-DOF aerodynamics integrator (`stepPhysics`): lift/drag/stall/Mach wave drag, fuel weight burn, VTOL thrust vectoring, float water touchdowns/taxiing, wake turbulence roll torque, G-strain accumulator, and carrier catapult/wire arrest. |
| [src/carrier.ts](../src/carrier.ts) | Moving aircraft carrier `CVN-71` cruising orbit, deck velocity/yaw rate, 4 arresting wires, optical landing ("meatball") offset, hull hitboxes, and defense timers. |
| [src/weather.ts](../src/weather.ts) | Wind presets (`CALM`, `8KT HDW`, `15KT XW`, `THERMALS`, `LOW FOG`, `STORM CELL`), gusts, hawk-flock & volcano crater thermals, high-altitude jet stream, Bermuda magnetic anomaly, and wildfire updraft sampling (`sampleLocalWind`). |
| [src/storm.ts](../src/storm.ts) | Moving localized thunderstorm cell plus offshore cyclone & perimeter squall line: downdrafts/wind shear, visibility fog boost, lightning strikes, and delayed thunder events. |
| [src/ambient.ts](../src/ambient.ts) | Ambient civilian air traffic (`VIPER-2`, `JANET-52`), `VIPER-2` formation/wingman commands (`Shift+U`), Valley airport AI (`PACIFIC 412`, `SKYHAWK 74`), yielding service vehicles, bird flocks, wake turbulence sampling, offshore UFO flyby, and TCAS proximity advisories. |
| [src/civilization.ts](../src/civilization.ts) | Headless specs, cached polyline terrain LUTs, solid collision boxes, elevated landable helipad detection (`Deepwater Rig Alpha`, `Bayview Tower`), train & gondola kinematics, and forest clearing checks for South Bay City, Container Port, Valley/Ridge farms, Coastal Rail, Sentinel Falls Dam, power pylons, Ridge Observatory, Ski Gondola, buoys, and outer fjord outposts. |
| [src/landmarks.ts](../src/landmarks.ts) | Pure geometry/collision/sensor zones for coastal landmarks: East Strait Suspension Bridge, Ridge Sea Arch, Coastal Lighthouse (+ foghorn), Harbor Village, SW Blimp Hangar, Bermuda ghost carrier phantom, `VLY` Aldis signal lamp, expanded cached scenic road loops, and `Dam Skim` detection. |
| [src/worldLife.ts](../src/worldLife.ts) | Living ocean and alpine life: 8 deep-water vessels (ferry, freighter, 2 sailboats, cruise ship, 2 trawlers, harbor tug), 7 drifting hot air balloons (3 year-round + 4 festival), 2 breaching humpback whale pods, bald & golden eagles, V-formation geese, valley elk, mountain goats, wolf packs, creekside bears, Coast Guard SAR helicopter rescue, Free-Flight dispatches, and December-night sleigh cameo. |

#### Combat, Missions & Special Systems
| File | Role |
| :--- | :--- |
| [src/weapons.ts](../src/weapons.ts) | IR seeker cone lock, AIM-9 missiles, dorsal turret (manual/auto), evasive flare-popping bandits, countermeasure flares, hostile `CVN-71` SAM/Phalanx CIWS defenses, Monolith deflection & volcano impacts, and targets. |
| [src/missions.ts](../src/missions.ts) | 20 missions (`MISSIONS`) spanning prop, jet, Super Hornet, and VTOL scenarios; handles mission spawning and step progression (`gate`, `land`, `kills`, `altitude`, `formation`, `extinguish`, `clear-fire`). |
| [src/firefighting.ts](../src/firefighting.ts) | Water bomber mechanics (`C172` & `Beaver Float`): ocean skimming refill, water drop ballistics, volcano steam & tower window-wash interactions, wildfire suppression, and thermal updrafts. |
| [src/refuel.ts](../src/refuel.ts) | `TEXACO-1` aerial tanker racetrack orbit, probe-and-drogue contact envelope, fuel transfer & warning thresholds (`getFuelColor`), and landed runway/`CVN-71` refuel/rearm servicing. |
| [src/failures.ts](../src/failures.ts) | Emergency drills & random bird-strike failures (`engineOut`, `engineFire`, `gearJam`, `flapJam`, `hydraulicsDegraded`), Halon fire bottle discharge, and belly-landing handling. |
| [src/ejection.ts](../src/ejection.ts) | Zero-zero double-tap ejection sequence (`armed` -> `canopy` -> `rocket` -> steerable `chute` -> `landed`), plus pilotless aircraft ballistics. |
| [src/stunts.ts](../src/stunts.ts) | Real-time detection & `×1`–`×5` combo multiplier across all 33 aerobatic, expedition, and secret stunts (bridge/arch/hangar threads, Dam Skim, Rig Touchdown, Skyline Pad, whale watching, volcano diver/steam/eruption, Hangar 52, Sub-Level 4 silo, JANET-52 escort, monolith awakening, Bermuda survivor, C172 trap, Polaroid). |
| [src/logbook.ts](../src/logbook.ts) | Persistent 33-entry Pilot Discovery Logbook (`flight-sim-logbook`), category metadata, score/best-combo tracking, and Area 52 `X-52 Blackbird` unlock state. |
| [src/radio.ts](../src/radio.ts) | Cooldown-gated ATC / AWACS / LSO radio message queue (`pushRadioCall`), timed multi-line sequences (`queueRadioSequence`), and `7600` NORDO suppression. |
| [src/replay.ts](../src/replay.ts) | 30 Hz, 15-second rolling circular buffer (`450` frames) with pause, scrub, variable speed (`0.25x`–`2x`), and flyby camera playback. |
| [src/ghost.ts](../src/ghost.ts) | Mission ghost recording/interpolation, live split-time calculation, 3D flight trail recorder, and bounded `localStorage` persistence. |

#### 3D Rendering, 2D HUD & Audio
| File | Role |
| :--- | :--- |
| [src/world.ts](../src/world.ts) | Three.js WebGL scene manager, `simple` vs. `advanced` quality pipelines, cameras (including pre-flight showcase orbit), `LIVE` solar cycle, lazy-synced 3-cell (`60 m`) recentering terrain, 6×6 shadow-tiled forest grid, alpine water, clouds, airfields, and shared-cockpit orchestration across all 6 aircraft. |
| [src/jetVisuals.ts](../src/jetVisuals.ts) | Swept fighter & supersonic 3D visual builders (`createJetModel`, `createHornetModel`, `createVtolModel`, `createBlackbirdModel`) using chined lofted fuselages, NACA-profiled tapered wings/tails, sculpted bubble canopies, DSI/caret intakes, instanced feathered nozzles, F-35B animated LiftFan & 3BSM vectoring, retractable oleo gear, and wingtip vapor/landing light helpers. |
| [src/cockpit.ts](../src/cockpit.ts) | Three interactive 3D cockpit templates (`createPropCockpit` for prop/float, `createJetCockpit` for F-16/F/A-18E/X-52, `createVtolCockpit` for F-35B) with mipmap-free `CanvasTexture` dials/MFDs (60 Hz HUD/HMD, 30 Hz Prop panel, ~18 Hz secondary MFDs, `TEXACO-1` radar marker), instanced OSB buttons, animated stick/throttle, compass ball, and G-squashing dashboard/canopy charms. |
| [src/effects.ts](../src/effects.ts) | Pooled particle puffs (`DynamicDrawUsage` + partial `addUpdateRange` uploads, `O(1)` ring eviction, vertex-shader billboarding & lighting), 2 pooled dynamic lights (`1` missile + `1` explosion), `InstancedMesh` tracers/bullets/flares/lava bombs, and missile slots. |
| [src/shaders.ts](../src/shaders.ts) | Custom GLSL shaders for animated ocean waves (`createOceanShader`), alpine tarns/creeks (`createMountainWaterMaterial`), elevation/slope terrain tinting, sky-dome cap, camera-basis volumetric clouds, stars/moon/meteors/Aurora Borealis night sky, afterburner plumes, landing-light beams, wingtip vapor ribbons, transonic Mach cone, and combined post-processing pass (vignette/chromatic/G-tint + ACES Filmic tone mapping + sRGB encode). |
| [src/textures.ts](../src/textures.ts) | Offscreen 2D canvas & direct `ImageData` generators for runway albedo/bump/skids, aircraft & stealth RAM sawtooth panel maps, low-vis jet insignia, alpha-bled cloud/smoke sprites & runway numbers, glow halos, and target barge bullseye textures. |
| [src/meshUtils.ts](../src/meshUtils.ts) | Shared Three.js geometry builders (`createExtrudedShape`, `pushRibbonQuad`, `createRibbonGeometry`, `addHelipadVisual`, `buildOpenBayHangarBoxes`), shared AI aircraft/halo/nav helpers, and recursive GPU disposal (`disposeObjectTree`). |
| [src/airportVisuals.ts](../src/airportVisuals.ts), [src/carrierVisuals.ts](../src/carrierVisuals.ts), [src/refuelVisuals.ts](../src/refuelVisuals.ts), [src/ambientVisuals.ts](../src/ambientVisuals.ts), [src/landmarkVisuals.ts](../src/landmarkVisuals.ts), [src/civilizationVisuals.ts](../src/civilizationVisuals.ts), [src/worldLifeVisuals.ts](../src/worldLifeVisuals.ts) | Dedicated 3D mesh builders & per-frame updaters for batched airfields (`InstancedMesh` markings/lights + `THREE.Points` halos), `CVN-71` (with slewed JBDs & deck fighters), `TEXACO-1`, distance-culled ambient traffic/birds, coastal landmarks & ghost carrier, batched civilization pillars (`simple`/`advanced` tiering + spatial culling), and sub-tick-extrapolated ships/wakes/balloons/whales/SAR helo. |
| [src/hud.ts](../src/hud.ts) | `WeakMap`-memoized DOM/SVG HUD controller with resize-cached viewport metrics (zero per-frame layout reads), grouped pre-flight aircraft hangar & profile view, top bar, mission selector/cards, `F2` Logbook, `SQK` transponder drawer, G-strain vignette, emergency drill drawer, target/waypoint cues, ILS needles, and DPR-1 rain overlay. |
| [src/gauges.ts](../src/gauges.ts) | Quantized dirty-checked 2D canvas circular HSI compass rose (ADF/waypoint markers) and dual scrolling-tape flight clusters with batched tick paths (airspeed, engine, AoA, fuel, flaps/nozzle, trim, altitude, VSI). |
| [src/minimap.ts](../src/minimap.ts) | 2D moving-map radar (`heading`-up / `north`-up, `1.5`/`3`/`6` NM zoom) with range-culled roads/airfields, live traffic/tanker/ghost markers, pause dirty-skipping, and a chunk-rendered terrain elevation bitmap. |
| [src/mapChart.ts](../src/mapChart.ts) | Interactive full-world aviation chart modal (`G`; `+`/`-` zoom, Arrow pan, `C` center): `rAF`-chunked relief/bathymetry bitmap (`renderChartTerrainRows`), `rAF`-coalesced pan/zoom/hover, landmark catalog & live overlays (including `TEXACO-1` & dispatches), and HUD/HSI waypoint pinning. |
| [src/audio.ts](../src/audio.ts) | Web Audio API procedural synthesizer with epsilon-cached `AudioParam` scheduling, Safari `'interrupted'` recovery, pause silencing, and click-free muted `AudioContext.suspend()` for continuous engine/jet/afterburner/wind/rain/stall/seeker tones and one-shot SFX. |

---

## 4. Frame Execution & Data Flow

[src/main.ts](../src/main.ts) decouples **simulation stability** from **display refresh rate** using a fixed-timestep accumulator (`FIXED_DT = 1 / 120` s, clamped `MAX_FRAME_DT = 0.05` s).

```mermaid
sequenceDiagram
  autonumber
  participant RAF as Browser rAF
  participant Main as main.ts
  participant Sim as Simulation Subsystems
  participant Audio as audio.ts
  participant World as world.ts
  participant HUD as hud.ts

  RAF->>Main: frame(now)
  Main->>Main: Sample gamepad & check pause / replay state
  alt Active Flight (!paused && !replay.active)
    loop while accumulator >= 1/120 s
      Main->>Sim: stepCarrier, stepStormCell, sampleLocalWind, sampleWakeTurbulence
      Main->>Sim: controller.step (controls.ts)
      Main->>Sim: stepPhysics (physics.ts)
      Main->>Sim: stepFailures, stepFirefighting, stepEjection, stepRefuel
      Main->>Sim: stepWeapons, stepAmbient, stepLandmarksAndThreads, stepWorldLife
      Main->>Sim: stepStunts, stepMission
      Main->>Sim: recordReplayFrame, recordTrailPoint, recordGhostFrame
      Sim-->>Main: Push typed events into pending*Events[]
    end
  else Replay Mode (replay.active)
    Main->>Sim: advanceReplay + sampleReplayState -> replayState
  end
  Main->>World: world.update(renderState, cameraMode, activeDt, opts)
  World->>World: Update 3D models, cockpits, effects, camera & render
  Main->>World: projectToScreen(targetPos, waypointPos)
  Main->>Audio: Drain event queues -> one-shot SFX, radio & mission saves
  Main->>Audio: audio.update(renderState, ...)
  Main->>HUD: hud.update(renderState, viewSnapshot)
  Main->>Main: Clear remaining event buffers
```

### Why Events Flow Back to `main.ts`
Rather than letting `weapons.ts` or `ejection.ts` call `audio` or `hud` directly, subsystems append lightweight event objects (e.g., `WeaponEvent`, `FailureEvent`, `FirefightingEvent`, `EjectionEvent`) into `pending*Events` buffers. `main.ts` acts as the event router at the end of the physics sub-steps—triggering Web Audio, ATC radio callouts, mission completion records, and 3D particle bursts (`effects.ts`) in one place.

---

## 5. Deep Dive into Key Subsystems

### 5.1 Aircraft, Controls & 6-DOF Physics
- **Data-driven specs ([src/aircraft.ts](../src/aircraft.ts))**: Switching between `C172 PROP`, `BEAVER FLOAT`, `F-16 JET`, `F/A-18E`, `F-35B VTOL`, and `X-52 BLACKBIRD` swaps the active `AircraftDef` without changing physics code. Each preset defines mass, wing area, lift/drag curves, stall AoA, thrust/afterburner & supersonic wave-drag curves, VTOL hover thrust & RCS authority, tailhook & weapon hardpoints, amphibious float capability, and fuel burn rates.
- **Input shaping ([src/controls.ts](../src/controls.ts))**: Keyboard inputs pass through a progressive curve (`shapeKeyboardAxis`) for small tap precision vs. sustained turns. In `assist` mode (default), `createFlightController` applies bank/pitch soft-limits, auto-leveling, pitch-attitude hold, and AoA protection; pressing `L` switches to raw `manual` flight.
- **6-DOF integration ([src/physics.ts](../src/physics.ts))**: Computes relative airspeed (`velocity - wind`), body-frame forces (aerodynamic lift/drag/sideforce, dry/afterburner thrust vectored by `nozzleDeg`, gravity), rotational stability/damping torques, optional fly-by-wire G-limiting, and surface resolution (terrain collision, runway scoring, `CVN-71` arresting wires, or catapult launch).

### 5.2 Shared Deterministic World & Moving `CVN-71`
- **Single source of truth for terrain**: `getTerrainHeight(x, z)` in [src/terrain.ts](../src/terrain.ts) is pure math covering Valley Intl (`VLY`), Ridge Strip (`RDG`), and procedural outer islands. Both the 3D terrain mesh updater in [src/world.ts](../src/world.ts) and ground/missile collision in [src/physics.ts](../src/physics.ts) / [src/weapons.ts](../src/weapons.ts) call the exact same function, preventing visual/collision mismatch.
- **Dynamic carrier airfield**: `CVN-71` in [src/carrier.ts](../src/carrier.ts) follows an elliptical strait orbit (`stepCarrier`). `carrierToAirfieldDef` exposes its live position and heading so navigation, ILS/meatball guidance, minimap, and refueling work seamlessly on a moving deck.

### 5.3 Rendering Pipelines (`Simple` vs. `Advanced`)
[src/world.ts](../src/world.ts) supports toggling quality at runtime (`K` key) via `getQualityRenderConfig`:
- **`simple` (Default)**: `pixelRatio = 1`, no shadow maps, zero dynamic scene `PointLight`s or `SpotLight`s (afterburner/missile/explosion/landing lights disabled to keep fragment shader uniforms minimal), simple sky dome, flat Lambert ocean, sparser clouds, lazy terrain vertex-color-only updates, and distance-culled alpine water/wildlife for smooth battery/laptop performance.
- **`advanced`**: Lazily initializes a 4x MSAA half-float `EffectComposer` with `RenderPass` + CSS 1× `UnrealBloomPass` + combined `ShaderPass` (vignette/chromatic/G-tint + ACES Filmic tone mapping + sRGB encode — no separate `OutputPass`), dynamic Three.js `Sky` + `PMREMGenerator` environment lighting, PCF shadows with 6×6 forest tile shadow-frustum gating, a constant low dynamic light budget (1 shared scene landing `SpotLight`, 1 shared afterburner `PointLight`, 1 missile `PointLight`, 1 explosion `PointLight` — zero shader recompiles on aircraft switch), dense camera-basis clouds, lazy `heightTexture` terrain sync, and the custom animated GLSL ocean shader ([src/shaders.ts](../src/shaders.ts)). Returning to `simple` disposes the `EffectComposer` and `PMREM` targets to reclaim VRAM.

### 5.4 HUD, Cockpits & Procedural Audio
- **2D HUD ([src/hud.ts](../src/hud.ts))**: Manipulates pre-declared elements in [index.html](../index.html) through `WeakMap`-memoized setters (`textContent`/`classList`/`hidden`/transforms, never `innerHTML`) using resize-cached viewport metrics (zero per-frame layout reads), restricts `backdrop-filter: blur(4px)` to paused `.mission-modal` dialogs, skips 2D gauge/minimap redraws when modals are open or quantized signatures are unchanged ([src/gauges.ts](../src/gauges.ts), [src/minimap.ts](../src/minimap.ts)), and renders the World Map relief bitmap incrementally across `rAF` slices ([src/mapChart.ts](../src/mapChart.ts)).
- **3D Cockpits ([src/cockpit.ts](../src/cockpit.ts))**: Builds 3 shared cockpit instances in [src/world.ts](../src/world.ts) (`createPropCockpit` for prop/float, `createJetCockpit` for F-16/F/A-18E/X-52, and `createVtolCockpit` for F-35B), dynamically reparented with per-aircraft seat offset and redrawn via mipmap-free `CanvasTexture` panels (`generateMipmaps = false`, `LinearFilter`) in `cockpit` camera mode.
- **Procedural Sound ([src/audio.ts](../src/audio.ts))**: Builds an internal Web Audio graph on user unlock (`M` unmutes/mutes; starts muted per browser autoplay rules), recovers Safari `'interrupted'` contexts, caches `AudioParam` targets with epsilon filtering, silences channels on pause, and suspends the `AudioContext` 60 ms after mute to drop idle mixer CPU.

---

## 6. Performance, Safety & Persistence Conventions

New contributors should keep these existing patterns intact:

1. **Zero-allocation hot loops & minimal GPU uploads**: `physics.ts`, `effects.ts`, `weapons.ts`, `worldLife.ts`, and `world.ts` reuse module-scoped scratch `Vector3`/`Quaternion` instances, fixed-size `InstancedMesh` / particle pools (`MAX_PUFFS = 1280` with `DynamicDrawUsage` and partial `addUpdateRange` uploads), precomputed terrain bounds/LOS ceiling shortcuts, 10–20 Hz wildlife floor/roam stepping, and chunked `rAF` terrain bitmap rendering (`minimap.ts`, `mapChart.ts`) to prevent frame hitches.
2. **Lifecycle & HMR cleanup**: Event listeners bind through an `AbortController` (`ac.signal`), and `main.ts` registers `import.meta.hot.dispose(cleanup)` so GPU geometries/materials (`disposeObjectTree`) and `AudioContext` tear down cleanly during `bun --hot` reloads.
3. **Strict CSP & XSS posture**: [index.html](../index.html) forbids inline scripts, inline styles, and `eval`. Never introduce `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or inline `style="..."` — [tests/app.test.ts](../tests/app.test.ts) will fail CI if any appear.
4. **Validated `localStorage` persistence**: Mission best times (`flight-sim-mission-records` JSON), graphics quality (`flight-sim-graphics-quality`), discovery logbook progress (`flight-sim-logbook` JSON), and ghost tracks (`ghost.ts` JSON with quota eviction) sanitize structured payloads with strict key/type/range checks, best landing scores (`hud.ts`) validate plain integer strings (`0`–`100`), and all storage accesses (including throwing `localStorage` getters) fail safely without crashing.

---

## 7. Development Workflow, Tests & Deployment

```mermaid
flowchart LR
  DEV["Local Dev: bun run dev (HMR)"] --> CHECK["bun check (Strict TS)"]
  CHECK --> LINT["bun run lint (0 warnings)"]
  LINT --> TEST["bun test (6 test suites)"]
  TEST --> BUILD["bun run build (dist/)"]
  BUILD --> DEPLOY["bun run deploy (wrangler -> Cloudflare Workers)"]
```

### Common Commands
```bash
bun install      # Install Three.js & Wrangler
bun run dev      # Start local HMR dev server
bun check        # Strict TypeScript type check
bun run lint     # Type-aware lint (max-warnings=0)
bun test         # Run all unit & contract tests
bun run build    # Produce minified production bundle in dist/
bun run preview  # Serve dist/ locally via Wrangler
bun run deploy   # Build and publish to Cloudflare Workers
```

### Test Suite Breakdown (`tests/`)
Because simulation logic is decoupled from WebGL/DOM, tests run fast under `bun test` without headless browsers:

| Test File | What It Verifies |
| :--- | :--- |
| [tests/physics.test.ts](../tests/physics.test.ts) | Terrain heightmap, runways, building/landmark (including rotated Hydro Dam & parametric collision ordering)/vehicle collisions, prop/float (`gearJam` water landings)/jet/F/A-18E/VTOL/X-52 envelopes, elevated helipads & underpass ground-effect, wake turbulence, G-strain, thermals, failures/runway & carrier belly landings, fuel burn, and `CVN-71` deck wreck advection guards/wire/catapult ops. |
| [tests/controls.test.ts](../tests/controls.test.ts) | Progressive keyboard curves, `applySoftLimit` monotonicity, deadzones, inverted and non-hover AoA assist guards, `assist`/`manual`/gamepad modes, flaps, trim, and VTOL nozzles. |
| [tests/weapons.test.ts](../tests/weapons.test.ts) | Seeker lock cones (`12°`), AIM-9 PN guidance, WOW ground safety interlock, F-16/F-35B/F/A-18E loadouts, evasive flare-popping bandits (`enemyDecoy` spoofing), Monolith/volcano impacts, pilotless/prop/X-52 lockouts, Winchester target-clearing, bounded turret lead, countermeasure flare ring eviction (`MAX_ACTIVE_FLARES`), CIWS 4-hit shootdown & flak decay/SAM LOS, ambient friendly fire, missile cam linger switching, and carrier/target damage. |
| [tests/gameplay.test.ts](../tests/gameplay.test.ts) | All 20 missions (including `ESCORT LOST` & `BOLTER` rejection), ambient airport/vehicle progression/flocks, `VIPER-2` wingman commands, 33-entry logbook parsing & combos, PNW forest ecology, hangar briefings, coastal landmarks & civilization systems, `worldLife` ships/whales/mountain wildlife/SAR/dispatches, firefighting (`carrier-wash`), refuel/rearm, failures/fire-bottle return codes, ejection (carrier/frigate/roof/deck guards & unmanned `aircraft-impact`), replay, ghost tracks (byte-budget & `QuotaExceededError` eviction), storage guards, and out-of-order radio sequences. |
| [tests/navigation.test.ts](../tests/navigation.test.ts) | Aviation math/bearings (`-0`/`NaN` guards, `smoothstep` edge cases), `segmentIntersectsBox`, bidirectional ILS/PAPI guidance, tower/chase cameras, minimap & full-world chart projections/chunked `renderChartTerrainRows` parity/viewport clamping/landmark hits, `interpolateFlightPose` heading & roll seam wrap, gauges, and quality presets. |
| [tests/app.test.ts](../tests/app.test.ts) | Web Audio mixer/Safari `'interrupted'` recovery/pause/mute sub-gain silence/Beaver water splash/`NaN` clamping/`onended` cleanup, HTML/HUD element ID parity, strict CSP & unsafe-sink checks, GLSL `smoothstep` bounds across `shaders.ts` & `world.ts`, procedural jet geometry/left-wing swept flaps/`pushRibbonQuad` CCW winding/`disposeObjectTree` sprite guards, and production `Bun.build` verification. |
