'use strict';
const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{
    const item=document.createElement(tag);
    if(text!==undefined)item.textContent=text;
    if(cls)item.className=cls;
    return item;
};
const button=$('reload'),search=$('search');
let list=[];
function tile(entry) {
    const box=el('div',undefined,'tile'),row=el('article'),info=el('div',undefined,'info'),head=el('div',undefined,'identity');
    const details=el('details'),values=el('dl'),right=el('div',undefined,'tools');
    const action=el('button','Verify & download'),status=el('p','','feedback');
    status.setAttribute('role','status');
    head.append(el('h3',entry.name),el('span','v'+entry.version,'version'));
    info.append(head,el('p','Publisher '+entry.publisher.slice(0,10)+'…'+entry.publisher.slice(-6)));
    const avatar=el('div',entry.name[0].toUpperCase(),'logo');
    avatar.setAttribute('aria-hidden','true');
    row.append(avatar,info,right);
    right.append(el('span','✓ Signed','signature'),action);
    details.append(el('summary','Publication details'),values);
    for(const [label,value] of [['Publisher key',entry.publisher],['Content ID',entry.cid],['Previous version',entry.previous],
        ['Published',new Date(entry.published*1000).toISOString()]]) {
        if(!value)continue;
        const item=el('dd');
        item.append(el('code',value));values.append(el('dt',label),item);
    }
    action.onclick=async()=>{
        action.disabled=true;status.textContent='Verifying package…';
        try {
            const bundle=await entry.download();
            const count=Object.keys(bundle.pack.objects).length;
            const url=URL.createObjectURL(new Blob([JSON.stringify(bundle)],{type:'application/json'}));
            const link=el('a');link.href=url;link.download=entry.name+'-v'+entry.version+'-'+entry.publisher.slice(0,8)+'.json';
            link.click();setTimeout(()=>URL.revokeObjectURL(url),15000);
            status.textContent='Verified the manifest and '+count+' file'+(count===1?'':'s')+'. Download requested.';
        } catch {status.textContent='Could not verify this copy. Nothing was downloaded.';}
        finally {action.disabled=false;}
    };
    box.append(row,details,status);return box;
}
function draw() {
    const term=search.value.trim().toLowerCase();
    const visible=list.filter(row=>[row.name,row.publisher,row.cid].some(s=>s.toLowerCase().includes(term)));
    $('count').textContent=visible.length+' package'+(visible.length===1?'':'s');
    $('items').replaceChildren(...visible.map(tile));
    if(!visible.length)$('items').append(el('p',term?'No matching packages. Try a different name or key.':'No packages have been published here yet.','tile'));
}
async function refresh() {
    button.disabled=true;search.disabled=true;list=[];
    $('items').replaceChildren();$('state').textContent='Checking signatures…';
    try {
        list=(await SafecloudSDK.listPackages()).sort((a,b)=>a.name.localeCompare(b.name)||b.version-a.version);
        const count=new Set(list.map(row=>row.publisher)).size;
        $('state').textContent=count+' publisher'+(count===1?'':'s')+' · Signatures checked';
        search.disabled=false;draw();
    } catch {
        $('count').textContent='Registry unavailable';
        $('state').textContent='Could not verify the Jet directory.';
    } finally {button.disabled=false;}
}
search.addEventListener('input',draw);
button.onclick=refresh;
void refresh();
