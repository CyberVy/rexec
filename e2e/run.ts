import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { read_debug_config } from "./helpers"

const script_dir = path.dirname(fileURLToPath(import.meta.url))

interface SuiteSpec {
    name: string
    file: string
    requires_hub: boolean
    summary: string
}

const SUITES: SuiteSpec[] = [
    {
        name: "basic",
        file: "basic.ts",
        requires_hub: true,
        summary: "Hub health, stdout/stderr, exit codes, auth, CORS"
    },
    {
        name: "node",
        file: "node.ts",
        requires_hub: true,
        summary: "CLI node config, resolution precedence, .rexec binding"
    },
    { name: "env_cwd", file: "env_cwd.ts", requires_hub: true, summary: "Remote cwd isolation and shell pipelines" },
    { name: "abort", file: "abort.ts", requires_hub: true, summary: "SIGINT abort and remote child termination" },
    {
        name: "orphan",
        file: "orphan.ts",
        requires_hub: true,
        summary: "Process reaping on caller abort, close, and SIGKILL"
    },
    {
        name: "large_output",
        file: "large_output.ts",
        requires_hub: true,
        summary: "Streaming fidelity under high-volume output"
    },
    {
        name: "task",
        file: "task.ts",
        requires_hub: true,
        summary: "Detached exec -d tasks, list, status, logs, wait, kill"
    },
    {
        name: "metrics",
        file: "metrics.ts",
        requires_hub: true,
        summary: "Node resource metrics: CPU, memory, disks, GPUs"
    },
    {
        name: "file_transfer",
        file: "file_transfer.ts",
        requires_hub: true,
        summary: "File and directory push/pull integrity"
    },
    { name: "forward", file: "forward.ts", requires_hub: true, summary: "Multiplexed TCP port forwarding" },
    {
        name: "tty",
        file: "tty.ts",
        requires_hub: true,
        summary: "Remote PTY sessions, resize, detach/attach, reconnect"
    },
    {
        name: "heartbeat",
        file: "heartbeat.ts",
        requires_hub: false,
        summary: "Standalone fault-injection Agent reconnect & takeover"
    }
]

function print_help(): void {
    const suite_lines = SUITES.map((s) => {
        const tag = s.requires_hub ? "" : " [standalone]"
        return `  ${s.name.padEnd(15)} ${s.summary}${tag}`
    }).join("\n")

    console.log(
        [
            "Usage: npm run e2e [-- <suite>...]",
            "",
            "Runs black-box end-to-end suites. Start the local Hub + Agent first with:",
            "  npm run e2e:serve",
            "(Standalone suites do not require e2e:serve.)",
            "",
            "Options:",
            "  -h, --help      Show this help message",
            "",
            "Suites:",
            suite_lines,
            "",
            "Examples:",
            "  npm run e2e",
            "  npm run e2e -- basic",
            "  npm run e2e -- forward tty",
            "  npm run e2e -- heartbeat",
            "",
            "Logs & verdicts:",
            "  .debug/engine/history.jsonl  Suite verdicts and durations",
            "  .debug/engine/worker.jsonl   Local Worker Hub logs",
            "  .debug/engine/agent.jsonl    Local Agent logs"
        ].join("\n")
    )
}

function select_suites(raw_args: string[]): SuiteSpec[] {
    if (raw_args.length === 0) return SUITES

    const by_name = new Map(SUITES.map((suite) => [suite.name, suite]))
    const selected: SuiteSpec[] = []
    const unknown: string[] = []

    for (const arg of raw_args) {
        const normalized = arg.replace(/\.ts$/, "")
        const suite = by_name.get(normalized)
        if (!suite) {
            unknown.push(arg)
        } else if (!selected.includes(suite)) {
            selected.push(suite)
        }
    }

    if (unknown.length > 0) {
        const available = SUITES.map((s) => s.name).join(", ")
        throw new Error(`Unknown E2E suite(s): ${unknown.join(", ")}\nAvailable suites: ${available}`)
    }

    return selected
}

async function run_suite(file_name: string): Promise<boolean> {
    const file_path = path.join(script_dir, file_name)
    const child = spawn("npx", ["tsx", file_path], {
        stdio: "inherit",
        shell: process.platform === "win32"
    })

    return new Promise<boolean>((resolve) => {
        child.on("close", (code) => {
            resolve(code === 0)
        })
    })
}

async function main(): Promise<void> {
    const raw_args = process.argv.slice(2)
    if (raw_args.includes("-h") || raw_args.includes("--help")) {
        print_help()
        return
    }

    const selected = select_suites(raw_args)
    if (selected.some((suite) => suite.requires_hub)) {
        read_debug_config()
    }

    console.log(`\n======================================================`)
    console.log(`Running Rexec E2E Suites (${selected.map((s) => s.name).join(", ")})`)
    console.log(`======================================================\n`)

    let total_passed = 0
    let total_failed = 0

    for (const suite of selected) {
        console.log(`--- Running suite: ${suite.file} ---`)
        const passed = await run_suite(suite.file)
        if (passed) {
            total_passed++
        } else {
            total_failed++
        }
        console.log("")
    }

    console.log(`======================================================`)
    console.log(`E2E Summary : ${total_passed} Passed, ${total_failed} Failed`)
    console.log(`History Log : .debug/engine/history.jsonl`)
    console.log(`======================================================\n`)

    process.exit(total_failed === 0 ? 0 : 1)
}

main().catch((err) => {
    console.error("[e2e fatal]", (err as Error).message)
    process.exit(1)
})
