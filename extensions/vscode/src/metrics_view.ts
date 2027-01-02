import * as crypto from "node:crypto"
import * as vscode from "vscode"
import type { NodeMetrics } from "@caller/sdk"
import type { ClusterManager } from "./cluster_manager"
import { format_bytes, format_duration, format_ratio, summarize_metrics, usage_percent } from "./format"
import type { NodeSnapshot } from "./types"

interface MetricRowView {
    id: string
    label: string
    value: string
    detail: string
    percent: number
    level: "normal" | "warn" | "crit"
}

interface NodeResourcesView {
    node_id: string
    name: string
    summary: string
    meta: string
    uptime: string
    status: "ready" | "loading" | "error"
    error?: string
    rows: MetricRowView[]
}

interface ResourcesViewState {
    kind: "unconfigured" | "checking" | "offline" | "ready"
    nodes: NodeResourcesView[]
}

function usage_level(percent: number): "normal" | "warn" | "crit" {
    if (percent >= 90) {
        return "crit"
    }
    if (percent >= 75) {
        return "warn"
    }
    return "normal"
}

function clamp_percent(percent: number): number {
    if (!Number.isFinite(percent)) {
        return 0
    }
    return Math.max(0, Math.min(100, percent))
}

function build_metric_rows(node_id: string, metrics: NodeMetrics): MetricRowView[] {
    const rows: MetricRowView[] = []

    const cpu_pct = clamp_percent(metrics.cpu.usage_percent)
    let cpu_detail = `${metrics.cpu.cores} cores`
    if (metrics.cpu.load_avg) {
        cpu_detail += ` · load ${metrics.cpu.load_avg.map((v) => v.toFixed(2)).join(" / ")}`
    }
    rows.push({
        id: `${node_id}:cpu`,
        label: "CPU",
        value: `${Math.round(cpu_pct)}%`,
        detail: cpu_detail,
        percent: cpu_pct,
        level: usage_level(cpu_pct)
    })

    const mem = metrics.memory
    const mem_pct = clamp_percent(usage_percent(mem.used_bytes, mem.total_bytes))
    rows.push({
        id: `${node_id}:memory`,
        label: "Memory",
        value: format_ratio(mem.used_bytes, mem.total_bytes),
        detail: `${format_bytes(mem.used_bytes)} / ${format_bytes(mem.total_bytes)}`,
        percent: mem_pct,
        level: usage_level(mem_pct)
    })

    for (const gpu of metrics.gpus) {
        const gpu_util = clamp_percent(gpu.utilization_percent)
        const vram_pct = clamp_percent(usage_percent(gpu.memory_used_bytes, gpu.memory_total_bytes))
        const peak = Math.max(gpu_util, vram_pct)
        let gpu_detail = `VRAM ${format_bytes(gpu.memory_used_bytes)} / ${format_bytes(gpu.memory_total_bytes)} (${format_ratio(gpu.memory_used_bytes, gpu.memory_total_bytes)})`
        if (gpu.temperature_celsius !== undefined) {
            gpu_detail += ` · ${gpu.temperature_celsius}°C`
        }
        rows.push({
            id: `${node_id}:gpu:${gpu.index}`,
            label: `GPU ${gpu.index}: ${gpu.name}`,
            value: `${Math.round(gpu_util)}%`,
            detail: gpu_detail,
            percent: peak,
            level: usage_level(peak)
        })
    }

    for (const disk of metrics.disks) {
        const disk_pct = clamp_percent(usage_percent(disk.used_bytes, disk.total_bytes))
        rows.push({
            id: `${node_id}:disk:${disk.mount}`,
            label: `Disk ${disk.mount}`,
            value: format_ratio(disk.used_bytes, disk.total_bytes),
            detail: `${format_bytes(disk.used_bytes)} / ${format_bytes(disk.total_bytes)}`,
            percent: disk_pct,
            level: usage_level(disk_pct)
        })
    }

    return rows
}

function build_node_meta(snapshot: NodeSnapshot): string {
    const parts: string[] = []
    if (snapshot.metrics?.platform) {
        parts.push(snapshot.metrics.platform)
    }
    if (snapshot.health.node_id) {
        parts.push(snapshot.health.node_id)
    }
    return parts.join(" · ")
}

function build_node_subtitle(snapshot: NodeSnapshot): string {
    if (!snapshot.metrics) {
        return ""
    }
    const parts = [snapshot.metrics.platform]
    if (snapshot.metrics.uptime_sec >= 0) {
        parts.push(`up ${format_duration(snapshot.metrics.uptime_sec * 1000)}`)
    }
    return parts.join(" · ")
}

function build_state(cluster: ClusterManager): ResourcesViewState {
    const summary = cluster.get_summary()
    if (summary.total_nodes === 0) {
        return { kind: "unconfigured", nodes: [] }
    }

    const online = cluster.get_online_snapshots()
    if (online.length === 0) {
        return { kind: summary.checking_nodes > 0 ? "checking" : "offline", nodes: [] }
    }

    const nodes: NodeResourcesView[] = online.map((snapshot) => {
        if (snapshot.metrics) {
            return {
                node_id: snapshot.node.id,
                name: snapshot.node.name,
                summary: summarize_metrics(snapshot.metrics),
                meta: build_node_meta(snapshot),
                uptime: build_node_subtitle(snapshot),
                status: "ready",
                rows: build_metric_rows(snapshot.node.id, snapshot.metrics)
            }
        }
        if (snapshot.metrics_error) {
            return {
                node_id: snapshot.node.id,
                name: snapshot.node.name,
                summary: "error",
                meta: build_node_meta(snapshot),
                uptime: "",
                status: "error",
                error: snapshot.metrics_error,
                rows: []
            }
        }
        return {
            node_id: snapshot.node.id,
            name: snapshot.node.name,
            summary: "loading...",
            meta: build_node_meta(snapshot),
            uptime: "",
            status: "loading",
            rows: []
        }
    })

    return { kind: "ready", nodes }
}

function render_webview_html(nonce: string, csp_source: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp_source} 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style nonce="${nonce}">
    * {
        box-sizing: border-box;
    }
    html, body {
        margin: 0;
        padding: 0;
        background: transparent;
        color: var(--vscode-foreground);
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size);
        line-height: 1.4;
        user-select: none;
    }
    #root {
        padding: 4px 0 8px;
    }
    .empty {
        padding: 8px 14px;
        color: var(--vscode-descriptionForeground);
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .empty-title {
        color: var(--vscode-foreground);
    }
    .empty-btn {
        align-self: flex-start;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border: none;
        border-radius: 2px;
        padding: 4px 10px;
        font-family: inherit;
        font-size: inherit;
        cursor: pointer;
    }
    .empty-btn:hover {
        background: var(--vscode-button-hoverBackground);
    }
    .node-group + .node-group {
        margin-top: 6px;
        padding-top: 4px;
        border-top: 1px solid var(--vscode-sideBar-border, transparent);
    }
    .node-header {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        cursor: pointer;
        border-radius: 2px;
    }
    .node-header:hover {
        background: var(--vscode-list-hoverBackground);
    }
    .chevron {
        width: 12px;
        height: 12px;
        flex-shrink: 0;
        opacity: 0.8;
        transition: transform 0.12s ease;
    }
    .node-group.collapsed .chevron {
        transform: rotate(-90deg);
    }
    .node-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        flex-shrink: 0;
        background: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
    }
    .node-name {
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        flex-shrink: 0;
    }
    .node-summary {
        margin-left: auto;
        color: var(--vscode-descriptionForeground);
        font-size: 0.9em;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .node-body {
        padding: 2px 0;
    }
    .node-group.collapsed .node-body {
        display: none;
    }
    .node-note {
        padding: 4px 12px 4px 28px;
        color: var(--vscode-descriptionForeground);
        font-size: 0.92em;
    }
    .node-note.error {
        color: var(--vscode-errorForeground);
    }
    .node-subtitle {
        padding: 1px 12px 4px 26px;
        color: var(--vscode-descriptionForeground);
        font-size: 0.88em;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .metric-row {
        padding: 4px 12px 5px 26px;
        border-radius: 2px;
    }
    .metric-row:hover {
        background: var(--vscode-list-hoverBackground);
    }
    .metric-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
    }
    .metric-label {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .metric-value {
        font-variant-numeric: tabular-nums;
        font-weight: 600;
        flex-shrink: 0;
    }
    .metric-value[data-level="warn"] {
        color: var(--vscode-charts-yellow);
    }
    .metric-value[data-level="crit"] {
        color: var(--vscode-charts-red);
    }
    .metric-bar-track {
        height: 3px;
        margin: 4px 0 3px;
        border-radius: 999px;
        background: var(--vscode-widget-border, rgba(128, 128, 128, 0.25));
        overflow: hidden;
    }
    .metric-bar-fill {
        height: 100%;
        width: 100%;
        transform-origin: left center;
        transform: scaleX(0);
        border-radius: 999px;
        background: var(--vscode-progressBar-background, var(--vscode-charts-blue));
        transition: transform 0.2s ease;
    }
    .metric-bar-fill[data-level="warn"] {
        background: var(--vscode-charts-yellow);
    }
    .metric-bar-fill[data-level="crit"] {
        background: var(--vscode-charts-red);
    }
    .metric-detail {
        color: var(--vscode-descriptionForeground);
        font-size: 0.88em;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
</style>
</head>
<body>
<div id="root"></div>
<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const root = document.getElementById("root");
    const collapsed = new Set();
    let mode = "";
    let emptyContainer = null;
    let nodesContainer = null;
    const groupMap = new Map();

    function setText(el, value) {
        if (el.textContent !== value) {
            el.textContent = value;
        }
    }

    function ensureEmpty(kind) {
        if (mode === kind && emptyContainer) {
            return;
        }
        mode = kind;
        groupMap.clear();
        nodesContainer = null;
        root.textContent = "";

        const box = document.createElement("div");
        box.className = "empty";

        const title = document.createElement("div");
        title.className = "empty-title";
        box.appendChild(title);

        if (kind === "unconfigured") {
            title.textContent = "No remote nodes configured";
            const btn = document.createElement("button");
            btn.className = "empty-btn";
            btn.type = "button";
            btn.textContent = "Add Remote Node";
            btn.addEventListener("click", () => vscode.postMessage({ type: "add_node" }));
            box.appendChild(btn);
        } else if (kind === "checking") {
            title.textContent = "Checking nodes...";
        } else {
            title.textContent = "No online nodes";
            const hint = document.createElement("div");
            hint.textContent = "Start an agent to view metrics";
            box.appendChild(hint);
        }

        root.appendChild(box);
        emptyContainer = box;
    }

    function createChevron() {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", "0 0 16 16");
        svg.setAttribute("class", "chevron");
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("fill", "currentColor");
        path.setAttribute("d", "M4.2 5.7 8 9.5l3.8-3.8.9.9L8 11.3 3.3 6.6z");
        svg.appendChild(path);
        return svg;
    }

    function createGroup(node) {
        const section = document.createElement("section");
        section.className = "node-group";
        if (collapsed.has(node.node_id)) {
            section.classList.add("collapsed");
        }

        const header = document.createElement("div");
        header.className = "node-header";
        header.addEventListener("click", () => {
            if (collapsed.has(node.node_id)) {
                collapsed.delete(node.node_id);
                section.classList.remove("collapsed");
            } else {
                collapsed.add(node.node_id);
                section.classList.add("collapsed");
            }
        });

        const chevron = createChevron();
        const dot = document.createElement("span");
        dot.className = "node-dot";
        const nameEl = document.createElement("span");
        nameEl.className = "node-name";
        const summaryEl = document.createElement("span");
        summaryEl.className = "node-summary";

        header.appendChild(chevron);
        header.appendChild(dot);
        header.appendChild(nameEl);
        header.appendChild(summaryEl);

        const body = document.createElement("div");
        body.className = "node-body";

        section.appendChild(header);
        section.appendChild(body);

        return {
            section,
            header,
            nameEl,
            summaryEl,
            body,
            status: "",
            noteEl: null,
            subtitleEl: null,
            rowsContainer: null,
            rowMap: new Map()
        };
    }

    function createRow() {
        const el = document.createElement("div");
        el.className = "metric-row";

        const head = document.createElement("div");
        head.className = "metric-head";
        const labelEl = document.createElement("span");
        labelEl.className = "metric-label";
        const valueEl = document.createElement("span");
        valueEl.className = "metric-value";
        head.appendChild(labelEl);
        head.appendChild(valueEl);

        const track = document.createElement("div");
        track.className = "metric-bar-track";
        const fillEl = document.createElement("div");
        fillEl.className = "metric-bar-fill";
        track.appendChild(fillEl);

        const detailEl = document.createElement("div");
        detailEl.className = "metric-detail";

        el.appendChild(head);
        el.appendChild(track);
        el.appendChild(detailEl);

        return { el, labelEl, valueEl, fillEl, detailEl };
    }

    function updateGroup(ref, node) {
        setText(ref.nameEl, node.name);
        setText(ref.summaryEl, node.summary);
        if (node.meta && ref.header.title !== node.meta) {
            ref.header.title = node.meta;
        }

        if (node.status !== "ready") {
            if (ref.status !== node.status) {
                ref.status = node.status;
                ref.rowMap.clear();
                ref.subtitleEl = null;
                ref.rowsContainer = null;
                ref.body.textContent = "";
                const note = document.createElement("div");
                note.className = node.status === "error" ? "node-note error" : "node-note";
                ref.body.appendChild(note);
                ref.noteEl = note;
            }
            if (ref.noteEl) {
                setText(
                    ref.noteEl,
                    node.status === "error" ? ("Unable to load metrics: " + (node.error || "")) : "Loading metrics..."
                );
            }
            return;
        }

        if (ref.status !== "ready" || !ref.rowsContainer) {
            ref.status = "ready";
            ref.noteEl = null;
            ref.body.textContent = "";
            const subtitleEl = document.createElement("div");
            subtitleEl.className = "node-subtitle";
            const rowsContainer = document.createElement("div");
            ref.body.appendChild(subtitleEl);
            ref.body.appendChild(rowsContainer);
            ref.subtitleEl = subtitleEl;
            ref.rowsContainer = rowsContainer;
        }

        if (ref.subtitleEl) {
            setText(ref.subtitleEl, node.uptime);
            ref.subtitleEl.style.display = node.uptime ? "" : "none";
        }

        const nextRowIds = new Set(node.rows.map((r) => r.id));
        for (const [id, rowRef] of Array.from(ref.rowMap.entries())) {
            if (!nextRowIds.has(id)) {
                rowRef.el.remove();
                ref.rowMap.delete(id);
            }
        }

        node.rows.forEach((row, index) => {
            let rowRef = ref.rowMap.get(row.id);
            if (!rowRef) {
                rowRef = createRow();
                ref.rowMap.set(row.id, rowRef);
            }
            setText(rowRef.labelEl, row.label);
            setText(rowRef.valueEl, row.value);
            if (rowRef.valueEl.dataset.level !== row.level) {
                rowRef.valueEl.dataset.level = row.level;
            }
            const scale = "scaleX(" + (row.percent / 100).toFixed(3) + ")";
            if (rowRef.fillEl.style.transform !== scale) {
                rowRef.fillEl.style.transform = scale;
            }
            if (rowRef.fillEl.dataset.level !== row.level) {
                rowRef.fillEl.dataset.level = row.level;
            }
            setText(rowRef.detailEl, row.detail);

            const currentAtIndex = ref.rowsContainer.children[index];
            if (currentAtIndex !== rowRef.el) {
                ref.rowsContainer.insertBefore(rowRef.el, currentAtIndex || null);
            }
        });
    }

    function render(state) {
        if (state.kind !== "ready") {
            ensureEmpty(state.kind);
            return;
        }

        if (mode !== "ready" || !nodesContainer) {
            mode = "ready";
            emptyContainer = null;
            root.textContent = "";
            nodesContainer = document.createElement("div");
            root.appendChild(nodesContainer);
        }

        const nextNodeIds = new Set(state.nodes.map((n) => n.node_id));
        for (const [id, ref] of Array.from(groupMap.entries())) {
            if (!nextNodeIds.has(id)) {
                ref.section.remove();
                groupMap.delete(id);
            }
        }

        state.nodes.forEach((node, index) => {
            let ref = groupMap.get(node.node_id);
            if (!ref) {
                ref = createGroup(node);
                groupMap.set(node.node_id, ref);
            }
            updateGroup(ref, node);
            const currentAtIndex = nodesContainer.children[index];
            if (currentAtIndex !== ref.section) {
                nodesContainer.insertBefore(ref.section, currentAtIndex || null);
            }
        });
    }

    window.addEventListener("message", (event) => {
        const msg = event.data;
        if (msg && msg.type === "state") {
            render(msg.state);
        }
    });

    vscode.postMessage({ type: "ready" });
})();
</script>
</body>
</html>`
}

export class MetricsViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
    public static readonly VIEW_ID = "rexec.resources"

    private view: vscode.WebviewView | null = null
    private readonly view_disposables: vscode.Disposable[] = []
    private readonly subscription: vscode.Disposable

    public constructor(private readonly cluster: ClusterManager) {
        this.subscription = this.cluster.on_did_change((event) => {
            if (!event.scopes.has("nodes") && !event.scopes.has("health") && !event.scopes.has("metrics")) {
                return
            }
            this.post_state()
        })
    }

    public resolveWebviewView(webview_view: vscode.WebviewView): void {
        this.dispose_view_listeners()
        this.view = webview_view
        webview_view.webview.options = { enableScripts: true }

        const nonce = crypto.randomBytes(16).toString("hex")
        webview_view.webview.html = render_webview_html(nonce, webview_view.webview.cspSource)

        this.cluster.set_view_visible(MetricsViewProvider.VIEW_ID, webview_view.visible)

        this.view_disposables.push(
            webview_view.onDidChangeVisibility(() => {
                this.cluster.set_view_visible(MetricsViewProvider.VIEW_ID, webview_view.visible)
                if (webview_view.visible) {
                    this.post_state()
                }
            }),
            webview_view.webview.onDidReceiveMessage((msg: { type?: string }) => {
                if (msg?.type === "ready") {
                    this.post_state()
                } else if (msg?.type === "add_node") {
                    void vscode.commands.executeCommand("rexec.addNode")
                }
            }),
            webview_view.onDidDispose(() => {
                if (this.view === webview_view) {
                    this.view = null
                    this.cluster.set_view_visible(MetricsViewProvider.VIEW_ID, false)
                    this.dispose_view_listeners()
                }
            })
        )
    }

    private post_state(): void {
        if (!this.view || !this.view.visible) {
            return
        }
        void this.view.webview.postMessage({
            type: "state",
            state: build_state(this.cluster)
        })
    }

    private dispose_view_listeners(): void {
        for (const d of this.view_disposables.splice(0)) {
            d.dispose()
        }
    }

    public dispose(): void {
        this.subscription.dispose()
        this.dispose_view_listeners()
        this.cluster.set_view_visible(MetricsViewProvider.VIEW_ID, false)
        this.view = null
    }
}
