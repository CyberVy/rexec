import type { NodeMetrics } from "@caller/sdk"

export function format_bytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) {
        return "-"
    }
    const units = ["B", "KB", "MB", "GB", "TB", "PB"]
    let value = bytes
    let index = 0
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024
        index += 1
    }
    const digits = index === 0 || value >= 100 ? 0 : 1
    return `${value.toFixed(digits)} ${units[index]}`
}

export function usage_percent(used: number, total: number): number {
    if (total <= 0) {
        return 0
    }
    return (used / total) * 100
}

export function format_ratio(used: number, total: number): string {
    if (total <= 0) {
        return "-"
    }
    return `${Math.round(usage_percent(used, total))}%`
}

export function format_duration(ms: number): string {
    const total_sec = Math.max(0, Math.floor(ms / 1000))
    const days = Math.floor(total_sec / 86400)
    const hours = Math.floor((total_sec % 86400) / 3600)
    const minutes = Math.floor((total_sec % 3600) / 60)
    const seconds = total_sec % 60
    if (days > 0) {
        return `${days}d ${hours}h`
    }
    if (hours > 0) {
        return `${hours}h ${String(minutes).padStart(2, "0")}m`
    }
    if (minutes > 0) {
        return `${minutes}m ${String(seconds).padStart(2, "0")}s`
    }
    return `${seconds}s`
}

export function describe_command(cmd: string): string {
    const first_line = cmd.split("\n").find((line) => line.trim().length > 0) ?? cmd
    const text = first_line
        .trim()
        .split(" ")
        .filter((part) => part.length > 0)
        .join(" ")
    return text.length > 60 ? `${text.slice(0, 57)}...` : text
}

export function summarize_metrics(metrics: NodeMetrics): string {
    const parts = [
        `CPU ${Math.round(metrics.cpu.usage_percent)}%`,
        `MEM ${format_ratio(metrics.memory.used_bytes, metrics.memory.total_bytes)}`
    ]
    if (metrics.gpus.length > 0) {
        const peak = Math.max(...metrics.gpus.map((gpu) => gpu.utilization_percent))
        parts.push(`GPU ${Math.round(peak)}%`)
    }
    return parts.join(" · ")
}
