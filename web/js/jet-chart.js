'use strict';
(() => {
    const $ = id => document.getElementById(id);
    const units = ['B','KiB','MiB','GiB','TiB','PiB'];
    const time = new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
    const shortTime = new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',hour12:false});
    const counts = new Intl.NumberFormat();
    const definitions = {
        traffic:[['bytesPushed','Sent to Drops'],['bytesServed','Served by Drops']],
        storage:[['capacityBytes','Offered'],['storedBytes','Used']],
        people:[['clients','Client connections'],['drops','Connected Drops']],
        drop:[['storedBytes','Stored'],['servedBytes','Served']],
        rate:[['writeRate','Written'],['serveRate','Served']],
        earnings:[['earningRate','Estimated SBUX/min']]
    };
    const span = {'1m':60000,'5m':300000,'1h':3600000,'24h':86400000};
    function bytes(n) {
        if (!Number.isFinite(n)) return 'Unavailable';
        let i=0;
        while (n>=1024 && i<units.length-1) { n/=1024; i++; }
        return n.toFixed(i&&n<100?1:0)+' '+units[i];
    }
    const count = n => Number.isFinite(n)?counts.format(n):'Unavailable';
    const speed = n => Number.isFinite(n) ? bytes(Math.round(n))+'/s' : '—';
    const credits = n => Number.isFinite(n) ? (n>0 && n<0.000001 ? '<0.000001' : n.toFixed(6)) : '—';
    function duration(n) {
        if (!Number.isFinite(n)) return 'Unavailable';
        if (n<60) return Math.trunc(n)+'s';
        if (n<3600) return Math.floor(n/60)+'m '+Math.floor(n%60)+'s';
        return (n>=86400?Math.floor(n/86400)+'d ':'')+Math.floor(n/3600%24)+'h '+Math.floor(n%3600/60)+'m';
    }

    function html(tag,cls,text) {
        const item=document.createElement(tag);
        if (cls) item.className=cls;
        item.textContent=text;
        return item;
    }
    function svg(tag,props,label) {
        const e=document.createElementNS('http://www.w3.org/2000/svg',tag);
        for (const [key,value] of Object.entries(props)) e.setAttribute(key,value);
        if (label!==undefined) e.textContent=label;
        return e;
    }
    function tr(values,tag='td') {
        const row=document.createElement('tr');
        for (const value of values) row.append(html(tag,'',value));
        return row;
    }
    function graph() {
        const plot=$('plot');
        if (!plot) return null;
        let index=null, state=null, times=[], fields, fmt;
        const root=svg('svg',{role:'img',width:'100%',height:'100%',focusable:'false'});
        const surface=svg('g',{}), guide=svg('line',{class:'guide-line'}), tooltip=svg('g',{class:'tooltip'});
        const prompt=html('span','hint','');
        const slider=html('div','scrub','');
        slider.tabIndex=0;
        slider.setAttribute('role','slider');
        slider.setAttribute('aria-label','Measurement time');
        slider.setAttribute('aria-valuemin','0');
        plot.append(root,slider,prompt);
        root.append(surface,guide,tooltip);
        function values(row,latest) {
            const items=[];
            for (const [key,label] of fields) {
                const name=html('span','',label);
                const amount=html('strong','',fmt(row[key]));
                const item=html('div','','');
                item.append(name,amount);
                items.push(item);
            }
            $('series').replaceChildren(...items);
            const t = time.format(row.at);
            $('graphUnit').textContent=(latest?'Latest · ':'')+t;
            slider.setAttribute('aria-valuetext', t+', '+fields.map(([k,n])=>n+' '+fmt(row[k])).join(', '));
        }
        function select(i) {
            if (!times.length) return;
            index=i==null?null:Math.min(times.length-1,Math.max(0,i));
            const pos=index??times.length-1, {x,y,row}=times[pos];
            slider.setAttribute('aria-valuenow',pos);
            guide.setAttribute('x1',x);
            guide.setAttribute('x2',x);
            guide.setAttribute('visibility',index===null?'hidden':'visible');
            tooltip.replaceChildren();
            for (const [j,v] of y.entries()) {
                if (v!=null) tooltip.append(svg('circle',{cx:x,cy:v,r:4,class:'point c'+j}));
            }
            values(row,index===null);
        }
        function draw() {
            if (!state || plot.clientWidth<10 || !plot.clientHeight) return;
            const {history,mode}=state;
            const rows=history.points;
            if (!rows.length) { clear(); return; }
            // Drop charts use a fixed, trailing clock window. A new sample
            // moves existing measurements left without inventing older data.
            const extent=span[history.range]||span['5m'];
            const length=history.trailing ? extent : Math.min(extent,Math.max(10000,history.at-rows[0].at));
            const h=plot.clientHeight,w=plot.clientWidth;
            root.setAttribute('viewBox','0 0 '+w+' '+h);
            fields=definitions[mode];
            fmt=mode==='people'?count:mode==='rate'?speed:mode==='earnings'?credits:bytes;
            plot.dataset.metric=mode;
            $('series').dataset.metric=mode;
            const top=13,left=mode==='people'?48:mode==='rate'||mode==='earnings'?80:72,right=12,bottom=h-30,inner=w-left-right;
            const max=Math.max(0,...rows.flatMap(r=>fields.map(([k])=>r[k]||0)));
            const steps=h>=200 ? 4 : 3;
            const precision=mode==='earnings'?1e6:1;
            const step=Math.max(1,Math.ceil(max*precision/steps))/precision;
            const high=step*steps;
            const end=history.at, begin=end-length;
            const elements=[];
            for (let k=0;k<=steps;k++) {
                const y=bottom-(bottom-top)*k/steps;
                elements.push(svg('line',{x1:left-1,x2:w-right,y1:y,y2:y,class:'grid'}));
                const value=k*step;
                const tick=mode==='earnings' && value>=1000 ? value.toExponential(2) : fmt(value);
                elements.push(svg('text',{x:left-10,y:y+4,'text-anchor':'end'},tick));
            }
            const n=inner<176 ? 1 : w<440 ? 2 : w<720 ? 4 : 6;
            const label=length<=300000?time:shortTime;
            for (let k=0;k<=n;k++) {
                elements.push(svg('text',{x:left+inner*k/n,y:h-6,'text-anchor':k===n?'end':k===0?'start':'middle'},label.format(begin+length*k/n)));
            }
            times=rows.map(row=>({
                x:left+inner*Math.min(1,Math.max(0,(row.at-begin)/length)),
                y:fields.map(([k])=>Number.isFinite(row[k])?bottom-(bottom-top)*row[k]/high:null),row
            }));
            for (let j=0;j<fields.length;j++) {
                let d='', area='', last=null, previousX;
                for (const {x,y,row} of times) {
                    const connect=y[j]!==null && last!=null && row.at-last <= history.interval*2.1;
                    if (!connect && last!==null) area+='L'+previousX+' '+bottom+'Z ';
                    if (y[j]===null) { last=null; continue; }
                    const at=x.toFixed(2), coord=at+' '+y[j].toFixed(2)+' ';
                    d+=(connect?'L':'M')+coord;
                    // Fill only continuous runs. Time spent asleep or in
                    // a suspended browser tab is a gap, not measured traffic.
                    if (!connect) {
                        area+='M'+at+' '+bottom+' ';
                        elements.push(svg('circle',{cx:x,cy:y[j],r:2.5,class:'point c'+j}));
                    }
                    area+='L'+coord;
                    previousX=at;
                    last=row.at;
                }
                if (last!==null) area+='L'+previousX+' '+bottom+'Z ';
                if (history.trailing && area) elements.unshift(svg('path',{d:area,class:'haze c'+j}));
                if (d) elements.push(svg('path',{d,class:'line c'+j,fill:'none'}));
            }
            surface.replaceChildren(...elements);
            root.setAttribute('aria-label',fields.map(([,n])=>n).join(' and ')+', '+rows.length+' measurements. See the data table for details.');
            guide.setAttribute('y1',top);
            guide.setAttribute('y2',bottom);
            slider.setAttribute('aria-valuemax',times.length-1);
            slider.tabIndex=times.length>1?0:-1;
            prompt.hidden=rows.length>1 && max!==0;
            prompt.textContent=rows.length<2?'Collecting the first samples…':history.empty||'No activity yet';
            $('graphHint').textContent='Last '+({'1m':'minute','5m':'5 minutes','1h':'hour','24h':'24 hours'}[history.range])+
                ' · '+rows.length+' sample'+(rows.length===1?'':'s');
            const table=$('tableBody').closest('details');
            if (!history.trailing || !table || table.open) {
                $('tableHead').replaceChildren(tr(['Local time',...fields.map(([,name])=>name)],'th'));
                const exact=mode==='people'||mode==='earnings'?fmt:mode==='rate'
                    ? n=>Number.isFinite(n)?count(Math.round(n))+' B/s':'—'
                    : n=>Number.isFinite(n)?count(n)+' B':'Unavailable';
                $('tableBody').replaceChildren(...rows.slice().reverse().map(r=>tr([
                    time.format(r.at), ...fields.map(([k])=>exact(r[k]))
                ])));
            }
            select(index);
        }
        function clear() {
            surface.replaceChildren(); tooltip.replaceChildren(); guide.setAttribute('visibility','hidden');
            for (const id of ['tableHead','tableBody','series','graphHint','graphUnit']) $(id).replaceChildren();
            state=null; times=[]; index=null;
            slider.tabIndex=-1;
            slider.setAttribute('aria-valuenow','0');
            slider.setAttribute('aria-valuemax','0');
            slider.setAttribute('aria-valuetext','No measurements');
            root.setAttribute('aria-label','No measurements');
            prompt.hidden=false; prompt.textContent='No measurements available';
        }
        function pointer(e) {
            if (!times.length) return;
            const x=e.clientX-plot.getBoundingClientRect().left;
            let i=0;
            for (let k=1;k<times.length;k++) if (Math.abs(times[k].x-x)<Math.abs(times[i].x-x)) i=k;
            if (index!==i) select(i);
        }
        slider.addEventListener('pointermove',pointer);
        slider.addEventListener('pointerdown',pointer);
        slider.addEventListener('pointerleave',()=>select(null));
        slider.addEventListener('blur',()=>select(null));
        slider.addEventListener('keydown',e=>{
            const j=index??times.length-1;
            const options={ArrowLeft:j-1,ArrowDown:j-1,ArrowRight:j+1,ArrowUp:j+1,Home:0,End:times.length-1,Escape:null};
            if (Object.hasOwn(options,e.key)) { e.preventDefault(); select(options[e.key]); }
        });
        $('tableBody').closest('details')?.addEventListener('toggle',draw);
        if (window.ResizeObserver) new ResizeObserver(draw).observe(plot);
        else window.addEventListener('resize',draw);
        return {clear,update(history,mode) {
            if (mode!==state?.mode || history.range!==state?.history.range) index=null;
            if (history.trailing && index!=null && times[index]) {
                const stamp=times[index].row.at;
                const next=history.points.findIndex(r=>r.at>=stamp);
                index=next<0?null:next;
            }
            state={history,mode}; draw();
        }};
    }
    window.JetChart={bytes,count,duration,graph,time:ms=>time.format(ms)};
})();
