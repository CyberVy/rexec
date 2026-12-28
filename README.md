# rexec

Ultra-lightweight edge-routed remote execution engine.

`rexec` lets you run shell commands on any remote machine (GPU instances, cloud VMs, or containers) directly from your local terminal. It routes traffic through Cloudflare's edge, so you don't need public IP addresses, inbound firewall rules, or a reverse proxy.

---

## Features

- **Serverless Edge Relay**: Built on Cloudflare Workers and Durable Objects, with global low-latency routing and no self-hosted relay to maintain.
- **Zero Dependencies**: The remote agent and the local CLI run on standard Node.js with no third-party npm packages.
- **Real-Time Streaming**: Command output streams live, and `Ctrl+C` is forwarded to the remote process for a clean shutdown.
- **Interactive Terminal**: `rexec tty` opens a remote pseudoterminal. Detach and re-attach with `Ctrl-]`, and reconnect after a network drop without losing output.
- **Port Forwarding**: Expose remote web services (Jupyter, Gradio, ComfyUI, TensorBoard) on your local machine with `rexec forward`.
- **File & Directory Transfers**: Upload and download files or whole directories with live progress bars.
- **Multiple Clients**: Use the command line, the Web UI, or the VS Code extension.

---

## How It Works

```mermaid
flowchart LR
    Caller["Caller<br/>rexec CLI / Web UI / VS Code"] <--> Hub["Hub<br/>Cloudflare Worker + Durable Object"] <--> Agent["Agent<br/>rexec-agent on the remote node"]
```

- **Caller** sends commands, terminal sessions, port forwards, and file transfers.
- **Hub** relays traffic between callers and agents at the edge.
- **Agent** runs on the remote machine and executes the work. It connects outbound to the Hub, so the machine needs no open inbound ports.

Callers and agents are paired by a shared token.

For component and protocol details, see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Getting Started

### 1. Deploy Your Hub

Deploy your own Hub to Cloudflare Workers (requires Node.js 20+ and a Cloudflare account). No environment variables or secrets are required:

```bash
git clone https://github.com/CyberVy/rexec.git
cd rexec
npm install
npx wrangler login
npm run deploy
```

Wrangler outputs your Worker URL (e.g. `https://rexec.<your-subdomain>.workers.dev`). Your Hub automatically hosts the Web UI, CLI/agent installer scripts (`/install/caller`, `/install/agent`), and platform PTY prebuilds (`/install/pty/`).

---

### 2. Install the CLI (`rexec`)

On your local machine (requires Node.js 20+):

```bash
curl -fsSL <hub-url>/install/caller | bash
```

The script installs `rexec` to `~/.local/bin` or `/usr/local/bin`.

---

### 3. Start the Agent (`rexec-agent`)

On the remote machine you want to control (a GPU VM, container, etc.):

```bash
# Install
curl -fsSL <hub-url>/install/agent | bash

# Run with an auto-generated session token
rexec-agent --hub <hub-url>

# Or run with your own token
rexec-agent --hub <hub-url> --token <custom-secret>
```

Without `--token`, the agent generates a session token and prints a ready-to-paste registration command:

```text
[rexec-agent] Connected to hub. Node ID: gpu-vm-01
[rexec-agent] Session Token: rexec_sec_e4b1a82f3c4d5e6f7a8b9c0d1e2f3a4b

======================================================
Session Token generated!
To register this node locally, run:
  rexec node add gpu-vm-01 --hub <hub-url> --token rexec_sec_e4b1a82f3c4d5e6f7a8b9c0d1e2f3a4b

Or pass credentials directly:
  rexec --hub <hub-url> --token rexec_sec_e4b1a82f3c4d5e6f7a8b9c0d1e2f3a4b exec <command...>
======================================================
```

The agent reconnects automatically if the connection drops. Starting a new agent with the same token replaces the previous one.

Optional connection tuning (milliseconds; `0` disables that check):

| Variable | Description | Default |
| --- | --- | --- |
| `REXEC_HEARTBEAT_INTERVAL_MS` | Ping interval | `20000` |
| `REXEC_HEARTBEAT_TIMEOUT_MS` | Reconnect if the Hub is silent for this long | `60000` |
| `REXEC_RECONNECT_DELAY_MS` | Wait before the next reconnect attempt | `3000` |
| `REXEC_CONNECT_TIMEOUT_MS` | Connection handshake deadline | `10000` |

---

### 4. Register & Manage Nodes (`rexec node`)

Register remote nodes in `~/.config/rexec/config.json` (shared automatically with the VS Code extension; override path via `REXEC_CONFIG` or `XDG_CONFIG_HOME`):

```bash
# Register a node (the first node becomes the default automatically)
rexec node add gpu-a100 --hub <hub-url> --token <secret>

# Add another node and set it as the global default
rexec node add dev-box --hub <hub-url> --token <other-secret> --default

# List configured nodes (add --status to probe online state and latency)
rexec node ls
rexec node ls --status

# Show or change the global default node, rename, or remove
rexec node default
rexec node default gpu-a100
rexec node rename dev-box staging
rexec node rm staging
```

Target a specific node for a single command without changing the default, or pin a project directory by adding a `.rexec` file containing only the node name (no tokens committed to Git):

```bash
# One-off target override
rexec -n gpu-a100 exec "nvidia-smi"

# Per-shell override
export REXEC_NODE=gpu-a100

# Project-level binding (safe to commit; references ~/.config/rexec/config.json)
echo "gpu-a100" > .rexec
```

Node resolution precedence (highest to lowest):

1. Explicit `--hub` and `--token` flags
2. `-n` / `--node <name>`
3. `REXEC_HUB` and `REXEC_TOKEN` environment variables
4. `REXEC_NODE` environment variable
5. Nearest `.rexec` file walking up from the current directory
6. Global default node (`default`) in `~/.config/rexec/config.json`

---

### 5. Run Remote Commands (`rexec`)

#### Check Connection Status

```bash
rexec status
```

```text
Node: gpu-a100
Hub Status: ok
Node ID: gpu-vm-01
Agent Connected: YES (Online)
Channels: pty=on forward=on exec=on file=on
Active Tasks: 0
```

#### Execute Commands

```bash
# Run a remote command in the foreground
rexec exec "nvidia-smi"

# Alias: 'run'
rexec run python train.py --epochs 10 --batch-size 32

# Set a working directory relative to the remote workspace
rexec exec --cwd backend "pytest tests/"

# Override the timeout in milliseconds (default: 300000 / 5 minutes)
rexec exec --timeout 600000 "make build"

# Pipes and complex shell commands (default: runs through the remote shell)
rexec exec "cat /proc/cpuinfo | grep 'model name' | head -n 1"

# Direct argv mode (-x / --no-shell): bypass remote shell to preserve exact arguments
rexec exec -x -- bash -lc $'set -euo pipefail\necho "hello world"'
```

#### Background Tasks

Use `-d` / `--detach` to run long-running commands in the background on the agent. Detached tasks have no timeout by default, preserve separate `stdout`/`stderr` logs on the agent, survive client disconnects and channel reconnects, and are managed via `rexec task`:

```bash
# Start a detached background task (prints task_id)
rexec exec -d python train.py --epochs 100

# List running and recently exited background tasks
rexec task list

# Inspect a single task (by id or unique prefix)
rexec task status a1b2c3d4

# Read logs (snapshot, tail, or live follow; Ctrl+C exits follow without killing the task)
rexec task logs a1b2c3d4
rexec task logs --tail 50 a1b2c3d4
rexec task logs -f a1b2c3d4

# Wait for completion and propagate the remote exit code
rexec task wait a1b2c3d4

# Terminate a running background task
rexec task kill a1b2c3d4
```

#### Interactive Terminal

`rexec tty` opens a remote pseudoterminal and attaches your local terminal to it. With no command it starts the remote login shell. Keystrokes (including `Ctrl-C`) and window resizes go straight to the remote process. Press `Ctrl-]` to detach and leave the session running. Manage existing sessions with `rexec session`:

```bash
# Open the remote login shell
rexec tty

# Run an interactive command
rexec tty codex
rexec tty bash -lc "htop"

# Keep the session alive after you detach
rexec tty --persistent bash

# List, re-attach, toggle persistence, or kill remote sessions
rexec session list
rexec session attach <session_id>
rexec session persist <session_id> on
rexec session kill <session_id>
```

If the connection drops, `rexec tty` reconnects automatically and replays missed output. Attaching to a session from another terminal detaches the previous one without affecting its other sessions.

The first terminal session downloads a small platform-specific PTY module from the Hub into `~/.cache/rexec`. Linux, macOS, and Windows (x64 and arm64) are supported.

#### Transfer Files and Directories

```bash
# Download a file to the current directory
rexec pull loss.png

# Download to a specific local path
rexec pull /content/loss.png ./plots/loss.png

# Download a directory recursively
rexec pull -r /content/sample_data ./sample_data

# Overwrite an existing local file
rexec pull -f model.pt ./checkpoints/best.pt

# Upload a file to the remote workspace
rexec push config.yaml

# Upload a directory recursively
rexec push -r ./my_module /content/my_module

# Upload to a specific remote path
rexec push ./dataset.zip /content/dataset.zip
```

#### Port Forwarding

```bash
# Forward remote port 8080 to localhost:8080
rexec forward 8080

# Forward remote port 8000 to localhost:9000
rexec forward 9000:8000
```

All forwarded ports share a single connection to the Hub. If that connection drops, local clients can simply connect again once it is re-established.

---

## CLI Reference

### `rexec`

```text
Usage:
  rexec node add <name> --hub <url> --token <secret> [--default]  Add or update a node
  rexec node ls [--status]               List configured nodes (alias: list)
  rexec node default [name]              Show or set the global default node
  rexec node rm <name>                   Remove a configured node (alias: remove)
  rexec node rename <old> <new>          Rename a configured node
  rexec exec [options] [--] <cmd...>     Execute a remote command (alias: run)
  rexec task list                        List detached background tasks
  rexec task status <task>               Show details for a task by id or unique prefix
  rexec task logs [options] <task>       Show or follow logs for a detached task
  rexec task wait <task>                 Wait for a task to exit and return its exit code
  rexec task kill <task>                 Kill a running detached task
  rexec tty [options] [--] [cmd...]      Open a remote PTY (default login shell) and attach
  rexec session list                     List remote PTY sessions
  rexec session attach <session>         Attach to a PTY session by id or unique prefix
  rexec session persist <session> on|off Keep a session after detach, or restore orphan TTL
  rexec session kill <session>           Kill a remote PTY session
  rexec forward [options] <port...>      Forward local port to remote agent port
  rexec pull [options] <remote> [local]  Download a file or directory from remote agent
  rexec push [options] <local> [remote]  Upload a file or directory to remote agent
  rexec status [options]                 Check connection and agent status

Options:
  -n, --node <name>  Target a configured node (or via REXEC_NODE env var / .rexec file)
  --hub <url>        Hub URL (or via REXEC_HUB env var)
  --token <secret>   Auth Token (or via REXEC_TOKEN env var)
  --cwd <dir>        Remote working directory relative to remote workspace
  --timeout <ms>     Command timeout in ms (exec default: 300000; exec -d default: none)
  -d, --detach       Run exec command in background and print task id
  -x, --no-shell     Execute command directly without a remote shell (preserve exact argv)
  -f, --follow       Follow live log output (for 'task logs')
  --tail <lines>     Show only the last N lines (for 'task logs')
  -r, --recursive    Transfer directories recursively
  -f, --force        Overwrite local target file when pulling
  --persistent       Keep a new PTY session after the local client detaches
  --default          Set as the global default node (node add)
  -s, --status       Probe live online status for each node (node ls)
  -h, --help         Show this help message
```

### `rexec-agent`

```text
Usage:
  rexec-agent [options]

Options:
  --hub <url>          Hub WebSocket/HTTP URL (or via REXEC_HUB env var)
  --token <secret>     Auth Token (or via REXEC_TOKEN env var)
  --workspace <dir>    Base workspace directory (default: current working directory)
  --node-id <id>       Worker node identifier (default: hostname)
  -h, --help           Show this help message
```

---

## Development

```bash
npm run build   # Build the CLI, agent, VS Code extension, and frontend
npm test        # Run the end-to-end test suite
npm run check   # Lint and typecheck
```

---

## License

[MIT](LICENSE)
