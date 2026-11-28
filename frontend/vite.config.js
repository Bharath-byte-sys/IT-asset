import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const loopback = '127.0.0.1';
const profiles = {
    development: { port: 5173, apiPort: 5000, demo: false },
    'license-demo': { port: 5177, apiPort: 5017, demo: true },
};

function localApiProfile({ port, apiPort, demo }) {
    const origin = 'http://localhost:' + port;
    const numericHost = loopback + ':' + port;
    return {
        name: 'local-api-profile',
        config(config) {
            // Vite merges CLI overrides before this hook. Custom development
            // ports keep their test fixture API and authentication settings.
            if (config.server.port !== port) {
                if (demo) throw new Error('The license demo frontend uses port 5177.');
                if (config.server.port === profiles['license-demo'].port) {
                    throw new Error('Use npm.cmd run dev:demo for the license demo frontend on port 5177.');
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
            testTimeout: 15_000,
            env: { VITE_AUTH_MODE: 'mock' },
            setupFiles: ['./tests/setup.js'],
            include: ['tests/**/*.test.{js,jsx}'],
            restoreMocks: true,
            unstubEnvs: true,
        },
    };
});
