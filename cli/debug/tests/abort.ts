import { execFileSync } from "node:child_process"
import { print_verdict, record_history, run_rexec } from "./helpers"

interface AbortCase {
    test_name: string
    signal: NodeJS.Signals
    expected_exit_code: number
    marker?: string
}

function leaked_processes(marker: string): string[] {
    if (process.platform === "win32") return []
    const out = execFileSync("ps", ["-eo", "stat,args"], { encoding: "utf8" })
    return out.split("\n").filter((line) => {
        if (!line.includes(marker)) return false
        if (line.includes("bash") || line.includes("sh -c") || line.includes("node") || line.includes("tsx")) {
            return false
        }
        const stat = line.trim().split(/\s+/, 1)[0] ?? ""
        return !stat.startsWith("Z")
    })
}

async function wait_until_gone(marker: string, timeout_ms: number): Promise<boolean> {
    const started = Date.now()
    while (Date.now() - started < timeout_ms) {
        if (leaked_processes(marker).length === 0) return true
        await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return leaked_processes(marker).length === 0
}

async function run_case(test_case: AbortCase): Promise<boolean> {
    const cmd = test_case.marker
        ? `bash -c 'exec -a ${test_case.marker} sleep 30'`
        : "node -e 'setTimeout(() => console.log(\"should_not_reach\"), 10000)'"

    try {
        const res = await run_rexec(cmd, { abort_after_ms: 500, abort_signal: test_case.signal })
        const remote_reaped = test_case.marker ? await wait_until_gone(test_case.marker, 3000) : true
        const passed =
            res.duration_ms < 3000 &&
            res.exit_code === test_case.expected_exit_code &&
            !res.stdout.includes("should_not_reach") &&
            remote_reaped
        print_verdict(
            test_case.test_name,
            passed,
            `signal: ${test_case.signal}, duration: ${res.duration_ms}ms, exit_code: ${res.exit_code}, remote_reaped: ${remote_reaped}`
        )

        record_history({
            test_name: test_case.test_name,
            command: `${cmd} (${test_case.signal} after 500ms)`,
            verdict: passed ? "PASS" : "FAIL",
            exit_code: res.exit_code,
            duration_ms: res.duration_ms
        })

        return passed
    } catch (err) {
        print_verdict(test_case.test_name, false, (err as Error).message)
        record_history({
            test_name: test_case.test_name,
            command: cmd,
            verdict: "FAIL",
            exit_code: 1,
            duration_ms: 0,
            error_message: (err as Error).message
        })
        return false
    }
}

async function run_abort_tests(): Promise<boolean> {
    const cases: AbortCase[] = [
        { test_name: "test:sigint_abort", signal: "SIGINT", expected_exit_code: 130 },
        { test_name: "test:sigterm_abort", signal: "SIGTERM", expected_exit_code: 143 },
        { test_name: "test:sighup_abort", signal: "SIGHUP", expected_exit_code: 129, marker: "rx-sighup-abort" }
    ]

    let all_passed = true
    for (const test_case of cases) {
        const ok = await run_case(test_case)
        if (!ok) all_passed = false
    }
    return all_passed
}

run_abort_tests()
    .then((passed) => {
        process.exit(passed ? 0 : 1)
    })
    .catch((err) => {
        console.error("[abort test fatal]", err)
        process.exit(1)
    })
