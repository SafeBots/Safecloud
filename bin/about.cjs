'use strict';
const fs = require('node:fs');
const path = require('node:path');
const sea = require('node:sea');

function about(kind, arg) {
    if (arg === '--licenses') {
        if (sea.isSea()) {
            process.stdout.write(sea.getAsset('licenses.txt', 'utf8'));
        } else {
            const folder = path.join(__dirname, '..');
            const notices = path.join(folder, 'dist', 'notices', kind + '.txt');
            if (fs.existsSync(notices)) process.stdout.write(fs.readFileSync(notices));
            else {
                process.stdout.write(fs.readFileSync(path.join(folder, 'LICENSE')));
                console.log('\nSee installed packages for dependency notices. Run npm run build:native to produce the combined text.');
            }
        }
        return true;
    }
    if (arg !== '--help' && arg !== '-h') return false;
    console.log('Safecloud ' + require('../package.json').version + ' · ' + kind);
    console.log(kind === 'client' ? [
        'safecloud-client [--port 17643] [--data-dir PATH] [--no-open] [--discover]',
        'Open your local Client in the default browser. Choose Quit in the page to stop.',
        '--no-open prints a private link. Keep this link to yourself.',
        '--discover contacts configured bootstrap hosts on startup and periodically.',
        'For local services see docs/applications.md, docs/client-databases.md and docs/s3-client.md.'
    ].join('\n') : [
        'safecloud-jet [--config PATH] [--port 8080] [--dashboard public|private] [--manage]',
        'Use --manage for a separate loopback-only operator link. Keep it private.',
        '--dashboard private (alias --private) hides visitor statistics. The Jet and /Drop remain available.',
        'Use Safecloud.network.mode to choose public or private membership.',
        '--swarm-key creates or reads a Jet identity and prints its public key.',
        '--swarm-bootstrap PRIVATE_IPV4:PORT [OTHER_PRIVATE_IPV4:PORT ...] starts private UDP discovery only.',
        'See docs/jet-swarms.md for bootstrap, private groups and sharing.',
        'Without a forced setting, the local operator can save the dashboard preference.',
        'Start a headless Jet. The default listener is 127.0.0.1.',
        'See docs/install.md for configuration, HTTPS and service operation.',
        '--check-addons loads both native modules and exits.'
    ].join('\n'));
    console.log('--version shows the release. --licenses prints license notices.');
    return true;
}
module.exports = about;
