'use strict';
// Saves files as ordinary Safecloud archives on this computer. Everything is
// encrypted here, with words only this computer knows. The Safecloud app can
// open the same archives, so nobody depends on this plugin to get files back.
const crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const fsp=fs.promises;
const A=require('../../web/archive/codec'),N=require('../../web/archive/network');
const WORDS=require('./words');

const PRIVATE=/^(id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|kdbx|keychain(-db)?|ppk))$/i;
const SKIP=/^(\..*|node_modules|Thumbs\.db|desktop\.ini)$/i;
class Problem extends Error{}
const fail=text=>{throw new Problem(text);};
const inside=(dir,p)=>p===dir||p.startsWith(dir+path.sep);
const words=()=>Array.from({length:7},()=>WORDS[crypto.randomInt(WORDS.length)]).join(' ');
const clean=name=>{
    const n=String(name||'').normalize('NFC').replace(/\.safecloud$/i,'').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g,' ').replace(/\s+/g,' ').replace(/^[. ]+|[. ]+$/g,'').slice(0,80).trim();
    return n||fail('Give it a name.');
};

class Vault{
    constructor({home=os.homedir(),dir,secrets,jet}={}){
        this.home=fs.realpathSync(home);
        this.dir=path.resolve(dir||path.join(this.home,'Safecloud'));
        this.secrets=path.resolve(secrets||path.join(this.home,'.safecloud-ai'));
        this.jet=jet?N.origin(jet):null;
        this.jobs=new Map();
    }
    get wordsFile(){return path.join(this.secrets,'recovery-words.txt');}
    /** Made once, and never sent anywhere or shown in a chat. */
    async words(){
        await fsp.mkdir(this.secrets,{recursive:true,mode:0o700});
        try{
            await fsp.writeFile(this.wordsFile,`Your Safecloud recovery words\n\n${words()}\n\nKeep a copy in your password manager. Without these words nobody can open what you saved, including Safecloud.\nUse them as the password when you open a .safecloud file in the Safecloud app.\n`,{flag:'wx',mode:0o600});
        }catch(e){if(e.code!=='EEXIST')throw e;}
        const line=(await fsp.readFile(this.wordsFile,'utf8')).split(/\r?\n/)[2]?.trim();
        return line&&line.split(' ').length>=7?line:fail(`The recovery words in ${this.wordsFile} have been changed. Put them back to open earlier saves.`);
    }

    /** Only the person's own ordinary files. Hidden folders and keys are left alone. */
    async collect(paths){
        const out=[],roots=[];
        const add=async(real,as)=>{
            const st=await fsp.lstat(real);
            if(st.isSymbolicLink())return;
            if(st.isDirectory()){
                out.push(A.directory(as));
                for(const n of (await fsp.readdir(real)).sort())if(!SKIP.test(n)&&!PRIVATE.test(n))await add(path.join(real,n),as+'/'+n);
            }else if(st.isFile()){
                if(out.length>20000)fail('That folder has too many files. Save a smaller one.');
                const blob=await fs.openAsBlob(real);
                out.push({...A.fromFile(blob,as),modified:Math.floor(st.mtimeMs)});
            }
        };
        for(const p of paths){
            const want=path.resolve(this.home,String(p).replace(/^~(?=[\\/]|$)/,this.home));
            let real;try{real=await fsp.realpath(want);}catch{fail(`There's nothing at ${p}. Check the path.`);}
            const rel=path.relative(this.home,real).split(path.sep);
            if(!inside(this.home,real)||real===this.home)fail(`${p} isn't in your home folder, so it can't be saved from here.`);
            if(rel.some(x=>x.startsWith('.'))||/^(Library|AppData)$/i.test(rel[0])||PRIVATE.test(path.basename(real)))fail(`${p} looks private to this computer, like a key or a setting. Save it with the Safecloud app if you mean to.`);
            if(inside(this.dir,real)||inside(real,this.dir))fail('That\'s your Safecloud folder itself. Pick what you want to put in it.');
            let as=path.basename(real);for(let i=2;roots.includes(as.toLowerCase());i++)as=path.basename(real,path.extname(real))+` (${i})`+path.extname(real);
            roots.push(as.toLowerCase());await add(real,as);
        }
        return out;
    }

    /** Writes beside the final name, then moves into place, so a half-written file is never mistaken for a save. */
    async file(dir,name,ext,estimate){
        await fsp.mkdir(dir,{recursive:true,mode:0o700});
        const {bavail,bsize}=await fsp.statfs(dir);
        if(bavail*bsize<estimate+50*1024**2)fail('There isn\'t enough room on this computer for that.');
        const part=path.join(dir,'.'+crypto.randomBytes(8).toString('hex')+'.part'),h=await fsp.open(part,'wx',0o600);
        return {
            write:async b=>{await h.writeFile(b);},
            close:async()=>{
                await h.sync();await h.close();
                for(let i=1;;i++){
                    const final=path.join(dir,name+(i>1?` (${i})`:'')+ext);
                    try{await fsp.link(part,final);await fsp.unlink(part);return final;}
                    catch(e){
                        if(e.code==='EEXIST')continue;
                        if(!['EPERM','ENOTSUP','EOPNOTSUPP','ENOSYS'].includes(e.code))throw e;
                        // Some USB drives have no links. Claim the name first, then move onto it.
                        try{await (await fsp.open(final,'wx')).close();}catch(x){if(x.code==='EEXIST')continue;throw x;}
                        await fsp.rename(part,final);return final;
                    }
                }
            },
            abort:async()=>{await h.close().catch(()=>{});await fsp.rm(part,{force:true});}
        };
    }
    async open(file,pass){
        const blob=await fs.openAsBlob(file),{opened}=await A.open(A.asSource(blob),pass);
        return opened[0];
    }
    async hash(entry){const h=crypto.createHash('sha256');for(let at=0;at<entry.size;at+=A.CHUNK)h.update(await entry.read(at,Math.min(A.CHUNK,entry.size-at)));return h.digest('hex');}

    async save({name,paths=[],texts=[]},progress=()=>{}){
        name=clean(name);
        const items=await this.collect(paths);
        for(const t of texts)items.push(A.fromFile(new File([t.encoding==='base64'?Buffer.from(t.content,'base64'):t.content],'x',{lastModified:Date.now()}),t.path.replace(/^(\.?\/)+/,'')));
        const files=items.filter(x=>x.kind==='file');
        if(!files.length)fail('There are no files to save.');
        const pass=await this.words(),plan=A.prepare(items);
        const {saved}=await A.create(items,pass,name,await this.file(this.dir,name,'.safecloud',plan.estimate),{progress:(n,all)=>progress(all?n/all*.7:0)});
        // Read it all back before saying it's safe.
        const {entries}=await this.open(saved,pass);let done=0;
        for(const f of files){
            const e=entries.find(x=>x.kind==='file'&&x.path===f.path);
            if(!e||await this.hash(e)!==await this.hash(f)){await fsp.rm(saved,{force:true});fail(`${f.path} changed while it was being saved. Try again when nothing is using it.`);}
            progress(.7+.3*(done+=f.size)/(plan.size||1));
        }
        return {saved:path.basename(saved,'.safecloud'),file:saved,files:files.length,bytes:plan.size};
    }
    async list(){
        let names=[];try{names=(await fsp.readdir(this.dir)).filter(n=>/^[^.].*\.safecloud$/.test(n));}catch(e){if(e.code!=='ENOENT')throw e;}
        return Promise.all(names.map(async n=>{const s=await fsp.stat(path.join(this.dir,n));return {name:n.slice(0,-10),saved:s.mtime.toISOString(),bytes:s.size};})).then(r=>r.sort((a,b)=>b.saved.localeCompare(a.saved)));
    }
    async find(name){
        const all=await this.list(),n=String(name).toLowerCase().trim(),hit=all.find(x=>x.name===name)||all.find(x=>x.name.toLowerCase()===n);
        return hit?path.join(this.dir,hit.name+'.safecloud'):fail(`There's no save called ${name}.${all.length?` You have: ${all.slice(0,10).map(x=>x.name).join(', ')}.`:''}`);
    }
    async inside(name){return (await this.open(await this.find(name),await this.words())).entries.filter(e=>e.kind==='file').map(e=>({path:e.path,bytes:e.size}));}
    pick(entries,only){
        const files=entries.filter(e=>e.kind==='file');if(!only?.length)return files;
        return [...new Set(only.flatMap(p=>{const hit=files.filter(e=>e.path===p||e.path.startsWith(p.replace(/\/$/,'')+'/'));return hit.length?hit:fail(`${p} isn't in that save.`);}))];
    }
    /** Always into a new folder, so nothing on the computer is overwritten. */
    async getBack({name,only},progress=()=>{}){
        const file=await this.find(name),{entries}=await this.open(file,await this.words()),files=this.pick(entries,only),all=files.reduce((n,e)=>n+e.size,0)||1;
        const base=path.join(this.dir,'Opened');await fsp.mkdir(base,{recursive:true,mode:0o700});
        let to;for(let i=1;!to;i++){const p=path.join(base,path.basename(file,'.safecloud')+(i>1?` (${i})`:''));try{await fsp.mkdir(p,{mode:0o700});to=p;}catch(e){if(e.code!=='EEXIST')throw e;}}
        let done=0;
        for(const e of files){
            const bits=e.path.split('/'),last=bits.pop(),ext=path.extname(last);
            await A.restore(e,await this.file(path.join(to,...bits),last.slice(0,last.length-ext.length),ext,e.size));progress((done+=e.size)/all);
        }
        return {folder:to,files:files.length};
    }

    /** A separate copy with its own words. The person's own words never leave this computer. */
    async share({name,only},progress=()=>{}){
        if(!this.jet)fail('Sharing needs the address of a Jet, which is a Safecloud server you trust. Add one in this extension\'s settings.');
        const {entries,label}=await this.open(await this.find(name),await this.words()),files=this.pick(entries,only);
        const size=A.prepare(files).estimate,jet=N.connection(this.jet),pass=words();
        let offer;try{offer=await N.info(jet,size);}catch(e){fail(e.message);}
        if(!offer.canSave)fail(`That's too big to share for free on this Jet. It has room for ${mb(offer.free.left)}, and this needs ${mb(N.cost(size))}.`);
        let out;try{out=await A.create(files,pass,label,await N.target(jet,size),{progress:(n,all)=>progress(all?n/all:0)});}catch(e){fail(`The Jet didn't keep it: ${e.message}`);}
        const {link}=out.saved,until=new Date(link.until*1000),dir=path.join(this.dir,'Shared');await fsp.mkdir(dir,{recursive:true,mode:0o700});
        const put=async(ext,text)=>{const t=await this.file(dir,clean(name),ext,text.length);await t.write(Buffer.from(text));return t.close();};
        const linkFile=await put('.safecloud-link.json',JSON.stringify(link));
        const how=await put(' - how to open.txt',`${clean(name)}\n\nOpen it before ${until.toString()}. After that the Jet may delete it.\n\n1. Go to ${this.jet}/Backup\n2. Choose Open archive, then Open Jet link, and pick the file ending in .safecloud-link.json\n3. Enter these words as the password:\n\n${pass}\n\nSend the link file one way and these words another, like email and a text. Anyone with both can open it.\n`);
        return {link_file:linkFile,how_to_open:how,until:until.toISOString(),files:files.length};
    }

    /** Big videos take longer than a chat will wait, so work carries on and can be checked. */
    async run(kind,name,fn,wait=40000){
        const id=kind+' '+clean(name);if(this.jobs.get(id)?.state==='working')fail('That\'s already being done. Check my_saves for progress.');
        const job={what:id,state:'working',percent:0};this.jobs.set(id,job);
        const work=fn(p=>{job.percent=Math.min(99,Math.floor(p*100));}).then(r=>{Object.assign(job,{state:'done',percent:100,result:r});return r;},e=>{Object.assign(job,{state:'failed',problem:e instanceof Problem?e.message:'It stopped unexpectedly.'});throw e;});
        work.catch(()=>{});let t;const slow=new Promise(r=>{t=setTimeout(()=>r(null),wait);});
        try{const r=await Promise.race([work,slow]);if(r){this.jobs.delete(id);return r;}}catch(e){this.jobs.delete(id);throw e;}finally{clearTimeout(t);}
        return {still_working:true,percent:job.percent,next:'It\'s big, so it\'s carrying on. Check my_saves in a minute. Keep this app open.'};
    }
    progress(){const all=[...this.jobs.values()];for(const [k,j] of this.jobs)if(j.state!=='working')this.jobs.delete(k);return all;}
}
const mb=n=>n<1024**2?`${Math.ceil(n/1024)} KB`:n<1024**3?`${(n/1024**2).toFixed(1)} MB`:`${(n/1024**3).toFixed(1)} GB`;
module.exports={Vault,Problem,mb};
