import { hasOverride, isBeaverNet } from './connection.js';
import { readMetadata } from './stream-info.js';

const MAX_WAIT = 10 * 60 * 1000;

function requestInfo(input, init, origin) {
    if (init?.method !== 'POST' || typeof init.body !== 'string') return;
    const url = new URL(input?.url ?? input, origin);
    if (url.origin !== origin || url.pathname !== '/api/backends/chat-completions/generate') return;
    const data = JSON.parse(init.body);
    if (data?.chat_completion_source !== 'custom' || !isBeaverNet(data.custom_url) || hasOverride(data)) return;
    return { type: data.type, model: data.model, stream: !!data.stream };
}

function matchesChat(data, signal, expected) {
    // InlineSummary also sends "normal". Only the chat stream uses this signal.
    return expected && data.model === expected.model && data.type === expected.type
        && data.stream === expected.stream && (!data.stream || (signal && signal === expected.signal));
}

/** Check a request against the pending chat generation. */
export function matchRequest(input, init, expected, origin) {
    if (!expected) return false;
    const data = requestInfo(input, init, origin);
    return !!(data && matchesChat(data, init.signal, expected));
}

// Keep the serialized prompt out of all long-lived callbacks.
function watch(result, signal, job, watchers) {
    const local = new AbortController();
    function release() {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        watchers.delete(job);
    }
    function cancel() {
        release();
        local.abort();
    }
    function abort() {
        if (local.signal.aborted) return;
        cancel();
        job.emit({ type: 'end' });
    }
    function report(event) {
        if (local.signal.aborted) return;
        // Background cleanup runs once in finally, including failed reads.
        if (job.background && (!job.stream || event.type === 'end')) return;
        job.emit(event);
    }
    const timer = setTimeout(abort, MAX_WAIT);
    job.cancel = cancel;
    watchers.add(job);
    signal?.addEventListener('abort', abort, { once: true });
    result.then(response => {
        if (local.signal.aborted) return;
        if (!response.ok || !response.body) return report({ type: 'end' });
        return readMetadata(response.clone(), job.stream, local.signal, report, job.background);
    }, abort).catch(() => {
        // Chat can still use SillyTavern events if the copy isn't readable.
        if (!job.background) report({ type: 'unavailable' });
    }).finally(() => {
        release();
        if (job.background && !local.signal.aborted) job.emit({ type: 'end' });
    });
}

// Return the original promise and response without waiting for the copy.
export function observeRequests(host = window) {
    let pending, chat, beginBackground, active = true;
    const watchers = new Set();
    const original = host.fetch;
    function wrapper(input, init) {
        const result = original.apply(this, arguments);
        if (!active || (!pending && !beginBackground) || init?.signal?.aborted) return result;
        try {
            const data = requestInfo(input, init, host.location.origin);
            if (!data) return result;
            if (matchesChat(data, init.signal, pending)) {
                chat = { ...data, emit: pending.emit, background: false };
                pending = null;
                watch(result, init.signal, chat, watchers);
            } else {
                // Identical nonstreaming calls lack a public chat signal. Let
                // SillyTavern end chat and track both copies only for completion.
                if (!data.stream && watchers.has(chat) && matchesChat(data, init.signal, chat)) {
                    const previous = beginBackground?.(data);
                    if (previous) {
                        chat.background = true;
                        chat.emit = previous;
                        chat = null;
                    }
                }
                const emit = beginBackground?.(data);
                if (emit) watch(result, init.signal, { ...data, emit, background: true }, watchers);
            }
        } catch { /* Monitoring must not turn a successful fetch into an error. */ }
        return result;
    }
    try { host.fetch = wrapper; } catch { /* Use generation events only. */ }
    function resetChat() {
        pending = null;
        chat?.cancel();
        chat = null;
    }
    function reset() {
        resetChat();
        for (const job of watchers) job.cancel();
    }
    return {
        onBackground(callback) { beginBackground = callback; },
        arm(job) { resetChat(); pending = job; },
        resetChat,
        reset,
        dispose() {
            active = false;
            reset();
            if (host.fetch === wrapper) host.fetch = original;
        },
    };
}
