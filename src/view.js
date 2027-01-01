import { base } from './status-client.js';
import { badge, remainingTime, summarize } from './standing.js';
import { dashboard, compactText, readPin, savePin, clockTime as time } from './metrics.js';
import { isPool } from './connection.js';
import { poolDisplay } from './pools.js';

const defaultQueuePin = { id:'queue', label:'Provider queue' };

function node(tag, cls, value) {
    const el = document.createElement(tag);
    if (cls) el.className = 'bn-' + cls;
    if (value !== undefined) el.textContent = value;
    return el;
}
function setText(el, value) {
    if (el.textContent !== value) el.textContent = value;
}
function compactName(id) {
    if (isPool(id)) return id;
    const parts = id.split('/');
    return parts.at(-1).trim() || parts[0].trim() || id;
}
function resetCell(ms) {
    const el = node('span', 'reset', '—');
    if (Number.isFinite(ms) && !isNaN(new Date(ms))) {
        el.dataset.reset = String(ms);
        el.title = new Date(ms).toLocaleString();
    }
    return el;
}

function disclosure(label) {
    const details = node('details', 'section');
    const title = node('summary', 'section-title');
    title.append(node('span', '', label));
    const body = node('div');
    details.open = true;
    details.append(title, body);
    return { details, title, body };
}

function limits(metrics, picking, decorate) {
    const section = document.createDocumentFragment();
    if (!metrics.windows.some(w => w.entries.length)) {
        section.append(node('p','note','No request limits reported.'));
        return section;
    }
    const head = node('div', 'grid');
    head.append(node('span'),node('span','label','Used / limit'),node('span','label','Resets in'));
    section.append(head);
    let hasPublished = false;
    for (const {name, entries} of metrics.windows) {
        for (const item of entries) {
            const grid = node(picking ? 'button' : 'div', 'grid');
            const label = node('span', 'period', name);
            decorate(grid, item);
            grid.title = item.label;
            label.append(node('small', '', item.scope));
            const row = item.limit;
            const amount = node('strong', '', item.value);
            if (row.fraction <= 0.1) amount.className = row.remaining ? 'bn-warn' : 'bn-error';
            if (Number.isFinite(row.fraction)) {
                const bar = node('span','meter');
                bar.setAttribute('aria-hidden','true');
                bar.style.setProperty('--used', (100 * (1 - row.fraction)) + '%');
                bar.dataset.tone = row.fraction === 0 ? 'error' : row.fraction <= 0.1 ? 'warn' : 'normal';
                amount.append(bar);
            }
            grid.append(label, amount, resetCell(row.resetAt));
            section.append(grid);
            hasPublished ||= !!row.published;
        }
    }
    if (hasPublished) section.append(node('p','note','Published caps · usage pending'));
    return section;
}

function line(item, picking, decorate) {
    const el = node(picking ? 'button' : 'div', 'line');
    decorate(el, item);
    if (item.title) el.title = item.title;
    const reset = item.id === 'cap/reset';
    const value = node('strong', '', reset ? '' : item.value);
    if (reset) value.append(resetCell(item.value));
    if (item.tokens) value.append(node('small', 'tokens', item.tokens));
    const label = picking && item.pickLabel || item.shortLabel;
    el.append(node('span', '', label || item.label), value);
    return el;
}

function queueSection(state, metrics, picking, decorate, pool, cells, poolNotice) {
    const el = document.createDocumentFragment();
    if (metrics.current && !picking) {
        const current = line(metrics.current, picking, decorate);
        el.append(current);
        if (pool) cells.current = current.lastElementChild;
    }
    if (poolNotice) {
        el.append(poolNotice);
    } else if (pool) {
        const availability = line(pool.availability,picking,decorate);
        el.append(availability);
        cells.availability = availability.lastElementChild;
        if (pool.note && pool.note !== state.error) el.append(node('p', 'note', pool.note));
        const list = node('div','members');
        if (pool.rows.length >= 3) {
            list.classList.add('bn-scroll');
            if (pool.rows.length > 3) list.classList.add('bn-many');
            list.setAttribute('role','region');
            list.setAttribute('aria-label','Pool queues');
            list.tabIndex = 0;
        }
        for (const item of pool.rows) {
            const row = line(item,picking,decorate);
            if (item.muted) row.classList.add('bn-muted');
            if (item.shortLabel === state.request?.model) row.classList.add('bn-active');
            list.append(row);
            cells.members.push(row);
        }
        if (!pool.rows.length && !pool.note) list.append(node('p','note','No pool members'));
        el.append(list);
    } else {
        for (const server of metrics.servers) el.append(line(server, picking, decorate));
        if (!metrics.servers.length) el.append(node('p','note',metrics.queueNote));
    }
    if (metrics.last && !state.request) el.append(line(metrics.last, picking, decorate));
    return el;
}

// Only called when the ordered IDs and controls still match the rendered list.
function updatePoolCells(cells, pool, current, active) {
    if (cells.current) setText(cells.current, current.value);
    if (!cells.availability) return;
    setText(cells.availability, pool.availability.value);
    pool.rows.forEach((item,i) => {
        const old = cells.rows[i];
        const row = cells.members[i];
        if (old.value !== item.value) setText(row.lastElementChild, item.value);
        if (old.muted !== item.muted) row.classList.toggle('bn-muted', !!item.muted);
        if (cells.active !== active) row.classList.toggle('bn-active', item.shortLabel === active);
    });
    cells.rows = pool.rows;
    cells.active = active;
}

export function createView(toggle, refresh, storage) {
    const { t, translate, providerRequests } = SillyTavern.getContext();
    const missing = t`Missing API key`;
    const keyErrors = new Set(['rejected', 'key_required', 'missing']);
    const root = node('div');
    root.id = 'bn-status';
    root.hidden = true;
    const control = node('button', 'chip');
    control.type = 'button';
    control.setAttribute('aria-controls','bn-dashboard');
    control.setAttribute('aria-expanded','false');
    const chipName = node('strong');
    const status = node('span', 'status');
    control.append(node('i','dot'),chipName,status,node('i','arrow'));
    let keyShortcut = false;
    control.addEventListener('click', () => {
        const shortcut = !state?.open && keyShortcut;
        toggle(!state?.open);
        if (shortcut) openSettings();
    });

    const panel = node('div', 'panel');
    panel.hidden = true;
    panel.id = 'bn-dashboard';
    panel.setAttribute('role','region');
    panel.setAttribute('aria-label','BeaverNet details');
    const header = node('div','head');
    const identity = node('span', 'identity');
    const update = node('button','update','Refresh');
    update.type = 'button';
    update.addEventListener('click', refresh);
    const pinButton = node('button','pin');
    pinButton.type = 'button';
    const icon = node('i');
    icon.className = 'fa-solid fa-thumbtack';
    icon.setAttribute('aria-hidden', 'true');
    const pinLabel = node('span');
    pinButton.append(icon,pinLabel);
    const gear = node('button', 'settings-toggle');
    gear.type = 'button';
    gear.title = t`Open settings`;
    gear.setAttribute('aria-label', t`Settings`);
    const cog = node('span', '', '⚙');
    cog.setAttribute('aria-hidden', 'true');
    gear.append(cog);
    header.append(node('strong', '', 'BeaverNet'), identity, pinButton, update, gear);
    const model = node('div','model');
    const content = node('div','content');
    const warningNote = node('p','warning');
    const requests = disclosure('Requests');
    const queue = disclosure('Queue');
    const usage = disclosure('Usage');
    const sections = [requests, queue, usage];
    const memberCount = node('small');
    queue.title.append(memberCount);
    content.append(warningNote, ...sections.map(section => section.details));
    const stamp = node('div','stamp');
    function fit() {
        if (!state?.open) return;
        const above = root.getBoundingClientRect().top - (window.visualViewport?.offsetTop || 0);
        panel.style.maxHeight = Math.max(130, Math.min(660, above - 24)) + 'px';
    }
    const formResize = new ResizeObserver(fit);
    window.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('resize', fit);
    const settings = node('div', 'settings');
    settings.hidden = true;
    const settingsHead = node('div', 'head');
    const back = node('button', 'back', t`Back`);
    back.type = 'button';
    settingsHead.append(back, node('strong', '', t`Settings`));
    const keyButton = providerRequests.createKeyButton(base, { label: t`Manage API key` });
    keyButton.tabIndex = 0;
    keyButton.setAttribute('role', 'button');
    const modeLabel = node('span', 'identity');
    const modeLine = node('div', 'head');
    modeLine.append(node('span', '', t`Monitoring identity`), modeLabel);
    settings.append(settingsHead, node('strong', '', t`BeaverNet API key`), keyButton, modeLine,
        node('p', 'note', t`Use the same key as your Custom connection to monitor account limits and personal pools.`),
        node('p', 'note', t`Without a saved key, limits use the browser IP. Enter "none" to use the server IP.`));
    const overview = [header, model, content, stamp];
    panel.append(...overview, settings);
    let previousTop = 0;
    function openSettings() {
        if (picking) selectMode(false);
        previousTop = content.scrollTop;
        for (const el of overview) el.hidden = true;
        settings.hidden = false;
        keyButton.focus({ preventScroll: true });
    }
    function closeSettings() {
        settings.hidden = true;
        for (const el of overview) el.hidden = false;
        content.scrollTop = previousTop;
        if (state?.open) gear.focus({ preventScroll: true });
    }
    gear.addEventListener('click', openSettings);
    back.addEventListener('click', closeSettings);
    function keyLink(label) {
        const button = node('button', 'key-link', label);
        button.type = 'button';
        button.addEventListener('click', openSettings);
        return button;
    }
    function missingRow(label) {
        const row = node('div', 'line');
        row.append(node('span', '', label), keyLink(missing));
        return row;
    }
    root.append(control,panel);
    let state, summary, ticker, metrics, pool, manual;
    const selector = node('label','selector');
    const dropdown = node('select','routes');
    dropdown.setAttribute('aria-label','Request limits for provider and model');
    selector.append(node('span','','Request limits'),dropdown);
    requests.body.before(selector);
    dropdown.addEventListener('change', () => {
        manual = dropdown.value;
        paint(state);
    });
    function updateSelector() {
        if (!pool) return;
        const choices = pool.rows.map(row => ({
            id:row.shortLabel, status:row.muted ? row.value : '',
        }));
        if (pool.selected && !choices.some(row => row.id === pool.selected)) {
            choices.unshift({id:pool.selected,status:''});
        }
        if (!choices.length) choices.push({id:'',status:pool.note || 'No members'});
        const key = JSON.stringify(choices);
        if (selectorKey !== key) {
            selectorKey = key;
            dropdown.replaceChildren(...choices.map(({id,status}) => {
                const option = node('option',status ? 'muted' : '',[id,status].filter(Boolean).join(' · '));
                option.value = id;
                return option;
            }));
        }
        dropdown.disabled = !pool.selected;
        dropdown.value = pool.selected || '';
        dropdown.title = dropdown.selectedOptions[0]?.textContent || '';
    }
    let selectorKey;
    let sectionKeys = [], resets = [], poolCells, identityInvalid = false;
    let pin = readPin(storage) ?? defaultQueuePin;
    let picking = false;
    let initialScroll = 0;
    function selectMode(enabled) {
        if (enabled) initialScroll = content.scrollTop;
        picking = enabled;
        paint(state);
        if (!enabled) {
            content.scrollTop = initialScroll;
            pinButton.focus({preventScroll:true});
        }
    }
    function choose(item) {
        pin = { id:item.id, label:item.label };
        try { savePin(storage, pin, !!pool); }
        catch { /* Keep the selection for this session if storage is unavailable. */ }
        selectMode(false);
    }
    pinButton.addEventListener('click', () => selectMode(!picking));
    content.addEventListener('click', event => {
        if (!picking) return;
        const button = event.target.closest('[data-metric]');
        const item = button && metrics.byId.get(button.dataset.metric);
        if (item) choose(item);
    });
    function decorate(el, item) {
        if (!picking) return;
        el.type = 'button';
        el.classList.add('bn-choice');
        el.dataset.metric = item.id;
        el.setAttribute('aria-pressed', String(metrics.byId.get(pin.id)?.id === item.id));
        el.setAttribute('aria-label', 'Pin ' + (item.pickLabel || item.label));
    }
    function close(e) {
        if (!state?.open) return;
        if (e.type === 'keydown') {
            if (e.key !== 'Escape' || !root.contains(e.target)) return;
            e.preventDefault();
            e.stopPropagation();
            if (!settings.hidden) return closeSettings();
            if (picking) return selectMode(false);
            control.focus({preventScroll:true});
        } else if (root.contains(e.target) || (!settings.hidden && e.target.closest('dialog'))) return;
        toggle(false);
    }
    document.addEventListener('keydown', close, true);
    document.addEventListener('pointerdown', close);
    function updateSections() {
        // Compare only the displayed rows, never the entire catalog or queue.
        // The resolved pin can change when a published limit gets a balance.
        const mode = picking ? metrics.byId.get(pin.id)?.id || '' : null;
        const keyless = state.standing?.kind === 'keyless';
        const showSelector = pool && !(keyless && state.model.startsWith('@'))
            && !keyErrors.has(state.errorCode) && !keyErrors.has(state.poolErrorCode);
        const warning = state.problem || (state.error && translate(state.error))
            || (state.disconnected ? t`Disconnected` : '');
        const message = warning ? (state.stale ? 'Stale · ' : '') + warning : '';
        if (showSelector) updateSelector();
        const usageRows = [metrics.prompt, metrics.capReset, ...metrics.usage, ...metrics.actions].filter(Boolean);
        const keys = [
            state.standing ? JSON.stringify([mode, keyless, summary.needsKey, metrics.windows]) : warning ? (pool ? 'pool' : null) : 'checking',
            state.problem ? null : pool
                ? JSON.stringify([mode, keyless, metrics.current?.label, pool.note, pool.rows.map(row => row.id), !state.request && metrics.last])
                : JSON.stringify([mode, metrics.queueNote, !!state.request, !picking && metrics.current, metrics.servers, metrics.last]),
            state.standing && (keyless || usageRows.length) ? JSON.stringify([mode, keyless, usageRows]) : null,
        ];
        if (pool && keys[1] === sectionKeys[1]) {
            updatePoolCells(poolCells, pool, metrics.current, state.request?.model);
        }
        if (keys.every((key, i) => key === sectionKeys[i])
            && warningNote.textContent === message && selector.hidden === !showSelector) return;
        const oldTop = content.scrollTop;
        const oldList = content.querySelector('.bn-members');
        const listTop = oldList?.scrollTop ?? 0;
        const focused = document.activeElement;
        const focusId = content.contains(focused) && focused.dataset.metric;
        if (message && !state.problem && keyErrors.has(state.errorCode)) {
            if (warningNote.textContent !== message) warningNote.replaceChildren(keyLink(message));
        } else setText(warningNote, message);
        warningNote.hidden = !message;
        selector.hidden = !showSelector;
        setText(memberCount, pool?.rows.length >= 3 ? pool.rows.length + ' members' : '');
        const build = [
            () => {
                if (!state.standing) return warning ? '' : node('p', 'note', 'Checking standing…');
                const rows = limits(metrics, picking, decorate);
                if (keyless) rows.append(missingRow(summary.needsKey && !pool ? t`Model access` : t`Account limits`));
                return rows;
            },
            () => {
                poolCells = pool && { members: [], rows: pool.rows, active: state.request?.model };
                let notice;
                if (keyless && state.model.startsWith('@')) notice = missingRow(t`Personal pool`);
                else if (keyErrors.has(state.poolErrorCode)) notice = keyLink(translate(state.poolError));
                return queueSection(state, metrics, picking, decorate, pool, poolCells, notice);
            },
            () => {
                const rows = document.createDocumentFragment();
                rows.append(...usageRows.map(item => line(item, picking, decorate)));
                if (keyless) rows.append(missingRow(t`Daily prompt tokens`));
                return rows;
            },
        ];
        keys.forEach((key, i) => {
            if (key === sectionKeys[i]) return;
            const { details, body } = sections[i];
            details.hidden = key === null;
            if (key === null) body.replaceChildren();
            else body.replaceChildren(build[i]());
        });
        sectionKeys = keys;
        resets = content.querySelectorAll('[data-reset]');
        const list = content.querySelector('.bn-members');
        if (list && list !== oldList) {
            list.scrollTop = listTop;
            if (oldList && focused === oldList) list.focus({preventScroll:true});
        }
        if (focusId && !focused.isConnected) {
            const replacement = [...content.querySelectorAll('[data-metric]')].find(btn => btn.dataset.metric === focusId);
            (replacement || pinButton).focus({preventScroll:true});
        }
        content.scrollTop = oldTop;
    }
    function tick() {
        if (!state) return;
        const now = Date.now();
        const display = badge(state, summary, now);
        const compact = pool?.compact || metrics;
        const chosen = pool?.compactPin || pin;
        const requestStatus = (pool || state.request?.overlap || state.request?.background) && compact.current?.value;
        const modelId = state.request?.model || state.model || display.name;
        const original = display.text === 'Missing API key' ? missing : display.text;
        const independent = pool && chosen.id === 'pool-availability' && pool.availability.available;
        if (requestStatus) {
            display.text = compactText(chosen, compact, now, { t, requestStatus });
        } else if (state.request && state.error && !state.problem) {
            // Keep the standing error in the dashboard and tooltip.
            display.text = compactText(chosen, compact, now, { t, requestStatus:compact.fallback });
        } else if (!state.problem && (!state.error || independent)) {
            display.text = compactText(chosen, compact, now, { t });
            if (pool?.note && !state.request && !['error','warn'].includes(display.tone)) display.tone = 'warn';
            if (!compact.byId.has(chosen.id) && !state.request && !['error','warn'].includes(display.tone)) display.tone = 'muted';
        }
        const accountPin = chosen.id === 'cap' || chosen.id === 'cap/reset' || chosen.id.includes('/per_key/');
        const privatePool = state.model.startsWith('@');
        const blocked = state.standing?.kind === 'keyless' && (accountPin
            || (privatePool && !compact.byId.get(chosen.id)?.available)
            || (privatePool && chosen.id === 'pool-availability'));
        keyShortcut = !state.problem && !state.request && (blocked
            || keyErrors.has(state.errorCode)
            || keyErrors.has(state.poolErrorCode));
        if (keyShortcut) {
            display.text = blocked ? missing : translate(keyErrors.has(state.errorCode) ? state.error : state.poolError);
            display.tone = 'error';
        }
        if (state.disconnected && !state.open && !state.problem) {
            keyShortcut = false;
            display.text = t`Disconnected`;
            display.tone = 'muted';
        }
        if (root.dataset.tone !== display.tone) root.dataset.tone = display.tone;
        setText(chipName, compactName(modelId));
        setText(status, display.text);
        const selected = requestStatus ? null : compact.byId.get(chosen.id);
        const detail = selected && !display.text.startsWith(selected.label) ? selected.label + ' · ' : '';
        const title = 'BeaverNet · ' + modelId + ' · ' + detail + display.text
            + (selected?.title ? ' · ' + selected.title : '')
            + (original && display.text !== original ? ' — ' + original : '')
            + (pool?.target && !state.request && chosen.id !== 'pool-availability' ? ' · ' + pool.target : '');
        if (control.title !== title) control.title = title;
        if (state.open) {
            for (const item of resets) setText(item, remainingTime(Number(item.dataset.reset), now));
        }
    }
    function updateTicker() {
        const enabled = !document.hidden && state && ((state.open && resets.length > 0) || pin.id === 'cap/reset'
            || summary.tightest?.remaining === 0 || state.standing?.daily_cap?.reached);
        if (enabled && ticker == null) ticker = setInterval(tick, 1000);
        if (!enabled && ticker != null) {
            clearInterval(ticker);
            ticker = undefined;
        }
    }
    function visibility() {
        updateTicker();
        if (ticker != null) tick();
    }
    document.addEventListener('visibilitychange', visibility);
    function paint(next, kind) {
        const changed = state !== next;
        if (changed || !next?.open) manual = null;
        // Discard the previous account's rows even if the panel is collapsed.
        // Ordinary collapse keeps the DOM, focus targets and scroll position.
        if (changed || (next?.identityInvalid && !identityInvalid)) {
            selectorKey = null;
            dropdown.replaceChildren();
            for (const section of sections) section.body.replaceChildren();
            poolCells = null;
            dropdown.title = control.title = '';
            warningNote.textContent = memberCount.textContent = stamp.textContent = '';
            model.textContent = identity.textContent = '';
            sectionKeys = [];
            resets = [];
        }
        identityInvalid = !!next?.identityInvalid;
        if (changed) {
            pinButton.title = '';
            pin = readPin(storage,isPool(next?.model)) ?? defaultQueuePin;
            picking = false;
        }
        state = next;
        // Polling continues so expansion always sees the freshest queue.
        if (kind === 'queue' && !state?.open && !isPool(state?.model) && pin.id !== 'queue' && !pin.id.startsWith('queue/')) return;
        if (!state?.open) {
            picking = false;
            if (!settings.hidden) closeSettings();
        }
        if (root.hidden !== !state) root.hidden = !state;
        if (!state?.open && !panel.hidden) {
            panel.hidden = true;
            control.setAttribute('aria-expanded', 'false');
            formResize.disconnect();
        }
        if (!state) {
            updateTicker();
            pool = metrics = summary = null;
            chipName.textContent = status.textContent = '';
            return;
        }
        const attach = !root.isConnected;
        if (attach) document.getElementById('send_form')?.append(root);
        const selected = state.request?.model || state.model;
        pool = isPool(state.model) && !state.problem ? poolDisplay(state,manual,pin,t) : null;
        if (manual && pool?.selected !== manual) manual = null;
        root.classList.toggle('bn-pool',!!pool);
        summary = pool?.summary ?? summarize(selected, state.standing, state.models, state.queue);
        metrics = pool?.panel ?? dashboard(state, summary, t);
        const opening = state.open && panel.hidden;
        if (state.open) {
            if (opening) {
                panel.hidden = false;
                control.setAttribute('aria-expanded', 'true');
            }
            if (opening || attach) {
                formResize.disconnect();
                if (root.parentElement) formResize.observe(root.parentElement);
            }
            if (changed || opening || panel.classList.contains('bn-picking') !== picking) {
                panel.classList.toggle('bn-picking', picking);
                setText(pinLabel, picking ? 'Cancel' : 'Pin');
                pinButton.title = picking ? 'Cancel selection' : pin === defaultQueuePin ? 'Choose a compact metric' : 'Pinned: ' + pin.label + '. Choose another metric';
                pinButton.setAttribute('aria-pressed', String(picking));
                pinButton.classList.toggle('bn-pinned', pin !== defaultQueuePin);
            }
            const source = !state.standing ? '' : state.standing.kind === 'key' ? t`API key`
                : state.standing.viaServer ? t`Server IP` : t`Browser IP`;
            setText(identity, source);
            setText(modeLabel, source || translate(state.problem || state.error || 'Checking…'));
            setText(model, selected === state.model ? selected : state.model + ' → ' + selected);
            setText(stamp, state.checkedAt ?
                (state.stale ? 'Last success ' : 'Checked ') + time.format(state.checkedAt) : 'Checking…');
            updateSections();
        }
        tick();
        if (opening) fit();
        updateTicker();
    }
    return { paint, dispose() {
        clearInterval(ticker);
        document.removeEventListener('visibilitychange',visibility);
        formResize.disconnect();
        root.remove();
        document.removeEventListener('keydown',close,true);
        document.removeEventListener('pointerdown',close);
        window.removeEventListener('resize', fit);
        window.visualViewport?.removeEventListener('resize', fit);
    }};
}
