import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const PROJECT_NODE_FILE = ".rexec"
const NODE_NAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export interface NodeConfig {
    hub_url: string
    token: string
}

export interface RexecConfig {
    default?: string
    nodes: Record<string, NodeConfig>
}

export interface ProjectNodeBinding {
    name: string
    file_path: string
}

export function validate_node_name(raw_name: string): string {
    const name = raw_name.trim()
    if (!name) {
        throw new Error("Node name cannot be empty.")
    }
    if (!NODE_NAME_REGEX.test(name)) {
        throw new Error(
            `Invalid node name '${name}'. Must start with an alphanumeric character and contain only letters, digits, '.', '_', or '-'.`
        )
    }
    return name
}

export function get_config_path(env: NodeJS.ProcessEnv = process.env): string {
    const explicit = env.REXEC_CONFIG?.trim()
    if (explicit) {
        return path.resolve(explicit)
    }
    const xdg = env.XDG_CONFIG_HOME?.trim()
    if (xdg) {
        return path.join(xdg, "rexec", "config.json")
    }
    return path.join(os.homedir(), ".config", "rexec", "config.json")
}

export function read_config(config_path: string = get_config_path()): RexecConfig {
    let raw: string
    try {
        raw = fs.readFileSync(config_path, "utf-8")
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return { nodes: {} }
        }
        throw new Error(`Failed to read config '${config_path}': ${(err as Error).message}`)
    }

    let parsed: unknown
    try {
        parsed = JSON.parse(raw)
    } catch (err) {
        throw new Error(`Invalid JSON in config '${config_path}': ${(err as Error).message}`)
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Invalid config format in '${config_path}': expected a JSON object.`)
    }

    const obj = parsed as Record<string, unknown>
    const raw_nodes = obj.nodes
    const nodes: Record<string, NodeConfig> = {}

    if (raw_nodes !== undefined) {
        if (!raw_nodes || typeof raw_nodes !== "object" || Array.isArray(raw_nodes)) {
            throw new Error(`Invalid 'nodes' field in '${config_path}': expected an object.`)
        }
        for (const [name, value] of Object.entries(raw_nodes as Record<string, unknown>)) {
            if (!value || typeof value !== "object" || Array.isArray(value)) continue
            const entry = value as Record<string, unknown>
            const hub_url = typeof entry.hub_url === "string" ? entry.hub_url.trim() : ""
            const token = typeof entry.token === "string" ? entry.token.trim() : ""
            if (hub_url && token) {
                nodes[name] = { hub_url, token }
            }
        }
    }

    const default_node = typeof obj.default === "string" && nodes[obj.default] ? obj.default : undefined
    return default_node ? { default: default_node, nodes } : { nodes }
}

export function write_config(config: RexecConfig, config_path: string = get_config_path()): void {
    const dir = path.dirname(config_path)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

    const default_node = config.default && config.nodes[config.default] ? config.default : undefined
    const payload: RexecConfig = default_node ? { default: default_node, nodes: config.nodes } : { nodes: config.nodes }
    const content = `${JSON.stringify(payload, null, 2)}\n`

    const tmp_path = path.join(dir, `.config.${process.pid}.${Date.now()}.tmp`)
    try {
        fs.writeFileSync(tmp_path, content, { encoding: "utf-8", mode: 0o600 })
        fs.renameSync(tmp_path, config_path)
        if (process.platform !== "win32") {
            fs.chmodSync(config_path, 0o600)
        }
    } catch (err) {
        try {
            fs.rmSync(tmp_path, { force: true })
        } catch {
            // Ignore cleanup failure
        }
        throw err
    }
}

export function set_node(
    raw_name: string,
    node: NodeConfig,
    options: { config_path?: string; set_default?: boolean } = {}
): RexecConfig {
    const name = validate_node_name(raw_name)
    const hub_url = node.hub_url.trim()
    const token = node.token.trim()
    if (!hub_url) {
        throw new Error("Hub URL cannot be empty.")
    }
    if (!token) {
        throw new Error("Auth Token cannot be empty.")
    }

    const config_path = options.config_path ?? get_config_path()
    const config = read_config(config_path)
    config.nodes[name] = { hub_url, token }
    if (options.set_default || !config.default) {
        config.default = name
    }
    write_config(config, config_path)
    return config
}

export function remove_node(
    raw_name: string,
    config_path: string = get_config_path()
): { removed: boolean; config: RexecConfig } {
    const name = raw_name.trim()
    const config = read_config(config_path)
    if (!config.nodes[name]) {
        return { removed: false, config }
    }
    delete config.nodes[name]
    if (config.default === name) {
        const remaining = Object.keys(config.nodes)
        config.default = remaining[0]
    }
    write_config(config, config_path)
    return { removed: true, config }
}

export function set_default_node(raw_name: string, config_path: string = get_config_path()): RexecConfig {
    const name = raw_name.trim()
    const config = read_config(config_path)
    if (!config.nodes[name]) {
        throw new Error(`Node '${name}' not found in ${config_path}.`)
    }
    config.default = name
    write_config(config, config_path)
    return config
}

export function rename_node(
    raw_old_name: string,
    raw_new_name: string,
    config_path: string = get_config_path()
): RexecConfig {
    const old_name = raw_old_name.trim()
    const new_name = validate_node_name(raw_new_name)
    const config = read_config(config_path)
    if (!config.nodes[old_name]) {
        throw new Error(`Node '${old_name}' not found in ${config_path}.`)
    }
    if (old_name === new_name) {
        return config
    }
    if (config.nodes[new_name]) {
        throw new Error(`Node '${new_name}' already exists.`)
    }

    const next_nodes: Record<string, NodeConfig> = {}
    for (const [key, value] of Object.entries(config.nodes)) {
        next_nodes[key === old_name ? new_name : key] = value
    }
    config.nodes = next_nodes
    if (config.default === old_name) {
        config.default = new_name
    }
    write_config(config, config_path)
    return config
}

export function find_project_node(start_dir: string = process.cwd()): ProjectNodeBinding | null {
    let dir = path.resolve(start_dir)
    while (true) {
        const candidate = path.join(dir, PROJECT_NODE_FILE)
        try {
            if (fs.statSync(candidate).isFile()) {
                const content = fs.readFileSync(candidate, "utf-8")
                for (const raw_line of content.split(/\r?\n/)) {
                    const line = raw_line.trim()
                    if (!line || line.startsWith("#")) continue
                    return { name: line, file_path: candidate }
                }
            }
        } catch {
            // Ignore missing or unreadable entries while walking up
        }

        const parent = path.dirname(dir)
        if (parent === dir) {
            return null
        }
        dir = parent
    }
}
