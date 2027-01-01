import { connection, isBeaverNet, hasOverride } from './src/connection.js';
import { createMonitor } from './src/monitor.js';
import { observeRequests } from './src/request-observer.js';
import { base, statusRequest } from './src/status-client.js';
import { createView } from './src/view.js';

let cleanup;
export function dispose() {
    cleanup?.();
    cleanup = undefined;
}

export function init() {
    dispose();
    const context = () => SillyTavern.getContext();
    const { eventSource, eventTypes, providerRequests } = context();
    const keyName = providerRequests.getKeyName(base);
    const listeners = [];
    const listen = (name, fn) => {
        const type = eventTypes[name];
        if (!type) return;
        eventSource.on(type, fn);
        listeners.push(() => eventSource.removeListener(type, fn));
    };
    const view = createView(open => monitor.toggle(open), () => { sync(); monitor.refresh(); }, context().accountStorage);
    const monitor = createMonitor({
        paint: view.paint,
        load: (type, signal, model) => statusRequest(type, signal, model, providerRequests),
    });
    const observer = observeRequests();
    function beginBackground({ model, stream }) {
        if (model !== monitor.state?.model) return;
        const request = monitor.begin({ background: true, stream });
        if (request) return event => monitor.metadata(request, event);
    }
    let armed = null;
    let active = null;
    function sync(force = false) {
        if (monitor.connect(connection(context()), force)) {
            armed = null;
            active = null;
            observer.reset();
            const state = monitor.state;
            observer.onBackground(state && !state.problem && !state.disconnected ? beginBackground : null);
        }
    }
    function finish() {
        observer.resetChat();
        armed = null;
        monitor.metadata(active, { type: 'end' });
        active = null;
    }
    function start() {
        if (armed && !active) active = monitor.begin();
    }
    for (const event of ['APP_READY','SETTINGS_LOADED','SETTINGS_UPDATED','CHATCOMPLETION_MODEL_CHANGED',
        'CHATCOMPLETION_SOURCE_CHANGED','MAIN_API_CHANGED','ONLINE_STATUS_CHANGED','OAI_PRESET_CHANGED_AFTER']) {
        listen(event, () => sync());
    }
    listen('CONNECTION_PROFILE_LOADED', () => sync(true));
    for (const event of ['SECRET_WRITTEN','SECRET_DELETED','SECRET_ROTATED','SECRET_EDITED']) {
        listen(event, key => {
            // Recheck identity unless the event clearly names another secret.
            if (key === keyName) {
                monitor.credentialsChanged();
                return;
            }
            if (typeof key === 'string' && key && key !== 'api_key_custom') return;
            sync(true);
        });
    }
    listen('GENERATION_AFTER_COMMANDS', (type, _options, dryRun) => {
        if (dryRun || type === 'quiet') return;
        sync();
        finish();
        if (monitor.state && !monitor.state.problem && !monitor.state.disconnected) armed = { type };
    });
    listen('MESSAGE_SENT', start);
    listen('CHAT_COMPLETION_SETTINGS_READY', data => {
        if (!armed || !data || data.type !== armed.type) return;
        sync();
        if (!armed) return;
        if (data.chat_completion_source !== 'custom' || !isBeaverNet(data.custom_url)
            || data.model !== monitor.state.model || hasOverride(data)) {
            return;
        }
        const signal = context().streamingProcessor?.abortController?.signal;
        if (data.stream && !signal) return;
        start();
        const request = active;
        if (!request) return;
        armed = null;
        observer.arm({
            signal,
            stream: !!data.stream, model: data.model, type: data.type,
            emit: event => monitor.metadata(request, event),
        });
    });
    listen('STREAM_TOKEN_RECEIVED', text => {
        if (text?.length && active?.waiting) monitor.metadata(active, { type: 'output' });
    });
    listen('GENERATION_STOPPED', finish);
    listen('GENERATION_ENDED', finish);
    listen('CHAT_CHANGED', () => {
        armed = null;
        active = null;
        observer.reset();
        monitor.clearRequests();
    });
    function visibility() {
        if (!document.hidden) sync();
        monitor.visibility(document.hidden);
    }
    function onSettings(event) {
        if (['custom_api_url_text','custom_model_id','custom_include_headers','custom_include_body'].includes(event.target.id)) {
            queueMicrotask(() => { if (!removed) sync(); });
        }
    }
    let removed = false;
    function onPageHide(e) { if (!e.persisted) dispose(); }
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('input', onSettings);
    window.addEventListener('pagehide', onPageHide);
    cleanup = () => {
        removed = true;
        for (const remove of listeners) remove();
        document.removeEventListener('visibilitychange', visibility);
        document.removeEventListener('input', onSettings);
        window.removeEventListener('pagehide', onPageHide);
        observer.dispose();
        monitor.dispose();
        view.dispose();
    };
    monitor.visibility(document.hidden);
    sync();
}
