# Rexec for Visual Studio Code

Official VS Code extension for [Rexec](https://github.com/CyberVy/rexec), providing multi-node status monitoring, live CPU/memory/GPU/disk metrics, grouped detached task management, interactive remote PTY terminals, and multiplexed port forwarding directly inside VS Code.

## Features

### Multi-Node Overview (`Nodes`)
- Shares `~/.config/rexec/config.json` with the `rexec` CLI and optionally detects workspace `.env` (`REXEC_HUB`, `REXEC_TOKEN`).
- Displays every configured node simultaneously with online/offline status, running task count, and resource summary (`CPU · MEM · GPU`) — no modal node switching required.
- Inline actions on online nodes: open an interactive remote PTY shell, run a detached background task, or forward a remote port directly.
- Backed by pooled HTTP/2 connections per origin and pauses polling automatically when VS Code is unfocused.

### Multi-Node Resource Monitor (`Resources`)
- Displays live CPU usage/load, memory, each NVIDIA GPU (utilization, VRAM, temperature), and mounted disks grouped by online node for side-by-side comparison.
- Threshold coloring highlights high utilization (yellow >= 75%, red >= 90%).

### Grouped Task Panel (`Tasks`)
- Lists detached tasks across all online nodes, grouped by node.
- Start a new detached task directly on any node, stream live logs into per-node Output channels (`Rexec [<node>] <id>`), kill running tasks, or copy commands.
- Background task watchers stay active across all online nodes and notify you with `[<node>] Task finished/failed` and a **Show Logs** button.

### Interactive Remote PTY & Local CLI Terminals
- **Open Remote Shell (PTY)**: launches an interactive remote shell inside a VS Code terminal tab via `Pseudoterminal`, with automatic byte-offset reconnect on transient drops. Closing the tab detaches the session so it remains reattachable within its orphan TTL.
- **Attach Remote PTY Session**: browse existing attached/detached PTY sessions on any node, reattach with one click, or terminate stale sessions.
- **Open Local CLI Terminal (Env)**: launches a local shell pre-configured with `REXEC_NODE` (or `REXEC_HUB` / `REXEC_TOKEN`) for running `rexec` CLI commands.

### Cluster Status Bar & Port Forwarding (`Port Forwards`)
- Status bar shows cluster-wide online node count, active detached tasks, and active port forward badge (`[$(zap)N]`).
- Hovering the status bar shows a live summary table of all nodes with quick action links; clicking opens the Rexec actions menu.
- Active port forwards are tagged with their target node and appear automatically in the **Port Forwards** view with one-click browser open and stop controls.

## Extension Settings

- `rexec.refreshInterval`: Health check polling interval in seconds (default: `15`, automatically pauses when unfocused).
- `rexec.autoDetectEnv`: Automatically detect `REXEC_HUB` and `REXEC_TOKEN` from workspace `.env` files (default: `true`).
