import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const loopback = '127.0.0.1';
const profiles = {
    development: { port: 5173, apiPort: 5000, demo: false },
    'dashboard-fixture': { port: 5178, apiPort: 5018, demo: false, startScript: 'dev:dashboard-fixture' },
};

function localApiProfile({ port, apiPort, demo, startScript }) {
    const origin = 'http://localhost:' + port;
    const numericHost = loopback + ':' + port;
    return {
        name: 'local-api-profile',
        config(config) {
            // Vite merges CLI overrides before this hook. Custom development
            // ports keep their test fixture API and authentication settings.
            if (config.server.port !== port) {
                if (startScript) throw new Error('npm.cmd run ' + startScript + ' uses port ' + port + '.');
                const reserved = Object.values(profiles).find(profile => profile.port === config.server.port);
                if (reserved) {
                    throw new Error('Use npm.cmd run ' + reserved.startScript + ' for port ' + reserved.port + '.');
                }
                return { define: { 'import.meta.env.VITE_APP_DEMO': JSON.stringify('false') } };
            }
            return {
                server: { host: loopback, strictPort: true, proxy: {
                    '/api/v1': { target: 'http://' + loopback + ':' + apiPort },
                } },
                define: {
                    'import.meta.env.VITE_APP_DEMO': JSON.stringify(demo ? 'true' : 'false'),
                    'import.meta.env.VITE_AUTH_MODE': JSON.stringify('api'),
                    'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api/v1'),
                },
            };
        },
        configureServer(server) {
            if (server.config.server.port !== port) return;
            server.middlewares.use((request, response, next) => {
                if (request.headers.host !== numericHost || !['GET', 'HEAD'].includes(request.method)) {
                    next();
                    return;
                }
                const url = request.url?.startsWith('/') ? request.url : '/';
                response.writeHead(307, { Location: origin + url, 'Cache-Control': 'no-store' });
                response.end();
            });
        },
    };
}

export default defineConfig(({ command, mode, isPreview }) => {
    const profile = command === 'serve' && !isPreview && Object.hasOwn(profiles, mode) ? profiles[mode] : undefined;
    return {
        plugins: profile ? [react(), localApiProfile(profile)] : [react()],
        server: { host: loopback, port: profile?.port ?? 5173, strictPort: true },
        test: {
            environment: 'jsdom',
            // Node 25+ enables a global localStorage that hides jsdom's window.localStorage in tests.
            // The flag is accepted by every supported Node version (engines: >=22.12.0).
            execArgv: ['--no-experimental-webstorage'],
            testTimeout: 15_000,
            env: { VITE_AUTH_MODE: 'mock' },
            setupFiles: ['./tests/setup.js'],
            include: ['tests/**/*.test.{js,jsx}'],
            restoreMocks: true,
            unstubEnvs: true,
        },
    };
});
