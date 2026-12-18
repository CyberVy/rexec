import { read_debug_port, request_eval_raw } from "./bridge_client"

function print_help(): void {
    console.log(
        [
            'Usage: npm run debug:eval -- "<javascript code>"',
            "",
            "Evaluates a JavaScript expression in the active browser/WebView context via the Vite Debug Bridge.",
            "",
            "Options:",
            "  -h, --help   Show this help message",
            "",
            "Examples:",
            '  npm run debug:eval -- "document.title"',
            '  npm run debug:eval -- "window.location.href"',
            "",
            "Runtime files (.debug/frontend/):",
            "  config.json    Active Vite dev server port",
            "  logs.jsonl     Captured console output and errors",
            "  history.jsonl  Evaluated commands and responses"
        ].join("\n")
    )
}

async function main(): Promise<void> {
    const args = process.argv.slice(2)
    if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
        print_help()
        return
    }

    const code = args.join(" ")
    if (!code) {
        console.error('Usage: npm run debug:eval -- "<javascript code>"')
        process.exit(1)
    }

    const port = read_debug_port()
    const { status_code, payload } = await request_eval_raw(port, code)

    if (status_code !== 200) {
        console.error(`Error: Server responded with status ${status_code}`)
        console.error(payload.error || payload.result || "Unknown error")
        process.exit(1)
    }

    console.log(JSON.stringify(payload, null, 2))
    process.exit(payload.success ? 0 : 1)
}

main().catch((err) => {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
})
