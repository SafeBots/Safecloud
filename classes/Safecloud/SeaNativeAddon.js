'use strict';
// Selected at build time. Only fixed, embedded resources may be loaded.
const sea = require('node:sea'), fs = require('node:fs'), os = require('node:os');
const path = require('node:path'), {createRequire} = require('node:module');

module.exports = function loadAddon(name) {
  if (!['sodium-native', 'udx-native'].includes(name)) throw Error('Unsupported embedded addon');
  if (!sea.isSea()) return createRequire(__filename)(name + '/binding.js');
  const platform = process.platform + '-' + process.arch;
  const data = Buffer.from(sea.getAsset('native/' + platform + '/' + name + '.node'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safecloud-addon-'));
  const file = path.join(dir, name + '.node');
  try {
    fs.chmodSync(dir, 0o700);
    fs.writeFileSync(file, data, {flag:'wx', mode:0o600});
    const mod = {exports:{}};
    process.dlopen(mod, file);
    return mod.exports;
  } finally {
    // Windows can keep a loaded DLL mapped until process exit.
    try { fs.unlinkSync(file); } catch {}
    try { fs.rmdirSync(dir); } catch {}
  }
};
