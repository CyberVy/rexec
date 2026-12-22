"use client"

import "./globals.css"
import { Terminal, Zap, Server } from "lucide-react"
import { useState } from "react"
import { ScreenSwitcher } from "@/components"
import { TerminalScreen } from "./terminal"
import { ExecScreen } from "./exec"
import { NodesScreen } from "./nodes"
import { LaunchAnimation } from "./LaunchAnimation"

type ActiveScreen = "terminal" | "exec" | "nodes"

export function App() {
    const [active_screen, set_active_screen] = useState<ActiveScreen>("terminal")
    const [show_launch_animation, set_show_launch_animation] = useState(true)

    return (
        <>
            <div {...(show_launch_animation ? { inert: true } : {})}>
                <ScreenSwitcher<ActiveScreen>
                    id="rexec_screen_switcher"
                    toolbar_layout="bottom-floating"
                    toolbar_hidden={show_launch_animation}
                    active_screen_id={active_screen}
                    on_screen_change={set_active_screen}
                    keep_alive_default={true}
                    screens={[
                        {
                            id: "terminal",
                            icon: <Terminal className="size-5" />,
                            native_icon: "terminal",
                            label: "Terminal",
                            swipe_enabled: true,
                            hide_toolbar: true,
                            content: <TerminalScreen />,
                            overscroll_enabled: false
                        },
                        {
                            id: "exec",
                            icon: <Zap className="size-5" />,
                            native_icon: "bolt.fill",
                            label: "Exec",
                            swipe_enabled: true,
                            content: <ExecScreen />,
                            overscroll_enabled: false
                        },
                        {
                            id: "nodes",
                            icon: <Server className="size-5" />,
                            native_icon: "server.rack",
                            label: "Nodes",
                            swipe_enabled: true,
                            content: <NodesScreen />
                        }
                    ]}
                />
            </div>
            {show_launch_animation && <LaunchAnimation on_finish={() => set_show_launch_animation(false)} />}
        </>
    )
}
