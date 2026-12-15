'use strict';

// Client-local file encryption. Bind relative path and tenant, so a copied
// page or WAL from a different database cannot be accepted as local state.
// Metadata object names are keyed locally. Remote replication uses separate
// keys, independent nonces and ciphertext CIDs.
const crypto = require('node:crypto');
const path = require('node:path');
const Durable = require('./DurableFile');
const magic = Buffer.from('SDBE1');
const overhead = magic.length + 12 + 16;

function derive(key, info) {
    if (!Buffer.isBuffer(key) || key.length !== 32) throw Error('Expected a 256-bit Client key');
    return Buffer.from(crypto.hkdfSync('sha256', key, 'Safecloud/SafeDB/5', JSON.stringify(info), 32));
}

function encrypt(key, context, plaintext) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(context)));
    return Buffer.concat([magic, iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

// Same SDBE1 envelope as encrypt(). Independent media segments can be
// submitted to the Web Crypto worker pool without blocking the event loop.
async function encryptAsync(key,context,plaintext) {
    const iv=crypto.randomBytes(12);
    const material=await crypto.webcrypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']);
    const result=await crypto.webcrypto.subtle.encrypt({
        name:'AES-GCM',iv,additionalData:Buffer.from(JSON.stringify(context))
    },material,plaintext);
    return Buffer.concat([magic,iv,Buffer.from(result)]);
}

function decrypt(key, context, bytes) {
    if (bytes.length < overhead || !bytes.subarray(0, magic.length).equals(magic)) throw Error('Missing encrypted SafeDB file');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(magic.length, magic.length + 12));
    decipher.setAAD(Buffer.from(JSON.stringify(context)));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(magic.length + 12, -16)), decipher.final()]);
}

class ProtectedFiles {
    constructor(root, key, tenant) {
        this.root = path.resolve(root);
        this.key = derive(key, ['local', tenant]);
        this.objectKey = derive(key, ['object-name', tenant]);
        this.tenant = tenant;
        this.protected = true;
    }
    context(file) {
        if (!this.key) throw Error('Closed tenant storage');
        const name = path.relative(this.root, file).split(path.sep).join('/');
        if (!name || name.startsWith('../') || path.isAbsolute(name)) throw Error('Invalid tenant path');
        return ['SafeDB-v1', this.tenant, name];
    }
    digest(data) {
        return crypto.createHmac('sha256', this.objectKey).update(data).digest('hex');
    }
    read(file, max) {
        return decrypt(this.key, this.context(file), Durable.read(file, max + overhead));
    }
    atomic(file, data) {
        Durable.atomic(file, encrypt(this.key, this.context(file), Buffer.from(data)));
    }
    close() {
        this.key?.fill(0);
        this.objectKey?.fill(0);
        this.key = this.objectKey = null;
    }
}
module.exports = {ProtectedFiles, derive, encrypt, encryptAsync, decrypt};
