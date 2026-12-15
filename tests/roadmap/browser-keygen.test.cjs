'use strict';
// Each browser entry runs in isolation. Exercise its public entry point with
// disposable Node WebCrypto keys and stop at the first outgoing request.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {runInNewContext}=require('node:vm');
const {webcrypto}=require('node:crypto');
const AuthorPanel=require('../../classes/Safecloud/AuthorPanel');

function browserSource(file) {
    if (file!=='legacy') return readFileSync(resolve(__dirname,'../..',file),'utf8');
    let html;
    AuthorPanel.registerRoutes({
        get(path,route) {
            if(path==='/Safecloud/author/panel')route({}, {setHeader(){},send(value){html=value;}});
        }, post(){}, delete(){}
    },{});
    return html.match(/<script>([^]*?)<\/script>/)[1];
}

function environment(file,{failures=0,reason='OperationError',failSign=false,failAES=false}={}) {
    const calls={generation:0,cache:0,sign:0,requests:0,writes:0,closed:0};
    const failure=new DOMException('test key creation',reason);
    const stopped=new DOMException('stop before request','OperationError');
    const subtle={
        async generateKey(algorithm,extractable,usages) {
            const type=algorithm.name||algorithm;
            if(type==='AES-GCM') {
                calls.cache++;
                if(failAES)throw stopped;
            } else {
                assert.equal(type,'Ed25519');
                assert.equal(extractable,file==='legacy');
                assert.deepEqual([...usages],['sign','verify']);
                if(++calls.generation<=failures)throw failure;
            }
            return webcrypto.subtle.generateKey(algorithm,extractable,usages);
        },
        async sign(...args) {
            calls.sign++;
            if(failSign)throw stopped;
            return webcrypto.subtle.sign(...args);
        },
        exportKey:(...args)=>webcrypto.subtle.exportKey(...args),
        digest:(...args)=>webcrypto.subtle.digest(...args)
    };
    const indexedDB={open(){
        const request={result:{
            close(){calls.closed++;},
            transaction(){
                const tx={objectStore(){return {get(){return {};},put(){calls.writes++;return {};}};}};
                queueMicrotask(()=>tx.oncomplete());
                return tx;
            }
        }};
        queueMicrotask(()=>request.onsuccess());
        return request;
    }};
    const elements={};
    const document={
        querySelectorAll:()=>[],
        getElementById:id=>elements[id]??={style:{},addEventListener(event,fn){this[event]=fn;}}
    };
    const context={
        document,indexedDB,TextEncoder,TextDecoder,URLSearchParams,AbortSignal,btoa,atob,
        isSecureContext:true,location:{hash:'#pair='+'0'.repeat(64),origin:'https://app.test',pathname:'/',search:''},
        history:{replaceState(){}},setTimeout(){},
        SafecloudIdentityProtocol:{},OCP:{},
        localStorage:{getItem(){},setItem(){calls.writes++;}},
        crypto:{subtle,getRandomValues:bytes=>webcrypto.getRandomValues(bytes)},
        async fetch(url) {
            if(url==='/_safe/bootstrap.json')return {json:async()=>({
                site:'https://app.test',api:'https://api.test',issuer:'a'.repeat(64),audience:'test',package:'example'
            })};
            calls.requests++;
            throw stopped;
        }
    };
    context.window=context;
    runInNewContext(browserSource(file),context,{filename:file});
    const run=file==='legacy'?()=>elements['btn-gen'].click():
        context.SafecloudActivity?()=>context.SafecloudActivity.connect():
        context.SafecloudIdentity?()=>context.SafecloudIdentity.login('test',{}):
        ()=>context.EditorsTextRound({userId:'alice'});
    return {calls,failure,stopped,run,elements};
}

const activity='web/js/activity-client.js',identity='web/js/identity-client.js';
for(const file of [activity,identity,'examples/editors/round.js','legacy']) {
    test(file+' retries only a new signing pair', async()=>{
        for(const failures of [0,1,3]) {
            const {run,calls,stopped}=environment(file,{failures});
            if(file===activity || file===identity)await assert.rejects(run,e=>e===stopped);
            else await run();
            assert.deepEqual(calls,{
                generation:failures+1,cache:Number(file===activity),sign:Number(file===activity),
                requests:Number(file===activity||file===identity),writes:Number(file==='legacy'),
                closed:Number(file===activity)
            });
        }
    });
    test(file+' stops at four transient failures or the first unsupported call',async()=>{
        for(const reason of ['OperationError','NotSupportedError','SecurityError']) {
            const {run,calls,failure,elements}=environment(file,{reason,failures:5});
            if(file==='legacy') {
                await run();
                assert.match(elements['kp-msg'].innerHTML,/Could not create/);
            } else await assert.rejects(run,e=>e===failure);
            assert.deepEqual(calls,{
                generation:reason==='OperationError'?4:1,cache:0,sign:0,requests:0,writes:0,
                closed:Number(file===activity)
            });
        }
    });
}
test('an AES or signature error cannot restart pairing',async()=>{
    for(const failAES of [true,false]) {
        const {run,calls,stopped}=environment(activity,{failAES,failSign:true});
        await assert.rejects(run,e=>e===stopped);
        assert.deepEqual(calls,{generation:1,cache:1,sign:Number(!failAES),requests:0,writes:0,closed:1});
    }
});
