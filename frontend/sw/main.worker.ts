/// <reference lib="webworker" />

import { router } from "@/sw/infra/router"
import { ASSET_MANIFEST_PATH, static_resource_cache } from "@/sw/infra/static_cache"
import { SERVICE_WORKER_API_PATH, type ServiceWorkerApiRequestEnvelope } from "@/infra/service_worker"
import { is_dev } from "@/infra/version"
import { HUB_ROUTES } from "@core/protocol"

const sw = self as unknown as ServiceWorkerGlobalScope

// 1. Main-thread API requests use the same fetch event as resource requests.
router.intercept(
    (request, url) => url.origin === location.origin && url.pathname === SERVICE_WORKER_API_PATH,
    async (event) => {
        if (event.request.method !== "POST") {
            return new Response(
                JSON.stringify({
                    ok: false,
                    error: { code: "method_not_allowed", message: "Use POST for service worker API requests" }
                }),
                {
                    status: 405,
                    headers: {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "no-store"
                    }
                }
            )
        }

        try {
            const body = (await event.request.json()) as ServiceWorkerApiRequestEnvelope
            if (body?.type === "static_cache_update") {
                await static_resource_cache.update()
                return new Response(JSON.stringify({ ok: true, data: undefined }), {
                    headers: {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "no-store"
                    }
                })
            }
            return new Response(
                JSON.stringify({
                    ok: false,
                    error: { code: "unknown_operation", message: "Unknown service worker API operation" }
                }),
                {
                    status: 404,
                    headers: {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "no-store"
                    }
                }
            )
        } catch (error) {
            return new Response(
                JSON.stringify({
                    ok: false,
                    error: { code: "operation_failed", message: "Service worker API operation failed" }
                }),
                {
                    status: 500,
                    headers: {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "no-store"
                    }
                }
            )
        }
    },
    ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
)

// 2. Cross-origin images (bypass browser HTTP disk cache)
router.intercept(
    (request, url) => request.destination === "image" && url.origin !== location.origin,
    (event) => fetch(event.request, { cache: "no-store" })
)

// 3. Local Static Web Assets
const HUB_API_PREFIXES: readonly string[] = [...Object.values(HUB_ROUTES).map((route) => route.path), "/api"]

router.intercept((request, url) => {
    if (url.hostname !== location.hostname) return false
    if (url.href === location.href) return false
    if (url.pathname === ASSET_MANIFEST_PATH) return false

    // Bypass API requests carrying authorization headers or tokens
    if (request.headers.has("Authorization") || url.searchParams.has("token")) {
        return false
    }

    // Bypass dynamic Hub API paths
    if (HUB_API_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
        return false
    }

    return url.pathname.startsWith("/")
}, static_resource_cache.handle_fetch)

router.listen()

if (is_dev) {
    sw.addEventListener("install", () => sw.skipWaiting())
}
sw.addEventListener("activate", (event) => event.waitUntil(sw.clients.claim()))
