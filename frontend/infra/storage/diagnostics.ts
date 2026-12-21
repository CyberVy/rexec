import { open_existing_indexed_db } from "./db"

export type StorageQuotaDiagnostics = {
    supported: boolean
    usage: number | null
    quota: number | null
    persisted: boolean | null
    usage_details: Record<string, number> | null
}

export type CacheStorageItemDiagnostics = {
    name: string
    entries: number
}

export type CacheStorageDiagnostics = {
    supported: boolean
    items: CacheStorageItemDiagnostics[]
}

export type IndexedDbStoreDiagnostics = {
    name: string
    count: number | null
}

export type IndexedDbDatabaseDiagnostics = {
    name: string
    version: number | null
    stores: IndexedDbStoreDiagnostics[]
}

export type IndexedDbDiagnostics = {
    supported: boolean
    databases: IndexedDbDatabaseDiagnostics[]
}

export type StorageDiagnostics = {
    quota: StorageQuotaDiagnostics
    caches: CacheStorageDiagnostics
    indexeddb: IndexedDbDiagnostics
}

type StorageEstimateWithDetails = StorageEstimate & {
    usageDetails?: Record<string, number>
}

const IDB_INSPECT_TIMEOUT_MS = 2000

async function inspect_quota(): Promise<StorageQuotaDiagnostics> {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
        return {
            supported: false,
            usage: null,
            quota: null,
            persisted: null,
            usage_details: null
        }
    }

    const [estimate_result, persisted_result] = await Promise.allSettled([
        navigator.storage.estimate() as Promise<StorageEstimateWithDetails>,
        navigator.storage.persisted ? navigator.storage.persisted() : Promise.resolve(null)
    ])

    const estimate = estimate_result.status === "fulfilled" ? estimate_result.value : null
    const persisted = persisted_result.status === "fulfilled" ? persisted_result.value : null

    let usage_details: Record<string, number> | null = null
    if (estimate?.usageDetails && typeof estimate.usageDetails === "object") {
        const filtered_entries = Object.entries(estimate.usageDetails).filter(
            ([, bytes]) => typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0
        )
        if (filtered_entries.length > 0) {
            usage_details = Object.fromEntries(filtered_entries)
        }
    }

    return {
        supported: estimate !== null,
        usage: typeof estimate?.usage === "number" ? estimate.usage : null,
        quota: typeof estimate?.quota === "number" ? estimate.quota : null,
        persisted,
        usage_details
    }
}

async function inspect_caches(): Promise<CacheStorageDiagnostics> {
    if (typeof caches === "undefined" || typeof caches.keys !== "function") {
        return { supported: false, items: [] }
    }

    try {
        const names = await caches.keys()
        const items = await Promise.all(
            names.map(async (name): Promise<CacheStorageItemDiagnostics> => {
                try {
                    const cache = await caches.open(name)
                    const requests = await cache.keys()
                    return { name, entries: requests.length }
                } catch {
                    return { name, entries: 0 }
                }
            })
        )
        items.sort((a, b) => a.name.localeCompare(b.name))
        return { supported: true, items }
    } catch {
        return { supported: false, items: [] }
    }
}

async function inspect_single_idb(
    name: string,
    fallback_version: number | null
): Promise<IndexedDbDatabaseDiagnostics | null> {
    if (fallback_version === 0) {
        return { name, version: 0, stores: [] }
    }

    let timed_out = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const open_promise = open_existing_indexed_db(name)
        .then((db) => {
            if (timed_out && db) {
                db.close()
                return null
            }
            return db
        })
        .catch(() => undefined)

    const timeout_promise = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
            timed_out = true
            resolve(undefined)
        }, IDB_INSPECT_TIMEOUT_MS)
    })

    const db = await Promise.race([open_promise, timeout_promise])
    clearTimeout(timer)

    if (db === null) return null
    if (!db) return { name, version: fallback_version, stores: [] }

    try {
        const store_names = Array.from(db.objectStoreNames).sort((a, b) => a.localeCompare(b))
        const db_version = db.version

        if (store_names.length === 0) {
            return { name, version: db_version, stores: [] }
        }

        const stores = await new Promise<IndexedDbStoreDiagnostics[]>((resolve) => {
            const tx_timer = setTimeout(() => {
                resolve(store_names.map((store_name) => ({ name: store_name, count: null })))
            }, IDB_INSPECT_TIMEOUT_MS)

            const done = (result: IndexedDbStoreDiagnostics[]) => {
                clearTimeout(tx_timer)
                resolve(result)
            }

            try {
                const transaction = db.transaction(store_names, "readonly")
                const counts = new Map<string, number | null>()

                for (const store_name of store_names) {
                    counts.set(store_name, null)
                    const count_request = transaction.objectStore(store_name).count()
                    count_request.onsuccess = () => {
                        counts.set(store_name, count_request.result)
                    }
                }

                const build_stores = (): IndexedDbStoreDiagnostics[] =>
                    store_names.map((store_name) => ({
                        name: store_name,
                        count: counts.get(store_name) as number | null
                    }))

                transaction.oncomplete = () => done(build_stores())
                transaction.onerror = () => done(build_stores())
                transaction.onabort = () => done(build_stores())
            } catch {
                done(store_names.map((store_name) => ({ name: store_name, count: null })))
            }
        })

        return { name, version: db_version, stores }
    } finally {
        try {
            db.close()
        } catch {}
    }
}

async function inspect_indexeddb(): Promise<IndexedDbDiagnostics> {
    if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
        return { supported: false, databases: [] }
    }

    try {
        const db_list = await indexedDB.databases()
        const valid_dbs = db_list.filter((entry): entry is IDBDatabaseInfo & { name: string } => Boolean(entry.name))
        const inspected = await Promise.all(
            valid_dbs.map((entry) => inspect_single_idb(entry.name, entry.version ?? null))
        )
        const databases = inspected.filter((entry): entry is IndexedDbDatabaseDiagnostics => entry !== null)
        databases.sort((a, b) => a.name.localeCompare(b.name))
        return { supported: true, databases }
    } catch {
        return { supported: false, databases: [] }
    }
}

export async function inspect_storage_diagnostics(): Promise<StorageDiagnostics> {
    const [quota, caches_info, indexeddb_info] = await Promise.all([
        inspect_quota(),
        inspect_caches(),
        inspect_indexeddb()
    ])

    return {
        quota,
        caches: caches_info,
        indexeddb: indexeddb_info
    }
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const

export function format_bytes(bytes: number | null | undefined): string {
    if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "-"
    if (bytes === 0) return "0 B"
    let value = bytes
    let unit_index = 0
    while (value >= 1024 && unit_index < BYTE_UNITS.length - 1) {
        value /= 1024
        unit_index += 1
    }
    const decimals = unit_index === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
    return `${value.toFixed(decimals)} ${BYTE_UNITS[unit_index]}`
}
