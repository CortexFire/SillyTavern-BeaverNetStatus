import { isPool, qualified } from './connection.js';
import { describeError } from './status-client.js';
import { membership } from './pools.js';

const minInterval = 1250;
export const intervalFor = s => s.request?.waiting ? minInterval : s.open ? 5000 : 10000;
const resources = ['standing', 'queue', 'models'];
const slow = kind => kind === 'models' || kind === 'pool';
const invalidatesIdentity = new Set(['missing', 'identity', 'rejected', 'key_required', 'forbidden']);

// One deadline per resource, one wake-up timer. A slow queue lookup cannot
// delay the next standing check. Stream events do not wait for either.
export function createMonitor({ load, paint, clock = globalThis, now = Date.now }) {
    let state = null, slots = {}, timer, kinds = resources;
    // Set iteration preserves dispatch order even when jobs finish out of order.
    const backgrounds = new Set();
    // Keep the per-resource floor even on refresh, retries and reconnects.
    const earliest = {};
    const deadline = k => Math.max(slots[k].next, slots[k].blocked, earliest[k] ?? 0);
    let hidden = false;
    // The native key manager disconnects chat on rotation and deletion.
    // Keep the open dashboard usable without initiating a chat connection.
    const visible = () => state && !state.problem && (!state.disconnected || state.open)
        && (!hidden || state.request?.waiting);
    const delay = kind => slow(kind) ? 60000 : intervalFor(state);
    function cancel() {
        clock.clearTimeout(timer);
        for (const s of Object.values(slots)) s.controller?.abort();
        slots = {};
    }
    const eligible = k => !slots[k].controller && (k !== 'pool' || state.standing?.kind === 'key');
    function schedule() {
        clock.clearTimeout(timer);
        if (!visible()) return;
        const deadlines = kinds.filter(eligible).map(deadline);
        if (deadlines.length) timer = clock.setTimeout(tick, Math.max(0, Math.min(...deadlines) - now()));
    }
    function tick() {
        if (!visible()) return;
        for (const kind of kinds) {
            const s = slots[kind];
            if (eligible(kind) && deadline(kind) <= now()) void check(kind, s);
        }
        schedule();
    }
    async function check(kind, slot) {
        const controller = new AbortController();
        slot.controller = controller;
        slot.started = now();
        earliest[kind] = slot.started + minInterval;
        slot.next = slot.started + delay(kind);
        const timeout = clock.setTimeout(() => controller.abort(), 12000);
        let result;
        try {
            result = await load(kind, controller.signal, state.model);
        } catch {
            result = { error: 'offline' };
        } finally {
            clock.clearTimeout(timeout);
        }
        if (slots[kind] !== slot) return;
        slot.controller = null;
        const primary = kind === 'standing';
        const poolMode = isPool(state.model);
        const oldKind = state.standing?.kind;
        if (result?.error || (primary ? !result?.data?.kind : !Array.isArray(result?.data))) {
            const code = result?.error || 'invalid';
            const invalid = invalidatesIdentity.has(code);
            const seconds = result?.retry || (invalid ? 10 : Math.min(60, 2 ** ++slot.failures));
            slot.blocked = now() + seconds * 1000;
            if (result?.retry || code === 'limited') earliest[kind] = Math.max(earliest[kind], slot.blocked);
            slot.next = slot.blocked;
            if (primary) {
                if (invalid) {
                    state.identityInvalid = true;
                    state.standing = null;
                    state.checkedAt = null;
                    state.lastModel = null;
                    state.members = null;
                    state.pool = null;
                    if (slots.pool) resetPool();
                }
                state.stale = !!state.standing;
                state.errorCode = code;
                state.error = describeError(code);
            } else {
                // A failed read cannot establish that members went offline.
                if (kind === 'pool' && (invalid || code === 'pool_missing' || code === 'invalid')) {
                    state.pool = null;
                    state.members = null;
                } else if (!poolMode || kind === 'queue') state[kind] = [];
                if (kind === 'pool') state.poolErrorCode = code;
                state[kind + 'Error'] = describeError(code);
            }
        } else {
            slot.failures = 0;
            slot.blocked = 0;
            if (primary) {
                if (slots.pool && result.data.kind !== oldKind) {
                    resetPool();
                }
                state.errorCode = '';
                state.identityInvalid = false;
                state.stale = false;
                state.error = '';
                state.checkedAt = result.checkedAt || now();
                state.standing = result.data;
            } else {
                state[kind] = result.data;
                state[kind + 'Error'] = false;
                if (kind === 'models') state.modelsLoaded = true;
                if (kind === 'pool') state.poolErrorCode = '';
            }
            if (poolMode && (slow(kind) || primary && oldKind !== state.standing.kind)) {
                state.members = membership(state);
            }
        }
        schedule();
        paint(state, kind);
    }
    function reschedule(immediate = false, models = false) {
        if (!state) return;
        for (const kind of kinds) {
            if ((slow(kind) && !models) || (kind === 'pool' && state.identityInvalid)) continue;
            const s = slots[kind];
            s.next = immediate ? now() : s.started + delay(kind);
        }
        schedule();
        paint(state);
    }
    function resetSlot(kind) {
        slots[kind]?.controller?.abort();
        slots[kind] = { next: 0, started: -Infinity, blocked: 0, failures: 0 };
    }
    function resetPool() {
        resetSlot('pool');
        state.pool = state.members = null;
        state.poolError = state.poolErrorCode = '';
    }
    function credentialsChanged() {
        if (!state) return;
        // Keep the observed generation and public load while invalidating private results.
        resetSlot('standing');
        state = { ...state, standing: null, checkedAt: null, lastModel: null, members: null,
            identityInvalid: false, stale: false, error: '', errorCode: '' };
        if (slots.pool) resetPool();
        schedule();
        paint(state);
    }
    function connect(conn, force = false) {
        if (!force && state?.model === conn?.model && state?.problem === conn?.problem
            && state?.disconnected === conn?.disconnected) return false;
        const open = !!state?.open;
        cancel();
        backgrounds.clear();
        kinds = conn?.model?.startsWith('@') ? [...resources, 'pool'] : resources;
        state = conn ? {
            ...conn, open, standing: null, models: [], queue: [], request: null,
            members: null, pool: null, modelsLoaded: false,
            checkedAt: null, stale: false, error: '', lastModel: null,
        } : null;
        if (state) {
            for (const k of kinds) resetSlot(k);
            schedule();
        }
        paint(state);
        return true;
    }
    function clearRequests() {
        backgrounds.clear();
        if (!state?.request) return;
        state.request = null;
        reschedule(true);
    }
    function begin({ background = false, stream = true } = {}) {
        if (!state || state.problem || state.disconnected) return null;
        const req = { background, stream, waiting: true, position: null, processing: false, model: null, confirmed: false };
        if (background) {
            backgrounds.add(req);
            if (state.request) {
                if (!state.request.background && !state.request.overlap) {
                    state.request.overlap = true;
                    paint(state);
                }
                return req;
            }
        } else {
            req.overlap = backgrounds.size > 0;
        }
        state.request = req;
        reschedule(true);
        return req;
    }
    function metadata(req, e) {
        if (!req || (req !== state?.request && !backgrounds.has(req))) return;
        if (e.type === 'end') {
            backgrounds.delete(req);
            if (req !== state.request) return;
            if (!req.background && req.confirmed && isPool(state.model)) state.lastModel = req.model;
            state.request = backgrounds.values().next().value ?? null;
            reschedule(true);
            return;
        }
        if (e.type === 'unavailable') {
            if (!req.position && !req.processing) return;
            req.position = null;
            req.processing = false;
            if (req === state.request) paint(state);
            return;
        }
        const live = e.type === 'queue' || e.type === 'processing';
        if (live && !req.waiting) return;
        const named = qualified(e.model);
        const changed = named && e.model !== req.model;
        const firstOutput = e.type === 'output' && req.waiting;
        if (changed) {
            req.model = e.model;
            req.position = null;
            req.confirmed = false;
        }
        if (live) {
            const processing = e.type === 'processing';
            const position = e.position || null;
            if (!changed && req.processing === processing && req.position === position) return;
            req.processing = processing;
            req.position = position;
        } else {
            // A late model can confirm a pool answer even after the first token.
            if (named) req.confirmed = true;
            if (!changed && !firstOutput) return;
            if (firstOutput) {
                req.waiting = false;
                req.position = null;
                req.processing = false;
            }
        }
        if (req !== state.request) return;
        const needModels = changed && !state.models.some(m => m.id === req.model);
        if (needModels) slots.models.next = now();
        if (firstOutput) return reschedule();
        if (needModels) schedule();
        paint(state);
    }
    return {
        connect, begin, metadata, clearRequests, credentialsChanged,
        get state() { return state; },
        toggle(open) {
            if (!state) return;
            state.open = open;
            reschedule(open);
        },
        visibility(value) {
            hidden = value;
            if (!hidden) reschedule(true);
            else schedule();
        },
        refresh() { reschedule(true, true); },
        dispose() { connect(null, true); },
    };
}
