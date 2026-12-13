"use client"

import { useState } from "react"
import { ChevronRight } from "lucide-react"
import { join_classes } from "../utils"

import type { CSSProperties, ReactNode, Ref } from "react"

export type TreeNode = {
    key: string
    label: ReactNode
    children?: TreeNode[]
}

export type TreeviewProps = {
    nodes: TreeNode[]
    expanded?: string[]
    default_expanded?: string[]
    selected_key?: string
    on_change?: (expanded: string[]) => void
    on_select?: (key: string) => void
    className?: string
    ref?: Ref<HTMLDivElement>
}

type TreeLevelProps = {
    nodes: TreeNode[]
    depth: number
    is_root: boolean
    open_keys: readonly string[]
    selected_key?: string
    on_activate: (node: TreeNode) => void
}

function TreeLevel({ nodes, depth, is_root, open_keys, selected_key, on_activate }: TreeLevelProps) {
    return (
        <ul role={is_root ? "tree" : "group"} className="flex min-w-0 flex-col">
            {nodes.map((node) => {
                const child_nodes = node.children
                const has_children = child_nodes != null && child_nodes.length > 0
                const is_expanded = has_children && open_keys.includes(node.key)
                const is_selected = selected_key != null && selected_key !== "" && selected_key === node.key
                const row_style: CSSProperties = { paddingLeft: 8 + depth * 16 }
                return (
                    <li key={node.key} className="min-w-0">
                        <button
                            type="button"
                            role="treeitem"
                            aria-expanded={has_children ? is_expanded : undefined}
                            aria-selected={is_selected}
                            aria-level={depth + 1}
                            onClick={() => on_activate(node)}
                            style={row_style}
                            className={join_classes(
                                "flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-sm text-ui-label",
                                "transition-colors focus-visible:shadow-[0_0_0_3px_var(--ui-focus-ring)]",
                                is_selected ? "bg-ui-fill-subtle font-medium" : "hover:bg-ui-fill-hover"
                            )}
                        >
                            <span
                                aria-hidden="true"
                                className="inline-flex size-4 shrink-0 items-center justify-center text-ui-label-secondary"
                            >
                                {has_children && (
                                    <ChevronRight
                                        size={14}
                                        className={join_classes(
                                            "transition-transform duration-200",
                                            is_expanded && "rotate-90"
                                        )}
                                    />
                                )}
                            </span>
                            <span className="min-w-0 truncate">{node.label}</span>
                        </button>
                        {has_children && is_expanded && (
                            <TreeLevel
                                nodes={child_nodes}
                                depth={depth + 1}
                                is_root={false}
                                open_keys={open_keys}
                                selected_key={selected_key}
                                on_activate={on_activate}
                            />
                        )}
                    </li>
                )
            })}
        </ul>
    )
}

/** Nested disclosure. Branches expand; leaves select. Passing expanded makes that state controlled. */
function Treeview({
    nodes,
    expanded,
    default_expanded,
    selected_key,
    on_change,
    on_select,
    className,
    ref
}: TreeviewProps) {
    const expand_controlled = expanded !== undefined
    const select_controlled = selected_key !== undefined
    const [internal_expanded, set_internal_expanded] = useState(default_expanded ?? [])
    const [internal_selected, set_internal_selected] = useState<string | undefined>(undefined)
    const open_keys = expand_controlled ? expanded : internal_expanded
    const active_key = select_controlled ? selected_key : internal_selected

    const activate_node = (node: TreeNode) => {
        const has_children = node.children != null && node.children.length > 0
        if (has_children) {
            const next = open_keys.includes(node.key)
                ? open_keys.filter((key) => key !== node.key)
                : [...open_keys, node.key]
            if (!expand_controlled) set_internal_expanded(next)
            on_change?.(next)
            return
        }
        if (!select_controlled) set_internal_selected(node.key)
        on_select?.(node.key)
    }

    return (
        <div ref={ref} className={join_classes("w-full min-w-0", className)}>
            <TreeLevel
                nodes={nodes}
                depth={0}
                is_root
                open_keys={open_keys}
                selected_key={active_key}
                on_activate={activate_node}
            />
        </div>
    )
}

export { Treeview }
