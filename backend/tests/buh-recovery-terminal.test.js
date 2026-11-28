'use strict';

const assert = require('node:assert/strict');
const { PassThrough, Writable } = require('node:stream');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { test } = require('node:test');
const { createBuhRecoveryTerminal, BuhRecoveryInputError } = require('../src/scripts/buh-recovery-terminal.js');

function openFixture(t) {
    const input = new PassThrough();
    input.isTTY = true;
    input.isRaw = false;
    input.setRawMode = value => { input.isRaw = value; };
    let written = '';
    const output = new Writable({
        write(chunk, _encoding, done) {
            written += chunk.toString();
            done();
        },
    });
    const controller = new AbortController();
    const terminal = createBuhRecoveryTerminal(input, output, controller);
    t.after(() => terminal.close());
    return { input, controller, terminal, output: () => written };
}

test('the recovery terminal rejects an entire multiline bracketed paste before Enter can submit it', async t => {
    const { input, terminal, output } = openFixture(t);
    const pending = terminal.ask('Hidden input: ');
    let finished = false;
    const rejection = assert.rejects(pending, error =>
        error instanceof BuhRecoveryInputError && /line break/u.test(error.message)).then(() => { finished = true; });
    input.write('\x1b[200~Synthetic-first\r\nSynthetic-second');
    await nextTurn();
    assert.equal(finished, false);
    input.write('\x1b[201~');
    await rejection;
    assert.equal(output().includes('Synthetic'), false);

    const next = terminal.ask('Hidden retry: ');
    input.write('synthetic clean entry\r');
    assert.equal(await next, 'synthetic clean entry');
});

test('single-line paste keeps exact spaces, punctuation and Unicode, and Backspace deletes one code point', async t => {
    const { input, terminal, output } = openFixture(t);
    const value = '  Named fixture\t!&? e\u0301\ud83d\udcbb  ';
    const pasted = terminal.ask('Hidden paste: ');
    input.write('\x1b[200~' + value + '\x1b[201~\r');
    assert.equal(await pasted, value);
    assert.equal(output().includes(value), false);

    const edited = terminal.ask('Hidden edit: ');
    input.write('Prefix-\ud83d\udcbb\x7fe\u0301\x7fX\r');
    assert.equal(await edited, 'Prefix-eX');
    assert.equal(output().includes('Prefix'), false);
});

test('Ctrl-C aborts hidden input and restores terminal mode without printing its value', async t => {
    const { input, controller, terminal, output } = openFixture(t);
    assert.equal(input.isRaw, true);
    assert.ok(output().includes('\x1b[?2004h'));
    const result = terminal.ask('Hidden pending: ');
    input.write('synthetic unfinished\x03');
    await assert.rejects(result, { name: 'AbortError' });
    assert.equal(controller.signal.aborted, true);
    assert.equal(input.isRaw, false);
    assert.equal(input.listenerCount('keypress'), 0);
    assert.ok(output().includes('\x1b[?2004l'));
    assert.equal(output().includes('synthetic unfinished'), false);
});
