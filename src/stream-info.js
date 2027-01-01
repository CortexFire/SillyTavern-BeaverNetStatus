import { qualified } from './connection.js';

const MAX_BYTES = 512 * 1024;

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

// Chat has a separate end event. Background requests need the copy until
// [DONE] or EOF, even if the model and first token arrived together.
export async function readMetadata(copy, streaming, signal, emit, follow = false) {
    const reader = copy.body?.getReader();
    if (!reader) return;
    const stop = () => { reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', stop, { once: true });
    let bytes = 0, buffer = '', answered = false, named = false;
    const decoder = new TextDecoder();
    try {
        while (!signal.aborted) {
            const { value, done } = await reader.read();
            if (signal.aborted) return;
            if (follow && !streaming) {
                // A nonstreaming background response has no live metadata.
                if (done) return;
                continue;
            }
            if (!follow) {
                bytes += value?.byteLength || 0;
                if (bytes > MAX_BYTES) return;
            }
            buffer += decoder.decode(value, { stream: !done });
            if (streaming) {
                const lines = buffer.split(/\r\n|\n|\r/);
                buffer = done ? '' : lines.pop();
                if (buffer.length > MAX_BYTES) return;
                for (const line of lines) {
                    if (answered && !line.includes('[DONE]') && !line.includes('"error"')
                        && (named || !line.includes('"model"'))) continue;
                    const event = parseLine(line);
                    if (!event) continue;
                    if (answered && named && event.type !== 'end') continue;
                    if (event.type === 'model' || event.type === 'output') named ||= !!event.model;
                    answered ||= event.type === 'output';
                    emit(event);
                    if (event.type === 'end' || (!follow && answered && named)) return;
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
        signal.removeEventListener('abort', stop);
        stop();
    }
}
