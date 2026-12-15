'use strict';
(function(global,build){
    if(typeof module!=='undefined'&&module.exports)module.exports=build(require('./codec'));
    else global.SafecloudFileStorage=build(global.SafecloudArchive);
})(globalThis,A=>{
    const {check,ordered,CHUNK}=A;
    const extension='.safecloud';
    function nameFor(type='archive'){
        const d=new Date().toISOString().replace(/[T:]/g,'-').slice(0,19);
        return 'Safecloud-'+d+(type==='archive'?extension:'.safecloud-link.json');
    }
    function download(file,name){
        const link=document.createElement('a');
        const url=URL.createObjectURL(file);
        link.href=url;link.download=name;link.rel='noopener';
        document.body.append(link);link.click();link.remove();
        setTimeout(()=>URL.revokeObjectURL(url),60000);
    }
    async function driveTarget(api,place,estimate){
        const {id}=await (await api('/api/archives/begin','POST',{place,estimate})).json();
        const base='/api/archives/'+id+'/';
        let offset=0;
        return {
            async write(b){
                const ack=await (await api(base+'write?offset='+offset,'POST',b,true)).json();
                offset+=b.length;
                check(ack.offset===offset,'The desktop Client did not save this part.');
            },
            async close({bytes}){
                check(offset===bytes);
                return (await api(base+'finish?offset='+bytes,'POST',{})).json();
            },
            abort(){return api(base+'abort','POST',{});}
        };
    }
    function driveSource(api,archive){
        return {size:archive.bytes,async read(start,length){
            const result=new Uint8Array(length);
            for(let at=0;at<length;at+=CHUNK+28){
                const take=Math.min(length-at,CHUNK+28);
                const body=await api('/api/archives/'+archive.id+'?start='+(start+at)+'&length='+take);
                const piece=new Uint8Array(await body.arrayBuffer());
                check(piece.length===take,'Reconnect the drive and open the archive again.');
                result.set(piece,at);
            }
            return result;
        }};
    }
    async function fileTarget(handle){
        const writer=await handle.createWritable();
        return {write:b=>writer.write(b),abort:()=>writer.abort(),
            async close(){await writer.close();return {handle,name:handle.name};}};
    }
    // The fallback uses immutable Blob parts so it never creates a single
    // archive-sized ArrayBuffer. The browser manages Blob storage.
    function blobTarget(name){
        const parts=[];
        return {write(b){parts.push(new Blob([b]));},
            close({bytes}){
                const file=new File(parts,name,{type:'application/octet-stream'});
                check(file.size===bytes);parts.length=0;
                download(file,name);return {name,download:true};
            },abort(){parts.length=0;}};
    }
    // Use temporary origin-private disk storage when no save picker exists.
    // Only encrypted archives are staged. Restoring plaintext never uses OPFS.
    async function staged(name,estimate){
        let root,handle;
        const temp='safecloud-'+A.hex(A.random(16))+'.partial';
        const remove=async()=>{if(root&&handle)await root.removeEntry(temp).catch(()=>{});};
        try{
            root=await navigator.storage.getDirectory();
            const space=await navigator.storage.estimate();
            if(Number.isFinite(space?.quota)&&space.quota-(space.usage||0)<estimate)return null;
            handle=await root.getFileHandle(temp,{create:true});
            if(typeof handle.createWritable!=='function'){await remove();return null;}
            const writer=await handle.createWritable();
            return {write:b=>writer.write(b),async abort(){await writer.abort().catch(()=>{});await remove();},
                async close({bytes}){
                    await writer.close();
                    const file=await handle.getFile();
                    check(file.size===bytes,'The temporary archive is incomplete.');
                    download(file,name);
                    // Keep the Blob alive long enough for a browser-managed download.
                    setTimeout(remove,65000);
                    return {name,download:true};
                }};
        }catch(_){await remove();return null;}
    }
    async function saveFile({name=nameFor(),archive=true,estimate=0,forceDownload=false}={}){
        if(!forceDownload&&typeof globalThis.showSaveFilePicker==='function'){
            const options={suggestedName:name};
            if(archive)options.types=[{description:'Safecloud archive',accept:{'application/octet-stream':[extension]}}];
            return fileTarget(await globalThis.showSaveFilePicker(options));
        }
        if(archive&&estimate>=8*CHUNK){
            const target=await staged(name,estimate);
            if(target)return target;
        }
        return blobTarget(name);
    }
    async function copy(source,target,options={}){
        function* offsets(){for(let i=0;i<source.size;i+=CHUNK)yield i;}
        let bytes=0;
        try{
            await ordered(offsets(),3,offset=>source.read(offset,Math.min(source.size-offset,CHUNK)),
                async b=>{await target.write(b);bytes+=b.length;options.progress?.(bytes,source.size);},options.signal);
            A.cancelled(options.signal);check(bytes===source.size);
            return await target.close({bytes});
        }catch(e){await Promise.resolve().then(()=>target.abort?.()).catch(()=>{});throw e;}
    }
    // Directory restore always creates a new top-level folder. Existing files
    // on disk are never opened for writing.
    async function freshFolder(parent,name){
        for(let n=0;n<100;n++){
            const candidate=n?name+' ('+n+')':name;
            try{await parent.getDirectoryHandle(candidate);}
            catch(e){
                if(e.name==='NotFoundError')return parent.getDirectoryHandle(candidate,{create:true});
                if(e.name!=='TypeMismatchError')throw e;
            }
        }
        throw Error('Choose an empty location to restore the folder.');
    }
    async function restoreFolder(entries,prefix,options={}){
        check(typeof globalThis.showDirectoryPicker==='function','Restore individual files or open this archive in a browser with folder access.');
        const base=await globalThis.showDirectoryPicker({mode:'readwrite'});
        const name='Safecloud restore '+new Date().toISOString().slice(0,10);
        const root=await freshFolder(base,name);
        const subset=A.prepare(entries.filter(e=>e.path.startsWith(prefix)&&e.path!==prefix.slice(0,-1))
            .map(e=>({...e,path:e.path.slice(prefix.length)})));
        const directories=new Map([['',root]]);
        let completed=0;
        for(const e of subset.entries){
            A.cancelled(options.signal);
            const at=e.path.lastIndexOf('/');
            const parent=directories.get(at<0?'':e.path.slice(0,at));
            const leaf=A.safeName(e.path.slice(at+1));
            if(e.kind==='directory'){
                // Case-insensitive disks can have collisions even in a new folder.
                try{await parent.getDirectoryHandle(leaf);throw Error('Two folders share a disk name. Restore them individually.');}
                catch(err){if(err.name!=='NotFoundError')throw err;}
                directories.set(e.path,await parent.getDirectoryHandle(leaf,{create:true}));
            }else{
                try{await parent.getFileHandle(leaf);throw Error('Two files share a disk name. Restore them individually.');}
                catch(err){if(err.name!=='NotFoundError')throw err;}
                const h=await parent.getFileHandle(leaf,{create:true});
                try{
                    await A.restore(e,await fileTarget(h),{...options,progress:n=>options.progress?.(completed+n,subset.size)});
                }catch(error){await parent.removeEntry(leaf).catch(()=>{});throw error;}
                completed+=e.size;
            }
        }
        return root.name;
    }
    async function selection(handle,prefix='',out=[],signal){
        A.cancelled(signal);
        const path=prefix+A.safeName(handle.name);
        if(handle.kind==='directory'){
            out.push(A.directory(path));
            for await(const h of handle.values())await selection(h,path+'/',out,signal);
        }else out.push(A.fromFile(await handle.getFile(),path));
        check(out.length<=100000,'Choose a smaller folder or split this backup into volumes.');
        return out;
    }
    return {nameFor,download,driveTarget,driveSource,fileTarget,saveFile,copy,restoreFolder,selection};
});
