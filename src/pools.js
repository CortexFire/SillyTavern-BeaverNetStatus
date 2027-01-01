import { canonical, providerQueue, summarize } from './standing.js';
import { dashboard, queueStatus } from './metrics.js';

function matches(id, route) {
    return route.endsWith('/*') ? id.startsWith(route.slice(0,-1)) : id === route;
}

function allowed(model, rules, personal, keyless) {
    if (!personal) return model.automatic !== false && (!keyless || model.keyless || !model.upstream);
    return rules.every(rule => {
        switch (rule.type) {
            case 'members': return rule.routes.some(route => matches(model.id,route));
            case 'exclude': return !rule.routes.some(route => matches(model.id,route));
            case 'needs': return !(model.context != null && model.context < rule.context)
                && !rule.features.some(f => model.unsupported?.includes(f));
            case 'avoid_data_use': return !(rule.filtered && model.filtered || rule.logged && model.logged);
        }
        return true;
    });
}

// The catalog drops unloaded models. Remember their names within this connection
// only. Apply changes to the pool rules even when an old member is missing.
export function membership(state) {
    const personal = state.model.startsWith('@');
    if (!state.modelsLoaded || (personal ? !state.pool : !state.standing)) return null;
    const rules = state.pool ?? [];
    const order = rules.find(step => step.type === 'members')?.routes;
    const known = new Map();
    const aliases = new Set();
    for (const model of state.models) {
        if (model.alias_of) {
            aliases.add(model.id);
            continue;
        }
        if (!known.has(model.id)) known.set(model.id, []);
        known.get(model.id).push(model);
    }
    const candidates = new Set([...known.keys(), ...(state.members ?? []).map(m => m.id)]);
    for (const id of order ?? []) if (!id.endsWith('/*')) candidates.add(id);
    const result = [];
    for (const id of candidates) {
        if (aliases.has(id)) continue;
        const records = known.get(id) ?? [{id}];
        const eligible = records.filter(m => allowed(m, rules, personal, state.standing?.kind === 'keyless'));
        if (!eligible.length) continue;
        const online = eligible.filter(m => m.upstream && !m.paused && !m.offline);
        const status = online.length ? '' : eligible.some(m => m.paused) ? 'Paused'
            : eligible.some(m => m.offline) ? 'Offline' : 'Unavailable';
        result.push({ id, online, status, order:order?.findIndex(r => matches(id,r)) ?? 0 });
    }
    return result.sort((a,b) => a.order - b.order || a.id.localeCompare(b.id));
}

// No limit windows are constructed here. A shared server can be listed under
// several models, but a provider/model pair contributes at most one choice.
export function poolQueue(members, queues) {
    const servers = new Map(queues.map(q => [q.upstreamId,q]));
    let online = 0, free = 0, unknown = false;
    const rows = members.map(({id,online:models,status}) => {
        if (status) return { id, value:status, muted:true };
        online++;
        let room = false, missing = false;
        const values = models.map(model => {
            const queue = providerQueue(servers.get(model.upstream.id),model);
            const text = queueStatus(queue);
            if (!text) missing = true;
            else if (!queue.full) room = true;
            const prefix = models.length > 1 ? model.upstream.name + ' · ' : '';
            return prefix + (text || '—');
        });
        if (room) free++;
        else if (missing) unknown = true;
        return { id, value:values.join(' / '), available:room || !missing };
    });
    const value = !online ? 'None online' : (unknown ? '—' : free) + '/' + online + ' available';
    return { rows, value, available:!unknown };
}

export function poolSelection(state, manual) {
    const members = state.members ?? [];
    const present = id => id && members.some(m => m.id === id);
    const active = state.request?.model;
    const resolve = id => {
        const row = id && state.models.find(m => m.id === id && m.alias_of);
        return row ? canonical(row) : id;
    };
    const last = resolve(state.lastModel);
    const target = resolve(active) || (present(last) && last) || members[0]?.id;
    return { target, selected:present(manual) ? manual : target };
}

export function poolDisplay(state, manual, pin, t) {
    const { target, selected } = poolSelection(state,manual);
    const members = state.members ?? [];
    const warning = state.poolError || state.modelsError;
    const pending = !state.members;
    const note = pending ? warning || state.error || 'Checking pool…'
        : warning ? 'Stale · ' + warning : state.queueError ? 'Queue unavailable' : '';
    const pinnedRoute = pin.id.startsWith('pool-queue/') ? pin.id.slice(11) : null;
    const idle = pinnedRoute && members.some(r => r.id === pinnedRoute) ? pinnedRoute : target;
    // The last reply is useful while idle but must never identify a new request.
    const active = state.request ? (state.request.model ? target : null) : idle;
    const details = id => summarize(id || state.model,state.standing,state.models,state.queue);
    const summary = details(active);
    const compact = dashboard(state,summary,t);
    const panel = state.open && selected !== active ? dashboard(state,details(selected),t) : compact;
    // A member pin needs only its own summary and membership status. The
    // aggregate pin still needs every server even when the panel is closed.
    let availability = null;
    const rows = [];
    if (state.open || pin.id === 'pool-availability') {
        const snapshot = poolQueue(members,state.queue);
        availability = { id:'pool-availability', label:'Pool availability',
            value:pending ? '—' : snapshot.value, compact:pending ? note : snapshot.value,
            available:!pending && snapshot.available };
        compact.byId.set(availability.id,availability);
        if (panel !== compact) panel.byId.set(availability.id,availability);
        for (const row of state.open ? snapshot.rows : []) {
            const item = { id:'pool-queue/' + row.id, label:'Provider queue · ' + row.id,
                shortLabel:row.id, value:row.value, muted:row.muted, available:!!row.available };
            panel.byId.set(item.id,item);
            rows.push(item);
        }
    }
    const queue = compact.byId.get('queue');
    const status = !state.request && members.find(row => row.id === active)?.status;
    if (status) {
        compact.byId.set('queue',{id:'queue',label:'Provider queue',compact:status,available:false});
    } else if (!queue) compact.queueNote = note || (pending ? 'Checking pool…' : 'Queue unavailable');
    return {
        selected, target:active, availability, rows, note, summary, compact, panel,
        compactPin: pinnedRoute ? {id:'queue',label:'Provider queue'} : pin,
    };
}
