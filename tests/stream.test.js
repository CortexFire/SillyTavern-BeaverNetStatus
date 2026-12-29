import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { parseLine, readMetadata } from '../src/stream-info.js';
import { observeRequests } from '../src/request-observer.js';
import { connection, isBeaverNet } from '../src/connection.js';

const origin = 'http://localhost:8005';
const route = '/api/backends/chat-completions/generate';
const data = { type:'normal', stream:true, model:'@favorites', custom_url:'https://net.beaverai.org/v1', chat_completion_source:'custom' };
const source = [
    ': {"type":"queue","position":3,"model":"Otter/ø"}',
    ': {"type":"queue","position":4,"model":"Otter/ø"}',
    ': {"type":"processing","model":"Otter/ø"}',
    ': {"type":"queue","position":1,"model":"Pine/Chat"}',
    ': heartbeat',
    'data: {"model":"Pine/Chat","choices":[{"delta":{"role":"assistant"}}]}',
    'data: {"model":"Pine/Chat","choices":[{"delta":{"content":"test"}}]}',
    'data: [DONE]',
].join('\r\n\r\n');

test('accept only the configured HTTPS endpoint and reject overrides', () => {
    assert.ok(isBeaverNet(data.custom_url+'/'));
    for (const bad of ['http://net.beaverai.org/v1','https://net.beaverai.org.invalid/v1','https://x@net.beaverai.org/v1','https://net.beaverai.org/v1/x']) assert.equal(isBeaverNet(bad),false);
    const ctx = { mainApi:'openai',chatCompletionSettings:{...data,custom_model:data.model} };
    assert.equal(connection(ctx).problem,'');
    ctx.chatCompletionSettings.custom_include_headers='Authorization: alternate';
    assert.ok(connection(ctx).problem);
    ctx.mainApi='other';
    assert.equal(connection(ctx),null);
});

test('split UTF-8, reroute, non-monotonic position and first content', async () => {
    const stream = new ReadableStream({start(c){
        for (const byte of new TextEncoder().encode(source)) c.enqueue(Uint8Array.of(byte));
        c.close();
    }});
    const results = [];
    await readMetadata(new Response(stream),true,new AbortController().signal,x=>results.push(x));
    assert.deepEqual(results.map(x=>x.position||x.type),[3,4,'processing',1,'model','output']);
    assert.equal(results[0].model,'Otter/ø');
    assert.equal(results.at(-1).model,'Pine/Chat');
    assert.ok(!JSON.stringify(results).includes('test'));
});
test('processing, role and keepalive are not reply content', () => {
    for(const line of [': ping','data: {}',': {"type":"queue","position":0,"model":"X/Y"}','data: invalid','data: {"choices":[{"delta":{"content":""}}]}']) assert.equal(parseLine(line),undefined);
    for(const delta of [{reasoning_content:'ok'},{tool_calls:[{}]},{content:'a'}]) assert.equal(parseLine('data: '+JSON.stringify({choices:[{delta}]})).type,'output');
    assert.equal(parseLine('data: {"error":{}}').type,'end');
});
test('wrapper returns the original response and skips unrelated signals', async () => {
    const ctrl = new AbortController();
    const promise = Promise.resolve(new Response(source));
    const host = {location:{origin},fetch:()=>promise};
    const initial = host.fetch;
    const hook = observeRequests(host);
    const results = [];
    hook.arm({...data,signal:ctrl.signal,emit:x=>results.push(x)});
    const init = {method:'POST',body:JSON.stringify(data),signal:ctrl.signal};
    host.fetch(route,{...init,signal:new AbortController().signal});
    host.fetch('https://example.org'+route, init);
    const actual = host.fetch(route,init);
    assert.equal(actual,promise);
    assert.equal(await (await actual).text(),source);
    await new Promise(r=>setTimeout(r,25));
    assert.deepEqual(results.map(x=>x.position||x.type),[3,4,'processing',1,'model','output']);
    hook.dispose();
    assert.equal(host.fetch,initial);
});
test('cancelling an observation leaves the original readable', async () => {
    let push;
    const response=new Response(new ReadableStream({start(c){push=c;}}));
    const ctrl=new AbortController();
    const done=readMetadata(response.clone(),true,ctrl.signal,()=>assert.fail());
    ctrl.abort();
    push.enqueue(new TextEncoder().encode('untouched'));
    push.close();
    await done;
    assert.equal(await response.text(),'untouched');
});
test('nonstreaming reply only exports the model', async () => {
    const events=[];
    await readMetadata(Response.json({model:'Pine/A',choices:[{message:{content:'ignored'}}]}),false,new AbortController().signal,e=>events.push(e));
    assert.deepEqual(events,[{type:'output',model:'Pine/A'},{type:'end'}]);
});

test('completed observer releases its abort listener without cancelling a newer observer',async()=>{
    const first=new AbortController(), second=new AbortController();
    let finish;
    const host={location:{origin},fetch:()=>new Promise(resolve=>{finish=resolve;})};
    const observer=observeRequests(host);
    const events=[];
    function send({signal}){
        observer.arm({...data,signal,emit:e=>events.push(e.type)});
        host.fetch(route,{method:'POST',signal,body:JSON.stringify(data)});
    }
    send(first);
    finish(new Response(source));
    send(second);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(getEventListeners(first.signal,'abort').length,0);
    assert.equal(getEventListeners(second.signal,'abort').length,1);
    observer.reset();
    assert.equal(getEventListeners(second.signal,'abort').length,0);
    finish(new Response(source));
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(events,[]);
    send(first);
    finish(new Response(source));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(events.at(-1),'output');
    assert.equal(getEventListeners(first.signal,'abort').length,0);
    observer.dispose();
});
