import axios from 'axios';

type ErrorResponse = { error?: { code?: string; message?: string } };

export class ApiError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api/v1',
  timeout: 15_000,
  withCredentials: true,
});

apiClient.interceptors.response.use(
  (response) => {
    const contentType = response.headers['content-type'];
    if (typeof contentType !== 'string' || !contentType.toLowerCase().startsWith('application/json')) {
      throw new ApiError('The server did not return an API response.');
    }
    return response;
  },
  (error: unknown) => {
    if (axios.isAxiosError<ErrorResponse>(error) && error.response) {
      const { data, status } = error.response;
      const details = data?.error;
      throw new ApiError(details?.message || 'The request could not be completed. Try again.', status, details?.code);
    }
    throw new ApiError('Could not reach the API. Check your connection and that the server is running, then try again.');
  },
);
