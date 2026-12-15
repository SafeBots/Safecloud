'use strict';
const names = {linux: 'linux', darwin:'macos', win32:'windows'};
module.exports = function target(name = process.env.SAFECLOUD_BUILD_TARGET) {
  const host = names[process.platform] + '-' + process.arch;
  name ||= host;
  if (!/^(?:windows-x64|(?:macos|linux)-(?:arm64|x64))$/.test(name)) {
    throw new Error('Unsupported Safecloud release target ' + name);
  }
  const [platform, arch] = name.split('-');
  const os = Object.keys(names).find(key => names[key] === platform);
  return {name, host, cross: name !== host, os, arch, node: os + '-' + arch, ext: os === 'win32' ? '.exe' : ''};
};
