const jwt = require('jsonwebtoken');
const authMiddleware = require('../src/middleware/auth.middleware');

const SECRET = 'sha-57-middleware-secret';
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

function buildRes() {
    const res = { statusCode: null, body: null };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    return res;
}

function run(req) {
    const res = buildRes();
    let nextCalled = false;
    authMiddleware(req, res, () => { nextCalled = true; });
    return { res, nextCalled };
}

function bearer(token) {
    return { headers: { authorization: `Bearer ${token}` } };
}

function signScoped(payload, overrides = {}) {
    return jwt.sign(payload, SECRET, {
        algorithm: 'HS256',
        issuer: ISSUER,
        audience: AUDIENCE,
        expiresIn: '15m',
        ...overrides,
    });
}

describe('authMiddleware (SHA-57)', () => {
    it('returns 401 missing_authorization_header when Authorization is absent', () => {
        const { res, nextCalled } = run({ headers: {} });
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: 'missing_authorization_header' });
        expect(nextCalled).toBe(false);
    });

    it('returns 401 invalid_authorization_format when the token slot is empty', () => {
        const { res, nextCalled } = run({ headers: { authorization: 'Bearer' } });
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: 'invalid_authorization_format' });
        expect(nextCalled).toBe(false);
    });

    it('accepts a valid scoped HS256 token and sets req.user.user_id', () => {
        const token = signScoped({ user_id: 'user-1', session_id: 's-1' });
        const req = bearer(token);
        const { res, nextCalled } = run(req);
        expect(res.statusCode).toBeNull();
        expect(nextCalled).toBe(true);
        expect(req.user).toEqual({ user_id: 'user-1' });
    });

    it('rejects a token with wrong issuer (401 invalid_or_expired_token)', () => {
        const token = signScoped({ user_id: 'u' }, { issuer: 'attacker' });
        const { res, nextCalled } = run(bearer(token));
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: 'invalid_or_expired_token' });
        expect(nextCalled).toBe(false);
    });

    it('rejects a token with wrong audience', () => {
        const token = signScoped({ user_id: 'u' }, { audience: 'attacker' });
        const { res, nextCalled } = run(bearer(token));
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: 'invalid_or_expired_token' });
        expect(nextCalled).toBe(false);
    });

    it('rejects a non-HS256 token even when iss/aud are correct (algorithm-confusion defense)', () => {
        const token = jwt.sign({ user_id: 'u' }, SECRET, {
            algorithm: 'HS512',
            issuer: ISSUER,
            audience: AUDIENCE,
            expiresIn: '15m',
        });
        const { res, nextCalled } = run(bearer(token));
        expect(res.statusCode).toBe(401);
        expect(nextCalled).toBe(false);
    });

    it('rejects alg=none tokens', () => {
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({
            user_id: 'u', iss: ISSUER, aud: AUDIENCE,
        })).toString('base64url');
        const { res, nextCalled } = run(bearer(`${header}.${payload}.`));
        expect(res.statusCode).toBe(401);
        expect(nextCalled).toBe(false);
    });

    it('rejects an unscoped HS256 token when transition flag is absent', () => {
        const token = jwt.sign({ user_id: 'u' }, SECRET, {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        const { res, nextCalled } = run(bearer(token));
        expect(res.statusCode).toBe(401);
        expect(nextCalled).toBe(false);
    });

    it('accepts an unscoped HS256 token ONLY when JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS=true', () => {
        process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = 'true';
        const token = jwt.sign({ user_id: 'legacy-u' }, SECRET, {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        const req = bearer(token);
        const { res, nextCalled } = run(req);
        expect(res.statusCode).toBeNull();
        expect(nextCalled).toBe(true);
        expect(req.user).toEqual({ user_id: 'legacy-u' });
    });

    it('rejects a partial-claim token (iss only) even in transition mode', () => {
        process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = 'true';
        const token = jwt.sign({ user_id: 'u' }, SECRET, {
            algorithm: 'HS256',
            issuer: ISSUER,
            expiresIn: '15m',
        });
        const { res, nextCalled } = run(bearer(token));
        expect(res.statusCode).toBe(401);
        expect(nextCalled).toBe(false);
    });

    it('rejects a partial-claim token (aud only) even in transition mode', () => {
        process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = 'true';
        const token = jwt.sign({ user_id: 'u' }, SECRET, {
            algorithm: 'HS256',
            audience: AUDIENCE,
            expiresIn: '15m',
        });
        const { res, nextCalled } = run(bearer(token));
        expect(res.statusCode).toBe(401);
        expect(nextCalled).toBe(false);
    });

    it('rejects an expired scoped token (no idle fallback in this middleware)', () => {
        const token = signScoped({ user_id: 'u' }, { expiresIn: -1 });
        const { res, nextCalled } = run(bearer(token));
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ message: 'invalid_or_expired_token' });
        expect(nextCalled).toBe(false);
    });

    it('rejects a token signed with a different secret', () => {
        const token = jwt.sign({ user_id: 'u' }, 'wrong-secret', {
            algorithm: 'HS256',
            issuer: ISSUER,
            audience: AUDIENCE,
            expiresIn: '15m',
        });
        const { res, nextCalled } = run(bearer(token));
        expect(res.statusCode).toBe(401);
        expect(nextCalled).toBe(false);
    });
});
