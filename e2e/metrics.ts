import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import { RexecCaller } from "@caller/sdk"
import { DEBUG_TOKEN, print_verdict, read_debug_config, record_history } from "./helpers"

const MIN_LOADED_CPU_PERCENT = 25
const DISK_USED_TOLERANCE = 0.05
const MEMORY_USED_TOLERANCE = 0.1

function expect(condition: boolean, message: string): void {
    if (!condition) throw new Error(message)
}

function has_nvidia_smi(): boolean {
    try {
        execFileSync("nvidia-smi", ["-L"], { stdio: "ignore", timeout: 5000 })
        return true
    } catch {
        return false
    }
}

function read_meminfo_bytes(key: string): number {
    const line = fs
        .readFileSync("/proc/meminfo", "utf8")
        .split("\n")
        .find((l) => l.startsWith(`${key}:`))
    return parseInt(line?.split(":")[1] ?? "") * 1024
}

async function run_metrics_tests(): Promise<boolean> {
    const config = read_debug_config()
    const caller = new RexecCaller({ hub_url: config.hub_url, token: DEBUG_TOKEN })
    let all_passed = true

    const run = async (test_name: string, body: () => Promise<string | void>) => {
        const started = Date.now()
        try {
            const details = await body()
            print_verdict(test_name, true)
            if (details) console.log(`       ${details}`)
            record_history({
                test_name,
                command: "GET /metrics",
                verdict: "PASS",
                exit_code: 0,
                duration_ms: Date.now() - started
            })
        } catch (err) {
            const message = (err as Error).message
            print_verdict(test_name, false, message)
            record_history({
                test_name,
                command: "GET /metrics",
                verdict: "FAIL",
                exit_code: 1,
                duration_ms: Date.now() - started,
                error_message: message
            })
            all_passed = false
        }
    }

    await run("test:metrics_snapshot_shape", async () => {
        const m = await caller.get_metrics()
        console.log(`[metrics:${process.platform}] ${JSON.stringify(m)}`)

        expect(m.platform === process.platform, `platform=${m.platform}`)
        expect(m.uptime_sec > 0, `uptime_sec=${m.uptime_sec}`)
        expect(m.cpu.cores === os.cpus().length, `cores=${m.cpu.cores}`)
        expect(m.cpu.usage_percent >= 0 && m.cpu.usage_percent <= 100, `usage_percent=${m.cpu.usage_percent}`)
        if (process.platform === "win32") {
            expect(m.cpu.load_avg === undefined, "load_avg must be omitted on Windows")
        } else {
            expect(m.cpu.load_avg?.length === 3, `load_avg=${JSON.stringify(m.cpu.load_avg)}`)
        }
        expect(m.memory.total_bytes > 0, `memory.total_bytes=${m.memory.total_bytes}`)
        expect(m.memory.total_bytes <= os.totalmem(), "memory.total_bytes exceeds host memory")
        expect(
            m.memory.used_bytes >= 0 && m.memory.used_bytes <= m.memory.total_bytes,
            `memory.used_bytes=${m.memory.used_bytes}`
        )
        expect(m.disks.length >= 1, "no disks reported")
        for (const disk of m.disks) {
            expect(disk.mount !== "" && disk.total_bytes > 0, `disk=${JSON.stringify(disk)}`)
            expect(disk.used_bytes >= 0 && disk.used_bytes <= disk.total_bytes, `disk=${JSON.stringify(disk)}`)
        }
        for (const gpu of m.gpus) {
            expect(gpu.name !== "" && gpu.memory_total_bytes > 0, `gpu=${JSON.stringify(gpu)}`)
            expect(gpu.memory_used_bytes <= gpu.memory_total_bytes, `gpu=${JSON.stringify(gpu)}`)
            expect(gpu.utilization_percent >= 0 && gpu.utilization_percent <= 100, `gpu=${JSON.stringify(gpu)}`)
        }
        return `cores=${m.cpu.cores} mem=${m.memory.used_bytes}/${m.memory.total_bytes} disks=${m.disks.length} gpus=${m.gpus.length}`
    })

    await run("test:metrics_memory_matches_host", async () => {
        const m = await caller.get_metrics()
        if (process.platform !== "linux") {
            expect(m.memory.total_bytes === os.totalmem(), `total=${m.memory.total_bytes} host=${os.totalmem()}`)
            return `total matches os.totalmem() on ${process.platform}`
        }

        const host_total = read_meminfo_bytes("MemTotal")
        if (m.memory.total_bytes < host_total) {
            return `cgroup-limited: total=${m.memory.total_bytes} host=${host_total}`
        }
        const expected_used = host_total - read_meminfo_bytes("MemAvailable")
        const diff = Math.abs(m.memory.used_bytes - expected_used)
        expect(m.memory.total_bytes === host_total, `total=${m.memory.total_bytes} MemTotal=${host_total}`)
        expect(diff <= host_total * MEMORY_USED_TOLERANCE, `used=${m.memory.used_bytes} expected~${expected_used}`)
        return `used=${m.memory.used_bytes} expected~${expected_used}`
    })

    await run("test:metrics_disks_match_statfs", async () => {
        const m = await caller.get_metrics()
        for (const disk of m.disks) {
            const stats = fs.statfsSync(disk.mount)
            const total = stats.blocks * stats.bsize
            const used = (stats.blocks - stats.bfree) * stats.bsize
            expect(disk.total_bytes === total, `${disk.mount} total=${disk.total_bytes} statfs=${total}`)
            expect(
                Math.abs(disk.used_bytes - used) <= total * DISK_USED_TOLERANCE,
                `${disk.mount} used=${disk.used_bytes} statfs=${used}`
            )
        }
        return m.disks.map((d) => d.mount).join(", ")
    })

    await run("test:metrics_gpu_presence", async () => {
        const m = await caller.get_metrics()
        if (has_nvidia_smi()) {
            expect(m.gpus.length >= 1, "nvidia-smi is available but no GPU was reported")
            return `${m.gpus.length} GPU(s): ${m.gpus.map((g) => g.name).join(", ")}`
        }
        expect(m.gpus.length === 0, `no nvidia-smi but gpus=${JSON.stringify(m.gpus)}`)
        return "no NVIDIA GPU, gpus=[]"
    })

    await run("test:metrics_cpu_reflects_load", async () => {
        const burners: ChildProcess[] = []
        try {
            for (let i = 0; i < os.cpus().length; i++) {
                burners.push(spawn(process.execPath, ["-e", "while(true){}"], { stdio: "ignore" }))
            }
            await new Promise((resolve) => setTimeout(resolve, 500))
            const m = await caller.get_metrics()
            expect(
                m.cpu.usage_percent >= MIN_LOADED_CPU_PERCENT,
                `usage_percent=${m.cpu.usage_percent} under full load`
            )
            return `usage_percent=${m.cpu.usage_percent} under full load`
        } finally {
            for (const burner of burners) burner.kill()
        }
    })

    await run("test:metrics_http_contract", async () => {
        const url = new URL("/metrics", config.hub_url)
        const unauthorized = await fetch(url)
        expect([401, 403].includes(unauthorized.status), `no token -> ${unauthorized.status}`)

        const wrong_method = await fetch(url, {
            method: "POST",
            headers: { Authorization: `Bearer ${DEBUG_TOKEN}` }
        })
        expect(wrong_method.status === 405, `POST -> ${wrong_method.status}`)
    })

    return all_passed
}

run_metrics_tests()
    .then((passed) => process.exit(passed ? 0 : 1))
    .catch((err) => {
        console.error("[metrics test fatal]", err)
        process.exit(1)
    })
