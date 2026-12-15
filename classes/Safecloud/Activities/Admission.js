'use strict';
const {check,name,own,hex,root,exact,cid}=require('./Values');
const S=require('../DB/Signed'),P=require('./Policy');
const D=require('./Distribution');
const subject='safecloud:activity:admit:v1';
const fields=['publisher','package','audience','executor','role','environment','site','api','nonce'];
const maxTTL=366*86400;

function statement(policy,publisher,site,api,nonce) {
    check(hex(publisher) && hex(nonce) && D.origin(site)===site && D.origin(api)===api && site!==api,'Invalid approval');
    return {publisher,package:policy.package,audience:P.audience(policy),executor:policy.issuer,
        role:policy.role,environment:policy.environment,site,api,nonce};
}
function approve(key,policy,{publisher,site,api,ttl=30*86400}) {
    check(Number.isSafeInteger(ttl)&&ttl>0&&ttl<=maxTTL,'Invalid approval lifetime');
    const nbf=S.seconds();
    return S.sign(key,subject,statement(policy,publisher,site,api,S.randomId()),{nbf,exp:nbf+ttl});
}
function validate({approval,owner,policy,publisher,site,api,announcement,pack},at=S.seconds()) {
    const m=S.verify(approval,{sub:subject,issuer:owner,fields,now:at,maxAge:maxTTL});
    const expected=statement(policy,publisher,site,api,m.nonce);
    check(fields.every(k=>expected[k]===m[k]),'Deployment differs from signed approval');
    check(pack.cid===m.package,'Unapproved package');
    return D.validate(announcement,pack,publisher);
}

const pairSubject='safecloud:activity:pair:v1';
const pairFields=['audience','package','codeHash','nonce'];
class Devices {
    constructor({policy,signer,load,save}) {
        this.policy=policy;this.signer=signer;this.save=save;
        this.state=load();
        check(this.state.authority===P.audience(policy),'Changed device authority');
    }
    static empty(policy){return {authority:P.audience(policy),invites:[],active:[]};}
    update(next) {
        try {this.save(next);}
        catch(cause){this.broken=true;throw Error('Device state uncertain',{cause});}
        this.state=next;
    }
    live() {check(!this.broken,'Device registry unavailable',503);}
    issue(actor,{methods,read=true,subscribe=true,ttl=3600,vault}={}) {
        this.live();
        check(own(this.policy.grants,actor),'Unknown Activity user');
        const account=this.policy.grants[actor];
        methods=methods||account.methods;
        const now=S.seconds();
        check(account.key===S.publicKey(this.signer) && Array.isArray(methods) && methods.every(m=>account.methods.includes(m)) &&
            (!read || account.read) && (!subscribe || read && account.subscribe) &&
            Number.isSafeInteger(ttl)&&ttl>=30&&ttl<=86400,'Invalid device approval');
        if(vault!==undefined)check(read && own(this.policy.vault||{},actor) && ['read','write'].includes(vault),
            'Vault capability denied');
        const token=S.randomId(),id=S.randomId();
        const grant={codeHash:cid(token),expires:now+300,id,actor,methods:[...methods],read,subscribe,ttl,...vault?{vault}:{}};
        const invites=this.state.invites.filter(x=>x.expires>now),active=this.state.active.filter(x=>x.exp>now);
        check(invites.length<128&&active.length<512,'Device capacity');
        this.update({...this.state,invites:[...invites,grant],active});
        return {token,id,expires:grant.expires};
    }
    pair(body) {
        this.live();
        check(exact(body,['token','proof'])&&hex(body.token),'Invalid pairing');
        const now=S.seconds(),codeHash=cid(body.token);
        const grant=this.state.invites.find(x=>x.codeHash===codeHash && x.expires>now);
        check(grant,'Invalid or expired invitation');
        const key=body.proof?.iss?.slice(-64);
        const m=S.verify(body.proof,{sub:pairSubject,issuer:key,fields:pairFields,now,maxAge:60});
        check(m.audience===this.state.authority && m.package===this.policy.package && m.codeHash===codeHash &&
            hex(m.nonce),'Pairing binding mismatch');
        const {id,actor,methods,read,subscribe,vault}=grant;
        const device=S.sign(this.signer,P.deviceSubject,{audience:m.audience,actor,package:m.package,key,methods,read,subscribe,id,...vault?{vault}:{}},
            {nbf:now,exp:now+grant.ttl});
        const active=this.state.active.filter(x=>x.exp>now);
        check(active.length<512,'Device capacity');
        this.update({authority:this.state.authority,invites:this.state.invites.filter(x=>x!==grant && x.expires>now),
            active:[...active,{id,actor,exp:device.exp,methods,read,subscribe,...vault?{vault}:{},digest:cid(JSON.stringify(device))}]});
        return device;
    }
    permit(request) {
        this.live();
        check(request.device && this.state.active.some(x=>x.exp>S.seconds() && x.id===request.device.stm.id &&
            x.digest===cid(JSON.stringify(request.device))),'Inactive Activity device');
    }
    revoke(id) {
        this.live();check(hex(id));
        const active=this.state.active.filter(x=>x.id!==id),invites=this.state.invites.filter(x=>x.id!==id);
        check(active.length!==this.state.active.length || invites.length!==this.state.invites.length,'Unknown grant');
        this.update({authority:this.state.authority,invites,active});
    }
    list() {
        this.live();
        return this.state.active.filter(x=>x.exp>S.seconds()).map(({digest,...grant})=>structuredClone(grant));
    }
}
module.exports={approve,validate,Devices,pairSubject,pairFields};
