'use strict';

const MySQLServer = require('./MySQLServer');
const {check, nameOK} = require('./DatabaseManager');

function checkTables(node) {
    if (!node || typeof node !== 'object') return;
    // A connection has one active catalog. Even an authorized second tenant
    // requires USE, which closes the old session and invalidates statements.
    if (node.db != null || node.schema != null || node._next || (Object.hasOwn(node,"with") && node.with) || node.window ||
        node.into?.position || node.type === 'union') throw Error('Cross-database or compound SQL is unsupported');
    for (const child of Object.values(node)) checkTables(child);
}

function denied() { throw Object.assign(Error('Unsupported Client database statement'),{mysqlCode:1064,sqlState:'42000'}); }

// No SQL endpoint is mounted at a Jet. The privileged manager is constructed
// by a Client and never sent over the wire. The legacy Jet listener retains
// its distinct single operational database.
class DBServer extends MySQLServer {
    constructor(manager, {host='127.0.0.1',port=0}={}) {
        if (!['127.0.0.1','::1'].includes(host)) throw Error('Client MySQL requires loopback');
        super(null, {host,port,access:manager});
    }

    _wireLogin(input, connection) {
        const identity = this._access.authenticate(input);
        connection.account = identity.account;
        connection.user = identity.user;
        this._switchTenant(connection, identity.name);
        return identity.method;
    }

    _switchTenant(connection, name) {
        check(!connection.session?.inTransaction);
        const tenant = this._access.require(connection.account, name, 'read');
        const db = this._access.database(name);
        const session = db.openSession({isolation:connection.sessionIsolation});
        connection.session?.close();
        connection.session = session;
        connection.tenant = tenant;
        connection.lastInsertId = connection.lastRowCount = connection.foundRows = 0;
        connection.nextIsolation = null;
        connection.clearStatements();
        this._dbName = name;
        this._db = db;
    }

    _scope(sql, c, preparing=false, params=[]) {
        if (/__sc_internal_/i.test(sql)) denied();
        const manager = this._access;
        const account = manager.live(c.account);
        const requireRole = permission => check(manager.require(c.account, this._dbName, permission) === c.tenant);
        requireRole('read');
        const match = /^(USE|CREATE\s+DATABASE|DROP\s+DATABASE)\s+(\x60?)([a-z][a-z0-9_]{0,47})\2$/i.exec(sql);
        if (match) {
            const op = match[1].toUpperCase(), name = match[3];
            check(!preparing && !c.session.inTransaction && nameOK(name));
            if (op === 'USE') this._switchTenant(c,name);
            else {
                check(account.manage);
                if (op.startsWith('CREATE')) manager.create(name,{owner:c.account});
                else {
                    check(name !== this._dbName);
                    manager.require(c.account,name,'admin');
                    manager.drop(name);
                }
            }
            return {ok:true};
        }
        if (/^SHOW\s+DATABASES$/i.test(sql)) {
            return {rows:manager.allowed(c.account).map(Database => ({Database}))};
        }
        if (/^(?:SHOW|DESC|DESCRIBE)\s/i.test(sql)) {
            check(!/[;]|\.\s*\w|(?:FROM|IN)\s+\S+\s+(?:FROM|IN)\s/i.test(sql));
            const spec = /^SHOW\s+(?:FULL\s+)?TABLES\s+(?:FROM|IN)\s+\x60?(\w+)\x60?/i.exec(sql);
            if (spec) check(spec[1] === this._dbName);
            return;
        }
        if (/^(?:BEGIN\b|START\s+TRANSACTION\b|COMMIT\b|ROLLBACK\b|SAVEPOINT\b|RELEASE\s+SAVEPOINT\b)/i.test(sql)) {
            check(!sql.includes(';'));
            return;
        }
        if (/^SET\s/i.test(sql)) {
            if (/^SET\s+(?:(?:SESSION\s+|@@(?:SESSION\.)?)?(?:AUTOCOMMIT|TRANSACTION(?:_ISOLATION)?|TX_ISOLATION)\b[^;]*|NAMES\s+['"]?utf8(?:mb[34])?['"]?(?:\s+COLLATE\s+\w+)?|(?:SESSION\s+)?(?:SQL_MODE|TIME_ZONE|CHARACTER_SET_RESULTS)\s*=\s*['"][^;'"]*['"])$/i.test(sql)) return;
            denied();
        }
        if (/^SELECT\s+@@/i.test(sql)) {
            check(!/[;]|\bFROM\b/i.test(sql));
            return;
        }
        if (/^SELECT\s+(?:DATABASE|VERSION|USER|CURRENT_USER|CONNECTION_ID|FOUND_ROWS|LAST_INSERT_ID|ROW_COUNT)\s*\(\s*\)(?:\s+AS\s+\w+)?$/i.test(sql)) return;
        if (/^SELECT\b[\s\S]+\bFROM\s+\x60?information_schema\x60?\s*\./i.test(sql)) {
            if (preparing) return;
            return {rows:c.session.metadata(sql,params,this._dbName,manager.allowed(c.account))};
        }
        const parsed = c.session._parse(c.session._preprocessSQL(sql.replace(/\s+FOR\s+(?:UPDATE|SHARE)\s*$/i,'')));
        checkTables(parsed);
        if (parsed.type === 'select') {
            if (parsed.locking_read || /\s+FOR\s+(?:UPDATE|SHARE)\s*$/i.test(sql)) requireRole('write');
        } else if (['insert','update','delete'].includes(parsed.type)) {
            requireRole('write');
            if (parsed.orderby || parsed.limit || parsed.table?.length > 1 || parsed.from?.length > 1) denied();
        } else if (['create','drop','alter','rename','truncate'].includes(parsed.type)) {
            requireRole('admin');
            if (['create','drop'].includes(parsed.type) && !['table','index'].includes(parsed.keyword)) denied();
        } else denied();
    }
}
module.exports = DBServer;
