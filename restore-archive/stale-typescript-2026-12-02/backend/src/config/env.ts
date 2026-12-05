import dotenv from 'dotenv';
import path from 'node:path';

export type Environment = Record<string, string | undefined>;
let loaded = false;

// Only called by explicit startup/configuration functions; never at import time.
export function loadEnvironment(): Environment {
  if (!loaded) {
    dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
    loaded = true;
  }
  return process.env;
}

export function parsePort(value: string | undefined, fallback: number, name: string): number {
  const port = Number(value ?? fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(name + ' must be a valid port.');
  return port;
}

export function getServerConfig(environment = loadEnvironment()) {
  return {
    port: parsePort(environment.PORT, 5000, 'PORT'),
    frontendOrigin: environment.FRONTEND_ORIGIN || 'http://localhost:5173',
    nodeEnv: environment.NODE_ENV || 'development',
  };
}
