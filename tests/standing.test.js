import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, badge, remainingTime } from '../src/standing.js';

const id = 'Pine/A';
const model = {id,upstream:{id:'s',name:'River'},rate_limits:{per_minute:10,per_hour:100},anonymous:{rate_limits:{per_minute:2}}};
const alias = {...model,id:'Pine/Alias',alias_of:id};
const row = {kind:'per_key',period:'hour',scope:'provider',name:'Pine',limit:100,remaining:24,reset:600};
const standing = {kind:'key',limits:[row,{...row,period:'minute',limit:10,remaining:8,scope:'model',name:id}]};

test('match canonical names, isolate accounts and resolve server load',()=>{
    const s=summarize(alias.id,{...standing,limits:[...standing.limits,{...row,name:'Other',remaining:0},{...row,scope:'upstream',name:'Other',remaining:0}]},[model,alias],[{upstreamId:'s',queueLength:8}]);
    assert.equal(s.tightest.period,'hour');
    assert.equal(s.tightest.used,76);
    assert.equal(s.load.length,1);
    assert.equal(s.load[0].queue.queueLength,8);
    assert.equal(s.windows[0].rows[0].remaining,8);
});
test('multiple servers show distinct queues, ambiguous server balance excluded',()=>{
    const s=summarize(id,{...standing,limits:[...standing.limits,{...row,scope:'upstream',name:'River',remaining:0}]},[model,{...model,upstream:{id:'z',name:'Two'}}]);
    assert.equal(s.load.length,2);
    assert.equal(s.tightest.remaining,24);
});
test('new key and IP balances are unknown until confirmed',()=>{
    const s=summarize(id,{kind:'keyless',limits:[]},[model]);
    assert.equal(s.windows[0].rows[0].limit,2);
    assert.equal(s.tightest,undefined);
    assert.equal(s.windows[0].rows[0].remaining,undefined);
    const p=summarize('beaverlite',standing,[model]);
    assert.equal(p.tightest,undefined);
    assert.equal(p.provider,'');
});
test('use only matching IP windows for pools and show shared constraints explicitly',()=>{
    const ip={kind:'keyless',limits:[row,{...row,scope:'all',kind:'keyless',remaining:5}]};
    assert.equal(summarize('sillytavern',ip).tightest.remaining,5);
    const state={standing:{...standing,limits:[...standing.limits,{...row,kind:'shared',remaining:2}]}};
    const s=summarize(id,state.standing);
    assert.equal(s.tightest.kind,'shared');
    assert.match(badge(state,s).text,/Shared/);
});
test('rank remains visible alongside warnings and countdown',()=>{
    const state={standing:{kind:'key',limits:[{...row,remaining:0}]},request:{position:3,waiting:true}};
    const s=summarize(id,state.standing);
    assert.deepEqual(badge(state,s,0),{name:'Pine',tone:'error',text:'3rd in queue · hour limit · 10m'});
    state.standing.limits[0].remaining=10;
    assert.equal(badge(state,summarize(id,state.standing)).tone,'warn');
    assert.equal(remainingTime(500,1000),'Checking reset');
    assert.equal(remainingTime(undefined),'');
});
