/* Opt-in, browser-side provider for an ordinary, dedicated Safecloud 5 Stream.
 * Load the signed browser SDK and Yjs separately. No stock provider is replaced.
 * Writes are confirmed by signed receipts or by matching verified history.
 */
(function (root) {
    'use strict';
    const profile = 'Safecloud/docs/yjs-encrypted/v1';
    const maxBytes = 6144; // 8,192 Base64 characters including nonce and tag
    const overhead = 12 + 16; // 96-bit AES-GCM nonce and 128-bit tag
    const base64 = bytes => btoa(String.fromCharCode(...bytes));
    const check = (ok, message) => { if (!ok) throw Error(message); };
    const denied = () => Object.assign(Error('This session cannot open the requested document mode'), {status:403});
    const canceled = () => new DOMException('Provider disconnected', 'AbortError');
    const offline = () => Object.assign(Error('Offline. Edits are queued in memory.'), {offline:true});
    const unknown = () => Object.assign(Error('No signed confirmation yet. Sync before continuing.'), {unconfirmed:true});

    function unpack(value) {
        check(typeof value === 'string' && value.length <= 8192, 'Invalid ciphertext');
        const data = Uint8Array.from(atob(value), c => c.charCodeAt(0));
        check(data.length > overhead && base64(data) === value, 'Invalid ciphertext');
        return data;
    }

    class Safecloud5YjsProvider {
        // The pinned Editors/document tool passes hooks and scope but has no
        // room parameter. Bind a single authenticated SDK session explicitly.
        static forRoom(room, {readOnly = false} = {}) {
            return class BoundProvider extends Safecloud5YjsProvider {
                constructor(doc, options) { super(doc, {...options, room, readOnly:readOnly || options?.readOnly}); }
            };
        }

        // Example hooks for an application which already has a document key.
        // Key enrollment and verified distribution belong to the application.
        static aesGcm(key) {
            check(key instanceof CryptoKey && !key.extractable && key.algorithm.name === 'AES-GCM' &&
                key.algorithm.length === 256 && ['encrypt','decrypt'].every(k => key.usages.includes(k)),
                'Provide a non-exportable AES-256-GCM document key');
            const params = (iv, binding) => ({
                name:'AES-GCM', iv, additionalData:new TextEncoder().encode(JSON.stringify(binding)), tagLength:128
            });
            return Object.freeze({
                async encryptUpdate(update, binding) {
                    const iv = crypto.getRandomValues(new Uint8Array(12));
                    const data = await crypto.subtle.encrypt(params(iv,binding),key,update);
                    return new Uint8Array([...iv,...new Uint8Array(data)]);
                },
                async decryptUpdate(box, binding) {
                    return new Uint8Array(await crypto.subtle.decrypt(params(box.slice(0,12),binding),key,box.slice(12)));
                }
            });
        }

        constructor(doc, {room, yjs = root.Y, jetUrl, publisherId, streamName, userId,
                         encryptUpdate, decryptUpdate, readOnly = false} = {}) {
            check(root.isSecureContext && yjs?.Doc && doc instanceof yjs.Doc &&
                !doc.isDestroyed && yjs.encodeStateVector(doc).length === 1, 'Attach a fresh Y.Doc before editing');
            check(typeof encryptUpdate === 'function' && typeof decryptUpdate === 'function',
                'Both encryptUpdate and decryptUpdate are required');
            check(typeof readOnly === 'boolean' && room?.resource && room.userId &&
                room.session?.scope?.operations && ['watch','query','post','read'].every(k => typeof room[k] === 'function'),
                'Provide a signed SafecloudSDK room');
            const resource = room.resource;
            check((!jetUrl || new URL(jetUrl,location.href).href === location.origin + '/') &&
                (publisherId == null || publisherId === resource.publisherId) &&
                (streamName == null || streamName === resource.streamName) &&
                (userId == null || userId === room.userId), 'Document scope does not match the signed session');
            this.ydoc = doc;
            this.readOnly = readOnly;
            this._room = room;
            this._Y = yjs;
            this._encrypt = encryptUpdate;
            this._decrypt = decryptUpdate;
            this._cursor = {after:0, hash:''};
            this._events = new Map();
            this._queue = [];
            this._run = null;
            this._destroyed = false;
            this._onChange = (update, origin) => {
                if (origin === this || this.error || this._destroyed) return;
                if (this.readOnly) return this._fail(Error('A read-only Y.Doc was edited. Reopen a fresh copy.'));
                if (update.length + overhead > maxBytes) return this._fail(Error('Update exceeds 6,116 bytes'));
                const tail = this._queue.at(-1);
                if (tail && !tail.sealing && tail.update.length + update.length + overhead <= maxBytes) {
                    const merged = yjs.mergeUpdates([tail.update,update]);
                    if (merged.length + overhead <= maxBytes) {
                        tail.update = merged;
                        return;
                    }
                }
                if (this.pending >= 128) return this._fail(Error('Pending edit limit reached'));
                this._queue.push({update:update.slice()});
                this._kick();
            };
            this._onDestroy = () => this.destroy();
            this._onOnline = () => {
                if (this.synced) this.sync().then(() => this._kick()).catch(()=>{});
            };
            doc.on('update', this._onChange);
            doc.on('destroy', this._onDestroy);
            root.addEventListener('online',this._onOnline);
        }

        get pending() { return this._queue.length; }
        get synced() { return !!this._run?.synced; }
        get connected() { return !!this._run?.live?.connected(); }
        on(name, fn) {
            if (!this._events.has(name)) this._events.set(name,new Set());
            this._events.get(name).add(fn);
            return this;
        }
        off(name, fn) { this._events.get(name)?.delete(fn); return this; }
        _emit(name, value) {
            for (const fn of this._events.get(name) || []) {
                try { fn(value); } catch (e) { reportError(e); }
            }
        }
        _fail(error) {
            if (this._destroyed || this.error) return;
            this.error = error;
            this.disconnect();
            this._emit('error',error);
        }
        _check(run) {
            if (this.error) throw this.error;
            if (!run || this._run !== run) throw canceled();
        }

        connect() {
            check(!this._destroyed, 'Provider destroyed');
            if (this.error) throw this.error;
            if (this._run) return this;
            const run = this._run = {};
            // Editors calls connect() before registering its synced callback.
            this.ready = run.ready = Promise.resolve().then(() => this._open(run));
            this.ready.catch(e => { if (this._run === run) this._fail(e); });
            return this;
        }
        async _open(run) {
            this._check(run);
            const room = this._room;
            const info = await room.read();
            this._check(run);
            check(info.type === 'Safecloud/docs/document', 'Use a dedicated Editors document Stream');
            const allowed = room.session.scope.operations;
            if (!(info.readLevel >= 35) || !allowed.includes('stream.read')) throw denied();
            if (this.readOnly) {
                // A reader need not have a subscription grant. Never try to
                // obtain one or silently downgrade a failed writer.
                await this._read(run);
                this._check(run);
                run.poll = setInterval(() => this.sync().catch(()=>{}),15000);
            } else {
                if (!(info.writeLevel >= 20) || !allowed.includes('stream.subscribe') ||
                    !allowed.includes('stream.message')) throw denied();
                const live = await room.watch(rows => this._receive(run,rows), {
                    cursor:this._cursor,
                    onStatus:status => {
                        if (this._run !== run) return;
                        this._emit('status',status);
                        if (status === 'connected') this._kick();
                    },
                    onError:e => {
                        if (this._run !== run) return;
                        if (!navigator.onLine && e instanceof TypeError) this._emit('status','offline');
                        else this._fail(e);
                    }
                });
                if (this._run !== run) live.stop();
                this._check(run);
                run.live = live;
            }
            run.synced = true;
            this._emit('synced',true);
            this._kick();
        }

        _binding(byUserId, id) {
            const {publisherId,streamName,receiptKey,audience} = this._room.resource;
            return Object.freeze({profile,publisherId,streamName,receiptKey,audience,byUserId,id});
        }
        async _receive(run, rows) {
            // watch/query have already verified the entire contiguous page.
            for (const row of rows) {
                if (run !== this._run) return;
                check(row.type === profile && /^[0-9a-f]{32}$/.test(row.instructions),
                    'Unexpected message in the encrypted document');
                const box = unpack(row.content);
                const bytes = await this._decrypt(box,this._binding(row.byUserId,row.instructions));
                if (run !== this._run) return;
                check(bytes instanceof Uint8Array && bytes.length === box.length - overhead,
                    'Invalid decrypted update');
                this._Y.applyUpdate(this.ydoc,bytes,this);
                this._cursor = {after:row.ordinal, hash:row.hash};
                const entry = this._queue[0];
                if (entry?.attempted && this._matches(entry,row)) this._confirm(entry,row);
            }
            if (run === this._run && run.synced && rows.length) this._emit('synced',true);
        }
        async _read(run) {
            for (let page = 0; page < 512; page++) {
                this._check(run);
                const batch = await this._room.query({cursor:this._cursor});
                await this._receive(run,batch.messages);
                if (!batch.more) return;
            }
            throw Error('Document replay limit reached');
        }
        async sync() {
            const run = this._run;
            this._check(run);
            await run.ready;
            this._check(run);
            if (!run.sync) {
                const read = this.readOnly ? this._read(run) : run.live.sync();
                run.sync = read.finally(() => { run.sync = null; });
            }
            try { await run.sync; }
            catch (e) {
                if (run === this._run && (navigator.onLine || !(e instanceof TypeError))) this._fail(e);
                throw e;
            }
            this._check(run);
        }

        _matches(entry,row) {
            const sent = entry.envelope;
            return row.byUserId === this._room.userId && row.intent.stm.sessionId === this._room.session.sessionId &&
                row.type === profile && row.instructions === sent.instructions && row.content === sent.content;
        }
        _confirm(entry,row) {
            if (this._queue[0] !== entry) return; // the live stream can beat the HTTP response
            this._queue.shift();
            this._emit('confirmed',{ordinal:row.ordinal, hash:row.hash});
            this._kick();
        }
        _kick() {
            const run = this._run;
            if (!run?.synced || !navigator.onLine || !this.pending || run.timer ||
                this._sending || this._queue[0].attempted) return;
            run.timer = setTimeout(() => {
                run.timer = null;
                if (this._run === run) this.flush().catch(()=>{});
            },60);
        }
        async _send(run) {
            while (this._run === run && this.pending) {
                if (!navigator.onLine) throw offline();
                const item = this._queue[0];
                if (item.attempted) {
                    // An earlier HTTP response might have been lost. Verify
                    // history, but never automatically repeat an uncertain POST.
                    await this.sync();
                    if (this._queue[0] === item) throw unknown();
                    continue;
                }
                if (!item.envelope) {
                    item.sealing = true;
                    const id = crypto.randomUUID().replaceAll('-','');
                    const context = this._binding(this._room.userId,id);
                    const box = await this._encrypt(item.update.slice(),context);
                    check(box instanceof Uint8Array && box.length === item.update.length + overhead,
                        'encryptUpdate must return an authenticated binary envelope');
                    // Catch mismatched hooks before committing an unreadable row.
                    const copy = await this._decrypt(box.slice(),context);
                    check(copy instanceof Uint8Array && copy.length === item.update.length &&
                        item.update.every((byte,i) => byte === copy[i]), 'Encryption round-trip failed');
                    item.envelope = {type:profile, instructions:id, content:base64(box)};
                }
                if (this._run !== run) return;
                if (!navigator.onLine) throw offline();
                item.attempted = true;
                try {
                    const {message} = await this._room.post(item.envelope);
                    check(this._matches(item,message), 'Unexpected signed receipt');
                    this._confirm(item,message);
                } catch (e) {
                    // Authentication failures and invalid SDK proofs are terminal.
                    if (!(e.status >= 500 || e instanceof TypeError || e instanceof SyntaxError ||
                        e.name === 'AbortError')) throw e;
                    if (this._queue[0] !== item || this._run !== run) continue;
                    if (!navigator.onLine) throw unknown();
                    await this.sync();
                    if (this._queue[0] === item) throw unknown();
                }
            }
        }
        // All overlapping flushes observe one attempt. Notify subscribers
        // here, once, and still propagate the rejection to every caller.
        async _sendBatch(run) {
            try {
                await this._send(run);
            } catch (e) {
                if (this._run === run) {
                    if (e.unconfirmed) this._emit('unconfirmed',e);
                    else if (e.offline || (!navigator.onLine && e instanceof TypeError)) this._emit('status','offline');
                    else this._fail(e);
                }
                throw e;
            } finally {
                this._sending = null;
                if (this._run !== run) this._kick();
            }
        }
        async flush() {
            const run = this._run;
            this._check(run);
            await run.ready;
            this._check(run);
            // An explicit flush has taken responsibility for the queued edits.
            // A stale timer must not re-check an unresolved save on its own.
            clearTimeout(run.timer);
            run.timer = null;
            while (this.pending) {
                if (!this._sending) this._sending = this._sendBatch(run);
                await this._sending;
                this._check(run);
            }
        }

        disconnect() {
            const run = this._run;
            if (!run) return;
            this._run = null;
            clearTimeout(run.timer);
            clearInterval(run.poll);
            run.live?.stop();
            this._emit('status','disconnected');
        }
        destroy() {
            if (this._destroyed) return;
            this._destroyed = true;
            this.disconnect();
            this.ydoc.off('update',this._onChange);
            this.ydoc.off('destroy',this._onDestroy);
            root.removeEventListener('online',this._onOnline);
            this._queue.length = 0;
            this._events.clear();
        }
    }

    root.Safecloud5YjsProvider = Safecloud5YjsProvider;
})(window);
