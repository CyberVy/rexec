"use client"

import "./globals.css"
import { Terminal, Zap, Server } from "lucide-react"
import { useState } from "react"
import { ScreenSwitcher, Toast, screen_switcher_controller } from "@/components"
import { useController } from "@/components/hooks"
import { describe_command } from "@/core/format"
import { exec_controller } from "@/core/controllers/exec_controller"
import { session_controller, type TaskNotification } from "@/core/controllers/session_controller"
import { TerminalScreen } from "./terminal"
import { ExecScreen, TaskLogSheet, TasksSheet } from "./exec"
import { NodesScreen } from "./nodes"
import { LaunchAnimation } from "./LaunchAnimation"

type ActiveScreen = "terminal" | "exec" | "nodes"

function format_task_notification(notification: TaskNotification): string {
    const label = describe_command(notification.task.cmd, 42)
    if (notification.exit_code === 0) {
        return `[${notification.agent_name}] Finished: ${label}`
    }
    if (notification.exit_code !== null) {
        return `[${notification.agent_name}] Failed (${notification.exit_code}): ${label}`
    }
    const suffix = notification.signal ? ` (${notification.signal})` : ""
    return `[${notification.agent_name}] Stopped${suffix}: ${label}`
}

export function App() {
    const [active_screen, set_active_screen] = useState<ActiveScreen>("terminal")
    const [show_launch_animation, set_show_launch_animation] = useState(true)
    const notification = useController(session_controller, {
        events: ["change"],
        selector: (state) => state.notification
    })

    const handle_open_notification_logs = () => {
        if (!notification) return
        screen_switcher_controller.hide_toolbar()
        void exec_controller.open_task_logs(notification.agent_id, notification.task)
        session_controller.dismiss_notification()
    }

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

            <TasksSheet />
            <TaskLogSheet />

            <Toast
                open={Boolean(notification) && !show_launch_animation}
                on_close={() => session_controller.dismiss_notification()}
                position="top"
                duration_ms={5000}
                message={notification ? format_task_notification(notification) : ""}
                action={
                    notification
                        ? {
                              label: "Logs",
                              on_click: handle_open_notification_logs
                          }
                        : undefined
                }
                className="font-mono"
            />

            {show_launch_animation && <LaunchAnimation on_finish={() => set_show_launch_animation(false)} />}
        </>
    )
}
