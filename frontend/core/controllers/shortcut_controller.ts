import { BaseController } from "@/infra/base_controller"
import { ShortcutCatalog, type ShortcutRecord } from "@/core/shortcut_catalog"

export interface ShortcutState<T extends ShortcutRecord> {
    items: T[]
}

export interface ShortcutControllerOptions<T extends ShortcutRecord, Draft> {
    storage_name: string
    id_prefix: string
    seed: T[]
    normalize: (draft: Draft) => Omit<T, "id"> | null
}

export class ShortcutController<T extends ShortcutRecord, Draft> extends BaseController<ShortcutState<T>> {
    private readonly catalog: ShortcutCatalog<T>
    private readonly id_prefix: string
    private readonly normalize: (draft: Draft) => Omit<T, "id"> | null

    constructor(options: ShortcutControllerOptions<T, Draft>) {
        super()
        this.catalog = new ShortcutCatalog<T>(options.storage_name, options.seed)
        this.id_prefix = options.id_prefix
        this.normalize = options.normalize
        this._state = { items: this.catalog.load() }
    }

    public add(draft: Draft): void {
        const normalized = this.normalize(draft)
        if (!normalized) return
        const item = {
            id: `${this.id_prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            ...normalized
        } as T
        const items = [...this.state.items, item]
        this.catalog.upsert(
            item,
            items.map((entry) => entry.id)
        )
        this.update_state({ items })
    }

    public update(id: string, draft: Draft): void {
        const normalized = this.normalize(draft)
        if (!normalized) return
        let updated_item: T | null = null
        const items = this.state.items.map((item) => {
            if (item.id !== id) return item
            updated_item = { ...item, ...normalized }
            return updated_item
        })
        if (!updated_item) return
        this.catalog.upsert(updated_item)
        this.update_state({ items })
    }

    public remove(id: string): void {
        const items = this.state.items.filter((item) => item.id !== id)
        if (items.length === this.state.items.length) return
        this.catalog.remove(
            id,
            items.map((entry) => entry.id)
        )
        this.update_state({ items })
    }

    public move(id: string, offset: -1 | 1): void {
        const items = [...this.state.items]
        const index = items.findIndex((item) => item.id === id)
        const next_index = index + offset
        if (index < 0 || next_index < 0 || next_index >= items.length) return
        const [item] = items.splice(index, 1)
        if (!item) return
        items.splice(next_index, 0, item)
        this.catalog.save_order(items.map((entry) => entry.id))
        this.update_state({ items })
    }
}
