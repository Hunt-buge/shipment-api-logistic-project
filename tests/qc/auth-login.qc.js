/**
 * SHA-35 — QC: Auth & Login 360 Verification
 *
 * External / staging QC suite. Unlike tests/auth.endpoint-spec.test.js (which
 * mocks the auth service), this suite makes real HTTP requests against a
 * deployed Shanoo API and verifies the live auth & login contract.
 *
 * It is intentionally named `*.qc.js` (not `*.test.js`) so the normal
 * `npm test` run never picks it up. Run it on demand:
 *
 *   npx jest --config tests/qc/jest.qc.config.js --runInBand
 *
 * Required environment (see tests/qc/README.md):
 *   QC_API_BASE_URL          base URL of the QC/staging API
 *   QC_OTP_BYPASS_CODE       dev OTP bypass code accepted by the QC env
 *   QC_OPERATOR_ADMIN_PHONE  phone with exactly one active membership
 *   QC_MULTI_ACCOUNT_PHONE   phone with 2+ selectable memberships
 *   QC_UNKNOWN_PHONE         well-formed phone with no user account
 *
 * Optional environment:
 *   QC_NO_ACCOUNT_PHONE      known user with no active account access
 *
 * The QC env must have DEV_OTP_BYPASS_ENABLED=true and DEV_OTP_BYPASS_CODE
 * set to QC_OTP_BYPASS_CODE, otherwise the verify-code checks cannot run.
 *
 * Secrets discipline: this file never logs the OTP bypass code, access
 * tokens, or refresh tokens. Assertions are written so that even a failing
 * expectation does not print a token value.
 */

const REQUIRED_ENV_VARS = [
    'QC_API_BASE_URL',
    'QC_OTP_BYPASS_CODE',
    'QC_OPERATOR_ADMIN_PHONE',
    'QC_MULTI_ACCOUNT_PHONE',
    'QC_UNKNOWN_PHONE',
];

/**
 * Loads and validates QC configuration from the environment.
 * Fails fast with a single clear error if anything required is missing.
 */
function loadQcConfig() {
    if (typeof fetch !== 'function') {
        throw new Error(
            'Shanoo QC suite requires Node global fetch (Node 18+). ' +
            'Upgrade Node to run tests/qc/auth-login.qc.js.'
        );
    }

    const missing = REQUIRED_ENV_VARS.filter((name) => {
        const value = process.env[name];
        return typeof value !== 'string' || value.trim().length === 0;
    });

    if (missing.length > 0) {
        throw new Error(
            'Shanoo QC suite (SHA-35) is missing required environment ' +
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
        multiAccountPhone: process.env.QC_MULTI_ACCOUNT_PHONE.trim(),
        noAccountPhone: (process.env.QC_NO_ACCOUNT_PHONE || '').trim(),
        unknownPhone: process.env.QC_UNKNOWN_PHONE.trim(),
    };
}

// Fails fast at module load if the environment is incomplete.
const QC = loadQcConfig();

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
 * Used by the happy-path and account-access checks.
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
 * Extracts the access token from a verify-code response without ever
 * surfacing the token value in a thrown error message.
 */
function extractAccessToken(verifyResponse) {
    const token = verifyResponse
        && verifyResponse.body
        && verifyResponse.body.data
        && verifyResponse.body.data.tokens
        && verifyResponse.body.data.tokens.access_token;

    if (typeof token !== 'string' || token.length === 0) {
        throw new Error(
            'QC suite expected an access token from POST /auth/verify-code ' +
            `but the response did not contain data.tokens.access_token ` +
            `(HTTP ${verifyResponse && verifyResponse.status}).`
        );
    }
    return token;
}

describe('SHA-35 — QC: Auth & Login 360 Verification', () => {
    const maybeItNoAccount = QC.noAccountPhone ? it : it.skip;

    // ─── POST /auth/request-code ──────────────────────────────────────────
    describe('POST /auth/request-code', () => {
        it('rejects a malformed phone number with a validation error', async () => {
            const res = await qcRequest('POST', '/auth/request-code', {
                body: {
                    phone_number: '123',
                    channel: 'whatsapp',
                    purpose: 'login',
                },
            });

            expect(res.status).toBe(400);
            expect(res.body.message).toBe('validation_failed');
            expect(Array.isArray(res.body.errors)).toBe(true);

            const phoneError = res.body.errors.find(
                (entry) => entry && entry.field === 'phone_number'
            );
            expect(phoneError).toBeDefined();
            expect(phoneError.message_key).toBe('validation.phone_number_invalid');
        });

        it('rejects the SMS channel as an unavailable OTP delivery channel', async () => {
            const res = await qcRequest('POST', '/auth/request-code', {
                body: {
                    phone_number: QC.operatorAdminPhone,
                    channel: 'sms',
                    purpose: 'login',
                },
            });

            expect(res.status).toBe(400);
            expect(res.body.message).toBe('otp_delivery_channel_unavailable');
        });
    });

    // ─── POST /auth/verify-code ───────────────────────────────────────────
    describe('POST /auth/verify-code', () => {
        it('authenticates the operator-admin phone via the OTP bypass code', async () => {
            const res = await verifyCodeWithBypass(QC.operatorAdminPhone);

            expect(res.status).toBe(200);
            expect(res.body.message).toBe('otp_verified');
            expect(res.body.data).toBeDefined();
            expect(res.body.data.user).toBeDefined();
            expect(res.body.data.session).toBeDefined();

            // The live verify-code contract returns tokens nested under
            // `data.tokens` (auth.controller.js), not flat on `data`.
            expect(res.body.data.tokens).toBeDefined();
            expect(typeof res.body.data.tokens.access_token).toBe('string');
            expect(res.body.data.tokens.access_token.length).toBeGreaterThan(0);
            expect(typeof res.body.data.tokens.refresh_token).toBe('string');
            expect(res.body.data.tokens.refresh_token.length).toBeGreaterThan(0);
        });

        // SHA-54: every auth-enumeration failure on /auth/verify-code
        // must collapse into one byte-identical 401 auth.invalid_credentials
        // response. The QC suite pins this against the live API so an
        // attacker cannot use a real probe to distinguish unknown phone,
        // wrong code, or no-account-access by status, key, or body shape.
        it('rejects an unknown phone with the generic 401 auth.invalid_credentials response', async () => {
            const res = await verifyCodeWithBypass(QC.unknownPhone);

            expect(res.status).toBe(401);
            expect(res.body.message_key).toBe('auth.invalid_credentials');
        });

        maybeItNoAccount('rejects a known user with no account access with the same generic 401 auth.invalid_credentials response', async () => {
            const unknownRes = await verifyCodeWithBypass(QC.unknownPhone);
            const noAccessRes = await verifyCodeWithBypass(QC.noAccountPhone);

            expect(noAccessRes.status).toBe(401);
            expect(noAccessRes.body.message_key).toBe('auth.invalid_credentials');
            // Indistinguishable from the unknown-phone response.
            expect(noAccessRes.status).toBe(unknownRes.status);
            expect(noAccessRes.body.message_key).toBe(unknownRes.body.message_key);
        });
    });

    // ─── GET /auth/me ─────────────────────────────────────────────────────
    describe('GET /auth/me', () => {
        it('rejects a request with no bearer token', async () => {
            const res = await qcRequest('GET', '/auth/me');

            expect(res.status).toBe(401);
            expect(res.body.message).toBe('missing_authorization_header');
        });

        describe('operator-admin phone (single active membership)', () => {
            let accessToken;

            beforeAll(async () => {
                const login = await verifyCodeWithBypass(QC.operatorAdminPhone);
                accessToken = extractAccessToken(login);
            });

            it('returns the membership-first shape with a resolved active_membership', async () => {
                const res = await qcRequest('GET', '/auth/me', { token: accessToken });

                expect(res.status).toBe(200);
                expect(res.body.message).toBe('me');

                expect(res.body.data).toBeDefined();
                expect(res.body.data).toHaveProperty('user');
                expect(res.body.data).toHaveProperty('memberships');
                expect(res.body.data).toHaveProperty('active_membership');

                // Membership-first contract: no legacy account-shaped fields.
                expect(res.body.data).not.toHaveProperty('accounts');
                expect(res.body.data).not.toHaveProperty('active_account');
                expect(res.body.data).not.toHaveProperty('roles');

                expect(res.body.data.active_membership).not.toBeNull();
                expect(res.body.data.active_membership.account).toBeDefined();
                expect(res.body.data.active_membership.account.id).toBeDefined();
            });
        });

        describe('multi-account phone (two or more selectable memberships)', () => {
            let accessToken;

            beforeAll(async () => {
                const login = await verifyCodeWithBypass(QC.multiAccountPhone);
                accessToken = extractAccessToken(login);
            });

            it('returns active_membership null when several memberships are selectable', async () => {
                const res = await qcRequest('GET', '/auth/me', { token: accessToken });

                expect(res.status).toBe(200);

                expect(res.body.data).toBeDefined();
                expect(Array.isArray(res.body.data.memberships)).toBe(true);

                // Selectable membership: is_active && account.is_active.
                const selectable = res.body.data.memberships.filter(
                    (membership) =>
                        membership
                        && membership.is_active === true
                        && membership.account
                        && membership.account.is_active === true
                );
                expect(selectable.length).toBeGreaterThanOrEqual(2);

                expect(res.body.data.active_membership).toBeNull();

                expect(res.body.data).not.toHaveProperty('accounts');
                expect(res.body.data).not.toHaveProperty('active_account');
                expect(res.body.data).not.toHaveProperty('roles');
            });
        });
    });
});
