import * as vscode from "vscode"

/**
 * Runs a callback on an interval, but only while a view is visible and the window is focused.
 * The callback fires immediately when polling (re)starts.
 */
export class ViewPoller implements vscode.Disposable {
    private timer: NodeJS.Timeout | null = null
    private visible = false
    private focused = vscode.window.state.focused
    private readonly subscription: vscode.Disposable

    public constructor(
        private readonly interval_ms: number,
        private readonly tick: () => void
    ) {
        this.subscription = vscode.window.onDidChangeWindowState((state) => {
            this.focused = state.focused
            this.sync()
        })
    }

    public set_visible(visible: boolean): void {
        this.visible = visible
        this.sync()
    }

    public is_running(): boolean {
        return this.timer !== null
    }

    private sync(): void {
        const should_run = this.visible && this.focused
        if (should_run && !this.timer) {
            this.tick()
            this.timer = setInterval(this.tick, this.interval_ms)
        } else if (!should_run && this.timer) {
            clearInterval(this.timer)
            this.timer = null
        }
    }

    public dispose(): void {
        if (this.timer) {
            clearInterval(this.timer)
            this.timer = null
        }
        this.subscription.dispose()
    }
}
