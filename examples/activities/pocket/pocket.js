'use strict';
(async function(){
    const $=id=>document.getElementById(id),say=text=>$('notice').textContent=text;
    let app,book,store,current,dirty=false,writing=false;
    const actions=query=>Array.from(document.querySelectorAll(query));
    function enable(value) {
        for(const el of actions('button,input,textarea'))el.disabled=!value;
    }
    function fail(e) {
        if(e.status===401||e.status===403) {
            enable(false);say('Access ended. Open Pocket again from Safecloud.');return;
        }
        say(({409:'This note changed elsewhere. Copy your edits and reopen it.',
            413:'This note is too large. Shorten the text or choose a smaller file.'})[e.status]||e.message);
    }
    function render(note) {
        current=note;dirty=false;
        $('label').value=note.value?.label||'';
        $('text').value=note.value?.text||'';
        $('attach').value='';
        const link=note.value?.attachment;
        $('file').hidden=!link;$('file').textContent=link?'Download '+link.name:'';
        for(const button of actions('#notes button'))button.setAttribute('aria-pressed',String(button.dataset.id===note.id));
        say(note.revision?'Saved · revision '+note.revision:'New note');
    }
    async function list() {
        const entries=[];let after='';
        for(;;) {
            const rows=await store.list({after});
            entries.push(...rows);if(rows.length<8)break;after=rows.at(-1).id;
        }
        entries.sort((a,b)=>b.value.time-a.value.time);
        $('notes').replaceChildren(...entries.map(n=>{
            const button=document.createElement('button');
            button.dataset.id=n.id;button.textContent=n.value.label;
            button.onclick=async()=>{
                if(dirty||writing)return say('Save this note first.');
                try {render(await store.get(n.id));}catch(e){fail(e);}
            };
            return button;
        }));
        return entries;
    }
    function fresh(){render({id:crypto.randomUUID(),revision:0,value:null});}
    $('new').onclick=()=>{if(dirty||writing)return say('Save this note first.');fresh();$('label').focus();};
    $('edit').oninput=()=>{dirty=true;say('Unsaved changes');};
    $('attach').onchange=()=>{if($('attach').files[0])say('Selected '+$('attach').files[0].name);};
    $('edit').onsubmit=async e=>{
        e.preventDefault();if(writing||!current)return;
        const label=$('label').value.trim(),text=$('text').value;
        if(!label)return say('Choose a title first.');
        try {
            writing=true;enable(false);
            let attachment=current.value?.attachment||null;
            const file=$('attach').files[0];
            if(file) {
                if(file.size>32768)throw Error('Choose a file of 32 KiB or less.');
                const obj=await app.storage.put(new Uint8Array(await file.arrayBuffer()));
                attachment={cid:obj.cid,name:file.name};
            }
            const value={label,text,attachment,time:Date.now()};
            const row=await store.set(current.id,value,current.revision);
            await list();render({...row,value});enable(true);
        } catch(e) {enable(true);fail(e);}
        finally {writing=false;}
    };
    $('file').onclick=async()=>{
        try {
            const {name,cid}=current.value.attachment;
            const bytes=await app.storage.get(cid);
            const a=document.createElement('a');a.download=name.split(/[\\/]/).pop();
            a.href=URL.createObjectURL(new Blob([bytes]));a.click();
            setTimeout(()=>URL.revokeObjectURL(a.href),5000);
        } catch(e){fail(e);}
    };
    $('rename').onsubmit=async e=>{
        e.preventDefault();if(writing)return;
        const title=$('title').value.trim();
        if(!title)return say('Choose a notebook title.');
        try {
            await app.invoke('rename',{title},book.version);
            book=await app.read();$('title').value=book.state.title;say('Notebook renamed');
        }catch(e){fail(e);}
    };
    try {
        app=await SafecloudSDK.connectApp();book=await app.read();store=app.db.collection('notes');
        if(app.access!=='write')throw Error('Open Pocket with the notes and files grant.');
        $('title').value=book.state.title;
        const rows=await list();if(rows.length)render(rows[0]);else fresh();enable(true);
        await app.subscribe(async change=>{
            if(change.version>book.version) {
                try {book=await app.read();$('title').value=book.state.title;}catch(e){fail(e);}
            }
        },()=>{enable(false);say('Disconnected. Reopen Pocket from Safecloud.');});
    } catch(e) {fail(e);}
})();
