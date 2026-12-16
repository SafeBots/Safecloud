'use strict';
const icons={
    gear:'M10 2h4l.5 2.6 2.2 1.2 2.5-.9 2 3.4-2 1.8v3.6l2 1.8-2 3.4-2.5-.9-2.2 1.2L14 22h-4l-.5-2.6L7.3 18l-2.5.9-2-3.4 2-1.8v-3.6l-2-1.8 2-3.4 2.5.9 2.2-1.2L10 2ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
    menu:'M3 6h18M3 12h18M3 18h18',close:'m5 5 14 14M19 5 5 19',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
    arrow:'M4 12h16m-6-6 6 6-6 6',launch:'M5 19 19 5M7 5h12v12',copy:'M9 8h11v13H9ZM4 16V3h11',
    code:'m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
    plug:'M6 9h12v3a6 6 0 0 1-12 0ZM9 3v6m6-6v6m-3 9v4',
    lock:'M5 10h14v11H5ZM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',
    cloud:'M7 18a5 5 0 1 1 0-10A6.5 6.5 0 0 1 19 10a4 4 0 1 1-1 8Z',
    stack:'m2 8 10-5 10 5-10 5Zm0 5 10 5 10-5M2 17l10 5 10-5',
    db:'M4 6c0-4 16-4 16 0s-16 4-16 0v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0',
    link:'m10 14 4-4m-5-1L7 11a4 4 0 0 0 6 6l2-2m0-6-2 2m2 4 3-3a4 4 0 0 0-6-6L9 9',
    check:'m4 12 5 5L20 6',key:'M15 13a5 5 0 1 0-4-4L3 17v4h4v-3h3v-3Z',
    edit:'M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Zm-2 2 4 4',
    bolt:'m13 2-9 12h7l-1 8 10-13h-8Z',
    terminal:'M3 5h18v14H3ZM7 9l3 3-3 3m6 0h4'
};
const icon=(name,size=19)=>'<svg aria-hidden="true" width="'+size+'" height="'+size+
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[name]+'"/></svg>';
const esc=x=>String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function pill(text,tone='good') {return '<span class="pill '+tone+'"><i></i>'+esc(text)+'</span>';}
function code(source,label='Terminal') {
    return '<div class="example"><div class="codebar">'+icon('terminal',16)+'<span>'+esc(label)+'</span>'+
        '<button type="button" data-copy>'+icon('copy',15)+'<span>Copy</span></button></div>'+
        '<pre tabindex="0" aria-label="'+esc(label)+'"><code>'+esc(source.trim())+'</code></pre></div>';
}
function head(id,text) {return '<h2 id="'+id+'"><a href="#'+id+'">'+esc(text)+'</a></h2>';}
function note(title,body,tone='') {
    return '<aside class="notice '+tone+'"><strong>'+esc(title)+'</strong><p>'+body+'</p></aside>';
}
function cards(entries) {
    return '<div class="cards">'+entries.map(([ico,title,to,body,link])=>
        '<a class="card" href="'+to+'"><span class="icon">'+icon(ico,21)+'</span><h3>'+esc(title)+'</h3><p>'+body+
        '</p><span class="action">'+esc(link)+icon('arrow',17)+'</span></a>').join('')+'</div>';
}
function table(labels,rows) {
    const cells=(tag,row)=>'<tr>'+row.map((x,i)=>'<'+tag+' data-label="'+esc(labels[i])+'">'+x+'</'+tag+'>').join('')+'</tr>';
    return '<div class="matrix"><table><thead>'+cells('th',labels)+'</thead><tbody>'+rows.map(r=>cells('td',r)).join('')+'</tbody></table></div>';
}
function flow(parts,title) {
    const items=parts.map(([ico,title,label])=>'<div class="node"><span>'+icon(ico,24)+'</span><strong>'+
        esc(title)+'</strong><small>'+esc(label)+'</small></div>');
    return '<figure class="flow"><figcaption>'+esc(title)+'</figcaption><div class="steps">'+
        items.join('<i>'+icon('arrow',22)+'</i>')+'</div></figure>';
}
function example(id,title,body,command,link,action) {
    return '<section class="sample">'+head(id,title)+'<p>'+body+'</p>'+code(command)+
        (link?'<a class="action" href="'+link+'">'+esc(action)+icon('arrow',17)+'</a>':'')+'</section>';
}
function link(slug,text){return '<a href="'+slug+'.html">'+esc(text)+'</a>';}
function stored(path,label) {
    return '<span class="path">'+esc(label)+' <code>'+esc(path)+'</code></span>';
}
module.exports={esc,icon,pill,code,note,head,cards,table,flow,example,link,stored};
