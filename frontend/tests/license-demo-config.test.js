// @vitest-environment node
import { resolveConfig } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import config from '../vite.config.js';

function resolveServe(mode, server = {}) {
    const options = config({ command: 'serve', mode });
    return resolveConfig({
        ...options, mode, configFile: false, envFile: false,
        server: { ...options.server, ...server },
    }, 'serve');
}

describe('local frontend API profiles', () => {
    it.each([
        ['development', 5173, 5000, 'false'],
        ['dashboard-fixture', 5178, 5018, 'false'],
    ])('resolves %s with its own API and canonical origin', async (mode, port, apiPort, demo) => {
        vi.stubEnv('VITE_APP_DEMO', 'true');
        vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:5017/api/v1');
        vi.stubEnv('VITE_AUTH_MODE', 'mock');

        const options = await resolveServe(mode);
        expect(options.server).toMatchObject({
            host: '127.0.0.1', port, strictPort: true,
            proxy: { '/api/v1': { target: 'http://127.0.0.1:' + apiPort } },
        });
        expect(options.define).toMatchObject({
            'import.meta.env.VITE_APP_DEMO': JSON.stringify(demo),
            'import.meta.env.VITE_AUTH_MODE': '"api"',
            'import.meta.env.VITE_API_BASE_URL': '"/api/v1"',
        });
        const use = vi.fn();
        options.plugins.find(plugin => plugin.name === 'local-api-profile')
            .configureServer({ config: options, middlewares: { use } });
        const [[middleware]] = use.mock.calls;
        const response = { writeHead: vi.fn(), end: vi.fn() };
        const next = vi.fn();
        const numeric = '127.0.0.1:' + port;
        middleware({ method: 'GET', headers: { host: numeric }, url: '/login?return=pool' }, response, next);
        expect(response.writeHead).toHaveBeenCalledWith(307, {
            Location: 'http://localhost:' + port + '/login?return=pool', 'Cache-Control': 'no-store',
        });
        expect(next).not.toHaveBeenCalled();
        middleware({ method: 'GET', headers: { host: 'localhost:' + port }, url: '/login' }, response, next);
        middleware({ method: 'POST', headers: { host: numeric }, url: '/api/v1/auth/login' }, response, next);
        expect(next).toHaveBeenCalledTimes(2);
        expect(response.writeHead).toHaveBeenCalledTimes(1);
    });

    it.each([5175, 5176])('preserves browser fixture settings on development port %i', async port => {
        vi.stubEnv('VITE_AUTH_MODE', 'mock');
        vi.stubEnv('VITE_API_BASE_URL', 'http://127.0.0.1:5016/api/v1');
        const options = await resolveServe('development', { port });
        expect(options.server.port).toBe(port);
        expect(options.server.proxy).toBeUndefined();
        expect(options.define['import.meta.env.VITE_AUTH_MODE']).toBeUndefined();
        expect(options.define['import.meta.env.VITE_API_BASE_URL']).toBeUndefined();
        expect(options.define['import.meta.env.VITE_APP_DEMO']).toBe('"false"');
        const use = vi.fn();
        options.plugins.find(plugin => plugin.name === 'local-api-profile')
            .configureServer({ config: options, middlewares: { use } });
        expect(use).not.toHaveBeenCalled();
    });

    it('keeps isolated profiles on their reserved ports', async () => {
        await expect(resolveServe('dashboard-fixture', { port: 5173 })).rejects.toThrow('port 5178');
        await expect(resolveServe('development', { port: 5178 })).rejects.toThrow('run dev:dashboard-fixture');
    });

    it.each([
        { command: 'serve', mode: 'test' },
        { command: 'build', mode: 'production' },
        { command: 'serve', mode: 'development', isPreview: true },
    ])('keeps API definitions configurable for $command $mode', environment => {
        const options = config(environment);
        expect(options.server).toEqual({ host: '127.0.0.1', port: 5173, strictPort: true });
        expect(options.define).toBeUndefined();
        expect(options.plugins.some(plugin => plugin.name === 'local-api-profile')).toBe(false);
    });
});
