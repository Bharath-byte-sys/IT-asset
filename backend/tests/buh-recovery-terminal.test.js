'use strict';

const assert = require('node:assert/strict');
const { PassThrough, Writable } = require('node:stream');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { test } = require('node:test');
const { createBuhRecoveryTerminal } = require('../src/scripts/buh-recovery-terminal.js');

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

test('the recovery terminal discards a multiline paste and retries the same masked prompt', async t => {
    const { input, terminal, output } = openFixture(t);
    const pending = terminal.ask('Hidden input: ');
    let finished = false;
    void pending.then(() => { finished = true; });
    input.write('\x1b[200~Synthetic-first\r\nSynthetic-second');
    await nextTurn();
    assert.equal(finished, false);
    input.write('\x1b[201~\r');
    await nextTurn();
    assert.equal(finished, false);
    assert.match(output(), /Paste rejected/u);
    assert.equal(output().includes('Synthetic'), false);
    input.write('synthetic clean entry\r');
    assert.equal(await pending, 'synthetic clean entry');
    assert.equal(output().includes('synthetic clean entry'), false);
});

test('trailing Windows clipboard blank lines keep the single-line value masked and wait for Enter', async t => {
    const { input, terminal, output } = openFixture(t);
    let submitted = false;
    const pending = terminal.ask('Hidden clipboard: ');
    void pending.then(() => { submitted = true; });
    input.write('\x1b[200~  Synthetic single line  \r\n\r\r\x1b[201~');
    await nextTurn();
    assert.equal(submitted, false);
    input.write('\r');
    assert.equal(await pending, '  Synthetic single line  ');
    assert.equal(output().includes('Synthetic'), false);
});

test('an empty bracketed paste leaves manually entered characters intact', async t => {
    const { input, terminal, output } = openFixture(t);
    const pending = terminal.ask('Hidden manual entry: ');
    input.write('synthetic-\x1b[200~\x1b[201~\x1b[200~\r\r\x1b[201~value\r');
    assert.equal(await pending, 'synthetic-value');
    assert.doesNotMatch(output(), /Paste rejected|synthetic/u);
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
