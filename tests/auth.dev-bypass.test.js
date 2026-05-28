jest.mock('ioredis', () => require('ioredis-mock'));

jest.mock('../src/modules/otp_requests/otp_requests.service', () => ({
    SUPPORTED_OTP_CHANNELS: ['whatsapp', 'sms'],
    verifyOtp: jest.fn(),
}));

jest.mock('../src/modules/users/users.service', () => ({
    getUserByPhoneNumber: jest.fn(),
    markPhoneAsVerified: jest.fn(),
}));

jest.mock('../src/modules/sessions/sessions.service', () => ({
    createSession: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.service', () => ({
    getUserAccountsWithRoles: jest.fn(),
}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    linkVerifiedUserToContactsByPhone: jest.fn().mockResolvedValue({ matched_count: 0, modified_count: 0 }),
}));

jest.mock('../src/utils/jwt', () => ({
    generateAccessToken: jest.fn(),
}));

const otpRequestsService = require('../src/modules/otp_requests/otp_requests.service');
const usersService = require('../src/modules/users/users.service');
const sessionsService = require('../src/modules/sessions/sessions.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');
const { generateAccessToken } = require('../src/utils/jwt');

const BYPASS_CODE = 'test-bypass-9999';

const user = {
    _id: 'user-bypass-1',
    phone_number: '+963991234567',
    is_active: true,
};

function mockActiveAccountAccess() {
    userRolesService.getUserAccountsWithRoles.mockResolvedValue([
        { account: { _id: 'account-1', is_active: true }, role: 'admin' },
    ]);
}

function setupServicesForSuccess() {
    usersService.getUserByPhoneNumber.mockResolvedValue(user);
    sessionsService.createSession.mockResolvedValue({
        session: { _id: 'session-1' },
        refreshToken: 'refresh-token',
    });
    generateAccessToken.mockReturnValue('access-token');
    mockActiveAccountAccess();
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();
    delete process.env.DEV_OTP_BYPASS_ENABLED;
    delete process.env.DEV_OTP_BYPASS_CODE;
    delete process.env.DEV_APPROVED_OTP_PHONES;
    delete process.env.DEV_RETURN_OTP_CODE;
    delete process.env.NODE_ENV;
});

// ─── Test 1: bypass disabled — normal OTP flow applies ───────────────────────
describe('OTP bypass disabled (default)', () => {
    let authService, otpSvc, usersSvc, sessionsSvc, rolesSvc, jwt;

    beforeEach(() => {
        // bypass env vars not set
        jest.resetModules();
        authService = require('../src/modules/auth/auth.service');
        otpSvc = require('../src/modules/otp_requests/otp_requests.service');
        usersSvc = require('../src/modules/users/users.service');
        sessionsSvc = require('../src/modules/sessions/sessions.service');
        rolesSvc = require('../src/modules/user_roles/user_roles.service');
        jwt = require('../src/utils/jwt');

        otpSvc.SUPPORTED_OTP_CHANNELS = ['whatsapp', 'sms'];
        usersSvc.getUserByPhoneNumber.mockResolvedValue(user);
        usersSvc.markPhoneAsVerified.mockResolvedValue();
        rolesSvc.getUserAccountsWithRoles.mockResolvedValue([
            { account: { _id: 'account-1', is_active: true }, role: 'admin' },
        ]);
        sessionsSvc.createSession.mockResolvedValue({
            session: { _id: 'session-1' },
            refreshToken: 'refresh-token',
        });
        jwt.generateAccessToken.mockReturnValue('access-token');
    });

    it('calls otpRequestsService.verifyOtp normally when bypass is disabled', async () => {
        otpSvc.verifyOtp.mockResolvedValue({ channel: 'sms' });

        await authService.verifyCode({
            phone_number: user.phone_number,
            purpose: 'login',
            code: '1234',
            ip: '203.0.113.1',
        });

        expect(otpSvc.verifyOtp).toHaveBeenCalledWith({
            phone_number: user.phone_number,
            purpose: 'login',
            code: '1234',
        });
    });

    it('rejects when OTP is wrong and bypass is disabled', async () => {
        otpSvc.verifyOtp.mockRejectedValue(new Error('otp_invalid'));

        await expect(
            authService.verifyCode({
                phone_number: user.phone_number,
                purpose: 'login',
                code: 'wrong',
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('otp_invalid');
    });
});

// ─── Test 2: bypass enabled + matching code → login succeeds ─────────────────
describe('OTP bypass enabled + correct bypass code', () => {
    let authService;

    beforeEach(() => {
        process.env.DEV_OTP_BYPASS_ENABLED = 'true';
        process.env.DEV_OTP_BYPASS_CODE = BYPASS_CODE;
        process.env.NODE_ENV = 'development';

        jest.resetModules();
        authService = require('../src/modules/auth/auth.service');

        // re-bind mocks after resetModules
        const otpSvc = require('../src/modules/otp_requests/otp_requests.service');
        const usersSvc = require('../src/modules/users/users.service');
        const sessionsSvc = require('../src/modules/sessions/sessions.service');
        const rolesSvc = require('../src/modules/user_roles/user_roles.service');
        const jwt = require('../src/utils/jwt');

        otpSvc.SUPPORTED_OTP_CHANNELS = ['whatsapp', 'sms'];
        usersSvc.getUserByPhoneNumber.mockResolvedValue(user);
        usersSvc.markPhoneAsVerified.mockResolvedValue();
        rolesSvc.getUserAccountsWithRoles.mockResolvedValue([
            { account: { _id: 'account-1', is_active: true }, role: 'admin' },
        ]);
        sessionsSvc.createSession.mockResolvedValue({
            session: { _id: 'session-1' },
            refreshToken: 'refresh-token',
        });
        jwt.generateAccessToken.mockReturnValue('access-token');
    });

    it('skips otpRequestsService.verifyOtp and returns a session', async () => {
        const otpSvc = require('../src/modules/otp_requests/otp_requests.service');

        const result = await authService.verifyCode({
            phone_number: user.phone_number,
            purpose: 'login',
            code: BYPASS_CODE,
        });

        expect(otpSvc.verifyOtp).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            refreshToken: 'refresh-token',
            accessToken: 'access-token',
        });
    });

    it('does not apply the dev OTP phone allowlist to bypass verification', async () => {
        process.env.DEV_APPROVED_OTP_PHONES = '+963990000000';

        const result = await authService.verifyCode({
            phone_number: user.phone_number,
            purpose: 'login',
            code: BYPASS_CODE,
        });

        expect(result).toMatchObject({
            refreshToken: 'refresh-token',
            accessToken: 'access-token',
        });
    });
});

// ─── Test 3: bypass enabled + wrong code → normal OTP validation applies ─────
describe('OTP bypass enabled + wrong code', () => {
    let authService;

    beforeEach(() => {
        process.env.DEV_OTP_BYPASS_ENABLED = 'true';
        process.env.DEV_OTP_BYPASS_CODE = BYPASS_CODE;
        process.env.NODE_ENV = 'development';

        jest.resetModules();
        authService = require('../src/modules/auth/auth.service');

        const usersSvc = require('../src/modules/users/users.service');
        const otpSvc = require('../src/modules/otp_requests/otp_requests.service');

        usersSvc.getUserByPhoneNumber.mockResolvedValue(user);
        otpSvc.verifyOtp.mockRejectedValue(new Error('otp_invalid'));
    });

    it('falls through to normal OTP verification when code does not match bypass', async () => {
        const otpSvc = require('../src/modules/otp_requests/otp_requests.service');

        await expect(
            authService.verifyCode({
                phone_number: user.phone_number,
                purpose: 'login',
                code: 'not-the-bypass-code',
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('otp_invalid');

        expect(otpSvc.verifyOtp).toHaveBeenCalled();
    });
});

// ─── Test 4: production + bypass enabled → startup validation fails ───────────
describe('validateDevBypassConfig startup guard', () => {
    it('throws when NODE_ENV=production and bypass is enabled', () => {
        process.env.DEV_OTP_BYPASS_ENABLED = 'true';
        process.env.NODE_ENV = 'production';

        jest.resetModules();
        const { validateDevBypassConfig } = require('../src/config/devBypass');

        expect(() => validateDevBypassConfig()).toThrow('[SECURITY]');
    });

    it('throws when NODE_ENV=production and the approved OTP phone list is set', () => {
        process.env.DEV_APPROVED_OTP_PHONES = '+963991234567';
        process.env.NODE_ENV = 'production';

        jest.resetModules();
        const { validateDevBypassConfig } = require('../src/config/devBypass');

        expect(() => validateDevBypassConfig()).toThrow('[SECURITY]');
    });

    it('throws when NODE_ENV=prod and the approved OTP phone list is set', () => {
        process.env.DEV_APPROVED_OTP_PHONES = '+963991234567';
        process.env.NODE_ENV = 'prod';

        jest.resetModules();
        const { validateDevBypassConfig } = require('../src/config/devBypass');

        expect(() => validateDevBypassConfig()).toThrow('[SECURITY]');
    });

    it('throws when NODE_ENV=production and DEV_RETURN_OTP_CODE=true', () => {
        process.env.DEV_RETURN_OTP_CODE = 'true';
        process.env.NODE_ENV = 'production';

        jest.resetModules();
        const { validateDevBypassConfig } = require('../src/config/devBypass');

        expect(() => validateDevBypassConfig()).toThrow('[SECURITY]');
    });

    it('throws when NODE_ENV=prod and DEV_RETURN_OTP_CODE=true', () => {
        process.env.DEV_RETURN_OTP_CODE = 'true';
        process.env.NODE_ENV = 'prod';

        jest.resetModules();
        const { validateDevBypassConfig } = require('../src/config/devBypass');

        expect(() => validateDevBypassConfig()).toThrow('[SECURITY]');
    });

    it('does not throw when NODE_ENV=development and DEV_RETURN_OTP_CODE=true', () => {
        process.env.DEV_RETURN_OTP_CODE = 'true';
        process.env.NODE_ENV = 'development';

        jest.resetModules();
        const { validateDevBypassConfig } = require('../src/config/devBypass');

        expect(() => validateDevBypassConfig()).not.toThrow();
    });

    it('does not throw when NODE_ENV=production and bypass is disabled', () => {
        process.env.NODE_ENV = 'production';

        jest.resetModules();
        const { validateDevBypassConfig } = require('../src/config/devBypass');

        expect(() => validateDevBypassConfig()).not.toThrow();
    });

    it('does not throw when NODE_ENV=development and bypass is enabled', () => {
        process.env.DEV_OTP_BYPASS_ENABLED = 'true';
        process.env.NODE_ENV = 'development';

        jest.resetModules();
        const { validateDevBypassConfig } = require('../src/config/devBypass');

        expect(() => validateDevBypassConfig()).not.toThrow();
    });
});

// ─── SHA-54 Fix-01: dev OTP bypass log safety ────────────────────────────────
//
// The dev OTP bypass branch in `authService.verifyCode` fires its
// `[DEV OTP BYPASS] Bypass used` log line BEFORE the active-account
// check. When a bypass user has no_account_access, SHA-54 collapses
// the failure into the generic `401 auth.invalid_credentials` response,
// so the bypass log is on a collapsed-failure path and must not carry
// the raw phone number, OTP code, or any other forbidden value.
describe('OTP bypass log safety (SHA-54)', () => {
    const PHONE = '+963991234567';
    let authService;
    let warnSpy;

    beforeEach(() => {
        process.env.DEV_OTP_BYPASS_ENABLED = 'true';
        process.env.DEV_OTP_BYPASS_CODE = BYPASS_CODE;
        process.env.NODE_ENV = 'development';

        jest.resetModules();
        authService = require('../src/modules/auth/auth.service');

        const otpSvc = require('../src/modules/otp_requests/otp_requests.service');
        const usersSvc = require('../src/modules/users/users.service');
        const sessionsSvc = require('../src/modules/sessions/sessions.service');
        const rolesSvc = require('../src/modules/user_roles/user_roles.service');
        const jwt = require('../src/utils/jwt');

        otpSvc.SUPPORTED_OTP_CHANNELS = ['whatsapp', 'sms'];
        usersSvc.getUserByPhoneNumber.mockResolvedValue(user);
        usersSvc.markPhoneAsVerified.mockResolvedValue();
        sessionsSvc.createSession.mockResolvedValue({
            session: { _id: 'session-1' },
            refreshToken: 'refresh-token',
        });
        jwt.generateAccessToken.mockReturnValue('access-token');

        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        warnSpy.mockRestore();
    });

    function joinAllWarnCalls() {
        return warnSpy.mock.calls.map((call) => JSON.stringify(call)).join('\n');
    }

    it('the bypass log line does not include the raw phone number on a happy-path bypass', async () => {
        const rolesSvc = require('../src/modules/user_roles/user_roles.service');
        rolesSvc.getUserAccountsWithRoles.mockResolvedValue([
            { account: { _id: 'account-1', is_active: true }, role: 'admin' },
        ]);

        await authService.verifyCode({
            phone_number: PHONE,
            purpose: 'login',
            code: BYPASS_CODE,
            ip: '203.0.113.1',
        });

        const corpus = joinAllWarnCalls();
        expect(corpus).toContain('[DEV OTP BYPASS]');
        expect(corpus).not.toContain(PHONE);
        expect(corpus).not.toContain(BYPASS_CODE);
    });

    it('the bypass log line does not include the raw phone number on the SHA-54 collapsed no_account_access path', async () => {
        const rolesSvc = require('../src/modules/user_roles/user_roles.service');
        // Empty memberships → service throws no_account_access, which
        // the controller collapses into the generic 401. The bypass log
        // fires before this throw, so it lives on a collapsed-failure
        // path.
        rolesSvc.getUserAccountsWithRoles.mockResolvedValue([]);

        await expect(
            authService.verifyCode({
                phone_number: PHONE,
                purpose: 'login',
                code: BYPASS_CODE,
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('no_account_access');

        const corpus = joinAllWarnCalls();
        expect(corpus).toContain('[DEV OTP BYPASS]');
        expect(corpus).not.toContain(PHONE);
        expect(corpus).not.toContain(BYPASS_CODE);
    });
});
