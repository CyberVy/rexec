import { useState, useEffect, useLayoutEffect, useRef } from "react"
import type { FC, ReactNode, Ref, RefObject } from "react"
import { useMergedRef } from "../hooks"
import { is_element_hidden } from "../utils"

export type KeepLoadedMargin = {
    top?: number
    bottom?: number
    left?: number
    right?: number
}

export type LazyContainerProps = {
    children: ReactNode
    // The placeholder element should have the same dimensions as the children to avoid layout shifts (CLS).
    placeholder?: ReactNode
    threshold?: number | number[]
    root_margin?: string
    // Accepts a DOM Element, a React Ref object, or null (defaults to browser viewport)
    root?: Element | RefObject<Element | null> | null
    keep_loaded_margin?: KeepLoadedMargin
    className?: string
    ref?: Ref<HTMLDivElement>
}

type SharedObserverCallback = (entry: IntersectionObserverEntry) => void

type SharedObserverBucket = {
    observer: IntersectionObserver
    listeners: Map<Element, SharedObserverCallback>
}

const DEFAULT_PLACEHOLDER = <div style={{ minHeight: "200px" }} />

const viewport_observer_buckets = new Map<string, SharedObserverBucket>()
const element_observer_buckets = new WeakMap<Element, Map<string, SharedObserverBucket>>()

function is_ref_object<T>(value: unknown): value is RefObject<T> {
    return Boolean(value && typeof value === "object" && "current" in value)
}

function get_root_buckets(root_element: Element | null): Map<string, SharedObserverBucket> {
    if (!root_element) return viewport_observer_buckets

    let buckets = element_observer_buckets.get(root_element)
    if (!buckets) {
        buckets = new Map()
        element_observer_buckets.set(root_element, buckets)
    }
    return buckets
}

function observe_lazy_element(
    element: Element,
    root_element: Element | null,
    root_margin: string,
    threshold_key: string,
    callback: SharedObserverCallback
): () => void {
    const buckets = get_root_buckets(root_element)
    const options_key = `${root_margin}\0${threshold_key}`
    let bucket = buckets.get(options_key)

    if (!bucket) {
        const listeners = new Map<Element, SharedObserverCallback>()
        const resolved_threshold = threshold_key.includes(",")
            ? threshold_key.split(",").map(Number)
            : Number(threshold_key)

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.length === 1) {
                    const entry = entries[0]
                    listeners.get(entry.target)?.(entry)
                    return
                }

                // If multiple entries arrive for the same target in one delivery, keep only the latest.
                const latest_entries = new Map<Element, IntersectionObserverEntry>()
                for (const entry of entries) {
                    latest_entries.set(entry.target, entry)
                }
                for (const [target, entry] of latest_entries) {
                    listeners.get(target)?.(entry)
                }
            },
            {
                root: root_element,
                rootMargin: root_margin,
                threshold: resolved_threshold
            }
        )

        bucket = { observer, listeners }
        buckets.set(options_key, bucket)
    }

    bucket.listeners.set(element, callback)
    bucket.observer.observe(element)

    return () => {
        bucket.observer.unobserve(element)
        bucket.listeners.delete(element)

        if (bucket.listeners.size === 0) {
            bucket.observer.disconnect()
            buckets.delete(options_key)
            if (root_element && buckets.size === 0) {
                element_observer_buckets.delete(root_element)
            }
        }
    }
}

function should_keep_element_loaded(
    rect: DOMRectReadOnly,
    root_element: Element | null,
    keep_loaded_margin?: KeepLoadedMargin
): boolean {
    if (!keep_loaded_margin) return false

    const { top, bottom, left, right } = keep_loaded_margin
    if (top === undefined && bottom === undefined && left === undefined && right === undefined) {
        return false
    }

    let element_absolute_top = 0
    let element_absolute_bottom = 0
    let element_absolute_left = 0
    let element_absolute_right = 0
    let scroll_content_height = 0
    let scroll_content_width = 0

    if (root_element) {
        const root_rect = root_element.getBoundingClientRect()
        element_absolute_top = rect.top - root_rect.top + root_element.scrollTop
        element_absolute_bottom = rect.bottom - root_rect.top + root_element.scrollTop
        element_absolute_left = rect.left - root_rect.left + root_element.scrollLeft
        element_absolute_right = rect.right - root_rect.left + root_element.scrollLeft
        scroll_content_height = root_element.scrollHeight
        scroll_content_width = root_element.scrollWidth
    } else {
        element_absolute_top = rect.top + window.scrollY
        element_absolute_bottom = rect.bottom + window.scrollY
        element_absolute_left = rect.left + window.scrollX
        element_absolute_right = rect.right + window.scrollX
        scroll_content_height = document.documentElement.scrollHeight
        scroll_content_width = document.documentElement.scrollWidth
    }

    const distance_from_top = element_absolute_top
    const distance_from_bottom = scroll_content_height - element_absolute_bottom
    const distance_from_left = element_absolute_left
    const distance_from_right = scroll_content_width - element_absolute_right

    if (top !== undefined && distance_from_top <= top) return true
    if (bottom !== undefined && distance_from_bottom <= bottom) return true
    if (left !== undefined && distance_from_left <= left) return true
    if (right !== undefined && distance_from_right <= right) return true

    return false
}

const LazyContainer: FC<LazyContainerProps> = ({
    children,
    placeholder = DEFAULT_PLACEHOLDER,
    threshold = 0,
    root_margin = "200px",
    root = null,
    keep_loaded_margin,
    className,
    ref
}) => {
    const threshold_key = Array.isArray(threshold) ? threshold.join(",") : String(threshold)

    const [is_visible, set_is_visible] = useState<boolean>(false)
    const has_loaded_ref = useRef<boolean>(false)
    const keep_loaded_margin_ref = useRef<KeepLoadedMargin | undefined>(keep_loaded_margin)

    const element_ref = useRef<HTMLDivElement>(null)
    const set_element_ref = useMergedRef(element_ref, ref)

    useLayoutEffect(() => {
        keep_loaded_margin_ref.current = keep_loaded_margin
    }, [keep_loaded_margin])

    useEffect(() => {
        const current_ref = element_ref.current
        if (!current_ref) return

        const is_ref_root = is_ref_object<Element | null>(root)
        const root_element = is_ref_root ? root.current : (root ?? null)
        // A RefObject with `.current === null` means the intended scroll container is unmounted;
        // skip observing instead of silently falling back to the window viewport.
        if (is_ref_root && !root_element) return

        return observe_lazy_element(current_ref, root_element, root_margin, threshold_key, (entry) => {
            if (entry.isIntersecting) {
                set_is_visible(true)
                has_loaded_ref.current = true
                return
            }

            if (!has_loaded_ref.current || !element_ref.current) return

            const rect = entry.boundingClientRect
            // If the element (or its parent) has display: none, its bounding box collapses to 0x0;
            // only fall back to getClientRects() in that case to avoid synchronous reflows on scroll-out.
            if (rect.width === 0 && rect.height === 0 && is_element_hidden(element_ref.current)) {
                return
            }

            if (should_keep_element_loaded(rect, root_element, keep_loaded_margin_ref.current)) {
                return
            }

            set_is_visible(false)
        })
    }, [threshold_key, root_margin, root])

    return (
        <div ref={set_element_ref} className={className} data-lazy-state={is_visible ? "content" : "placeholder"}>
            {is_visible ? children : placeholder}
        </div>
    )
}

export { LazyContainer }
