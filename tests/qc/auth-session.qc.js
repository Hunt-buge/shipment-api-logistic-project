/**
 * SHA-36 — QC: Auth Session Refresh & Logout
 *
 * External / staging QC suite. Unlike tests/auth.endpoint-spec.test.js (which
 * mocks the auth service), this suite makes real HTTP requests against a
 * deployed Shanoo API and verifies the live session refresh/logout contract.
 *
 * It is intentionally named `*.qc.js` (not `*.test.js`) so the normal
 * `npm test` run never picks it up. Run it on demand:
 *
 *   npx jest --config tests/qc/jest.qc.config.js tests/qc/auth-session.qc.js --runInBand
 *
 * Required environment (see tests/qc/README.md):
 *   QC_API_BASE_URL          base URL of the QC/staging API
 *   QC_OTP_BYPASS_CODE       dev OTP bypass code accepted by the QC env
 *   QC_OPERATOR_ADMIN_PHONE  phone with an active membership
 *
 * The QC env must have DEV_OTP_BYPASS_ENABLED=true and DEV_OTP_BYPASS_CODE
 * set to QC_OTP_BYPASS_CODE, otherwise the verify-code login cannot run.
 *
 * Secrets discipline: this file never logs the OTP bypass code, access
 * tokens, or refresh tokens. Assertions are written so that even a failing
 * expectation does not print a token value.
 */

const REQUIRED_ENV_VARS = [
    'QC_API_BASE_URL',
    'QC_OTP_BYPASS_CODE',
    'QC_OPERATOR_ADMIN_PHONE',
];

/**
 * Loads and validates QC configuration from the environment.
 * Fails fast with a single clear error if anything required is missing.
 */
function loadQcConfig() {
    if (typeof fetch !== 'function') {
        throw new Error(
            'Shanoo QC suite requires Node global fetch (Node 18+). ' +
            'Upgrade Node to run tests/qc/auth-session.qc.js.'
        );
    }

    const missing = REQUIRED_ENV_VARS.filter((name) => {
        const value = process.env[name];
        return typeof value !== 'string' || value.trim().length === 0;
    });

    if (missing.length > 0) {
        throw new Error(
            'Shanoo QC suite (SHA-36) is missing required environment ' +
            `variables: ${missing.join(', ')}. Set all of the following ` +
            `before running: ${REQUIRED_ENV_VARS.join(', ')}.`
        );
    }

    return {
        // Normalize: trim surrounding whitespace and any trailing slash so
        // `${baseUrl}/auth/...` never produces a double slash.
        baseUrl: process.env.QC_API_BASE_URL.trim().replace(/\/+$/, ''),
        otpBypassCode: process.env.QC_OTP_BYPASS_CODE,
        operatorAdminPhone: process.env.QC_OPERATOR_ADMIN_PHONE.trim(),
    };
}

// Fails fast at module load if the environment is incomplete.
const QC = loadQcConfig();

// A refresh token value that no real session can match — used for the
// unknown-token cases. Not a secret.
const UNKNOWN_REFRESH_TOKEN = 'qc-unknown-refresh-token-value';

// An obviously invalid bearer. /auth/refresh requires no bearer at all, so a
// garbage one must not change its outcome. Not a secret.
const STALE_ACCESS_TOKEN = 'qc-stale-invalid-access-token';

// Real HTTP against a remote env: allow more time than Jest's 5s default.
jest.setTimeout(30000);

/**
 * Sends an HTTP request to the QC API and returns the parsed JSON response.
 * @returns {Promise<{ status: number, body: object }>}
 */
async function qcRequest(method, path, { body, token } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
    }
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const url = `${QC.baseUrl}${path}`;
    let response;
    try {
        response = await fetch(url, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
    } catch (error) {
        throw new Error(
            `QC suite could not reach ${method} ${url} — ${error.message}. ` +
            'Confirm QC_API_BASE_URL points at a reachable QC/staging API.'
        );
    }

    const rawText = await response.text();
    let parsedBody;
    try {
        parsedBody = rawText ? JSON.parse(rawText) : {};
    } catch (error) {
        parsedBody = { non_json_body: true };
    }

    return { status: response.status, body: parsedBody };
}

/**
 * Performs a verify-code login using the dev OTP bypass code.
 */
function verifyCodeWithBypass(phoneNumber) {
    return qcRequest('POST', '/auth/verify-code', {
        body: {
            phone_number: phoneNumber,
            purpose: 'login',
            code: QC.otpBypassCode,
        },
    });
}

/**
 * Extracts the access and refresh tokens from a verify-code response without
 * ever surfacing a token value in a thrown error message.
 */
function extractSessionTokens(verifyResponse) {
    const tokens = verifyResponse
        && verifyResponse.body
        && verifyResponse.body.data
        && verifyResponse.body.data.tokens;
    const accessToken = tokens && tokens.access_token;
    const refreshToken = tokens && tokens.refresh_token;

    if (
        typeof accessToken !== 'string' || accessToken.length === 0
        || typeof refreshToken !== 'string' || refreshToken.length === 0
    ) {
        throw new Error(
            'QC suite expected access and refresh tokens from POST ' +
            '/auth/verify-code but the response did not contain ' +
            `data.tokens.access_token and data.tokens.refresh_token ` +
            `(HTTP ${verifyResponse && verifyResponse.status}).`
        );
    }
    return { accessToken, refreshToken };
}

describe('SHA-36 — QC: Auth Session Refresh & Logout', () => {
    // ─── POST /auth/verify-code ───────────────────────────────────────────
    describe('POST /auth/verify-code', () => {
        it('issues a session carrying both an access token and a refresh token', async () => {
            const res = await verifyCodeWithBypass(QC.operatorAdminPhone);

            expect(res.status).toBe(200);
            expect(res.body.data).toBeDefined();
            expect(res.body.data.tokens).toBeDefined();
            expect(typeof res.body.data.tokens.access_token).toBe('string');
            expect(res.body.data.tokens.access_token.length).toBeGreaterThan(0);
            expect(typeof res.body.data.tokens.refresh_token).toBe('string');
            expect(res.body.data.tokens.refresh_token.length).toBeGreaterThan(0);
        });
    });

    // ─── POST /auth/refresh ───────────────────────────────────────────────
    describe('POST /auth/refresh', () => {
        it('exchanges a valid refresh token for a new access token without a valid bearer', async () => {
            const login = await verifyCodeWithBypass(QC.operatorAdminPhone);
            const { refreshToken } = extractSessionTokens(login);

            const res = await qcRequest('POST', '/auth/refresh', {
                body: { refresh_token: refreshToken },
                token: STALE_ACCESS_TOKEN,
            });

            expect(res.status).toBe(200);
            expect(res.body.message).toBe('token_refreshed');
            expect(res.body.data).toBeDefined();
            expect(res.body.data.tokens).toBeDefined();
            expect(typeof res.body.data.tokens.access_token).toBe('string');
            expect(res.body.data.tokens.access_token.length).toBeGreaterThan(0);

            // Refresh tokens are stable, not rotated: refresh returns no
            // refresh token.
            expect(res.body.data.tokens.refresh_token).toBeUndefined();

            // The freshly minted access token authenticates a protected
            // route: refresh works without OTP and without a valid prior
            // access token.
            const me = await qcRequest('GET', '/auth/me', {
                token: res.body.data.tokens.access_token,
            });
            expect(me.status).toBe(200);
        });

        it('rejects a missing refresh_token with a validation error', async () => {
            const res = await qcRequest('POST', '/auth/refresh', { body: {} });

            expect(res.status).toBe(400);
            expect(res.body.message).toBe('validation_failed');
            expect(Array.isArray(res.body.errors)).toBe(true);

            const fieldError = res.body.errors.find(
                (entry) => entry && entry.field === 'refresh_token'
            );
            expect(fieldError).toBeDefined();
            expect(fieldError.message_key).toBe('validation.refresh_token_required');
        });

        it('rejects an unknown refresh token as invalid/expired', async () => {
            const res = await qcRequest('POST', '/auth/refresh', {
                body: { refresh_token: UNKNOWN_REFRESH_TOKEN },
            });

            expect(res.status).toBe(401);
            expect(res.body.message_key).toBe('auth.invalid_or_expired_token');
        });
    });

    // ─── POST /auth/logout ────────────────────────────────────────────────
    describe('POST /auth/logout', () => {
        it('revokes the current session', async () => {
            const login = await verifyCodeWithBypass(QC.operatorAdminPhone);
            const { refreshToken } = extractSessionTokens(login);

            const res = await qcRequest('POST', '/auth/logout', {
                body: { refresh_token: refreshToken },
            });

            expect(res.status).toBe(200);
            expect(res.body.message).toBe('logged_out');
        });

        it('blocks a refresh once the session has been logged out', async () => {
            const login = await verifyCodeWithBypass(QC.operatorAdminPhone);
            const { refreshToken } = extractSessionTokens(login);

            const logoutRes = await qcRequest('POST', '/auth/logout', {
                body: { refresh_token: refreshToken },
            });
            expect(logoutRes.status).toBe(200);

            const refreshRes = await qcRequest('POST', '/auth/refresh', {
                body: { refresh_token: refreshToken },
            });
            expect(refreshRes.status).toBe(401);
        });

        it('returns 200 for an unknown refresh token (idempotent)', async () => {
            const res = await qcRequest('POST', '/auth/logout', {
                body: { refresh_token: UNKNOWN_REFRESH_TOKEN },
            });

            expect(res.status).toBe(200);
            expect(res.body.message).toBe('logged_out');
        });
    });
});
