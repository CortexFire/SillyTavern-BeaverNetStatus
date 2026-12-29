export function isBeaverNet(value) {
    if (typeof value !== 'string') return false;
    try {
        const url = new URL(value);
        return url.origin === 'https://net.beaverai.org' && !url.username && !url.password
            && !url.search && !url.hash && /^\/v1\/?$/.test(url.pathname);
    } catch { return false; }
}

export function isPool(id) {
    return id === 'beaverlite' || id === 'sillytavern' || id?.startsWith('@');
}

export function qualified(id) {
    return typeof id === 'string' && id.length <= 512 && /^[^/\x00-\x1f]+\/[^\x00-\x1f]+$/.test(id)
        && !!id.split('/')[0].trim();
}

export function hasOverride(settings) {
    return /authorization/i.test(settings.custom_include_headers || '')
        || /(?:^|[{\s,])["']?model["']?\s*:/im.test(settings.custom_include_body || '')
        || !!settings.secret_id;
}

export function connection(ctx) {
    const s = ctx.chatCompletionSettings;
    if (ctx.mainApi !== 'openai' || s?.chat_completion_source !== 'custom' || !isBeaverNet(s.custom_url)) return null;
    const model = String(s.custom_model || '').trim();
    const problem = hasOverride(s) ? 'Check connection overrides'
        : !model ? 'Select a model'
            : !qualified(model) && !isPool(model) ? 'Unknown model' : '';
    return { model, problem, disconnected: ctx.onlineStatus === 'no_connection' };
}
