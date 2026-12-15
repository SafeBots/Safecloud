'use strict';

// Each entry records the value before a commit. The newest value lives in
// the ordinary store. Older snapshots therefore need no pinned page files.
const {bytes, limit} = require('./Budget');
class DeltaIndex {
    constructor(maxHistoryBytes = Infinity) {
        this.maxBytes = maxHistoryBytes;
        this.retained = 0;
        this.sequence = 0;
        this.active = new Map();
        this.stores = new Map();
    }

    begin(session) {
        this.active.set(session, this.sequence);
        return this.sequence;
    }

    end(session) {
        this.active.delete(session);
        if (!this.active.size) {
            this.stores.clear();
            this.retained = 0;
            return;
        }
        let oldest = this.sequence;
        for (const snapshot of this.active.values()) oldest = Math.min(oldest, snapshot);
        for (const store of this.stores.values()) {
            for (const [key, versions] of store.rows) {
                const first = versions.findIndex(entry => entry.sequence > oldest);
                const remove = first < 0 ? versions.length : first;
                for (let i = 0; i < remove; i++) this.retained -= versions[i].size;
                if (first < 0) store.rows.delete(key);
                else if (first) versions.splice(0, first);
            }
        }
    }

    preflight(undo, writer) {
        if (!this.active.size || (this.active.size === 1 && this.active.keys().next().value._connId === writer)) return false;
        let total = this.retained;
        for (const changes of Object.values(undo)) {
            for (const [key, value] of Object.entries(changes)) {
                total += bytes(key) + bytes(value) + 80;
                if (total > this.maxBytes) throw limit('maxHistoryBytes');
            }
        }
        return true;
    }

    record(undo, retain = true) {
        const sequence = ++this.sequence;
        if (!retain || !this.active.size) return;
        for (const [name, changes] of Object.entries(undo)) {
            let store = this.stores.get(name);
            if (!store) {
                store = {sequence, rows: new Map()};
                this.stores.set(name, store);
            }
            store.sequence = sequence;
            for (const [key, before] of Object.entries(changes)) {
                let versions = store.rows.get(key);
                if (!versions) {
                    versions = [];
                    store.rows.set(key, versions);
                }
                const size = bytes(key) + bytes(before) + 80;
                this.retained += size;
                versions.push({sequence, size, before: before ?? undefined});
            }
        }
    }

    lastChange(name, key) {
        const store = this.stores.get(name);
        return key === undefined ? store?.sequence ?? 0
            : store?.rows.get(key)?.at(-1)?.sequence ?? 0;
    }

    read(name, key, sequence, base) {
        const versions = this.stores.get(name)?.rows.get(key);
        const version = versions?.find(entry => entry.sequence > sequence);
        return version ? version.before : base.get(key);
    }

    changedKeys(name) {
        return this.stores.get(name)?.rows.keys() ?? [];
    }
}

module.exports = DeltaIndex;
