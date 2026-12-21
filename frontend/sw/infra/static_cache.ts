import { is_dev } from "@/infra/version"
import { CacheStorageMap } from "@/infra/storage/cache"
import { consola } from "consola"

export const ASSET_MANIFEST_PATH = "/asset-manifest.json"

const STATIC_RESOURCE_CACHE_NAME = "static-resource-cache"
const logger = consola.withTag("StaticCache")

export type StaticCachePredicate = (pathname: string) => boolean

export type StaticResourceCacheOptions = {
    cache_name?: string
    manifest_path?: string
    should_precache?: StaticCachePredicate
}

type AssetManifest = Record<string, string>

function parse_asset_manifest(text: string): AssetManifest | null {
    try {
        const parsed: unknown = JSON.parse(text)
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null

        const entries = Object.entries(parsed)
        if (entries.length === 0) return null

        const manifest: AssetManifest = {}
        for (const [key, value] of entries) {
            if (!key.startsWith("/") || typeof value !== "string" || value.length === 0) {
                return null
            }
            manifest[key] = value
        }

        return typeof manifest["/"] === "string" ? manifest : null
    } catch {
        return null
    }
}

function is_cacheable_response(pathname: string, response: Response): boolean {
    if (response.status !== 200) return false
    if (/\.(?:js|mjs|css)$/i.test(pathname)) {
        const content_type = response.headers.get("content-type")?.toLowerCase() ?? ""
        if (content_type.includes("text/html")) return false
    }
    return true
}

export class StaticResourceCache {
    private readonly cache: CacheStorageMap
    private readonly manifest_path: string
    private should_precache: StaticCachePredicate
    private update_promise: Promise<void> | null = null

    constructor(options: StaticResourceCacheOptions = {}) {
        this.cache = new CacheStorageMap(options.cache_name ?? STATIC_RESOURCE_CACHE_NAME)
        this.manifest_path = options.manifest_path ?? ASSET_MANIFEST_PATH
        this.should_precache = options.should_precache ?? (() => true)
    }

    public configure(options: { should_precache?: StaticCachePredicate }): void {
        this.should_precache = options.should_precache ?? (() => true)
    }

    public update(): Promise<void> {
        if (is_dev) return Promise.resolve()
        if (this.update_promise) return this.update_promise

        this.update_promise = this.update_content().finally(() => {
            this.update_promise = null
        })
        return this.update_promise
    }

    public handle_fetch = (event: FetchEvent): void => {
        if (is_dev) return

        const url = new URL(event.request.url)

        if (url.pathname === "/") {
            const root_url = new URL("/", location.origin)
            const response_promise = (async () => {
                const cached_root =
                    (await this.cache.get(root_url)) ?? (await this.cache.get(root_url, { ignoreSearch: true }))

                if (cached_root) {
                    event.waitUntil(
                        this.update().catch((error) => {
                            logger.warn("Background static cache update failed", error)
                        })
                    )
                    return cached_root
                }

                const response = await fetch(event.request, { cache: "no-store" })
                if (response.status === 200) {
                    await this.cache.set(root_url, response.clone())
                    event.waitUntil(
                        this.update().catch((error) => {
                            logger.warn("Initial static cache warm failed", error)
                        })
                    )
                }
                return response
            })()

            event.respondWith(response_promise)
            return
        }

        const fetch_and_cache = async () => {
            const cached = await this.cache.get(event.request)
            if (cached) {
                return cached
            }
            const response = await fetch(event.request, { cache: "no-store" })
            if (is_cacheable_response(url.pathname, response)) {
                await this.cache.set(event.request, response.clone())
            }
            return response
        }

        event.respondWith(fetch_and_cache())
    }

    private async update_content(): Promise<void> {
        const root_url = new URL("/", location.origin)
        const manifest_url = new URL(this.manifest_path, location.origin)

        const latest_manifest_response = await fetch(this.manifest_path, { cache: "no-store" })
        if (!latest_manifest_response.ok) {
            throw new Error(`Failed to fetch asset manifest: ${latest_manifest_response.status}`)
        }

        const latest_manifest_text = await latest_manifest_response.clone().text()
        const latest_manifest = parse_asset_manifest(latest_manifest_text)
        if (!latest_manifest) {
            throw new Error("Invalid asset manifest")
        }

        const [cached_manifest_response, keys] = await Promise.all([this.cache.get(manifest_url), this.cache.keys()])
        const cached_manifest_text = cached_manifest_response ? await cached_manifest_response.text() : null
        const cached_manifest = cached_manifest_text ? parse_asset_manifest(cached_manifest_text) : null

        const cached_paths = new Set(
            keys.map((key) => {
                const url = new URL(key.url)
                return url.pathname + url.search
            })
        )

        const needs_root_fetch = cached_manifest?.["/"] !== latest_manifest["/"] || !cached_paths.has("/")
        const assets_to_fetch = Object.entries(latest_manifest)
            .filter(([pathname, hash]) => {
                if (pathname === "/") return false
                if (!this.should_precache(pathname)) return false
                return cached_manifest?.[pathname] !== hash || !cached_paths.has(pathname)
            })
            .map(([pathname]) => pathname)

        if (!needs_root_fetch && assets_to_fetch.length === 0 && cached_manifest_text === latest_manifest_text) {
            return
        }

        // 1. Fetch and cache all changed/missing assets, and fetch root into memory in parallel
        const root_fetch_promise = needs_root_fetch
            ? fetch("/", { cache: "no-store" }).then((response) => {
                  if (response.status !== 200) {
                      throw new Error(`Failed to fetch root document: ${response.status}`)
                  }
                  return response
              })
            : Promise.resolve(null)

        const [latest_root_response] = await Promise.all([
            root_fetch_promise,
            ...assets_to_fetch.map(async (pathname) => {
                const response = await fetch(pathname, { cache: "no-store" })
                if (!is_cacheable_response(pathname, response)) {
                    throw new Error(`Invalid response for static asset ${pathname}: ${response.status}`)
                }
                await this.cache.set(new URL(pathname, location.origin), response)
                logger.info("Updated static asset", { pathname })
            })
        ])

        // 2. Atomically commit root and manifest only after all required assets are cached
        const commit_writes: Promise<unknown>[] = [this.cache.set(manifest_url, latest_manifest_response)]
        if (latest_root_response) {
            commit_writes.push(this.cache.set(root_url, latest_root_response))
        }
        await Promise.all(commit_writes)
        logger.info("Updated static asset manifest")

        // 3. Keep previous + latest manifest union so the currently running version stays intact
        if (!cached_manifest) return

        const keep_paths = new Set<string>([
            "/",
            this.manifest_path,
            ...Object.keys(cached_manifest),
            ...Object.keys(latest_manifest)
        ])

        await Promise.all(
            keys.map(async (key) => {
                const key_url = new URL(key.url)
                const relative_path = key_url.pathname + key_url.search
                if (keep_paths.has(relative_path)) return

                const deleted = await this.cache.delete(key)
                if (deleted) {
                    logger.info("Deleted legacy asset", { pathname: relative_path })
                }
            })
        )
    }
}

export const static_resource_cache = new StaticResourceCache()
