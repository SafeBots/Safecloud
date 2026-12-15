'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const mysql = require('mysql2/promise');

async function freePort() {
    const socket = net.createServer();
    socket.listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    return port;
}

async function main() {
    const app = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mysql-jet-'));
    const repo = path.resolve(__dirname, '../..');
    const native = process.argv.includes('--native');
    let jet;
    let a;
    let b;
    let log = '';
    try {
        const host = '127.0.0.1';
        const port = await freePort();
        let httpPort;
        do { httpPort = await freePort(); } while (httpPort === port);
        const password = 'Fixture#Mysql!936';
        fs.mkdirSync(path.join(app, 'local'));
        fs.writeFileSync(path.join(app, 'local/app.json'), JSON.stringify({
            Safecloud: {
                ui: {mode: 'jet'}, node: {host, port: httpPort}, requirePayment: false,
                swarm: {enabled: false}, storage: {backend: 'indexeddb'}, apps: {enabled: false},
                db: {mysql: {host, port, password}}
            }
        }), {mode: 0o600});
        jet = spawn(native ? path.join(repo, 'dist/native/safecloud-jet') : process.execPath,
            native ? [] : [path.join(repo, 'bin/jet.js')],
            {cwd: app, env: {...process.env, SAFECLOUD_DIR: app}, stdio: ['ignore', 'pipe', 'pipe']});
        jet.stdout.on('data', bytes => { log += bytes; });
        jet.stderr.on('data', bytes => { log += bytes; });

        const connect = () => mysql.createConnection({host, port, password, user: 'fixture', connectTimeout: 500});
        for (let attempt = 0; !a && attempt < 60 && jet.exitCode === null; attempt++) {
            try { a = await connect(); } catch (error) {
                if (error.code !== 'ECONNREFUSED') throw error;
                await delay(100);
            }
        }
        assert.ok(a, 'Jet MySQL listener did not start');
        b = await connect();
        await a.query('CREATE TABLE fixture (id INTEGER PRIMARY KEY, amount INTEGER, label TEXT)');
        await a.query('ALTER TABLE fixture RENAME COLUMN label TO title');
        await a.query("INSERT INTO fixture VALUES (1, 10, 'visible')");
        await a.beginTransaction();
        await b.beginTransaction();
        await a.execute('UPDATE fixture SET amount = ? WHERE id = ?', [70, 1]);
        await b.execute('UPDATE fixture SET amount = ? WHERE id = ?', [90, 1]);
        assert.equal((await b.execute('SELECT amount FROM fixture WHERE id = ?', [1]))[0][0].amount, '90');
        await a.commit();
        await assert.rejects(b.commit(), {errno: 1213, sqlState: '40001'});
        const [rows] = await b.query('SELECT amount, title FROM fixture WHERE id = 1');
        assert.deepEqual(rows, [{amount: 70, title: 'visible'}]);
        console.log((native ? 'Native' : 'Source') + ' Jet MySQL: independent commits, prepared statements, conflict and column rename verified');
    } catch (error) {
        console.error(log);
        throw error;
    } finally {
        a?.destroy();
        b?.destroy();
        if (jet && jet.exitCode === null && jet.signalCode === null) {
            const exited = once(jet, 'exit');
            jet.kill();
            await exited;
        }
        fs.rmSync(app, {recursive: true, force: true});
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
