'use strict';
// One bounded, pull-based transfer per approved source. The sender cannot
// initiate a write. The recipient rechecks policy, capacity, CID and read-back.
(() => {
    const L=window.DropLink, D=window.DropInventory, here=location.origin;
    const protocol='safecloud.drop.copy.1';
    const button=(label,click)=>{
        const b=document.createElement('button');
        b.className='quiet'; b.type='button'; b.textContent=label; b.onclick=click;
        return b;
    };
    function source(origin, key, available) {
        const row=document.createElement('div');
        row.className='address-row';
        const header=document.createElement('div'), name=document.createElement('span');
        header.className='row';
        name.className='address';
        name.textContent=origin;
        const actions=document.createElement('div'), info=document.createElement('p');
        info.setAttribute('role','status');
        header.append(name,actions);
        row.append(header,info);
        const allowed=()=>available().includes(origin);
        let session=null, disposed=false, opted=false, done=false, busy=false;
        const task = button('Copy encrypted chunks', async()=>{
            if (busy || disposed) return;
            busy=task.disabled=true;
            try {
                if (opted) close('Copy paused. Verified chunks remain in both places.');
                const record=await L.change(p=>{
                    if (!p || p.key!==key) throw Error();
                    const copies=opted ? p.copies.filter(o=>o!==origin) : [...new Set([...p.copies,origin])];
                    return {...p,copies};
                });
                opted=record.copies.includes(origin);
                if (opted) {
                    done=false;
                    if (allowed()) start();
                }
                paint();
            } catch (_) {close('Could not save the copy preference.');}
            finally {task.disabled=busy=false;}
        });
        const popup=button('Open original address',()=>start(true));
        actions.append(task,popup);
        popup.hidden=true;
        function paint() {
            task.textContent=opted?'Pause copies':!allowed()?'Copy when available':done?'Check copies again':'Copy encrypted chunks';
            if (!allowed()) {
                close(opted?'Waiting for a signed notice from the Jet.':'No active transfer from this address.');
                popup.hidden=true;
            } else if (opted && !session && !done) start();
            else if (!opted && !done && !info.textContent) info.textContent='The Jet has approved this source. Choose whether to contact it.';
        }
        function send(s,kind,data={}) {
            s.peer.postMessage({kind,protocol, session:s.id,...data},origin);
        }
        function close(message,offer=false) {
            const s=session;
            session=null;
            if (s) {
                clearTimeout(s.deadline);
                try {send(s,'stop');} catch (_) {}
                s.frame?.remove();
            }
            if (message) info.textContent=message;
            popup.hidden=!offer;
        }
        function start(top=false) {
            if (!allowed() || !opted || disposed) return;
            close();
            delete row.dataset.result;
            const s={id:L.nonce(),seen:0,bytes:0,added:0,summary:null,sequence:Promise.resolve()};
            const url=origin+'/Drop/widget#'+new URLSearchParams({to:here,session:s.id});
            session=s;
            if (top) {
                // Keep the window reference solely for origin-bound postMessage.
                s.peer=window.open(url,'_blank','popup,width=620,height=650');
                if (!s.peer) {done=true;close('Allow a new window to open the original address.',true); return;}
            } else {
                const frame=document.createElement('iframe');
                frame.title='Use the saved Drop at '+origin;
                frame.referrerPolicy='no-referrer';
                frame.setAttribute('allow','storage-access');
                frame.hidden=true;
                s.frame=frame;
                frame.src=url;
                row.append(frame);
                s.peer=frame.contentWindow;
            }
            info.textContent='Checking the saved Drop…';
            wait(s,top?30000:9000);
        }
        function wait(s,ms=30000) {
            clearTimeout(s.deadline);
            s.deadline=setTimeout(()=>{
                if (s!==session) return;
                done=true;
                close('The browser could not open the saved Drop here. Try the original address in a separate window.',true);
            },ms);
        }
        async function next(s, m) {
            if (s!==session || !allowed() || !opted) return;
            clearTimeout(s.deadline);
            if (m.kind==='gesture' && s.frame) {
                s.frame.hidden=false;
                popup.hidden=false;
                info.textContent='The browser may need permission. You can also open the original address separately.';
                wait(s,180000);
                return;
            }
            if (m.kind==='approval' && !s.frame) {
                s.requested=null;
                info.textContent='Confirm in the original window if you recognize both addresses.';
                wait(s,60000);
                return;
            }
            if (m.kind==='blocked') {
                done=true;
                close('Access was not granted. Check the original Drop, saved page and browser profile.',true);
                return;
            }
            const record=await L.settings();
            if (session!==s) return;
            if (!record || record.key!==key || !record.copies.includes(origin)) throw Error('Approval changed.');
            if (m.kind==='challenge' && !s.requested && typeof m.nonce==='string' && /^[a-f0-9]{64}$/.test(m.nonce)) {
                const envelope=await L.proof(origin,here,m.nonce);
                const auth=await L.verified(envelope,{kind:'proof',key,origin:here,from:origin,nonce:m.nonce});
                if (s!==session || !allowed() || !opted) return;
                s.requested=auth.expiresAt;
                send(s,'request',{envelope,nonce:m.nonce,after:s.after??null});
                wait(s);
                return;
            }
            if (!s.requested || s.requested<=Date.now()) throw Error('Fresh Jet approval required.');
            s.requested=null;
            if (m.kind==='summary' && !s.summary) {
                const {bytes,chunks,protectedBytes}=m.summary||{};
                if (![bytes,chunks,protectedBytes].every(n=>Number.isSafeInteger(n)&&n>=0)) throw Error('Invalid Drop inventory.');
                s.summary={bytes,chunks,protectedBytes};
                const cursor=record.progress?.[origin];
                if (cursor && cursor.after && cursor.bytes<=bytes && cursor.seen<=chunks) {
                    s.after=cursor.after; s.seen=cursor.seen; s.bytes=cursor.bytes;
                    s.checkAgain=true;
                }
                if (s.frame) s.frame.hidden=true;
                popup.hidden=true;
                info.textContent='Checking '+chunks+' encrypted chunks…';
                wait(s);
                return;
            }
            if (m.kind!=='batch' || !s.summary) throw Error('Unexpected copy response.');
            const {items,done:last,next:cursor}=m.batch||{};
            if (typeof last!=='boolean' || !Array.isArray(items) || items.length>8 ||
                (!items.length && !last) || (items.at(-1)?.cid??null)!==cursor ||
                items.some((x,i)=>typeof x?.cid!=='string' || x.cid<=(i?items[i-1].cid:s.after||''))) {
                throw Error('Invalid encrypted batch.');
            }
            const result=await D.receive(items);
            if (s!==session) return;
            s.seen+=result.chunks; s.bytes+=result.bytes; s.added+=result.added; s.after=cursor;
            const repeat=last && s.checkAgain;
            const progress={after:cursor,seen:s.seen,bytes:s.bytes};
            await L.change(p=>{
                if (!p || p.key!==key || !p.copies.includes(origin) || session!==s) throw Error('Copy paused.');
                p.progress ||= {};
                if (!last) p.progress[origin]=progress;
                else {
                    delete p.progress[origin];
                    if (!repeat) p.copies=p.copies.filter(o=>o!==origin);
                }
                return p;
            });
            if (s!==session) return;
            if (!last) {
                info.textContent='Checked '+s.seen+' of '+s.summary.chunks+' chunks · '+s.bytes+' bytes.';
                wait(s);
                return;
            }
            if (repeat) {
                // Resuming skips earlier batches for speed. Revisit them before
                // reporting completion in case local storage changed meanwhile.
                s.seen=0; s.bytes=0; s.after=null; s.checkAgain=false;
                info.textContent='Rechecking earlier batches…';
                send(s,'again');
                wait(s);
                return;
            }
            done=true;
            opted=false;
            const changed=s.summary.chunks!==s.seen || s.summary.bytes!==s.bytes;
            const end=changed?'The original changed. Check copies again.':
                'Verified '+s.seen+' encrypted chunks · '+s.bytes+' bytes. The original was kept.';
            close(end+(s.summary.protectedBytes?' Reservation priority stays with the original.':''));
            row.dataset.result=changed?'changed':'complete';
            paint();
        }
        function message(e) {
            const s=session, m=e.data;
            if (!s || e.origin!==origin || e.source!==s.peer || !m || m.protocol!==protocol || m.session!==s.id) return;
            s.sequence=s.sequence.then(()=>next(s,m)).catch(e=>{
                if (session!==s) return;
                done=true;
                close(e.message+' The original was kept.',true);
            });
        }
        window.addEventListener('message',message);
        return {row, update(p) {
            opted=p.copies.includes(origin);
            if (!opted && session) close('Copy paused.');
            paint();
        }, remove() {
            disposed=true;
            close();
            window.removeEventListener('message',message);
            row.remove();
        }};
    }
    window.DropCopy=Object.freeze({source});
})();
