'use strict';

const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { createApp } = require('../src/app.js');
const { createAuthService } = require('../src/modules/auth/auth.service.js');
const { createLoginDiagnostics, localLoginDiagnostics } = require('../src/modules/auth/auth.login-diagnostics.js');
const { hashPassword } = require('../src/modules/auth/auth.password.js');

test('opt-in login trace records only fixed stages and preserves the public failure response', async () => {
    const origin = 'http://localhost:5173';
    const directory = await mkdtemp(join(tmpdir(), 'itam-login-trace-'));
    const email = 'buh-fixture@example.test';
    const password = randomBytes(24).toString('base64url');
    const run = randomBytes(16).toString('hex');
    const path = join(directory, run + '.jsonl');
    let allowSession = false;
    const account = {
        user: { id: '5', email, role: 'business_user' },
        employeeCode: 'fixture-employee',
        active: true,
        mustChangePassword: false,
        temporaryPasswordExpiresAt: null,
        passwordHash: await hashPassword(password),
    };
    const repository = {
        findAccountByEmail: async value => value === email ? account : null,
        createSession: async () => allowSession,
    };
    await writeFile(join(directory, 'request.json'), JSON.stringify({
        run, expiresAt: Date.now() + 30_000,
        accounts: [{ userId: 5, emailDigest: createHash('sha256').update(email).digest('hex') }],
    }));
    const app = createApp({
        enabled: true, origin, secureCookies: false,
        service: createAuthService(repository, { allowLocalTemporaryCredentials: false }),
        loginDiagnostics: createLoginDiagnostics(directory),
    });
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/auth';
        const csrf = await fetch(base + '/csrf', { headers: { Origin: origin } });
        const { csrfToken } = await csrf.json();
        const cookie = csrf.headers.get('set-cookie').split(';')[0];
        const login = (body, token = csrfToken) => fetch(base + '/login', {
            method: 'POST',
            headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify(body),
        });
        assert.equal((await login({ email, password }, '')).status, 403);
        assert.equal((await login({ email: 'unrelated@example.test' })).status, 400);
        const wrong = await login({ email: email.toUpperCase(), password: randomBytes(24).toString('base64url') });
        assert.equal(wrong.status, 401);
        assert.deepEqual(await wrong.json(), { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' } });
        assert.equal((await login({ email, password })).status, 401);
        allowSession = true;
        assert.equal((await login({ email, password })).status, 200);
        const expected = [
            { userId: 5, status: 403, stage: 'csrf_rejected' },
            { userId: 5, status: 401, stage: 'password_mismatch' },
            { userId: 5, status: 401, stage: 'session_state_rejected' },
            { userId: 5, status: 200, stage: 'session_created' },
        ];
        let records = [];
        const deadline = Date.now() + 2000;
        while (records.length < expected.length && Date.now() < deadline) {
            const log = await readFile(path, 'utf8').catch(() => '');
            records = log.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
            if (records.length < expected.length) await delay(20);
        }
        assert.deepEqual(records, expected);
    } finally {
        await new Promise(resolve => server.close(resolve));
        for (const name of await readdir(directory)) await unlink(join(directory, name));
        await rmdir(directory);
    }
});

test('live diagnostic hook requires the main loopback development profile', () => {
    const config = { NODE_ENV: 'development', DB_NAME: 'it_asset_management', DB_HOST: '127.0.0.1', LOCALAPPDATA: tmpdir() };
    const origin = 'http://localhost:5173';
    assert.ok(localLoginDiagnostics(config, '127.0.0.1', origin, undefined));
    assert.equal(localLoginDiagnostics({ ...config, NODE_ENV: 'production' }, '127.0.0.1', origin, undefined), undefined);
    assert.equal(localLoginDiagnostics(config, '127.0.0.1', origin, 'demo'), undefined);
    assert.equal(localLoginDiagnostics(config, '0.0.0.0', origin, undefined), undefined);
});
