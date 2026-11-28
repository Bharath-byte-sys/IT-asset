'use strict';

class NotImplementedError extends Error {
    status = 501;
    code = 'NOT_IMPLEMENTED';
    constructor(feature) {
        super(feature + ' is not implemented. This backend is preparation only.');
        this.name = 'NotImplementedError';
    }
}

module.exports = {
  NotImplementedError,
};
