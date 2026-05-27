const jwt = require('jsonwebtoken');
const { verifyLogoutBearer } = require('../src/modules/auth/auth.logoutVerifier');

const SECRET = 'test-jwt-secret-do-not-use-in-prod';
const previousSecret = process.env.JWT_ACCESS_SECRET;

beforeAll(() => {
    process.env.JWT_ACCESS_SECRET = SECRET;
});

afterAll(() => {
    if (previousSecret === undefined) {
        delete process.env.JWT_ACCESS_SECRET;
    } else {
        process.env.JWT_ACCESS_SECRET = previousSecret;
    }
});

function req(headers = {}) {
    return { headers };
}

function bearer(token) {
    return req({ authorization: `Bearer ${token}` });
}

describe('verifyLogoutBearer (SHA-51)', () => {
    it('reports `missing` when no Authorization header is present so the caller can choose transition vs required mode', () => {
        expect(verifyLogoutBearer(req())).toEqual({ state: 'missing' });
        expect(verifyLogoutBearer(req({ authorization: '' }))).toEqual({ state: 'missing' });
    });

    it('reports `invalid` for a malformed Authorization header (no Bearer prefix)', () => {
        expect(verifyLogoutBearer(req({ authorization: 'Token abc' }))).toEqual({ state: 'invalid' });
        expect(verifyLogoutBearer(req({ authorization: 'abc' }))).toEqual({ state: 'invalid' });
    });

    it('reports `invalid` for an empty bearer value or whitespace-only token', () => {
        expect(verifyLogoutBearer(req({ authorization: 'Bearer ' }))).toEqual({ state: 'invalid' });
        expect(verifyLogoutBearer(req({ authorization: 'Bearer    ' }))).toEqual({ state: 'invalid' });
    });

    it('reports `invalid` for a syntactically wrong JWT', () => {
        expect(verifyLogoutBearer(bearer('not.a.jwt'))).toEqual({ state: 'invalid' });
    });

    it('reports `invalid` for a token signed with a different secret', () => {
        const wrongToken = jwt.sign({ user_id: 'u-1' }, 'different-secret', { expiresIn: '15m' });
        expect(verifyLogoutBearer(bearer(wrongToken))).toEqual({ state: 'invalid' });
    });

    it('reports `valid` and surfaces user_id + session_id for a normally signed bearer', () => {
        const token = jwt.sign({ user_id: 'u-1', session_id: 's-1' }, SECRET, { expiresIn: '15m' });
        const result = verifyLogoutBearer(bearer(token));
        expect(result.state).toBe('valid');
        expect(result.user_id).toBe('u-1');
        expect(result.session_id).toBe('s-1');
        expect(result.expired).toBe(false);
    });

    it('reports `valid` with session_id=null for a legacy token that predates the SHA-51 mint contract', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, { expiresIn: '15m' });
        const result = verifyLogoutBearer(bearer(token));
        expect(result.state).toBe('valid');
        expect(result.user_id).toBe('u-1');
        expect(result.session_id).toBeNull();
    });

    it('reports `expired` for an expired-but-signed bearer so the documented idle-logout fallback can proceed under ownership binding', () => {
        const token = jwt.sign({ user_id: 'u-1', session_id: 's-1' }, SECRET, { expiresIn: -1 });
        const result = verifyLogoutBearer(bearer(token));
        expect(result.state).toBe('expired');
        expect(result.user_id).toBe('u-1');
        expect(result.session_id).toBe('s-1');
        expect(result.expired).toBe(true);
    });

    it('reports `invalid` (not `expired`) for an expired token whose signature does not match the configured secret', () => {
        const token = jwt.sign({ user_id: 'u-1' }, 'different-secret', { expiresIn: -1 });
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('reports `invalid` for a signed token that lacks a usable user_id claim', () => {
        const token = jwt.sign({ sub: 'u-1' }, SECRET, { expiresIn: '15m' });
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('does not consult JWT_ACCESS_SECRET until an Authorization header is supplied (so refresh-only logout works in dev without it)', () => {
        const previous = process.env.JWT_ACCESS_SECRET;
        delete process.env.JWT_ACCESS_SECRET;
        try {
            expect(verifyLogoutBearer(req())).toEqual({ state: 'missing' });
        } finally {
            process.env.JWT_ACCESS_SECRET = previous;
        }
    });
});
