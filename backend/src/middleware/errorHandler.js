'use strict';

const { NotImplementedError } = require("../errors.js");
const { AuthError } = require("../modules/auth/auth.service.js");
const errorHandler = (error, _request, response, _next) => {
    if (error instanceof AuthError || error instanceof NotImplementedError) {
        response.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
    }
    if (error instanceof SyntaxError && 'status' in error && error.status === 400) {
        response.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Expected valid JSON.' } });
        return;
    }
    if (typeof error === 'object' && error !== null && 'status' in error && error.status === 413) {
        response.status(413).json({ error: { code: 'REQUEST_TOO_LARGE', message: 'Request body is too large.' } });
        return;
    }
    response.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' } });
};

module.exports = {
  errorHandler,
};
