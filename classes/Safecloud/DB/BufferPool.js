'use strict';
const {Budget, bytes, limit} = require('./Budget');
const {MAX_BYTES} = require('./PageCodec');

class BufferPool {
    constructor(options = 256, budget) {
        if (typeof options === 'number') options = {maxPages: options};
        this.budget = budget || new Budget(options);
        this.maxPages = this.budget.limits.maxPages;
        this.pages = new Map();
        this.loads = this.evictions = 0;
    }

    get(key, read) {
        let page = this.pages.get(key);
        if (!page) {
            const values = read();
            const size = values.reduce((sum, v) => sum + bytes(v), 64);
            page = {key, pool: this, values, dirty: false, bytes: 0};
            this.budget.resize(page, size, false);
            this.loads++;
        }
        this.budget.touch(page);
        this.pages.delete(key);
        this.pages.set(key, page);
        this.evict(key);
        return page;
    }

    dirty(key, read) {
        const p = this.get(key, read);
        this.budget.resize(p, p.bytes, true);
        return p.values;
    }

    write(page, offset, value) {
        const size = page.bytes + bytes(value) - bytes(page.values[offset]);
        // Leave room for array headers and RLE/dictionary alternatives.
        if (size > MAX_BYTES - 128 * 1024) throw limit('page size');
        this.budget.resize(page, size, true);
        page.values[offset] = value;
    }

    remove(key, evicted = false) {
        const p = this.pages.get(key);
        if (!p) return;
        this.pages.delete(key);
        this.budget.forget(p);
        if (evicted) this.evictions++;
    }

    evict(protect) {
        if (this.pages.size <= this.maxPages) return;
        for (const [k, p] of this.pages) {
            if (this.pages.size <= this.maxPages) break;
            if (k !== protect && !p.dirty) this.remove(k, true);
        }
    }

    dirtyPages() { return [...this.pages].filter(([,p]) => p.dirty); }
    committed() {
        for (const p of this.pages.values()) if (p.dirty) this.budget.resize(p, p.bytes, false);
        this.evict();
    }
    clear() { for (const key of this.pages.keys()) this.remove(key); }
    stats() {
        let cachedBytes = 0, dirtyBytes = 0;
        for (const p of this.pages.values()) { cachedBytes += p.bytes; if (p.dirty) dirtyBytes += p.bytes; }
        return {cached: this.pages.size, dirty: this.dirtyPages().length, loads: this.loads,
            evictions: this.evictions, cachedBytes, dirtyBytes};
    }
}
module.exports = BufferPool;
