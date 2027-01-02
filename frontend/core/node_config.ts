export interface RexecNodeConfigEntry {
    hub_url: string
    token: string
}

export interface RexecNodeConfigFile {
    default?: string
    nodes: Record<string, RexecNodeConfigEntry>
}

export interface ParsedNodeConfigItem {
    name: string
    hub_url: string
    token: string
}

function escape_shell_double_quoted(value: string): string {
    return value.replace(/(["\\$`])/g, "\\$1")
}

export function format_node_env_export(hub_url: string, token: string): string {
    return `export REXEC_HUB="${escape_shell_double_quoted(hub_url)}" REXEC_TOKEN="${escape_shell_double_quoted(token)}"`
}

/**
 * Serialize frontend nodes into the unified ~/.config/rexec/config.json format
 * shared by the rexec CLI and VS Code extension.
 */
export function serialize_nodes_config(
    agents: ReadonlyArray<{ name: string; hub_url: string; token: string }>
): string {
    const nodes: Record<string, RexecNodeConfigEntry> = {}
    const used_names = new Set<string>()

    for (let index = 0; index < agents.length; index++) {
        const agent = agents[index]
        const hub_url = agent.hub_url.trim()
        if (!hub_url) continue

        const base_name = agent.name.trim() || `node-${index + 1}`
        let unique_name = base_name
        let suffix = 2
        while (used_names.has(unique_name)) {
            unique_name = `${base_name}-${suffix}`
            suffix += 1
        }
        used_names.add(unique_name)
        nodes[unique_name] = {
            hub_url,
            token: agent.token.trim()
        }
    }

    const payload: RexecNodeConfigFile = { nodes }
    return `${JSON.stringify(payload, null, 2)}\n`
}

/**
 * Parse a JSON string in the unified ~/.config/rexec/config.json format.
 */
export function parse_nodes_config(raw: string): ParsedNodeConfigItem[] {
    let parsed: unknown
    try {
        parsed = JSON.parse(raw)
    } catch {
        throw new Error("Invalid JSON format")
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Config must be a JSON object")
    }

    const obj = parsed as Record<string, unknown>
    if (!obj.nodes || typeof obj.nodes !== "object" || Array.isArray(obj.nodes)) {
        throw new Error('Config must contain a "nodes" object')
    }

    const items: ParsedNodeConfigItem[] = []
    for (const [raw_name, value] of Object.entries(obj.nodes as Record<string, unknown>)) {
        const name = raw_name.trim()
        if (!name || !value || typeof value !== "object" || Array.isArray(value)) {
            continue
        }
        const entry = value as Record<string, unknown>
        const hub_url = typeof entry.hub_url === "string" ? entry.hub_url.trim() : ""
        const token = typeof entry.token === "string" ? entry.token.trim() : ""
        if (!hub_url) {
            continue
        }
        items.push({ name, hub_url, token })
    }

    if (items.length === 0) {
        throw new Error("No valid nodes found in config")
    }

    return items
}
