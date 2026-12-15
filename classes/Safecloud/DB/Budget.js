'use strict';

// Logical byte limits. Charge the decoded payload plus a conservative amount
// for references, strings and row objects. The process RSS has other costs.
const MiB = 1024 * 1024;
const defaults = Object.freeze({
    maxPages: 256, maxBytes: 128 * MiB, maxDirtyBytes: 96 * MiB,
    maxDirtyPages: 2048, maxTransactionBytes: 128 * MiB, maxHistoryBytes: 64 * MiB,
    maxResultBytes: 64 * MiB, maxIndexBytes: 128 * MiB, maxConnections: 64
});
function limit(name) {
    return Object.assign(Error('SafeDB resource limit exceeded (' + name + ')'), {
        code: 'SAFEDB_LIMIT', mysqlCode: 1114, sqlState: 'HY000'
    });
}
function bytes(value) {
    if (typeof value === 'string') return 24 + 2 * value.length;
    if (Buffer.isBuffer(value)) return 64 + value.length;
    if (value && typeof value === 'object') {
        let size = 64;
        for (const k of Object.keys(value)) size += bytes(k) + bytes(value[k]);
        return size;
    }
    return 8;
}
function settings(input) {
    const config = {...defaults};
    for (const name of Object.keys(config)) {
        if (input?.[name] !== undefined) config[name] = input[name];
        if (!Number.isSafeInteger(config[name]) || config[name] < 1) throw Error('Invalid SafeDB limit ' + name);
    }
    return Object.freeze(config);
}
class Budget {
    constructor(input) {
        this.limits = settings(input);
        this.transactions = 0;
        this.indexes = 0;
        this.pages = new Set();
        this.cached = 0;
        this.dirty = 0;
        this.pinned = 0;
    }

    allocate(kind, delta) {
        const max = kind === 'transactions' ? 'maxTransactionBytes' : 'maxIndexBytes';
        if (delta > 0 && this[kind] + delta > this.limits[max]) throw limit(max);
        this[kind] += delta;
    }

    touch(page) {
        this.pages.delete(page);
        this.pages.add(page);
    }

    // Eviction is database-wide. Dirty data cannot be spilled. Refuse a
    // write before mutating the page when no clean victim can make room.
    resize(page, size, dirty) {
        const delta = size - (page.bytes || 0);
        const pin = Number(dirty) - Number(page.dirty);
        const growth = (dirty ? size : 0) - (page.dirty ? page.bytes : 0);
        if (growth > 0 && this.dirty + growth > this.limits.maxDirtyBytes) throw limit('maxDirtyBytes');
        if (pin > 0 && this.pinned + pin > this.limits.maxDirtyPages) throw limit('maxDirtyPages');
        if (this.cached + delta > this.limits.maxBytes) {
            for (const p of this.pages) {
                if (p !== page && !p.dirty) p.pool.remove(p.key, true);
                if (this.cached + delta <= this.limits.maxBytes) break;
            }
            if (this.cached + delta > this.limits.maxBytes) throw limit('maxBytes');
        }
        this.cached += delta;
        this.dirty += growth;
        this.pinned += pin;
        page.bytes = size;
        page.dirty = dirty;
        this.touch(page);
    }

    forget(page) {
        if (!this.pages.delete(page)) return;
        this.cached -= page.bytes;
        if (page.dirty) { this.dirty -= page.bytes; this.pinned--; }
    }

    stats() {
        return {cachedBytes: this.cached, dirtyBytes: this.dirty, dirtyPages: this.pinned,
            transactionBytes: this.transactions, indexBytes: this.indexes};
    }
}
module.exports = {Budget, settings, bytes, limit};
