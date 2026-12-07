export const LOGIN_PREVIEW_MESSAGE = 'Form validated. Backend authentication will be connected later.';
const delay = () => new Promise((resolve) => setTimeout(resolve, 650));
// No HTTP, sessions, tokens, logging, persistence, or real authentication.
export const authMock = {
    async login(_request) {
        await delay();
        return { kind: 'preview', message: LOGIN_PREVIEW_MESSAGE };
    },
};
