'use strict';

const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const {spawn,execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const mysql = require('mysql2/promise');

const root = path.resolve(__dirname,'../..');
const native = process.argv.includes('--native');
const cli = native ? [path.join(root,'dist/native/safecloud-client'),'db'] :
    [process.execPath,path.join(root,'bin/client.js'),'db'];
const base = fs.mkdtempSync(path.join(os.tmpdir(),'safedb-client-php-'));
const token = path.join(base,'orders.token'), vault = path.join(base,'vault');
const config = ['--dir',vault,'--key-file',path.join(base,'vault.key')];
const app = ['--name','orders','--user','checkout','--role','admin','--token-file',token];
const command = (op,...extra) => JSON.parse(execFileSync(cli[0],[...cli.slice(1),op,...config,...extra],{encoding:'utf8'}));
let child, port;
async function start() {
    child = spawn(cli[0],[...cli.slice(1),'serve',...config,'--port','0','--login-port','0'],{
        cwd:base,stdio:['ignore','pipe','pipe']});
    let errors = '';
    child.stderr.on('data', c => errors += c);
    const lines = createInterface({input:child.stdout});
    const info = await new Promise((resolve,reject) => {
        const timer = setTimeout(()=>reject(Error('Timed out starting DBServer')),20000);
        lines.once('line',line=>{clearTimeout(timer);resolve(JSON.parse(line));});
        child.once('exit',()=>{clearTimeout(timer);reject(Error('Client exited: '+errors));});
    });
    assert.equal(info.host,'127.0.0.1');
    assert.ok(info.port>0 && info.loginPort>0 && info.port!==info.loginPort);
    port = info.port;
}
async function stop(signal='SIGTERM') {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const done = once(child,'exit');
    child.kill(signal);
    const [code,killed] = await done;
    if (signal === 'SIGTERM') assert.equal(code,0);
    else assert.equal(killed,signal);
    child = null;
}
function sql(password) {
    return mysql.createConnection({host:'127.0.0.1',port,user:'checkout',password,database:'orders'});
}
function read() { return fs.readFileSync(token,'utf8').trim(); }
function cliQuery(query) {
    // mysql reads private options from a file, not from argv or shell history.
    const defaults = path.join(base,'client.ini');
    fs.writeFileSync(defaults,'[client]\npassword='+read()+'\n',{mode:0o600});
    return execFileSync(process.env.SAFECLOUD_MYSQL || 'mysql', ['--defaults-file='+defaults,'--skip-ssl','-h','127.0.0.1',
        '-u','checkout','-P',String(port),'--batch','--skip-column-names','orders','-e',query],{encoding:'utf8'}).trim();
}
async function run() {
    const id = command('init','--name','orders').id;
    assert.match(id,/^[a-f0-9]{64}$/);
    assert.equal(command('issue',...app).user,'checkout');
    assert.equal(fs.statSync(token).mode & 0o777,0o600);
    const password = read();
    await start();
    const order = JSON.parse(execFileSync('php',[path.join(root,'examples/safedb/orders.php'),String(port),'checkout',token],{encoding:'utf8'}));
    assert.equal(Number(order.id),1);
    assert.equal(Number(order.amount),1250);
    assert.equal(order.item,"Alice's notebook ? 📓");
    assert.equal(cliQuery('SELECT COUNT(*) FROM purchases'),'1');
    console.log('PASS PHP PDO native prepares, Unicode, savepoint and COMMIT, MariaDB CLI');
    const s = await sql(password);
    await s.beginTransaction();
    await s.execute('UPDATE purchases SET amount=? WHERE id=?',[99,1]);
    await stop('SIGKILL');
    s.destroy();
    await start();
    assert.equal(cliQuery('SELECT amount FROM purchases WHERE id=1'),'1250');
    await stop();
    assert.equal(command('list')[0].id,id);
    command('issue',...app);
    assert.notEqual(password,read());
    await start();
    await assert.rejects(sql(password),/Access denied/);
    assert.equal(cliQuery('SELECT COUNT(*) FROM purchases'),'1');
    await stop();
    command('revoke','--user','checkout');
    await start();
    await assert.rejects(sql(read()),/Access denied/);
    await stop();
    for (const f of fs.readdirSync(vault,{recursive:true})) {
        const file=path.join(vault,f);
        if (fs.statSync(file).isFile()) {
            const data=fs.readFileSync(file);
            for (const marker of [password,read(),'purchases','notebook','checkout']) assert.equal(data.includes(marker),false);
        }
    }
    console.log('PASS '+(native?'native':'source')+' Client process, killed transaction, restart, rotation, revoke and disk privacy');
}
run().catch(e=>{ console.error(e);process.exitCode=1; }).finally(async()=>{
    await stop(); fs.rmSync(base,{recursive:true,force:true});
});
