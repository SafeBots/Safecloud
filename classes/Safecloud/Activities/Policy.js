'use strict';
const {check,object,exact,own,hex,name,isCid,root,snapshot,canonical,cid}=require('./Values');
const S=require('../DB/Signed');
const identities=require('../../../web/js/identity-protocol');
const callSubject='safecloud:activity:request:v1';
const fields=['audience','activity','package','actor','method','operation','expectedVersion','inputRoot','nonce'];
const deviceSubject='safecloud:activity:device:v1';
const deviceFields=['audience','actor','package','key','methods','read','subscribe','id'];
const inputs=['call','read','subscribe','migrate','unsubscribe'];
function names(values) {
    return Array.isArray(values) && values.length<=64 && values.every(name) && new Set(values).size===values.length;
}
function admit(spec,issuer,trust) {
    check(object(spec) && hex(issuer) && name(spec.activity) && name(spec.type) && isCid(spec.package) &&
        ['jet','client'].includes(spec.role) && ['device','server','safebox'].includes(spec.environment) &&
        ['private','public'].includes(spec.visibility) && ['owner','operator','replay','attested'].includes(spec.trust) &&
        object(spec.grants) && Object.keys(spec.grants).length<=256,'Invalid deployment');
    if (spec.role==='jet')check(spec.visibility==='public','Jets cannot receive tenant grants');
    if (spec.visibility==='private')check(spec.trust!=='replay','Replay alone does not establish confidentiality');
    if (spec.trust==='owner')check(spec.role==='client' && spec.environment==='device','Invalid owner trust');
    if (spec.environment==='safebox' || spec.trust==='attested') {
        check(spec.trust==='attested' && spec.environment==='safebox','Fresh attestation required');
        require('./Trust').requireAttested(trust,spec,issuer);
    }
    const policy=snapshot({routes:{},sources:{},resources:{},...spec,issuer},131072);
    check(object(policy.routes) && object(policy.sources) && object(policy.resources));
    for(const [actor,g] of Object.entries(policy.grants)) {
        check(identities.user(actor) && object(g) && hex(g.key) && names(g.methods) &&
            (!own(g,'read')||typeof g.read==='boolean') && (!own(g,'subscribe')||typeof g.subscribe==='boolean') &&
            (!own(g,'migrate')||typeof g.migrate==='boolean') && names(g.resources||[]),'Invalid Activity grant');
    }
    for(const [method,resources] of Object.entries(policy.resources)) {
        check(name(method) && names(resources) && policy.role==='client' && policy.visibility==='private',
            'Private snapshot capability denied');
    }
    for(const [channel,rule] of Object.entries(policy.routes)) {
        check(name(channel) && object(rule) && names(rule.from) && rule.from.length>0 &&
            ['event','effect'].includes(rule.kind) && name(rule.target) && name(rule.method) &&
            Number.isSafeInteger(rule.ttl) && rule.ttl>=1 && rule.ttl<=86400 && hex(rule.key) && isCid(rule.package) &&
            (!own(rule,'delay')||Number.isSafeInteger(rule.delay) && rule.delay>=0 && rule.delay<rule.ttl) &&
            (rule.kind!=='effect'||name(rule.confirm)&&name(rule.compensate)) &&
            (!own(rule,'confirm')||name(rule.confirm)) && (!own(rule,'compensate')||name(rule.compensate)),
            'Invalid output channel');
    }
    for (const [channel,source] of Object.entries(policy.sources)) {
        check(name(channel) && object(source) && name(source.activity) && hex(source.key) && name(source.method) &&
            isCid(source.package) && names(source.from),'Invalid input channel');
    }
    if(own(policy,'vault'))require('./Vault').checkPolicy(policy);
    if(own(policy,'prices')||own(policy,'billing'))require('./Compute').validatePolicy(policy);
    return policy;
}
const audience=policy=>root('activity.authority',policy,131072);
function statement(policy,{actor,method,operation='call',expectedVersion,input={},nonce=S.randomId(),package:program=policy.package}) {
    return {audience:audience(policy),activity:policy.activity,package:program,actor,method,operation,
        expectedVersion,inputRoot:root('activity.args',input,16384),nonce};
}
function request(key,policy,opts,validity) {
    const input=snapshot(opts.input??{},16384);
    const claim=S.sign(key,callSubject,statement(policy,{...opts,input}),validity);
    return {claim,input};
}
function authorize(policy,request,at=S.seconds()) {
    check((exact(request,['claim','input']) || exact(request,['claim','input','device'])) &&
        object(request.input),'Invalid Activity request',400);
    const {claim,input}=request, actor=claim?.stm?.actor;
    check(identities.user(actor) && own(policy.grants,actor));
    const grant=policy.grants[actor];
    let issuer=grant.key;
    if(own(request,'device')) {
        const scope=own(request.device.stm,'vault')?[...deviceFields,'vault']:deviceFields;
        const device=S.verify(request.device,{issuer,sub:deviceSubject,fields:scope,now:at,maxAge:86400});
        if(own(device,'vault'))check(own(policy.vault||{},actor) && ['read','write'].includes(device.vault));
        check(device.actor===actor && device.audience===audience(policy) && device.package===claim.stm.package &&
            hex(device.id) && hex(device.key) && names(device.methods) && device.methods.every(k=>grant.methods.includes(k)) &&
            request.device.exp>=claim.exp && request.device.nbf<=claim.nbf,'Wrong Activity device');
        const {operation,method}=claim.stm;
        check(operation==='call' && device.methods.includes(method) ||
            device.read===true && (operation==='read' || device.subscribe===true && ['subscribe','unsubscribe'].includes(operation)),
            'Operation outside device grant');
        issuer=device.key;
    }
    const m=S.verify(claim,{issuer,sub:callSubject,fields,now:at});
    check(m.audience===audience(policy) && m.activity===policy.activity && isCid(m.package) &&
        name(m.method) && inputs.includes(m.operation) && hex(m.nonce) && m.inputRoot===root('activity.args',input,16384),
        'Invalid Activity scope');
    switch(m.operation) {
    case 'call': check(grant.methods.includes(m.method),'Method denied');break;
    case 'migrate': check(grant.migrate===true && m.method==='migrate','Migration denied');break;
    case 'read': check(grant.read===true && m.method==='read');break;
    default: check(grant.read===true && grant.subscribe===true && m.method==='subscribe');
    }
    if(['call','migrate'].includes(m.operation))
        check(Number.isSafeInteger(m.expectedVersion) && m.expectedVersion>=0,'Exact prior version required',400);
    else check(m.expectedVersion===null && !Object.keys(input).length);
    return m;
}

// Registered projections are bound by trusted host code. Packages and request
// payloads cannot supply a file path, SQL fragment, endpoint or key.
class Resources {
    #sources=new Map();
    #add(label,read) {
        check(name(label) && !this.#sources.has(label));
        this.#sources.set(label,read);return this;
    }
    database(label,db,{table,columns,primaryKey,inputKey}) {
        check(db?._io?.protected && name(table) && names(columns) && columns.length && name(primaryKey) && name(inputKey));
        const q=k=>'`'+k+'`';
        const spec=db._catalog.getTable(table);
        check(spec?.primaryKey?.length===1 && spec.primaryKey[0]===primaryKey &&
            columns.every(k=>spec.columns.some(c=>c.name===k&&c.active!==false)),'Invalid resource projection');
        const sql='SELECT '+columns.map(q).join(',')+' FROM '+q(table)+' WHERE '+q(primaryKey)+'=?';
        return this.#add(label,input=>{
            const value=input[inputKey];
            check(Number.isSafeInteger(value) || typeof value==='string' && value.length<=256);
            return db.prepare(sql).get(value)??null;
        });
    }
    object(label,expected,read) {
        check(isCid(expected)&&typeof read==='function');
        return this.#add(label,async()=>{
            const bytes=await read(expected);
            check(Buffer.isBuffer(bytes) && bytes.length<=16384 && cid(bytes)===expected,'Unverified object');
            return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));
        });
    }
    async capture(policy,m,input) {
        const result={};
        if(own(policy.resources,m.method)) {
            const grant=policy.grants[m.actor];
            for(const label of policy.resources[m.method]) {
                check(policy.role==='client' && policy.visibility==='private' &&
                    grant?.resources?.includes(label) && this.#sources.has(label),'Snapshot capability denied');
                result[label]=await this.#sources.get(label)(input);
            }
        }
        canonical(result,32768);
        return snapshot(result);
    }
}
module.exports={admit,audience,request,statement,authorize,callSubject,fields,deviceSubject,deviceFields,Resources};
