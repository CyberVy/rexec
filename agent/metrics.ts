import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import type { DiskMetrics, GpuMetrics, MemoryMetrics, NodeMetrics } from "@core/protocol"

const exec_file = promisify(execFile)

const CPU_SAMPLE_MS = 250
const TOOL_TIMEOUT_MS = 3000
const MIB = 1024 * 1024

function read_text(file: string): Promise<string | undefined> {
    return fs.promises.readFile(file, "utf8").then(
        (text) => text.trim(),
        () => undefined
    )
}

/** Parses `key<separator>number` lines (/proc/meminfo, cgroup memory.stat, vm_stat). */
function parse_fields(text: string, separator: string): Map<string, number> {
    const fields = new Map<string, number>()
    for (const line of text.split("\n")) {
        const [key, value] = line.split(separator)
        if (key && value !== undefined) fields.set(key.trim(), parseInt(value))
    }
    return fields
}

function read_cpu_times(): { idle: number; total: number } {
    let idle = 0
    let total = 0
    for (const { times } of os.cpus()) {
        idle += times.idle
        total += times.user + times.nice + times.sys + times.idle + times.irq
    }
    return { idle, total }
}

async function sample_cpu_usage(): Promise<number> {
    const before = read_cpu_times()
    await new Promise((resolve) => setTimeout(resolve, CPU_SAMPLE_MS))
    const after = read_cpu_times()
    const total = after.total - before.total
    return total > 0 ? Math.round((1 - (after.idle - before.idle) / total) * 1000) / 10 : 0
}

/** Container limits: os.totalmem() reports the host, so prefer the cgroup limit when it is lower. */
async function read_cgroup_memory(): Promise<{ limit_bytes: number; used_bytes: number } | undefined> {
    const v2_limit = Number(await read_text("/sys/fs/cgroup/memory.max"))
    if (Number.isFinite(v2_limit)) {
        const current = Number(await read_text("/sys/fs/cgroup/memory.current"))
        const stat = parse_fields((await read_text("/sys/fs/cgroup/memory.stat")) ?? "", " ")
        return { limit_bytes: v2_limit, used_bytes: current - (stat.get("inactive_file") ?? 0) }
    }

    const v1_limit = Number(await read_text("/sys/fs/cgroup/memory/memory.limit_in_bytes"))
    if (Number.isFinite(v1_limit)) {
        const usage = Number(await read_text("/sys/fs/cgroup/memory/memory.usage_in_bytes"))
        return { limit_bytes: v1_limit, used_bytes: usage }
    }
    return undefined
}

async function collect_linux_memory(): Promise<MemoryMetrics> {
    const meminfo = parse_fields((await read_text("/proc/meminfo")) ?? "", ":")
    let total_bytes = (meminfo.get("MemTotal") ?? 0) * 1024
    let used_bytes = total_bytes - (meminfo.get("MemAvailable") ?? 0) * 1024

    const cgroup = await read_cgroup_memory()
    if (cgroup && cgroup.limit_bytes < total_bytes) {
        total_bytes = cgroup.limit_bytes
        used_bytes = cgroup.used_bytes
    }
    return { total_bytes, used_bytes }
}

/** os.freemem() on macOS excludes reclaimable cache, so derive availability from vm_stat. */
async function collect_darwin_memory(): Promise<MemoryMetrics> {
    const { stdout } = await exec_file("vm_stat", { timeout: TOOL_TIMEOUT_MS })
    const page_size = Number(/page size of (\d+) bytes/.exec(stdout)?.[1])
    const pages = parse_fields(stdout, ":")
    const available_pages =
        (pages.get("Pages free") ?? 0) + (pages.get("Pages inactive") ?? 0) + (pages.get("Pages speculative") ?? 0)
    const total_bytes = os.totalmem()
    return { total_bytes, used_bytes: total_bytes - available_pages * page_size }
}

function collect_memory(): Promise<MemoryMetrics> {
    if (process.platform === "linux") return collect_linux_memory()
    if (process.platform === "darwin") return collect_darwin_memory()
    const total_bytes = os.totalmem()
    return Promise.resolve({ total_bytes, used_bytes: total_bytes - os.freemem() })
}

/** Reports the root filesystem and the workspace filesystem (once when they are the same device). */
async function collect_disks(workspace: string): Promise<DiskMetrics[]> {
    const resolved = path.resolve(workspace)
    const seen_devices = new Set<number>()
    const disks: DiskMetrics[] = []
    for (const mount of [path.parse(resolved).root, resolved]) {
        const { dev } = await fs.promises.stat(mount)
        if (seen_devices.has(dev)) continue
        seen_devices.add(dev)
        const stats = await fs.promises.statfs(mount)
        disks.push({
            mount,
            total_bytes: stats.blocks * stats.bsize,
            used_bytes: (stats.blocks - stats.bfree) * stats.bsize
        })
    }
    return disks
}

async function collect_gpus(): Promise<GpuMetrics[]> {
    try {
        const { stdout } = await exec_file(
            "nvidia-smi",
            [
                "--query-gpu=index,name,utilization.gpu,memory.total,memory.used,temperature.gpu",
                "--format=csv,noheader,nounits"
            ],
            { timeout: TOOL_TIMEOUT_MS }
        )
        return stdout
            .split("\n")
            .filter((line) => line.trim() !== "")
            .map((line) => {
                const [index, name, utilization, memory_total_mib, memory_used_mib, temperature] = line
                    .split(",")
                    .map((field) => field.trim())
                return {
                    index: Number(index),
                    name: name ?? "",
                    utilization_percent: Number(utilization) || 0,
                    memory_total_bytes: (Number(memory_total_mib) || 0) * MIB,
                    memory_used_bytes: (Number(memory_used_mib) || 0) * MIB,
                    temperature_celsius: Number.isFinite(Number(temperature)) ? Number(temperature) : undefined
                }
            })
    } catch {
        // No NVIDIA driver or GPU on this node
        return []
    }
}

export async function collect_metrics(workspace: string): Promise<NodeMetrics> {
    const [usage_percent, memory, disks, gpus] = await Promise.all([
        sample_cpu_usage(),
        collect_memory(),
        collect_disks(workspace),
        collect_gpus()
    ])
    return {
        platform: process.platform,
        uptime_sec: Math.floor(os.uptime()),
        cpu: {
            cores: os.cpus().length,
            usage_percent,
            load_avg: process.platform === "win32" ? undefined : (os.loadavg() as [number, number, number])
        },
        memory,
        disks,
        gpus
    }
}
