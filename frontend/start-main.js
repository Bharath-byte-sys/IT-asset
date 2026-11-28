import { fileURLToPath } from 'node:url';

const port = 5173;
const origin = 'http://localhost:' + port;
const loginUrl = origin + '/login';
const root = fileURLToPath(new URL('./', import.meta.url));
const entryPath = fileURLToPath(new URL('./src/main.jsx', import.meta.url)).replaceAll('\\', '/');

async function readFrontend(path) {
    const response = await fetch(origin + path, {
        redirect: 'error', signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) throw new Error(path + ' returned HTTP ' + response.status + '.');
    return response.text();
}

async function verifyExistingFrontend() {
    const login = await readFrontend('/login');
    // Vite adds a cache-busting query to the entry URL after a hot update.
    const entryScript = /<script\b[^<>]*\ssrc=(["'])\/src\/main\.jsx(?:\?[^"'<>]*)?\1/u;
    if (!login.includes('src="/@vite/client"') || !entryScript.test(login)) {
        throw new Error('/login did not serve this Vite application.');
    }

    // The React development transform includes the entry's absolute source path.
    const entry = await readFrontend('/src/main.jsx');
    if (!entry.includes('fileName: ' + JSON.stringify(entryPath))) {
        throw new Error('/src/main.jsx did not identify this workspace.');
    }
}

async function startMainFrontend() {
    try {
        await verifyExistingFrontend();
        console.info('Main frontend is already running at ' + loginUrl + '. Reusing the existing process.');
        return;
    } catch {
        // Let Vite attempt the fixed-port bind to distinguish a free port from a conflict.
    }

    let server;
    try {
        const { createServer } = await import('vite');
        server = await createServer({ root, server: { host: '127.0.0.1', port, strictPort: true } });
        await server.listen();
        console.info('Main frontend is ready at ' + loginUrl + '.');
        server.bindCLIShortcuts({ print: true });
    } catch (error) {
        await server?.close().catch(cleanupError => console.error(cleanupError));
        if (error.code === 'EADDRINUSE' || error.message === 'Port ' + port + ' is already in use') {
            try {
                await verifyExistingFrontend();
                console.info('Main frontend is already running at ' + loginUrl + '. Reusing the existing process.');
                return;
            } catch (probeError) {
                console.error('Main frontend startup failed. Port ' + port + ' is already in use.');
                console.error('Could not verify the listener at ' + loginUrl + '. ' + probeError.message);
                console.error('Find the current PID with Get-NetTCPConnection -State Listen -LocalPort ' + port + '.');
                console.error('Review its command line before freeing the port, then retry npm run dev.');
            }
        } else {
            console.error('Main frontend startup failed.', error);
            if (error.code === 'ERR_MODULE_NOT_FOUND') {
                console.error('Run npm ci from the frontend directory if the dependency above is missing.');
            }
            console.error('Resolve the startup error above, then retry npm run dev.');
        }
        process.exitCode = 1;
    }
}

if (process.argv.length > 2) {
    // Explicit Vite options are used by the standalone preview and browser fixtures.
    await import('./node_modules/vite/bin/vite.js');
} else {
    await startMainFrontend();
}
