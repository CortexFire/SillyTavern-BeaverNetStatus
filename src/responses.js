export class StatusError extends Error {}

const list = value => Array.isArray(value) ? value.filter(x => x && typeof x === 'object') : [];
const str = value => typeof value === 'string' ? value.slice(0, 512) : '';
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const features = ['vision', 'tools', 'text_completions'];

// Pool notes and scoring options are private and irrelevant to the dashboard.
// Keep only the filters that determine membership independent of a prompt.
/**
 * @param {object} payload
 * @returns {object[]} Membership rules only
 */
export function poolRules(payload) {
    const pool = payload?.data ?? payload?.pool ?? payload;
    const simple = pool?.simple;
    let steps = pool?.steps;
    if (!steps?.length && Array.isArray(simple?.members)) {
        steps = [{ type: 'members', routes: simple.members }, { ...simple, type: 'needs' },
            { type: 'avoid_data_use', logged: simple.avoid_logged, filtered: simple.avoid_filtered }];
    }
    if (!Array.isArray(steps)) throw new StatusError('invalid');
    const rules = [];
    for (const step of steps) {
        if (!step || typeof step.type !== 'string') throw new StatusError('invalid');
        const { type } = step;
        if (type === 'members' || type === 'exclude') {
            if (!Array.isArray(step.routes) || !step.routes.every(id =>
                typeof id === 'string' && id.length <= 512 && /^[^/\x00-\x1f]+\/[^\x00-\x1f]+$/.test(id))) {
                throw new StatusError('invalid');
            }
            rules.push({ type, routes: step.routes });
        } else if (type === 'needs') {
            rules.push({ type, features: features.filter(f => step[f] === true), context: count(step.min_context) });
        } else if (type === 'avoid_data_use') {
            rules.push({ type, filtered: step.filtered === true, logged: step.logged === true });
        }
    }
    return rules;
}
const rates = r => r && typeof r === 'object' ? {
    per_minute: count(r.per_minute), per_hour: count(r.per_hour), per_day: count(r.per_day),
} : null;
const totals = v => v ? {
    requests: count(v.requests), input_tokens: count(v.input_tokens), output_tokens: count(v.output_tokens),
} : null;

/**
 * @param {'models'|'queue'} type
 * @param {object} payload
 * @returns {object[]} Public capacity or model details
 */
export function publicData(type, payload) {
    if (!Array.isArray(payload?.data)) throw new StatusError('invalid');
    const rows = list(payload.data);
    if (type === 'models') return rows.filter(m => m.id && m.upstream?.id).map(m => ({
        id: str(m.id), alias_of: str(m.alias_of),
        upstream: { id: str(m.upstream.id), name: str(m.upstream.name) },
        paused: m.sharing?.shared_now === false,
        offline: m.online === false,
        automatic: !m.pools_opt_out?.includes?.('beaverlite'),
        keyless: m.allow_anonymous ?? !!m.anonymous,
        context: count(m.limits?.context_length),
        unsupported: features.filter(f => m.capabilities?.[f] === 'no'),
        filtered: m.data_use?.filtered === true, logged: m.data_use?.logged === true,
        rate_limits: rates(m.rate_limits), shared_rate_limits: rates(m.shared_rate_limits),
        anonymous: m.anonymous ? { rate_limits: rates(m.anonymous.rate_limits) } : null,
    }));
    return rows.filter(q => q.upstreamId).map(q => ({
        upstreamId: str(q.upstreamId), name: str(q.name), queueLength: count(q.queueLength),
        activeCount: count(q.activeCount), maxConcurrency: count(q.maxConcurrency), full: q.full === true,
        models: list(q.models).map(m => ({
            model: str(m.model), activeCount: count(m.activeCount), maxConcurrency: count(m.maxConcurrency),
        })),
    }));
}

/**
 * @param {object} data
 * @param {boolean} viaServer True for both saved keys and IP placeholders
 * @returns {object} Limits for the reported identity
 */
export function standing(data, viaServer) {
    const kind = data?.who?.kind;
    if (kind !== 'keyless' && !(viaServer && kind === 'key')) throw new StatusError('identity');
    if (!Array.isArray(data.limits)) throw new StatusError('invalid');
    const cap = data.daily_cap;
    return {
        kind, viaServer,
        limits: list(data.limits).map(r => ({
            kind: str(r.kind), scope: str(r.scope), name: str(r.name), period: str(r.period),
            limit: count(r.limit), remaining: count(r.remaining), reset: count(r.reset),
        })),
        usage: { today: totals(data.usage?.today), month: totals(data.usage?.month) },
        line: { waiting: count(data.line?.waiting), running: count(data.line?.running) },
        daily_cap: kind === 'key' && cap ? {
            used: count(cap.used), limit: count(cap.limit), reached: !!cap.reached, resets_at: str(cap.resets_at),
        } : null,
        provider_actions: list(data.provider_actions).map(a => ({
            provider: str(a.provider), model: str(a.model), until: str(a.until), limits: rates(a.limits),
            actions: ['block', 'deprioritize', 'slow_down'].filter(x => Array.isArray(a.actions) && a.actions.includes(x)),
        })),
    };
}
