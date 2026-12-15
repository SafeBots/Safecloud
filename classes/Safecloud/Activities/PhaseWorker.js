'use strict';
// This entry runs only in an isolated process. The VM receives JSON bytes
// and the pinned compiler. No Node object, file handle or function crosses it.
const vm=require('node:vm');
const crypto=require('node:crypto');
const runtime=require('../../../vendor/safescript/runtime-source.json');
const sourceHash='6e3ab7640002cb8454337a40c3d7242b18149a95e20f9a2b8e4c7504b5dbd2b2';
const maxInput=256*1024;

// An additional portable subset of the pinned SafeScript parser. This is
// admission policy, never an alternate evaluator. It keeps phase inputs
// immutable, disallows clocks and random APIs, and has no unbounded control
// flow. Values can be returned or proposed but cannot be written in place.
function executePhase(json,timeout) {
    'use strict';
    const job=JSON.parse(json);
    const {source,scope,phase}=job;
    const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
    function allow(v){if(!v)throw Error('Phase policy');}
    const types={state:'State',input:'Input',context:'Context',reads:'Reads',proposal:'Proposal',
        resources:'Resources'};
    const valid={
        WHEN:['state','input','context','resources'],
        VALIDATE:['state','input','context','reads'],
        PROPOSE:['state','input','context','reads'],
        REQUIRE:['state','input','context','reads','proposal'],
        EMIT:['state','input','context','reads','proposal']
    };
    const caps=SafeScript.capabilities(source);
    allow(caps.version==='2.1' && !caps.env && !caps.types.length && !caps.uses.length && has(valid,phase));
    const selected=Object.create(null),locals=new Set();
    for (const cap of caps.needs) {
        const k=cap.name;
        allow(valid[phase].includes(k) && !has(selected,k) && has(scope,k) && cap.type===types[k]);
        selected[k]=scope[k];locals.add(k);
    }
    allow(SafeScript.checkScope(source,selected).ok);
    let nodes=0;
    function identifier(n) {
        allow(n && n.type==='Identifier' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(n.name) &&
            !['constructor','prototype','toString','valueOf','toJSON'].includes(n.name));
        return n.name;
    }
    function condition(n) {
        return n && ((n.type==='Literal' && typeof n.value==='boolean') ||
            (n.type==='BinaryExpression' && ['===','!==','>','>=','<','<='].includes(n.operator)) ||
            (n.type==='UnaryExpression' && n.operator==='!' && condition(n.argument)) ||
            (n.type==='LogicalExpression' && condition(n.left) && condition(n.right)));
    }
    function walk(n,d) {
        allow(n && ++nodes<=1024 && d<=32);
        const next=x=>walk(x,d+1);
        switch(n.type) {
        case 'Program': case 'BlockStatement':
            n.body.forEach(next);return;
        case 'IfStatement':
            allow(condition(n.test));next(n.test);next(n.consequent);if(n.alternate)next(n.alternate);return;
        case 'VariableDeclaration':
            allow(n.kind==='const' && d===1);
            for (const item of n.declarations) {
                const k=identifier(item.id);
                allow(!locals.has(k) && !has(types,k));next(item.init);locals.add(k);
            }
            return;
        case 'ReturnStatement':
            next(n.argument);return;
        case 'Identifier':
            allow(locals.has(identifier(n)));return;
        case 'MemberExpression':
            allow(!n.optional && !n.computed);next(n.object);allow(identifier(n.property)!=='length');return;
        case 'Literal':
            allow(!n.regex && (n.value===null || typeof n.value==='boolean' ||
                typeof n.value==='string' || Number.isSafeInteger(n.value)));return;
        case 'ObjectExpression': {
            allow(n.properties.length>0);
            const keys=new Set();
            for (const p of n.properties) {
                allow(p.type==='Property' && (!p.kind || p.kind==='init') && !p.computed && !p.method && !p.shorthand);
                const k=identifier(p.key);allow(!keys.has(k));keys.add(k);next(p.value);
            }
            return;
        }
        case 'ArrayExpression':
            n.elements.forEach(next);return;
        case 'BinaryExpression': case 'LogicalExpression':
            if(n.type==='LogicalExpression')allow(condition(n));
            allow(['===','!==','>','>=','<','<=','+','-','*','%','&&','||'].includes(n.operator));
            next(n.left);next(n.right);return;
        case 'UnaryExpression':
            allow(['-','!','typeof'].includes(n.operator));
            if (n.operator==='!')allow(condition(n));next(n.argument);return;
        case 'ConditionalExpression':
            allow(condition(n.test));next(n.test);next(n.consequent);next(n.alternate);return;
        default: throw Error('Unsupported phase instruction');
        }
    }
    walk(SafeScript.parse(source),0);
    function lock(obj) {
        if(obj && typeof obj==='object') {
            for(const key of Object.keys(obj))lock(obj[key]);
            Object.freeze(obj);
        }
        return obj;
    }
    lock(selected);
    return Promise.resolve(SafeScript.run(source,selected,{timeout,maxOps:20000,maxMemory:2097152})).then(value=>{
        function bounded(v,depth) {
            allow(++nodes<12288 && depth<25);
            if (v===null || typeof v==='boolean' || typeof v==='string' ||
                Number.isSafeInteger(v) && !Object.is(v,-0))return;
            allow(v && typeof v==='object');
            if(Array.isArray(v))allow(v.length===Object.keys(v).length);
            else allow(Object.keys(v).length>0);
            for(const k of Object.keys(v))bounded(v[k],depth+1);
        }
        bounded(value,0);
        return JSON.stringify({ok:true,value});
    });
}
function serve() {
    if (!process.permission || ['child','fs.write','worker','addons'].some(kind=>process.permission.has(kind)) ||
        crypto.createHash('sha256').update(runtime.source).digest('hex')!==sourceHash ||
        runtime.revision!=='d135ed18360f6ad2b6661e6d3565e3e2eacef4f6') throw Error('Missing Activity isolation or wrong runtime');
    // Only the host scheduler selects the wall-clock budget. The parent
    // enforces the aggregate phase deadline across setup, evaluation and IPC.
    const phaseMs=Number(process.env.SAFECLOUD_PHASE_MS||2000);
    if(!Number.isSafeInteger(phaseMs)||phaseMs<1||phaseMs>10000) throw Error('Invalid phase deadline');
    const vmMs=Math.ceil(phaseMs/2),scriptMs=Math.ceil(phaseMs/4);
    const init=new vm.Script('var setTimeout=function(){return 0},clearTimeout=function(){};\n'+runtime.source+
        '\nvar runPhase='+executePhase.toString()+';\nvar status=null;');
    function evaluate(line) {
        const context=vm.createContext(Object.create(null),{microtaskMode:'afterEvaluate',
            codeGeneration:{strings:true,wasm:false}});
        init.runInContext(context,{timeout:vmMs});
        vm.runInContext('runPhase('+JSON.stringify(line)+','+scriptMs+').then(x=>{status=x},()=>{status=null})',
            context,{timeout:vmMs});
        // afterEvaluate has already drained the phase's promise callbacks.
        // Read only the own data property without running a getter or starting
        // a third VM watchdog just to copy a completed result.
        const text=Object.getOwnPropertyDescriptor(context,'status')?.value;
        if (typeof text!=='string' || Buffer.byteLength(text)>65536) throw Error('Invalid phase result');
        return text;
    }
    const reply=v=>process.stdout.write(v+'\n');
    let buf='';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data',text=>{
        buf+=text;
        if(Buffer.byteLength(buf)>maxInput)process.exit(2);
        const nl=buf.indexOf('\n');
        if(nl<0)return;
        if(nl!==buf.length-1)process.exit(2);
        try { reply(evaluate(buf.slice(0,nl))); }
        catch(err) { reply(err?.code==='ERR_SCRIPT_EXECUTION_TIMEOUT' ?
            '{"ok":false,"timeout":true}' : '{"ok":false}'); }
        buf='';
    });
    reply(JSON.stringify({ready:true,pid:process.pid,runtime:sourceHash,phaseMs}));
}
module.exports={serve};
