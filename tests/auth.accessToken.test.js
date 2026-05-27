const jwt = require('jsonwebtoken');
const {
    ACCESS_TOKEN_ALGORITHM,
    buildSignOptions,
    buildStrictVerifyOptions,
    isFullyUnscopedPayload,
    isUnscopedTokenAcceptanceEnabled,
    verifyAccessToken,
} = require('../src/modules/auth/auth.accessToken');

const SECRET = 'sha-57-test-secret';
const ISSUER = 'shanoo-api-test';
const AUDIENCE = 'shanoo-clients-test';

const ENV_KEYS = [
    'JWT_ACCESS_SECRET',
    'JWT_ISSUER',
    'JWT_AUDIENCE',
    'JWT_ACCESS_EXPIRY',
    'JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS',
];
const previousEnv = {};

beforeAll(() => {
    for (const key of ENV_KEYS) {
        previousEnv[key] = process.env[key];
    }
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
        if (previousEnv[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = previousEnv[key];
        }
    }
});

function signScoped(payload, overrides = {}) {
    return jwt.sign(payload, SECRET, {
        algorithm: ACCESS_TOKEN_ALGORITHM,
        issuer: ISSUER,
        audience: AUDIENCE,
        expiresIn: '15m',
        ...overrides,
    });
}

describe('auth.accessToken — sign options (SHA-57)', () => {
    it('pins algorithm to HS256 and exposes issuer/audience from env', () => {
        const opts = buildSignOptions();
        expect(opts.algorithm).toBe('HS256');
        expect(opts.issuer).toBe(ISSUER);
        expect(opts.audience).toBe(AUDIENCE);
    });

    it('sources expiresIn from AUTH_CONSTANTS (JWT_ACCESS_EXPIRY)', () => {
        const opts = buildSignOptions();
        expect(opts.expiresIn).toBe('15m');
    });

    it('throws on sign-option construction when JWT_ISSUER is missing — fail closed at the mint site', () => {
        delete process.env.JWT_ISSUER;
        expect(() => buildSignOptions()).toThrow(/JWT_ISSUER/);
    });

    it('throws on sign-option construction when JWT_AUDIENCE is missing — fail closed at the mint site', () => {
        delete process.env.JWT_AUDIENCE;
        expect(() => buildSignOptions()).toThrow(/JWT_AUDIENCE/);
    });
});

describe('auth.accessToken — strict verify options (SHA-57)', () => {
    it('pins algorithms to [HS256] and reads issuer/audience from env', () => {
        const opts = buildStrictVerifyOptions();
        expect(opts.algorithms).toEqual(['HS256']);
        expect(opts.issuer).toBe(ISSUER);
        expect(opts.audience).toBe(AUDIENCE);
    });
});

describe('auth.accessToken — isFullyUnscopedPayload (literal claim-presence)', () => {
    // Presence is decided purely by hasOwnProperty. A present value of
    // empty string, null, or undefined still counts as a claim being
    // there and must block the fallback. Anything else would defeat the
    // "if either claim is present, strict failure stands" rule.
    it.each([
        ['both claims absent', { user_id: 'u' }, true],
        ['only iss present', { user_id: 'u', iss: 'shanoo-api' }, false],
        ['only aud present', { user_id: 'u', aud: 'shanoo-clients' }, false],
        ['both claims present', { user_id: 'u', iss: 'a', aud: 'b' }, false],
        ['iss empty string', { user_id: 'u', iss: '' }, false],
        ['aud empty string', { user_id: 'u', aud: '' }, false],
        ['iss null', { user_id: 'u', iss: null }, false],
        ['aud null', { user_id: 'u', aud: null }, false],
        ['iss undefined (own property)', { user_id: 'u', iss: undefined }, false],
        ['aud undefined (own property)', { user_id: 'u', aud: undefined }, false],
        ['both claims explicitly null', { user_id: 'u', iss: null, aud: null }, false],
        ['both claims explicitly empty string', { user_id: 'u', iss: '', aud: '' }, false],
        ['null payload', null, false],
        ['undefined payload', undefined, false],
    ])('classifies %s correctly', (_label, payload, expected) => {
        expect(isFullyUnscopedPayload(payload)).toBe(expected);
    });
});

describe('auth.accessToken — isUnscopedTokenAcceptanceEnabled', () => {
    it.each([
        ['unset', undefined, false],
        ['empty string', '', false],
        ['"false"', 'false', false],
        ['"True" mixed case', 'True', false],
        ['"1"', '1', false],
        ['exactly "true"', 'true', true],
    ])('returns %s for env value', (_label, value, expected) => {
        if (value === undefined) {
            delete process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS;
        } else {
            process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = value;
        }
        expect(isUnscopedTokenAcceptanceEnabled()).toBe(expected);
    });
});

describe('auth.accessToken — verifyAccessToken: strict mode (transition flag off)', () => {
    it('accepts a properly scoped HS256 token', () => {
        const token = signScoped({ user_id: 'u-1', session_id: 's-1' });
        const decoded = verifyAccessToken(token);
        expect(decoded.user_id).toBe('u-1');
        expect(decoded.session_id).toBe('s-1');
        expect(decoded.iss).toBe(ISSUER);
        expect(decoded.aud).toBe(AUDIENCE);
    });

    it('rejects a token signed with a wrong issuer', () => {
        const token = signScoped({ user_id: 'u-1' }, { issuer: 'attacker' });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token signed with a wrong audience', () => {
        const token = signScoped({ user_id: 'u-1' }, { audience: 'attacker' });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects an unscoped HS256 token (no iss, no aud) when transition flag is off', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, { algorithm: 'HS256', expiresIn: '15m' });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects an unscoped HS256 token when transition flag is exactly "false"', () => {
        process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = 'false';
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, { algorithm: 'HS256', expiresIn: '15m' });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a non-HS256 token (alg=none)', () => {
        // alg=none must never authenticate even when the payload is otherwise valid.
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({
            user_id: 'u-1',
            iss: ISSUER,
            aud: AUDIENCE,
        })).toString('base64url');
        const token = `${header}.${payload}.`;
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects an HS512-signed token even when iss/aud are correct (algorithm confusion defense)', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS512',
            issuer: ISSUER,
            audience: AUDIENCE,
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects an expired token (no idle fallback in strict verifyAccessToken)', () => {
        const token = signScoped({ user_id: 'u-1' }, { expiresIn: -1 });
        expect(() => verifyAccessToken(token)).toThrow();
    });
});

describe('auth.accessToken — verifyAccessToken: transition mode (JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS=true)', () => {
    beforeEach(() => {
        process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = 'true';
    });

    it('still pins algorithms: [HS256] — non-HS256 token rejected even in transition mode', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS512',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects alg=none in transition mode', () => {
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({ user_id: 'u-1' })).toString('base64url');
        const token = `${header}.${payload}.`;
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('accepts a fully unscoped HS256 token (no iss, no aud)', () => {
        const token = jwt.sign({ user_id: 'u-legacy', session_id: 's-legacy' }, SECRET, {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        const decoded = verifyAccessToken(token);
        expect(decoded.user_id).toBe('u-legacy');
        expect(decoded.session_id).toBe('s-legacy');
    });

    it('rejects a partial-claim token with only iss present', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS256',
            issuer: ISSUER,
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a partial-claim token with only aud present', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS256',
            audience: AUDIENCE,
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token with wrong iss even when transition is on (no per-claim leniency)', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS256',
            issuer: 'attacker',
            audience: AUDIENCE,
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token with wrong aud even when transition is on', () => {
        const token = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS256',
            issuer: ISSUER,
            audience: 'attacker',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects an unscoped token signed with a different secret (signature still required)', () => {
        const token = jwt.sign({ user_id: 'u-1' }, 'wrong-secret', {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects an unscoped token whose signature is missing (signature still required)', () => {
        const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({ user_id: 'u-1' })).toString('base64url');
        const token = `${header}.${payload}.`;
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('accepts a scoped HS256 token with iss + aud (strict-first path)', () => {
        const token = signScoped({ user_id: 'u-1' });
        const decoded = verifyAccessToken(token);
        expect(decoded.user_id).toBe('u-1');
        expect(decoded.iss).toBe(ISSUER);
        expect(decoded.aud).toBe(AUDIENCE);
    });

    // Present-but-empty/null/undefined claims must NOT be treated as
    // absent. They still count as the claim being there, so strict-
    // verify failure stands and the fallback path is not entered.
    it('rejects a token whose iss is present and empty string (claim presence, not value)', () => {
        const token = jwt.sign({ user_id: 'u-1', iss: '' }, SECRET, {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token whose aud is present and empty string', () => {
        const token = jwt.sign({ user_id: 'u-1', aud: '' }, SECRET, {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token whose iss is present and null', () => {
        const token = jwt.sign({ user_id: 'u-1', iss: null }, SECRET, {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token whose aud is present and null', () => {
        const token = jwt.sign({ user_id: 'u-1', aud: null }, SECRET, {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token with both iss and aud present and empty (still scoped, not unscoped)', () => {
        const token = jwt.sign({ user_id: 'u-1', iss: '', aud: '' }, SECRET, {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token with both iss and aud present and null', () => {
        const token = jwt.sign({ user_id: 'u-1', iss: null, aud: null }, SECRET, {
            algorithm: 'HS256',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(token)).toThrow();
    });
});

describe('auth.accessToken — verifyAccessToken: ignoreExpiration passthrough', () => {
    it('does not silently accept an expired token unless caller opts in via ignoreExpiration', () => {
        const token = signScoped({ user_id: 'u-1' }, { expiresIn: -1 });
        expect(() => verifyAccessToken(token)).toThrow();
    });

    it('accepts an expired scoped token only when ignoreExpiration: true is passed (logout-after-idle path)', () => {
        const token = signScoped({ user_id: 'u-1', session_id: 's-1' }, { expiresIn: -1 });
        const decoded = verifyAccessToken(token, { ignoreExpiration: true });
        expect(decoded.user_id).toBe('u-1');
        expect(decoded.session_id).toBe('s-1');
    });

    it('still enforces algorithm pinning and iss/aud scoping when ignoreExpiration: true is passed', () => {
        const wrongIss = signScoped({ user_id: 'u-1' }, { expiresIn: -1, issuer: 'attacker' });
        expect(() => verifyAccessToken(wrongIss, { ignoreExpiration: true })).toThrow();

        const wrongAlg = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS512',
            issuer: ISSUER,
            audience: AUDIENCE,
            expiresIn: -1,
        });
        expect(() => verifyAccessToken(wrongAlg, { ignoreExpiration: true })).toThrow();
    });

    it('with ignoreExpiration + transition mode, accepts a fully unscoped expired HS256 token', () => {
        process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = 'true';
        const token = jwt.sign({ user_id: 'u-legacy' }, SECRET, {
            algorithm: 'HS256',
            expiresIn: -1,
        });
        const decoded = verifyAccessToken(token, { ignoreExpiration: true });
        expect(decoded.user_id).toBe('u-legacy');
    });
});

describe('auth.accessToken — extraVerifyOptions cannot override the SHA-57 pin', () => {
    // The pinned fields (algorithms / issuer / audience) must always
    // win over caller-supplied extras. The function's docstring
    // promises this; the spread order in `verifyAccessToken` and
    // `buildUnscopedFallbackVerifyOptions` enforces it structurally.

    it('strict path: hostile { algorithms: ["none"] } extra does NOT defeat the HS256 pin', () => {
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({
            user_id: 'u-1', iss: ISSUER, aud: AUDIENCE,
        })).toString('base64url');
        const algNoneToken = `${header}.${payload}.`;
        expect(() => verifyAccessToken(algNoneToken, { algorithms: ['none'] })).toThrow();
    });

    it('strict path: hostile { issuer: "attacker" } extra does NOT defeat the issuer pin', () => {
        const wrongIssToken = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS256',
            issuer: 'attacker',
            audience: AUDIENCE,
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(wrongIssToken, { issuer: 'attacker' })).toThrow();
    });

    it('strict path: hostile { audience: "attacker" } extra does NOT defeat the audience pin', () => {
        const wrongAudToken = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS256',
            issuer: ISSUER,
            audience: 'attacker',
            expiresIn: '15m',
        });
        expect(() => verifyAccessToken(wrongAudToken, { audience: 'attacker' })).toThrow();
    });

    it('fallback path: hostile { algorithms: ["none"] } extra does NOT defeat the HS256 pin in transition mode', () => {
        // The fallback path is reached when strict-verify fails AND
        // the transition flag is on AND the payload is fully unscoped.
        // Even then, a caller-supplied `algorithms` must not win.
        process.env.JWT_ACCEPT_UNSCOPED_ACCESS_TOKENS = 'true';
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify({ user_id: 'u-legacy' })).toString('base64url');
        const unscopedAlgNoneToken = `${header}.${payload}.`;
        expect(() => verifyAccessToken(unscopedAlgNoneToken, { algorithms: ['none'] })).toThrow();
    });

    it('regression: the legitimate { ignoreExpiration: true } extra still survives the spread', () => {
        const expiredScoped = jwt.sign({ user_id: 'u-1', session_id: 's-1' }, SECRET, {
            algorithm: 'HS256',
            issuer: ISSUER,
            audience: AUDIENCE,
            expiresIn: -1,
        });
        const decoded = verifyAccessToken(expiredScoped, { ignoreExpiration: true });
        expect(decoded.user_id).toBe('u-1');
        expect(decoded.session_id).toBe('s-1');

        // And an expired token with a wrong issuer must still throw,
        // even with ignoreExpiration set.
        const expiredWrongIss = jwt.sign({ user_id: 'u-1' }, SECRET, {
            algorithm: 'HS256',
            issuer: 'attacker',
            audience: AUDIENCE,
            expiresIn: -1,
        });
        expect(() => verifyAccessToken(expiredWrongIss, { ignoreExpiration: true })).toThrow();
    });
});
