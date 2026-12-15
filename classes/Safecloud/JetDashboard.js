'use strict';

// Visibility applies to aggregate telemetry. It never grants a network role,
// changes binding, enables key custody, or prevents a visitor opening /Drop.
const fs = require('node:fs');
const path = require('node:path');
const {save} = require('./OperatorFile');

function visibility(value) {
    if (!['public','private'].includes(value)) throw Error('Dashboard visibility must be public or private');
    return value;
}

function flags(argv) {
    let dashboard, manage = false;
    for (let i = 0; i < argv.length; i++) {
        const x = argv[i];
        if (x === '--manage') { manage = true; continue; }
        let value;
        if (x === '--dashboard') value = argv[++i];
        else if (x.startsWith('--dashboard=')) value = x.slice(12);
        else if (x === '--private-dashboard' || x === '--private') value = 'private';
        else if (/^--(?:dashboard|manage|private)/.test(x)) throw Error('Expected --dashboard public|private or --manage');
        else continue;
        if (dashboard !== undefined) throw Error('Choose one --dashboard setting');
        dashboard = visibility(value);
    }
    return {dashboard,manage};
}

function read(file) {
    let s;
    try { s = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    if (!s.isFile() || s.size > 512) throw Error('Invalid dashboard settings file');
    const data = JSON.parse(fs.readFileSync(file,'utf8'));
    if (!data || data.version !== 1) throw Error('Unrecognized dashboard settings');
    return visibility(data.dashboard);
}

function policy(config,options={},configPath) {
    const ui = config.ui;
    if (ui !== undefined && (!ui || typeof ui !== 'object' || Array.isArray(ui))) throw Error('Invalid Safecloud.ui');
    const forced = options.dashboard !== undefined ? visibility(options.dashboard)
        : ui && Object.hasOwn(ui,'dashboard') ? visibility(ui.dashboard) : undefined;
    const file = configPath && path.join(path.dirname(configPath),'jet-dashboard.json');
    const saved = file && !forced ? read(file) : undefined;
    let mode = forced || saved || (ui?.mode === 'local' || config.network?.mode === 'private' ? 'private' : 'public');
    const advertising = require('./NetworkStats').enabled(config)
        || require('./Registration/Protocol').managed(config);
    // Do not silently continue publishing reports or requesting public leases.
    if (mode === 'private' && advertising) {
        throw Error('Private dashboard requires disabling Safecloud.networkStats.enabled and Safecloud.jetRegistration.enabled first');
    }
    const locked = forced ? 'Set at startup. Remove the explicit CLI or configuration setting and restart to edit here.'
        : advertising ? 'Disable public statistics sharing and managed registration before changing visibility.'
        : !file ? 'This host manages its own configuration.' : '';
    const listeners = new Set();
    return {
        get mode() { return mode; },
        get public() { return mode === 'public'; },
        locked,
        onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        set(next) {
            visibility(next);
            if (locked) throw Error(locked);
            if (next === mode) return;
            save(file,{version:1,dashboard:next});
            mode = next;
            for (const fn of listeners) fn();
        }
    };
}

const fields = ['clients','activeAccounts','drops','capacityBytes','storedBytes','bytesPushed','bytesServed'];
const ranges = {
    '5m': [5000,60],
    '1h': [60000,60],
    '24h': [900000,96]
};

function bounded(n,max=Number.MAX_SAFE_INTEGER) {
    return Number.isFinite(n) ? Math.max(0,Math.min(max,Math.trunc(n))) : 0;
}

function measure(opts,traffic,elapsed) {
    const live = Object.values(opts.jets?.drops || {}).filter(
        d => d && !d._local && !d.offlineSince && d.socket && d.socket.connected !== false);
    const dropSockets = new Set(live.map(d => d.socket));
    let capacityBytes = 0, storedBytes = 0;
    for (const d of live) {
        const capacity = bounded(Number(d.storage?.GB) * 1073741824,65536 * 1073741824);
        capacityBytes = bounded(capacityBytes + capacity);
        storedBytes = bounded(storedBytes + bounded(Number(d.used),capacity));
    }
    // Count sockets on the storage namespace, excluding the ones serving
    // Drops. A person can open multiple connections or have none at all.
    const sockets = opts.sockets?.();
    let clients = null;
    if (sockets instanceof Map) {
        clients = 0;
        for (const connection of sockets.values()) {
            if (connection.connected !== false && !dropSockets.has(connection)) clients++;
        }
    }
    const accounts = opts.accounts?.();
    return {
        version:opts.version, online:true, clients,
        activeAccounts:Number.isSafeInteger(accounts) && accounts >= 0 ? accounts : null,
        drops:live.length, capacityBytes, storedBytes,
        bytesPushed:bounded(traffic.bytesPushed), bytesServed:bounded(traffic.bytesServed),
        uptimeSeconds:bounded(elapsed / 1000),
        signing:!!opts.signing?.(), requiresPayment:!!opts.requiresPayment?.(),
        paymentsConfigured:!!opts.payments?.()
    };
}

// Each range keeps only one aggregate per bucket, sampled independently of
// page views. No addresses, user IDs, object names or per-Drop data are kept.
function monitor(get,access,now=Date.now,mesh=null) {
    const buckets = Object.fromEntries(Object.keys(ranges).map(k => [k,[]]));
    let base = {bytesPushed:0, bytesServed:0};
    function reset() {
        for (const a of Object.values(buckets)) a.length = 0;
        // The new public series must not include traffic from a private period.
        base = get();
    }
    function snapshot() {
        const total = get();
        return {...total, bytesPushed:bounded(total.bytesPushed - base.bytesPushed),
            bytesServed:bounded(total.bytesServed - base.bytesServed)};
    }
    function sample() {
        const at = now();
        const totals = snapshot();
        const point = {at};
        for (const key of fields) point[key] = totals[key] ?? null;
        for (const [key,[interval,max]] of Object.entries(ranges)) {
            const rows = buckets[key], last = rows.at(-1);
            if (last && last.at > at) rows.length = 0;
            if (rows.length && Math.floor(last.at / interval) === Math.floor(at / interval)) rows.pop();
            rows.push(point);
            while (rows.length > max + 1 || rows[0]?.at < at - interval * max) rows.shift();
        }
    }
    sample();
    const changed = access.onChange(() => { reset(); sample(); });
    const timer = setInterval(sample,5000);
    timer.unref();
    return {
        sample,
        close() { clearInterval(timer); changed(); },
        current(operator=false) {
            const totals = snapshot();
            const {version,online,requiresPayment,paymentsConfigured,signing} = totals;
            const dashboard = access.mode;
            if (!operator && !access.public) return {version,online,requiresPayment,paymentsConfigured,signing,dashboard};
            return {...totals,dashboard,at:now(),...(operator&&mesh?{mesh:mesh()}:{})};
        },
        history(range,operator=false) {
            if ((!operator && !access.public) || typeof range !== 'string' || !Object.hasOwn(ranges,range)) return null;
            const [interval,max] = ranges[range], at = now();
            return {range,interval,at,points:buckets[range].filter(row => row.at >= at-interval*max && row.at <= at).map(row=>({...row}))};
        },
        settings(editable=true) {
            return {dashboard:access.mode,locked:editable ? access.locked : 'Read-only operational dashboard. Ask the operator to change visibility.'};
        },
        change(value) { access.set(value); return this.settings(); }
    };
}

module.exports = {flags,visibility,policy,measure,monitor,ranges};
