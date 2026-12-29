import test from 'node:test';
import assert from 'node:assert/strict';
import { membership, poolQueue, poolDisplay } from '../src/pools.js';
import { compactText, readPin, savePin } from '../src/metrics.js';
import { parseLine } from '../src/stream-info.js';
import { poolRules, publicData } from '../src/responses.js';

const route = (id, server, attrs = {}) => ({id,upstream:{id:server,name:server},...attrs});
const queue = (upstreamId,activeCount=0,maxConcurrency=2,queueLength=0) =>
    ({upstreamId,activeCount,maxConcurrency,queueLength});
const names = ['Cloudy Lynx/A','River/B','Indigo Hyena/Series/C','Silver Fox/D','Aspen/E'];
const personal = () => ({
    model:'@favorites',open:true,modelsLoaded:true,standing:{kind:'key',limits:[]},
    pool:[{type:'members',routes:names}],
    models:names.map((id,i)=>route(id,i,{paused:i===3,offline:i===4})),
    queue:[queue(0),queue(1,1),queue(2,2,2,3)],
});

test('simple pools and static filters exclude blocked routes without removing busy ones', async()=>{
    const state=personal();
    state.pool=poolRules({simple:{members:['River/*','Cloudy Lynx/*','Indigo Hyena/*'],
        avoid_logged:true,tools:true}});
    state.models[0].logged=true;
    state.models[1].unsupported=['tools'];
    assert.deepEqual(membership(state).map(m=>m.id),[names[2]]);
    state.pool.push({type:'exclude',routes:['Indigo Hyena/*']});
    assert.deepEqual(membership(state),[]);
});

test('automatic pool aliases honor opt-outs, keyless access and canonical routes',async()=>{
    const state=personal();
    state.pool=null;
    state.models=publicData('models',{data:[
        route('A/one',1,{allow_anonymous:true,sharing:{shared_now:false}}),
        route('A/two',1,{pools_opt_out:['beaverlite']}),
        route('A/three',2,{allow_anonymous:false}),
        route('A/alias',1,{alias_of:'A/one',allow_anonymous:true}),
    ]});
    for(const model of ['beaverlite','sillytavern']){
        state.model=model;
        state.standing.kind='key';
        assert.deepEqual(membership(state).map(m=>m.id),['A/one','A/three']);
        state.standing.kind='keyless';
        assert.deepEqual(membership(state).map(m=>m.status),['Paused']);
    }
});

test('unloaded models remain visible until excluded, and reappear on recovery',()=>{
    const state=personal();
    state.pool=[{type:'members',routes:['River/*','Absent/Q']}];
    state.members=membership(state);
    assert.deepEqual(state.members.map(m=>m.status),['','Unavailable']);
    const catalog=state.models;
    state.models=[];
    state.members=membership(state);
    assert.deepEqual(state.members.map(m=>m.status),['Unavailable','Unavailable']);
    state.models=catalog;
    assert.equal(membership(state)[0].status,'');
    state.pool.push({type:'exclude',routes:['River/*']});
    assert.deepEqual(membership(state).map(m=>m.id),['Absent/Q']);
});

test('availability excludes offline and paused pairs and distinguishes unknown from full',()=>{
    const state=personal();
    const members=membership(state);
    const result=poolQueue(members,state.queue);
    assert.equal(result.value,'2/3 available');
    assert.deepEqual(result.rows.map(r=>r.value),['Ready','1 of 2 in use','Busy, 3 in queue','Paused','Offline']);
    assert.equal(poolQueue(members,[]).value,'—/3 available');
    assert.equal(poolQueue(members.slice(3),[]).value,'None online');
    assert.equal(poolQueue(members,state.queue.map(q=>({...q,full:true}))).value,'0/3 available');
});

test('model capacity and shared servers count each pair once',()=>{
    const state=personal();
    state.models=[route('A/x',1),route('A/y',1)];
    state.pool=[];
    state.queue=[{...queue(1,1,2),models:[{model:'x',activeCount:1,maxConcurrency:1}]}];
    const status=()=>poolQueue(membership(state),state.queue);
    assert.equal(status().value,'1/2 available');
    state.queue[0].models=[];
    assert.equal(status().value,'2/2 available');
    state.queue[0].activeCount=2;
    assert.equal(status().value,'0/2 available');
    state.models.push(route('A/x',2));
    state.queue.push(queue(2));
    assert.equal(status().value,'1/2 available');
});

test('limits override, active pin and queue remain independent through retries',()=>{
    const state=personal();
    state.standing.limits=names.map((id,i)=>({name:id.split('/')[0],scope:'provider',kind:'per_key',period:'hour',
        remaining:100-i,limit:100}));
    state.members=membership(state);
    const pin={id:'hour/per_key/provider/',label:'Hour'};
    const view=manual=>poolDisplay(state,manual,pin);
    assert.equal(view().selected,names[0]);
    state.request={model:names[1]};
    assert.equal(view().selected,names[1]);
    const event=parseLine('data: '+JSON.stringify({model:names[2],choices:[{delta:{content:'ok'}}]}));
    state.request.model=event.model;
    const manual=view(names[0]);
    assert.equal(manual.panel.windows[1].entries[0].value,'0/100');
    assert.equal(compactText(pin,manual.compact),'Hour · 2/100 used');
    assert.equal(manual.rows.length,5);
    assert.equal(view().selected,names[2]);
    state.lastModel=state.request.model;
    state.request=null;
    assert.equal(view().selected,names[2]);
    state.request={model:null,waiting:true};
    assert.equal(view().target,null);
    assert.equal(compactText(pin,view().compact),'Generating');
});

test('a pool-only pin persists without replacing the direct provider preference',()=>{
    const items=new Map(), storage={setItem:(k,v)=>items.set(k,v),getItem:k=>items.get(k)};
    const direct={id:'queue',label:'Provider queue'};
    savePin(storage,direct);
    const state=personal();
    state.members=membership(state);
    const pin=poolDisplay(state,null,direct).availability;
    savePin(storage,pin,true);
    assert.deepEqual(readPin(storage),direct);
    state.request={model:names[2]};
    assert.equal(compactText(readPin(storage,true),poolDisplay(state,null,pin).compact),'2/3 available');
});

test('collapsed pins skip list work and still follow the selected member and retries',()=>{
    const state=personal();
    state.open=false;
    state.members=membership(state);
    let scans=0;
    for(const member of state.members){
        const online=member.online;
        Object.defineProperty(member,'online',{get(){scans++;return online;}});
    }
    const display=id=>poolDisplay(state,null,{id,label:id});
    const text=id=>{
        const view=display(id);
        assert.deepEqual(view.rows,[]);
        assert.equal(view.availability,null);
        return compactText(view.compactPin,view.compact);
    };
    const pin='pool-queue/'+names[1];
    assert.equal(text('queue'),'Ready');
    assert.equal(text(pin),'1 of 2 in use');
    assert.equal(text('pool-queue/'+names[3]),'Paused');
    assert.equal(text('pool-queue/'+names[4]),'Offline');
    state.request={model:names[2],waiting:true,position:3};
    assert.equal(text(pin),'3rd in queue');
    state.request={model:names[0],waiting:false};
    assert.equal(text(pin),'Generating');
    state.request=null;
    assert.equal(text(pin),'1 of 2 in use');
    assert.equal(scans,0);
    const aggregate=display('pool-availability');
    assert.ok(scans>0);
    assert.equal(compactText(aggregate.compactPin,aggregate.compact),'2/3 available');
    assert.deepEqual(aggregate.rows,[]);
    state.queue[1].activeCount=2;
    state.open=true;
    assert.equal(display(pin).rows[1].value,'Busy');
});

test('expanded and collapsed pool chips agree for shared servers, aliases and missing counts',()=>{
    const state=personal();
    state.models.push(route(names[0],1),route('Cloudy Lynx/Alias',0,{alias_of:names[0]}));
    state.members=membership(state);
    const snapshot=(open,id)=>{
        state.open=open;
        const {compact,compactPin,summary,target,note}=poolDisplay(state,null,{id,label:id});
        return {text:compactText(compactPin,compact),summary,target,note};
    };
    for(const request of [null,{model:'Cloudy Lynx/Alias',waiting:true,position:1},{waiting:true},{model:names[2],waiting:false}]){
        state.request=request;
        for(const id of ['queue','pool-queue/'+names[0],'pool-availability','hour/per_key/provider/']){
            assert.deepEqual(snapshot(false,id),snapshot(true,id));
        }
        state.queue=[];
    }
});
