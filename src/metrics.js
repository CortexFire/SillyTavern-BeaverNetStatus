import { number, remainingTime, queuePosition, windowText } from './standing.js';

export const clockTime = new Intl.DateTimeFormat(undefined, {
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
});

const title = s => s[0].toUpperCase() + s.slice(1);
const pair = (n, cap) => number(n) + '/' + number(cap);
const short = new Intl.NumberFormat('en', { notation:'compact', maximumSignificantDigits:3, roundingMode:'trunc' });
const tokens = n => Number.isFinite(n) && n >= 10000 ? short.format(n) : number(n);
const pref = 'beavernet-status.compactMetric';

function queueText(waiting, running, capacity) {
    if (waiting === 0 && running === 0) return 'Ready';
    const line = waiting > 0 ? number(waiting) + ' waiting' : '';
    const busy = running > 0 ? number(running) + (capacity > 0 ? ' of ' + number(capacity) + ' in use' : ' running') : '';
    return [line,busy].filter(Boolean).join(' · ') || null;
}

export function queueStatus(queue) {
    if (queue?.full) return queue.queueLength > 0 ? 'Busy, ' + number(queue.queueLength) + ' in queue' : 'Busy';
    return queue && queueText(queue.queueLength,queue.activeCount,queue.maxConcurrency);
}

export function readPin(storage, pool = false) {
    try {
        const pin = JSON.parse((pool && storage?.getItem(pref + '.pool')) || storage?.getItem(pref) || 'null');
        if (typeof pin?.id === 'string' && typeof pin.label === 'string' && !['own', 'request'].includes(pin.id)) return pin;
    } catch { /* An unavailable preference should not prevent activation. */ }
    return null;
}

export function savePin(storage, pin, pool = false) {
    storage?.setItem(pool ? pref + '.pool' : pref, JSON.stringify({ id:pin.id, label:pin.label }));
}


// One selection per dashboard row. A key describes the scope, never a balance
// or a row index, so changes in server response order cannot change the pin.
export function dashboard(state, summary, t = String.raw) {
    const { standing, request, lastModel } = state;
    const byId = new Map();
    function row(id, label, value, compact = label + ' · ' + value, available = true) {
        const item = { id, label, value, compact, available };
        byId.set(id, item);
        return item;
    }
    const windows = summary.windows.map(({period,rows}) => {
        const name = title(period);
        const entries = rows.map(limit => {
            const place = { all:'Network', provider:'Provider', upstream:'Server', model:'Model' }[limit.scope] || 'Published';
            const server = (limit.scope === 'upstream' || limit.published) && limit.name;
            const who = limit.kind === 'shared' ? 'Shared' : limit.kind === 'per_key' ? 'Key' : 'IP';
            const scope = [who, place, server].filter(Boolean).join(' · ');
            const key = [period, limit.kind, limit.scope || 'published', server || ''].join('/');
            const label = name + ' · ' + scope;
            const value = pair(limit.used,limit.limit);
            const identity = server || (rows.filter(r => r.kind === limit.kind).length > 1 ? place : '');
            const detail = [who, limit.scope === 'provider' && !identity ? '' : server || place].filter(Boolean).join(' · ');
            return { ...row(key, label, value, windowText(limit,identity), Number.isFinite(limit.used)), scope:detail, limit };
        });
        // A published cap disappears once a matching balance is reported.
        // Keep its pin only when the new balance is unambiguous.
        for (const entry of entries) {
            const { kind, scope, name:server, published } = entry.limit;
            if (published || scope === 'all') continue;
            const suffix = summary.load.length > 1 && scope === 'upstream' ? server : '';
            const alias = [period,kind,'published',suffix].join('/');
            const matches = entries.filter(e => e.limit.kind === kind && e.limit.scope !== 'all'
                && (!suffix || e.limit.name === suffix));
            if (matches.length === 1 && !byId.has(alias)) byId.set(alias,entry);
        }
        return { name, entries };
    });

    const rank = queuePosition(request?.position);
    const phase = !request ? null : request.background && !request.stream ? t`In progress`
        : rank || (!request.waiting ? t`Generating` : request.processing ? t`Processing` : t`Waiting`);
    const current = phase && { label:request.background ? t`Background` : 'This request', value:phase };
    const backgroundStatus = request?.background ? t`Background · ${phase}` : null;
    const queueBadge = (text, waiting) => {
        if (request && text === 'Ready') return phase;
        return waiting > 0 ? number(waiting) + ' waiting' : text;
    };
    const servers = summary.load.map(({name,queue}) => {
        const multi = summary.load.length > 1;
        const key = multi ? 'queue/' + name : 'queue';
        const counts = queueStatus(queue);
        const text = counts ?? '—';
        const label = multi ? 'Provider queue · ' + name : 'Provider queue';
        const compact = multi ? name + ' · ' + text : queue?.full ? text : queueBadge(text,queue?.queueLength);
        const item = row(key, label, text, compact, counts != null);
        item.shortLabel = name;
        item.pickLabel = name ? 'Provider queue · ' + name : label;
        item.queueLength = queue?.queueLength;
        return item;
    });
    if (servers.length > 1) byId.set('queue', servers.find(server => server.available) ?? servers[0]);
    const queueNote = summary.pool ? 'Server chosen on send' : 'Queue unavailable';
    const last = lastModel && row('last','Last reply',lastModel,'Last · ' + lastModel);
    const cap = standing?.daily_cap;
    const amount = cap && tokens(cap.used) + '/' + tokens(cap.limit);
    const prompt = cap && { ...row('cap','Daily prompt tokens',amount,'Tokens · '+amount,Number.isFinite(cap.used) && Number.isFinite(cap.limit)),
        title:pair(cap.used,cap.limit) + ' prompt tokens' };
    const resetAt = Date.parse(cap?.resets_at);
    const capReset = Number.isFinite(resetAt) && { ...row('cap/reset','Prompt cap reset',resetAt), shortLabel:'Resets in' };
    const usage = [];
    for (const [key,period] of [['today','Today'],['month','This month']]) {
        const totals = standing?.usage?.[key];
        if (!totals) continue;
        const requests = number(totals.requests) + ' req';
        const counts = tokens(totals.input_tokens) + ' in · ' + tokens(totals.output_tokens) + ' out';
        usage.push({ ...row(key,period,requests,undefined,Number.isFinite(totals.requests)), tokens:counts,
            title:number(totals.input_tokens) + ' input tokens · ' + number(totals.output_tokens) + ' output tokens' });
    }
    const actions = summary.actions.map(a => {
        const text = a.actions.map(x => ({ block:'Blocked', deprioritize:'Lower priority', slow_down:'Reduced limits' })[x]).join(', ');
        const end = Date.parse(a.until);
        const id = 'action/'+(a.model ? 'model' : 'provider')+'/'+a.actions.join('/');
        const until = Number.isFinite(end) ? new Date(end) : null;
        const value = until ? text + ' until ' + until.toLocaleString(undefined, {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : text;
        return row(id, 'Restriction', value, text);
    });
    const fallback = request ? rank || 'Generating' : '';
    return { byId, windows, current, rank, backgroundStatus, fallback, servers, queueNote, last, prompt, capReset, usage, actions };
}

export function compactText(pin, metrics, now, { t = String.raw, requestStatus } = {}) {
    if (metrics.backgroundStatus) return metrics.backgroundStatus;
    // Stream positions arrive independently, even before the queue is loaded.
    if (metrics.rank && pin.id === 'queue') return metrics.rank;
    const item = metrics.byId.get(pin.id);
    const queuePin = pin.id === 'queue' || pin.id.startsWith('queue/');
    if (queuePin && metrics.current?.value === t`Generating`) {
        const waiting = item?.queueLength;
        return waiting > 0 ? t`Generating, ${number(waiting)} in queue` : t`Generating`;
    }
    if (requestStatus) return requestStatus;
    if (!item?.available && metrics.fallback) return metrics.fallback;
    if (!item && pin.id === 'queue') return metrics.queueNote;
    if (!item) return pin.label + ' · —';
    if (item.id === 'cap/reset') return 'Reset · ' + remainingTime(item.value,now);
    return item.compact;
}
