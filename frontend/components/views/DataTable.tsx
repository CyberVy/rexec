"use client"

import { join_classes } from "../utils"
import { EmptyState } from "./EmptyState"

import type { KeyboardEvent, ReactNode, Ref } from "react"

export type DataTableColumn<T extends { id: string }> = {
    key: string
    title: ReactNode
    render?: (row: T) => ReactNode
}

export type DataTableProps<T extends { id: string }> = {
    columns: DataTableColumn<T>[]
    rows: T[]
    empty?: ReactNode
    on_row_click?: (row: T) => void
    className?: string
    ref?: Ref<HTMLDivElement>
}

function read_cell<T extends { id: string }>(row: T, column: DataTableColumn<T>): ReactNode {
    if (column.render) return column.render(row)
    const value = (row as Record<string, unknown>)[column.key]
    if (typeof value === "string" || typeof value === "number") return value
    return null
}

function activate_row<T extends { id: string }>(
    event: KeyboardEvent<HTMLTableRowElement>,
    row: T,
    on_row_click: (row: T) => void
) {
    if (event.key !== "Enter" && event.key !== " ") return
    event.preventDefault()
    on_row_click(row)
}

/** Read-only columns and rows. The table scrolls sideways when it is wider than the container. */
function DataTable<T extends { id: string }>({
    columns,
    rows,
    empty,
    on_row_click,
    className,
    ref
}: DataTableProps<T>) {
    return (
        <div
            ref={ref}
            className={join_classes(
                "w-full min-w-0 overflow-hidden rounded-2xl border border-ui-border bg-background",
                className
            )}
        >
            <div className="overflow-x-auto">
                <table className="w-max min-w-full border-collapse text-left">
                    <thead>
                        <tr className="border-b border-ui-separator">
                            {columns.map((column) => (
                                <th
                                    key={column.key}
                                    scope="col"
                                    className="px-3 py-2.5 text-xs font-semibold whitespace-nowrap text-ui-label-secondary"
                                >
                                    {column.title}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    {rows.length > 0 && (
                        <tbody>
                            {rows.map((row) => (
                                <tr
                                    key={row.id}
                                    tabIndex={on_row_click ? 0 : undefined}
                                    onClick={on_row_click ? () => on_row_click(row) : undefined}
                                    onKeyDown={
                                        on_row_click ? (event) => activate_row(event, row, on_row_click) : undefined
                                    }
                                    className={join_classes(
                                        "border-b border-ui-separator last:border-b-0",
                                        on_row_click &&
                                            "cursor-pointer hover:bg-ui-fill-hover focus-visible:shadow-[inset_0_0_0_2px_var(--ui-focus-ring)] focus-visible:outline-none"
                                    )}
                                >
                                    {columns.map((column) => (
                                        <td
                                            key={column.key}
                                            className="px-3 py-2.5 text-sm whitespace-nowrap text-ui-label"
                                        >
                                            {read_cell(row, column)}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    )}
                </table>
            </div>
            {rows.length === 0 && (empty ?? <EmptyState title="No rows" />)}
        </div>
    )
}

export { DataTable }
