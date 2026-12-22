"use client"

import "./globals.css"
import { Terminal, Zap, Server } from "lucide-react"
import { useState } from "react"
import { ViewSwitcher } from "@/components"
import { TerminalView } from "./views/TerminalView"
import { ExecView } from "./views/ExecView"
import { NodesView } from "./views/NodesView"
import { LaunchAnimation } from "./LaunchAnimation"

type ActiveView = "terminal" | "exec" | "nodes"

export function App() {
    const [active_view, set_active_view] = useState<ActiveView>("terminal")
    const [show_launch_animation, set_show_launch_animation] = useState(true)

    return (
        <>
            <div {...(show_launch_animation ? { inert: true } : {})}>
                <ViewSwitcher<ActiveView>
                    id="rexec_view_switcher"
                    toolbar_layout="bottom-floating"
                    toolbar_hidden={show_launch_animation}
                    active_view_id={active_view}
                    on_view_change={set_active_view}
                    keep_alive_default={true}
                    views={[
                        {
                            id: "terminal",
                            icon: <Terminal className="size-5" />,
                            native_icon: "terminal",
                            label: "Terminal",
                            swipe_enabled: true,
                            hide_toolbar: true,
                            content: <TerminalView />,
                            overscroll_enabled: false
                        },
                        {
                            id: "exec",
                            icon: <Zap className="size-5" />,
                            native_icon: "bolt.fill",
                            label: "Exec",
                            swipe_enabled: true,
                            content: <ExecView />,
                            overscroll_enabled: false
                        },
                        {
                            id: "nodes",
                            icon: <Server className="size-5" />,
                            native_icon: "server.rack",
                            label: "Nodes",
                            swipe_enabled: true,
                            content: <NodesView />
                        }
                    ]}
                />
            </div>
            {show_launch_animation && <LaunchAnimation on_finish={() => set_show_launch_animation(false)} />}
        </>
    )
}
