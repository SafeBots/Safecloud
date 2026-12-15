'use strict';

const Catalog = require('./Catalog');
const KeyCodec = require('./KeyCodec');
const C = require('./PageCodec');
const result = (changes = 1) => ({rows: [], changes, lastInsertRowid: null});
function dictionary(input) {
    return Object.assign(Object.create(null), structuredClone(input));
}

// DDL publishes only once, at the catalog root. Changed data and indexes
// acquire fresh storage generations. A failure before root publication can
// leave an unreachable generation, never an active half-built index.
function publish(engine, change) {
    const catalog = engine._catalog;
    const tables = catalog._tables, indexes = catalog._indexes;
    const old = engine._stores;
    catalog._tables = dictionary(tables);
    catalog._indexes = dictionary(indexes);
    catalog._deferred = true;
    let publishing = false;
    engine._stores = Object.assign(Object.create(null), old);
    try {
        const value = change();
        catalog.validate();
        for (const store of Object.values(engine._stores)) store.flush();
        catalog._deferred = false;
        publishing = true;
        catalog.save();
        const live = new Set(Object.values(engine._stores));
        for (const store of Object.values(old)) if (!live.has(store)) store.release();
        return value;
    } catch (cause) {
        catalog._deferred = false;
        if (publishing) {
            engine._poisoned = true;
            throw Object.assign(Error('Schema change outcome unknown; reopen database', {cause}), {code:'COMMIT_UNKNOWN'});
        }
        for (const store of new Set([...Object.values(old),...Object.values(engine._stores)])) store.release();
        catalog._tables = tables;
        catalog._indexes = indexes;
        engine._stores = Object.create(null);
        throw cause;
    }
}

function rename(engine, pairs) {
    const catalog = engine._catalog;
    if (!pairs.length) throw Error('Missing table name');
    for (const [from, to] of pairs) {
        catalog.renameTable(from, to);
        if (engine._stores[from]) {
            engine._stores[to] = engine._stores[from];
            delete engine._stores[from];
        }
    }
    return result(pairs.length);
}

function typeName(def) {
    if (!def || !/^(INTEGER|INT|BIGINT|SMALLINT|TINYINT|REAL|DOUBLE|FLOAT|NUMERIC|DECIMAL|TEXT|VARCHAR|CHAR|BLOB|DATETIME|TIMESTAMP|DATE|BOOLEAN|BOOL)$/i.test(def.dataType) ||
        def.suffix?.length || def.scale != null) throw Error('Unsupported ALTER column type or modifier');
    if (def.length != null && (!Number.isInteger(def.length) || def.length < 1)) throw Error('Invalid type length');
    return def.dataType.toUpperCase() + (def.length ? '(' + def.length + ')' : '');
}

function converted(raw, column, coerce) {
    if (raw == null && column.notNull) throw Error('NOT NULL constraint failed: ' + column.name);
    if (raw == null) return null;
    const value = coerce(raw, column);
    if (value === null || !C.scalar(value) ||
        (typeof value === 'number' && (value !== Number(raw) || !String(raw).trim())) ||
        (typeof value === 'string' && column.length && [...value].length > column.length) ||
        (Buffer.isBuffer(raw) && typeof value === 'string' && !Buffer.from(value).equals(raw))) {
        throw Error('Unsupported ALTER conversion would lose data for ' + column.name);
    }
    return value;
}

function alter(engine, name, operations, coerce, evaluate, truncate = false) {
    const catalog = engine._catalog;
    const source = catalog.getTable(name);
    if (!source) throw Error('Table not found: ' + name);
    if (operations.length === 1 && operations[0].resource === 'table' && operations[0].action === 'rename') {
        return rename(engine, [[name, operations[0].table]]);
    }
    if (!truncate && (!operations.length || operations.some(op => op.resource !== 'column'))) throw Error('Unsupported ALTER TABLE operation');
    if (operations.length === 1 && ['drop','rename'].includes(operations[0].action)) {
        return engine._changeColumnName(name, operations[0]);
    }
    const original = structuredClone(source);
    const previous = engine._store(name);
    const columnsBySlot = new Map(original.columns.map(c => [c.slotId, c.name]));
    let count = 0;
    for (const op of operations) {
        if (!['add','change','modify'].includes(op.action) || op.first_after || op.unique || op.primary_key ||
            op.auto_increment || op.reference_definition || op.check || op.generated || op.collate) {
            throw Error('Unsupported ALTER TABLE operation');
        }
        const oldName = op.old_column?.column || op.column?.column;
        const nextName = op.column?.column;
        if (!nextName) throw Error('Missing column name');
        let column = catalog.getColumn(name, oldName);
        if (op.action === 'add') {
            if (column) continue; // Idempotent ADD for old Streams migrations.
            const table = catalog.getTable(name);
            column = {name: nextName, slotId: table._nextSlotId++, active: true, primaryKey: false,
                autoIncrement: false, defaultValue: null, notNull: false};
            table.columns.push(column);
        } else {
            if (!column) throw Error('Column not found: ' + oldName);
            if (oldName !== nextName) {
                catalog.applyColumnChange(catalog.planColumnChange(name, oldName, nextName));
                column = catalog.getColumn(name, nextName);
            }
        }
        column.type = typeName(op.definition);
        column.length = op.definition.length || null;
        if (column.autoIncrement && !/^(INT|INTEGER|BIGINT)(\(|$)/.test(column.type)) throw Error('Unsupported ALTER of auto-increment column');
        if (op.nullable) column.notNull = op.nullable.value.toLowerCase() === 'not null';
        if (catalog.getTable(name).primaryKey.includes(nextName)) column.notNull = true;
        if (op.default_val) {
            const expr = op.default_val.value;
            if (!['null','number','single_quote_string','double_quote_string','bool'].includes(expr?.type)) throw Error('Unsupported ALTER default');
            column.defaultValue = evaluate(expr, {}, [], {i:0});
        }
        if (column.defaultValue != null) column.defaultValue = converted(column.defaultValue, column, coerce);
        count++;
    }
    if (!count && !truncate) return result(0);
    const table = catalog.getTable(name);
    if (!truncate && operations.every(op => op.action === 'add')) {
        // A superset manifest is valid under the old schema, even if the
        // process dies before the new catalog is published.
        for (const c of table.columns) {
            if (columnsBySlot.has(c.slotId)) continue;
            if (c.notNull && c.defaultValue === null && previous.count()) throw Error('NOT NULL needs a default');
            previous.addColumn(c.slotId, c.defaultValue);
        }
        previous.updateSchema(catalog.getSchema(name));
        previous.flush();
        return result(count);
    }
    table.storage = Catalog.newId();
    table.manifestRequired = true;
    if (truncate) table._nextRowid = 1;
    delete engine._stores[name];
    const target = engine._store(name,true);
    const indexes = catalog.getTableIndexes(name);
    for (const index of indexes) {
        index.storage = Catalog.newId();
        delete engine._stores['__idx__' + index.name];
    }
    const constraints = table.constraints.filter(c => c.type === 'unique').map(c => ({keys:c.columns, seen:new Set()}));
    if (!truncate) for (const {key, value} of previous.iterate()) {
        const row = Object.create(null);
        for (const c of table.columns) {
            const before = columnsBySlot.get(c.slotId);
            row[c.name] = converted(before ? value[before] : c.defaultValue, c, coerce);
        }
        const pk = table.autoRowid ? key : KeyCodec.encodeTuple(table.primaryKey.map(col => row[col]));
        if (target.get(pk) !== undefined) throw Error('UNIQUE constraint failed after ALTER');
        for (const constraint of constraints) {
            const tuple = constraint.keys.map(k => row[k]);
            if (tuple.includes(null)) continue;
            const encoded = KeyCodec.encodeTuple(tuple);
            if (constraint.seen.has(encoded)) throw Error('UNIQUE constraint failed after ALTER');
            constraint.seen.add(encoded);
        }
        target.set(pk, row);
    }
    target.flush();
    for (const index of indexes) engine._idxStore(index.name);
    return result(count);
}

module.exports = {publish, rename, alter, result};
