'use strict';
// On Windows and macOS use SQLite's OS byte-range lock as an empty mutex.
// No application tables, key material, pages or tenant data are stored here.
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
function acquire(dir) {
    const file=path.join(dir,'writer-mutex.sqlite');
    try {fs.closeSync(fs.openSync(file,'wx',0o600));}
    catch(e){if(e.code!=='EEXIST')throw e;}
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size!==0 || process.platform!=='win32'&&
        (stat.uid!==process.getuid()||stat.mode&0o077))throw Error('Unsafe SafeDB lock file');
    const lock=new DatabaseSync(file);
    try {
        lock.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; BEGIN EXCLUSIVE');
        let active=true;
        return ()=>{if(active){active=false;lock.close();}};
    } catch(cause) {lock.close();throw Error('SafeDB writer unavailable',{cause});}
}
module.exports={acquire};
