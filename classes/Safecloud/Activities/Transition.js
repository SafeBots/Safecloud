'use strict';
const {check,own,object,exact,hex,name,isCid,snapshot,canonical,root,phases}=require('./Values');
const load=()=>require('../Intercloud').load();
const maxFrame=192*1024;
const hashState=s=>root('activity.state',s);
const actionFields=['activity','package','type','method','actor','nonce','version','previous','before','input','resources','trigger'];

function validateFrame(pack,frame,before) {
    check(exact(frame,actionFields) && name(frame.activity) && name(frame.type) && name(frame.method) &&
        typeof frame.actor==='string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(frame.actor) && hex(frame.nonce) &&
        Number.isSafeInteger(frame.version) && frame.version>=1 && (frame.version===1?frame.previous===null:isCid(frame.previous)) &&
        object(before) && frame.before===hashState(before) && object(frame.input) && object(frame.resources) &&
        ['call','event','compensate','effect','migration','stream'].includes(frame.trigger),
        'Invalid Activity transition',400);
    check(pack.cid===frame.package && own(pack.manifest.types,frame.type) &&
        own(pack.manifest.types[frame.type].methods,frame.method),'Unrecognized Activity method',404);
    canonical(frame.input,16384);
    canonical(frame.resources,32768);
}

// Each attempt gets a private canonical Activity. The runtime automatically
// applies the proposal after REQUIRE and before EMIT. EMIT only declares
// data. No state is durably installed or event sent until the host commits
// the resulting record and outbox together.
async function run(worker,pack,frame,before,{trace}={}) {
    frame=snapshot(frame,maxFrame);before=snapshot(before);
    validateFrame(pack,frame,before);
    const I=await load(),runtime=new I.InterActivityRuntime();
    const kind=pack.manifest.types[frame.type],method=kind.methods[frame.method];
    const inputRoot=root('activity.input',frame,maxFrame);
    const action=new I.Action({type:frame.method,payload:{inputRoot},prev:frame.previous,ts:frame.version,nonce:frame.nonce});
    const activity=new I.Activity({id:frame.activity,initialState:before,reducer:state=>state});
    activity.headHash=frame.previous;
    activity.headIndex=frame.version-2;
    const context=snapshot({actor:frame.actor,activity:frame.activity,method:frame.method,version:frame.version,
        logicalTime:frame.version,trigger:frame.trigger});
    async function phase(ctx) {
        const phase=ctx.phase;
        const scope={context,input:frame.input,state:ctx.state};
        if(phase==='WHEN') {
            if(Object.keys(frame.resources).length)scope.resources=frame.resources;
        } else scope.reads=ctx.reads.value;
        if(phase==='REQUIRE'||phase==='EMIT')scope.proposal=ctx.proposal;
        const result=await worker.phase(phase,pack.objects[method[phase]],scope);
        if (trace)trace.push({phase,cid:method[phase],scope:snapshot(scope,maxFrame),result});
        return result;
    }
    runtime.register(frame.method,{
        async when(ctx) {
            const value=await phase(ctx);
            if(value===false) ctx.rollback('Precondition failed');
            if(value!==true && !object(value)) ctx.rollback('WHEN must return a decision or reads');
            ctx.read('value',value);
        },
        async validate(ctx) { return await phase(ctx)===true; },
        async propose(ctx) {
            const value=await phase(ctx);
            if(!exact(value,['state','result']) || !object(value.state)) ctx.rollback('Invalid proposal');
            canonical(value.state);canonical(value.result,16384);
            return value;
        },
        async require(ctx) {
            if(await phase(ctx)!==true)ctx.rollback('Requirement failed');
        },
        commit(ctx) { return ctx.proposal.state; },
        async emit(ctx) {
            const events=await phase(ctx);
            check(Array.isArray(events) && events.length<=16,'Invalid Activity events',422);
            canonical(events,32768);
            for (const event of events) {
                check(exact(event,['channel','payload']) && name(event.channel) && object(event.payload),
                    'Invalid Activity channel',422);
                ctx.emit(event.channel,event.payload);
            }
        }
    });
    const outcome=await runtime.execute(action,activity);
    if (!outcome.committed || outcome.rolledBack || outcome.error || outcome.phase!==I.Phase.EMIT)
        throw Object.assign(Error('Activity rejected in '+(outcome.failedPhase||outcome.rollbackPhase||outcome.phase)),
            {status:422,phase:outcome.failedPhase||outcome.rollbackPhase||outcome.phase,cause:outcome.error});
    const events=outcome.events.map(({type,payload})=>({channel:type,payload}));
    const output={state:activity.state,result:outcome.proposal.result,events};
    const outputRoot=root('activity.output',output,maxFrame);
    return snapshot({...output,inputRoot,outputRoot,head:activity.headHash,stateRoot:hashState(output.state)},maxFrame);
}
module.exports={run,validateFrame,hashState,maxFrame,phases};
