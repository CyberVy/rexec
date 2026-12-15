import { evaluate_in_browser, parse_numeric_option, read_debug_port } from "../host/bridge_client"

const DEFAULT_TOLERANCE = 1
const DEFAULT_SETTLE_MS = 500

interface OverflowCheckResult {
    initial_locale: string
    restored_locale: string
    viewport: {
        width: number
        height: number
    }
    locales: string[]
    results: LocaleOverflowResult[]
}

interface LocaleOverflowResult {
    locale: string
    root_horizontal_overflow: OverflowMeasurement | null
    risky_elements: OverflowMeasurement[]
    intentional_overflows: number
}

interface OverflowMeasurement {
    tag: string
    text: string
    class_name: string
    client_width: number
    scroll_width: number
    rect: [number, number, number, number]
    overflow_x: string
    white_space: string
}

function create_browser_check_code(tolerance: number, settle_ms: number): string {
    return `(async () => {
        const tolerance = ${tolerance}
        const settle_ms = ${settle_ms}
        const wait_for_render = () => new Promise((resolve) => setTimeout(resolve, settle_ms))
        const locale_selectors = Array.from(document.querySelectorAll("select")).filter((candidate) => {
            const values = new Set(Array.from(candidate.options).map((option) => option.value))
            return values.has("system") && values.has("en")
        })

        if (locale_selectors.length !== 1){
            throw new Error("Expected exactly one locale selector, found " + locale_selectors.length)
        }

        const select = locale_selectors[0]
        const locales = Array.from(select.options)
            .map((option) => option.value)
            .filter((locale) => locale && locale !== "system")
        const initial_locale = select.value
        const results = []

        const get_text = (element) => {
            if (element.tagName === "INPUT" || element.tagName === "TEXTAREA"){
                return element.placeholder || element.value || ""
            }
            return (element.innerText || element.textContent || "").replace(/\\s+/g, " ").trim()
        }

        const is_visible = (style, rect) => {
            return rect.width > 0
                && rect.height > 0
                && style.display !== "none"
                && style.visibility !== "hidden"
                && style.opacity !== "0"
        }

        const measure = (element, style, text, rect) => {
            return {
                tag: element.tagName,
                text: text.slice(0, 160),
                class_name: typeof element.className === "string" ? element.className : "",
                client_width: element.clientWidth,
                scroll_width: element.scrollWidth,
                rect: [
                    Math.round(rect.left),
                    Math.round(rect.top),
                    Math.round(rect.width),
                    Math.round(rect.height)
                ],
                overflow_x: style.overflowX,
                white_space: style.whiteSpace
            }
        }

        const scan_locale = (locale) => {
            let root_horizontal_overflow = null
            if (document.documentElement.scrollWidth > document.documentElement.clientWidth + tolerance) {
                const root_style = getComputedStyle(document.documentElement)
                root_horizontal_overflow = {
                    tag: "HTML",
                    text: "Document root",
                    class_name: "",
                    client_width: document.documentElement.clientWidth,
                    scroll_width: document.documentElement.scrollWidth,
                    rect: [0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight],
                    overflow_x: root_style.overflowX,
                    white_space: root_style.whiteSpace
                }
            }
            const risky_elements = []
            let intentional_overflows = 0

            for (const element of document.querySelectorAll("*")){
                const style = getComputedStyle(element)
                const rect = element.getBoundingClientRect()
                if (!is_visible(style, rect)) continue
                if (element.children.length > 0 && !["BUTTON", "LABEL", "SELECT"].includes(element.tagName)) continue

                const text = get_text(element)
                if (!text) continue
                if (element.scrollWidth <= element.clientWidth + tolerance) continue

                const class_name = typeof element.className === "string" ? element.className : ""
                const has_truncation = style.textOverflow === "ellipsis"
                    || /(?:^|\\s)(?:truncate|line-clamp(?:-\\d+)?)(?:\\s|$)/u.test(class_name)
                const is_intentional = style.overflowX === "auto"
                    || style.overflowX === "scroll"
                    || (style.overflowX === "hidden" && (has_truncation || class_name.includes("overflow-hidden")))

                if (is_intentional){
                    intentional_overflows += 1
                    continue
                }
                risky_elements.push(measure(element, style, text, rect))
            }

            return {
                locale,
                root_horizontal_overflow,
                risky_elements: risky_elements.slice(0, 50),
                intentional_overflows
            }
        }

        try {
            for (const locale of locales){
                select.value = locale
                select.dispatchEvent(new Event("change", { bubbles: true }))
                await wait_for_render()
                results.push(scan_locale(locale))
            }
        }
        finally {
            select.value = initial_locale
            select.dispatchEvent(new Event("change", { bubbles: true }))
            await wait_for_render()
        }

        return {
            initial_locale,
            restored_locale: select.value,
            viewport: { width: innerWidth, height: innerHeight },
            locales,
            results
        }
    })()`
}

function print_result(result: OverflowCheckResult): boolean {
    console.log(`Viewport: ${result.viewport.width}x${result.viewport.height}`)
    console.log(`Locales: ${result.locales.join(", ")}`)

    let has_failure = false
    for (const locale_result of result.results) {
        const root_count = locale_result.root_horizontal_overflow ? 1 : 0
        const failure_count = root_count + locale_result.risky_elements.length
        const status = failure_count ? "FAIL" : "PASS"
        console.log(`[${status}] ${locale_result.locale}: ${failure_count} possible overflow(s)`)

        if (locale_result.root_horizontal_overflow) {
            const measurement = locale_result.root_horizontal_overflow
            console.log(
                `  - document: ${measurement.scroll_width}px scroll width > ${measurement.client_width}px viewport width`
            )
        }
        for (const measurement of locale_result.risky_elements) {
            console.log(
                `  - ${measurement.tag} ${measurement.client_width}px < ${measurement.scroll_width}px: ${JSON.stringify(measurement.text)}`
            )
            if (measurement.class_name) {
                console.log(`    class: ${measurement.class_name}`)
            }
        }

        if (failure_count) has_failure = true
    }

    console.log(`Restored locale: ${result.restored_locale}`)
    return has_failure
}

async function main(): Promise<void> {
    const args = process.argv.slice(2)
    const tolerance = parse_numeric_option(args, "--tolerance", DEFAULT_TOLERANCE)
    const settle_ms = parse_numeric_option(args, "--settle-ms", DEFAULT_SETTLE_MS)
    const port = read_debug_port()
    const result = (await evaluate_in_browser(
        port,
        create_browser_check_code(tolerance, settle_ms)
    )) as OverflowCheckResult

    if (!result || !Array.isArray(result.results)) {
        throw new Error("Debug bridge returned an invalid i18n overflow result")
    }
    const has_failure = print_result(result)
    if (has_failure) process.exitCode = 1
}

main().catch((error) => {
    console.error(`i18n overflow check failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
})
