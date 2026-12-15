'use strict';
// Filesystem transport for the authenticated loopback Client. The browser gets
// opaque handles, never an arbitrary path, and only writes new encrypted files.
const fs=require('node:fs'), fsp=fs.promises, path=require('node:path');
const {randomBytes,createHmac}=require('node:crypto');
const Manager=require('../classes/Safecloud/Archive/Manager');
const PREAMBLE=Buffer.from(Manager.PREAMBLE);
const DATA_MAX=1024*1024+28, FOOTER=Manager.FOOTER_SIZE;
const NO_FOLLOW=fs.constants.O_NOFOLLOW || 0;
const number=n=>Number.isSafeInteger(n)&&n>=0;
const token=()=>randomBytes(16).toString('hex');
function check(ok,message,status=400){
    if(!ok) throw Object.assign(Error(message),{status});
}
function linuxMounts(data){
    const all=new Set();
    for (const line of data.split('\n')) {
        const name=(line.split(' ')[4]||'').replace(/\\([0-7]{3})/g,(_,x)=>String.fromCharCode(parseInt(x,8)));
        if (/^\/(?:media|mnt|run\/media)\//.test(name) && name===path.posix.resolve(name)) all.add(name);
    }
    return [...all];
}
async function mounted(){
    if(process.platform==='darwin'){
        const entries=await fsp.readdir('/Volumes',{withFileTypes:true});
        return entries.filter(e=>e.isDirectory()).map(e=>path.join('/Volumes',e.name));
    }
    if(process.platform==='win32'){
        const system=(process.env.SystemDrive||'C:').toUpperCase();
        return Array.from('CDEFGHIJKLMNOPQRSTUVWXYZ',c=>c+':\\').filter(d=>!d.startsWith(system));
    }
    if(process.platform==='linux')return linuxMounts(await fsp.readFile('/proc/self/mountinfo','utf8'));
    return [];
}
async function statDir(dir){
    const s=await fsp.lstat(dir);
    check(s.isDirectory()&&!s.isSymbolicLink(),'Reconnect the original drive and refresh.',409);
    return s;
}
const identity=s=>[s.dev,s.ino].join('/');
const fingerprint=s=>[identity(s),s.mtimeMs,s.size].join('/');
async function freeBytes(dir){
    const s=await fsp.statfs(dir,{bigint:true});
    const available=s.bavail*s.bsize;
    return Math.max(0,Math.min(Number.MAX_SAFE_INTEGER,Number(available)));
}
async function readBlock(file,position,length){
    const b=Buffer.alloc(length);
    let cursor=0;
    while(cursor<length){
        const result=await file.read(b,cursor,length-cursor,position+cursor);
        check(result.bytesRead>0,'The archive changed or could not be read.',409);
        cursor+=result.bytesRead;
    }
    return b;
}
async function headerCheck(file,size){
    check(size>=PREAMBLE.length+FOOTER,'Incomplete Safecloud archive.');
    const head=await readBlock(file,0,PREAMBLE.length);
    const footer=await readBlock(file,size-FOOTER,FOOTER);
    const at=footer.readUIntBE(0,6),length=footer.readUIntBE(6,6);
    check(head.equals(PREAMBLE)&&footer.subarray(28).equals(Manager.MAGIC)&&
        footer.readUInt16BE(16)===Manager.VERSION && at>=PREAMBLE.length && length>0 &&
        length<=64*1024*1024 && at+length+FOOTER===size,'Incomplete Safecloud archive.');
}
class ArchiveVolumes{
    constructor(vault,options={}){
        this.local=vault;
        this.volumes=options.archiveVolumes ? async()=>options.archiveVolumes : mounted;
        this.key=randomBytes(32);
        this.places=new Map();this.files=new Map();this.uploads=new Map();
        this.closed=false;
    }
    id(text){return createHmac('sha256',this.key).update(text).digest('hex').slice(0,32);}
    async probe(root){
        const local=root===this.local;
        const stat=await statDir(root);
        const dir=local?root:path.join(root,'Safecloud');
        const id=local?'local':this.id(root+':'+identity(stat));
        let writable=true, free=0, existing;
        try {existing=await statDir(dir);} catch(e){if(e.code!=='ENOENT')throw e;}
        if(existing)check(existing.dev===stat.dev,'Select the mounted drive directly.');
        try{
            await fsp.access(existing?dir:root,fs.constants.W_OK);
            free=await freeBytes(existing?dir:root);
        } catch(_){writable=false;}
        const name=local?'This computer':path.basename(root)||root;
        return {id,local,root,dir,disk:identity(stat),existing:existing&&identity(existing),name,writable,free};
    }
    async guard(place,writing=false){
        check(place&&!this.closed,'Refresh drives and select a destination.',409);
        check(identity(await statDir(place.root))===place.disk,'The selected drive changed. Refresh drives.',409);
        if(writing||place.existing){
            check(identity(await statDir(place.dir))===place.existing,'The archive folder changed. Refresh drives.',409);
        }
    }
    async list(){
        const roots=[this.local,...await this.volumes().catch(()=>[])];
        const places=new Map(),files=new Map();
        for(const root of new Set(roots)){
            let p;
            try{p=await this.probe(root);}catch(_){continue;}
            places.set(p.id,p);
            const paths=new Set([p.root]);
            if(p.existing)paths.add(p.dir);
            for(const dir of paths){
                const listing=await fsp.readdir(dir,{withFileTypes:true}).catch(()=>[]);
                for(const entry of listing) {
                    if(!entry.isFile() || !/\.safecloud$/i.test(entry.name))continue;
                    const file=path.join(dir,entry.name);
                    try{
                        const s=await fsp.lstat(file);
                        if(!s.isFile()||s.size<FOOTER)continue;
                        const signature=fingerprint(s);
                        const id=this.id(p.id+file+signature);
                        files.set(id,{p,file,signature,info:{id,place:p.id,bytes:s.size,created:s.mtimeMs,name:entry.name}});
                    }catch(_){}
                }
            }
        }
        this.places=places;this.files=files;
        return {
            places:[...places.values()].map(({id,local,name,writable,free})=>({id,local,name,writable,free})),
            archives:[...files.values()].map(f=>f.info).sort((x,y)=>y.created-x.created)
        };
    }
    async read(id,start,length){
        const info=this.files.get(id);
        check(info,'Refresh drives to locate this archive.',404);
        check(number(start)&&number(length)&&length>0&&length<=DATA_MAX&&
            start+length<=info.info.bytes,'Choose a valid archive range.',416);
        await this.guard(info.p);
        const handle=await fsp.open(info.file,fs.constants.O_RDONLY|NO_FOLLOW);
        try{
            const s=await handle.stat();
            check(s.isFile()&&fingerprint(s)===info.signature,'The archive changed. Refresh drives.',409);
            return await readBlock(handle,start,length);
        }finally{await handle.close();}
    }
    async begin({place,estimate}){
        check(number(estimate)&&estimate>FOOTER&&estimate<2**48,'Choose files to back up first.');
        const p=this.places.get(place);
        await this.guard(p);
        check(p.writable,'Choose a writable drive.');
        check(!this.uploads.size,'An archive is already being saved.',409);
        const id=token();
        const u={id,p,limit:estimate,offset:0,busy:true};
        this.uploads.set(id,u);
        try{
            check(await freeBytes(p.root)>=estimate,'There is not enough space on this drive.',507);
            if(!p.existing){
                await fsp.mkdir(p.dir,{mode:0o700});
                const folder=await statDir(p.dir);
                check(folder.dev===(await statDir(p.root)).dev,'The selected drive changed.',409);
                p.existing=identity(folder);
            }
            await this.guard(p,true);
            u.name='Safecloud-'+new Date().toISOString().slice(0,10)+'-'+token()+'.safecloud';
            u.temp=path.join(p.dir,'.'+u.name+'.partial');
            u.handle=await fsp.open(u.temp,'wx+',0o600);
            u.inode=identity(await u.handle.stat());
            check(!this.closed,'The desktop Client is closing.',409);
            this.touch(u);
            return {id};
        }catch(e){await this.discard(u);throw e;}
        finally{u.busy=false;}
    }
    touch(u){
        clearTimeout(u.timer);
        u.timer=setTimeout(()=>{if(u.busy)this.touch(u);else void this.discard(u);},10*60*1000);
        u.timer.unref();
    }
    async discard(u){
        clearTimeout(u.timer);
        this.uploads.delete(u.id);
        if(!u.handle)return;
        await u.handle.close().catch(()=>{});
        try{
            await this.guard(u.p,true);
            if(identity(await fsp.lstat(u.temp))===u.inode)await fsp.unlink(u.temp);
        }catch(_){}
    }
    async operate(id,action,offset,data){
        const u=this.uploads.get(id);
        check(u,'The incomplete backup has expired. Start again.',404);
        check(!u.busy,'An archive operation is already running.',409);
        u.busy=true;
        try{
            if(action==='abort'){await this.discard(u);return {cancelled:true};}
            await this.guard(u.p,true);
            check(offset===u.offset,'Save the archive parts in order.',409);
            if(action==='write'){
                check(data&&data.length&&data.length<=DATA_MAX&&u.offset+data.length<=u.limit,
                    'The archive exceeded its expected size.',413);
                await u.handle.writeFile(data);
                u.offset+=data.length;
                this.touch(u);
                return {offset:u.offset};
            }
            check(action==='finish','Unknown operation.');
            const s=await u.handle.stat();
            check(s.size===u.offset&&identity(s)===u.inode,'Incomplete Safecloud archive.');
            await headerCheck(u.handle,u.offset);
            await u.handle.sync();
            await u.handle.close();
            await this.guard(u.p,true);
            check(identity(await fsp.lstat(u.temp))===u.inode,'The saved archive changed.',409);
            await fsp.rename(u.temp,path.join(u.p.dir,u.name));
            this.uploads.delete(id);
            clearTimeout(u.timer);
            return {place:u.p.id,name:u.name,bytes:u.offset};
        }catch(e){await this.discard(u);throw e;}
        finally{u.busy=false;}
    }
    async request(req,res,url,{readBody,json,send}){
        try{
            const p=url.pathname;
            if(p==='/api/archives'&&req.method==='GET')return json(res,200,await this.list());
            const m=/^\/api\/archives\/([a-f0-9]{32})(?:\/(write|finish|abort))?$/.exec(p);
            if(m&&!m[2]&&req.method==='GET'){
                const start=Number(url.searchParams.get('start')), length=Number(url.searchParams.get('length'));
                return send(res,200,await this.read(m[1],start,length),'application/octet-stream');
            }
            if(req.method==='POST'){
                if(p==='/api/archives/begin'){
                    check(req.headers['content-type']==='application/json','Expected an archive selection.',415);
                    return json(res,201,await this.begin(JSON.parse((await readBody(req,2048)).toString())));
                }
                if(m?.[2]){
                    const writing=m[2]==='write';
                    if(writing)check(req.headers['content-type']==='application/octet-stream','Expected an encrypted part.',415);
                    const offset=Number(url.searchParams.get('offset'));
                    const bytes=writing?await readBody(req,DATA_MAX):undefined;
                    return json(res,200,await this.operate(m[1],m[2],offset,bytes));
                }
            }
            return json(res,404,{error:'Unknown archive operation.'});
        }catch(e){
            const full=e.code==='ENOSPC'||e.code==='EDQUOT';
            return json(res,full?507:e.status||400,{error:full?'This drive is full. Choose another destination.':
                e.status?e.message:'Cannot access this drive. Check that it is connected, then refresh drives.'});
        }
    }
    async close(){
        for(const u of this.uploads.values())await this.discard(u);
        this.closed=true;
    }
}
module.exports={ArchiveVolumes,linuxMounts,DATA_MAX};
