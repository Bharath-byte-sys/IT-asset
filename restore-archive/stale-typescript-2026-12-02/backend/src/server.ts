import { createApp } from './app';
import { getServerConfig, loadEnvironment } from './config/env';
import { getAuthHttpOptions } from './modules/auth/auth.runtime';

export function startServer() {
  const environment = loadEnvironment();
  const { port } = getServerConfig(environment);
  const host = '127.0.0.1';
  return createApp(getAuthHttpOptions(environment, host)).listen(port, host, () => {
    console.info('Backend listening on http://' + host + ':' + port);
  });
}
if (require.main === module) startServer();
