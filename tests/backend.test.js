import test from 'node:test';
import assert from 'node:assert/strict';
import { statusRequest, base } from '../src/status-client.js';

const payload = kind => ({ who:{kind,name:'sensitive'}, limits:[], line:{waiting:3,running:1},
    provider:{private:true}, usage:{today:{requests:4}}, daily_cap:{limit:100,used:90} });

function client(saved, respond) {
    const calls = [];
    function send({ url, ...options }) {
        calls.push({ url, ...options });
        return respond(url);
    }
    const provider = { hasKey:url => { assert.equal(url,base); return saved; }, send };
    const signal = new AbortController().signal;
    const load = (type, model) => statusRequest(type, signal, model, provider, (url,options) => {
        assert.equal(options.credentials,'omit');
        assert.equal(options.redirect,'error');
        assert.equal(options.referrerPolicy,'no-referrer');
        return send({ url, ...options, direct:true });
    });
    return { load, calls, signal };
}

test('only standing and pool use the native key manager, with fixed URLs and no raw secrets',async()=>{
    const {load,calls,signal}=client(true,url=>Response.json(url.endsWith('standing') ? payload('key') :
        url.includes('/pools/') ? {note:'private',steps:[{type:'members',routes:['A/B']},{type:'order'}]} : {data:[]}));
    const result=await load('standing');
    assert.equal(result.data.kind,'key');
    assert.equal(result.data.usage.today.requests,4);
    assert.equal(result.data.daily_cap.limit,100);
    assert.doesNotMatch(JSON.stringify(result),/sensitive|private/);
    const pool=await load('pool','@favorites');
    assert.deepEqual(pool.data,[{type:'members',routes:['A/B']}]);
    await load('models');
    await load('queue');
    assert.deepEqual(calls.map(c=>c.url),['standing','pools/favorites','models','queue'].map(path=>base+path));
    assert.deepEqual(calls.map(c=>!!c.direct),[false,false,true,true]);
    for(const call of calls){
        assert.equal(call.signal,signal);
        assert.equal(call.method,'GET');
        assert.deepEqual(call.headers,{Accept:'application/json'});
    }
    for(const bad of ['','@.','@..','@x?y','@a/b','@%2F',null,{},'https://elsewhere']){
        assert.equal((await load('pool',bad)).error,'invalid');
    }
    assert.equal((await load('https://example.com')).error,'invalid');
    assert.equal(calls.length,4);
});

test('keyless standing distinguishes browser IP and server IP',async()=>{
    for(const saved of [false,true]){
        const {load,calls}=client(saved,()=>Response.json(payload('keyless')));
        const result=await load('standing');
        assert.equal(result.data.kind,'keyless');
        assert.equal(result.data.viaServer,saved);
        assert.equal(result.data.daily_cap,null);
        assert.equal(!!calls[0].direct,!saved);
        if(!saved) assert.equal((await load('pool','@demo')).error,'key_required');
        assert.equal(calls.length,1);
    }
    assert.equal((await client(false,()=>Response.json(payload('key'))).load('standing')).error,'identity');
});

test('queue keeps model capacity without individual entries',async()=>{
    const {load}=client(true,()=>Response.json({data:[{
        upstreamId:'a',maxConcurrency:null,queueLength:3,queue:[{position:1}],
        models:[{model:'Series/Pine',activeCount:2,maxConcurrency:2,private:'hidden'}],
    }]}));
    const [queue]=(await load('queue')).data;
    assert.equal(queue.maxConcurrency,null);
    assert.equal(queue.queueLength,3);
    assert.equal(queue.queue,undefined);
    assert.deepEqual(queue.models,[{model:'Series/Pine',activeCount:2,maxConcurrency:2}]);
});

test('standing distinguishes a keyless IP conflict from a blocked account', async () => {
    const conflict = { error: {
        type: 'permission_error',
        message: 'This IP address is in use by an account. Use its API key, or try again in a few minutes.',
    } };
    for (const saved of [false, true]) {
        const { load, calls } = client(saved, () => Response.json(conflict, { status: 403 }));
        assert.deepEqual(await load('standing'), { error: 'key_required' });
        assert.equal(calls.length, 1);
        const blocked = client(saved, () => Response.json({
            error: { type: 'permission_error', message: 'Access denied by provider policy.' },
        }, { status: 403 }));
        assert.deepEqual(await blocked.load('standing'), { error: 'forbidden' });
    }
    const publicQueue = client(false, () => Response.json(conflict, { status: 403 }));
    assert.deepEqual(await publicQueue.load('queue'), { error: 'forbidden' });
});

test('authentication errors distinguish rejected keys from missing keys', async () => {
    for (const saved of [false, true]) {
        for (const status of [401, 403]) {
            const { load, calls } = client(saved, () => Response.json({
                error: { type: 'authentication_error', message: 'private' },
            }, { status }));
            assert.deepEqual(await load('standing'), { error: saved ? 'rejected' : 'key_required' });
            assert.equal(calls.length, 1);
        }
    }
});

test('auth failures never retry anonymously or return raw errors',async()=>{
    for(const [status,code] of [[401,'rejected'],[403,'forbidden'],[404,'pool_missing']]){
        const {load,calls}=client(true,()=>new Response('private',{status}));
        const result=await load(status===404?'pool':'standing','@demo');
        assert.equal(result.error,code);
        assert.doesNotMatch(JSON.stringify(result),/private/);
        assert.equal(calls.length,1);
        assert.ok(!calls[0].direct);
    }
    const {load,calls}=client(true,()=>{throw Error('No key is saved for net.beaverai.org.');});
    assert.equal((await load('standing')).error,'missing');
    assert.equal(calls.length,1);
});

test('invalid, oversized and offline responses stay contained',async()=>{
    for(const respond of [()=>Response.json({note:'private'}),()=>new Response('bad JSON'),
        ()=>new Response(' '.repeat(8*1024*1024)+'{"steps":[]}')]){
        assert.equal((await client(true,respond).load('pool','@demo')).error,'invalid');
    }
    assert.equal((await client(false,()=>{throw TypeError('network');}).load('models')).error,'offline');
});

test('use Retry-After if present and defer to monitor backoff otherwise',async()=>{
    for(const saved of [false,true]){
        const {load}=client(saved,()=>new Response(null,{status:429,headers:saved?{}:{'Retry-After':'7'}}));
        assert.deepEqual(await load('standing'),{error:'limited',retry:saved?0:7});
    }
});
