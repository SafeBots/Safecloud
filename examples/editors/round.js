/* Small browser experiment, independent of the Editors/OnlyOffice UI.
 * One round, two authors, at most one independent text insertion each.
 * The test controller provisions both key bindings before any message is sent.
 */
(function (root) {
    'use strict';
    const {subtle} = crypto;
    const encode = value => new TextEncoder().encode(JSON.stringify(value));
    const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b)));
    function binary(text) {
        if (typeof text !== 'string' || text.length > 4096) throw Error('Invalid field');
        const b = Uint8Array.from(atob(text), c => c.charCodeAt(0));
        if (b64(b) !== text) throw Error('Noncanonical field');
        return b;
    }
    const hash = async value => b64(await subtle.digest('SHA-256', encode(value)));
    const type = 'Safecloud/example/EditorsTextRound/v1';
    const allowed = /^[A-Z]{1,24}$/;

    // Pin the syntax as well as the visible text. Validate in a disposable
    // document before allowing the original bytes to touch the shared Y.Doc.
    function proposal(update) {
        if (update.length > 128) return;
        const {structs, ds} = Y.decodeUpdate(update);
        const [item] = structs;
        if (structs.length !== 1 || ds.clients.size || !(item instanceof Y.Item) ||
            !(item.content instanceof Y.ContentString) || item.parent !== 'notes' ||
            item.parentSub !== null || item.origin || item.rightOrigin || item.id.clock !== 0) return;
        const draft = new Y.Doc();
        try {
            Y.applyUpdate(draft, update);
            const value = draft.getText('notes').toString();
            if (draft.share.size !== 1 || !allowed.test(value) ||
                b64(Y.encodeStateAsUpdate(draft)) !== b64(update)) return;
            return {client: item.id.client};
        } finally {
            draft.destroy();
        }
    }

    // A fresh Ed25519 pair occasionally fails with OperationError on WebKit.
    // Only key creation is safe to retry. Never repeat signing, consent or a request.
    async function newSigningPair() {
        for (let attempt = 1; ; attempt++) {
            try {
                return await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
            } catch (error) {
                if (error?.name !== 'OperationError' || attempt >= 4) throw error;
            }
        }
    }

    async function editor(room) {
        const keys = await newSigningPair();
        const publicKey = b64(await subtle.exportKey('raw', keys.publicKey));
        const actor = room.userId;
        const sign = async data => b64(await subtle.sign('Ed25519', keys.privateKey, encode(data)));

        // In a real application, independently verify this policy and provide
        // each member with an epoch key through an authenticated key service.
        let enrolled = false;
        async function start({members, epoch, groupKey}) {
            if (enrolled) throw Error('One test round per editor');
            if (!Array.isArray(members) || members.length !== 2 ||
                members.some((m,i) => !Array.isArray(m) || m.length !== 2 || m[0] !== ['alice','bob'][i]) ||
                members[0][1] === members[1][1] ||
                !members.some(([id,key]) => id === actor && key === publicKey) ||
                binary(epoch).length !== 16 || binary(groupKey).length !== 32) throw Error('Incorrect enrollment');
            enrolled = true;
            const {publisherId, streamName, audience, receiptKey} = room.resource;
            const policy = await hash([type, publisherId, streamName, audience, receiptKey, epoch, members,
                'one isolated notes insertion per member', allowed.source, 'both approve']);
            const verify = new Map();
            for (const [id, pub] of members) {
                verify.set(id, await subtle.importKey('raw', binary(pub), 'Ed25519', false, ['verify']));
            }
            const aes = await subtle.importKey('raw', binary(groupKey), 'AES-GCM', false, ['encrypt','decrypt']);
            const params = (id,iv) => ({name:'AES-GCM', iv, additionalData:encode([type, policy, id])});

            async function seal(text) {
                const draft = new Y.Doc();
                try {
                    draft.getText('notes').insert(0, text);
                    const iv = crypto.getRandomValues(new Uint8Array(12));
                    const ct = await subtle.encrypt(params(actor,iv), aes, Y.encodeStateAsUpdate(draft));
                    const fields = [b64(iv), b64(ct)];
                    const sig = await sign(['edit', type, policy, actor, ...fields]);
                    return {type, instructions:policy, content:JSON.stringify([...fields, sig])};
                } finally {
                    draft.destroy();
                }
            }

            // Each receipt must first pass the SDK's validation of the signed,
            // contiguous server log. This extra signature binds the policy key.
            let approvedState, savedSignature;
            function replica() {
                const doc = new Y.Doc();
                const accepted = new Map(), clientIds = new Set();
                let conflict = false, tail = Promise.resolve();
                async function admit(row) {
                    const id = row.byUserId;
                    if (row.publisherId !== publisherId || row.streamName !== streamName ||
                        row.type !== type || row.instructions !== policy || !verify.has(id) ||
                        typeof row.content !== 'string' || row.content.length > 1024) return 'scope';
                    let update, parsed, digest;
                    try {
                        const [iv, ct, signature] = JSON.parse(row.content);
                        if (JSON.stringify([iv,ct,signature]) !== row.content || binary(iv).length !== 12)
                            return 'encoding';
                        const edit = ['edit', type, policy, id, iv, ct];
                        if (!await subtle.verify('Ed25519', verify.get(id), binary(signature), encode(edit)))
                            return 'signature';
                        digest = await hash(edit);
                        if (accepted.get(id) === digest) return 'duplicate';
                        update = new Uint8Array(await subtle.decrypt(params(id,binary(iv)), aes, binary(ct)));
                        parsed = proposal(update);
                    } catch (_) {
                        return 'invalid';
                    }
                    if (!parsed) return 'rule';
                    if (conflict || accepted.has(id) || clientIds.has(parsed.client)) {
                        conflict = true;
                        return 'conflict';
                    }
                    Y.applyUpdate(doc, update);
                    accepted.set(id, digest);
                    clientIds.add(parsed.client);
                    return 'accepted';
                }
                const apply = row => {
                    const copy = structuredClone(row);
                    const ready = tail.then(() => admit(copy));
                    tail = ready.then(() => {});
                    return ready;
                };
                const text = () => doc.getText('notes').toString();
                async function checkpoint() {
                    await tail;
                    if (conflict) throw Error('Round halted');
                    if (accepted.size !== verify.size) throw Error('Round incomplete');
                    return ['approve', type, policy, [...accepted].sort(), await hash(text())];
                }
                async function approve() {
                    const state = await checkpoint();
                    // All replicas under this test key share one approval.
                    const key = JSON.stringify(state);
                    if (approvedState && key !== approvedState) throw Error('Different checkpoint');
                    if (!approvedState) {
                        approvedState = key;
                        savedSignature = sign(state);
                    }
                    return {id:actor, signature:await savedSignature};
                }
                async function approved(votes) {
                    if (!Array.isArray(votes) || votes.length !== verify.size) return false;
                    const state = await checkpoint();
                    const seen = new Set();
                    try {
                        for (const {id,signature} of votes) {
                            if (seen.has(id) || !verify.has(id) ||
                                !await subtle.verify('Ed25519', verify.get(id), binary(signature), encode(state)))
                                return false;
                            seen.add(id);
                        }
                    } catch (_) { return false; }
                    return !conflict;
                }
                return Object.freeze({apply, text, approve, approved, destroy:()=>doc.destroy()});
            }
            return Object.freeze({policy, seal, replica});
        }
        return Object.freeze({actor, publicKey, start});
    }
    root.EditorsTextRound = editor;
})(window);
