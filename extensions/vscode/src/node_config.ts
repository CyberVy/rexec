import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const PROJECT_NODE_FILE = ".rexec"
const NODE_NAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export interface StoredNodeEntry {
    hub_url: string
    token: string
}

export interface StoredNodeConfig {
    default?: string
    nodes: Record<string, StoredNodeEntry>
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

export function read_node_config(config_path: string = get_config_path()): StoredNodeConfig {
    let raw: string
    try {
        raw = fs.readFileSync(config_path, "utf-8")
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return { nodes: {} }
        }
        throw err
    }

    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { nodes: {} }
    }

    const obj = parsed as Record<string, unknown>
    const nodes: Record<string, StoredNodeEntry> = {}
    if (obj.nodes && typeof obj.nodes === "object" && !Array.isArray(obj.nodes)) {
        for (const [name, value] of Object.entries(obj.nodes as Record<string, unknown>)) {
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

export function write_node_config(config: StoredNodeConfig, config_path: string = get_config_path()): void {
    const dir = path.dirname(config_path)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

    const default_node = config.default && config.nodes[config.default] ? config.default : undefined
    const payload: StoredNodeConfig = default_node
        ? { default: default_node, nodes: config.nodes }
        : { nodes: config.nodes }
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

export function find_project_node_name(start_dir: string): string | null {
    let dir = path.resolve(start_dir)
    while (true) {
        const candidate = path.join(dir, PROJECT_NODE_FILE)
        try {
            if (fs.statSync(candidate).isFile()) {
                const content = fs.readFileSync(candidate, "utf-8")
                for (const raw_line of content.split(/\r?\n/)) {
                    const line = raw_line.trim()
                    if (!line || line.startsWith("#")) continue
                    return line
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
