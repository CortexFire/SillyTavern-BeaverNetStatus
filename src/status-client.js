import { poolRules, publicData, standing, StatusError } from './responses.js';

export const base = 'https://net.beaverai.org/v1/';
const maxBytes = 8 * 1024 * 1024;
const maxErrorBytes = 16 * 1024;
const messages = {
    missing: 'Key unavailable', identity: 'Identity mismatch', rejected: 'Key rejected',
    key_required: 'Missing API key', forbidden: 'Access blocked', offline: 'Service unavailable',
    invalid: 'Unexpected response', limited: 'Refresh limited', pool_missing: 'Pool not found',
};

/**
 * @param {string} code
 * @returns {string} Dashboard error message
 */
export const describeError = code => messages[code] || 'Status unavailable';

async function readJson(response, limit = maxBytes) {
    if (!response.body) throw new StatusError('invalid');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = '';
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) {
            await reader.cancel();
            throw new StatusError('invalid');
        }
        text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
}

async function failure(response, type, viaServer) {
    const { status } = response;
    if (status === 403 && (type === 'standing' || type === 'pool')) {
        // IP placeholders also go through SillyTavern. BeaverNet reports an
        // account using the same IP as a permission error, even without a key.
        const body = await readJson(response, maxErrorBytes).catch(() => null);
        const error = body?.error;
        if (type === 'standing' && error?.type === 'permission_error'
            && /^This IP address is in use by an account\b/i.test(error.message)) {
            return { error: 'key_required' };
        }
        if (error?.type === 'authentication_error') return { error: viaServer ? 'rejected' : 'key_required' };
        return { error: 'forbidden' };
    }
    await response.body?.cancel();
    if (status === 401) return { error: viaServer ? 'rejected' : 'key_required' };
    if (status === 403) return { error: 'forbidden' };
    if (type === 'pool' && status === 404) return { error: 'pool_missing', retry: 10 };
    const header = response.headers.get('retry-after');
    const seconds = Number(header) || Math.ceil((Date.parse(header) - Date.now()) / 1000);
    return { error: status === 429 ? 'limited' : 'offline', retry: seconds > 0 ? seconds : 0 };
}

/** Load one monitor resource. The host key stays in SillyTavern's key manager.
 * @param {string} type
 * @param {AbortSignal} signal
 * @param {string} model
 * @param {object} provider
 * @param {typeof fetch} fetcher
 * @returns {Promise<object>}
 */
export async function statusRequest(type, signal, model, provider, fetcher = fetch) {
    if (!['models', 'queue', 'standing', 'pool'].includes(type)) return { error: 'invalid' };
    const pool = type === 'pool';
    if (pool && (typeof model !== 'string' || !/^@[a-z0-9_-]{1,64}$/i.test(model))) return { error: 'invalid' };
    const viaServer = (pool || type === 'standing') && provider.hasKey(base);
    if (pool && !viaServer) return { error: 'key_required' };
    const url = base + (pool ? 'pools/' + model.slice(1) : type);
    const options = { method: 'GET', headers: { Accept: 'application/json' }, signal };
    try {
        const response = viaServer
            ? await provider.send({ url, ...options })
            : await fetcher(url, {
                ...options, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
            });
        if (!response.ok) return await failure(response, type, viaServer);
        const payload = await readJson(response);
        const data = pool ? poolRules(payload)
            : type === 'standing' ? standing(payload, viaServer) : publicData(type, payload);
        return { data, checkedAt: Date.now() };
    } catch (error) {
        if (error instanceof StatusError) return { error: error.message };
        if (error instanceof SyntaxError) return { error: 'invalid' };
        if (viaServer && error?.message === 'No key is saved for net.beaverai.org.') return { error: 'missing' };
        return { error: 'offline' };
    }
}
