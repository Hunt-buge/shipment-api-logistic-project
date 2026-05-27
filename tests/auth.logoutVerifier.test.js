const jwt = require('jsonwebtoken');
const { verifyLogoutBearer } = require('../src/modules/auth/auth.logoutVerifier');

const SECRET = 'test-jwt-secret-do-not-use-in-prod';
const ISSUER = 'shanoo-api-test';
const AUDIENCE = 'shanoo-clients-test';

const ENV_KEYS = ['JWT_ACCESS_SECRET', 'JWT_ISSUER', 'JWT_AUDIENCE', 'JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS', 'JWT_ACCESS_EXPIRY'];
const previousEnv = {};

beforeAll(() => {
    for (const key of ENV_KEYS) previousEnv[key] = process.env[key];
});

beforeEach(() => {
    process.env.JWT_ACCESS_SECRET = SECRET;
    process.env.JWT_ISSUER = ISSUER;
    process.env.JWT_AUDIENCE = AUDIENCE;
    process.env.JWT_ACCESS_EXPIRY = '15m';
    delete process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS;
});

afterAll(() => {
    for (const key of ENV_KEYS) {
        if (previousEnv[key] === undefined) delete process.env[key];
        else process.env[key] = previousEnv[key];
    }
});

function req(headers = {}) {
    return { headers };
}

function bearer(token) {
    return req({ authorization: `Bearer ${token}` });
}

function signOptions(extra = {}) {
    return { algorithm: 'HS256', issuer: ISSUER, audience: AUDIENCE, expiresIn: '15m', ...extra };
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
        const wrongToken = jwt.sign({ user_id: 'u-1' }, 'different-secret', signOptions());
        expect(verifyLogoutBearer(bearer(wrongToken))).toEqual({ state: 'invalid' });
    });

    it('reports `valid` and surfaces user_id + session_id for a normally signed bearer', () => {
        const token = jwt.sign({ user_id: 'u-1', session_id: 's-1' }, SECRET, signOptions());
        const result = verifyLogoutBearer(bearer(token));
        expect(result.state).toBe('valid');
        expect(result.user_id).toBe('u-1');
        expect(result.session_id).toBe('s-1');
        expect(result.expired).toBe(false);
    });

    it('reports `valid` with session_id=null for a token without session_id (pre-SHA-51 mint compatibility)', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, signOptions());
        const result = verifyLogoutBearer(bearer(token));
        expect(result.state).toBe('valid');
        expect(result.user_id).toBe('u-1');
        expect(result.session_id).toBeNull();
    });

    it('reports `expired` for an expired-but-signed bearer so the documented idle-logout fallback can proceed under ownership binding', () => {
        const token = jwt.sign({ user_id: 'u-1', session_id: 's-1' }, SECRET, signOptions({ expiresIn: -1 }));
        const result = verifyLogoutBearer(bearer(token));
        expect(result.state).toBe('expired');
        expect(result.user_id).toBe('u-1');
        expect(result.session_id).toBe('s-1');
        expect(result.expired).toBe(true);
    });

    it('reports `invalid` (not `expired`) for an expired token whose signature does not match the configured secret', () => {
        const token = jwt.sign({ user_id: 'u-1' }, 'different-secret', signOptions({ expiresIn: -1 }));
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('reports `invalid` for a signed token that lacks a usable user_id claim', () => {
        const token = jwt.sign({ sub: 'u-1' }, SECRET, signOptions());
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('SHA-57: reports `invalid` for a token signed with wrong issuer', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, signOptions({ issuer: 'attacker' }));
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('SHA-57: reports `invalid` for a token signed with wrong audience', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, signOptions({ audience: 'attacker' }));
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('SHA-57: reports `invalid` for an unscoped HS256 bearer when transition flag is off', () => {
        const token = jwt.sign({ user_id: 'u-1', session_id: 's-1' }, SECRET, { algorithm: 'HS256', expiresIn: '15m' });
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('SHA-57: reports `valid` for an unscoped HS256 bearer ONLY when JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS=true', () => {
        process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = 'true';
        const token = jwt.sign({ user_id: 'u-legacy', session_id: 's-legacy' }, SECRET, { algorithm: 'HS256', expiresIn: '15m' });
        const result = verifyLogoutBearer(bearer(token));
        expect(result.state).toBe('valid');
        expect(result.user_id).toBe('u-legacy');
        expect(result.session_id).toBe('s-legacy');
    });

    it('SHA-57: partial-claim token (iss only) stays `invalid` even in transition mode', () => {
        process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = 'true';
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, { algorithm: 'HS256', issuer: ISSUER, expiresIn: '15m' });
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('SHA-57: reports `invalid` for a non-HS256 bearer (algorithm confusion defense)', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, { algorithm: 'HS512', issuer: ISSUER, audience: AUDIENCE, expiresIn: '15m' });
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('SHA-57: expired-but-signed bearer with wrong issuer stays `invalid` even with ignoreExpiration', () => {
        const token = jwt.sign({ user_id: 'u-1', session_id: 's-1' }, SECRET, signOptions({ expiresIn: -1, issuer: 'attacker' }));
        expect(verifyLogoutBearer(bearer(token))).toEqual({ state: 'invalid' });
    });

    it('does not consult JWT env vars until an Authorization header is supplied (lazy-secret behavior preserves refresh-only logout in dev)', () => {
        delete process.env.JWT_ACCESS_SECRET;
        delete process.env.JWT_ISSUER;
        delete process.env.JWT_AUDIENCE;
        // `missing` short-circuits before any env read so a dev box
        // without JWT envs configured can still complete the refresh-
        // only branch of /auth/logout.
        expect(verifyLogoutBearer(req())).toEqual({ state: 'missing' });
    });
});
