'use strict';

function isDirectLoopbackRequest(request, bindHost, origin) {
    if (bindHost !== '127.0.0.1' && bindHost !== '::1')
        return false;
    const { localAddress, localPort, remoteAddress } = request.socket;
    const host = bindHost === '::1' ? '[::1]' : bindHost;
    if (localAddress !== bindHost || remoteAddress !== bindHost || !localPort
        || request.get('Host') !== host + ':' + localPort
        || request.get('Origin') !== origin || request.app.enabled('trust proxy')
        || request.get('Sec-Fetch-Site') !== 'same-site' || request.get('Sec-Fetch-Mode') !== 'cors') {
        return false;
    }
    return !Object.keys(request.headers).some(name =>
        /^(?:forwarded$|via$|x-forwarded(?:-|$)|x-real-ip$|x-original(?:-|$)|x-proxy(?:-|$)|cf-connecting-ip$|true-client-ip$|x-client-ip$|proxy-connection$)/.test(name));
}

module.exports = { isDirectLoopbackRequest };
