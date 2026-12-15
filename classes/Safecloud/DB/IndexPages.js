'use strict';

// Immutable pages for catalog shards, primary-key positions and secondary
// index entries. Only a manifest replacement makes a new page reachable.
const fs = require('node:fs');
const path = require('node:path');
const Codec = require('./PageCodec');
const Durable = require('./DurableFile');
const HASH = /^[0-9a-f]{64}$/;
const SIZE = Codec.PAGE_SIZE;
const digest = (io, data) => io.digest ? io.digest(data) : Codec.digest(data);

function objectFile(dir, hash) {
    if (typeof hash !== 'string' || !HASH.test(hash)) throw Error('Invalid index object');
    return path.join(dir, hash + '.cbor');
}
function read(io, dir, hash) {
    const data = io.read(objectFile(dir, hash), Codec.MAX_BYTES);
    if (digest(io, data) !== hash) throw Error('Index page checksum mismatch');
    const page = Codec.decode(data);
    if (!Array.isArray(page) || !page.length || page.length > SIZE) throw Error('Invalid index page');
    return page;
}
function write(io, dir, values) {
    const data = Codec.encode(values);
    const hash = digest(io, data);
    const file = objectFile(dir, hash);
    if (!fs.existsSync(file)) io.atomic(file, data);
    else if (digest(io, io.read(file, Codec.MAX_BYTES)) !== hash) throw Error('Corrupt index object');
    return hash;
}
function load(io, dir, count, hashes) {
    if (!Number.isSafeInteger(count) || count < 0 || count > 2 ** 28 ||
        !Array.isArray(hashes) || hashes.length !== Math.ceil(count / SIZE)) throw Error('Invalid index manifest');
    const entries = [];
    for (const hash of hashes) {
        const page = read(io, dir, hash);
        if (page.length !== Math.min(count - entries.length, SIZE)) throw Error('Invalid index page length');
        entries.push(...page);
    }
    return entries;
}
function save(io, dir, entries, previous = [], changed) {
    const refs = [];
    for (let i = 0; i < entries.length; i += SIZE) {
        const n = i / SIZE;
        refs.push(previous[n] && changed && !changed.has(n) ? previous[n] : write(io, dir, entries.slice(i, i + SIZE)));
    }
    return refs;
}
function compact(dir, refs) {
    if (!fs.existsSync(dir)) return 0;
    const live = new Set(refs.map(hash => hash + '.cbor'));
    let removed = 0;
    for (const file of fs.readdirSync(dir, {withFileTypes: true})) {
        if (!file.isFile() || !/^[0-9a-f]{64}\.cbor$/.test(file.name) || live.has(file.name)) continue;
        fs.unlinkSync(path.join(dir, file.name));
        removed++;
    }
    if (removed) Durable.syncDir(dir);
    return removed;
}
module.exports = {load, save, read, write, digest, compact, objectFile};
