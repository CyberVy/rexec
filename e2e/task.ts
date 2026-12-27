import { execFileSync, spawn } from "node:child_process"
import { RexecCaller } from "@caller/sdk"
import {
    CLI_BIN,
    DEBUG_TOKEN,
    print_verdict,
    read_debug_config,
    record_history,
    repo_root,
    run_rexec_cli
} from "./helpers"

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

async function wait_until(predicate: () => boolean | Promise<boolean>, timeout_ms: number): Promise<boolean> {
    const started = Date.now()
    while (Date.now() - started < timeout_ms) {
        if (await predicate()) return true
        await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return await predicate()
}

async function run_task_tests(): Promise<boolean> {
    const config = read_debug_config()
    const caller = new RexecCaller({ hub_url: config.hub_url, token: DEBUG_TOKEN })
    let all_passed = true

    const record = (test_name: string, command: string, passed: boolean, details: string, duration_ms: number) => {
        print_verdict(test_name, passed, details)
        record_history({
            test_name,
            command,
            verdict: passed ? "PASS" : "FAIL",
            exit_code: passed ? 0 : 1,
            duration_ms,
            error_message: passed ? undefined : details
        })
        if (!passed) all_passed = false
    }

    // 1. Start detached task, check list/status/logs/tail/wait and stdout+stderr separation
    {
        const started = Date.now()
        const test_name = "test:task_lifecycle_logs_tail_wait"
        try {
            const script = [
                "console.log('line-1')",
                "console.error('err-2')",
                "console.log('line-3')",
                "setTimeout(() => { console.log('line-4'); console.error('err-5'); process.exit(7); }, 600)"
            ].join("; ")

            const start_res = await run_rexec_cli(["exec", "-d", `node -e "${script}"`])
            const task_id = start_res.stdout.trim()
            if (start_res.exit_code !== 0 || task_id.length < 16) {
                throw new Error(
                    `Unexpected start output: code=${start_res.exit_code} out=${JSON.stringify(start_res.stdout)} err=${start_res.stderr}`
                )
            }
            const prefix = task_id.slice(0, 8)

            const list_res = await run_rexec_cli(["task", "list"])
            if (list_res.exit_code !== 0 || !list_res.stdout.includes(prefix)) {
                throw new Error(`task list missing ${prefix}: ${list_res.stdout}`)
            }

            const status_running = await run_rexec_cli(["task", "status", prefix])
            if (status_running.exit_code !== 0 || !status_running.stdout.includes(task_id)) {
                throw new Error(`task status failed: ${status_running.stdout} ${status_running.stderr}`)
            }

            const wait_res = await run_rexec_cli(["task", "wait", prefix])
            if (wait_res.exit_code !== 7) {
                throw new Error(
                    `Expected task wait exit code 7, got ${wait_res.exit_code} (stderr: ${wait_res.stderr})`
                )
            }

            // Re-waiting an already exited task returns the same exit code immediately
            const wait_again = await run_rexec_cli(["task", "wait", prefix])
            if (wait_again.exit_code !== 7) {
                throw new Error(`Expected repeat task wait exit code 7, got ${wait_again.exit_code}`)
            }

            const status_exited = await run_rexec_cli(["task", "status", prefix])
            if (!status_exited.stdout.includes("Status:   exited") || !status_exited.stdout.includes("Exit:     7")) {
                throw new Error(`Unexpected exited status output:\n${status_exited.stdout}`)
            }

            const logs_res = await run_rexec_cli(["task", "logs", prefix])
            if (
                logs_res.exit_code !== 0 ||
                !logs_res.stdout.includes("line-1\n") ||
                !logs_res.stdout.includes("line-3\n") ||
                !logs_res.stdout.includes("line-4\n") ||
                !logs_res.stderr.includes("err-2\n") ||
                !logs_res.stderr.includes("err-5\n") ||
                logs_res.stdout.includes("err-2") ||
                logs_res.stderr.includes("line-1")
            ) {
                throw new Error(
                    `stdout/stderr mismatch: code=${logs_res.exit_code} stdout=${JSON.stringify(logs_res.stdout)} stderr=${JSON.stringify(logs_res.stderr)}`
                )
            }

            const tail_res = await run_rexec_cli(["task", "logs", "--tail", "2", prefix])
            const combined_tail = `${tail_res.stdout}${tail_res.stderr}`
            if (
                tail_res.exit_code !== 0 ||
                !tail_res.stdout.includes("line-4") ||
                !tail_res.stderr.includes("err-5") ||
                combined_tail.includes("line-1") ||
                combined_tail.includes("err-2")
            ) {
                throw new Error(
                    `tail 2 mismatch: code=${tail_res.exit_code} stdout=${JSON.stringify(tail_res.stdout)} stderr=${JSON.stringify(tail_res.stderr)}`
                )
            }

            record(
                test_name,
                "rexec exec -d + task list/status/wait/logs/--tail",
                true,
                `task=${prefix}`,
                Date.now() - started
            )
        } catch (err) {
            record(
                test_name,
                "rexec exec -d + task list/status/wait/logs/--tail",
                false,
                (err as Error).message,
                Date.now() - started
            )
        }
    }

    // 2. Follow logs (-f): Ctrl+C detaches locally WITHOUT killing the remote task, then follow completes
    {
        const started = Date.now()
        const test_name = "test:task_logs_follow_sigint_preserves_remote"
        try {
            const script = [
                "let i = 0",
                "const t = setInterval(() => { i++; console.log('tick-' + i); if (i === 5) { clearInterval(t); process.exit(0); } }, 350)"
            ].join("; ")

            const start_res = await run_rexec_cli(["exec", "-d", `node -e "${script}"`])
            const task_id = start_res.stdout.trim()
            if (start_res.exit_code !== 0 || !task_id) {
                throw new Error(`Failed to start detached task: ${start_res.stderr}`)
            }

            // Spawn 'rexec task logs -f <id>' and interrupt it with SIGINT after receiving tick-1
            const follow_proc = spawn(
                "node",
                [CLI_BIN, "--hub", config.hub_url, "--token", DEBUG_TOKEN, "task", "logs", "-f", task_id],
                { cwd: repo_root }
            )
            let follow_out = ""
            let sent_sigint = false
            follow_proc.stdout.on("data", (chunk: Buffer) => {
                follow_out += chunk.toString("utf8")
                if (!sent_sigint && follow_out.includes("tick-1")) {
                    sent_sigint = true
                    follow_proc.kill("SIGINT")
                }
            })

            const follow_code = await new Promise<number>((resolve) => {
                follow_proc.on("close", (code) => resolve(code ?? 0))
            })

            if (follow_code !== 130) {
                throw new Error(`Expected SIGINT exit code 130 from 'task logs -f', got ${follow_code}`)
            }

            // Task must still be alive or finish naturally to tick-5!
            const wait_res = await run_rexec_cli(["task", "wait", task_id])
            const full_logs = await run_rexec_cli(["task", "logs", task_id])
            if (wait_res.exit_code !== 0 || !full_logs.stdout.includes("tick-5")) {
                throw new Error(
                    `Remote task did not survive 'task logs -f' SIGINT: wait_code=${wait_res.exit_code} logs=${JSON.stringify(full_logs.stdout)}`
                )
            }

            record(test_name, "rexec task logs -f + SIGINT", true, `task=${task_id.slice(0, 8)}`, Date.now() - started)
        } catch (err) {
            record(test_name, "rexec task logs -f + SIGINT", false, (err as Error).message, Date.now() - started)
        }
    }

    // 3. Kill detached task cleanly reaps process tree (no orphan leaked)
    {
        const started = Date.now()
        const test_name = "test:task_kill_reaps_process_tree"
        const marker = "rx-detached-kill"
        try {
            const cmd =
                process.platform === "win32"
                    ? 'node -e "setTimeout(() => {}, 60000)"'
                    : `bash -c 'exec -a ${marker} sleep 60'`
            const start_res = await run_rexec_cli(["exec", "-d", cmd])
            const task_id = start_res.stdout.trim()
            if (start_res.exit_code !== 0 || !task_id) {
                throw new Error(`Failed to start detached task: ${start_res.stderr}`)
            }

            if (process.platform !== "win32") {
                const appeared = await wait_until(() => leaked_processes(marker).length > 0, 5000)
                if (!appeared) throw new Error(`Remote marker process did not start: ${marker}`)
            }

            const kill_res = await run_rexec_cli(["task", "kill", task_id.slice(0, 8)])
            if (kill_res.exit_code !== 0 || !kill_res.stdout.includes("Killed task")) {
                throw new Error(
                    `task kill failed: code=${kill_res.exit_code} out=${kill_res.stdout} err=${kill_res.stderr}`
                )
            }

            const reaped =
                process.platform === "win32"
                    ? true
                    : await wait_until(() => leaked_processes(marker).length === 0, 4000)
            const exited = await wait_until(async () => (await caller.get_task(task_id)).status === "exited", 4000)
            if (!reaped || !exited) {
                throw new Error(`Task not cleanly reaped: reaped=${reaped}, exited=${exited}`)
            }

            // Killing an already exited task returns non-zero error cleanly
            const kill_again = await run_rexec_cli(["task", "kill", task_id])
            if (kill_again.exit_code === 0) {
                throw new Error("Expected second 'task kill' on exited task to fail")
            }

            record(test_name, "rexec task kill", true, `task=${task_id.slice(0, 8)}`, Date.now() - started)
        } catch (err) {
            record(test_name, "rexec task kill", false, (err as Error).message, Date.now() - started)
        }
    }

    // 4. Explicit --timeout on detached task terminates it; missing task returns error
    {
        const started = Date.now()
        const test_name = "test:task_explicit_timeout_and_not_found"
        try {
            const start_res = await run_rexec_cli([
                "exec",
                "-d",
                "--timeout",
                "600",
                "node -e \"setTimeout(() => console.log('too-late'), 10000)\""
            ])
            const task_id = start_res.stdout.trim()
            if (start_res.exit_code !== 0 || !task_id) {
                throw new Error(`Failed to start timed detached task: ${start_res.stderr}`)
            }

            const wait_res = await run_rexec_cli(["task", "wait", task_id])
            const logs_res = await run_rexec_cli(["task", "logs", task_id])
            const missing_res = await run_rexec_cli(["task", "status", "00000000"])
            const passed =
                wait_res.exit_code !== 0 &&
                !logs_res.stdout.includes("too-late") &&
                missing_res.exit_code === 1 &&
                missing_res.stderr.includes("No task matches")

            record(
                test_name,
                "rexec exec -d --timeout 600",
                passed,
                `wait_code=${wait_res.exit_code}, missing_code=${missing_res.exit_code}`,
                Date.now() - started
            )
        } catch (err) {
            record(test_name, "rexec exec -d --timeout 600", false, (err as Error).message, Date.now() - started)
        }
    }

    // 5. Detached direct argv mode (-d -x / -d --no-shell): multiline script, nested quotes & ENOENT
    {
        const started = Date.now()
        const test_name = "test:task_no_shell_multiline_and_enoent"
        try {
            const node_start = await run_rexec_cli([
                "exec",
                "-d",
                "--no-shell",
                "--",
                "node",
                "-e",
                '\nconst msg = process.argv[1]\nconsole.log("out:" + msg)\nconsole.error("err:" + process.argv[2])\n',
                'nested "quotes" & spaces  here',
                "line1\nline2"
            ])
            const node_task_id = node_start.stdout.trim()
            if (node_start.exit_code !== 0 || node_task_id.length < 16) {
                throw new Error(`Failed to start detached --no-shell node task: ${node_start.stderr}`)
            }
            const node_wait = await run_rexec_cli(["task", "wait", node_task_id])
            const node_logs = await run_rexec_cli(["task", "logs", node_task_id])
            if (
                node_wait.exit_code !== 0 ||
                node_logs.stdout !== 'out:nested "quotes" & spaces  here\n' ||
                node_logs.stderr !== "err:line1\nline2\n"
            ) {
                throw new Error(
                    `Detached --no-shell node mismatch: code=${node_wait.exit_code} stdout=${JSON.stringify(node_logs.stdout)} stderr=${JSON.stringify(node_logs.stderr)}`
                )
            }

            if (process.platform !== "win32") {
                const bash_start = await run_rexec_cli([
                    "exec",
                    "-d",
                    "-x",
                    "--",
                    "bash",
                    "-lc",
                    '\nset -euo pipefail\necho "hi from pipefail"\n'
                ])
                const bash_task_id = bash_start.stdout.trim()
                if (bash_start.exit_code !== 0 || bash_task_id.length < 16) {
                    throw new Error(`Failed to start detached -x bash task: ${bash_start.stderr}`)
                }
                const bash_wait = await run_rexec_cli(["task", "wait", bash_task_id])
                const bash_logs = await run_rexec_cli(["task", "logs", bash_task_id])
                if (
                    bash_wait.exit_code !== 0 ||
                    bash_logs.stdout.trim() !== "hi from pipefail" ||
                    bash_logs.stderr !== ""
                ) {
                    throw new Error(
                        `Detached -x bash mismatch: code=${bash_wait.exit_code} stdout=${JSON.stringify(bash_logs.stdout)} stderr=${JSON.stringify(bash_logs.stderr)}`
                    )
                }
            }

            const enoent_start = await run_rexec_cli(["exec", "-d", "-x", "--", "nonexistent_rexec_binary_xyz", "arg1"])
            if (enoent_start.exit_code === 0 || !enoent_start.stderr.includes("ENOENT")) {
                throw new Error(
                    `Expected detached -x ENOENT error, got code=${enoent_start.exit_code} stderr=${JSON.stringify(enoent_start.stderr)}`
                )
            }

            record(
                test_name,
                "rexec exec -d -x / --no-shell",
                true,
                `task=${node_task_id.slice(0, 8)}`,
                Date.now() - started
            )
        } catch (err) {
            record(test_name, "rexec exec -d -x / --no-shell", false, (err as Error).message, Date.now() - started)
        }
    }

    return all_passed
}

run_task_tests()
    .then((passed) => process.exit(passed ? 0 : 1))
    .catch((err) => {
        console.error("[task test fatal]", err)
        process.exit(1)
    })
