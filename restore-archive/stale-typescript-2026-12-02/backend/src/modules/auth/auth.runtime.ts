import { getDatabase } from '../../config/database';
import { getServerConfig, loadEnvironment, type Environment } from '../../config/env';
import { createAuthRepository } from './auth.repository';
import { createAuthService } from './auth.service';
import type { AuthHttpOptions } from './auth.http';

export function isLocalEmployeeCodeTesting(environment: Environment): boolean {
  return environment.NODE_ENV === 'development'
    && environment.AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS === 'true'
    && ['localhost', '127.0.0.1', '::1'].includes(environment.DB_HOST ?? '');
}

const LOOPBACK_ORIGIN_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

export function isDevelopmentEmployeeCodeLogin(
  environment: Environment, bindHost: string | undefined, frontendHostname: string,
): boolean {
  return bindHost === '127.0.0.1'
    && LOOPBACK_ORIGIN_HOSTS.includes(frontendHostname)
    && isLocalEmployeeCodeTesting(environment)
    && environment.DEV_EMPLOYEE_CODE_LOGIN === 'true';
}

export function getAuthHttpOptions(environment = loadEnvironment(), bindHost?: string): AuthHttpOptions {
  const config = getServerConfig(environment);
  const origin = new URL(config.frontendOrigin);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('FRONTEND_ORIGIN must be an HTTP or HTTPS origin.');
  }
  const loopback = LOOPBACK_ORIGIN_HOSTS.includes(origin.hostname);
  return {
    enabled: environment.AUTH_ENABLED === 'true',
    origin: origin.origin,
    secureCookies: environment.NODE_ENV !== 'development' || origin.protocol === 'https:',
    service: createAuthService(createAuthRepository(getDatabase), {
      allowLocalTemporaryCredentials: loopback && isLocalEmployeeCodeTesting(environment),
      allowDevelopmentEmployeeCodeLogin: isDevelopmentEmployeeCodeLogin(environment, bindHost, origin.hostname),
    }),
  };
}
