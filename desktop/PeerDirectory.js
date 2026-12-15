'use strict';
const path=require('node:path'),fs=require('node:fs');
const D=require('../classes/Safecloud/DB/DurableFile');
const Distribution=require('../classes/Safecloud/Activities/Distribution');
const {exact,hex}=require('../classes/Safecloud/DB/Signed');
const {read}=require('../web/js/jet-directory');
class PeerDirectory {
    constructor(dir,privateOnly=false) {
        const file=path.join(dir,'public-directory.json');
        this.data={state:'disabled'};
        if(privateOnly||!fs.existsSync(file))return;
        try {
            const cfg=JSON.parse(D.read(file,2048));
            if(!exact(cfg,['peer','registrarKey'])||!hex(cfg.registrarKey)||Distribution.origin(cfg.peer)!==cfg.peer)throw Error();
            this.pin=path.join(dir,'directory-pin-'+cfg.registrarKey+'.json');
            this.cfg=cfg;
            this.data={state:'available',peer:cfg.peer};
        } catch {this.data={state:'invalid'};}
    }
    status() {
        if(this.data.state!=='verified')return this.data;
        const now=Date.now(),{entries,peer,expires}=this.data;
        if(expires<=now)return {state:'expired',peer};
        return {...this.data,entries:entries.filter(e=>e.expires>now)};
    }
    async refresh() {
        if(!this.cfg||this.busy)return;
        this.busy=true;
        const {peer}=this.cfg;
        this.data={state:'checking',peer};
        try {
            const previous=fs.existsSync(this.pin)?JSON.parse(D.read(this.pin,512)):{};
            const {generatedAt,sig,expires,entries}=await read({...this.cfg,previous});
            D.atomic(this.pin,JSON.stringify({generatedAt,sig}));
            // Show only verified publisher statements. Listing is opt-in at
            // each Jet. No registry or peer is an execution authority.
            const packages=await Distribution.discover([peer]).catch(()=>null);
            this.data={state:'verified',peer,entries,generatedAt,expires,packages:packages?.length??null};
        } catch {this.data={state:'unavailable',peer};}
        finally {this.busy=false;}
    }
}
module.exports=PeerDirectory;
