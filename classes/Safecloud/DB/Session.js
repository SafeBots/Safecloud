'use strict';

const Engine = require('./Engine');
const Statement = require('./Statement');
const {bytes, limit} = require('./Budget');

const levels = new Set(['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE']);
let nextConnection = 0;

function conflict() {
    return Object.assign(Error('Concurrent transaction conflict; retry the transaction'), {
        code: 'SERIALIZATION_FAILURE', mysqlCode: 1213, sqlState: '40001'
    });
}

function copyRow(row) {
    if (row === undefined) return undefined;
    const copy = Object.assign(Object.create(Object.getPrototypeOf(row)), row);
    for (const name of Object.keys(copy)) {
        if (Buffer.isBuffer(copy[name])) copy[name] = Buffer.from(copy[name]);
    }
    return copy;
}

class TransactionStore {
    constructor(session, name, base) {
        this.session = session;
        this.name = name;
        this.writes = new Map();
    }

    get base() {
        return this.name.startsWith('__idx__') ? this.session._base._idxStore(this.name.slice(7))
            : this.session._base._store(this.name);
    }

    get(key) {
        const own = this.writes.get(key);
        const row = own ? own.row : this.session._versions.read(
            this.name, key, this.session._statementSequence, this.base
        );
        return copyRow(row);
    }

    set(key, row) {
        this.base.validateRow?.(row);
        this._write(key, copyRow(row));
    }

    delete(key) {
        this._write(key, undefined);
    }

    _write(key, row) {
        const previous = this.writes.get(key);
        const sequence = previous?.sequence ?? this.session._statementSequence;
        const size = bytes(key) + bytes(row) + 128;
        this.session._charge(size);
        this.session._journal.push({store: this, key, previous, size});
        this.writes.set(key, {row, sequence});
    }

    *entries(lo, hi) {
        // Only snapshot deltas and private writes need an auxiliary key set.
        // Merge them with the live sorted index without copying that index.
        const extra = new Set();
        const include = k => { if ((lo == null || k >= lo) && (hi == null || k < hi)) extra.add(k); };
        for (const key of this.session._versions.changedKeys(this.name)) include(key);
        for (const key of this.writes.keys()) include(key);
        const keys = [...extra].sort();
        let i = 0;
        for (const entry of this.base.entries(lo, hi, new Set())) {
            while (i < keys.length && keys[i] < entry.key) {
                const key = keys[i++], value = this.get(key);
                if (value !== undefined) yield {key,value};
            }
            if (keys[i] === entry.key) i++;
            const value = this.get(entry.key);
            if (value !== undefined) yield {key:entry.key,value};
        }
        while (i < keys.length) {
            const key = keys[i++], value = this.get(key);
            if (value !== undefined) yield {key,value};
        }
    }

    all() { return Array.from(this.entries()); }
}

// Reuse Engine's SQL dispatcher and DML implementation. A session never opens
// its own catalog, WAL or files. Only the base Engine publishes commits.
class Session extends Engine {
    constructor(engine, options) {
        super(engine._dbPath, engine._catalog, {sessionOf: engine});
        this._base = engine;
        this._versions = engine._deltaIndex;
        this._connId = 'snapshot-' + ++nextConnection;
        this._reads = new Set();
        this.setIsolation(options?.isolation ?? 'REPEATABLE READ');
    }

    get inTransaction() { return this._inTx; }
    get isolation() { return this._isolation; }

    prepare(sql) {
        this._checkUsable();
        return new Statement(this, sql.trim());
    }

    setIsolation(level) {
        this._checkUsable();
        if (this._inTx) throw Error('Cannot change isolation during a transaction');
        if (!levels.has(level)) throw Error('Unsupported transaction isolation level');
        this._isolation = level;
    }

    _checkUsable() {
        if (this._closed || this._base._closed) throw Error('Database session is closed');
        if (this._base._poisoned) throw Error('Database requires reopen after ambiguous commit');
        if (this._base._inTx) throw Error('A direct database transaction is active');
    }

    execute(sql, params, lockMode = null) {
        this._checkUsable();
        this._statementSequence = !this._inTx || this.isolation === 'READ COMMITTED'
            ? this._versions.sequence : this._snapshot;
        const journal = this._journal;
        const mark = journal?.length ?? 0;
        const locks = lockMode && this._inTx ? this._lockMgr.getConnLocks(this._connId) : null;
        this._lockMode = lockMode;
        try {
            return super.execute(sql, params);
        } catch (error) {
            if (journal && journal === this._journal) this._undoTo(mark);
            if (locks && journal === this._journal) this._releaseNewLocks(locks);
            throw error;
        } finally {
            this._lockMode = null;
            if (!this._inTx) this._lockMgr.releaseAll(this._connId);
        }
    }

    beginTx() {
        this._checkUsable();
        if (this._inTx) throw Error('Transaction is already active');
        if (this._versions.active.size >= this._budget.limits.maxConnections) throw limit('maxConnections');
        this._snapshot = this._statementSequence = this._versions.begin(this);
        this._stores = Object.create(null);
        this._journal = [];
        this._savepoints = [];
        this._reads.clear();
        this._inTx = true;
    }

    _store(name) {
        const base = this._base._store(name);
        return this._inTx ? this._transactionStore(name, base, name) : base;
    }

    _idxStore(name) {
        const base = this._base._idxStore(name);
        return this._inTx ? this._transactionStore('__idx__' + name, base, this._catalog.getIndex(name).table) : base;
    }

    _transactionStore(name, base, table) {
        this._reads.add(table);
        return this._stores[name] ??= new TransactionStore(this, name, base);
    }

    _ddlEngine() {
        if (this._inTx) throw Error('DDL inside transaction is not supported');
        return this._base._ddlEngine();
    }

    // The store overlay records reversible private mutations itself.
    _txRecord() {}
    _txAppend() {}

    _lockWrite(table, key) {
        this._lockMgr.assertWritable(this._connId, table + ':' + key);
    }

    commitTx() {
        this._checkUsable();
        if (!this._inTx) return;
        try {
            this._publish();
        } finally {
            this._finish();
        }
    }

    _publish() {
        const stores = Object.values(this._stores).filter(store => store.writes.size);
        if (!stores.length) return;
        if (this.isolation === 'SERIALIZABLE') {
            // Every Engine table access registers the entire table as a read
            // dependency. This covers predicates, joins and empty ranges.
            for (const table of this._reads) {
                if (this._versions.lastChange(table) > this._snapshot) throw conflict();
            }
        }
        for (const store of stores) {
            const table = this._catalog.getTable(store.name);
            const unique = table && (table.constraints.some(c => c.type === 'unique') ||
                this._catalog.getTableIndexes(store.name).some(index => index.unique));
            for (const [key, entry] of store.writes) {
                if (this._versions.lastChange(store.name, key) > entry.sequence) throw conflict();
                // Different primary keys can compete for the same unique value.
                // Validate conservatively at table granularity for such writes.
                if (unique && this._versions.lastChange(store.name) > entry.sequence) throw conflict();
                if (table) this._lockWrite(store.name, key);
            }
        }

        const base = this._base;
        const previousConnection = base._connId;
        base._connId = this._connId;
        try {
            base.beginTx();
            for (const store of stores) {
                for (const [key, {row}] of store.writes) {
                    base._txRecord(store.name, key);
                    if (row === undefined) store.base.delete(key);
                    else store.base.set(key, row);
                    if (!store.name.startsWith('__idx__')) {
                        base._txAppend(row === undefined ? 'delete' : 'set', store.name, key, row);
                    }
                }
            }
            base.commitTx();
        } catch (error) {
            if (base._inTx && !base._poisoned) base.rollbackTx();
            throw error;
        } finally {
            base._connId = previousConnection;
        }
    }

    rollbackTx() {
        this._finish();
    }

    _finish() {
        if (this._inTx) this._versions.end(this);
        this._inTx = false;
        this._stores = Object.create(null);
        this._journal = null;
        this._charge(-this._txBytes);
        this._savepoints = [];
        this._reads.clear();
        this._lockMgr.releaseAll(this._connId);
    }

    close() {
        if (this._closed) return;
        this._finish();
        this._closed = true;
    }

    savepoint(name) {
        this._checkUsable();
        if (!this._inTx) this.beginTx();
        const index = this._findSavepoint(name);
        if (index >= 0) this._savepoints.splice(index, 1);
        this._savepoints.push({
            name, mark: this._journal.length, locks: this._lockMgr.getConnLocks(this._connId)
        });
    }

    rollbackToSavepoint(name) {
        this._checkUsable();
        const index = this._findSavepoint(name);
        if (index < 0) throw Error('SAVEPOINT ' + name + ' does not exist');
        const savepoint = this._savepoints[index];
        this._undoTo(savepoint.mark);
        this._savepoints.length = index + 1;
        this._releaseNewLocks(savepoint.locks);
    }

    _undoTo(mark) {
        while (this._journal.length > mark) {
            const {store, key, previous, size} = this._journal.pop();
            this._charge(-size);
            if (previous) store.writes.set(key, previous);
            else store.writes.delete(key);
        }
    }

    _releaseNewLocks(kept) {
        const current = this._lockMgr.getConnLocks(this._connId);
        for (const key of kept) current.delete(key);
        this._lockMgr.releaseKeys(this._connId, current);
    }
}

module.exports = Session;
