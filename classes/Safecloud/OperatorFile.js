'use strict';

// Small operator settings documents. Always replace a complete file in its own directory.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function save(file,data) {
    const parent = path.dirname(file);
    fs.mkdirSync(parent,{recursive:true,mode:0o700});
    const tmp = file + '.' + crypto.randomBytes(12).toString('hex') + '.tmp';
    const fd = fs.openSync(tmp,'wx',0o600);
    try {
        try {
            fs.writeFileSync(fd, JSON.stringify(data) + '\n');
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        fs.renameSync(tmp,file);
        if (process.platform !== 'win32') {
            const dir = fs.openSync(parent,'r');
            try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
        }
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
}

module.exports = {save};
