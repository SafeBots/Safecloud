'use strict';
// Optional bounded plain-text room profile. The canonical update log is a
// scoped Streams history. All admission still goes through SecureStore.
const Y=require('yjs'),crypto=require('node:crypto');
const room='Safecloud/room',type='Safecloud/yjs/v1',chat='Streams/chat/message';
const fail=(message='Invalid room update',status=400)=>{throw Object.assign(Error(message),{status});};
function update(doc,row) {
    if(row.type!==type || !row.content || row.content.length>8192)fail();
    const bytes=Buffer.from(row.content,'base64');
    if(bytes.length>6000 || bytes.toString('base64')!==row.content ||
        'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex')!==row.instructions)fail();
    try {
        const parsed=Y.decodeUpdate(bytes);
        if(parsed.structs.length>512 || parsed.structs.some(item=>
            !(item instanceof Y.Item) || !(item.content instanceof Y.ContentString) ||
            item.parentSub!==null || typeof item.parent==='string'&&item.parent!=='notes'))fail();
        const text=doc.getText('notes');
        Y.applyUpdate(doc,bytes);
        if(doc.store.pendingStructs || doc.store.pendingDs || doc.share.size!==1 || text.length>32768 ||
            !text.toString().isWellFormed() || text.toDelta().some(x=>typeof x.insert!=='string'||x.attributes))fail();
    } catch {fail();}
}
function validate(stream,entry,all) {
    if(stream.type!==room)return;
    if(entry.type===chat) {
        if(entry.instructions!==''||!entry.content.trim()||!entry.content.isWellFormed())fail();
        return;
    }
    if(entry.type!==type)fail();
    const rows=all('SELECT type,content,instructions FROM streams_message WHERE publisherId=? AND streamName=? AND type=? ORDER BY ordinal LIMIT 512',
        stream.publisherId,stream.name,type);
    if(rows.length>=512)fail('Room update limit',429);
    if(rows.some(r=>r.instructions===entry.instructions))fail('Duplicate room update',409);
    const doc=new Y.Doc();
    try {
        for(const row of rows)update(doc,row);
        update(doc,entry);
    } finally {doc.destroy();}
}
module.exports={validate,room,type,chat};
