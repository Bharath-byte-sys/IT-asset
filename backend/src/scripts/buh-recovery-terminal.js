'use strict';

const { emitKeypressEvents } = require('node:readline');

class BuhRecoveryInputError extends Error {}

function previousCharacter(text, cursor) {
    return Math.max(0, cursor - (cursor > 1 && text.codePointAt(cursor - 2) > 0xFFFF ? 2 : 1));
}

function nextCharacter(text, cursor) {
    return Math.min(text.length, cursor + (text.codePointAt(cursor) > 0xFFFF ? 2 : 1));
}

function createBuhRecoveryTerminal(input, output, controller) {
    const { signal } = controller;
    signal.throwIfAborted();
    const wasRaw = input.isRaw === true;
    const wasFlowing = input.readableFlowing === true;
    let closed = false;
    let prompt;

    function finish(error) {
        if (!prompt) return;
        const { resolve, reject, value } = prompt;
        prompt = undefined;
        output.write('\n');
        if (error) reject(error);
        else resolve(value);
    }

    function close() {
        if (closed) return;
        closed = true;
        signal.removeEventListener('abort', close);
        controller.abort();
        finish(signal.reason);
        input.removeListener('keypress', onKey);
        for (const event of ['end', 'close', 'error']) input.removeListener(event, close);
        try {
            output.write('\x1b[?2004l');
        } finally {
            input.setRawMode(wasRaw);
            if (!wasFlowing) input.pause();
        }
    }

    function insert(value) {
        const { cursor, value: current } = prompt;
        prompt.value = current.slice(0, cursor) + value + current.slice(cursor);
        prompt.cursor += value.length;
    }

    function onKey(text, key = {}) {
        if (key.ctrl && key.name === 'c') {
            close();
            return;
        }
        if (!prompt) return;
        if (key.name === 'paste-start') {
            prompt.paste = '';
            return;
        }
        if (prompt.paste !== null) {
            if (key.name !== 'paste-end') {
                prompt.paste += key.sequence ?? text ?? '';
                return;
            }
            const pasted = prompt.paste;
            prompt.paste = null;
            if (/[\r\n]/u.test(pasted)) {
                finish(new BuhRecoveryInputError('The paste contained a line break. Use a single-line value.'));
            } else if (/[\x00-\x08\x0b-\x1f\x7f]/u.test(pasted)) {
                finish(new BuhRecoveryInputError('The paste contained an unsupported control character.'));
            } else {
                insert(pasted);
            }
            return;
        }

        const { cursor, value } = prompt;
        switch (key.name) {
            case 'return':
            case 'enter':
                finish();
                return;
            case 'backspace':
                prompt.cursor = previousCharacter(value, cursor);
                prompt.value = value.slice(0, prompt.cursor) + value.slice(cursor);
                return;
            case 'delete':
                prompt.value = value.slice(0, cursor) + value.slice(nextCharacter(value, cursor));
                return;
            case 'left':
                prompt.cursor = previousCharacter(value, cursor);
                return;
            case 'right':
                prompt.cursor = nextCharacter(value, cursor);
                return;
            case 'home':
                prompt.cursor = 0;
                return;
            case 'end':
                prompt.cursor = value.length;
                return;
            default:
                if (key.ctrl && key.name === 'u') {
                    prompt.value = value.slice(cursor);
                    prompt.cursor = 0;
                } else if (typeof text === 'string' && !/[\x00-\x08\x0a-\x1f\x7f]/u.test(text)) {
                    insert(text);
                }
        }
    }

    emitKeypressEvents(input);
    input.setRawMode(true);
    input.on('keypress', onKey);
    for (const event of ['end', 'close', 'error']) input.once(event, close);
    signal.addEventListener('abort', close, { once: true });
    output.write('\x1b[?2004h');
    input.resume();

    return {
        async ask(label) {
            signal.throwIfAborted();
            if (prompt) throw new BuhRecoveryInputError('A hidden input prompt is already active.');
            return new Promise((resolve, reject) => {
                prompt = { resolve, reject, value: '', cursor: 0, paste: null };
                output.write(label);
            });
        },
        close,
    };
}

module.exports = { BuhRecoveryInputError, createBuhRecoveryTerminal };
