import { hasOverride, isBeaverNet } from './connection.js';
import { readMetadata } from './stream-info.js';

export function matchRequest(input, init, expected, origin) {
    if (!expected || init?.method !== 'POST' || typeof init.body !== 'string') return false;
    const url = new URL(typeof input === 'string' ? input : input?.url, origin);
    if (url.origin !== origin || url.pathname !== '/api/backends/chat-completions/generate') return false;
    if (expected.stream && (!expected.signal || init.signal !== expected.signal)) return false;
    const data = JSON.parse(init.body);
    return data.chat_completion_source === 'custom' && isBeaverNet(data.custom_url)
        && !hasOverride(data) && data.type === expected.type && data.model === expected.model
        && !!data.stream === expected.stream;
}

// Only a foreground send can arm this hook. Return the *same* promise and
// response, with no await between the original fetch and SillyTavern.
export function observeRequests(host = window) {
    let pending, disposeCopy, active = true;
    const original = host.fetch;
    function wrapper(input, init) {
        const result = original.apply(this, arguments);
        if (!active || !pending) return result;
        try {
            if (!matchRequest(input, init, pending, host.location.origin)) return result;
            const job = pending;
            pending = null;
            // Keep only the signal in the cleanup closure, not the serialized chat.
            const signal = init.signal;
            const local = new AbortController();
            const abort = () => { local.abort(); job.emit({ type: 'end' }); };
            const release = () => {
                signal?.removeEventListener('abort', abort);
                if (disposeCopy === cancel) disposeCopy = undefined;
            };
            const cancel = () => { release(); local.abort(); };
            disposeCopy = cancel;
            signal?.addEventListener('abort', abort, { once: true });
            result.then(response => {
                if (local.signal.aborted) return;
                if (!response.ok || !response.body) return job.emit({ type: 'end' });
                return readMetadata(response.clone(), job.stream, local.signal, job.emit);
            }, abort).catch(() => {
                // The generation lifecycle remains available if metadata isn't.
                if (!local.signal.aborted) job.emit({ type: 'unavailable' });
            }).finally(release);
        } catch { /* Monitoring must not turn a successful fetch into an error. */ }
        return result;
    }
    try { host.fetch = wrapper; } catch { /* Use generation events only. */ }
    function reset() {
        pending = null;
        disposeCopy?.();
        disposeCopy = undefined;
    }
    return {
        arm(job) { reset(); pending = job; },
        reset,
        dispose() {
            active = false;
            reset();
            if (host.fetch === wrapper) host.fetch = original;
        },
    };
}
