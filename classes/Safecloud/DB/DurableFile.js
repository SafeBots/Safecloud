'use strict';
// Local filesystem durability primitives. A successful rename is not a durable
// checkpoint until its containing directory is synced. Never swallow I/O errors.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
function syncDir(dir) {
    // Node's Windows backend cannot open a directory for fsync. File data
    // is flushed before rename on all hosts. Power-loss durability for the
    // directory entry is only claimed where directory fsync is available.
    if (process.platform === 'win32') return;
    const fd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function mkdir(dir) {
    if (fs.existsSync(dir)) {
        if (!fs.lstatSync(dir).isDirectory()) throw Error('Unsafe database directory: ' + dir);
        return;
    }
    mkdir(path.dirname(dir));
    fs.mkdirSync(dir, {mode: 0o700});
    syncDir(path.dirname(dir));
}
function atomic(file, data) {
    mkdir(path.dirname(file));
    const tmp = file + '.tmp-' + crypto.randomBytes(8).toString('hex');
    try {
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); }
        finally { fs.closeSync(fd); }
        fs.renameSync(tmp, file);
        syncDir(path.dirname(file));
    } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
}
function read(file, max) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
        const s = fs.fstatSync(fd);
        if (!s.isFile() || s.size > max) throw Error('Invalid database file: ' + file);
        const b = fs.readFileSync(fd);
        if (b.length > max) throw Error('Database file too large');
        return b;
    } finally { fs.closeSync(fd); }
}
module.exports = {syncDir, mkdir, atomic, read};
