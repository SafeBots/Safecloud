'use strict';
// Build plain-text notices for both standalone programs. The esbuild input
// list captures nested dependency versions as well as browser-only packages.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {root, lock} = require('./upstreams');

function text(file) {
    return fs.readFileSync(path.resolve(root, file), 'utf8').replace(/\r\n/g, '\n').trimEnd();
}
function packageRoot(input) {
    const parts = input.replaceAll('\\', '/').split('/');
    const i = parts.lastIndexOf('node_modules');
    if (i < 0) return;
    return parts.slice(0, i + (parts[i + 1].startsWith('@') ? 3 : 2)).join('/');
}
function write(kind, assets, ...metafiles) {
    const node = text('.node-version');
    const project = require('../package.json');
    const groups = new Map();
    function notice(name, body) {
        if (!groups.has(body)) groups.set(body, new Set());
        groups.get(body).add(name);
    }
    notice('Safecloud ' + project.version + ' · AGPL-3.0-only', text('LICENSE'));
    const nodeLicense = 'build/legal/node-' + node + '.txt';
    const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, nodeLicense))).digest('hex');
    if (digest !== 'e991d81497a85bb24fc6bffae0a3637a6accd6c6bc5ce1f2c5698bd555cf9d49')
        throw Error('Check the Node license against the official release archive');
    notice('Node.js ' + node, text(nodeLicense));
    for (const key of ['intercloud', 'safescript', ...(kind === 'jet' ? ['qbix-platform'] : [])]) {
        const dep = lock.dependencies[key];
        notice(dep.repository + ' @ ' + dep.revision, text(dep.path + '/LICENSE'));
    }
    const packages = new Set(['node_modules/socket.io-client']);
    if (kind === 'jet') {
        for (const file of ['web/js/ethers/LICENSE.md','web/js/hls/LICENSE.md',
            'web/developers/fonts/inter-LICENSE.txt','web/developers/fonts/space-grotesk-LICENSE.txt'])
            notice(file, text(file));
        // Legacy browser assets predate the current esbuild graph. Retain
        // their own inline notices and include the corresponding npm texts.
        for (const name of ['codemirror','jspreadsheet-ce','jsuites','marked','pptxgenjs',
            '@tiptap/core','@tiptap/extension-collaboration','@tiptap/pm','@tiptap/starter-kit'])
            packages.add('node_modules/' + name);
    }
    for (const meta of metafiles) {
        for (const file of Object.keys(meta.inputs)) {
            const dir = packageRoot(file);
            if (dir) packages.add(dir);
        }
    }
    for (const dir of [...packages].sort()) {
        const pkg = JSON.parse(text(dir + '/package.json'));
        const names = fs.readdirSync(path.resolve(root,dir))
            .filter(n => /^(?:licen[cs]e|copying|copyright|notice)(?:$|[.-])/i.test(n))
            .filter(n => fs.statSync(path.resolve(root,dir,n)).isFile()).sort();
        let body = names.map(n => text(dir + '/' + n)).join('\n\n');
        const readme = fs.readdirSync(path.resolve(root, dir)).find(n => /^readme\.md$/i.test(n));
        if (!body && readme) {
            const contents = text(dir + '/' + readme);
            const start = contents.search(/^#+[ \t]+licen[cs]e[ \t]*$/im);
            if (start >= 0) body = contents.slice(start);
        }
        if (!body && pkg.license === 'ISC') {
            body = [pkg.homepage, 'ISC license', '',
                'Permission to use, copy, modify, and/or distribute this software for any',
                'purpose with or without fee is hereby granted, provided that the above',
                'copyright notice and this permission notice appear in all copies.', '',
                'THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES',
                'WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF',
                'MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR',
                'ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES',
                'WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN',
                'ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF',
                'OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.'].join('\n');
        }
        if (!body) throw Error('Missing license text for ' + dir);
        const link = 'https://www.npmjs.com/package/' + pkg.name + '/v/' + pkg.version;
        notice(pkg.name + ' ' + pkg.version + ' · ' + (pkg.license || link), body);
    }
    const out = 'dist/notices/' + kind + '.txt';
    const heading = 'Safecloud 5 license notices\nCorresponding source and build instructions are in Safecloud-' + require('../package.json').version + '.zip with this release.\n';
    const body = [...groups].map(([body, names]) => [...names].sort().join('\n') + '\n\n' + body).join('\n\n' + '-'.repeat(72) + '\n\n');
    fs.mkdirSync(path.join(root, 'dist/notices'), {recursive:true});
    fs.writeFileSync(path.join(root, out), heading + '\n' + body + '\n');
    assets['licenses.txt'] = out;
}
module.exports = {write, packageRoot};
