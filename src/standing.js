import { isPool, qualified } from './connection.js';

export const periods = ['minute', 'hour', 'day'];
const fmt = new Intl.NumberFormat();
export const number = value => Number.isFinite(value) ? fmt.format(value) : '—';

const ordinal = new Intl.PluralRules('en', { type:'ordinal' });
export function queuePosition(position) {
    if (!Number.isSafeInteger(position) || position < 1) return '';
    const suffix = { one:'st', two:'nd', few:'rd', other:'th' }[ordinal.select(position)];
    return number(position) + suffix + ' in queue';
}

export function windowText(limit, scope = '') {
    const period = {minute:'Min', hour:'Hour', day:'Day'}[limit.period];
    const kind = limit.kind === 'shared' ? 'Shared' : limit.kind === 'keyless' ? 'IP' : '';
    const usage = number(limit.used) + '/' + number(limit.limit) + ' used';
    return [kind, scope, period, usage].filter(Boolean).join(' · ');
}

export function remainingTime(date, now = Date.now()) {
    const seconds = Math.ceil((date - now) / 1000);
    if (!Number.isFinite(seconds)) return '';
    if (seconds <= 0) return 'Checking reset';
    if (seconds < 60) return seconds + 's';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + 'm' + (seconds % 60 ? ' ' + seconds % 60 + 's' : '');
    return Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '');
}

export function canonical(row) {
    if (!row.alias_of) return row.id;
    return qualified(row.alias_of) ? row.alias_of : row.id.split('/')[0] + '/' + row.alias_of;
}

function atCapacity(load) {
    return Number.isFinite(load?.maxConcurrency) && Number.isFinite(load.activeCount)
        && load.activeCount >= load.maxConcurrency;
}

export function providerQueue(queue, model) {
    if (!queue) return;
    // A model can run out of slots even when its server has spare capacity.
    const name = canonical(model).split('/').slice(1).join('/');
    const local = queue.models?.find(m => m.model === name);
    const full = queue.full || atCapacity(queue) || atCapacity(local);
    if (queue.maxConcurrency == null && local?.maxConcurrency != null) {
        return { ...queue, full, activeCount:local.activeCount, maxConcurrency:local.maxConcurrency };
    }
    return { ...queue, full };
}

function listedLimits(models, kind, period, rows) {
    const entries = [];
    for (const model of models) {
        const limits = kind === 'key' ? model.rate_limits : model.anonymous?.rate_limits;
        for (const [type, rates] of [[kind === 'key' ? 'per_key' : 'keyless', limits], ['shared', model.shared_rate_limits]]) {
            const limit = rates?.['per_' + period];
            if (!Number.isFinite(limit)) continue;
            if (rows.some(x => x.kind === type && x.limit === limit && x.scope !== 'all'
                && (x.scope !== 'upstream' || x.name === model.upstream.name))) continue;
            const name = models.length > 1 ? model.upstream.name : '';
            if (!entries.some(x => x.name === name && x.limit === limit && x.kind === type)) {
                entries.push({ period, limit, name, kind: type, published: true });
            }
        }
    }
    return entries;
}

export function summarize(model, standing, catalog = [], queues = []) {
    const provider = qualified(model) ? model.split('/')[0] : '';
    const pool = isPool(model);
    const direct = catalog.filter(m => m.id === model);
    const names = new Set([model, ...direct.map(canonical)]);
    const matches = catalog.filter(m => names.has(canonical(m)) || names.has(m.id));
    for (const m of matches) names.add(m.id);
    const servers = [...new Map(matches.map(m => [m.upstream.id, m])).values()];
    const serverNames = new Set(servers.map(m => m.upstream.name));
    const load = servers.map(m => ({
        name: m.upstream.name, queue: providerQueue(queues.find(q => q.upstreamId === m.upstream.id), m),
    }));
    const actions = standing?.provider_actions?.filter(a => a.provider === provider && (!a.model || names.has(a.model))) || [];
    const applied = (standing?.limits || []).filter(r => {
        if (!periods.includes(r.period)) return false;
        if (r.kind !== 'shared' && r.kind !== (standing.kind === 'key' ? 'per_key' : 'keyless')) return false;
        switch (r.scope) {
            case 'all': return true;
            case 'model': return !pool && names.has(r.name);
            case 'provider': return !!provider && r.name === provider;
            case 'upstream': return serverNames.has(r.name);
            default: return false;
        }
    });
    const windows = periods.map(period => {
        const rows = applied.filter(x => x.period === period).map(x => {
            const known = Number.isFinite(x.limit) && Number.isFinite(x.remaining) && x.remaining <= x.limit;
            return { ...x, used: known ? x.limit - x.remaining : null,
                remaining: known ? x.remaining : null, resetAt: x.reset ? x.reset * 1000 : undefined,
                fraction: known && x.limit > 0 ? x.remaining / x.limit : undefined };
        });
        if (standing) rows.push(...listedLimits(servers, standing.kind, period, rows));
        return { period, rows };
    });
    const candidates = windows.flatMap(w => w.rows).filter(r => Number.isFinite(r.fraction)
        && !(r.scope === 'upstream' && servers.length > 1));
    candidates.sort((a,b) => a.fraction - b.fraction || (a.resetAt || Infinity) - (b.resetAt || Infinity));
    return {
        provider, pool, windows, actions, load, tightest: candidates[0],
        needsKey: model.startsWith('@') || (servers.length > 0 && servers.every(m => !(m.keyless ?? m.anonymous))),
    };
}

export function badge(state, summary, now = Date.now()) {
    const { standing, request, problem, error, stale } = state;
    const name = summary.provider || state.model || 'BeaverNet';
    const r = summary.tightest;
    const cap = standing?.daily_cap;
    const rank = queuePosition(request?.position);
    const progress = rank || (request?.waiting && request.stream !== false ? request.processing ? 'Processing' : 'Waiting' : '');
    const note = (text, tone, include = true) => ({ name, tone, text: [include && progress, text].filter(Boolean).join(' · ') });
    if (problem) return note(problem, 'muted', false);
    if (error) return note(stale ? 'Stale · ' + error : error, stale ? 'warn' : 'error');
    if (standing?.kind === 'keyless' && summary.needsKey) return note('Missing API key', 'error');
    if (summary.actions.some(a => a.actions.includes('block'))) return note('Provider restriction', 'error');
    if (cap?.reached) return note('Token cap · ' + (remainingTime(Date.parse(cap.resets_at), now) || 'Reached'), 'error');
    if (r?.remaining === 0) {
        const reset = remainingTime(r.resetAt, now);
        return note((r.kind === 'shared' ? 'Shared ' : '') + r.period + ' limit' + (reset ? ' · ' + reset : ''), 'error');
    }
    if (progress) return note('', r?.fraction <= 0.1 ? 'warn' : 'queue');
    if (r?.fraction <= 0.1) return note(windowText(r), 'warn');
    if (!standing) return note('Checking…', 'muted');
    return note('', 'good');
}
