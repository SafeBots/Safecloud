'use strict';
// Manual, reviewable folder sync. Only files in the directory handle selected
// by the user can be changed. Missing items never cause automatic deletions.
(function(global,build){
    if(typeof module!=='undefined'&&module.exports)module.exports=build(require('./codec'));
    else global.SafecloudFolderSync=build(global.SafecloudArchive);
})(globalThis,A=>{
    const {check,CHUNK}=A;
    async function equal(a,b,signal){
        if(!a||!b||a.kind!==b.kind||a.size!==b.size)return false;
        if(a.kind==='directory')return true;
        for(let i=0;i<a.size;i+=CHUNK){
            A.cancelled(signal);
            const n=Math.min(CHUNK,a.size-i);
            const [x,y]=await Promise.all([a.read(i,n),b.read(i,n)]);
            let same=true;
            for(let j=0;j<n;j++)if(x[j]!==y[j]){same=false;break;}
            x.fill(0);y.fill(0);
            if(!same)return false;
        }
        return true;
    }
    function index(entries){
        return new Map((entries.length?A.prepare(entries).entries:[]).map(e=>[e.path,e]));
    }
    async function compare(items,folder,prefix='',options={}){
        const fromArchive=index(items.filter(x=>x.path.startsWith(prefix)).map(e=>({...e,path:e.path.slice(prefix.length)})));
        const local=index(folder);
        const rows=[],paths=new Set([...fromArchive.keys(),...local.keys()]);
        let completed=0;
        await A.ordered(paths,3,async path=>{
            const archive=fromArchive.get(path),disk=local.get(path);
            check(!archive||!disk||archive.kind===disk.kind,'Rename the file or folder at '+path+' before syncing.');
            if(await equal(archive,disk,options.signal))return null;
            return {path,archive,disk,action:!archive?'import':!disk&&options.write?'restore':'skip'};
        },row=>{
            if(row)rows.push(row);
            options.progress?.(++completed,paths.size);
        },options.signal);
        return rows;
    }
    async function writeFile(root,row,options){
        const parts=A.normalize(row.path).split('/');
        let folder=root;
        if(row.archive.kind==='directory'){
            for(const piece of parts)folder=await folder.getDirectoryHandle(piece,{create:true});
            return;
        }
        const name=parts.pop();
        for(const piece of parts)folder=await folder.getDirectoryHandle(piece,{create:true});
        let handle;
        try{handle=await folder.getFileHandle(name);}
        catch(e){if(e.name!=='NotFoundError')throw e;}
        check(!!handle===!!row.disk,'The folder changed. Review the files again.');
        if(row.disk){
            const current=A.fromFile(await handle.getFile());
            check(current.modified===row.disk.modified&&await equal(current,row.disk,options.signal),
                'A file changed while you reviewed it. Check the folder again.');
        }
        const fresh=!handle;
        if(!handle)handle=await folder.getFileHandle(name,{create:true});
        try{
            const writer=await handle.createWritable();
            await A.restore(row.archive,{write:b=>writer.write(b),close:()=>writer.close(),abort:()=>writer.abort()},
                {signal:options.signal});
        }catch(e){if(fresh)await folder.removeEntry(name).catch(()=>{});throw e;}
    }
    async function apply(items,rows,prefix='',root,options={}){
        const entries=index(items);
        const changes=rows.filter(x=>x.action!=='skip');
        const exports=changes.filter(x=>x.action==='restore');
        check(!exports.length||root,'Select a writable folder first.');
        let imported=0,completed=0;
        for(const row of changes){
            A.cancelled(options.signal);
            if(row.action==='import'){
                check(row.disk,'Select a local file.');
                const path=A.normalize(prefix+row.path);
                entries.set(path,{...row.disk,path});
                imported++;
            }else{
                check(row.action==='restore'&&row.archive,'Choose a sync direction.');
                await writeFile(root,row,options);
            }
            options.progress?.(++completed,changes.length);
        }
        return {entries:entries.size?A.prepare([...entries.values()]).entries:[],imported,restored:exports.length};
    }
    return {compare,apply,equal};
});
