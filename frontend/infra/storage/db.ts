type DbPoolEntry = {
    db: IDBDatabase | null
    pending: Promise<IDBDatabase | null> | null
    pending_stores: Map<string, number>
}

const db_pool = new Map<string, DbPoolEntry>()
const MAX_UPGRADE_ATTEMPTS = 4

function get_pool_entry(db_name: string): DbPoolEntry {
    let entry = db_pool.get(db_name)
    if (!entry) {
        entry = { db: null, pending: null, pending_stores: new Map() }
        db_pool.set(db_name, entry)
    }
    return entry
}

function cleanup_pool_entry(db_name: string, entry: DbPoolEntry): void {
    if (entry.db === null && entry.pending === null && entry.pending_stores.size === 0) {
        if (db_pool.get(db_name) === entry) {
            db_pool.delete(db_name)
        }
    }
}

function attach_db_lifecycle(db_name: string, entry: DbPoolEntry, db: IDBDatabase): void {
    const evict = () => {
        if (entry.db === db) {
            entry.db = null
            cleanup_pool_entry(db_name, entry)
        }
    }
    db.onversionchange = () => {
        evict()
        db.close()
    }
    db.onclose = evict
}

function open_indexed_db(
    db_name: string,
    version: number | undefined,
    on_upgrade: (db: IDBDatabase) => void
): Promise<IDBDatabase> {
    return new Promise<IDBDatabase>((resolve, reject) => {
        const request = version === undefined ? indexedDB.open(db_name) : indexedDB.open(db_name, version)
        request.onupgradeneeded = () => {
            on_upgrade(request.result)
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error(`Failed to open IndexedDB "${db_name}"`))
    })
}

function create_missing_stores(db: IDBDatabase, store_names: Iterable<string>): void {
    for (const store_name of store_names) {
        if (!db.objectStoreNames.contains(store_name)) {
            db.createObjectStore(store_name)
        }
    }
}

async function open_existing_pooled_db(db_name: string): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") return null

    const entry = get_pool_entry(db_name)
    if (entry.db) return entry.db
    if (entry.pending) {
        await entry.pending.catch(() => null)
        return entry.db
    }

    const task = (async (): Promise<IDBDatabase | null> => {
        const db = await open_existing_indexed_db(db_name)
        if (!db) return null
        attach_db_lifecycle(db_name, entry, db)
        entry.db = db
        return db
    })()

    entry.pending = task
    try {
        return await task
    } finally {
        if (entry.pending === task) {
            entry.pending = null
        }
        cleanup_pool_entry(db_name, entry)
    }
}

async function perform_open_or_upgrade(db_name: string, entry: DbPoolEntry): Promise<IDBDatabase> {
    for (let attempt = 0; attempt < MAX_UPGRADE_ATTEMPTS; attempt++) {
        let db = entry.db
        if (!db) {
            db = await open_indexed_db(db_name, undefined, (upgrading_db) => {
                create_missing_stores(upgrading_db, entry.pending_stores.keys())
            })
        }

        let has_missing = false
        for (const store_name of entry.pending_stores.keys()) {
            if (!db.objectStoreNames.contains(store_name)) {
                has_missing = true
                break
            }
        }

        if (!has_missing) {
            attach_db_lifecycle(db_name, entry, db)
            entry.db = db
            return db
        }

        const next_version = db.version + 1
        if (entry.db === db) {
            entry.db = null
        }
        db.onversionchange = null
        db.onclose = null
        db.close()

        try {
            const upgraded_db = await open_indexed_db(db_name, next_version, (upgrading_db) => {
                create_missing_stores(upgrading_db, entry.pending_stores.keys())
            })
            attach_db_lifecycle(db_name, entry, upgraded_db)
            entry.db = upgraded_db
            return upgraded_db
        } catch (error) {
            if (error instanceof DOMException && error.name === "VersionError" && attempt < MAX_UPGRADE_ATTEMPTS - 1) {
                continue
            }
            throw error
        }
    }

    throw new Error(`Failed to upgrade IndexedDB "${db_name}" after ${MAX_UPGRADE_ATTEMPTS} attempts`)
}

async function ensure_pooled_store(db_name: string, store_name: string): Promise<IDBDatabase> {
    if (typeof indexedDB === "undefined") {
        throw new Error(`IndexedDB is not available in this environment (db: "${db_name}", store: "${store_name}")`)
    }

    const entry = get_pool_entry(db_name)
    if (entry.db?.objectStoreNames.contains(store_name)) {
        return entry.db
    }

    entry.pending_stores.set(store_name, (entry.pending_stores.get(store_name) ?? 0) + 1)
    try {
        while (true) {
            if (entry.db?.objectStoreNames.contains(store_name)) {
                return entry.db
            }

            if (entry.pending) {
                await entry.pending.catch(() => null)
                continue
            }

            const task = perform_open_or_upgrade(db_name, entry)
            entry.pending = task
            try {
                const db = await task
                if (db.objectStoreNames.contains(store_name)) {
                    return db
                }
            } finally {
                if (entry.pending === task) {
                    entry.pending = null
                }
            }
        }
    } finally {
        const remaining = (entry.pending_stores.get(store_name) ?? 1) - 1
        if (remaining <= 0) {
            entry.pending_stores.delete(store_name)
        } else {
            entry.pending_stores.set(store_name, remaining)
        }
        cleanup_pool_entry(db_name, entry)
    }
}

function evict_pooled_db(db_name: string, db: IDBDatabase): void {
    const entry = db_pool.get(db_name)
    if (!entry || entry.db !== db) return

    entry.db = null
    db.onversionchange = null
    db.onclose = null
    try {
        db.close()
    } catch {}
    cleanup_pool_entry(db_name, entry)
}

async function close_pooled_db(db_name: string): Promise<void> {
    const entry = db_pool.get(db_name)
    if (!entry) return

    if (entry.pending) {
        await entry.pending.catch(() => null)
    }

    const db = entry.db
    if (db) {
        entry.db = null
        db.onversionchange = null
        db.onclose = null
        db.close()
    }
    cleanup_pool_entry(db_name, entry)
}

function run_idb_transaction<R>(
    db: IDBDatabase,
    store_name: string,
    mode: IDBTransactionMode,
    executor: (store: IDBObjectStore, transaction: IDBTransaction) => IDBRequest<R> | R
): Promise<R> {
    return new Promise<R>((resolve, reject) => {
        const transaction = db.transaction(store_name, mode)
        const store = transaction.objectStore(store_name)
        let result: IDBRequest<R> | R
        try {
            result = executor(store, transaction)
        } catch (error) {
            try {
                transaction.abort()
            } catch {}
            reject(error)
            return
        }

        const is_request = result instanceof IDBRequest
        transaction.oncomplete = () => resolve(is_request ? (result as IDBRequest<R>).result : (result as R))
        transaction.onerror = () => reject(transaction.error ?? (is_request ? (result as IDBRequest<R>).error : null))
        transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"))
    })
}

/**
 * Opens an existing IndexedDB database without creating one when absent.
 * Checks `indexedDB.databases()` first so WebKit does not leave empty database shells
 * behind from aborted `onupgradeneeded` transactions.
 */
export async function open_existing_indexed_db(db_name: string): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") return null

    if (typeof indexedDB.databases === "function") {
        const databases = await indexedDB.databases()
        const matched = databases.find((info) => info.name === db_name)
        if (!matched || matched.version === 0) return null
    }

    return await new Promise<IDBDatabase | null>((resolve, reject) => {
        let aborted_missing = false
        const request = indexedDB.open(db_name)
        request.onupgradeneeded = (event) => {
            if (event.oldVersion === 0) {
                aborted_missing = true
                request.transaction?.abort()
            }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => {
            if (aborted_missing || request.error?.name === "AbortError") {
                resolve(null)
                return
            }
            reject(request.error ?? new Error(`Failed to open IndexedDB "${db_name}"`))
        }
    })
}

/** Closes any pooled connection for `db_name` and deletes the entire IndexedDB database. */
export async function delete_indexed_db(db_name: string): Promise<void> {
    if (typeof indexedDB === "undefined") return
    await close_pooled_db(db_name)
    await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(db_name)
        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error ?? new Error(`Failed to delete IndexedDB "${db_name}"`))
    })
}

/**
 * Native IndexedDB-backed asynchronous key-value store.
 *
 * Read and delete operations never create missing databases or object stores; writes create or
 * upgrade them lazily while preserving arbitrary existing database versions.
 *
 * Note: Avoid storing large collections of Blobs in a single shared DB on WebKit — deleting Blob
 * records triggers unindexed full-table scans on `BlobRecords`/`BlobFiles` per record (`O(N * M)`),
 * stalling the DB. Use `IsolatedIndexedDb` to isolate large Blob datasets into dedicated databases.
 */
export class IndexedDbMap<V> {
    constructor(
        private readonly store_name = "keyval",
        private readonly db_name = "localforage"
    ) {}

    private async run_existing<R>(
        mode: IDBTransactionMode,
        fallback: R,
        executor: (store: IDBObjectStore, transaction: IDBTransaction) => IDBRequest<R> | R
    ): Promise<R> {
        let last_db: IDBDatabase | null = null
        const attempt = async (): Promise<R> => {
            const db = await open_existing_pooled_db(this.db_name)
            last_db = db
            if (!db || !db.objectStoreNames.contains(this.store_name)) return fallback
            return await run_idb_transaction(db, this.store_name, mode, executor)
        }

        try {
            return await attempt()
        } catch (error) {
            if (error instanceof DOMException && error.name === "InvalidStateError") {
                if (last_db) evict_pooled_db(this.db_name, last_db)
                return await attempt()
            }
            throw error
        }
    }

    private async run_created<R>(
        mode: IDBTransactionMode,
        executor: (store: IDBObjectStore, transaction: IDBTransaction) => IDBRequest<R> | R
    ): Promise<R> {
        let last_db: IDBDatabase | null = null
        const attempt = async (): Promise<R> => {
            const db = await ensure_pooled_store(this.db_name, this.store_name)
            last_db = db
            return await run_idb_transaction(db, this.store_name, mode, executor)
        }

        try {
            return await attempt()
        } catch (error) {
            if (error instanceof DOMException && error.name === "InvalidStateError") {
                if (last_db) evict_pooled_db(this.db_name, last_db)
                return await attempt()
            }
            throw error
        }
    }

    /** Runs a native IndexedDB transaction against the underlying objectStore, creating it if absent. */
    public async transaction<R>(
        mode: IDBTransactionMode,
        executor: (store: IDBObjectStore, transaction: IDBTransaction) => IDBRequest<R> | R
    ): Promise<R> {
        return await this.run_created(mode, executor)
    }

    public async get(key: string): Promise<V | undefined> {
        return await this.run_existing<V | undefined>("readonly", undefined, (store) => store.get(key))
    }

    public async set(key: string, value: V): Promise<void> {
        await this.run_created("readwrite", (store) => store.put(value, key))
    }

    public async has(key: string): Promise<boolean> {
        const count = await this.run_existing<number>("readonly", 0, (store) => store.count(key))
        return count > 0
    }

    public async delete(key: string): Promise<boolean> {
        let existed = false
        await this.run_existing<void>("readwrite", undefined, (store) => {
            existed = false
            const count_request = store.count(key)
            count_request.onsuccess = () => {
                existed = count_request.result > 0
            }
            store.delete(key)
        })
        return existed
    }

    public async clear(): Promise<void> {
        await this.run_existing<void>("readwrite", undefined, (store) => {
            store.clear()
        })
    }

    public async size(): Promise<number> {
        return await this.run_existing<number>("readonly", 0, (store) => store.count())
    }

    public async keys(): Promise<string[]> {
        const raw_keys = await this.run_existing<IDBValidKey[]>("readonly", [], (store) => store.getAllKeys())
        const result: string[] = []
        for (const key of raw_keys) {
            if (typeof key === "string") result.push(key)
        }
        return result
    }

    public async values(): Promise<V[]> {
        return await this.run_existing<V[]>("readonly", [], (store) => store.getAll())
    }

    public async entries(): Promise<[string, V][]> {
        let keys_request: IDBRequest<IDBValidKey[]> | null = null
        let values_request: IDBRequest<V[]> | null = null

        await this.run_existing<void>("readonly", undefined, (store) => {
            keys_request = store.getAllKeys()
            values_request = store.getAll()
        })

        if (!keys_request || !values_request) return []
        const raw_keys = (keys_request as IDBRequest<IDBValidKey[]>).result
        const raw_values = (values_request as IDBRequest<V[]>).result
        const result: [string, V][] = []
        for (let i = 0; i < raw_keys.length; i++) {
            const key = raw_keys[i]
            if (typeof key === "string") {
                result.push([key, raw_values[i]])
            }
        }
        return result
    }

    public async get_batch(keys: Iterable<string>): Promise<Map<string, V>> {
        const result = new Map<string, V>()
        const unique_keys = new Set(keys)
        if (unique_keys.size === 0) return result

        await this.run_existing<void>("readonly", undefined, (store) => {
            result.clear()
            for (const key of unique_keys) {
                const request = store.get(key)
                request.onsuccess = () => {
                    if (request.result !== undefined) {
                        result.set(key, request.result as V)
                    }
                }
            }
        })
        return result
    }

    public async set_batch(entries: Iterable<readonly [string, V]>): Promise<void> {
        const items = Array.isArray(entries) ? entries : Array.from(entries)
        if (items.length === 0) return

        await this.run_created<void>("readwrite", (store) => {
            for (const [key, value] of items) {
                store.put(value, key)
            }
        })
    }

    public async delete_batch(keys: Iterable<string>): Promise<void> {
        const unique_keys = new Set(keys)
        if (unique_keys.size === 0) return

        await this.run_existing<void>("readwrite", undefined, (store) => {
            for (const key of unique_keys) {
                store.delete(key)
            }
        })
    }
}

/**
 * Manages per-entity isolated IndexedDB databases (one DB per `id` under `db_prefix`)
 * so large Blob datasets can be dropped cleanly via `indexedDB.deleteDatabase()`.
 */
export class IsolatedIndexedDb<V> {
    constructor(
        private readonly db_prefix: string,
        private readonly store_name = "files"
    ) {}

    private db_name(id: string): string {
        return `${this.db_prefix}${id}`
    }

    /** Returns an `IndexedDbMap` scoped to the isolated database for `id` (does not create the DB until written). */
    public store(id: string): IndexedDbMap<V> {
        return new IndexedDbMap<V>(this.store_name, this.db_name(id))
    }

    public async list_ids(): Promise<string[]> {
        if (typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function") {
            const databases = await indexedDB.databases()
            const ids: string[] = []
            for (const info of databases) {
                if (!info.name || info.version === 0 || !info.name.startsWith(this.db_prefix)) continue
                ids.push(info.name.slice(this.db_prefix.length))
            }
            return ids
        }

        const ids: string[] = []
        for (const [name, entry] of db_pool) {
            if (entry.db && name.startsWith(this.db_prefix)) {
                ids.push(name.slice(this.db_prefix.length))
            }
        }
        return ids
    }

    public async delete_db(id: string): Promise<void> {
        await delete_indexed_db(this.db_name(id))
    }
}
