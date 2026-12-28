import {
    find_project_node,
    get_config_path,
    read_config,
    remove_node,
    rename_node,
    set_default_node,
    set_node
} from "./config"
import { RexecCaller } from "../sdk"
import type { ParsedCli } from "./args"

export type TargetSource = "flags" | "node_flag" | "env" | "env_node" | "project" | "default"

export interface ResolveTargetOptions {
    cli_hub_url?: string
    cli_token?: string
    cli_node?: string
    cwd?: string
    env?: NodeJS.ProcessEnv
    config_path?: string
}

export interface ResolvedNodeTarget {
    hub_url: string
    token: string
    node_name?: string
    source: TargetSource
    project_file?: string
}

export function resolve_node_target(options: ResolveTargetOptions = {}): ResolvedNodeTarget {
    const env = options.env ?? process.env
    const config_path = options.config_path ?? get_config_path(env)
    const cli_hub = options.cli_hub_url?.trim() || ""
    const cli_token = options.cli_token?.trim() || ""
    const cli_node = options.cli_node?.trim() || ""

    if (cli_hub && cli_token) {
        return { hub_url: cli_hub, token: cli_token, source: "flags" }
    }

    if (cli_node) {
        const config = read_config(config_path)
        const entry = config.nodes[cli_node]
        if (!entry) {
            throw new Error(
                `Node '${cli_node}' not found in ${config_path}. Run 'rexec node ls' to list configured nodes.`
            )
        }
        return {
            hub_url: cli_hub || entry.hub_url,
            token: cli_token || entry.token,
            node_name: cli_node,
            source: "node_flag"
        }
    }

    const env_hub = env.REXEC_HUB?.trim() || ""
    const env_token = env.REXEC_TOKEN?.trim() || ""
    if ((cli_hub || env_hub) && (cli_token || env_token)) {
        return {
            hub_url: cli_hub || env_hub,
            token: cli_token || env_token,
            source: "env"
        }
    }

    const env_node = env.REXEC_NODE?.trim() || ""
    if (env_node) {
        const config = read_config(config_path)
        const entry = config.nodes[env_node]
        if (!entry) {
            throw new Error(
                `Node '${env_node}' (from REXEC_NODE) not found in ${config_path}. Run 'rexec node ls' to list configured nodes.`
            )
        }
        return {
            hub_url: cli_hub || entry.hub_url,
            token: cli_token || entry.token,
            node_name: env_node,
            source: "env_node"
        }
    }

    const project = find_project_node(options.cwd)
    if (project) {
        const config = read_config(config_path)
        const entry = config.nodes[project.name]
        if (!entry) {
            throw new Error(
                `Node '${project.name}' (from ${project.file_path}) not found in ${config_path}. Run 'rexec node add ${project.name} --hub <url> --token <secret>' to configure it.`
            )
        }
        return {
            hub_url: cli_hub || entry.hub_url,
            token: cli_token || entry.token,
            node_name: project.name,
            source: "project",
            project_file: project.file_path
        }
    }

    const config = read_config(config_path)
    if (config.default && config.nodes[config.default]) {
        const entry = config.nodes[config.default]
        return {
            hub_url: cli_hub || entry.hub_url,
            token: cli_token || entry.token,
            node_name: config.default,
            source: "default"
        }
    }

    if (cli_hub || env_hub) {
        throw new Error(
            "Missing Auth Token. Provide --token <secret>, set REXEC_TOKEN, or run 'rexec node add <name> --hub <url> --token <secret>'."
        )
    }
    if (cli_token || env_token) {
        throw new Error(
            "Missing Hub URL. Provide --hub <url>, set REXEC_HUB, or run 'rexec node add <name> --hub <url> --token <secret>'."
        )
    }

    throw new Error(
        "No node configured. Run 'rexec node add <name> --hub <url> --token <secret>', or pass --hub and --token."
    )
}

const STATUS_TIMEOUT_MS = 5000

interface NodeProbeResult {
    state: "online" | "offline" | "error"
    node_id?: string
    latency_ms?: number
    error?: string
}

async function probe_node(hub_url: string, token: string): Promise<NodeProbeResult> {
    const caller = new RexecCaller({ hub_url, token })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS)
    const started_at = Date.now()

    try {
        const status = await caller.get_status(controller.signal)
        const latency_ms = Date.now() - started_at
        return {
            state: status.agent_connected ? "online" : "offline",
            node_id: status.node_id,
            latency_ms
        }
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return { state: "error", error: message }
    } finally {
        clearTimeout(timer)
        caller.close()
    }
}

function format_probe(probe: NodeProbeResult): string {
    if (probe.state === "online") {
        const id_part = probe.node_id ? ` (${probe.node_id})` : ""
        return `online${id_part} ${probe.latency_ms ?? 0}ms`
    }
    if (probe.state === "offline") {
        return `offline ${probe.latency_ms ?? 0}ms`
    }
    return `error (${probe.error || "unreachable"})`
}

function describe_local_override(): string | null {
    const env_hub = process.env.REXEC_HUB?.trim()
    const env_token = process.env.REXEC_TOKEN?.trim()
    if (env_hub && env_token) {
        return "REXEC_HUB/REXEC_TOKEN in this shell"
    }
    const env_node = process.env.REXEC_NODE?.trim()
    if (env_node) {
        return `REXEC_NODE='${env_node}' in this shell`
    }
    const project = find_project_node()
    if (project) {
        return `${project.file_path} ('${project.name}') in this directory`
    }
    return null
}

export async function handle_node_command(parsed: ParsedCli): Promise<void> {
    const action = parsed.node_action
    if (!action) {
        throw new Error("Missing node action. Usage: rexec node <add|ls|default|rm|rename> ...")
    }

    if (action !== "add" && parsed.set_default) {
        throw new Error("--default only applies to 'rexec node add'")
    }
    if (action !== "ls" && parsed.check_status) {
        throw new Error("-s/--status only applies to 'rexec node ls'")
    }

    if (action === "add") {
        if (parsed.args.length !== 1 || !parsed.args[0]) {
            throw new Error("Usage: rexec node add <name> --hub <url> --token <secret> [--default]")
        }
        if (!parsed.hub_url?.trim()) {
            throw new Error("Missing Hub URL. Usage: rexec node add <name> --hub <url> --token <secret> [--default]")
        }
        if (!parsed.token?.trim()) {
            throw new Error("Missing Auth Token. Usage: rexec node add <name> --hub <url> --token <secret> [--default]")
        }

        const name = parsed.args[0].trim()
        const existed = Boolean(read_config().nodes[name])
        const config = set_node(
            name,
            { hub_url: parsed.hub_url, token: parsed.token },
            { set_default: parsed.set_default }
        )
        const verb = existed ? "Updated" : "Added"
        const suffix = config.default === name ? " (default)" : ""
        console.log(`${verb} node '${name}'${suffix}`)
        return
    }

    if (action === "ls") {
        if (parsed.args.length > 0) {
            throw new Error("Usage: rexec node ls [--status]")
        }

        const config = read_config()
        const entries = Object.entries(config.nodes)
        const project = find_project_node()

        if (entries.length === 0) {
            console.log("No nodes configured.")
            console.log("Add one with: rexec node add <name> --hub <url> --token <secret>")
            return
        }

        const probes = parsed.check_status
            ? new Map(
                  await Promise.all(
                      entries.map(async ([name, node]) => [name, await probe_node(node.hub_url, node.token)] as const)
                  )
              )
            : null

        const name_width = Math.max(...entries.map(([name]) => name.length), 4)
        const hub_width = Math.max(...entries.map(([, node]) => node.hub_url.length), 3)

        for (const [name, node] of entries) {
            const is_default = config.default === name
            const is_project = project?.name === name
            const marker = is_default ? "*" : " "
            const tags: string[] = []
            if (is_project) tags.push(".rexec")
            const tag_text = tags.length > 0 ? ` [${tags.join(", ")}]` : ""

            if (probes) {
                const probe = probes.get(name)!
                console.log(
                    `${marker} ${name.padEnd(name_width)}  ${node.hub_url.padEnd(hub_width)}  ${format_probe(probe)}${tag_text}`
                )
            } else {
                console.log(`${marker} ${name.padEnd(name_width)}  ${node.hub_url}${tag_text}`)
            }
        }

        if (project && !config.nodes[project.name]) {
            console.error(
                `Warning: ${project.file_path} references unknown node '${project.name}' (not in ${get_config_path()}).`
            )
        }
        return
    }

    if (action === "default") {
        if (parsed.args.length > 1) {
            throw new Error("Usage: rexec node default [name]")
        }
        if (parsed.args.length === 0) {
            const config = read_config()
            if (!config.default) {
                console.log("No default node configured.")
                return
            }
            console.log(config.default)
            const override = describe_local_override()
            if (override) {
                console.log(`Note: overridden by ${override}.`)
            }
            return
        }

        const name = parsed.args[0]!.trim()
        set_default_node(name)
        console.log(`Default node set to '${name}'`)

        const override = describe_local_override()
        if (override) {
            console.log(`Note: overridden by ${override}.`)
        }
        return
    }

    if (action === "rm") {
        if (parsed.args.length !== 1 || !parsed.args[0]) {
            throw new Error("Usage: rexec node rm <name>")
        }
        const name = parsed.args[0].trim()
        const { removed, config } = remove_node(name)
        if (!removed) {
            throw new Error(`Node '${name}' not found in ${get_config_path()}.`)
        }
        console.log(`Removed node '${name}'`)
        if (config.default) {
            console.log(`Default node is now '${config.default}'`)
        }
        return
    }

    if (action === "rename") {
        if (parsed.args.length !== 2 || !parsed.args[0] || !parsed.args[1]) {
            throw new Error("Usage: rexec node rename <old> <new>")
        }
        const [old_name, new_name] = parsed.args
        rename_node(old_name, new_name)
        console.log(`Renamed node '${old_name.trim()}' -> '${new_name.trim()}'`)
    }
}
