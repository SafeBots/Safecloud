'use strict';
// Build a local image without a registry push. Docker selects an ephemeral
// loopback host port. The anonymous volumes belong to this disposable run.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const {until} = require('../support/cluster.cjs');
const docker = (...args) => execFileSync('docker', args, {
    encoding:'utf8', stdio:['ignore','pipe','inherit'], timeout:240000
}).trim();
async function main() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'sc-image-'));
    let id;
    try {
        const file = path.join(tmp,'id');
        docker('build','--iidfile',file,'.');
        const image = fs.readFileSync(file,'utf8').trim();
        assert.match(image,/^sha256:[0-9a-f]{64}$/);
        id = docker('run','--rm','--init','-d','--cap-drop=ALL','--security-opt=no-new-privileges',
            '-p','127.0.0.1::8080',image);
        const healthy = async () => {
            await until(()=>docker('inspect','--format','{{.State.Health.Status}}',id)==='healthy',60000);
            const address = docker('port',id,'8080/tcp');
            assert.match(address,/^127\.0\.0\.1:\d+$/);
            const url = 'http://'+address;
            const res = await fetch(url+'/Safecloud/health');
            assert.equal(res.status,200);
            const health = await res.json();
            assert.ok(health.signing);
            assert.match(health.jetAddress,/^0x[a-f0-9]{40}$/i);
            assert.equal((await fetch(url+'/developers/')).status,200);
            assert.equal((await fetch(url+'/desktop/index.html')).status,404);
            return {url, address:health.jetAddress};
        };
        const before = await healthy();
        assert.equal(docker('exec',id,'id','-u'),'1000');
        execFileSync(process.execPath,['tests/jet_transport_5.js',before.url],{timeout:60000,stdio:'pipe'});
        docker('restart','-t','10',id);
        const after = await healthy();
        assert.equal(after.address,before.address);
        console.log(JSON.stringify({image,nonroot:true,websocketRoundTrip:true,identitySurvivedRestart:true}));
    } finally {
        if (id) docker('stop','--time','10',id);
        fs.rmSync(tmp,{force:true,recursive:true});
    }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
