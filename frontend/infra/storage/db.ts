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
