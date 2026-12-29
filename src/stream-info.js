import { qualified } from './connection.js';

const MAX_BYTES = 512 * 1024;
const MAX_WAIT = 10 * 60 * 1000;

export function parseLine(line) {
    const info = line.startsWith(':');
    if (!info && !line.startsWith('data:')) return;
    const json = line.slice(info ? 1 : 5).trim();
    if (json === '[DONE]') return { type: 'end' };
    if (!json.startsWith('{')) return;
    let data;
    try { data = JSON.parse(json); } catch { return; }
    if (!data || typeof data !== 'object') return;
    const model = qualified(data.model) ? data.model : null;
    if (info) {
        if (!model) return;
        if (data.type === 'processing') return { type: 'processing', model };
        if (data.type === 'queue' && Number.isSafeInteger(data.position) && data.position > 0) {
            return { type: 'queue', model, position: data.position };
        }
        return;
    }
    if (data.error) return { type: 'end' };
    const output = Array.isArray(data.choices) && data.choices.some(choice => {
        const d = choice?.delta ?? choice?.message;
        return !!(d?.content?.length || d?.reasoning_content?.length || d?.reasoning?.length
            || d?.tool_calls?.length || d?.function_call || choice?.text?.length);
    });
    if (output || model) return { type: output ? 'output' : 'model', model };
}

// Read only the prefix needed for metadata. Cancelling this reader must never
// cancel or wait for the original stream being consumed by SillyTavern.
export async function readMetadata(copy, streaming, signal, emit) {
    const reader = copy.body?.getReader();
    if (!reader) return;
    const stop = () => { reader.cancel().catch(() => {}); };
    const timeout = setTimeout(stop, MAX_WAIT);
    signal.addEventListener('abort', stop, { once: true });
    let bytes = 0, buffer = '', answered = false, named = false;
    const decoder = new TextDecoder();
    try {
        while (!signal.aborted) {
            const { value, done } = await reader.read();
            if (signal.aborted) return;
            bytes += value?.byteLength || 0;
            if (bytes > MAX_BYTES) return;
            buffer += decoder.decode(value, { stream: !done });
            if (streaming) {
                const lines = buffer.split(/\r\n|\n|\r/);
                buffer = done ? '' : lines.pop();
                for (const line of lines) {
                    const event = parseLine(line);
                    if (!event) continue;
                    if (event.type === 'model' || event.type === 'output') named ||= !!event.model;
                    answered ||= event.type === 'output';
                    emit(event);
                    if (event.type === 'end' || (answered && named)) return;
                }
            }
            if (done) {
                if (!streaming) {
                    const data = JSON.parse(buffer);
                    if (qualified(data?.model)) emit({ type: 'output', model: data.model });
                }
                emit({ type: 'end' });
                return;
            }
        }
    } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', stop);
        stop();
    }
}
