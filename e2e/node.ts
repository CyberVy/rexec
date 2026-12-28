import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CLI_BIN, DEBUG_TOKEN, print_verdict, read_debug_config, record_history, type ExecResult } from "./helpers"

async function run_raw_cli(
    args: string[],
    options: { cwd: string; config_path: string; env?: Record<string, string | undefined> }
): Promise<ExecResult> {
    const start_time = Date.now()
    const env: NodeJS.ProcessEnv = { ...process.env }
    delete env.REXEC_HUB
    delete env.REXEC_TOKEN
    delete env.REXEC_NODE
    env.REXEC_CONFIG = options.config_path
    if (options.env) {
        for (const [key, value] of Object.entries(options.env)) {
            if (value === undefined) delete env[key]
            else env[key] = value
        }
    }

    const child = spawn("node", [CLI_BIN, ...args], {
        cwd: options.cwd,
        env
    })

    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf-8")
    })
    child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf-8")
    })

    const exit_code = await new Promise<number>((resolve) => {
        child.on("close", (code) => resolve(code ?? 0))
    })
    return { stdout, stderr, exit_code, duration_ms: Date.now() - start_time }
}

async function run_node_tests(): Promise<boolean> {
    const debug = read_debug_config()
    const tmp_dir = fs.mkdtempSync(path.join(os.tmpdir(), "rexec-node-e2e-"))
    const config_path = path.join(tmp_dir, "config.json")
    const empty_cwd = path.join(tmp_dir, "empty")
    fs.mkdirSync(empty_cwd, { recursive: true })

    let all_passed = true
    const record = (test_name: string, command: string, passed: boolean, res: ExecResult, detail?: string) => {
        print_verdict(test_name, passed, passed ? undefined : detail || `code=${res.exit_code} stderr=${res.stderr}`)
        record_history({
            test_name,
            command,
            verdict: passed ? "PASS" : "FAIL",
            exit_code: res.exit_code,
            duration_ms: res.duration_ms,
            error_message: passed ? undefined : detail || res.stderr.trim()
        })
        if (!passed) all_passed = false
    }

    try {
        // 1. Unconfigured CLI error
        {
            const res = await run_raw_cli(["status"], { cwd: empty_cwd, config_path })
            const passed = res.exit_code !== 0 && res.stderr.includes("rexec node add")
            record("test:node_unconfigured", "rexec status", passed, res)
        }

        // 2. Add first node, verify permissions, default status, and exec
        {
            const add_res = await run_raw_cli(
                ["node", "add", "primary", "--hub", debug.hub_url, "--token", DEBUG_TOKEN],
                { cwd: empty_cwd, config_path }
            )
            const status_res = await run_raw_cli(["status"], { cwd: empty_cwd, config_path })
            const exec_res = await run_raw_cli(["exec", "echo node_config_ok"], { cwd: empty_cwd, config_path })

            let mode_ok = true
            if (process.platform !== "win32") {
                const mode = fs.statSync(config_path).mode & 0o777
                mode_ok = mode === 0o600
            }

            const passed =
                add_res.exit_code === 0 &&
                add_res.stdout.includes("Added node 'primary' (default)") &&
                mode_ok &&
                status_res.exit_code === 0 &&
                status_res.stdout.includes("Node: primary") &&
                status_res.stdout.includes("Agent Connected: YES") &&
                exec_res.exit_code === 0 &&
                exec_res.stdout.includes("node_config_ok")
            record(
                "test:node_add_and_default",
                "rexec node add primary && rexec status && rexec exec",
                passed,
                exec_res,
                JSON.stringify({ add_res, status_res, exec_res, mode_ok })
            )
        }

        // 3. Multiple nodes, ls --status, default, and -n override over default and REXEC_HUB/REXEC_TOKEN
        {
            const add_off = await run_raw_cli(
                ["node", "add", "offline-node", "--hub", debug.hub_url, "--token", "rexec-unused-token", "--default"],
                { cwd: empty_cwd, config_path }
            )
            const show_default = await run_raw_cli(["node", "default"], { cwd: empty_cwd, config_path })
            const ls_status = await run_raw_cli(["node", "ls", "--status"], { cwd: empty_cwd, config_path })
            const flag_exec = await run_raw_cli(["-n", "primary", "exec", "echo flag_wins"], {
                cwd: empty_cwd,
                config_path,
                env: {
                    REXEC_HUB: debug.hub_url,
                    REXEC_TOKEN: "rexec-wrong-env-token",
                    REXEC_NODE: "offline-node"
                }
            })

            const passed =
                add_off.exit_code === 0 &&
                show_default.exit_code === 0 &&
                show_default.stdout.trim() === "offline-node" &&
                ls_status.exit_code === 0 &&
                ls_status.stdout.includes("primary") &&
                ls_status.stdout.includes("online") &&
                ls_status.stdout.includes("* offline-node") &&
                ls_status.stdout.includes("offline") &&
                flag_exec.exit_code === 0 &&
                flag_exec.stdout.includes("flag_wins")
            record(
                "test:node_ls_status_and_flag_override",
                "rexec node ls --status && rexec -n primary exec",
                passed,
                flag_exec,
                JSON.stringify({ add_off, show_default, ls_status, flag_exec })
            )
        }

        // 4. Project .rexec binding (parent lookup) and REXEC_NODE precedence
        {
            const proj_root = path.join(tmp_dir, "my-project")
            const nested_dir = path.join(proj_root, "src", "deep")
            fs.mkdirSync(nested_dir, { recursive: true })
            fs.writeFileSync(path.join(proj_root, ".rexec"), "# project node\n\nprimary\n", "utf-8")

            // Default is still offline-node, so .rexec must override default
            const proj_status = await run_raw_cli(["status"], { cwd: nested_dir, config_path })
            const ls_in_proj = await run_raw_cli(["node", "ls"], { cwd: nested_dir, config_path })
            const default_in_proj = await run_raw_cli(["node", "default", "offline-node"], {
                cwd: nested_dir,
                config_path
            })

            // REXEC_NODE must override .rexec
            const env_node_status = await run_raw_cli(["status"], {
                cwd: nested_dir,
                config_path,
                env: { REXEC_NODE: "offline-node" }
            })

            const passed =
                proj_status.exit_code === 0 &&
                proj_status.stdout.includes("Node: primary (.rexec)") &&
                proj_status.stdout.includes("Agent Connected: YES") &&
                ls_in_proj.exit_code === 0 &&
                ls_in_proj.stdout.includes("[.rexec]") &&
                default_in_proj.exit_code === 0 &&
                default_in_proj.stdout.includes("Note: overridden by") &&
                env_node_status.exit_code === 1 &&
                env_node_status.stdout.includes("Node: offline-node")
            record(
                "test:node_project_file_and_env_precedence",
                ".rexec parent lookup + REXEC_NODE precedence",
                passed,
                proj_status,
                JSON.stringify({ proj_status, ls_in_proj, default_in_proj, env_node_status })
            )
        }

        // 5. Rename, remove, and invalid name validation
        {
            const bad_add = await run_raw_cli(
                ["node", "add", "bad name!", "--hub", debug.hub_url, "--token", DEBUG_TOKEN],
                { cwd: empty_cwd, config_path }
            )
            const default_res = await run_raw_cli(["node", "default", "primary"], { cwd: empty_cwd, config_path })
            const rename_res = await run_raw_cli(["node", "rename", "primary", "gpu-a100"], {
                cwd: empty_cwd,
                config_path
            })
            const status_renamed = await run_raw_cli(["status"], { cwd: empty_cwd, config_path })
            const rm_off = await run_raw_cli(["node", "rm", "offline-node"], { cwd: empty_cwd, config_path })
            const rm_main = await run_raw_cli(["node", "rm", "gpu-a100"], { cwd: empty_cwd, config_path })
            const ls_empty = await run_raw_cli(["node", "ls"], { cwd: empty_cwd, config_path })

            const passed =
                bad_add.exit_code !== 0 &&
                default_res.exit_code === 0 &&
                rename_res.exit_code === 0 &&
                status_renamed.exit_code === 0 &&
                status_renamed.stdout.includes("Node: gpu-a100") &&
                rm_off.exit_code === 0 &&
                rm_main.exit_code === 0 &&
                ls_empty.exit_code === 0 &&
                ls_empty.stdout.includes("No nodes configured.")
            record(
                "test:node_rename_rm_and_validation",
                "rexec node rename / rm / validation",
                passed,
                ls_empty,
                JSON.stringify({ bad_add, default_res, rename_res, status_renamed, rm_off, rm_main, ls_empty })
            )
        }
    } finally {
        fs.rmSync(tmp_dir, { recursive: true, force: true })
    }

    return all_passed
}

run_node_tests()
    .then((passed) => process.exit(passed ? 0 : 1))
    .catch((err) => {
        console.error("[node e2e fatal]", err)
        process.exit(1)
    })
