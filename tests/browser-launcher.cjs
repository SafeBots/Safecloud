'use strict';
const fs = require('node:fs');
const {chromium} = require('playwright');
exports.launch = async ({args = [], channel} = {}) => {
  if (process.env.SAFECLOUD_CHROMIUM) return chromium.launch({headless: true,
    executablePath: process.env.SAFECLOUD_CHROMIUM, args});
  if (fs.existsSync(chromium.executablePath())) return chromium.launch({headless: true, args, channel});
  if (channel === 'chromium') throw Error('This test needs the full browser. Run npx playwright install chromium or set SAFECLOUD_CHROMIUM.');
  if (process.platform === 'linux' && process.arch === 'x64') {
    const packaged = require('@sparticuz/chromium');
    // Lambda defaults disable web security and site isolation. Preserve normal
    // browser-origin behavior so authentication/CSRF tests remain meaningful.
    const defaults = packaged.args.filter(arg => !/^--(?:disable-web-security|disable-site-isolation-trials|single-process|disable-features=)/.test(arg));
    return chromium.launch({headless: true, executablePath: await packaged.executablePath(), args:[...defaults,...args]});
  }
  throw Error('Install Chromium: npx playwright install chromium, or set SAFECLOUD_CHROMIUM');
};
