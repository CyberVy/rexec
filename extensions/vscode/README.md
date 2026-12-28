# Rexec for Visual Studio Code

Official VS Code extension for [Rexec](https://github.com/CyberVy/rexec), providing remote node status monitoring, persistent HTTP/2 connection pooling, port forwarding, and integrated terminal sessions directly in your editor status bar.

## Features

### Real-Time Node & Agent Status
- Displays active node connectivity directly on the bottom-left status bar:
  - `$(vm-active) rexec: <node_name>`: Node online and idle
  - `$(sync~spin) rexec: <node_name> (N tasks)`: Node online and actively executing tasks
  - `$(vm-outline) rexec: <node_name> (offline)`: Hub reachable, but agent daemon is disconnected
  - `$(error) rexec: <node_name> (error)`: Hub connection error
  - `$(vm) rexec: add node`: No remote node configured
- Hover tooltip displays detailed metrics: Node Name, Hub URL, Node ID, active tasks, active port tunnels, and last check timestamp.
- Backed by persistent HTTP/2 stream multiplexing with zero connection churn.
- Automatically pauses polling when the VS Code window loses focus to eliminate unnecessary network traffic.

### Shared Node Pool & Workspace Switching
- Shares `~/.config/rexec/config.json` directly with the `rexec` CLI — nodes added or edited in either tool stay in sync automatically.
- Respects project-level `.rexec` files (containing a node name, with no secrets stored in the repo), and allows per-workspace switching without writing tokens into `.vscode/settings.json`.
- Optional detection of workspace `.env` files (`REXEC_HUB`, `REXEC_TOKEN`) as dynamic workspace node profiles.

### Task Panel
- A dedicated **Rexec** activity bar container with a **Tasks** view listing detached tasks on the active node: command, status icon, elapsed time and exit code.
- Click a task (or the inline output icon) to stream its logs into a dedicated Output channel; running tasks are followed live.
- Kill a running task or copy its command from the inline buttons and context menu.
- A notification appears when a tracked task exits, with a **Show Logs** shortcut.
- The view only polls while it is visible and the window is focused.

### Resource Monitor
- A **Resources** view shows CPU usage and load, memory, every reported disk, and each NVIDIA GPU (utilization, VRAM, temperature), plus platform and uptime.
- Values turn yellow above 75% and red above 90%.
- The status bar tooltip includes a one-line summary (CPU / MEM / GPU) while the Resources view is being refreshed.

### Multiplexed Port Forwarding
- Forward remote node ports to `127.0.0.1:<local_port>` with a single click.
- Fully multiplexed over the edge Rexec Hub WebSocket tunnel.
- Active tunnel status indicator badge in the status bar (`[$(zap)N]`).
- Quick actions to open forwarded ports in your default browser or terminate active tunnels.

### Integrated Rexec Terminal
- Launch a terminal pre-configured with `REXEC_NODE` for the active node (or `REXEC_HUB`/`REXEC_TOKEN` for workspace `.env` profiles).
- Execute remote commands seamlessly with the `rexec` CLI.

## Extension Settings

* `rexec.refreshInterval`: Health check polling interval in seconds (default: `15`, automatically pauses when window is unfocused).
* `rexec.autoDetectEnv`: Automatically detect `REXEC_HUB` and `REXEC_TOKEN` from workspace `.env` files (default: `true`).

## Commands

* `rexec.showMenu`: Show Rexec action menu (Status Bar click).
* `rexec.switchNode`: Switch active remote node for the current workspace.
* `rexec.addNode`: Register a new remote node into `~/.config/rexec/config.json`.
* `rexec.manageNodes`: Edit or delete configured nodes.
* `rexec.refresh`: Manually refresh agent health status.
* `rexec.openTerminal`: Open a terminal targeting the active node.
* `rexec.forwardPort`: Forward a remote port to localhost.
* `rexec.stopForward`: Stop active port forward tunnels.
* `rexec.refreshTasks`: Refresh the Tasks view.
* `rexec.refreshResources`: Refresh the Resources view.
