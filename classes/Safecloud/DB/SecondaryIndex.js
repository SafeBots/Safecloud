'use strict';

const fs = require('node:fs');
const path = require('node:path');
const TableStore = require('./TableStore');
const Pages = require('./IndexPages');
const Codec = require('./PageCodec');
const {bytes} = require('./Budget');
const width = Codec.PAGE_SIZE;

// Reuse the existing ordered TableStore. Index pages are immutable and
// authenticated by a small root. Legacy JSON is rebuilt from its base table.
class SecondaryIndex extends TableStore {
    constructor(dir, io, budget, id) {
        super(path.join(dir, 'root.cbor'));
        this._dir = dir;
        this._io = io;
        this._budget = budget;
        this._id = id;
        this._bytes = 0;
        this._refs = [];
        this._firstDirty = Infinity;
        this._dirty = true;
    }

    load() {
        if (!fs.existsSync(this._path)) return false;
        const data = this._io.read(this._path, Codec.MAX_BYTES + 32);
        if (data.length < 32 || data.subarray(0,32).toString('hex') !== Codec.digest(data.subarray(32))) {
            throw Error('Index root checksum mismatch');
        }
        const root = Codec.decode(data.subarray(32));
        if (!Array.isArray(root) || root.length !== 4 || root[0] !== 2 || root[1] !== this._id) throw Error('Invalid index root');
        this._refs = root[3];
        for (const entry of Pages.load(this._io, this._dir, root[2], this._refs)) {
            if (!Array.isArray(entry) || entry.length !== 2 || !entry.every(v => typeof v === 'string') ||
                (this._keys.length && entry[0] <= this._keys.at(-1))) throw Error('Invalid secondary index key');
            this.set(entry[0], {pk: entry[1]});
        }
        this._firstDirty = Infinity;
        this._dirty = false;
        return true;
    }

    lower(key) {
        let lo = 0, hi = this._keys.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (this._keys[mid] < key) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    _charge(delta) {
        this._budget.allocate('indexes', delta);
        this._bytes += delta;
    }

    set(key, value) {
        const prior = this.get(key);
        this._charge(bytes(value.pk) + (prior ? -bytes(prior.pk) : 96 + bytes(key)));
        this._firstDirty = Math.min(this._firstDirty, this.lower(key));
        super.set(key, value);
    }

    delete(key) {
        const prior = this.get(key);
        if (!prior) return false;
        this._charge(-96 - bytes(key) - bytes(prior.pk));
        this._firstDirty = Math.min(this._firstDirty, this.lower(key));
        return super.delete(key);
    }

    clear() {
        this._charge(-this._bytes);
        super.clear();
        this._firstDirty = 0;
        this._refs = [];
    }

    release() { this.clear(); }

    *entries(lo, hi) {
        for (let i = lo == null ? 0 : this.lower(lo); i < this._keys.length; i++) {
            const key = this._keys[i];
            if (hi != null && key >= hi) break;
            yield {key, value: this.get(key)};
        }
    }

    flush() {
        if (!this._dirty) return;
        const start = Math.floor(this._firstDirty / width);
        const refs = this._refs.slice(0, start);
        for (let i = start * width; i < this._keys.length; i += width) {
            const entries = this._keys.slice(i, i + width).map(k => [k, this._data[k].pk]);
            refs.push(Pages.write(this._io, this._dir, entries));
        }
        const data = Codec.encode([2, this._id, this._keys.length, refs]);
        this._io.atomic(this._path, Buffer.concat([Buffer.from(Codec.digest(data),'hex'), data]));
        this._refs = refs;
        this._firstDirty = Infinity;
        this._dirty = false;
    }

    compact() {
        if (this._dirty) throw Error('Cannot compact dirty index');
        return Pages.compact(this._dir, this._refs);
    }
}
module.exports = SecondaryIndex;
