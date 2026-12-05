import express from 'express';
import { createApiRoutes } from './api';
import { errorHandler } from './middleware/errorHandler';
import { getAuthHttpOptions } from './modules/auth/auth.runtime';
import type { AuthHttpOptions } from './modules/auth/auth.http';

// Creating the app does not connect to MySQL. Tests may inject an isolated service.
export function createApp(auth: AuthHttpOptions = getAuthHttpOptions()) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.use('/api/v1', createApiRoutes(auth));
  app.use((_request, response) => {
    response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found.' } });
  });
  app.use(errorHandler);
  return app;
}
