import test from 'node:test';
import assert from 'node:assert/strict';
import { createMonitor } from '../src/monitor.js';
import { summarize } from '../src/standing.js';

const direct = {model:'Otter/A',problem:''};
const good = {data:{kind:'key',limits:[{kind:'per_key',scope:'provider',name:'Otter',period:'hour',limit:10,remaining:1}]}};
function harness(standing = async()=>good, paint = ()=>{}, resource = ()=>({data:[]})) {
    let time=0, id=0;
    const timers=new Map(), checks=[];
    const clock={
        setTimeout(fn,ms){ timers.set(++id,{fn,at:time+ms});return id; },
        clearTimeout(n){timers.delete(n);},
    };
    async function advance(ms) {
        const until=time+ms;
        let steps=0;
        while(true){
            await Promise.resolve();
            await Promise.resolve();
            const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
            if (!next || next[1].at>until) break;
            if (++steps>100) throw Error('timer loop');
            timers.delete(next[0]);
            time=next[1].at; next[1].fn();
        }
        time=until;
    }
    const monitor=createMonitor({clock,now:()=>time,paint,load:(kind,signal,model)=>{
        if(kind!=='standing') return Promise.resolve(resource(kind,model,time));
        checks.push(time);
        return standing(signal);
    }});
    monitor.connect(direct);
    return {monitor,checks,advance};
}

test('chat wins, then the oldest surviving background request resumes at its latest phase', async () => {
    const { monitor, checks, advance } = harness();
    monitor.connect({ model: '@favorites', problem: '' });
    const first = monitor.begin({ background: true });
    const second = monitor.begin({ background: true });
    assert.equal(monitor.state.request, first);
    const chat = monitor.begin();
    monitor.metadata(chat, { type: 'queue', position: 2, model: 'Pine/B' });
    const third = monitor.begin({ background: true });
    monitor.metadata(first, { type: 'output', model: 'Otter/A' });
    monitor.metadata(second, { type: 'end' });
    monitor.metadata(third, { type: 'queue', position: 4, model: 'Pine/C' });
    await advance(2500);
    assert.deepEqual(checks, [0, 1250, 2500]);
    assert.equal(monitor.state.request, chat);
    assert.equal(chat.position, 2);
    monitor.metadata(chat, { type: 'output', model: 'Pine/B' });
    monitor.metadata(chat, { type: 'end' });
    assert.equal(monitor.state.request, first);
    assert.equal(first.waiting, false);
    monitor.metadata(first, { type: 'end' });
    assert.equal(monitor.state.lastModel, 'Pine/B');
    assert.equal(monitor.state.request, third);
    assert.equal(third.position, 4);
    monitor.metadata(second, { type: 'output' });
    monitor.metadata(third, { type: 'end' });
    assert.equal(monitor.state.request, null);
});

test('pool size does not increase requests, member rules follow the catalog cadence',async()=>{
    async function run(n) {
        const calls=[];
        const routes=Array.from({length:n},(_,i)=>'P/'+i);
        const {monitor,advance,checks}=harness(undefined,undefined,(kind,model,t)=>{
            calls.push([kind,model,t]);
            if (kind==='pool') return {data:[{type:'members',routes}]};
            if (kind==='models') return {data:routes.map(id=>({id,upstream:{id}}))};
            return {data:[]};
        });
        monitor.connect({model:'@example'});
        await advance(0);
        assert.equal(monitor.state.members.length,n);
        monitor.toggle(true);
        await advance(60000);
        assert.deepEqual(calls.filter(([kind])=>kind==='pool').map(c=>c[2]),[0,60000]);
        monitor.refresh();
        await advance(1250);
        assert.equal(calls.filter(([kind])=>kind==='pool').at(-1)[2],61250);
        return {calls,checks};
    }
    assert.deepEqual(await run(1),await run(50));
});

test('late rules after pool change cannot replace a different pool or leak into automatic mode',async()=>{
    let resolve;
    const {monitor,advance}=harness(undefined,undefined,(kind,model)=>{
        if(kind!=='pool')return {data:[]};
        assert.ok(model.startsWith('@'));
        if(model==='@old')return new Promise(r=>{resolve=r;});
        return {data:[{type:'members',routes:['B/new']}]};
    });
    monitor.connect({model:'@old'});
    await advance(0);
    monitor.connect({model:'@new'});
    await advance(1250);
    await advance(10000);
    resolve({data:[{type:'members',routes:['A/old']}]});
    await advance(0);
    assert.deepEqual(monitor.state.members.map(m=>m.id),['B/new']);
    monitor.connect({model:'beaverlite'});
    await advance(1250);
    assert.deepEqual(monitor.state.members,[]);
    assert.equal(monitor.state.pool,null);
});

test('an offline pool lookup backs off, recovers and keeps known members on a transient failure',async()=>{
    let probes=0;
    const {monitor,advance}=harness(undefined,undefined,(kind)=>{
        if(kind!=='pool')return {data:[]};
        return ++probes===2 ? {data:[{type:'members',routes:['A/member']}]} : {error:'offline'};
    });
    monitor.connect({model:'@demo'});
    await advance(0);
    assert.equal(monitor.state.members,null);
    assert.equal(monitor.state.poolError,'Service unavailable');
    monitor.refresh();
    await advance(1999);
    assert.equal(probes,1);
    await advance(1);
    assert.equal(monitor.state.members[0].id,'A/member');
    assert.equal(monitor.state.poolError,false);
    monitor.refresh();
    await advance(1250);
    assert.ok(monitor.state.poolError);
    assert.equal(monitor.state.members[0].id,'A/member');
});

test('a rejected identity drops late private rules and reloads after recovery',async()=>{
    let resolve, count=0, lookups=0;
    const {monitor,advance}=harness(async()=>++count===2?{error:'rejected'}:good,undefined,(kind)=>{
        if(kind!=='pool')return {data:[]};
        return ++lookups===1 ? new Promise(r=>{resolve=r;}) : {data:[{type:'members',routes:['A/new']}]};
    });
    monitor.connect({model:'@demo'});
    await advance(0);
    await advance(10000);
    resolve({data:[{type:'members',routes:['A/old']}]});
    monitor.refresh();
    await advance(9999);
    assert.equal(monitor.state.members,null);
    assert.equal(lookups,1);
    await advance(1);
    assert.equal(monitor.state.members[0].id,'A/new');
});
test('duplicate ranks, processing and unnamed output only paint transitions', async()=>{
    let paints=0;
    const {monitor:m,advance,checks}=harness(undefined,()=>paints++);
    m.connect({model:'@favorites',problem:''});
    const req=m.begin();
    await advance(0);
    paints=0;
    for(const event of [
        {type:'queue',model:'Otter/A',position:2},
        {type:'queue',model:'Otter/A',position:3},
        {type:'queue',model:'Pine/B',position:3},
        {type:'processing',model:'Pine/B'},
        {type:'output'},
    ]){
        const before=paints;
        for(let i=0;i<300;i++) m.metadata(req,event);
        assert.equal(paints,before+1);
    }
    assert.equal(req.waiting,false);
    assert.equal(req.confirmed,false);
    // SillyTavern can signal output before the cloned stream confirms the model.
    m.metadata(req,{type:'output',model:'Pine/B'});
    assert.equal(req.confirmed,true);
    assert.equal(paints,5);
    await advance(10000);
    assert.deepEqual(checks,[0,10000]);
    m.metadata(req,{type:'end'});
    assert.equal(m.state.lastModel,'Pine/B');
});

test('a late model identification updates an unnamed stream and the pool history',()=>{
    let paints=0;
    const {monitor:m}=harness(undefined,()=>paints++);
    m.connect({model:'@favorites',problem:''});
    const req=m.begin();
    paints=0;
    for(let i=0;i<300;i++) m.metadata(req,{type:'output',model:null});
    m.metadata(req,{type:'model',model:'Otter/A'});
    m.metadata(req,{type:'model',model:'Otter/A'});
    assert.equal(paints,2);
    assert.equal(m.state.request.model,'Otter/A');
    m.metadata(req,{type:'end'});
    assert.equal(m.state.lastModel,'Otter/A');
});

test('closed 10s, waiting 1.25s, open 5s and closed 10s after first output',async()=>{
    const {monitor:m,checks,advance}=harness();
    await advance(10000);
    assert.deepEqual(checks,[0,10000]);
    const req=m.begin();
    await advance(1250);
    m.metadata(req,{type:'queue',model:'Otter/A',position:2});
    m.toggle(true);
    await advance(1250);
    m.metadata(req,{type:'processing',model:'Otter/A'});
    await advance(1250);
    assert.equal(m.state.request.position,null);
    m.metadata(req,{type:'output',model:'Otter/A'});
    await advance(5000);
    m.toggle(false);
    await advance(10000);
    assert.deepEqual(checks,[0,10000,11250,12500,13750,18750,28750]);
    m.dispose();
    await advance(10000);
    assert.equal(checks.length,7);
});
test('idle hidden tabs pause, waiting stays fast and Stop ends fast mode',async()=>{
    const {monitor:m,checks,advance}=harness();
    await advance(0);
    m.visibility(true);
    await advance(30000);
    const req=m.begin();
    await advance(2000);
    m.metadata(req,{type:'end'});
    await advance(20000);
    assert.deepEqual(checks,[0,30000,31250]);
    m.visibility(false);
    await advance(0);
    assert.equal(checks.at(-1),52000);
});
test('pool retry replaces rank, provider and warning, then returns to pool',async()=>{
    const {monitor:m,advance}=harness();
    m.connect({model:'@favorites',problem:''});
    await advance(0);
    const req=m.begin();
    m.metadata(req,{type:'queue',model:'Otter/A',position:2});
    assert.equal(summarize(req.model,m.state.standing).tightest.remaining,1);
    m.metadata(req,{type:'queue',model:'Pine/B',position:1});
    assert.equal(summarize(req.model,m.state.standing).tightest,undefined);
    assert.equal(m.state.request.position,1);
    m.metadata(req,{type:'output',model:'Pine/B'});
    m.metadata(req,{type:'end'});
    m.metadata(req,{type:'queue',model:'Otter/A',position:3});
    assert.equal(m.state.request,null);
    assert.equal(m.state.lastModel,'Pine/B');
    assert.equal(m.state.model,'@favorites');
});
test('no stale data from the previous connection or rejected key',async()=>{
    let resolve,first=true;
    const {monitor:m,advance}=harness(()=>{
        if(first){first=false;return new Promise(r=>{resolve=r;});}
        return Promise.resolve({error:'rejected'});
    });
    await advance(0);
    const background = m.begin({ background: true });
    const req=m.begin();
    m.connect({model:'Pine/B',problem:''});
    await advance(0);
    resolve(good);
    await advance(1250);
    m.metadata(req,{type:'queue',model:'Otter/A',position:1});
    m.metadata(background, { type: 'output', model: 'Otter/A' });
    const current = m.begin();
    m.metadata(current, { type: 'end' });
    assert.equal(m.state.standing,null);
    assert.equal(m.state.error,'Key rejected');
    assert.equal(m.state.request,null);
    m.connect(null);
    assert.equal(m.state,null);
});
test('retry delay survives toggles and send, stale data marked until recovery',async()=>{
    let n=0;
    const {monitor:m,advance,checks}=harness(async()=>++n===2?{error:'limited',retry:7}:good);
    await advance(10000);
    assert.ok(m.state.stale);
    m.toggle(true);
    m.begin();
    await advance(6999);
    assert.deepEqual(checks,[0,10000]);
    await advance(1);
    assert.equal(checks.at(-1),17000);
    assert.equal(m.state.stale,false);
});
test('manual refresh, a short Retry-After and reconnection keep the 1.25s floor',async()=>{
    let count=0;
    const {monitor:m,advance,checks}=harness(async()=>++count===1?{error:'limited',retry:1}:good);
    await advance(1000);
    assert.equal(m.state.error,'Refresh limited');
    m.refresh();
    await advance(249);
    assert.deepEqual(checks,[0]);
    await advance(1);
    m.connect(direct,true);
    await advance(1250);
    m.toggle(true);
    m.refresh();
    await advance(1250);
    assert.deepEqual(checks,[0,1250,2500,3750]);
});

test('browser and server IP never request private pool rules',async()=>{
    for(const viaServer of [false,true]){
        const calls=[];
        const {monitor,advance}=harness(async()=>({data:{kind:'keyless',viaServer,limits:[]}}),undefined,kind=>{
            calls.push(kind);
            return {data:[]};
        });
        monitor.connect({model:'@favorites'});
        await advance(0);
        monitor.refresh();
        await advance(65000);
        assert.equal(calls.includes('pool'),false);
        assert.equal(monitor.state.members,null);
        assert.ok(calls.includes('queue'));
    }
});

test('changing the monitoring key discards late rules but keeps a live generation',async()=>{
    let resolve;
    let saved=true;
    const {monitor,advance}=harness(async()=>saved?good:{data:{kind:'keyless',limits:[]}},undefined,
        kind=>kind==='pool'?new Promise(r=>{resolve=r;}):{data:[]});
    monitor.connect({model:'@demo'});
    await advance(0);
    const request=monitor.begin();
    monitor.metadata(request,{type:'queue',position:3});
    saved=false;
    monitor.credentialsChanged();
    assert.equal(monitor.state.standing,null);
    resolve({data:[{type:'members',routes:['Old/private']}]});
    await advance(1250);
    assert.equal(monitor.state.standing.kind,'keyless');
    assert.equal(monitor.state.pool,null);
    assert.equal(monitor.state.members,null);
    monitor.metadata(request,{type:'queue',position:2});
    assert.equal(monitor.state.request.position,2);
});

test('rotating a key invalidates late standing, including a second keyed account',async()=>{
    let resolve, count=0;
    const {monitor,advance}=harness(()=>++count===1?new Promise(r=>{resolve=r;}):good);
    await advance(0);
    monitor.credentialsChanged();
    await advance(1250);
    resolve({data:{kind:'key',limits:[],daily_cap:{limit:1234}}});
    await advance(0);
    assert.equal(monitor.state.standing,good.data);
});

test('missing rate limit header increases backoff until a successful check',async()=>{
    const {advance,checks,monitor}=harness(async()=>checks.length<4?{error:'limited'}:good);
    await advance(14000);
    assert.deepEqual(checks,[0,2000,6000,14000]);
    assert.equal(monitor.state.error,'');
});

test('a disconnected generation connection only polls while the dashboard is open',async()=>{
    const {monitor,advance,checks}=harness();
    monitor.connect({...direct,disconnected:true});
    await advance(0);
    assert.deepEqual(checks,[]);
    monitor.toggle(true);
    await advance(0);
    assert.equal(monitor.state.standing.kind,'key');
    assert.equal(monitor.begin(),null);
    monitor.toggle(false);
    await advance(20000);
    assert.deepEqual(checks,[0]);
});
