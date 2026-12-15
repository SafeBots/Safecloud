'use strict';
// Compatibility boundaries of the Tier 1 log, subscriptions and live messages.
// This runs the supported signed service, using two real, local browser profiles.
const assert = require('node:assert/strict');
const {setup} = require('./sdk-live.cjs');
const {native} = require('../support/cluster.cjs');

async function main() {
    const {a,b,errors,login,close,start,stop} = await setup();
    try {
        await Promise.all([login(a),login(b)]);
        await a.evaluate(async () => {
            await room.create({type:'Streams/chat',title:'Collaboration'});
            await room.setAccess({ofUserId:'bob',readLevel:35,writeLevel:20,adminLevel:0},1);
        });
        // No ambient cookie or URL identity. Show the older API's read
        // formats side by side with a supported, authenticated SDK query.
        const report = await b.evaluate(async () => {
            const {streamName,publisherId} = room.resource;
            const resource = new URLSearchParams({publisherId,streamName}).toString();
            const rows = [];
            for (const prefix of ['/Streams','/action.php/Streams']) {
                const statuses = {};
                for (const [name,path] of Object.entries({
                    single:'/message?'+resource+'&ordinal=1',
                    ascending:'/messages?'+resource+'&after=0&limit=10&ascending=1',
                    range:'/messages?'+resource+'&min=1&max=20',
                    epoch:'/epoch',
                    signedOutPage:'/messages?'+resource+'&after=0&limit=10'
                })) {
                    const r = await fetch(prefix+path,{credentials:'omit'});
                    statuses[name] = r.status;
                }
                rows.push(statuses);
            }
            return rows;
        });
        assert.deepEqual(report[0],report[1]);
        assert([401,403].includes(report[0].signedOutPage));
        console.log('PASS both HTTP prefixes require an authorized reader for this private stream');
        console.log('Legacy read formats without a session',JSON.stringify(report[0]));
        const read = p=>p.evaluate(()=>room.read());
        const msg = (p,content)=>p.evaluate(async content=>(await room.post({
            type:'Streams/chat/message', content
        })).message,content);

        const first = await msg(b,'One');
        assert.equal(first.byUserId,'bob');
        assert.equal(first.publisherId,'alice');
        assert.equal(first.ordinal,1);
        assert.equal((await read(a)).version,3);
        assert.equal((await read(a)).messageCount,1);
        console.log('PASS distinct publisher and author, version 3 and ordinal 1 after one append');
        const follow = (p,join,cursor)=>p.evaluate(async ({join,cursor})=>{
            window.deliveries=[];
            window.signals=[];
            window.fail=[];
            window.live=await room.watch(rows=>deliveries.push(...rows),{
                join,cursor,onEphemeral:row=>signals.push(row),onError:e=>fail.push(e.status)
            });
        },{join,cursor});
        const connected = p=>p.waitForFunction(()=>live.connected());
        await follow(b,false);
        await b.waitForFunction(()=>fail.includes(403));
        assert.equal(await b.evaluate(()=>live.connected()),false);
        await b.evaluate(()=>live.stop());
        console.log('PASS writing a message by itself creates no durable live subscription');
        await follow(a,true);
        await follow(b,true);
        await Promise.all([connected(a),connected(b)]);
        assert.equal((await read(b)).version,5);
        assert.equal((await read(b)).messageCount,1);
        await b.evaluate(()=>live.ephemeral({cursor:3}));
        await a.waitForFunction(()=>signals.length===1);
        assert.deepEqual(await a.evaluate(()=>signals[0].payload),{cursor:3});
        assert.equal((await read(b)).version,5);
        const second=await msg(a,'Two');
        for(const p of [a,b]){
            await p.waitForFunction(()=>deliveries.length===2);
            assert.deepEqual(await p.evaluate(()=>deliveries),[first,second]);
        }
        console.log('PASS durable joins update the version only, typing is transient, both readers receive two verified rows');
        const cursor = await b.evaluate(()=>{const c=live.cursor();live.stop();return c;});
        await a.evaluate(()=>live.stop());
        assert.deepEqual(cursor,{after:2,hash:second.hash});
        const third=await msg(a,'Three');
        await stop();
        await start();
        await Promise.all([login(a),login(b)]);
        await follow(b,false,cursor);
        await connected(b);
        assert.deepEqual(await b.evaluate(()=>deliveries),[third]);
        const page=await b.evaluate(async()=>{
            const head=await room.query({limit:1});
            const rest=await room.query({cursor:head.cursor,limit:4});
            return [head,rest];
        });
        assert.deepEqual(page[0].messages,[first]);
        assert.equal(page[0].more,true);
        assert.deepEqual(page[1].messages,[second,third]);
        assert.equal(page[1].more,false);
        assert.equal(page[1].messages[0].prev_hash,first.hash);
        assert.equal(page[1].messages[1].prev_hash,second.hash);
        console.log('PASS subscription survived Jet restart, a verified cursor repaired the gap, two forward pages link correctly');
        await b.evaluate(async()=>room.leave((await room.read()).version));
        await b.waitForFunction(()=>!live.connected());
        assert.equal((await read(b)).messageCount,3);
        const fourth=await msg(a,'Four');
        const after=await b.evaluate(async()=>room.query({cursor:live.cursor()}));
        assert.deepEqual(after.messages,[fourth]);
        assert.deepEqual(await b.evaluate(()=>deliveries),[third]);
        console.log('PASS signed leave stops live delivery, preserves authorized history and creates no system message');
        assert.deepEqual(errors,[]);
        console.log('PASS Tier 1 boundary checks on '+(native?'packaged':'source')+' Jet');
    } finally {await close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
