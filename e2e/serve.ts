import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"

const script_dir = path.dirname(fileURLToPath(import.meta.url))
const repo_root = path.resolve(script_dir, "..")

const DEBUG_DIR = path.join(repo_root, ".debug", "engine")
const CONFIG_FILE = path.join(DEBUG_DIR, "config.json")
const WORKER_LOG_FILE = path.join(DEBUG_DIR, "worker.jsonl")
const AGENT_LOG_FILE = path.join(DEBUG_DIR, "agent.jsonl")
const AGENT_BUNDLE = path.join(repo_root, "dist", "rexec-agent.mjs")
const CLI_BUNDLE = path.join(repo_root, "dist", "rexec.mjs")
const DEFAULT_PORT = 8787

export const DEBUG_TOKEN = "rexec-debug-token"

interface ServeOptions {
    port: number
    ip: string
    help: boolean
}

function print_help(): void {
    console.log(
        [
            "Usage: npm run e2e:serve [-- --port <port> --ip <ip>]",
            "",
            "Starts a local Cloudflare Worker Hub (wrangler dev) and local Node Agent for E2E suites.",
            "",
            "Options:",
            `  --port <port>   Hub port (default: ${DEFAULT_PORT})`,
            "  --ip <ip>       Bind address (default: 127.0.0.1)",
            "  -h, --help      Show this help message",
            "",
            "Environment:",
            "  REXEC_DEBUG_HUB_TIMEOUT_MS   Hub startup timeout in ms (default: 15000)",
            "",
            "Runtime files (.debug/engine/):",
            "  config.json     Active hub_url consumed by e2e suites",
            "  worker.jsonl    Local Worker Hub logs",
            "  agent.jsonl     Local Agent logs"
        ].join("\n")
    )
}

function parse_args(): ServeOptions {
    const args = process.argv.slice(2)
    let port = DEFAULT_PORT
    let ip = "127.0.0.1"
    let help = false

    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === "-h" || arg === "--help") {
            help = true
        } else if (arg === "--port" && i + 1 < args.length) {
            port = Number.parseInt(args[++i], 10) || DEFAULT_PORT
        } else if (arg === "--ip" && i + 1 < args.length) {
            ip = args[++i]
        }
    }

    return { port, ip, help }
}

function hub_ready_timeout_ms(): number {
    const parsed = Number(process.env.REXEC_DEBUG_HUB_TIMEOUT_MS)
    if (!Number.isFinite(parsed) || parsed < 1000) return 15000
    return parsed
}

async function wait_for_hub_ready(url: string, timeout_ms = hub_ready_timeout_ms()): Promise<boolean> {
    const start = Date.now()
    while (Date.now() - start < timeout_ms) {
        try {
            const res = await fetch(`${url}/health`)
            if (res.ok) return true
        } catch {
            // Wait and retry
        }
        await new Promise((resolve) => setTimeout(resolve, 300))
    }
    return false
}

async function run(): Promise<void> {
    const options = parse_args()
    if (options.help) {
        print_help()
        return
    }

    fs.mkdirSync(DEBUG_DIR, { recursive: true })

    const dist_installer = path.join(repo_root, "dist", "install", "caller")
    if (!fs.existsSync(AGENT_BUNDLE) || !fs.existsSync(CLI_BUNDLE) || !fs.existsSync(dist_installer)) {
        console.log("[e2e:serve] Building bundles and installers first...")
        const build_proc = spawn("npm", ["run", "build"], {
            cwd: repo_root,
            stdio: "inherit",
            shell: process.platform === "win32"
        })
        await new Promise<void>((resolve, reject) => {
            build_proc.on("close", (code) => {
                if (code === 0) resolve()
                else reject(new Error(`Failed to build bundles (exit code ${code})`))
            })
        })
    }

    const worker_log_stream = fs.createWriteStream(WORKER_LOG_FILE, { flags: "a" })
    const write_worker_log = (stream: string, line: string) => {
        worker_log_stream.write(
            `${JSON.stringify({ time: new Date().toISOString(), stream, line: stripVTControlCharacters(line) })}\n`
        )
    }

    const agent_log_stream = fs.createWriteStream(AGENT_LOG_FILE, { flags: "a" })
    const write_agent_log = (stream: string, line: string) => {
        agent_log_stream.write(
            `${JSON.stringify({ time: new Date().toISOString(), stream, line: stripVTControlCharacters(line) })}\n`
        )
    }

    console.log(`[e2e:serve] Starting Cloudflare Worker Hub on http://${options.ip}:${options.port}...`)

    const wrangler_env = {
        ...process.env,
        HOME: DEBUG_DIR,
        FORCE_COLOR: "0",
        WRANGLER_LOG: "log",
        WRANGLER_HOME: path.join(DEBUG_DIR, "wrangler"),
        XDG_CONFIG_HOME: path.join(DEBUG_DIR, "wrangler-config"),
        XDG_DATA_HOME: path.join(DEBUG_DIR, "wrangler-data")
    }

    const wrangler_child = spawn(
        "npx",
        ["wrangler", "dev", "--ip", options.ip, "--port", String(options.port), "--show-interactive-dev-session=false"],
        {
            cwd: repo_root,
            env: wrangler_env,
            shell: process.platform === "win32"
        }
    )

    pipe_logs(wrangler_child, "[worker]", write_worker_log)

    const hub_http_url = `http://${options.ip}:${options.port}`
    const is_ready = await wait_for_hub_ready(hub_http_url)

    if (!is_ready) {
        wrangler_child.kill("SIGTERM")
        throw new Error(`Worker failed to become ready at ${hub_http_url} within 15s`)
    }

    console.log(`[e2e:serve] Hub is ready at ${hub_http_url}! Starting local Agent...`)

    const agent_child = spawn(
        "node",
        [
            AGENT_BUNDLE,
            "--hub",
            `ws://${options.ip}:${options.port}`,
            "--token",
            DEBUG_TOKEN,
            "--node-id",
            "local-debug-agent",
            "--workspace",
            path.join(DEBUG_DIR, "workspace")
        ],
        {
            cwd: repo_root,
            env: { ...process.env, FORCE_COLOR: "0" }
        }
    )

    pipe_logs(agent_child, "[agent]", write_agent_log)

    fs.mkdirSync(path.join(DEBUG_DIR, "workspace"), { recursive: true })

    const config_payload = {
        hub_url: hub_http_url
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config_payload, null, 2) + "\n")

    console.log(`\n======================================================`)
    console.log(`[rexec e2e ready]`)
    console.log(`   Hub URL   : ${hub_http_url}`)
    console.log(`   Token     : ${DEBUG_TOKEN}`)
    console.log(`   Config    : ${CONFIG_FILE}`)
    console.log(`   Run Tests : npm run e2e`)
    console.log(`======================================================\n`)

    const cleanup = () => {
        console.log("\n[e2e:serve] Stopping worker and agent...")
        fs.rmSync(CONFIG_FILE, { force: true })
        try {
            agent_child.kill("SIGTERM")
        } catch {}
        try {
            wrangler_child.kill("SIGTERM")
        } catch {}
        worker_log_stream.end()
        agent_log_stream.end()
        process.exit(0)
    }

    process.on("SIGINT", cleanup)
    process.on("SIGTERM", cleanup)
}

function pipe_logs(child: ChildProcess, prefix: string, log_writer: (stream: string, line: string) => void): void {
    if (child.stdout) {
        readline.createInterface({ input: child.stdout }).on("line", (line) => {
            console.log(`${prefix} ${line}`)
            log_writer("stdout", line)
        })
    }
    if (child.stderr) {
        readline.createInterface({ input: child.stderr }).on("line", (line) => {
            console.error(`${prefix} ${line}`)
            log_writer("stderr", line)
        })
    }
}

run().catch((err) => {
    console.error("[e2e:serve error]", err)
    process.exit(1)
})
