'use strict';
// OS advisory lock for one local SafeDB writer. Not a distributed lease.
// The inherited open file description retains flock after the helper exits.
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const active=new Set();
function acquire(dir,{requireOS=false}={}) {
    const real=fs.realpathSync(dir);
    if(active.has(real))throw Error('SafeDB writer already open');
    let fd=-1,release;
    try {
        if(process.platform==='linux') {
            const file=path.join(real,'writer.lock');
            fd=fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_RDWR|fs.constants.O_NOFOLLOW,0o600);
            const s=fs.fstatSync(fd);
            if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077))throw Error('Unsafe SafeDB writer lock');
            const r=spawnSync('/usr/bin/flock',['-n','-x','3'],{stdio:['ignore','pipe','pipe',fd],timeout:5000});
            if(r.error||r.status!==0)throw Error('SafeDB writer unavailable (flock required)');
        } else if (process.platform==='darwin'||process.platform==='win32') {
            release=require('./PortableLock').acquire(real);
        } else if(requireOS)throw Error('No supported SafeDB OS writer lock');
        active.add(real);let closed=false;
        return ()=>{if(closed)return;closed=true;active.delete(real);release?.();if(fd>=0)fs.closeSync(fd);};
    } catch(e){release?.();if(fd>=0)fs.closeSync(fd);throw e;}
}
module.exports={acquire};
