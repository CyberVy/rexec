import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { read_debug_config } from "./helpers"

const script_dir = path.dirname(fileURLToPath(import.meta.url))

interface SuiteSpec {
    name: string
    file: string
    requires_hub: boolean
}

const SUITES: SuiteSpec[] = [
    { name: "basic", file: "basic.ts", requires_hub: true },
    { name: "env_cwd", file: "env_cwd.ts", requires_hub: true },
    { name: "abort", file: "abort.ts", requires_hub: true },
    { name: "orphan", file: "orphan.ts", requires_hub: true },
    { name: "large_output", file: "large_output.ts", requires_hub: true },
    { name: "file_transfer", file: "file_transfer.ts", requires_hub: true },
    { name: "forward", file: "forward.ts", requires_hub: true },
    { name: "tty", file: "tty.ts", requires_hub: true },
    { name: "heartbeat", file: "heartbeat.ts", requires_hub: false }
]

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
        stdio: "inherit"
    })

    return new Promise<boolean>((resolve) => {
        child.on("close", (code) => {
            resolve(code === 0)
        })
    })
}

async function main(): Promise<void> {
    const selected = select_suites(process.argv.slice(2))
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
