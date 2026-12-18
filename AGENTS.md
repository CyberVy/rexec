## Project Structure

- `core/`: Universal environment-agnostic shared engine primitives runnable in any JavaScript runtime (Browser, Cloudflare Workers, Node.js). Must NOT import `node:*` or runtime-specific modules.
    - `protocol.ts`: Shared protocol types and message envelopes across Server, Agent, and Caller.
    - `transport/`: Shared byte channel. WebSocket connection and binary frame envelope. Payloads stay opaque.
        - `framing.ts`: Channel domain binary packet multiplexing (Transfer 0x01, Forward 0x02, PTY 0x03).
        - `ws.ts`: WebSocket client channel (`WsClient`).
    - `file/`: Universal file & directory streaming contracts (`FileSource`, `FileSink`, `ProgressInfo`).
- `adapters/`: Runtime-specific shared adapters outside `core/`.
    - `node/`: Node.js shared adapters used by both `agent/` and `caller/cli/`.
        - `file.ts`: Node.js filesystem and streaming `tar` packaging adapter (`create_node_source`, `create_node_sink`).
- `server/`: Cloudflare Workers & Durable Objects relay hub (`RexecHub`; isolated via `server/tsconfig.json`).
- `agent/`: Remote worker node daemon running on target servers (Node.js, builds `dist/rexec-agent.mjs`).
    - `task.ts`: Subprocess execution and lifecycle management (`TaskManager`).
    - `forward_manager.ts`: Multiplexed TCP socket forwarding manager (`ForwardManager`).
    - `transfer_manager.ts`: Multiplexed WebSocket transfer session management (`TransferManager`).
    - `pty_manager.ts`: Remote pseudoterminal session manager (`PtyManager`).
- `caller/`: Calling client domain (universal SDK + CLI entry).
    - `sdk/`: Universal calling SDK using 100% Web Standard APIs (`RexecCaller`, `exec_command`, `pull_http`, `push_http`, `open_forward_tunnel`, `open_pty_session`), consumed by `caller/cli/`, `frontend/`, and `extensions/vscode/`.
    - `cli/`: Local command-line interface caller for terminal users (Node.js, builds `dist/rexec.mjs`).
- `frontend/`: Application frontend GUI and Web UI (React, Vite, Tailwind; isolated via `frontend/tsconfig.json`).
    - `app/`: Application UI entry points and shells.
        - `index.html`: SPA HTML shell entry.
        - `main.tsx`: SPA entry mount point.
        - `App.tsx`: Main application root component.
        - `globals.css`: Global styles, font imports, and Tailwind setup.
    - `blocks/`: Business-facing React UI blocks composed from base components (e.g. `ExecBlock.tsx`, `TerminalBlock.tsx`, `StatusHeader.tsx`).
        - Put app-specific composite UI here and bind it directly to domain controllers.
    - `components/`: Base reusable UI components and UI infrastructure.
        - Put framework-level or reusable domain-agnostic primitives here.
        - Organized by UI system role into `views/` (display primitives), `controls/` (interactive controls), `presentation/` (portals, transitions, modals, sheets, popovers, context menus), `containers/` (view/lifecycle containers), `observers/` (DOM/viewport observers), `feedback/` (haptic feedback), and `styles/` (global tokens, palette, and base CSS), exposed solely through `@/components`, `@/components/hooks`, and `@/components/utils`.
    - `core/`: Domain logic, algorithms, and application state coordination.
        - `controllers/`: Centralized reactive state and data controllers (`exec_controller.ts`, `pty_controller.ts`, `session_controller.ts`).
    - `infra/`: Infrastructure, platform adapters, Web IPC client, and utilities.
        - `web_ipc.ts`: Frontend-side Tauri IPC adapter.
        - `storage/`: Normalized client storage and caching adapters.
    - `inject/`: Client-side scripts injected directly into external WebViews.
        - Organized into `infra/` (environment/IPC polyfills) and `core/` (product logic injections).
    - `sw/`: Service worker source (packaged to `dist/sw.js` in build, served in-memory by Vite in dev).
        - `core/`: Core service worker logic.
        - `infra/`: Service worker infrastructure/adapters.
        - `main.worker.ts`: Entry worker script.
- `src-tauri/`: Tauri (Rust) backend and native app configuration.
    - `src/main.rs`: Desktop/mobile app entry point.
    - `src/lib.rs`: Shared Tauri command/runtime wiring.
    - `src/commands/`: Backend IPC commands exposed to the web frontend.
    - `src/webview/` and `src/window/`: Controllers for Tauri WebView and native window management.
    - `src/logging.rs`: Application logger setup.
    - `Cargo.toml`: Rust package manifest.
    - `capabilities/`: Tauri capability allowlists.
    - `tauri.conf.json`, `tauri.ios.conf.json`: Platform configs.
- `cli/`: Local developer tools.
    - `debug/`: Frontend debug bridge (`plugin.ts`, `host/`, `browser/`, `shared/`) for host-to-browser agent communication and UI debugging.
    - `plan/`: Heavy-task plan CLI (`npm run plan -- <cmd>`) managing `.agent/plans/<name>/plan.json` state machines, recursive task splitting, conflict detection, and verification gates.
- `e2e/`: Self-contained end-to-end verification harness (`serve.ts`, `run.ts`, `helpers.ts`) and black-box scenario suites. Sole permanent test directory in the repository (no white-box unit tests; temporary repro scripts belong in `.debug/scripts/`).
- `extensions/`: Editor integrations.
    - `vscode/`: Visual Studio Code extension for Agent status, port forwarding, and terminal.
- `dist/`: Standalone build distribution outputs and binary entries (`rexec`, `rexec-agent`, frontend assets).
- `public/`: Static assets, icons, and `manifest.json`.
- `draft/`: Temporary sandboxes and development draft files.
- `ARCHITECTURE.md`: Internal design of the Hub, Agent, and Caller (components, channels, PTY, forwarding, transfers). See [ARCHITECTURE.md](ARCHITECTURE.md).

## Data Architecture (Event-Driven Producer-Consumer)

The frontend application adheres to a strict **Event-Driven Producer-Consumer Architecture** separated into three distinct tiers:

```
┌────────────────────────────────────────────────────────┐
│               Data Generator (No Events)               │
│  - Stateless asynchronous/synchronous data producers   │
│  - API clients, parsers, transformers & algorithms     │
└───────────────────────────┬────────────────────────────┘
                            │ Raw data / Domain entities
                            ▼
┌────────────────────────────────────────────────────────┐
│               Data Controller (With Events)            │
│  - Single source of truth (SSOT) & state orchestrator  │
│  - Caching, deduplication, persistence & lifecycles    │
│  - Framework-agnostic state & event dispatch           │
└───────────────────────────┬────────────────────────────┘
                            │ Reactive snapshots & events
                            ▼
┌────────────────────────────────────────────────────────┐
│             Data Consumer (UIs, Tests, Adapters)       │
│  - Reactive UI bindings (`useSyncExternalStore`)       │
│  - Test runners, debug bridges & CLI utilities         │
│  - External IPC handlers & platform adapters           │
└────────────────────────────────────────────────────────┘
```

### 1. Data Generator (No Events)

- **Definition**: Stateless data-producing modules responsible for fetching raw inputs, parsing, algorithmic transformation, and low-level data extraction. Data Generator is an architectural role rather than a directory boundary; generator modules may live under `frontend/core/` or `frontend/infra/`.
- **Constraints**:
    - **No Application Events**: Must NOT publish application or domain state-change events, maintain external subscription registries, or couple with reactive view lifecycles. Low-level event-based APIs may be used internally.
    - **No Owned Application State**: Must return results through values or Promises and must not own long-lived application state, domain caches, or persistence lifecycles. External I/O may be nondeterministic.

### 2. Data Controller (With Events)

- **Definition**: Centralized domain state coordinators and reactive event dispatchers (located under `frontend/core/controllers/`).
- **Responsibilities**:
    - Serves as the **Single Source of Truth (SSOT)** for domain state.
    - Coordinates Data Generators, performs caching, indexing, deduplication, and persistence.
    - Exposes framework-agnostic, read-only state snapshots and dispatches granular domain events via `EventTarget` when internal state mutates.
    - Must remain independent of React and other UI frameworks; consumer-side adapters are responsible for translating controller state and events into framework-specific reactive contracts.
- **Constraints**:
    - Controllers own mutation logic and state lifetimes; all state transitions must occur through explicit controller methods.

### 3. Data Consumer (UIs, Tests, External Adapters)

- **Definition**: Observers and consumers that react to controller state changes or invoke controller commands.
- **Roles**:
    - **UI Blocks & Components**: React rendering must consume Controller snapshots through `useSyncExternalStore`-based hooks. Tests, debug tools, IPC adapters, and other non-React consumers may observe Controller events directly.
    - **Tests & Debug Bridges**: Automated verification scripts and CLI evaluators querying snapshots or observing dispatched events.
    - **Platform & IPC Adapters**: External message handlers dispatching payloads directly into controller actions.
- **Constraints**:
    - **Unidirectional Flow & Anti-Bypass**: Consumers must NEVER bypass a Data Controller to interact directly with a Data Generator when a Controller exists for that domain.
    - **No Manual Domain-State Sync**: UI consumers must not mirror controller-owned domain state into component state through effects. Ephemeral UI state that is not owned by a Controller remains local to the component.
    - **Zero Cross-Block Callback Drilling**: Do NOT forward domain action callbacks through intermediate UI blocks. An immediate parent-child callback is permitted when the parent handles it directly rather than forwarding it further.
    - **Minimal Block Props**: Props for domain blocks (`frontend/blocks/`) must NEVER duplicate, proxy, or shadow state and action logic that can be directly managed or derived by a domain Controller. Reserve props only for instance-specific context (e.g., item records in list renderers, slot composition) or local configuration that the Controller does not own.

## Storage Architecture (Normalized Index-Data Separation)

The client-side persistence layer (`LocalForage` / IndexedDB) adheres to a strict **Index-Data Separation and Normalized Storage Pattern**:

```
┌────────────────────────────────────────────────────────┐
│                   Index / Order Store                  │
│  - Dedicated sequence and index registries ('orders')  │
│  - Key: <collection_key> -> Value: string[] (ID list)  │
└───────────────────────────┬────────────────────────────┘
                            │ Sequence of Entity IDs
                            ▼
┌────────────────────────────────────────────────────────┐
│                   Entity Data Stores                   │
│  - Pure, strongly-typed domain records & caches        │
│  - Key: <entity_id> -> Value: TEntity                  │
└───────────────────────────┬────────────────────────────┘
                            │ Batched hydration
                            ▼
┌────────────────────────────────────────────────────────┐
│               Data Controller & Snapshot               │
│  - Assembles hydrated view entities into memory        │
│  - Dispatches tearing-free reactive snapshots to UI    │
└────────────────────────────────────────────────────────┘
```

### 1. Pure Entity Stores (No Magic/Index Keys)

- **Primary Key Constraint**: Every entity store must use the entity's unique identifier (`id` or `<entity>_id`) as its key, and store exclusively pure entity records (`TEntity`).
- **Zero Key Pollution**: Entity stores must NEVER mix metadata, index arrays, or magic keys (e.g., `"order"`) into the entity key-space.
- **Single Type Integrity**: Store instances must be strongly typed without union types (e.g., `LocalForageMap<TRecord>`, strictly avoiding `LocalForageMap<TRecord | string[]>`).

### 2. Dedicated Index & Sequence Stores

- **Index Isolation**: Display sequences, custom orderings, and bounded ID queues must be isolated in dedicated index stores (e.g., `"orders"` store).
- **Zero Write Amplification**: Persistent reordering, front-promotion, and re-indexing operations mutate only the index store (`string[]`), while Controllers update their in-memory state as needed. These operations must not rewrite unchanged entity records.

### 3. Separation of Domain Entity vs User State

- **Entity Purity**: Base domain entities must strictly represent objective, stateless domain metadata.
- **Relational / Event Data**: User interactions, access logs, and custom associations must be decoupled into distinct relational records or dedicated domain controllers rather than injected directly into base entity models.

### 4. Normalized Hydration Flow

- **Hydration Responsibility**: Controllers read ordered ID lists from index stores, batch-hydrate entities from corresponding entity caches, and replace snapshot references when state changes. Consumers must treat returned snapshots as immutable.

## Naming Conventions

- Types, interfaces, classes, enums, and type aliases: `PascalCase` (e.g. `RexecHub`, `AgentToHubMessage`, `TerminalBlockProps`).
- React components: `PascalCase` filenames and exports (e.g. `StatusHeader`, `TerminalBlock`).
- React component props types: component name plus `Props` in `PascalCase` (e.g. `TerminalBlockProps`).
- Blocks: `PascalCase` filenames and exports under `frontend/blocks/`.
- React hooks: `camelCase` names starting with `use` (e.g. `useWindowSize`, `useViewSwitcher`).
- Functions and methods: `snake_case` (e.g. `format_ws_url`, `create_node_source`).
- Variables, parameters, refs, and local state values: `snake_case` (e.g. `task_id`, `auth_token`, `current_session_id`).
- Constants: `SCREAMING_SNAKE_CASE` for module-level immutable values / semantic constants; use `snake_case` for local values and function bindings.
- Type imports: use `import type` when importing only types.
- Path aliases: prefer `@/` for imports within `frontend/`, `@core/` for imports from `core/`, `@adapters/` for imports from `adapters/`, and `@caller/` for imports from `caller/`.
- WebView injection scripts: entry point is `frontend/inject/index.ts`, bundled via Vite's `virtual:inject` plugin and registered at startup through native `set_runtime_inject_script`. Sub-modules under `frontend/inject/` may use `*.inject.ts` naming.
- Type Definitions: Follow the proximity principle (define types close to where they are used). Avoid creating separate type files (like `types.ts` or `*.types.ts`) unless the type declarations are highly complex or repeatedly reused across multiple files.
- Descriptive Naming: All variable, function, component, and file names must clearly reflect their purpose and responsibility. Use readable, self-explanatory names and strictly avoid generic, vague, or obscure names (e.g. prefer `is_sidebar_open` over `temp` or `flag`).
- External Naming: Preserve names required by external APIs, framework contracts, serialized payloads, and implemented or overridden interfaces.

## UI & Dialog Rules

- **Zero-Effect Policy in Blocks (Enforced by Oxlint)**: `frontend/blocks/` must be 100% zero-effect (no `useEffect` or `useLayoutEffect`). Derive state during render, coordinate domain state via Controllers (`useSyncExternalStore`), dispatch user actions in event callbacks, or use Callback Refs and reusable primitives from `frontend/components/` for DOM interactions.
- **Emoji Prohibition (Enforced by Oxlint)**: Do not use emojis in any UI text or icons.
- **Self-Expressive UI & Concise Copy**: The UI must express itself through layout, icons, and state rather than explanatory text. Keep copy as short as possible; do not over-describe, add instructional filler, or restate what the interface already makes evident.
- **Color Tokens (Enforced by Oxlint in TSX)**: Colors come only from two sources: semantic tokens in [tokens.css](frontend/components/styles/tokens.css) (`ui-*`, e.g. `bg-ui-fill-subtle`, `text-ui-accent`) and the decorative palette in [palette.css](frontend/components/styles/palette.css) (`decorative-{family}-{shade}`, e.g. `text-decorative-green-700`, plus `decorative-black` / `decorative-white`). Tailwind default color classes (e.g. `red-500`, `white`, `black`) are disabled; never write raw hex/rgb/hsl values in components. Default to neutral `ui-*` tokens. Success, destructive, and warning meanings must use the matching `ui-*` token (and its `-subtle` variant), never the decorative palette. Use `decorative-*` only for non-semantic styling (covers, gradients, tags, text highlights) or colors the developer asks for; do not add colors arbitrarily, and add `dark:` variants where contrast requires it. Never remove or alter existing colors or tokens unless explicitly requested. If no color fits, ask the developer before adding one. CSS files (including `*.module.css`) follow the same rule: use `var(--ui-*)` or `var(--color-decorative-*)`, never raw colors.
- **Animation Performance (CPU)**:
    - **High-Frequency & Looping Animations**: Continuous, high-frequency, or infinite animations (e.g., playback indicators, spectrum bounces, pulsing effects, spinners) MUST strictly use composited, hardware-accelerated properties (`transform`, `opacity`) to prevent CPU layout reflow and repaint thrashing.
    - **Low-Frequency & Discrete Transitions**: Infrequent, one-off state transitions triggered by user interaction (e.g., play/pause toggles, accordion expansion) may animate layout properties (e.g., `height`, `width`) when geometric fidelity (such as preserving true circular/capsule `border-radius` without affine scale distortion) is required, provided the transition is brief and layout impact is localized.
- **Filter & Effect Restraint (GPU)**: Do not abuse CSS filters (e.g., `blur`, `backdrop-filter`) and animations that cause excessive GPU overhead and rendering bottlenecks.
- **Icons & SVGs**: Use `lucide-react` icons directly at the call site. Do not add icon wrapper modules. Inline `<svg>` is allowed only when no Lucide icon can express the visual (e.g. progress rings).
- **Modals & Dialogs**:
    - Do not use native window dialogs (`window.alert`, `window.confirm`, `window.prompt`). This is enforced by Oxlint.
    - Use [Modal.tsx](frontend/components/presentation/Modal.tsx) and [FullscreenSheet.tsx](frontend/components/presentation/FullscreenSheet.tsx) to build modals, sheets, and dialog components.
    - Use [Popover.tsx](frontend/components/presentation/Popover.tsx) for anchored overlay menus and [Transition.tsx](frontend/components/presentation/Transition.tsx) when custom standalone transitions are needed.

## Layering Rules

- **Universal Core Isolation**: `core/` must remain 100% environment-agnostic — it must NEVER import `node:*` built-ins or anything from `adapters/`, `server/`, `agent/`, `caller/`, `frontend/`, or `extensions/`.
- **Runtime & Endpoint Isolation**: `server/`, `agent/`, and `caller/` must NEVER import from each other or from `frontend/`. `caller/sdk/` must remain environment-agnostic (no `node:*`, `adapters/node/`, or `caller/cli/`). Non-Node environments (`server/`, `frontend/`) must NEVER import from `adapters/node/`.
- **UI vs Non-UI Directories**: React UI components, UI-specific React hooks, and JSX rendered by the main application may exist only in `frontend/app/`, `frontend/blocks/`, and `frontend/components/`. All other directories under `frontend/` (such as `frontend/core/`, `frontend/infra/`, `frontend/inject/`, and `frontend/sw/`) as well as `core/`, `adapters/`, `server/`, `agent/`, and `caller/` are Non-UI environments.
- **Non-UI Isolation**: Non-UI environments must NEVER import modules from `frontend/app/`, `frontend/blocks/`, or `frontend/components/`.
- **Component Isolation**: `frontend/components/` must NEVER import from `frontend/app/`, `frontend/blocks/`, or `frontend/core/`. Keep business UI and domain dependencies out of reusable components.
- **Infrastructure Isolation**: `frontend/infra/` must NEVER import from `frontend/core/`.
- The import restrictions above apply to runtime imports, type-only imports, dynamic imports, and re-exports, and are enforced by Oxlint.
- **Web IPC Communications**:
    - All communication between frontend web app and backend Rust must utilize the Web IPC layer (e.g., [web_ipc.ts](frontend/infra/web_ipc.ts)).
    - Shared data types used across the IPC boundary should follow the general type rules and be defined close to their usage/IPC client implementation.

## Base Rules

- Format files using `oxfmt` (`npm run format`) and lint using `oxlint` (`npm run lint`).
- Typecheck and run comprehensive checks using `npm run check` (`oxlint` + `npm run typecheck`).
- **Source Code & Runtime as SSOT**: Source code and live runtime data are the Single Source of Truth (SSOT), never historical knowledge or outdated assumptions. Always verify facts against current code and runtime state.
- **Minimalist & Clean Code**: Keep edits minimal, direct, and targeted. Avoid sweeping reformatting, unnecessary fallback mechanisms, and defensive over-engineering. Prioritize human readability and simplicity.
- **Single Concern Ownership**: Every concern (validation, transformation, lifecycle control, error formatting) must have exactly ONE designated owner layer. NEVER split, smear, or partially handle the same responsibility across multiple modules. If a layer owns a concern, it must handle it completely and decisively.
- **Direct Flow & Zero Re-wrapping**: When an upstream or downstream component already returns a complete, well-formed contract, pass it through directly. NEVER redundantly unpack, inspect, and reconstruct well-formed objects or streams across intermediate layers. Avoid paranoid multi-layer defensive programming.
- **Standard Primitives Over Trivial Wrappers**: Prefer language and platform standard APIs directly over thin helper functions that add no domain logic. Maintain a high signal-to-noise ratio (SNR) across the codebase: the codebase serves as in-context prompt training for future AI sessions, and redundant boilerplate actively degrades model reasoning.
- **Refactor Before Feature**: Review whether existing mechanisms can support a new design before extending them. Stop and seek developer approval before changing a foundational abstraction, public cross-module interface, persistence model, or architectural ownership boundary. Ordinary local refactoring does not require separate approval.
- **Root-Cause Refactor Over Patching**: When fixing an issue, after locating the problem, avoid immediately applying a patch-style workaround. First evaluate whether the root cause stems from a local architectural flaw; if so, resolve it through refactoring rather than patching, and inform the developer to seek approval before proceeding.
- **Style Consistency**: Match existing naming, formatting, and import styles in every file. Format modified files using `oxfmt` (`npx oxfmt <file>`) to ensure correct indentation, consistent layout, and unambiguous DOM hierarchy.
- **Interface Reuse & Dependencies**: When importing from outside a module, prefer its public `index.ts` exports. Within the same module, use direct relative imports when they are clearer and avoid cycles. Module `index.ts` files must use explicit named re-exports (`export { ... }` / `export type { ... }`) and never `export *` (enforced by Oxlint). Sub-module exports do not need to be re-exported into an outer `index.ts` when keeping them at the sub-module entry avoids tree-shaking issues or unnecessary coupling; consumers may import directly from that sub-module entry. Reuse existing types and interfaces when suitable. Do not add dependencies or design complex public interfaces without developer approval.
- **Zero-Dependency Target Runtimes**: Agent and Caller CLI runtimes must remain zero-dependency on target machines.
- **Local Verification**: After editing TypeScript or TSX files, run `npm run check`. Also run the relevant build or Cargo verification when modifying build configuration, generated entry sources, IPC boundaries, or Rust code.

## Heavy Task Workflow

Tasks that are too large to finish reliably in one pass must be split and tracked via the plan CLI (`npm run plan -- <cmd>`, source in [cli/plan/](cli/plan)) before any implementation starts.

- **Trigger**: Treat a task as heavy if any of these applies: it has multiple interdependent phases where later steps depend on earlier results, it spans several architectural layers that each need separate verification, its requirements are ambiguous and need design decisions first, or it is unlikely to finish within one session. Touching roughly 10 or more files is a hint, not a trigger by itself; mechanical bulk edits (renames, formatting, uniform replacements) do not count. Small, clear tasks skip this workflow.
- **CLI as Single Interface**: Plan files live at `.agent/plans/<plan_name>/plan.json` (git-ignored). Always read and mutate plans exclusively through `npm run plan -- ...` — NEVER edit `.agent/plans/` JSON files directly.
    - Core commands: `list`, `init <plan>` (stdin JSON or `--file`), `approve <plan>`, `status <plan>`, `next <plan>`, `get <plan> <task_id>`, `split <plan> <task_id>` (stdin JSON or `--file`), `start <plan> <task_id>`, `handoff <plan> <task_id>`, `done <plan> <task_id>`, `block <plan> <task_id> --reason "..."`, `unblock <plan> <task_id>`.
    - Each task specifies `goal`, `write_set` (repo-relative paths/directories), `depends_on`, `constraints`, `acceptance`, and `verify` (shell commands executed as a gate by `done`; use `[]` when no command check applies).
- **Confirm First**: Run `init <plan>` to create the initial plan (`approved: false`), then stop and present the plan to the developer. Only call `approve <plan>` and begin execution after explicit developer approval.
- **Recursive Splitting**: Only leaf tasks are executable; container task statuses are derived from their leaves. If a `todo` or `doing` leaf task is still too large for one reliable session, break it down further with `split <plan> <task_id>` until every leaf is an atomic, verifiable unit.
    - Splits whose child `write_set` stays within the parent's `write_set` are accepted automatically without pausing for re-approval.
    - Splits that expand beyond the parent's `write_set` are rejected by default (pass `--reapprove` only when expanding scope intentionally, which resets `approved: false` for developer review).
- **Execution**: Every cold-start executor (sub agent or new session) uses `npm run plan`: check `list` / `next <plan>` to find ready leaves, inspect the assigned leaf with `get <plan> <task_id>` (which includes ancestor constraints and dependency handoffs), transition it with `start`, execute it, record decisions/pitfalls with `handoff`, and finish via `done`. Resume an unfinished plan instead of re-planning. Dispatch sub agents with a pointer prompt instead of copying plan content, e.g. `Run npm run plan -- get <plan> T1.2, execute it, and record handoff via npm run plan -- handoff <plan> T1.2.`
    - If several unfinished plans exist and the target is unclear, ask the developer which one; do not guess.
    - If a task is already `doing`, assume a previous executor was interrupted: inspect `git status` / `git diff` first, then continue or redo it.
    - If the plan conflicts with reality (an assumption does not hold, or the work requires changes beyond the task scope), do not improvise a workaround: run `block <plan> <task_id> --reason "..."` and stop so the developer can revise the plan.
    - If sub agents are supported, non-overlapping ready leaves (see `parallel_groups` from `next <plan>`) may run in parallel; `start` enforces `write_set` conflict prevention against active `doing` tasks.
    - If sub agents are not supported, execute at most one or two leaf tasks, then stop and report progress; the developer resumes by starting a new session.
- **Sub Agent Contract**: A sub agent returns only a short summary (what was done, files changed, verification result, open issues) and records details via `handoff <plan> <task_id>`. The main agent acts as scheduler and calls `done <plan> <task_id>`, which executes the task's `verify` commands as a hard gate before marking the leaf `done`.

## AI Debugging & Autonomous Troubleshooting

### Verification & Debugging Model (Debug vs. Repro-Script vs. E2E)

Keep runtime debugging, temporary bug reproduction, and permanent tests strictly separated so verification stays high-signal without blocking refactoring or polluting context:

- **Debug Harness & Logs (`.debug/`, git-ignored)**: Live runtime observability and interactive inspection (structured JSONL logs, local dev/debug servers, debug bridges). Used to diagnose live behavior locally without relying on remote or manual deployments.
- **Repro-Script (`.debug/scripts/`, git-ignored)**: Disposable, incrementally grown reproduction and assertion scripts created for active bug fixes. Lives only for the duration of the debugging loop and is deleted once the fix is verified — never committed as permanent test code.
- **Permanent Tests (`e2e/`, tracked)**: The **sole** permanent test directory in the repository. Contains only black-box end-to-end suites guarding durable external behavioral contracts (CLI, HTTP/WS APIs, public SDKs, or user-visible flows). Do **not** add white-box unit tests or internal-module mocks: internal implementations evolve frequently through refactoring, and implementation-coupled tests drag down velocity and pollute agent context.
- **Promotion Rule**: Treat tests as a maintenance liability, not an unbounded asset. Only promote a check from `.debug/scripts/` into `e2e/` when it verifies a high-value external contract worth regressing permanently, and only after explicit developer confirmation.

### Local E2E Verification

- Verify features, refactors, and bug fixes locally against the repository's self-contained E2E harness (see [e2e/README.md](e2e/README.md) for harness commands, suites, and log paths).
- Start the local E2E runtime when required (`npm run e2e:serve`) and run suites via `npm run e2e` (or targeted suites via `npm run e2e -- <suite>`).
- When a suite fails, inspect the structured execution logs and history under `.debug/` to trace the root cause before editing source code.

### Iterative Repro-Script Debugging Loop

For non-trivial stateful, timing-sensitive, interactive, or multi-round bugs, do NOT repeatedly run disposable inline snippets. Instead, maintain a persistent, incrementally growing reproduction script under `.debug/scripts/` (git-ignored) and iterate in a tight red-green loop:

- **Persist & Reuse the Harness**: Save the reproduction and assertion script to `.debug/scripts/<topic>.ts` (runnable via `npx tsx .debug/scripts/<topic>.ts`, invoking local CLIs, APIs, or debug bridges as applicable) so every run produces concise pass/fail output without polluting context with repeated inline code.
- **Probe-Driven Capture**: When an edge case is not caught by the current script, inject temporary diagnostic probes to record exact state transitions, timing, or event sequences while reproducing it once.
- **Codify & Verify Red First**: Append the newly captured trigger conditions and assertions into the same `.debug/scripts/<topic>.ts` file (preserving all prior cases to prevent regressions), and run it to confirm it reproduces the failure before editing production code.
- **Autonomous Fix Loop**: Iterate on the root-cause fix against the accumulated repro script until every case passes reliably. Repeat the probe -> codify -> fix cycle for any remaining edge cases.
- **Cleanup & Promotion**: Before finishing, remove all temporary diagnostic probes from source files, re-run the full repro script and `npm run check`, and delete the temporary script in `.debug/scripts/` (or ask the developer before promoting durable external-contract checks into [e2e/](e2e)).

### Frontend Debug Bridge

When running the frontend development server via `npm run dev`, a debug bridge is automatically mounted via [plugin.ts](cli/debug/plugin.ts) that allows direct, silent bidirectional communication with the browser/WebView context. Before starting the dev server, check if it is already running to avoid duplicate instances.

- **Frontend Logs**: Read [logs.jsonl](.debug/frontend/logs.jsonl) (in JSON Lines format) to inspect console output and errors in real-time.
- **Execute Commands**: Synchronously execute JavaScript code in the browser/WebView context using [eval.ts](cli/debug/host/eval.ts):
    ```bash
    npm run debug:eval -- "document.title"
    ```
    This prints the response directly to stdout, for example:
    ```json
    {
        "success": true,
        "result": "App Title"
    }
    ```
- **UI Inspection & Interaction CLI**: Inspect visible interactive elements and dispatch touch/mouse interactions without writing inline DOM queries using [ui.ts](cli/debug/host/ui.ts):
    ```bash
    npm run debug:ui -- snap
    npm run debug:ui -- tap "<target>"
    ```
- **Execution History**: The history of executed commands and their results is stored in [history.jsonl](.debug/frontend/history.jsonl).
- **Repro-Script Integration**: For stateful or interactive UI bugs, follow the Iterative Repro-Script Debugging Loop above and reuse [bridge_client.ts](cli/debug/host/bridge_client.ts) or `debug:ui` inside `.debug/scripts/<topic>.ts`.
