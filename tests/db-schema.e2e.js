'use strict';
// Exercise the actual Drop software and Q.IndexedDB upgrade path instead of
// testing a second, handwritten schema. All database state is in a fresh profile.
const assert = require('node:assert/strict');
const {cluster} = require('./support/cluster.cjs');
const {launch} = require('./browser-launcher.cjs');

async function run() {
    const c = cluster('sc-drop-schema-');
    let browser;
    try {
        const jet = await c.start(await c.create('jet'));
        browser = await launch();
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(jet.url + '/Drop');
        async function stats() {
            await page.waitForFunction(() => typeof window.Q?.Safecloud?.Drops?.getPaymentStats === 'function');
            return page.evaluate(async () => {
                const {tokens, totalWei} = await Q.Safecloud.Drops.getPaymentStats();
                return {tokens,totalWei};
            });
        }
        assert.deepEqual(await stats(), {tokens:0, totalWei:'0'});
        const schema = await page.evaluate(async () => {
            // The app above has already opened all five stores.
            function request(req) {
                return new Promise((resolve, reject) => {
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
            }
            const db = await request(indexedDB.open('Q.Safecloud.Drops'));
            try {
                const store = (name, write = false) => db.transaction(name, write ? 'readwrite' : 'readonly').objectStore(name);
                const definitions = Array.from(db.objectStoreNames, name => {
                    const s = store(name);
                    return [name, s.keyPath, s.autoIncrement,
                        Array.from(s.indexNames, key => [key, s.index(key).keyPath, s.index(key).unique])];
                });
                await request(store('chunks',true).add({cid:'chunk',data:'opaque'}));
                await request(store('lru',true).add({cid:'new',lastAccessed:100}));
                await request(store('lru',true).add({cid:'old',lastAccessed:50}));
                const earliest = await request(store('lru').index('lastAccessed').openCursor());
                const first = await request(store('log',true).add({op:'put',cid:'chunk'}));
                const second = await request(store('log',true).add({op:'get',cid:'chunk'}));
                const add = (tokenHash, line, max, redeemed) => request(store('tokens',true).add({
                    tokenHash, redeemed, token:{stm:{payer:'test',line,max}}
                }));
                // Production writes numeric 0 or 1 so the IndexedDB index can be used.
                await add('h1',1,'30',0);
                let duplicate;
                try { await add('h1',1,'9000',0); } catch (e) { duplicate = e.name; }
                await add('h2',1,'40',0);
                await add('h3',2,'19',0);
                await add('h4',2,'200',1);
                const pending = await request(store('tokens').index('redeemed').getAllKeys(IDBKeyRange.only(0)));
                await request(store('meta',true).put({key:'sample',value:'local'}));
                return {definitions, oldest:earliest.value.cid, sequence:second - first,
                    chunk:(await request(store('chunks').get('chunk'))).data,
                    meta:(await request(store('meta').get('sample'))).value, duplicate, pending};
            } finally { db.close(); }
        });
        assert.deepEqual(schema, {
            definitions:[
                ['chunks','cid',false,[]],
                ['log','seq',true,[['seq','seq',true]]],
                ['lru','cid',false,[['lastAccessed','lastAccessed',false]]],
                ['meta','key',false,[]],
                ['tokens','tokenHash',false,[['redeemed','redeemed',false]]]
            ], oldest:'old', sequence:1, chunk:'opaque', meta:'local', duplicate:'ConstraintError',
            pending:['h1','h2','h3']
        });
        assert.deepEqual(await stats(), {tokens:3,totalWei:'59'});
        await page.evaluate(async () => {
            const db = await new Promise((resolve,reject) => {
                const req = indexedDB.open('Q.Safecloud.Drops');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            try {
                await new Promise((resolve,reject) => {
                    const tx = db.transaction('tokens','readwrite');
                    const store = tx.objectStore('tokens');
                    const req = store.get('h3');
                    req.onsuccess = () => store.put({...req.result,redeemed:1});
                    tx.oncomplete = resolve;
                    tx.onabort = () => reject(tx.error);
                });
            } finally { db.close(); }
        });
        assert.deepEqual(await stats(), {tokens:2,totalWei:'40'});
        await page.reload();
        assert.deepEqual(await stats(), {tokens:2,totalWei:'40'});
        assert.deepEqual(errors, []);
        console.log('Drop IndexedDB stores, indexes, deduplication, cumulative ceilings, redemption and reload passed');
    } finally {
        await browser?.close();
        await c.close();
    }
}
run().catch(e => {console.error(e); process.exitCode=1;});
