'use strict';

const loopback = new Set(['localhost', '127.0.0.1', '::1']);
const mainOrigins = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);

function developmentDemoAvailable(request, environment, origin) {
  if (environment.NODE_ENV !== 'development' || environment.DB_NAME !== 'it_asset_management'
      || !loopback.has(environment.DB_HOST) || !mainOrigins.has(origin)
      || (environment.FRONTEND_ORIGIN ?? 'http://localhost:5173') !== origin
      || request.app.enabled('trust proxy')) return false;
  const { localAddress, localPort, remoteAddress } = request.socket;
  if (!['127.0.0.1', '::1'].includes(localAddress) || remoteAddress !== localAddress) return false;
  const localHost = localAddress === '::1' ? '[::1]' : localAddress;
  const host = request.get('Host');
  if (![new URL(origin).host, 'localhost:' + localPort, localHost + ':' + localPort].includes(host)) return false;
  return !Object.keys(request.headers).some(name =>
    /^(?:forwarded$|via$|x-forwarded(?:-|$)|x-real-ip$|x-original(?:-|$)|x-proxy(?:-|$)|cf-connecting-ip$|true-client-ip$|x-client-ip$|proxy-connection$)/u.test(name));
}

module.exports = { developmentDemoAvailable };
