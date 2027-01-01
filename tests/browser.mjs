// Chrome integration check using only synthetic data and local source files.
// Run from the extension directory with Playwright available to Node.
import { createRequire } from 'node:module';
import { readFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome', headless:true });
const page = await browser.newPage({ viewport:{ width:860,height:780 } });
page.setDefaultTimeout(4000);
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
const origin='http://localhost:51819';
const model='Otter/Pine';
const sample={
    standing:{kind:'key',limits:[['minute',10,8],['hour',100,1],['day',300,157]].map(([period,limit,remaining])=>({
        period,limit,remaining,kind:'per_key',scope:'provider',name:'Otter',
        reset:Math.floor(Date.now()/1000)+({minute:28,hour:780,day:22200})[period]
    })),line:{waiting:1,running:0},usage:{
        today:{requests:143,input_tokens:1240000,output_tokens:93822},
        month:{requests:3214,input_tokens:18900000,output_tokens:2200000}
    },daily_cap:{used:1240000,limit:5000000,resets_at:new Date(Date.now()+4300000).toISOString()}},
    models:[{id:model,upstream:{name:'Cedar',id:'u1'}}],
    pool:[{type:'members',routes:[model]}],
    queue:[{upstreamId:'u1',queueLength:8,activeCount:2,maxConcurrency:2}],
};
const html='<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/base.css"><link rel="stylesheet" href="/style.css">'+
    '<style>body{display:flex;justify-content:flex-end;flex-direction:column;padding:0;margin:0;background:#191a1e;height:100vh;width:100%;font-family:system-ui;color:#ddd}#form_sheld{max-width:760px}#send_textarea{display:block;width:100%;height:46px}</style>'+
    '<div id="form_sheld"><div id="send_form"><div id="nonQRFormItems"><textarea id="send_textarea">Unsent draft</textarea></div></div></div>';
try {
    await page.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.origin==='https://net.beaverai.org' || url.pathname==='/api/provider-request/send'){
            const server=url.origin===origin;
            const path=server ? new URL(route.request().postDataJSON().url).pathname : url.pathname;
            const kind=path.startsWith('/v1/pools/') ? 'pool' : path.split('/').at(-1);
            const headers={'Access-Control-Allow-Origin':'*'};
            if(sample.failure===kind)return route.fulfill({status:503,headers,body:''});
            if (kind === 'standing' && sample.ipConflict) {
                return route.fulfill({ status: 403, headers, json: { error: {
                    type: 'permission_error',
                    message: 'This IP address is in use by an account. Use its API key, or try again in a few minutes.',
                } } });
            }
            if(server && sample.reject)return route.fulfill({status:401,body:''});
            const key=server && !sample.placeholder;
            const json=kind==='standing' ? {...sample.standing,who:{kind:key?'key':'keyless'}}
                : kind==='pool' ? {steps:sample.pool} : {data:sample[kind]};
            return route.fulfill({json,headers});
        }
        if(url.origin!==origin) return route.abort();
        const file=url.pathname.slice(1);
        if(!file)return route.fulfill({contentType:'text/html',body:html});
        if(file==='base.css')return route.fulfill({contentType:'text/css',body:await readFile('../../../../public/style.css','utf8')});
        if(/^(index\.js|style\.css|src\/[\w-]+\.js)$/.test(file))return route.fulfill({path:file});
        return route.abort();
    });
    await page.goto(origin);
    await page.evaluate(async()=>{
        const events=new Map();
        const eventSource={
            on(e,fn){if(!events.has(e))events.set(e,new Set());events.get(e).add(fn);},
            removeListener(e,fn){events.get(e)?.delete(fn);},
            emit(e,...args){for(const fn of events.get(e)||[]) fn(...args);},
        };
        const ctx=window.ctx={eventSource,accountStorage:localStorage,mainApi:'openai',onlineStatus:'Valid',eventTypes:new Proxy({},{get:(_,k)=>k}),
            chatCompletionSettings:{chat_completion_source:'custom',custom_url:'https://net.beaverai.org/v1',custom_model:'@favorites'},
            t:String.raw,translate:value=>value,
            providerRequests:{
                saved:true, hasKey(){return this.saved;},
                getKeyName:()=> 'api_key_host_net.beaverai.org',
                createKeyButton:(_, {label})=>{
                    const button=document.createElement('div');
                    button.className='manage-api-keys';
                    button.textContent=label;
                    return button;
                },
                send:({url,signal})=>fetch('/api/provider-request/send',{method:'POST',body:JSON.stringify({url}),signal}),
            },
            streamingProcessor:{abortController:new AbortController()}};
        window.SillyTavern={getContext:()=>ctx};
        const orig=window.fetch;
        window.stub=window.fetch=(url,...args)=>{
            if(url!=='/api/backends/chat-completions/generate')return orig(url,...args);
            return Promise.resolve(new Response(new ReadableStream({start(c){window.writer=c;}})));
        };
        localStorage.setItem('beavernet-status.compactMetric',JSON.stringify({id:'request',label:'This request'}));
        window.extension=await import('/index.js');
        window.extension.init();
        window.extension.init();
    });
    const chip=page.locator('#bn-status .bn-chip');
    await chip.waitFor();
    assert.equal(await chip.count(),1);
    await chip.focus();
    await page.keyboard.press('Enter');
    await page.locator('#bn-dashboard').getByText('0/1 available',{exact:true}).waitFor();
    await chip.getByText('Busy, 8 in queue',{exact:true}).waitFor();
    assert.equal(await page.locator('.bn-routes').inputValue(),model);
    assert.equal(await page.locator('.bn-scroll').count(),0);
    assert.equal(await page.getByText('Mine on BeaverNet',{exact:true}).count(),0);
    const button=name=>page.getByRole('button',{name,exact:true});
    const section=name=>page.locator('.bn-section').filter({
        has:page.locator('.bn-section-title').getByText(name,{exact:true}),
    });
    // Exercise the real fetch observer and UI with independent, overlapping responses.
    async function checkBackground() {
        const idle = await chip.locator('.bn-status').textContent();
        await page.evaluate(() => {
            const bus = ctx.eventSource;
            const jobs = new Map();
            window.sendJob = async (id, stream = true, type = stream ? 'normal' : 'quiet') => {
                const chat = id === 'chat';
                const controller = new AbortController();
                const payload = { ...ctx.chatCompletionSettings, model: ctx.chatCompletionSettings.custom_model, stream, type };
                if (chat) {
                    ctx.streamingProcessor = { abortController: controller };
                    bus.emit('GENERATION_AFTER_COMMANDS', type, {}, false);
                    bus.emit('MESSAGE_SENT', 1);
                }
                if (id !== 'raw') bus.emit('CHAT_COMPLETION_SETTINGS_READY', payload);
                const response = await fetch('/api/backends/chat-completions/generate', {
                    method: 'POST', body: JSON.stringify(payload), signal: controller.signal,
                });
                jobs.set(id, { writer: window.writer, body: response.text(), controller });
            };
            window.pushJob = (id, text) => jobs.get(id).writer.enqueue(new TextEncoder().encode(text + '\n\n'));
            window.closeJob = async (id, abort = false) => {
                const job = jobs.get(id);
                if (abort) job.controller.abort();
                job.writer.close();
                if (id === 'chat') bus.emit(abort ? 'GENERATION_STOPPED' : 'GENERATION_ENDED');
                return job.body;
            };
        });
        const show = async (phase, chat = false) => {
            await chip.getByText(chat ? phase : 'Background · ' + phase, { exact: true }).waitFor();
            const row = section('Queue').locator('.bn-line').filter({ hasText: chat ? 'This request' : 'Background' });
            await row.getByText(phase, { exact: true }).waitFor();
        };
        await page.evaluate(() => sendJob('summary'));
        await show('Waiting');
        await page.evaluate(() => pushJob('summary', ': {"type":"queue","position":3,"model":"Otter/Pine"}'));
        await show('3rd in queue');
        assert.ok(await chip.evaluate(el => el.scrollWidth <= el.clientWidth));
        await page.evaluate(async () => {
            await sendJob('raw');
            pushJob('raw', ': {"type":"processing","model":"Otter/Pine"}');
            pushJob('summary', ': {"type":"processing","model":"Otter/Pine"}');
        });
        await show('Processing');
        await page.evaluate(async () => {
            await sendJob('chat');
            pushJob('chat', ': {"type":"queue","position":2,"model":"Otter/Pine"}');
            await sendJob('late');
            pushJob('summary', 'data: {"model":"Otter/Pine","choices":[{"delta":{"content":"summary"}}]}');
            pushJob('raw', ': {"type":"queue","position":1,"model":"Otter/Pine"}');
            await closeJob('late');
        });
        await show('2nd in queue', true);
        await page.evaluate(() => closeJob('chat', true));
        await show('Generating');
        await page.evaluate(() => pushJob('summary', 'data: [DONE]'));
        await show('1st in queue');
        assert.match(await page.evaluate(() => closeJob('summary')), /summary/);
        await page.evaluate(() => closeJob('raw'));
        await chip.getByText(idle, { exact: true }).waitFor();
        await page.evaluate(async () => {
            await sendJob('chat');
            await sendJob('summary', false);
            pushJob('chat', ': {"type":"queue","position":4,"model":"Otter/Pine"}');
        });
        await show('4th in queue', true);
        await page.evaluate(() => closeJob('chat'));
        await show('In progress');
        await page.evaluate(async () => {
            pushJob('summary', '{"model":"Otter/Pine"}');
            await closeJob('summary');
        });
        await chip.getByText(idle, { exact: true }).waitFor();
        // Without a public signal, two otherwise identical nonstreaming
        // requests must not attribute an extension's model to the chat.
        await page.evaluate(async () => {
            await sendJob('chat', false, 'normal');
            await sendJob('other', false, 'normal');
            pushJob('chat', '{"model":"Wrong/Model"}');
        });
        await show('Waiting', true);
        await page.evaluate(() => closeJob('chat'));
        await show('In progress');
        await page.evaluate(() => closeJob('other'));
        await chip.getByText(idle, { exact: true }).waitFor();
        assert.equal(await section('Queue').getByText('Wrong/Model').count(), 0);
        await page.evaluate(async () => {
            await sendJob('summary');
            ctx.eventSource.emit('CHAT_CHANGED');
            pushJob('summary', ': {"type":"queue","position":5,"model":"Otter/Pine"}');
            await closeJob('summary');
        });
        await chip.getByText(idle, { exact: true }).waitFor();
    }
    await checkBackground();
    for (const name of ['Requests','Queue','Usage']) {
        const details=section(name);
        const title=details.locator('summary');
        const body=details.locator(':scope > div');
        assert.equal(await details.evaluate(el=>el.open),true);
        await title.focus();
        await page.keyboard.press('Space');
        await body.waitFor({state:'hidden'});
        assert.equal(await page.locator('.bn-section[open]').count(),2);
        await page.keyboard.press('Enter');
        await body.waitFor({state:'visible'});
    }
    await button('Pin').click();
    assert.equal(await page.getByText('This request',{exact:true}).count(),0);
    assert.equal(await button('Adaptive').count(),0);
    assert.equal(await page.getByText('Pin a row',{exact:true}).count(),0);
    await button('Cancel').click();
    await page.evaluate(async()=>{
        const payload={model:'@favorites',chat_completion_source:'custom',custom_url:'https://net.beaverai.org/v1',stream:true,type:'normal'};
        const bus=window.ctx.eventSource;
        bus.emit('GENERATION_AFTER_COMMANDS','normal',{},false);
        bus.emit('MESSAGE_SENT',1);
        bus.emit('CHAT_COMPLETION_SETTINGS_READY',payload);
        const reply=await fetch('/api/backends/chat-completions/generate',{method:'POST',body:JSON.stringify(payload),signal:ctx.streamingProcessor.abortController.signal});
        window.originalReply=reply.text();
        writer.enqueue(new TextEncoder().encode(': {"type":"queue","position":3,"model":"Otter/Pine"}\n\n'));
    });
    await chip.getByText('3rd in queue',{exact:true}).waitFor();
    await page.getByText('Busy, 8 in queue',{exact:true}).waitFor();
    await page.locator('.bn-line').filter({hasText:'This request'}).getByText('3rd in queue',{exact:true}).waitFor();
    await page.evaluate(()=>{
        for(const event of ['SECRET_WRITTEN','SECRET_EDITED','SECRET_DELETED','SECRET_ROTATED']){
            ctx.eventSource.emit(event,'api_key_openai');
        }
    });
    assert.equal(await chip.locator('.bn-status').textContent(),'3rd in queue');
    await mkdir('output/playwright',{recursive:true});
    const selectRow=async name=>{
        await button('Pin').click();
        await button('Pin '+name).click();
        assert.equal(await chip.getAttribute('aria-expanded'),'true');
        assert.equal(await page.locator('.bn-choice').count(),0);
    };
    for(const width of [860,320]){
        await page.setViewportSize({width,height:780});
        await page.screenshot({path:'output/playwright/status-'+width+'.png'});
        if(width===860) await page.locator('#bn-dashboard').screenshot({path:'output/playwright/queue.png'});
        await button('Pin').click();
        await page.screenshot({path:'output/playwright/pin-'+width+'.png'});
        assert.equal(await page.locator('.bn-choice').count(),9);
        assert.equal(await button('Pin Mine on BeaverNet').count(),0);
        assert.equal(await page.getByText('This request',{exact:true}).count(),0);
        const clipped=await page.locator('#bn-dashboard, .bn-content, #bn-status .bn-chip, .bn-grid').evaluateAll(els=>
            els.filter(el=>el.scrollWidth>el.clientWidth+1||el.getBoundingClientRect().x<0||el.getBoundingClientRect().right>innerWidth+1).map(el=>el.className));
        assert.deepEqual(clipped,[]);
        await page.keyboard.press('Escape');
        assert.equal(await chip.getAttribute('aria-expanded'),'true');
        assert.equal(await page.locator('.bn-choice').count(),0);
    }
    await button('Pin').click();
    const hour=button('Pin Hour · Key · Provider');
    await hour.locator('strong').click();
    const status=chip.locator('.bn-status');
    assert.equal(await status.textContent(),'3rd in queue');
    assert.equal(await page.locator('.bn-choice').count(),0);
    assert.equal(await chip.getAttribute('aria-expanded'),'true');
    await button('Pin').click();
    assert.equal(await hour.getAttribute('aria-pressed'),'true');
    await button('Cancel').click();
    await chip.click();
    sample.standing.limits[1].remaining=2;
    await chip.click();
    await page.getByText('98/100',{exact:true}).waitFor();
    await selectRow('Provider queue · '+model);
    assert.equal(await status.textContent(),'3rd in queue');
    await selectRow('Today');
    assert.equal(await status.textContent(),'3rd in queue');
    sample.standing.limits[1].remaining=1;
    await page.getByText('99/100',{exact:true}).waitFor();
    await selectRow('Provider queue · '+model);
    await chip.getByText('3rd in queue',{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await chip.getAttribute('aria-expanded'),'false');
    await page.evaluate(()=>writer.enqueue(new TextEncoder().encode(': {"type":"processing","model":"Otter/Pine"}\n\n')));
    await chip.getByText('Processing',{exact:true}).waitFor();
    await page.evaluate(async()=>{
        writer.enqueue(new TextEncoder().encode('data: {"model":"Otter/Pine","choices":[{"delta":{"content":"Hello"}}]}\n\n'));
        writer.close();
        if(!(await window.originalReply).includes('Hello')) throw Error('Lost content');
    });
    await chip.getByText('Generating, 8 in queue',{exact:true}).waitFor();
    assert.equal(await chip.locator('strong').textContent(),'Pine');
    await page.evaluate(()=>ctx.eventSource.emit('GENERATION_ENDED'));
    await page.getByText('@favorites',{exact:true}).first().waitFor();
    await chip.click();
    await page.getByText('Last reply',{exact:true}).waitFor();
    assert.equal(await page.getByText('This request',{exact:true}).count(),0);
    await chip.click();
    await chip.getByText('Busy, 8 in queue',{exact:true}).waitFor();
    sample.queue[0].queueLength=0;
    sample.queue[0].activeCount=0;
    await page.evaluate(()=>{
        ctx.chatCompletionSettings.custom_model='Otter/Pine';
        ctx.eventSource.emit('CHATCOMPLETION_MODEL_CHANGED');
    });
    await chip.click();
    await selectRow('Provider queue · Cedar');
    await chip.click();
    await chip.getByText('Ready',{exact:true}).waitFor();
    assert.equal(await chip.locator('strong').textContent(),'Pine');
    sample.queue[0].activeCount=1;
    await page.evaluate(async()=>{
        const payload={model:'Otter/Pine',chat_completion_source:'custom',custom_url:'https://net.beaverai.org/v1',stream:true,type:'normal'};
        const bus=ctx.eventSource;
        bus.emit('GENERATION_AFTER_COMMANDS','normal',{},false);
        bus.emit('MESSAGE_SENT',2);
        bus.emit('CHAT_COMPLETION_SETTINGS_READY',payload);
        const reply=await fetch('/api/backends/chat-completions/generate',{method:'POST',body:JSON.stringify(payload),signal:ctx.streamingProcessor.abortController.signal});
        window.originalReply=reply.text();
    });
    await chip.getByText('1 of 2 in use',{exact:true}).waitFor();
    sample.queue[0].activeCount=2;
    await chip.getByText('Busy',{exact:true}).waitFor();
    sample.queue[0].queueLength=3;
    await chip.getByText('Busy, 3 in queue',{exact:true}).waitFor();
    for (const position of [2,1]) {
        await page.evaluate(position=>{
            writer.enqueue(new TextEncoder().encode(': '+JSON.stringify({type:'queue',model:'Otter/Pine',position})+'\n\n'));
        },position);
        await chip.getByText(position===2?'2nd in queue':'1st in queue',{exact:true}).waitFor();
    }
    // Reproduce a queue timeout as the request moves from queued to generating.
    sample.failure='queue';
    await chip.click();
    await page.locator('.bn-line').filter({hasText:'Cedar'}).getByText('—',{exact:true}).waitFor();
    assert.equal(await status.textContent(),'1st in queue');
    await page.evaluate(()=>writer.enqueue(new TextEncoder().encode(': {"type":"processing","model":"Otter/Pine"}\n\n')));
    await chip.getByText('Generating',{exact:true}).waitFor();
    await page.evaluate(()=>writer.enqueue(new TextEncoder().encode('data: {"model":"Otter/Pine","choices":[{"delta":{"content":"Hi"}}]}\n\n')));
    await page.locator('.bn-line').getByText('Generating',{exact:true}).waitFor();
    assert.equal(await status.textContent(),'Generating');
    sample.failure=undefined;
    await button('Refresh').click();
    await chip.getByText('Generating, 3 in queue',{exact:true}).waitFor();
    await section('Queue').getByText('Busy, 3 in queue',{exact:true}).waitFor();
    sample.queue[0].activeCount=1;
    sample.queue[0].queueLength=0;
    await button('Refresh').click();
    await chip.getByText('Generating',{exact:true}).waitFor();
    await selectRow('Minute · Key · Provider');
    sample.failure='standing';
    await button('Refresh').click();
    await chip.getByText('Generating',{exact:true}).waitFor();
    assert.match(await chip.getAttribute('title'),/Service unavailable/);
    await page.locator('.bn-warning').filter({hasText:'Service unavailable'}).waitFor();
    sample.failure=undefined;
    await chip.getByText('Min · 2/10 used',{exact:true}).waitFor();
    await selectRow('Provider queue · Cedar');
    await chip.click();
    sample.queue[0].activeCount=0;
    await page.evaluate(async()=>{
        writer.close();
        await window.originalReply;
        ctx.eventSource.emit('GENERATION_ENDED');
    });
    await chip.getByText('Ready',{exact:true}).waitFor();
    assert.equal(await chip.getAttribute('aria-expanded'),'false');
    await chip.click();
    await selectRow('Minute · Key · Provider');
    await checkBackground();
    await selectRow('Provider queue · Cedar');
    await chip.click();
    assert.equal(await page.locator('#send_textarea').inputValue(),'Unsent draft');
    for(const [event,key] of [['SECRET_ROTATED','api_key_custom'],['SECRET_DELETED'],['CONNECTION_PROFILE_LOADED','Profile']]){
        const reset=await page.evaluate(([event,key])=>{
            ctx.eventSource.emit(event,key);
            return document.querySelector('.bn-chip').title;
        },[event,key]);
        assert.match(reset,/Checking…/);
        await chip.getByText('Ready',{exact:true}).waitFor();
    }
    const credentials=async saved=>page.evaluate(saved=>{
        ctx.providerRequests.saved=saved;
        ctx.eventSource.emit(saved?'SECRET_WRITTEN':'SECRET_DELETED',ctx.providerRequests.getKeyName());
    },saved);
    const manage = button('Manage API key');
    sample.ipConflict = true;
    await credentials(false);
    await chip.getByText('Missing API key', { exact: true }).click();
    assert.ok(await manage.evaluate(el => el === document.activeElement));
    await button('Back').click();
    await page.locator('.bn-warning').getByRole('button', { name: 'Missing API key' }).click();
    await manage.waitFor();
    await button('Back').click();
    assert.equal(await page.getByText('Access blocked', { exact: true }).count(), 0);
    await chip.click();
    sample.ipConflict = false;
    await credentials(false);
    await chip.click();
    const header=page.locator('.bn-panel > .bn-head');
    await header.getByText('Browser IP').waitFor();
    await chip.getByText('Ready',{exact:true}).waitFor();
    await page.locator('#bn-dashboard').screenshot({path:'output/playwright/keyless.png'});
    await button('Missing API key').first().click();
    assert.ok(await manage.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Escape');
    await button('Settings').click();
    await manage.waitFor();
    await page.setViewportSize({width:320,height:660});
    await page.screenshot({path:'output/playwright/settings.png'});
    assert.equal(await page.locator('.bn-settings').getByText('Browser IP',{exact:true}).count(),1);
    assert.ok(await page.locator('.bn-settings').evaluate(el=>el.scrollWidth<=el.clientWidth));
    sample.placeholder=true;
    await credentials(true);
    await page.locator('.bn-settings').getByText('Server IP',{exact:true}).waitFor();
    await button('Back').click();
    await header.getByText('Server IP',{exact:true}).waitFor();
    sample.placeholder=false;
    sample.reject=true;
    await credentials(true);
    await page.locator('.bn-warning').getByText('Key rejected').click();
    await manage.waitFor();
    sample.reject=false;
    await credentials(true);
    await page.locator('.bn-settings').getByText('API key',{exact:true}).waitFor();
    await button('Back').click();
    assert.equal(await button('Missing API key').count(),0);
    await selectRow('Daily prompt tokens');
    await chip.click();
    await credentials(false);
    await chip.getByText('Missing API key').click();
    await manage.waitFor();
    await button('Back').click();
    await page.evaluate(()=>{ctx.chatCompletionSettings.custom_model='@favorites';ctx.eventSource.emit('CHATCOMPLETION_MODEL_CHANGED');});
    await section('Queue').getByText('Missing API key').waitFor();
    sample.ipConflict = true;
    await credentials(true);
    const keyWarning = page.locator('.bn-warning').getByRole('button', { name: 'Missing API key' });
    await keyWarning.waitFor();
    assert.equal(await page.locator('.bn-routes').isVisible(), false);
    assert.equal(await section('Queue').getByText('Missing API key').count(), 0);
    await keyWarning.click();
    await manage.waitFor();
    await button('Back').click();
    sample.ipConflict = false;
    await credentials(true);
    await page.locator('#bn-dashboard').getByText('1/1 available',{exact:true}).waitFor();
    assert.ok(await page.locator('.bn-routes').isVisible());
    await page.setViewportSize({width:860,height:780});
    await page.evaluate(()=>{ctx.mainApi='other';ctx.eventSource.emit('MAIN_API_CHANGED');});
    assert.equal(await chip.isVisible(),false);
    const restored=await page.evaluate(()=>{extension.dispose();return window.fetch===window.stub;});
    assert.equal(restored,true);
    // Drive the view independently of network timing to verify DOM reuse and focus.
    await page.evaluate(async sample=>{
        const {createView}=await import('/src/view.js');
        const view=createView(()=>{},()=>{},null);
        const state={...sample,model:'Otter/Pine',open:true,checkedAt:Date.now()};
        const check=(ok,message)=>{if(!ok) throw Error(message);};
        const find=selector=>document.querySelector('#bn-status '+selector);
        view.paint(state);
        check(find('.bn-status').textContent==='Ready','Default is not the provider queue');
        find('.bn-pin').click();
        const content=find('.bn-content');
        const hour=find('[data-metric="hour/per_key/provider/"]');
        const reset=hour.querySelector('[data-reset]');
        const today=find('[data-metric="today"]');
        const queue=find('[data-metric="queue"]');
        hour.focus();
        content.scrollTop=25;
        const top=content.scrollTop;
        state.queue[0].activeCount=2;
        view.paint(state,'queue');
        check(!queue.isConnected && find('[data-metric="queue"]').textContent.includes('Busy'),'Queue stale');
        check(document.activeElement===hour && reset.isConnected && today.isConnected,'Queue replaced unrelated rows');
        check(content.scrollTop===top,'Queue moved scroll');
        const busy=find('[data-metric="queue"]');
        state.standing=structuredClone(state.standing);
        state.checkedAt+=5000;
        view.paint(state,'standing');
        check(hour.isConnected && busy.isConnected && today.isConnected,'Identical poll rebuilt dashboard');
        state.standing.limits[1].remaining=4;
        view.paint(state,'standing');
        const updated=find('[data-metric="hour/per_key/provider/"]');
        check(updated.textContent.includes('96/100') && document.activeElement===updated,'Limit update lost focus');
        check(today.isConnected && busy.isConnected,'Limit update replaced unrelated rows');
        state.standing.usage.today.requests=250;
        view.paint(state,'standing');
        check(find('[data-metric="today"]').textContent.includes('250 req'),'Usage stale');
        check(updated.isConnected && busy.isConnected,'Usage update replaced unrelated rows');
        const queueSection=busy.closest('details');
        const queueTitle=queueSection.querySelector('summary');
        queueTitle.focus();
        queueTitle.click();
        state.queue[0].queueLength=3;
        view.paint(state,'queue');
        check(!queueSection.open && document.activeElement===queueTitle,'Queue update reopened section or lost focus');
        queueTitle.click();
        check(queueSection.open && find('[data-metric="queue"]').textContent.includes('Busy, 3 in queue'),'Reopened queue is stale');
        find('.bn-pin').click();
        state.open=false;
        view.paint(state);
        const hidden=find('[data-reset]');
        hidden.textContent='hidden';
        state.queue[0].queueLength=6;
        view.paint(state,'queue');
        view.paint(state,'standing');
        check(hidden.textContent==='hidden','Collapsed view touched hidden countdown');
        check(find('.bn-status').textContent==='Busy, 6 in queue','Collapsed default queue is stale');
        state.open=true;
        view.paint(state);
        check(content.textContent.includes('Busy, 6 in queue'),'Collapsed queue update missing on expansion');
        check(hidden.isConnected && hidden.textContent!=='hidden','Reopened countdown stale');
        state.open=false;
        for (const [id,name] of [
            ['iamroot/vllm8000-reasoning/GLM-Steam-320B-A18B-v2','GLM-Steam-320B-A18B-v2'],
            ['iamroot/vllm8000-reasoning/','iamroot'],
            ['/','/'],
        ]) {
            view.paint({...state,model:id});
            check(find('.bn-chip strong').textContent===name,'Compact model label for '+id);
            check(find('.bn-chip').title.includes(id),'Full model ID missing for '+id);
        }
        view.dispose();
    },sample);
    // Pool UI with deterministic snapshots. No live requests or application data.
    await page.evaluate(async()=>{
        const {createView}=await import('/src/view.js');
        const {membership}=await import('/src/pools.js');
        const ids=['Cloudy Lynx/Model A','River/Model B','Indigo Hyena/Series/Model C','Silver Fox/Model D','Aspen/Model E'];
        const state={model:'@favorites',modelsLoaded:true,open:true,checkedAt:Date.now(),
            pool:[{type:'members',routes:ids}],models:ids.map((id,i)=>({id,upstream:{id:i,name:'Server '+i},paused:i===3,offline:i===4})),
            queue:[0,1,2].map(i=>({upstreamId:i,activeCount:i,maxConcurrency:2,queueLength:i===2?3:0})),
            standing:{kind:'key',limits:ids.map((id,i)=>({name:id.split('/')[0],scope:'provider',period:'hour',kind:'per_key',
                limit:100,remaining:86-i,reset:Math.floor(Date.now()/1000)+1500}))}};
        const storage=new Map();
        const view=createView(open=>{state.open=open;view.paint(state);},()=>{},
            {getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)});
        state.members=membership(state).slice(0,2);
        view.paint(state);
        window.demo={view,state,ids,membership};
    });
    const routes=page.locator('.bn-routes');
    const members=page.locator('.bn-members');
    assert.equal(await members.locator('.bn-line').count(),2);
    assert.equal(await page.locator('.bn-scroll').count(),0);
    for (const length of [3,5]) {
        await page.evaluate(n=>{
            const {state,view,membership}=demo;
            state.members=membership(state).slice(0,n);
            view.paint(state);
        },length);
        assert(await members.evaluate(el=>el.scrollHeight>el.clientHeight && getComputedStyle(el).overflowY==='auto'));
    }
    assert.equal(await members.locator('.bn-muted').count(),2);
    assert.equal(await routes.locator('.bn-muted').count(),2);
    assert.equal(await section('Queue').locator('summary small').textContent(),'5 members');
    await section('Requests').locator('summary').click();
    await routes.waitFor({state:'hidden'});
    await chip.click();
    await chip.click();
    assert.equal(await section('Requests').evaluate(el=>el.open),false);
    await section('Requests').locator('summary').click();
    await routes.waitFor({state:'visible'});
    await selectRow('Pool availability');
    assert.equal(await status.textContent(),'2/3 available');
    for(const width of [860,320]){
        await page.setViewportSize({width,height:780});
        await page.screenshot({path:'output/playwright/pool-'+width+'.png'});
    }
    await routes.focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await routes.inputValue(),'River/Model B');
    await members.evaluate(el=>{el.scrollTop=40;});
    await page.evaluate(()=>{
        const {state,view,ids}=demo;
        state.request={model:ids[0],waiting:false};
        state.queue[0].activeCount=2;
        view.paint(state,'queue');
    });
    assert.equal(await routes.inputValue(),'River/Model B');
    assert.equal(await page.locator('.bn-grid strong').textContent(),'15/100');
    assert.equal(await status.textContent(),'Generating');
    await section('Queue').getByText('1/3 available',{exact:true}).waitFor();
    assert.equal(await chip.locator('strong').textContent(),'Model A');
    assert.equal(await members.evaluate(el=>el.scrollTop),40);
    assert(await routes.evaluate(el=>document.activeElement===el));
    await selectRow('Hour · Key · Provider');
    assert.equal(await status.textContent(),'Generating');
    await page.evaluate(()=>{demo.state.request.model=demo.ids[2];demo.view.paint(demo.state);});
    assert.equal(await routes.inputValue(),'River/Model B');
    assert.equal(await chip.locator('strong').textContent(),'Model C');
    assert.equal(await status.textContent(),'Generating');
    await chip.click();
    await chip.click();
    assert.equal(await routes.inputValue(),'Indigo Hyena/Series/Model C');
    await page.screenshot({path:'output/playwright/pool-active.png'});
    await selectRow('Pool availability');
    await page.locator('#send_textarea').click();
    assert.equal(await chip.getAttribute('aria-expanded'),'false');
    await page.evaluate(()=>{demo.state.queue[0].activeCount=0;demo.view.paint(demo.state,'queue');});
    assert.equal(await status.textContent(),'Generating');
    await page.evaluate(()=>{demo.state.request=null;demo.view.paint(demo.state);});
    assert.equal(await status.textContent(),'2/3 available');
    await page.evaluate(()=>{
        demo.state.request={waiting:true};
        demo.view.paint(demo.state);
    });
    assert.equal(await chip.locator('strong').textContent(),'@favorites');
    assert.equal(await status.textContent(),'Waiting');
    await page.evaluate(()=>{
        Object.assign(demo.state.request,{model:demo.ids[2],position:4});
        demo.view.paint(demo.state);
    });
    assert.equal(await chip.locator('strong').textContent(),'Model C');
    assert.equal(await status.textContent(),'4th in queue');
    await page.evaluate(()=>{
        const {view,state,ids,membership}=demo;
        const find=selector=>document.querySelector('#bn-status '+selector);
        const check=(ok,msg)=>{if(!ok)throw Error(msg);};
        state.open=true;
        state.request={model:ids[0],waiting:true,position:4};
        view.paint(state);
        const list=find('.bn-members');
        list.focus();
        list.scrollTop=30;
        const top=list.scrollTop;
        const rows=[...list.children];
        state.request.position=2;
        view.paint(state);
        check(find('.bn-content').textContent.includes('2nd in queue'),'rank stale');
        state.request.model=ids[1];
        state.queue[2].queueLength=7;
        state.models[3].paused=false;
        state.members=membership(state);
        view.paint(state,'models');
        check(rows.every((row,i)=>row===find('.bn-members').children[i]),'rebuilt pool rows');
        check(find('.bn-active')===rows[1] && !rows[3].classList.contains('bn-muted'),'stale styling');
        check(rows[2].textContent.includes('Busy, 7 in queue'),'stale queue count');
        check(document.activeElement===list && list.scrollTop===top,'lost focus or scroll');
        find('.bn-pin').click();
        const choice=find('.bn-members').children[2];
        choice.focus();
        state.queue[2].queueLength=8;
        view.paint(state,'queue');
        check(document.activeElement===choice && choice.textContent.includes('Busy, 8 in queue'),'lost pin choice');
        state.members.reverse();
        view.paint(state,'pool');
        check(find('.bn-members').firstChild.textContent.includes(ids[4]),'order stale');
        check(document.activeElement.dataset.metric==='pool-queue/'+ids[2],'pin focus moved after reorder');
        find('.bn-pin').click();
        state.open=false;
        view.paint(state);
        state.identityInvalid=true;
        state.standing=state.members=state.pool=state.request=null;
        state.error='Key rejected';
        view.paint(state,'standing');
        check(!find('.bn-members') && !find('.bn-grid') && !find('option'),'old account retained');
        view.paint(null);
        check(!find('.bn-line') && !find('[data-reset]') && !find('.bn-chip').title,'data left after disconnect');
        view.dispose();
    });
    await page.evaluate(async()=>{
        const {createView}=await import('/src/view.js');
        const {setInterval,clearInterval}=window;
        const clock=Date.now;
        let now=1800000000000, hidden=false, serial=0;
        const timers=new Map();
        const check=(ok,msg)=>{if(!ok)throw Error(msg);};
        Object.defineProperty(document,'hidden',{get:()=>hidden,configurable:true});
        Date.now=()=>now;
        window.setInterval=(fn,ms)=>{check(ms===1000,'ticker frequency');timers.set(++serial,fn);return serial;};
        window.clearInterval=id=>timers.delete(id);
        const show=value=>{hidden=!value;document.dispatchEvent(new Event('visibilitychange'));};
        const state={model:'A/model',open:false,models:[],queue:[],standing:{kind:'key',limits:[],
            daily_cap:{used:1,limit:100,resets_at:new Date(now+30000).toISOString()}}};
        const view=createView(()=>{},()=>{},{getItem:()=>JSON.stringify({id:'cap/reset',label:'Reset'})});
        try {
            view.paint(state);
            for(let cycle=1;cycle<=5;cycle++){
                show(false);
                view.paint(state,'standing');
                check(timers.size===0,'hidden ticker running');
                now+=4000;
                show(true);
                show(true);
                check(timers.size===1,'wrong number of visible timers');
                check(document.querySelector('.bn-status').textContent==='Reset · '+(30-cycle*4)+'s','stale on return');
            }
            view.dispose();
            show(false);
            show(true);
            check(timers.size===0,'ticker returned after disposal');
        } finally {
            delete document.hidden;
            Date.now=clock;
            window.setInterval=setInterval;
            window.clearInterval=clearInterval;
        }
    });
    assert.deepEqual(errors,[]);
    console.log('Chrome passed desktop/mobile, background handoffs, queues, pins, drafts, secret changes, pools, scrolling, overrides, rerouting, collapse, recovery, row reuse, cleanup and hidden timers.');
} finally { await browser.close(); }
