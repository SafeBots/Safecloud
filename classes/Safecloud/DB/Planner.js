'use strict';

const KC = require('./KeyCodec');
const {bytes, limit} = require('./Budget');

function successor(prefix) {
    for (let i = prefix.length - 1; i >= 0; i--) {
        const n = prefix.charCodeAt(i);
        if (n < 65535) return prefix.slice(0, i) + String.fromCharCode(n + 1);
    }
    return null;
}

// Bind parameter positions once, independent of boolean short-circuiting,
// traversal order of a query plan, number of matches or projection order.
function numberParams(ast) {
    let index = 0;
    function visit(node) {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'origin' && node.value === '?') node.paramIndex = index++;
        else for (const child of Object.values(node)) visit(child);
    }
    visit(ast);
    return ast;
}

function columnsUsed(ast, table) {
    const names = new Set();
    let star = false;
    function visit(node) {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'column_ref') {
            if (node.column === '*') star = true;
            else names.add(String(node.column).toLowerCase());
        } else for (const child of Object.values(node)) visit(child);
    }
    visit(ast);
    return star ? null : new Set(table.columns.filter(c => names.has(c.name.toLowerCase())).map(c => c.name));
}

function filters(table, where, params, evaluate) {
    const list = [];
    function compatible(column, v) {
        const sqlType = column.type.toUpperCase().split('(')[0];
        return (typeof v === 'number' && Number.isFinite(v) &&
            /^(INTEGER|INT|BIGINT|SMALLINT|TINYINT|REAL|DOUBLE|FLOAT|DECIMAL|NUMERIC)$/.test(sqlType)) ||
            (typeof v === 'string' && /^(TEXT|VARCHAR|CHAR|CLOB|STRING)$/.test(sqlType));
    }
    function add(column, op, node) {
        if (!node || !['number','bool','string','single_quote_string','double_quote_string','param','origin'].includes(node.type)) return;
        if (node.type === 'origin' && node.value !== '?') return;
        const v = evaluate(node, {}, params, {i:0});
        // SQL's mixed-type comparisons can be wider than an encoded range.
        if (compatible(column, v)) list.push({column, op, v});
    }
    function walk(node) {
        if (node?.type !== 'binary_expr') return;
        const {operator: op, left, right} = node;
        if (op === 'AND') { walk(left); walk(right); return; }
        if (left?.type !== 'column_ref') return;
        const column = table.columns.find(c => c.name === left.column);
        if (!column) return;
        if (['=','>','<','>=','<='].includes(op)) add(column, op, right);
        if (op === 'BETWEEN' && right?.value?.length === 2) {
            add(column, '>=', right.value[0]);
            add(column, '<=', right.value[1]);
        }
    }
    walk(where);
    return list;
}

function bounds(keys, conditions) {
    let prefix = '', score = 0;
    for (const key of keys) {
        const matches = conditions.filter(f => f.column.name === key);
        const eq = matches.find(f => f.op === '=');
        if (eq) {
            prefix += KC.encodeValue(eq.v);
            score += 2;
            continue;
        }
        let lo = prefix || null, hi = successor(prefix);
        for (const {op, v} of matches) {
            const bound = prefix + KC.encodeValue(v);
            if (op[0] === '>') {
                const start = op === '>' ? successor(bound) : bound;
                if (lo === null || start > lo) lo = start;
            } else {
                const end = op === '<' ? bound : successor(bound);
                if (hi === null || end < hi) hi = end;
            }
        }
        return {lo, hi, score: score + Number(matches.length > 0), exact:false};
    }
    return {lo:prefix, hi:successor(prefix), score, exact:true};
}

function outside(zone, {op,v}) {
    if (!zone) return false;
    const [min,max] = zone;
    switch (op) {
        case '=': return max < v || min > v;
        case '>': return max <= v;
        case '>=': return max < v;
        case '<': return min >= v;
        case '<=': return min > v;
        default: return false;
    }
}

// Returned bounds are candidate ranges. Every selected row is tested against
// the original predicate, including non-indexed and nullable conditions.
function *candidates(engine, tableName, where, params, evaluate, columns) {
    const table = engine._catalog.getTable(tableName);
    if (!table) throw Error('Table not found: ' + tableName);
    const store = engine._store(tableName);
    const terms = filters(table, where, params, evaluate);
    let best = bounds(table.primaryKey, terms), index = null;
    for (const i of engine._catalog.getTableIndexes(tableName)) {
        const range = bounds(i.columns.map(c => c.name), terms);
        if (range.score > best.score && !(best.exact && !index)) { best = range; index = i; }
    }
    const plan = engine.lastPlan = {
        table: tableName, access: best.score ? (index ? 'secondary' : 'primary') : 'scan',
        index: index?.name || null, examined:0, prunedPages:0, batches:0
    };
    if (index) {
        for (const entry of engine._idxStore(index.name).entries(best.lo, best.hi)) {
            const key = entry.value.pk;
            const value = store.get(key);
            if (!value) throw Error('Secondary index points at missing row');
            plan.examined++;
            yield {key, value};
        }
    } else if (best.exact) {
        const value = store.get(best.lo);
        if (value !== undefined) {
            plan.examined++;
            yield {key:best.lo, value};
        }
    } else {
        const numeric = terms.filter(f => typeof f.v === 'number');
        const skip = !store.zone || !numeric.length ? null : num =>
            numeric.some(f => outside(store.zone(f.column.slotId, num), f));
        for (const entry of store.entries(best.lo, best.hi, columns, skip, plan)) {
            plan.examined++;
            yield entry;
        }
    }
}

function bounded(iterable, max) {
    const result = [];
    let size = 0;
    for (const row of iterable) {
        size += bytes(row);
        if (size > max) throw limit('maxResultBytes');
        result.push(row);
    }
    return result;
}

function *matching(engine, table, predicate, params, evaluate) {
    for (const entry of candidates(engine, table, predicate, params, evaluate)) {
        if (!predicate || evaluate(predicate, entry.value, params, {i:0})) yield entry;
    }
}

function windowBounds(ast, params, evaluate) {
    const lv = ast.limit;
    let offset = 0, count = Infinity;
    if (lv) {
        const values = (Array.isArray(lv.value) ? lv.value : [lv]).map(e => Number(evaluate(e, {}, params, {i:0})));
        if (values.length === 1) [count] = values;
        else if (lv.seperator?.toLowerCase() === 'offset') [count,offset] = values;
        else [offset,count] = values;
        if (!Number.isSafeInteger(count) || !Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid LIMIT or OFFSET');
        if (count < 0) count = Infinity;
    }
    return {offset,count};
}

function *windowed(rows, ast, params, evaluate) {
    let {offset,count} = windowBounds(ast, params, evaluate);
    if (count === 0) return;
    for (const row of rows) {
        if (offset > 0) { offset--; continue; }
        yield row;
        if (--count === 0) break;
    }
}

function *filtered(engine, ast, params, lockMode, helpers) {
    const {evaluate, prefix} = helpers;
    const item = ast.from[0];
    const table = engine._catalog.getTable(item.table);
    if (!table) throw Error('Table not found: ' + item.table);
    const columns = columnsUsed(ast, table);
    for (const {key,value} of candidates(engine, item.table, ast.where, params, evaluate, columns)) {
        const row = prefix(value, item.as || item.table);
        if (ast.where && !evaluate(ast.where, row, params, {i:0})) continue;
        if (lockMode && engine._connId !== null) {
            const mode = lockMode === 'X' || lockMode === 'FOR UPDATE' ? 'X' : 'S';
            engine._lockMgr.acquire(engine._connId, item.table + ':' + key, mode);
        }
        yield row;
    }
}

function *project(engine, rows, ast, params) {
    for (const row of rows) yield engine._project([row], ast.columns, params, {i:0})[0];
}

function *batches(rows, plan) {
    let batch = [], size = 0;
    for (const row of rows) {
        batch.push(row);
        size += bytes(row);
        if (batch.length >= 256 || size >= 1024 * 1024) {
            plan().batches++;
            yield batch;
            batch = [];
            size = 0;
        }
    }
    if (batch.length) { plan().batches++; yield batch; }
}

function grouped(engine, rows, ast, params, helpers) {
    const {evaluate, alias, aggregates} = helpers;
    const groups = new Map();
    const aggs = [...new Set([...ast.columns.flatMap(col => aggregates(col.expr)), ...aggregates(ast.having)])];
    const max = engine._budget.limits.maxResultBytes;
    let memory = 0;
    const charge = n => { if ((memory += n) > max) throw limit('maxResultBytes'); };
    const create = first => {
        charge(bytes(first) + 128 * (1 + aggs.length));
        return {first, cells:aggs.map(a => ({count:0, value:null, seen:a.args?.distinct ? new Set() : null}))};
    };
    if (!ast.groupby?.length) groups.set('', create(null));
    const evalAt = (expr,row) => evaluate(expr,row,params,{i:0});
    for (const batch of batches(rows, () => engine.lastPlan)) {
        for (const row of batch) {
            const key = ast.groupby?.length ? JSON.stringify(ast.groupby.map(g => evalAt(g,row))) : '';
            if (!groups.has(key)) { charge(bytes(key)); groups.set(key, create(row)); }
            const group = groups.get(key);
            if (!group.first) group.first = row;
            for (let i = 0; i < aggs.length; i++) {
                const expr = aggs[i], state = group.cells[i], arg = expr.args?.expr;
                const v = !arg || arg.type === 'star' ? 1 : evalAt(arg,row);
                if (v == null) continue;
                if (state.seen) {
                    const id = KC.encodeValue(v);
                    if (state.seen.has(id)) continue;
                    charge(64 + bytes(id));
                    state.seen.add(id);
                }
                state.count++;
                switch (expr.name.toUpperCase()) {
                    case 'COUNT': break;
                    case 'SUM': case 'AVG': state.value = (state.value ?? 0) + Number(v); break;
                    case 'MIN': if (state.value === null || v < state.value) state.value = v; break;
                    case 'MAX': if (state.value === null || v > state.value) state.value = v; break;
                    default: throw Error('Unsupported streaming aggregate');
                }
            }
        }
    }
    const result = [];
    for (const {first,cells} of groups.values()) {
        const output = Object.create(null), context = Object.assign(Object.create(null), first);
        const values = aggs.map((a,i) => {
            const {value,count} = cells[i];
            const name = a.name.toUpperCase();
            return name === 'COUNT' ? count : name === 'AVG' && count ? value/count : value;
        });
        for (let i=0; i<aggs.length; i++) context[alias(aggs[i])] = values[i];
        for (const col of ast.columns) {
            const name = col.as || (col.expr.type === 'column_ref' ? col.expr.column : alias(col.expr));
            const pos = aggs.indexOf(col.expr);
            output[name] = pos >= 0 ? values[pos] : evalAt(col.expr,context);
            context[name] = output[name];
        }
        if (!ast.having || evalAt(ast.having,context)) result.push(output);
    }
    return result;
}

function select(engine, ast, params, lock, helpers) {
    if (ast.from?.length !== 1 || !ast.from[0].table || ast.from[0].expr || ast.distinct ||
        !Array.isArray(ast.columns) || ast._next || ast.with) return null;
    const aggregate = ast.groupby || helpers.hasAggr(ast.columns);
    if (!aggregate && ast.having) return null;
    if (aggregate && ast.columns.some(c => c.expr?.type !== 'column_ref' &&
        !(c.expr?.type === 'aggr_func' && /^(COUNT|SUM|AVG|MIN|MAX)$/i.test(c.expr.name)))) return null;
    const rows = filtered(engine, ast, params, lock, helpers);
    let output;
    if (aggregate) {
        output = grouped(engine, rows, ast, params, helpers);
        if (ast.orderby?.length) output = engine._orderBy(output, ast.orderby, params, {i:0});
    } else if (ast.orderby?.length) {
        const all = bounded(rows, engine._budget.limits.maxResultBytes);
        output = project(engine, engine._orderBy(all, ast.orderby, params, {i:0}), ast, params);
    } else output = project(engine, rows, ast, params);
    return windowed(output, ast, params, helpers.evaluate);
}
module.exports = {numberParams, candidates, matching, bounded, select, successor};
