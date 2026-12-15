'use strict';
// Keep executable paths usable while preparing and checking their replacements.
// Each publish is a same-filesystem rename. The manifest is the last file placed.
const fs = require('node:fs');
const path = require('node:path');

module.exports = function nativeOutput(out, names, build) {
  fs.mkdirSync(out, {recursive:true});
  const stage = fs.mkdtempSync(path.join(out, '.building-'));
  const replaced = [];
  let keep = false;
  try {
    const manifest = build(stage);
    fs.writeFileSync(path.join(stage, 'build-info.json'), JSON.stringify(manifest, null, 2) + '\n');
    const files = [...names, 'build-info.json'].map(name => {
      const src = path.join(stage, name), dest = path.join(out, name);
      const file = fs.lstatSync(src);
      if (!file.isFile() || !file.size) throw Error('Incomplete native output: ' + name);
      const previous = fs.lstatSync(dest, {throwIfNoEntry:false});
      let backup;
      if (previous) {
        if (!previous.isFile()) throw Error('Expected a regular file at ' + dest);
        backup = path.join(stage, 'previous-' + name);
        try { fs.linkSync(dest, backup); }
        catch { fs.copyFileSync(dest, backup, fs.constants.COPYFILE_EXCL); }
      }
      return {src, dest, backup};
    });
    for (const file of files) {
      fs.renameSync(file.src, file.dest);
      replaced.push(file);
    }
  } catch (error) {
    // A platform may refuse to replace a program that is still running.
    const failures = [];
    for (const {dest, backup} of replaced.reverse()) {
      try {
        if (backup) fs.renameSync(backup, dest);
        else fs.unlinkSync(dest);
      } catch (cause) { failures.push(cause); }
    }
    if (failures.length) {
      keep = true;
      throw new AggregateError([error, ...failures], 'Native build rollback incomplete. Check ' + stage);
    }
    throw error;
  } finally {
    if (!keep) fs.rmSync(stage, {recursive:true, force:true, maxRetries:4});
  }
};
