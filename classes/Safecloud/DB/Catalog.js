'use strict';
/**
 * Catalog — schema registry persisted as catalog.json in the database directory.
 *
 * Tracks table definitions (column names, types, constraints, primary key)
 * and secondary index definitions.  Also maintains the per-table auto-increment
 * counter so it survives reopens.
 */

var fs   = require('fs');
var path = require('path');
var Durable = require('./DurableFile');
const Pages = require('./IndexPages');
const {randomUUID} = require('node:crypto');
const id = () => randomUUID().replaceAll('-', '');
const isID = x => typeof x === 'string' && /^[0-9a-f]{32}$/.test(x);
const check = ok => { if (!ok) throw Error('Invalid catalog entry'); };
const maxBytes = 16 * 1024 * 1024;

// Until catalog names are encoded into opaque directory IDs, only portable
// single-component names may address table/index storage.
function assertName(name) {
    if (typeof name !== 'string' || !/^[A-Za-z0-9_$-]{1,128}$/.test(name) || name.startsWith('__idx__') || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name)) throw Error('Invalid storage identifier');
    return name;
}

function Catalog(dbPath, io = Durable) {
    this._io = io;
    this._pages = path.join(dbPath, 'catalog');
    this._refs = [];
    this._id = id();
    this._revision = 0;
    this._deferred = false;
    this._dbPath      = dbPath;
    this._catalogPath = path.join(dbPath, 'catalog.json');
    this._tables      = Object.create(null); // name → TableDef
    this._indexes     = Object.create(null); // name → IndexDef
}

// ─── Persistence ─────────────────────────────────────────────────────────────

Catalog.prototype.load = function () {
    if (!fs.existsSync(this._catalogPath)) {
        if (fs.existsSync(path.join(this._dbPath, 'catalog-v2'))) throw Error('Missing database catalog');
        return;
    }
    try {
        const raw = this._io.read(this._catalogPath, maxBytes);
        const data = JSON.parse(raw);
        if (data.v === 1) {
            check(!this._io.protected && data.tables && data.indexes &&
                !fs.existsSync(path.join(this._dbPath, 'catalog-v2')));
            this._tables = Object.assign(Object.create(null), data.tables);
            this._indexes = Object.assign(Object.create(null), data.indexes);
            this._migrateSlotIds();
            for (const table of Object.values(this._tables)) {
                table.id = id();
                table.storage = table.name;
            }
            for (const index of Object.values(this._indexes)) {
                index.id = id();
                index.storage = id();
                index.legacy = true;
            }
            this.validate();
            const backup = path.join(this._dbPath, 'catalog-v1.backup');
            if (!fs.existsSync(backup)) this._io.atomic(backup, raw);
            this.save();
            return;
        }
        const {checksum, ...header} = data;
        check(header.v === 2 && isID(data.id) && Number.isSafeInteger(data.revision) &&
            data.revision > 0 && Array.isArray(data.shards) && data.shards.length <= 65536 &&
            checksum === Pages.digest(this._io, JSON.stringify(header)));
        this._id = data.id;
        this._revision = data.revision;
        this._refs = data.shards;
        for (const hash of this._refs) {
            const page = Pages.read(this._io, this._pages, hash);
            check(page.length === 2);
            const table = JSON.parse(page[0]);
            const indexes = JSON.parse(page[1]);
            check(!this._tables[table.name] && Array.isArray(indexes));
            this._tables[table.name] = table;
            for (const index of indexes) {
                check(!this._indexes[index.name] && index.table === table.name);
                this._indexes[index.name] = index;
            }
        }
        this.validate();
        this._markV2();
    } catch (cause) { throw Error('Invalid database catalog', {cause}); }
};

Catalog.prototype.validate = function () {
    const ids = new Set(), stores = new Set();
    const checkItem = (name, item, kind) => {
        assertName(name);
        assertName(item.storage);
        const storage = kind + '/' + item.storage;
        check(item.name === name && isID(item.id) && !ids.has(item.id) && !stores.has(storage));
        ids.add(item.id);
        stores.add(storage);
    };
    for (const [name, t] of Object.entries(this._tables)) {
        checkItem(name, t, 't');
        check(Array.isArray(t.columns) && t.columns.length && t.columns.length <= 2048 &&
            Array.isArray(t.constraints) && Array.isArray(t.primaryKey) && t.primaryKey.length &&
            Number.isSafeInteger(t._nextSlotId) && Number.isSafeInteger(t._nextRowid) && t._nextRowid > 0);
        const slots = new Set(), names = new Set();
        for (const c of t.columns) {
            check(typeof c.name === 'string' && c.name.length && c.name.length <= 256 &&
                !['__pk__','__table__','__rowid__'].includes(c.name) &&
                typeof c.type === 'string' && Number.isSafeInteger(c.slotId) && c.slotId >= 1 &&
                c.slotId < t._nextSlotId && !slots.has(c.slotId) && !names.has(c.name));
            slots.add(c.slotId);
            names.add(c.name);
        }
        check(t.autoRowid ? (t.primaryKey.length === 1 && t.primaryKey[0] === '__rowid__') :
            t.primaryKey.every(k => names.has(k)));
        for (const c of t.constraints) check(['primary_key','unique'].includes(c.type) &&
            Array.isArray(c.columns) && c.columns.length && c.columns.every(k => names.has(k)));
    }
    for (const [name, i] of Object.entries(this._indexes)) {
        checkItem(name, i, 'i');
        check(this.getTable(i.table) && typeof i.unique === 'boolean' && Array.isArray(i.columns) &&
            i.columns.length && i.columns.every(c => this.getColumn(i.table, c.name)));
    }
};

/**
 * Ensure every column in every table has a stable integer slotId.
 * Tables created before columnar storage was introduced have no slotIds;
 * we assign them sequentially and save so the next startup is a no-op.
 */
Catalog.prototype._migrateSlotIds = function () {
    var dirty = false;
    var self  = this;
    Object.keys(this._tables).forEach(function (name) {
        var t = self._tables[name];
        var needsMigration = t.columns.some(function (c) { return !c.slotId; });
        if (needsMigration) {
            var nextId = 1;
            t.columns.forEach(function (c) { c.slotId = nextId++; c.active = true; });
            t._nextSlotId = nextId;
            dirty = true;
        } else if (!t._nextSlotId) {
            var maxId = 0;
            t.columns.forEach(function (c) { if ((c.slotId || 0) > maxId) maxId = c.slotId; });
            t._nextSlotId = maxId + 1;
        }
    });

};

// One immutable shard per table, containing all its index definitions.
// All new data and index generations must be durable before this root changes.
Catalog.prototype._markV2 = function () {
    const file = path.join(this._dbPath, 'catalog-v2');
    if (!fs.existsSync(file)) this._io.atomic(file,'2\\n');
};

Catalog.prototype.save = function () {
    if (this._deferred) return;
    this.validate();
    const refs = [];
    for (const name of this.listTables()) {
        const shard = [JSON.stringify(this._tables[name]), JSON.stringify(this.getTableIndexes(name))];
        refs.push(Pages.write(this._io, this._pages, shard));
    }
    if (this._revision && refs.length === this._refs.length && refs.every((r,i) => this._refs[i] === r)) return;
    const header = {v: 2, id: this._id, revision: this._revision + 1, shards: refs};
    const checksum = Pages.digest(this._io, JSON.stringify(header));
    this._io.atomic(this._catalogPath, JSON.stringify({...header, checksum}));
    this._revision = header.revision;
    this._refs = refs;
    this._markV2();
};

Catalog.prototype.compact = function () {
    return Pages.compact(this._pages, this._refs);
};

Catalog.prototype.renameTable = function (oldName, newName) {
    assertName(newName);
    const t = this.getTable(oldName);
    if (!t) throw Error('Table not found: ' + oldName);
    if (this.getTable(newName)) throw Error('Table already exists: ' + newName);
    for (const index of this.getTableIndexes(oldName)) index.table = newName;
    this._tables[newName] = {...t, name: newName};
    delete this._tables[oldName];
    this.save();
};

// ─── Tables ──────────────────────────────────────────────────────────────────

/**
 * @param {string}   name
 * @param {Array}    columns   [{name, type, notNull, defaultValue, primaryKey, autoIncrement}]
 * @param {Array}    [constraints]  [{type: 'primary_key'|'unique', columns: []}]
 */
Catalog.prototype.createTable = function (name, columns, constraints) {
    assertName(name);
    if (this._tables[name]) throw new Error('Table already exists: ' + name);
    constraints = constraints || [];

    // Determine primary key columns
    var pk = [];
    for (var i = 0; i < columns.length; i++) {
        if (columns[i].primaryKey) pk.push(columns[i].name);
    }
    // Table-level PRIMARY KEY constraint overrides column-level
    for (var j = 0; j < constraints.length; j++) {
        if (constraints[j].type === 'primary_key' && constraints[j].columns.length) {
            pk = constraints[j].columns;
        }
    }

    // Implicit rowid if no PK specified
    var autoRowid = pk.length === 0;
    if (autoRowid) pk = ['__rowid__'];

    // Assign stable slot IDs to each column so they can be persisted in separate files.
    var nextSlotId = 1;
    columns = columns.map(function (c) {
        return Object.assign({}, c, { slotId: nextSlotId++, active: true });
    });

    const reserved = this._io.protected || this.listTables().some(n => this._tables[n].storage === name) ||
        fs.existsSync(path.join(this._dbPath,'tables',name)) || fs.existsSync(path.join(this._dbPath,'tables',name+'.json'));
    this._tables[name] = {
        id: id(),
        storage: reserved ? id() : name,
        manifestRequired: !!this._deferred,
        name:        name,
        columns:     columns,
        primaryKey:  pk,
        autoRowid:   autoRowid,
        constraints: constraints,
        _nextRowid:  1,
        _nextSlotId: nextSlotId
    };
    this.save();
};

Catalog.prototype.dropTable = function (name, ifExists) {
    assertName(name);
    if (!this._tables[name]) {
        if (ifExists) return;
        throw new Error('Table not found: ' + name);
    }
    delete this._tables[name];
    // Cascade drop to indexes
    var self = this;
    Object.keys(this._indexes).forEach(function (iName) {
        if (self._indexes[iName].table === name) delete self._indexes[iName];
    });
    this.save();
};

Catalog.prototype.getTable = function (name) {
    return this._tables[name] || null;
};

Catalog.prototype.listTables = function () {
    return Object.keys(this._tables);
};

Catalog.prototype.getColumn = function (tableName, colName) {
    var t = this._tables[tableName];
    if (!t) return null;
    for (var i = 0; i < t.columns.length; i++) {
        if (t.columns[i].name === colName) return t.columns[i];
    }
    return null;
};

// Build replacements before changing the live catalog. Column names are
// metadata. Stable slot IDs and encoded index entries survive a rename.
Catalog.prototype.planColumnChange = function (tableName, oldName, newName) {
    const table = this.getTable(tableName);
    if (!table || !this.getColumn(tableName, oldName)) throw Error('Column not found: ' + oldName);
    const indexes = this.getTableIndexes(tableName);
    if (newName === null) {
        const referenced = table.primaryKey.includes(oldName) ||
            table.constraints.some(constraint => constraint.columns.includes(oldName)) ||
            indexes.some(index => index.columns.some(column => column.name === oldName));
        if (referenced) throw Error('Drop the dependent index or constraint before dropping column ' + oldName);
        if (table.columns.length === 1) throw Error('Cannot drop the last column');
        return {table: {...table, columns: table.columns.filter(column => column.name !== oldName)}, indexes: []};
    }
    if (!newName || this.getColumn(tableName, newName)) throw Error('Column already exists: ' + newName);
    const rename = name => name === oldName ? newName : name;
    return {
        table: {
            ...table,
            columns: table.columns.map(column => ({...column, name: rename(column.name)})),
            primaryKey: table.primaryKey.map(rename),
            constraints: table.constraints.map(constraint => ({...constraint, columns: constraint.columns.map(rename)}))
        },
        indexes: indexes.map(index => ({
            ...index, columns: index.columns.map(column => ({...column, name: rename(column.name)}))
        }))
    };
};

Catalog.prototype.applyColumnChange = function (change) {
    this._tables[change.table.name] = change.table;
    for (const index of change.indexes) this._indexes[index.name] = index;
    this.save();
};

/** Allocate the next rowid for a table. */
Catalog.prototype.nextRowid = function (tableName) {
    var t = this._tables[tableName];
    if (!t) throw new Error('Table not found: ' + tableName);
    if (!Number.isSafeInteger(t._nextRowid + 1)) throw Error('Row ID exhausted');
    return t._nextRowid++;
};

/** Bump _nextRowid if needed (e.g. after learning a max value from a scan). */
Catalog.prototype.bumpRowid = function (tableName, minNext) {
    var t = this._tables[tableName];
    if (t && t._nextRowid <= minNext) {
        const next = Number(minNext) + 1;
        if (!Number.isSafeInteger(next)) throw Error('Invalid row ID');
        t._nextRowid = next;
    }
};

// ─── Indexes ─────────────────────────────────────────────────────────────────

/**
 * @param {string}  name
 * @param {string}  tableName
 * @param {Array}   columns   [{name, desc}]
 * @param {boolean} unique
 */
Catalog.prototype.createIndex = function (name, tableName, columns, unique) {
    assertName(name);
    if (!this._tables[tableName]) throw new Error('Table not found: ' + tableName);
    if (this._indexes[name]) throw new Error('Index already exists: ' + name);
    this._indexes[name] = { id: id(), storage: id(), name: name, table: tableName, columns: columns, unique: !!unique };
    this.save();
};

Catalog.prototype.dropIndex = function (name, ifExists) {
    assertName(name);
    if (!this._indexes[name]) {
        if (ifExists) return;
        throw new Error('Index not found: ' + name);
    }
    delete this._indexes[name];
    this.save();
};

Catalog.prototype.getIndex = function (name) {
    return this._indexes[name] || null;
};

Catalog.prototype.getTableIndexes = function (tableName) {
    var self = this;
    return Object.keys(this._indexes)
        .filter(function (n) { return self._indexes[n].table === tableName; })
        .map(function (n) { return self._indexes[n]; });
};

/**
 * Return the columnar schema for a table: the slot descriptor for every column.
 * Used by ColumnarStore to know which column files to read/write.
 *
 * @param  {string} tableName
 * @returns {{ slots: Array<{id:number, name:string, type:string, active:boolean}> }}
 */
Catalog.prototype.getSchema = function (tableName) {
    var t = this._tables[tableName];
    if (!t) return { slots: [] };
    return {
        slots: t.columns.map(function (c) {
            return {
                id:     c.slotId || 0,
                name:   c.name,
                type:   c.type,
                active: c.active !== false
            };
        })
    };
};

Catalog.assertName = assertName;
Catalog.newId = id;
module.exports = Catalog;
