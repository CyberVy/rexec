import localforage from "localforage"

type IndexedDbInfo = {
    db: IDBDatabase
    storeName: string
}

/**
 * IndexedDB-backed key-value store via localforage.
 * Note: Avoid storing large collections of Blobs in a single shared DB on WebKit — deleting Blob records
 * triggers unindexed full-table scans on `BlobRecords`/`BlobFiles` per record (`O(N * M)`), stalling the DB.
 * Isolate large Blob datasets into dedicated databases and drop them via `indexedDB.deleteDatabase()`.
 */
export class LocalForageMap<V> {
    private lf_instance: LocalForage

    constructor(
        private readonly store_name = "keyval",
        private readonly db_name = "localforage"
    ) {
        this.lf_instance = localforage.createInstance({
            name: db_name,
            storeName: store_name
        })
    }

    private async get_idb_info(): Promise<IndexedDbInfo | null> {
        await this.lf_instance.ready()
        if (this.lf_instance.driver() !== localforage.INDEXEDDB) return null
        const db_info = (this.lf_instance as unknown as { _dbInfo?: IndexedDbInfo })._dbInfo
        return db_info?.db ? db_info : null
    }

    private run_idb_transaction<R>(
        db_info: IndexedDbInfo,
        mode: IDBTransactionMode,
        executor: (store: IDBObjectStore, transaction: IDBTransaction) => IDBRequest<R> | R
    ): Promise<R> {
        return new Promise<R>((resolve, reject) => {
            const transaction = db_info.db.transaction(db_info.storeName, mode)
            const store = transaction.objectStore(db_info.storeName)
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
            transaction.onerror = () =>
                reject(transaction.error ?? (is_request ? (result as IDBRequest<R>).error : null))
            transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"))
        })
    }

    /** Runs a native IndexedDB transaction against the underlying objectStore when the IndexedDB driver is active. */
    public async idb_transaction<R>(
        mode: IDBTransactionMode,
        executor: (store: IDBObjectStore, transaction: IDBTransaction) => IDBRequest<R> | R
    ): Promise<R> {
        const db_info = await this.get_idb_info()
        if (!db_info) {
            throw new Error(`IndexedDB driver is not active for store "${this.store_name}" in "${this.db_name}"`)
        }
        return await this.run_idb_transaction(db_info, mode, executor)
    }

    public async get(key: string): Promise<V | undefined> {
        const val = await this.lf_instance.getItem<V>(key)
        return val === null ? undefined : val
    }

    public async set(key: string, value: V): Promise<this> {
        await this.lf_instance.setItem(key, value)
        return this
    }

    public async has(key: string): Promise<boolean> {
        const db_info = await this.get_idb_info()
        if (!db_info) {
            const val = await this.lf_instance.getItem(key)
            return val !== null
        }
        const count = await this.run_idb_transaction(db_info, "readonly", (store) => store.count(key))
        return count > 0
    }

    public async delete(key: string): Promise<boolean> {
        const exists = await this.has(key)
        await this.lf_instance.removeItem(key)
        return exists
    }

    public async clear(): Promise<void> {
        await this.lf_instance.clear()
    }

    public async size(): Promise<number> {
        return await this.lf_instance.length()
    }

    public async keys(): Promise<string[]> {
        return await this.lf_instance.keys()
    }

    public async get_batch(keys: string[]): Promise<Map<string, V>> {
        const result = new Map<string, V>()
        if (keys.length === 0) return result

        const db_info = await this.get_idb_info()
        if (!db_info) {
            await Promise.all(
                keys.map(async (key) => {
                    const val = await this.get(key)
                    if (val !== undefined) result.set(key, val)
                })
            )
            return result
        }

        await this.run_idb_transaction(db_info, "readonly", (store) => {
            for (const key of keys) {
                const request = store.get(key)
                request.onsuccess = () => {
                    const value = request.result as V | null | undefined
                    if (value !== undefined && value !== null) result.set(key, value)
                }
            }
        })
        return result
    }

    public async values(): Promise<V[]> {
        const list: V[] = []
        await this.lf_instance.iterate((val: V) => {
            list.push(val)
        })
        return list
    }

    public async entries(): Promise<[string, V][]> {
        const list: [string, V][] = []
        await this.lf_instance.iterate((val: V, key: string) => {
            list.push([key, val])
        })
        return list
    }

    public async set_batch(entries: readonly [string, V][]): Promise<this> {
        if (entries.length === 0) return this

        const db_info = await this.get_idb_info()
        if (!db_info) {
            for (const [key, value] of entries) {
                await this.set(key, value)
            }
            return this
        }

        await this.run_idb_transaction(db_info, "readwrite", (store) => {
            for (const [key, value] of entries) {
                store.put(value === null ? undefined : value, key)
            }
        })
        return this
    }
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

export function delete_indexed_db(db_name: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(db_name)
        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error ?? new Error(`Failed to delete IndexedDB "${db_name}"`))
    })
}

/**
 * Manages per-entity isolated IndexedDB databases (one DB per `id` under `db_prefix`)
 * so large Blob datasets can be dropped cleanly via `indexedDB.deleteDatabase()`.
 */
export class IsolatedIndexedDb<V> {
    private open_dbs = new Map<string, Promise<IDBDatabase>>()

    constructor(
        private readonly db_prefix: string,
        private readonly store_name = "files",
        private readonly db_version = 1
    ) {}

    private db_name(id: string): string {
        return `${this.db_prefix}${id}`
    }

    private attach_lifecycle(db_name: string, db: IDBDatabase, get_entry: () => Promise<IDBDatabase> | null): void {
        const evict = () => {
            const entry = get_entry()
            if (entry && this.open_dbs.get(db_name) === entry) {
                this.open_dbs.delete(db_name)
            }
        }
        db.onversionchange = () => {
            evict()
            db.close()
        }
        db.onclose = evict
    }

    private open_or_create_db(db_name: string): Promise<IDBDatabase> {
        const cached = this.open_dbs.get(db_name)
        if (cached) return cached

        const promise = new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open(db_name, this.db_version)
            request.onupgradeneeded = () => {
                const db = request.result
                if (!db.objectStoreNames.contains(this.store_name)) {
                    db.createObjectStore(this.store_name)
                }
            }
            request.onsuccess = () => {
                const db = request.result
                this.attach_lifecycle(db_name, db, () => promise)
                resolve(db)
            }
            request.onerror = () => {
                reject(request.error ?? new Error(`Failed to open IndexedDB "${db_name}"`))
            }
        })

        this.open_dbs.set(db_name, promise)
        promise.catch(() => {
            if (this.open_dbs.get(db_name) === promise) {
                this.open_dbs.delete(db_name)
            }
        })
        return promise
    }

    private async open_existing_db(db_name: string): Promise<IDBDatabase | null> {
        const cached = this.open_dbs.get(db_name)
        if (cached) return await cached

        const db = await open_existing_indexed_db(db_name)
        if (!db) return null
        if (!db.objectStoreNames.contains(this.store_name)) {
            db.close()
            return null
        }

        const concurrent = this.open_dbs.get(db_name)
        if (concurrent) {
            db.close()
            return await concurrent
        }

        const entry = Promise.resolve(db)
        this.attach_lifecycle(db_name, db, () => entry)
        this.open_dbs.set(db_name, entry)
        return db
    }

    private run_transaction<R>(
        db: IDBDatabase,
        mode: IDBTransactionMode,
        executor: (store: IDBObjectStore) => IDBRequest<R>
    ): Promise<R> {
        return new Promise<R>((resolve, reject) => {
            const transaction = db.transaction(this.store_name, mode)
            const store = transaction.objectStore(this.store_name)
            let request: IDBRequest<R>
            try {
                request = executor(store)
            } catch (error) {
                try {
                    transaction.abort()
                } catch {}
                reject(error)
                return
            }
            transaction.oncomplete = () => resolve(request.result)
            transaction.onerror = () => reject(transaction.error ?? request.error)
            transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"))
        })
    }

    private async with_db<R>(
        id: string,
        mode: IDBTransactionMode,
        create: boolean,
        executor: (store: IDBObjectStore) => IDBRequest<R>
    ): Promise<R | undefined> {
        const db_name = this.db_name(id)
        const attempt = async (): Promise<R | undefined> => {
            const db = create ? await this.open_or_create_db(db_name) : await this.open_existing_db(db_name)
            if (!db) return undefined
            return await this.run_transaction(db, mode, executor)
        }

        try {
            return await attempt()
        } catch (error) {
            if (error instanceof DOMException && error.name === "InvalidStateError") {
                this.open_dbs.delete(db_name)
                return await attempt()
            }
            throw error
        }
    }

    public async get(id: string, key: string): Promise<V | undefined> {
        return await this.with_db<V | undefined>(id, "readonly", false, (store) => store.get(key))
    }

    public async has(id: string, key: string): Promise<boolean> {
        const count = await this.with_db<number>(id, "readonly", false, (store) => store.count(key))
        return (count ?? 0) > 0
    }

    public async put(id: string, key: string, value: V): Promise<void> {
        await this.with_db(id, "readwrite", true, (store) => store.put(value, key))
    }

    public async keys(id: string): Promise<string[]> {
        const raw_keys = await this.with_db<IDBValidKey[]>(id, "readonly", false, (store) => store.getAllKeys())
        if (!raw_keys) return []
        const result: string[] = []
        for (const key of raw_keys) {
            if (typeof key === "string") result.push(key)
        }
        return result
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
        return [...this.open_dbs.keys()].map((name) => name.slice(this.db_prefix.length))
    }

    public async delete_db(id: string): Promise<void> {
        const db_name = this.db_name(id)
        const existing = this.open_dbs.get(db_name)
        if (existing) {
            this.open_dbs.delete(db_name)
            try {
                const db = await existing
                db.close()
            } catch {}
        }
        await delete_indexed_db(db_name)
    }
}
