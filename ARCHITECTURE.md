# Architecture

This document describes the internal design of rexec. For installation and usage, see [README.md](README.md).

## Overview

rexec has three tiers:

- **Caller** (`rexec` CLI, the universal `RexecCaller` SDK, Web UI, VS Code extension): initiates command executions, file transfers, multiplexed PTY sessions, and TCP tunnels using only Web standard APIs.
- **Hub** (Cloudflare Worker and Durable Object, `RexecHub`): edge routing and streaming relay between callers and agents. It provides zero-parse `client_id` passthrough (`TunnelRelay`) for interactive PTY and port-forwarding channels.
- **Agent** (`rexec-agent`): remote daemon on the target node. It keeps 4 dedicated persistent WebSocket channels (`pty`, `forward`, `exec`, `file`) grouped by a process-level `instance_id`, which avoids head-of-line blocking across domains.

## Component Diagram

```mermaid
flowchart LR
    subgraph Client["Caller (CLI / Web / VS Code)"]
        Caller["RexecCaller\n(rexec CLI / Web UI / Extension)"]
    end

    subgraph Edge["Cloudflare Edge Network"]
        Hub["RexecHub (Durable Object)\nTunnelRelay · TaskRelay · TransferRelay"]
    end

    subgraph Remote["Remote Node (GPU VM / Container)"]
        Agent["rexec-agent (Node.js)\ninstance_id group"]
        PTY["PtyManager\n(RingBuffer & PTYs)"]
        Fwd["ForwardManager\n(Local TCP Sockets)"]
        Task["TaskManager\n(Subprocesses)"]
        FS["TransferManager\n(Files & tar Streams)"]
    end

    Caller -- "1a. /ws/pty (Multiplexed PTY + RPCs)\n1b. /ws/forward (Multiplexed TCP Tunnels)" <--> Hub
    Caller -- "1c. POST /exec, /task/* (HTTP JSON & SSE)\n1d. GET/POST /file/* (Web Streams)" <--> Hub

    Hub -- "2a. /ws/agent/pty (client_id passthrough)" <--> Agent
    Hub -- "2b. /ws/agent/forward (client_id passthrough)" <--> Agent
    Hub -- "2c. /ws/agent/exec" <--> Agent
    Hub -- "2d. /ws/agent/file" <--> Agent

    Agent <--> PTY
    Agent <--> Fwd
    Agent <--> Task
    Agent <--> FS
```

## Agent Channels

The agent opens 4 independent WebSocket channels (`pty`, `forward`, `exec`, `file`) under one process `instance_id`.

- Each channel sends link-level pings that the Hub answers directly (`pong`).
- If pings go unanswered or the socket sits in `CLOSING`, only that channel reconnects with the same `instance_id`. The other 3 channels are not disturbed.
- Starting a new `rexec-agent` process with the same token creates a new `instance_id` and takes over all 4 channels.
- `GET /health` returns the overall `agent_connected` status and per-channel health (`channels: { pty, forward, exec, file }`).

Heartbeat and reconnect timers are configurable through the `REXEC_*_MS` environment variables listed in the README.

## Command Execution

- **Foreground (`POST /exec`)**: Output is streamed in chunks over the dedicated `exec` WebSocket and Server-Sent Events. `Ctrl+C` or client disconnect sends `SIGTERM` to the remote process group for clean termination.
- **Detached background tasks (`POST /exec` with `detach: true`, `/task/*`)**: `TaskManager` owns detached subprocess lifecycles and framed per-task log files on the agent (preserving separate `stdout`/`stderr` streams with bounded log size and post-exit retention). Callers inspect, tail/follow (`GET /task/logs` with byte-offset resume), wait (`GET /task/wait`), and kill (`POST /task/kill`) tasks through the stateless `TaskRelay` on the Hub. Detached tasks survive caller disconnects and `exec` channel reconnects.

## Interactive PTY

- All concurrent PTY sessions and management RPCs (`list`, `kill`, `persist`) of one caller instance are multiplexed over a single `/ws/pty` connection.
- The agent keeps output in a ring buffer (`PtyManager`). After a reconnect, the caller performs byte-offset incremental replay so no output is lost.
- If another caller attaches to the same `session_id`, only that session is detached (`pty:detached`) on the previous caller. Its WebSocket and its other terminals are unaffected.
- The first session makes the agent download the platform PTY native module from the Hub (`/install/pty/`) into `~/.cache/rexec`. Linux, macOS, and Windows (x64 and arm64) are supported. `/exec` is unchanged and still runs one-shot commands without a PTY.

## Port Forwarding

- All forwarding rules and concurrent TCP streams are multiplexed over a shared `/ws/forward` WebSocket (`ForwardMuxClient`), with link-level pings every 20 seconds.
- Each local TCP connection gets a caller-generated `session_id`. The Hub routes it by `client_id` passthrough, which appears as `${client_id}:${session_id}` on the agent (`ForwardManager`).
- If the tunnel socket closes, or no Hub frame arrives for 60 seconds, the caller closes the active local TCP sockets of the broken transport so local clients can dial again over a reconnected WebSocket.

## File Transfers

Bi-directional file and directory transfers run over the dedicated `file` channel (`TransferManager`, `GET/POST /file/*`). They use WHATWG Web Streams and streaming `tar` pipelines, with real-time progress reporting.
