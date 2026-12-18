# End-to-End Verification (`e2e/`)

Black-box end-to-end verification harness and suites for `rexec`.
It orchestrates a local Cloudflare Worker Hub (`wrangler dev`) and a local Node Agent (`dist/rexec-agent.mjs`), runs scenario-based suites against external contracts (CLI, HTTP, WebSocket, public SDK), and records structured diagnostics under `.debug/engine/`.

## Scope & Policy

- **E2E only**: `e2e/` is the sole permanent test directory in this repository. Do not add white-box unit tests or internal-module mock suites here.
- **Temporary repros**: Ephemeral bug reproduction scripts belong in `.debug/scripts/` (git-ignored) and are removed once the bug is fixed.

## Directory Structure

- `e2e/serve.ts`: Starts the local Worker Hub and local Agent, pipes logs to `.debug/engine/*.jsonl`, and writes `.debug/engine/config.json`.
- `e2e/run.ts`: Sequential test runner (`npm run e2e`, optionally filtered by suite names).
- `e2e/helpers.ts`: Shared CLI execution and history recording helpers.
- Suites:
    - `basic.ts`: Hub health check, stdout echo, and stderr / non-zero exit code propagation.
    - `env_cwd.ts`: Remote directory isolation and shell pipeline execution.
    - `abort.ts`: SIGINT abortion and remote child process termination.
    - `orphan.ts`: Process reaping on caller abort, close, and abrupt SIGKILL.
    - `large_output.ts`: Streaming fidelity under high-volume chunked output.
    - `file_transfer.ts`: File and directory push/pull integrity.
    - `forward.ts`: Multiplexed TCP port forwarding.
    - `tty.ts`: Remote PTY sessions, resize, detach/attach, reconnect, and flag passthrough.
    - `heartbeat.ts`: Standalone fault-injection peer verifying real Agent reconnect and token takeover (does not require `e2e:serve`).
- `.debug/engine/` (git-ignored):
    - `config.json`: Live target info written by `serve.ts` (removed on exit).
    - `worker.jsonl`: Cloudflare Worker Hub logs.
    - `agent.jsonl`: Local Agent logs.
    - `history.jsonl`: Execution history, timings, and test verdicts (`PASS` / `FAIL`).

## Usage

### 1. Start the Local E2E Environment

```bash
npm run e2e:serve
```

### 2. Run Suites

```bash
# Run all suites
npm run e2e

# Run specific suites
npm run e2e -- basic
npm run e2e -- forward tty
npm run e2e -- heartbeat
```
