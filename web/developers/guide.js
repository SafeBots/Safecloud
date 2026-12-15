'use strict';
(function(){
    const $=id=>document.getElementById(id);
    const menu=$('navigation'),openMenu=$('menuButton'),shade=$('shade');
    function toggle(on) {
        shade.hidden=!on;menu.classList.toggle('open',on);
        openMenu.setAttribute('aria-expanded',String(on));
        openMenu.setAttribute('aria-label',on?'Close navigation':'Open navigation');
        document.body.classList.toggle('menuOpen',on);
        if(on)menu.querySelector('[aria-current]')?.focus();
    }
    openMenu.onclick=()=>toggle(shade.hidden);
    shade.onclick=()=>{toggle(false);openMenu.focus();};
    matchMedia('(min-width: 951px)').addEventListener('change',()=>toggle(false));
    const active=menu.querySelector('[aria-current]');
    if(active&&active.offsetTop+active.offsetHeight>menu.clientHeight)menu.scrollTop=active.offsetTop-menu.clientHeight/2;
    const dialog=$('search'),matches=$('matches'),input=$('query');
    function search() {
        const terms=input.value.trim().toLowerCase().split(/\s+/);
        const results=window.SafecloudTopics.filter(page=>terms.every(part=>page.search.includes(part)||page.section.toLowerCase().includes(part)));
        matches.replaceChildren(...results.map(page=>{
            const a=document.createElement('a'),section=document.createElement('small');
            section.textContent=page.section;a.href=page.url;a.textContent=page.label;a.append(section);return a;
        }));
        matches.scrollTop=0;
        if(!results.length)matches.textContent='No matching guides. Try a shorter search.';
    }
    function show() {toggle(false);input.value='';search();dialog.showModal();input.focus();}
    input.oninput=search;
    $('searchButton').onclick=show;
    $('closeSearch').onclick=()=>dialog.close();
    dialog.onclick=e=>{if(e.target===dialog)dialog.close();};
    document.addEventListener('keydown',e=>{
        if(dialog.open) {
            const current=document.activeElement;
            if(e.key==='Enter'&&current===input) {e.preventDefault();matches.querySelector('a')?.click();}
            if(e.key==='ArrowDown'||e.key==='ArrowUp') {
                e.preventDefault();
                const list=[input,...matches.querySelectorAll('a')];
                list[(list.indexOf(current)+(e.key==='ArrowDown'?1:-1)+list.length)%list.length].focus();
            }
        } else if(e.key==='Escape'&&!shade.hidden)shade.onclick();
        else if((e.key==='/'||((e.metaKey||e.ctrlKey)&&e.key==='k'))&&!/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) {
            e.preventDefault();show();
        }
    });
    for(const b of document.querySelectorAll('[data-copy]')) {
        b.onclick=async()=>{
            const code=b.closest('.example').querySelector('code');
            const label=b.querySelector('span');
            try {
                await navigator.clipboard.writeText(code.textContent);
                label.textContent='Copied';
            } catch {
                const range=document.createRange();range.selectNodeContents(code);
                getSelection().removeAllRanges();getSelection().addRange(range);
                label.textContent='Selected';
            }
            clearTimeout(b.restore);b.restore=setTimeout(()=>label.textContent='Copy',2000);
        };
    }
    const picker=$('scenario');
    if(picker) {
        function choose() {
            for(const row of document.querySelectorAll('[data-choice]'))row.hidden=row.dataset.choice!==picker.value;
        }
        picker.onchange=choose;choose();
    }
})();
