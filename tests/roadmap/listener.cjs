'use strict';
// End-to-end startup, using real TLS on loopback and a disposable certificate.
const fs = require('node:fs'), path = require('node:path');
const assert = require('node:assert/strict'), https = require('node:https');
const {execFileSync} = require('node:child_process');
const {cluster, native, until} = require('../support/cluster.cjs');

async function main() {
    const c = cluster('safecloud-listen-');
    const config = path.join(c.dir, 'Jet settings.json');
    const key = path.join(c.dir, 'test.key'), cert = path.join(c.dir, 'test.crt');
    async function rejected(args, reason) {
        const n = c.processFor('jet', args, c.dir);
        await until(() => n.child.exitCode !== null || n.log.includes('Jet listening on'), 12000);
        assert.doesNotMatch(n.log, /Jet listening on/);
        assert.notEqual(n.child.exitCode, 0);
        assert.match(n.log, reason);
        assert.doesNotMatch(n.log, /do-not-log-this-value/);
    }
    try {
        const args = ['--config', config, '--port', '0'];
        await rejected(args, /Unable to read Jet configuration/);
        await rejected(['--config'], /Missing value/);
        await rejected(['--port', '8103invalid'], /Invalid port/);
        fs.writeFileSync(config, '{"secret":"do-not-log-this-value", "Q":', {mode:0o600});
        await rejected(args, /Invalid Jet configuration/);
        function configure(tls) {
            fs.writeFileSync(config, '// Listener profile\n' + JSON.stringify({
                Q:{node:{https:tls}}, Safecloud:{swarm:{enabled:false},apps:{enabled:false}}
            }));
        }
        for (const tls of [true, null, {key}, {key, cert}]) {
            configure(tls);
            await rejected(args, /HTTPS requires|Unable to initialize Jet HTTPS/);
        }
        execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
            '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1',
            '-keyout',key,'-out',cert], {stdio:'ignore'});
        // Wallet auto-generation writes to local/app.json — create the directory
        // so it can persist the generated key (otherwise signing stays false).
        fs.mkdirSync(path.join(c.dir, 'local'), {recursive: true, mode: 0o700});
        const n = c.processFor('jet', args, c.dir);
        const port = await until(() => n.log.match(/Jet listening on 127\.0\.0\.1:(\d+)/)?.[1]);
        const result = await new Promise((resolve, reject) => {
            https.get({hostname:'127.0.0.1', port, path:'/Safecloud/health',
                agent:false, ca:fs.readFileSync(cert), signal:AbortSignal.timeout(5000)}, r => {
                let data = '';
                const authorized = r.socket.authorized;
                const protocol = r.socket.getProtocol();
                r.on('data', chunk => data += chunk);
                r.on('end', () => resolve({code:r.statusCode, authorized, protocol, data}));
            }).on('error', reject);
        });
        assert.equal(result.code, 200);
        assert.equal(result.authorized, true);
        assert.match(result.protocol, /^TLSv1\.[23]$/);
        assert.ok(JSON.parse(result.data).signing);
        await assert.rejects(fetch('http://127.0.0.1:'+port+'/Safecloud/health', {signal:AbortSignal.timeout(2000)}));
        await c.stop(n);
        console.log(JSON.stringify({native, protocol:result.protocol, trusted:true,
            rejectedConfigurations:8, plaintextFallback:false, implicitLoopback:true}));
    } finally { await c.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
