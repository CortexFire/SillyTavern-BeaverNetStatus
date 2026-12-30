import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, badge } from '../src/standing.js';
import { dashboard, readPin, savePin, compactText } from '../src/metrics.js';

const id = 'Otter/Pine';
const server = { id, upstream:{ id:'a', name:'Cedar' } };
const personal = { period:'minute', kind:'per_key', scope:'provider', name:'Otter', limit:10, remaining:4 };
const shared = { ...personal, kind:'shared', limit:50, remaining:23 };
function metrics(limits, state = {}, models = [server], queues = []) {
    const standing = { kind:'key', limits, ...state.standing };
    return dashboard({ ...state, standing }, summarize(id, standing, models, queues));
}

test('pins follow the window and scope across balance changes and reordered rows', () => {
    const hour = { ...personal, period:'hour', limit:100 };
    const first = metrics([personal, shared, hour]);
    const [mine, provider] = first.windows[0].entries;
    const next = metrics([hour, shared, { ...personal, remaining:3 }]);
    assert.equal(compactText(mine,next), 'Min · 7/10 used');
    assert.equal(compactText(provider,next), 'Shared · Min · 27/50 used');
    assert.equal(compactText(first.windows[1].entries[0], next), 'Hour · 96/100 used');
    const ip = metrics([{ ...personal, kind:'keyless' }, shared], {standing:{kind:'keyless'}});
    assert.equal(compactText(mine,ip), 'Minute · Key · Provider · —');
    assert.match(compactText(ip.windows[0].entries[0],ip), /^IP · Min · 6/);
});

test('published pins pick up confirmed balances without using global or shared counts', () => {
    const catalog = [{ ...server, rate_limits:{per_minute:10} }];
    const pin = metrics([], {}, catalog).windows[0].entries[0];
    const global = { ...personal, scope:'all', remaining:1 };
    assert.match(compactText(pin,metrics([global, shared], {}, catalog)), /—\/10/);
    assert.match(compactText(pin,metrics([global, shared, personal], {}, catalog)), /6\/10 used/);
    assert.equal(compactText(pin,metrics([global, shared])), pin.label+' · —');
});

test('multiple server queues retain their identity and show counts alongside the current rank', () => {
    const servers = [server,{id,upstream:{id:'b',name:'Elm'}}];
    const queues = [{upstreamId:'a',queueLength:8,activeCount:1},{upstreamId:'b',queueLength:2,activeCount:0}];
    const state = {request:{position:5}};
    const first = metrics([],state,servers,queues);
    const next = metrics([],state,servers.toReversed(),queues);
    assert.equal(compactText(first.servers[0],next), 'Cedar · 8 waiting · 1 running');
    assert.equal(compactText({id:'queue'},metrics([],{},servers,queues.slice(1))), 'Elm · 2 waiting');
    assert.equal(compactText(first.servers[0],metrics([],{request:{waiting:false}},servers,queues)), 'Generating, 8 in queue');
    assert.equal(next.current.value, '5th in queue');
    assert.equal(metrics([]).current, null);
});

test('preferences store only the row identity and compute reset times from fresh data', () => {
    const m = metrics([],{standing:{daily_cap:{resets_at:new Date(60000).toISOString()}}});
    let saved;
    const storage = {getItem:()=>saved,setItem:(_,v)=>{saved=v;}};
    savePin(storage,m.capReset);
    const pin = readPin(storage);
    assert.deepEqual(pin,{id:'cap/reset',label:'Prompt cap reset'});
    assert.equal(compactText(pin,m,30000),'Reset · 30s');
    assert.equal(compactText(pin,m,40000),'Reset · 20s');
    saved=null;
    assert.equal(readPin(storage),null);
    saved=JSON.stringify({id:'own',label:'Mine on BeaverNet'});
    assert.equal(readPin(storage),null);
    saved=JSON.stringify({id:'request',label:'This request'});
    assert.equal(readPin(storage),null);
    saved='bad json';
    assert.equal(readPin(storage),null);
});

test('show idle, capacity, waiting and missing counts without inventing a position', () => {
    function load(queueLength,activeCount,maxConcurrency) {
        return metrics([],{},[server],[{upstreamId:'a',queueLength,activeCount,maxConcurrency}]);
    }
    const pin = {id:'queue'};
    assert.equal(compactText(pin,load(0,0,2)),'Ready');
    assert.equal(compactText(pin,load(0,1,2)),'1 of 2 in use');
    assert.equal(compactText(pin,load(0,3,8)),'3 of 8 in use');
    assert.equal(compactText(pin,load(0,2)),'2 running');
    assert.equal(compactText(pin,load(0,null,2)),'—');
    for (const [line,running,limit,message] of [
        [0,2,2,'Busy'], [1,1,1,'Busy, 1 in queue'], [8,2,2,'Busy, 8 in queue'],
        [2,4,3,'Busy, 2 in queue'], [0,1,null,'1 running'],
    ]) {
        const m=load(line,running,limit);
        assert.equal(compactText(pin,m),message);
        assert.equal(m.servers[0].value,message);
    }
});

test('provider queue checks both server and selected model slots, preserving the live rank', () => {
    const pin={id:'queue'};
    const queue={upstreamId:'a',activeCount:5,maxConcurrency:null,queueLength:0,full:false,
        models:[{model:'Other',activeCount:4,maxConcurrency:4},{model:'Pine',activeCount:1,maxConcurrency:2}]};
    const load=(request=null)=>metrics([],{request},[server],[queue]);
    assert.equal(compactText(pin,load()),'1 of 2 in use');
    queue.models[1].activeCount=2;
    assert.equal(compactText(pin,load()),'Busy');
    assert.equal(compactText(pin,load({waiting:false})),'Generating');
    queue.maxConcurrency=10;
    queue.queueLength=3;
    assert.equal(compactText(pin,load()),'Busy, 3 in queue');
    const generating=load({waiting:false});
    assert.equal(compactText(pin,generating),'Generating, 3 in queue');
    assert.equal(generating.servers[0].value,'Busy, 3 in queue');
    const ranked=load({position:2,waiting:true});
    assert.equal(ranked.servers[0].value,'Busy, 3 in queue');
    assert.equal(compactText(pin,ranked),'2nd in queue');
    queue.models[1].activeCount=1;
    queue.maxConcurrency=5;
    assert.equal(compactText(pin,load()),'Busy, 3 in queue');
    queue.maxConcurrency=null;
    queue.full=true;
    assert.equal(compactText(pin,load()),'Busy, 3 in queue');
});

test('stream rank takes priority over stale queue counts, even before loading the server', () => {
    for (const ordinal of ['1st','2nd','3rd','4th','11th','12th','13th','21st','22nd','23rd','112th']) {
        const state = { request:{position:parseInt(ordinal,10),waiting:true} };
        const m = metrics([],state,[]);
        const expected=ordinal+' in queue';
        assert.equal(badge(state,summarize(id,state.standing)).text,expected);
        assert.equal(m.current.value,expected);
        assert.equal(compactText({id:'queue'},m),expected);
    }
});

test('unavailable pins fall back during a request and recover without changing the pin', () => {
    const active = { request:{waiting:false}, standing:{
        daily_cap:{used:null,limit:1000},
        usage:{today:{requests:null}},
    }};
    const missing = metrics([{...personal,remaining:null}], active);
    const minute = missing.windows[0].entries[0];
    for (const pin of [minute, missing.servers[0], missing.prompt, missing.usage[0],
        {id:'month'}, {id:'cap/reset'}, {id:'queue/Elm'}]) {
        assert.equal(compactText(pin,missing),'Generating',pin.id);
    }
    assert.equal(compactText({id:'queue'},metrics([],active,[])),'Generating');
    const recovered = metrics([personal],active,[server],[{upstreamId:'a',queueLength:0,activeCount:1,maxConcurrency:2}]);
    assert.equal(compactText(minute,recovered),'Min · 6/10 used');
    assert.equal(compactText({id:'queue'},recovered),'Generating');
    assert.equal(compactText({id:'queue'},metrics([])),'—');
});

test('concise request windows and token counts retain exact values in the details', () => {
    const state={standing:{kind:'key',limits:[{...personal,remaining:10}],daily_cap:{used:1811147,limit:10000000}}};
    const s=summarize(id,state.standing);
    const m=dashboard(state,s);
    assert.equal(badge(state,s).text,'');
    assert.equal(compactText(m.windows[0].entries[0],m),'Min · 0/10 used');
    assert.equal(compactText(m.prompt,m),'Tokens · 1.81M/10M');
    assert.match(m.prompt.title,/1,811,147/);
});
