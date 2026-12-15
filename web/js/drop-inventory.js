'use strict';
// Encrypted copies for an authorized Drop transfer. The caller checks the Jet
// proof, window, origin and user consent. The source side also runs in the
// cached recovery page without Q or a network connection.
(() => {
    const NAME = 'Q.Safecloud.Drops';
    const PAGE = 1024 * 1024, MAX_ITEM = 4 * PAGE, LIMIT = 8;
    const COPY = Symbol.for('Safecloud.DropInventory.copyOnly.v1');
    const fields = ['cid', 'iv', 'ciphertext', 'tag'];
    const isCID = s => typeof s === 'string' && /^bafkrei[a-z2-7]{52}$/.test(s);
    const invalid = () => { throw Error('Invalid encrypted Drop chunk.'); };

    // Avoid creating a database in an empty or partitioned frame, including
    // browsers that do not implement IDBFactory.databases().
    async function open(factory) {
        if (factory.databases && !(await factory.databases()).some(d => d.name === NAME)) return null;
        return new Promise((resolve, reject) => {
            const request = factory.open(NAME);
            let missing = false;
            request.onupgradeneeded = () => {
                missing = true;
                request.transaction.abort();
            };
            request.onerror = event => {
                event.preventDefault();
                if (missing) resolve(null);
                else reject(request.error);
            };
            request.onsuccess = () => {
                const db = request.result;
                if (!['chunks', 'lru', 'meta'].every(name => db.objectStoreNames.contains(name))) {
                    db.close();
                    resolve(null);
                    return;
                }
                db.onversionchange = () => db.close();
                resolve(db);
            };
        });
    }

    // Read one snapshot per call, never an open transaction across a message
    // boundary. Check only for the inventory marker, never read passkey records.
    async function inspect(factory, operation) {
        let db;
        try {
            // An explicitly denied handle must not fall back to an unrelated
            // browser storage partition.
            db = await open(factory === undefined ? window.indexedDB : factory);
            if (!db) return null;
            return await new Promise((resolve, reject) => {
                const tx = db.transaction(['chunks','lru','meta'], 'readonly');
                const marker = tx.objectStore('meta').getKey('reservationStore');
                let value = null;
                tx.oncomplete = () => resolve(value);
                tx.onabort = () => reject(tx.error);
                marker.onsuccess = () => {
                    if (marker.result) operation(tx, v => { value = v; });
                };
            });
        } catch (_) {
            throw Error('Cannot read this Drop’s storage.');
        } finally {
            db?.close();
        }
    }

    function summary(factory) {
        return inspect(factory, (tx, finish) => {
            // The LRU table accounts for the IV, ciphertext and tag of every
            // stored chunk. Only that small record needs to enter memory.
            const total = {chunks:0, bytes:0, protectedBytes:0};
            const now = Math.floor(Date.now()/1000);
            const count = tx.objectStore('chunks').count();
            const scan = tx.objectStore('lru').openCursor();
            scan.onsuccess = () => {
                const cursor = scan.result;
                if (!cursor) {
                    if (count.result !== total.chunks) tx.abort();
                    else finish(total);
                    return;
                }
                const row = cursor.value;
                if (!isCID(row.cid) || !Number.isSafeInteger(row.size) || row.size < 28 ||
                    !Number.isSafeInteger(total.bytes + row.size) || !Array.isArray(row.leases || [])) {
                    tx.abort();
                    return;
                }
                total.chunks++;
                total.bytes += row.size;
                if (row.leases?.some(lease => lease?.until > now)) total.protectedBytes += row.size;
                cursor.continue();
            };
        });
    }

    // Reject malformed encodings before dispatch to Q. CIDv1 in Safecloud
    // commits to ciphertext || tag. The IV is compared separately on replay.
    function decoded(s, limit) {
        if (typeof s !== 'string' || s.length > 4*Math.ceil(limit/3) || s.length % 4) invalid();
        let raw;
        try { raw = atob(s); } catch (_) { invalid(); }
        if (raw.length > limit || btoa(raw) !== s) invalid();
        return raw.length;
    }
    function sizeOf(item) {
        if (!isCID(item.cid) || decoded(item.iv,12) !== 12 || decoded(item.tag,16) !== 16) invalid();
        return decoded(item.ciphertext,MAX_ITEM-28)+28;
    }

    // Up to 8 records and 1 MiB decoded per page. A larger record can travel
    // alone, up to 4 MiB including its IV and authentication tag. Advance
    // "after" only after the receiver confirms the entire page.
    async function batch(factory, after = null) {
        if (after !== null && !isCID(after)) throw Error('Invalid Drop checkpoint.');
        const page = await inspect(factory, (tx, finish) => {
            const items = [];
            let bytes = 0;
            const lower = after === null ? null : IDBKeyRange.lowerBound(after, true);
            const scan = tx.objectStore('chunks').openCursor(lower);
            scan.onsuccess = () => {
                const cursor = scan.result;
                if (!cursor || items.length === LIMIT ||
                    (items.length && bytes + cursor.value.size > PAGE)) {
                    finish({items, next:items.at(-1)?.cid || null, done:!cursor});
                    return;
                }
                const {cid, iv, ciphertext, tag, size} = cursor.value;
                const item = {cid, iv, ciphertext, tag};
                try {
                    if (cursor.key !== cid || sizeOf(item) !== size) invalid();
                } catch (_) {
                    tx.abort();
                    return;
                }
                items.push(item);
                bytes += size;
                cursor.continue();
            };
        });
        if (!page) throw Error('No saved Drop at this address.');
        return page;
    }

    async function receive(items) {
        if (!Array.isArray(items) || items.length > LIMIT) throw Error('Invalid Drop batch.');
        let bytes = 0;
        const chunks = [];
        for (const item of items) {
            if (!item || typeof item !== 'object' || Array.isArray(item) ||
                Object.keys(item).length !== fields.length || !fields.every(k => Object.hasOwn(item,k))) invalid();
            // Snapshot only the four wire fields before any asynchronous work.
            const {cid, iv, ciphertext, tag} = item;
            const copy = {cid, iv, ciphertext, tag};
            bytes += sizeOf(copy);
            if ((chunks.length && cid <= chunks.at(-1).cid) || (items.length > 1 && bytes > PAGE)) {
                throw Error('Invalid Drop batch.');
            }
            chunks.push(copy);
        }
        if (!chunks.length) return {chunks:0, bytes:0, added:0};
        const drops = window.Q?.Safecloud?.Drops;
        if (!drops?.put) throw Error('Start the receiving Drop first.');
        try {
            // put() verifies SHA-256, checks capacity and reads the committed
            // rows back while still holding its normal serialized write queue.
            const result = await drops.put(chunks, {[COPY]:true});
            if (result.results.length !== chunks.length || !Number.isInteger(result.added) ||
                result.added < 0 || result.added > chunks.length ||
                result.results.some((r,i) => !r.stored || r.cid !== chunks[i].cid)) invalid();
            return {chunks:chunks.length, bytes, added:result.added};
        } catch (e) {
            if (e?.name === 'QuotaExceededError') throw Error('Browser storage is full.');
            if (['Not enough free Drop space.', 'Receiving Drop is offline.',
                'Saved locally. Reconnect to the Jet and retry.',
                'Conflicting Drop chunk.', 'Invalid encrypted Drop chunk.'].includes(e?.message)) throw Error(e.message);
            throw Error('Could not verify this copy. Keep the original Drop.');
        }
    }
    window.DropInventory = Object.freeze({summary, batch, receive});
})();
