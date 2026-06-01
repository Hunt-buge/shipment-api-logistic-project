jest.mock('ioredis', () => require('ioredis-mock'));

jest.mock('../src/modules/otp_requests/otp_requests.service', () => ({
    createOtpRequest: jest.fn(),
    verifyOtp: jest.fn(),
    invalidateOtpRequest: jest.fn(),
}));

jest.mock('../src/integrations/bird/bird.service', () => ({
    sendAuthOtp: jest.fn(),
}));

jest.mock('../src/modules/users/users.service', () => ({
    getUserByPhoneNumber: jest.fn(),
    markPhoneAsVerified: jest.fn(),
    getUserById: jest.fn(),
}));

jest.mock('../src/modules/sessions/sessions.service', () => ({
    createSession: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.service', () => {
    const actual = jest.requireActual('../src/modules/user_roles/user_roles.service');
    return {
        ...actual,
        getUserAccountsWithRoles: jest.fn(),
    };
});

jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRolesByUserId: jest.fn(),
}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    linkVerifiedUserToContactsByPhone: jest.fn().mockResolvedValue({ matched_count: 0, modified_count: 0 }),
}));

jest.mock('../src/utils/jwt', () => ({
    generateAccessToken: jest.fn(),
}));

const mongoose = require('mongoose');
const { flushTestRedis } = require('./helpers/redisMock');
const authService = require('../src/modules/auth/auth.service');
const otpRequestsService = require('../src/modules/otp_requests/otp_requests.service');
const birdService = require('../src/integrations/bird/bird.service');
const usersService = require('../src/modules/users/users.service');
const sessionsService = require('../src/modules/sessions/sessions.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');
const accountsController = require('../src/modules/accounts/accounts.controller');
const { resolveCapabilities } = require('../src/modules/capabilities/capabilities.service');
const { generateAccessToken } = require('../src/utils/jwt');
const {
    OTP_CHANNEL_WHATSAPP,
    OTP_CHANNEL_SMS,
} = require('../src/modules/otp_requests/otp_requests.constants');

describe('auth.service requestCode', () => {
    const previousApprovedPhones = process.env.DEV_APPROVED_OTP_PHONES;

    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        delete process.env.DEV_APPROVED_OTP_PHONES;
        otpRequestsService.createOtpRequest.mockResolvedValue({
            otpRequest: {
                _id: 'otp-1',
                phone_number: '+963991234567',
                channel: OTP_CHANNEL_WHATSAPP,
                purpose: 'login',
            },
            code: '1234',
        });
        birdService.sendAuthOtp.mockResolvedValue({
            provider_message_id: 'bird-msg-1',
            provider_status: 'accepted',
        });
    });

    afterAll(() => {
        if (previousApprovedPhones === undefined) {
            delete process.env.DEV_APPROVED_OTP_PHONES;
        } else {
            process.env.DEV_APPROVED_OTP_PHONES = previousApprovedPhones;
        }
    });

    it('creates a WhatsApp OTP request and sends it through Bird', async () => {
        const result = await authService.requestCode({
            phone_number: '0991234567',
            channel: OTP_CHANNEL_WHATSAPP,
            purpose: 'login',
            ip: '203.0.113.1',
        });

        expect(otpRequestsService.createOtpRequest).toHaveBeenCalledWith({
            phone_number: '+963991234567',
            channel: OTP_CHANNEL_WHATSAPP,
            purpose: 'login',
        });
        expect(birdService.sendAuthOtp).toHaveBeenCalledWith({
            destination_phone: '+963991234567',
            otp_code: '1234',
        });
        expect(result.code).toBe('1234');
    });

    it('returns the login resend wait on a successful login request-code', async () => {
        const result = await authService.requestCode({
            phone_number: '0991234567',
            channel: OTP_CHANNEL_WHATSAPP,
            purpose: 'login',
            ip: '203.0.113.1',
        });

        expect(result.resendAfterSeconds).toBe(authService._testing.LOGIN_RESEND_COOLDOWN_SECONDS);
        expect(result.resendAfterSeconds).toBe(60);
    });

    it('does not return a resend wait for non-login purposes', async () => {
        const result = await authService.requestCode({
            phone_number: '0991234567',
            channel: OTP_CHANNEL_WHATSAPP,
            purpose: 'verify_phone',
            ip: '203.0.113.1',
        });

        expect(result.resendAfterSeconds).toBeUndefined();
    });

    it('rejects SMS request-code before OTP creation and does not call Bird', async () => {
        await expect(
            authService.requestCode({
                phone_number: '+963991234567',
                channel: OTP_CHANNEL_SMS,
                purpose: 'login',
            })
        ).rejects.toThrow('otp_delivery_channel_unavailable');

        expect(otpRequestsService.createOtpRequest).not.toHaveBeenCalled();
        expect(birdService.sendAuthOtp).not.toHaveBeenCalled();
    });

    it('creates the OTP but skips Bird and still succeeds when the phone is not in the dev allowlist', async () => {
        process.env.DEV_APPROVED_OTP_PHONES = '+963991111111,+963992222222';

        const result = await authService.requestCode({
            phone_number: '+963991234567',
            channel: OTP_CHANNEL_WHATSAPP,
            purpose: 'login',
            ip: '203.0.113.1',
        });

        expect(otpRequestsService.createOtpRequest).toHaveBeenCalledWith({
            phone_number: '+963991234567',
            channel: OTP_CHANNEL_WHATSAPP,
            purpose: 'login',
        });
        expect(birdService.sendAuthOtp).not.toHaveBeenCalled();
        expect(result.code).toBe('1234');
    });

    it('allows a WhatsApp phone when its normalized value is in the dev allowlist', async () => {
        process.env.DEV_APPROVED_OTP_PHONES = '+963991234567';

        await authService.requestCode({
            phone_number: '0991234567',
            channel: OTP_CHANNEL_WHATSAPP,
            purpose: 'login',
            ip: '203.0.113.1',
        });

        expect(otpRequestsService.createOtpRequest).toHaveBeenCalledWith({
            phone_number: '+963991234567',
            channel: OTP_CHANNEL_WHATSAPP,
            purpose: 'login',
        });
        expect(birdService.sendAuthOtp).toHaveBeenCalled();
    });

    it('invalidates the created OTP and rethrows the stable error when Bird delivery fails', async () => {
        birdService.sendAuthOtp.mockRejectedValue(new Error('bird_otp_send_failed'));

        await expect(
            authService.requestCode({
                phone_number: '+963991234567',
                channel: OTP_CHANNEL_WHATSAPP,
                purpose: 'login',
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('bird_otp_send_failed');

        expect(otpRequestsService.createOtpRequest).toHaveBeenCalled();
        expect(birdService.sendAuthOtp).toHaveBeenCalled();
        expect(otpRequestsService.invalidateOtpRequest).toHaveBeenCalledWith('otp-1');

        const createOrder = otpRequestsService.createOtpRequest.mock.invocationCallOrder[0];
        const invalidateOrder = otpRequestsService.invalidateOtpRequest.mock.invocationCallOrder[0];
        expect(invalidateOrder).toBeGreaterThan(createOrder);
    });

    it('rejects invalid request fields before OTP creation', async () => {
        await expect(
            authService.requestCode({
                phone_number: 'not-a-phone',
                channel: OTP_CHANNEL_WHATSAPP,
                purpose: 'login',
            })
        ).rejects.toThrow('validation.phone_number_invalid');

        await expect(
            authService.requestCode({
                phone_number: '+963991234567',
                channel: 'voice',
                purpose: 'login',
            })
        ).rejects.toThrow('validation.channel_invalid');

        await expect(
            authService.requestCode({
                phone_number: '+963991234567',
                channel: OTP_CHANNEL_WHATSAPP,
                purpose: 'unknown',
            })
        ).rejects.toThrow('validation.otp_purpose_invalid');

        expect(otpRequestsService.createOtpRequest).not.toHaveBeenCalled();
        expect(birdService.sendAuthOtp).not.toHaveBeenCalled();
    });
});

describe('auth.service verifyCode', () => {
    const user = {
        _id: 'user-1',
        phone_number: '+963991234567',
        is_active: true,
    };

    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();

        usersService.getUserByPhoneNumber.mockResolvedValue(user);
        otpRequestsService.verifyOtp.mockResolvedValue({ channel: OTP_CHANNEL_SMS });
        sessionsService.createSession.mockResolvedValue({
            session: { _id: 'session-1' },
            refreshToken: 'refresh-token',
        });
        generateAccessToken.mockReturnValue('access-token');
    });

    function mockActiveAccountAccess() {
        userRolesService.getUserAccountsWithRoles.mockResolvedValue([
            {
                account: {
                    _id: 'account-1',
                    is_active: true,
                },
                role: 'admin',
            },
        ]);
    }

    it('rejects login when user only has inactive account associations, but still verifies phone identity-level', async () => {
        userRolesService.getUserAccountsWithRoles.mockResolvedValue([
            {
                account: {
                    _id: 'account-1',
                    is_active: false,
                },
                role: 'admin',
            },
        ]);

        await expect(
            authService.verifyCode({
                phone_number: user.phone_number,
                purpose: 'login',
                code: '123456',
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('no_account_access');

        // markPhoneAsVerified is identity-level and must run regardless of
        // account access. Session and access token must NOT be issued.
        expect(usersService.markPhoneAsVerified).toHaveBeenCalledWith(user._id);
        expect(sessionsService.createSession).not.toHaveBeenCalled();
        expect(generateAccessToken).not.toHaveBeenCalled();
    });

    it('creates a session with channel-based login_method when user has an active account', async () => {
        mockActiveAccountAccess();

        const result = await authService.verifyCode({
            phone_number: user.phone_number,
            purpose: 'login',
            code: '123456',
            ip: '203.0.113.1',
        });

        expect(usersService.markPhoneAsVerified).toHaveBeenCalledWith(user._id);
        expect(sessionsService.createSession).toHaveBeenCalledWith({
            user_id: user._id,
            login_method: 'sms_otp',
        });
        // SHA-51: login mint carries the freshly persisted session
        // id so future bound logout can assert exact same-session
        // ownership.
        expect(generateAccessToken).toHaveBeenCalledWith({
            user_id: user._id,
            session_id: 'session-1',
        });
        expect(result).toMatchObject({
            refreshToken: 'refresh-token',
            accessToken: 'access-token',
        });
    });

    it('creates a session with whatsapp_otp when OTP channel is whatsapp', async () => {
        mockActiveAccountAccess();
        otpRequestsService.verifyOtp.mockResolvedValue({ channel: OTP_CHANNEL_WHATSAPP });

        await authService.verifyCode({
            phone_number: user.phone_number,
            purpose: 'login',
            code: '123456',
            ip: '203.0.113.1',
        });

        expect(sessionsService.createSession).toHaveBeenCalledWith({
            user_id: user._id,
            login_method: 'whatsapp_otp',
        });
    });

    it('does not create a session when verified OTP channel is unsupported', async () => {
        mockActiveAccountAccess();
        otpRequestsService.verifyOtp.mockResolvedValue({ channel: 'voice' });

        await expect(
            authService.verifyCode({
                phone_number: user.phone_number,
                purpose: 'login',
                code: '123456',
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('validation.channel_invalid');

        expect(usersService.markPhoneAsVerified).not.toHaveBeenCalled();
        expect(sessionsService.createSession).not.toHaveBeenCalled();
        expect(generateAccessToken).not.toHaveBeenCalled();
    });

    // SHA-55: a globally deactivated user (`users.is_active=false`)
    // collapses into the same `user_not_found` branch as an unknown
    // phone so the controller's enumeration-resistant invalid_otp_code
    // response covers both. No session is created, no access token is
    // minted, no phone-verification side effect runs, and the OTP is
    // never verified.
    it('rejects an OTP login for an inactive user with no session, no token, no phone verify, no OTP check', async () => {
        usersService.getUserByPhoneNumber.mockResolvedValue({ ...user, is_active: false });

        await expect(
            authService.verifyCode({
                phone_number: user.phone_number,
                purpose: 'login',
                code: '123456',
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('user_not_found');

        expect(otpRequestsService.verifyOtp).not.toHaveBeenCalled();
        expect(usersService.markPhoneAsVerified).not.toHaveBeenCalled();
        expect(sessionsService.createSession).not.toHaveBeenCalled();
        expect(generateAccessToken).not.toHaveBeenCalled();
    });
});

describe('auth.service getMe', () => {
    const USER = {
        _id: 'user-1',
        phone_number: '+963991234567',
        is_phone_verified: true,
        email: 'a@example.com',
        is_email_verified: false,
        first_name: 'Layla',
        last_name: 'Hassan',
        is_active: true,
    };

    function buildAccount(overrides = {}) {
        return {
            _id: 'account-1',
            name: 'Acme',
            account_type: 'logistics',
            is_active: true,
            ...overrides,
        };
    }

    function buildUserRoleRow(overrides = {}) {
        return {
            _id: 'ur-1',
            role: 'admin',
            is_active: true,
            account_id: buildAccount(),
            default_location_id: null,
            created_at: new Date('2025-01-01T00:00:00.000Z'),
            ...overrides,
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        usersService.getUserById.mockResolvedValue(USER);
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([]);
    });

    it('throws user_not_found when the user does not exist', async () => {
        usersService.getUserById.mockResolvedValue(null);

        await expect(authService.getMe({ user_id: 'missing' })).rejects.toThrow('user_not_found');
    });

    // SHA-55: foreground/resume revalidation on portal and mobile
    // depends on `/auth/me` failing closed for a user whose
    // `users.is_active` has flipped to `false` during the access-token
    // lifetime. The service throws the existing `user_not_found`
    // domain error so the controller's response shape is unchanged.
    it('throws user_not_found when the user exists but is_active=false (no membership lookup runs)', async () => {
        usersService.getUserById.mockResolvedValue({ ...USER, is_active: false });

        await expect(authService.getMe({ user_id: USER._id })).rejects.toThrow('user_not_found');
        expect(userRolesRepository.findUserRolesByUserId).not.toHaveBeenCalled();
    });

    it('returns only user, memberships, and active_membership; no accounts/active_account/roles', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([buildUserRoleRow()]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(Object.keys(result).sort()).toEqual(['active_membership', 'memberships', 'user']);
        expect(result).not.toHaveProperty('accounts');
        expect(result).not.toHaveProperty('active_account');
        expect(result).not.toHaveProperty('roles');
        expect(result.user).toEqual({
            id: USER._id,
            phone_number: USER.phone_number,
            is_phone_verified: USER.is_phone_verified,
            email: USER.email,
            is_email_verified: USER.is_email_verified,
            first_name: USER.first_name,
            last_name: USER.last_name,
            is_active: USER.is_active,
        });
    });

    it('emits first_name and last_name as null for a user whose name is not set', async () => {
        usersService.getUserById.mockResolvedValue({
            ...USER,
            first_name: undefined,
            last_name: undefined,
        });
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([buildUserRoleRow()]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.user.first_name).toBeNull();
        expect(result.user.last_name).toBeNull();
    });

    it('emits account_type_display alongside the raw account_type, localized by request locale', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([buildUserRoleRow()]);

        const en = await authService.getMe({ user_id: USER._id, locale: 'en' });
        expect(en.memberships[0].account.account_type).toBe('logistics');
        expect(en.memberships[0].account.account_type_display).toEqual({ key: 'logistics', label: 'Logistics' });

        const ar = await authService.getMe({ user_id: USER._id, locale: 'ar' });
        expect(ar.memberships[0].account.account_type).toBe('logistics');
        expect(ar.memberships[0].account.account_type_display).toEqual({ key: 'logistics', label: 'لوجستي' });
    });

    it('emits role_display alongside the raw role, localized by request locale, with raw role unchanged', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([buildUserRoleRow({ role: 'admin' })]);

        const en = await authService.getMe({ user_id: USER._id, locale: 'en' });
        expect(en.memberships[0].role).toBe('admin');
        expect(en.memberships[0].role_display).toEqual({ key: 'admin', label: 'Admin' });
        // active_membership carries the same DisplayValue.
        expect(en.active_membership.role_display).toEqual({ key: 'admin', label: 'Admin' });

        const ar = await authService.getMe({ user_id: USER._id, locale: 'ar' });
        expect(ar.memberships[0].role).toBe('admin');
        expect(ar.memberships[0].role_display).toEqual({ key: 'admin', label: 'مدير' });
    });

    it('collapses three duplicate role rows on the same account to exactly one membership', async () => {
        const accountDoc = buildAccount({ _id: 'account-1', name: 'Acme' });
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ _id: 'ur-driver', role: 'driver', account_id: accountDoc }),
            buildUserRoleRow({ _id: 'ur-ops', role: 'operations', account_id: accountDoc }),
            buildUserRoleRow({ _id: 'ur-admin', role: 'admin', account_id: accountDoc }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships).toHaveLength(1);
        expect(result.memberships[0].account.id).toBe('account-1');
    });

    it('selects role by priority admin > operations > driver on duplicate same-account rows', async () => {
        const accountDoc = buildAccount({ _id: 'account-1' });

        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ _id: 'ur-driver', role: 'driver', account_id: accountDoc }),
            buildUserRoleRow({ _id: 'ur-ops', role: 'operations', account_id: accountDoc }),
            buildUserRoleRow({ _id: 'ur-admin', role: 'admin', account_id: accountDoc }),
        ]);
        let result = await authService.getMe({ user_id: USER._id });
        expect(result.memberships[0].role).toBe('admin');
        expect(result.memberships[0].id).toBe('ur-admin');

        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ _id: 'ur-driver', role: 'driver', account_id: accountDoc }),
            buildUserRoleRow({ _id: 'ur-ops', role: 'operations', account_id: accountDoc }),
        ]);
        result = await authService.getMe({ user_id: USER._id });
        expect(result.memberships[0].role).toBe('operations');
        expect(result.memberships[0].id).toBe('ur-ops');

        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ _id: 'ur-driver', role: 'driver', account_id: accountDoc }),
        ]);
        result = await authService.getMe({ user_id: USER._id });
        expect(result.memberships[0].role).toBe('driver');
        expect(result.memberships[0].id).toBe('ur-driver');
    });

    it('tie-breaks same-role duplicates by oldest created_at, then smallest _id', async () => {
        const accountDoc = buildAccount({ _id: 'account-1' });

        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                _id: 'ur-newer',
                role: 'admin',
                account_id: accountDoc,
                created_at: new Date('2025-06-01T00:00:00.000Z'),
            }),
            buildUserRoleRow({
                _id: 'ur-older',
                role: 'admin',
                account_id: accountDoc,
                created_at: new Date('2025-01-01T00:00:00.000Z'),
            }),
        ]);

        let result = await authService.getMe({ user_id: USER._id });
        expect(result.memberships[0].id).toBe('ur-older');

        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                _id: 'ur-bbb',
                role: 'admin',
                account_id: accountDoc,
                created_at: new Date('2025-01-01T00:00:00.000Z'),
            }),
            buildUserRoleRow({
                _id: 'ur-aaa',
                role: 'admin',
                account_id: accountDoc,
                created_at: new Date('2025-01-01T00:00:00.000Z'),
            }),
        ]);

        result = await authService.getMe({ user_id: USER._id });
        expect(result.memberships[0].id).toBe('ur-aaa');
    });

    it('sets active_membership to the only selectable membership when exactly one exists', async () => {
        const accountDoc = buildAccount({ _id: 'account-1' });
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ _id: 'ur-1', role: 'admin', account_id: accountDoc }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.active_membership).not.toBeNull();
        expect(result.active_membership.id).toBe('ur-1');
        expect(result.active_membership).toBe(result.memberships[0]);
    });

    it('sets active_membership to null when two selectable memberships exist', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                _id: 'ur-1',
                role: 'admin',
                account_id: buildAccount({ _id: 'account-1', name: 'Acme' }),
            }),
            buildUserRoleRow({
                _id: 'ur-2',
                role: 'driver',
                account_id: buildAccount({ _id: 'account-2', name: 'Beta' }),
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships).toHaveLength(2);
        expect(result.active_membership).toBeNull();
    });

    it('keeps inactive-account membership in memberships but not selectable for active_membership', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                _id: 'ur-active',
                role: 'admin',
                account_id: buildAccount({ _id: 'account-active', name: 'Active', is_active: true }),
            }),
            buildUserRoleRow({
                _id: 'ur-inactive',
                role: 'admin',
                account_id: buildAccount({ _id: 'account-inactive', name: 'Inactive', is_active: false }),
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships).toHaveLength(2);
        const accountIds = result.memberships.map((m) => m.account.id);
        expect(accountIds).toEqual(expect.arrayContaining(['account-active', 'account-inactive']));
        expect(result.active_membership).not.toBeNull();
        expect(result.active_membership.id).toBe('ur-active');
    });

    it('keeps inactive membership (is_active=false) in the list but not selectable for active_membership', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                _id: 'ur-disabled',
                role: 'admin',
                is_active: false,
                account_id: buildAccount({ _id: 'account-1', is_active: true }),
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships).toHaveLength(1);
        expect(result.memberships[0].is_active).toBe(false);
        expect(result.active_membership).toBeNull();
    });

    it('maps default_location with nested destination when both are populated', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                default_location_id: {
                    _id: 'loc-1',
                    name: 'Damascus HQ',
                    name_ar: 'دمشق',
                    is_active: true,
                    destination_id: {
                        _id: 'dest-1',
                        name: 'Damascus',
                        name_ar: 'دمشق',
                        type: 'city',
                        is_active: true,
                    },
                },
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships[0].default_location).toEqual({
            id: 'loc-1',
            name: 'Damascus HQ',
            name_ar: 'دمشق',
            is_active: true,
            destination: {
                id: 'dest-1',
                name: 'Damascus',
                name_ar: 'دمشق',
                type: 'city',
                is_active: true,
            },
        });
    });

    it('omits destination from default_location when destination_id is unpopulated', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                default_location_id: {
                    _id: 'loc-1',
                    name: 'Damascus HQ',
                    name_ar: 'دمشق',
                    is_active: true,
                    destination_id: null,
                },
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships[0].default_location).toEqual({
            id: 'loc-1',
            name: 'Damascus HQ',
            name_ar: 'دمشق',
            is_active: true,
        });
        expect(result.memberships[0].default_location).not.toHaveProperty('destination');
    });

    it('returns null default_location when the user_role row has none', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ default_location_id: null }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships[0].default_location).toBeNull();
    });

    it('skips rows whose account did not populate (orphan account)', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ _id: 'ur-orphan', account_id: null }),
            buildUserRoleRow({ _id: 'ur-ok', account_id: buildAccount({ _id: 'account-ok' }) }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships).toHaveLength(1);
        expect(result.memberships[0].id).toBe('ur-ok');
    });

    it('skips rows whose account_id is an unpopulated Mongoose ObjectId ref', async () => {
        const unpopulatedAccountId = new mongoose.Types.ObjectId();
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ _id: 'ur-objectid', account_id: unpopulatedAccountId }),
            buildUserRoleRow({ _id: 'ur-ok', account_id: buildAccount({ _id: 'account-ok' }) }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships).toHaveLength(1);
        expect(result.memberships[0].id).toBe('ur-ok');
    });

    it('returns default_location: null when default_location_id is an unpopulated ObjectId', async () => {
        const unpopulatedLocationId = new mongoose.Types.ObjectId();
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ default_location_id: unpopulatedLocationId }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships).toHaveLength(1);
        expect(result.memberships[0].default_location).toBeNull();
    });

    it('omits destination when destination_id on a populated location is an unpopulated ObjectId', async () => {
        const unpopulatedDestinationId = new mongoose.Types.ObjectId();
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                default_location_id: {
                    _id: 'loc-1',
                    name: 'Damascus HQ',
                    name_ar: 'دمشق',
                    is_active: true,
                    destination_id: unpopulatedDestinationId,
                },
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships[0].default_location).toEqual({
            id: 'loc-1',
            name: 'Damascus HQ',
            name_ar: 'دمشق',
            is_active: true,
        });
        expect(result.memberships[0].default_location).not.toHaveProperty('destination');
    });

    it('omits destination when destination_id is a partial object missing name', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                default_location_id: {
                    _id: 'loc-1',
                    name: 'Damascus HQ',
                    name_ar: 'دمشق',
                    is_active: true,
                    destination_id: { _id: 'dest-partial', type: 'city' },
                },
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships[0].default_location).toEqual({
            id: 'loc-1',
            name: 'Damascus HQ',
            name_ar: 'دمشق',
            is_active: true,
        });
        expect(result.memberships[0].default_location).not.toHaveProperty('destination');
    });

    it('orders memberships by account.name then account.id', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                _id: 'ur-z',
                account_id: buildAccount({ _id: 'account-z', name: 'Zeta' }),
            }),
            buildUserRoleRow({
                _id: 'ur-a',
                account_id: buildAccount({ _id: 'account-a', name: 'Alpha' }),
            }),
            buildUserRoleRow({
                _id: 'ur-m1',
                account_id: buildAccount({ _id: 'account-m-bbb', name: 'Mid' }),
            }),
            buildUserRoleRow({
                _id: 'ur-m2',
                account_id: buildAccount({ _id: 'account-m-aaa', name: 'Mid' }),
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        const names = result.memberships.map((m) => m.account.name);
        const ids = result.memberships.map((m) => m.account.id);
        expect(names).toEqual(['Alpha', 'Mid', 'Mid', 'Zeta']);
        expect(ids[1]).toBe('account-m-aaa');
        expect(ids[2]).toBe('account-m-bbb');
    });

    it('attaches server-resolved capabilities to every membership and to active_membership', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                _id: 'ur-1',
                role: 'admin',
                account_id: buildAccount({ _id: 'account-1', account_type: 'logistics' }),
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        const expected = resolveCapabilities({
            account: { account_type: 'logistics' },
            membership: { role: 'admin' },
        });
        expect(result.memberships[0].capabilities).toEqual(expected);
        expect(result.active_membership.capabilities).toEqual(expected);
        // The single source of truth grants admin-on-logistics the full set.
        expect(result.memberships[0].capabilities['account.manage']).toBe(true);
    });

    it('returns capabilities equal to GET /accounts/context/current for the same account/role', async () => {
        const accountDoc = buildAccount({ _id: 'account-1', account_type: 'logistics' });
        const userRoleDoc = buildUserRoleRow({ _id: 'ur-1', role: 'operations', account_id: accountDoc });
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([userRoleDoc]);

        const me = await authService.getMe({ user_id: USER._id });

        // Drive the account-context controller with the same account/role and
        // capture its JSON body. Both endpoints call resolveCapabilities with
        // the same inputs, so the capability bags must be byte-equal.
        let contextBody;
        const res = {
            status: () => ({ json: (body) => { contextBody = body; } }),
        };
        await accountsController.getAccountContext(
            { account: accountDoc, activeMembership: userRoleDoc },
            res,
        );

        expect(me.memberships[0].capabilities).toEqual(contextBody.data.capabilities);
    });

    it('fail-closed: an unknown account_type/role yields an all-denied capability bag', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                _id: 'ur-1',
                role: 'admin',
                account_id: buildAccount({ _id: 'account-1', account_type: 'not_a_real_type' }),
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        const caps = result.memberships[0].capabilities;
        expect(Object.keys(caps).length).toBeGreaterThan(0);
        expect(Object.values(caps).every((granted) => granted === false)).toBe(true);
    });

    it('emits default_location_id as the bare location id when a location is populated', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({
                default_location_id: {
                    _id: 'loc-1',
                    name: 'Damascus HQ',
                    name_ar: 'دمشق',
                    is_active: true,
                    destination_id: null,
                },
            }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        // The bare id comes from the persisted default_location_id authority,
        // and is also surfaced on active_membership.
        expect(result.memberships[0].default_location_id).toBe('loc-1');
        expect(result.active_membership.default_location_id).toBe('loc-1');
        // The hydrated alias remains an object.
        expect(result.memberships[0].default_location.id).toBe('loc-1');
    });

    it('emits default_location_id as null when the membership has no default location', async () => {
        userRolesRepository.findUserRolesByUserId.mockResolvedValue([
            buildUserRoleRow({ default_location_id: null }),
        ]);

        const result = await authService.getMe({ user_id: USER._id });

        expect(result.memberships[0].default_location_id).toBeNull();
        expect(result.memberships[0].default_location).toBeNull();
    });

    it('does not derive default_location_id from a hydrated default_location alias that lacks the bare authority', async () => {
        // A membership that carries only a display alias (no persisted bare
        // default_location_id) must report default_location_id null — the
        // authority is the bare field, never the alias's id. Inject the
        // membership directly so the alias and bare authority can diverge.
        const aliasOnlyMembership = {
            id: 'ur-1',
            account: {
                id: 'account-1',
                name: 'Acme',
                account_type: 'logistics',
                account_type_display: { key: 'logistics', label: 'Logistics' },
                is_active: true,
            },
            role: 'admin',
            is_active: true,
            default_location_id: null,
            default_location: { id: 'loc-1', name: 'Damascus HQ', name_ar: 'دمشق', is_active: true },
        };
        const spy = jest
            .spyOn(userRolesService, 'getUserMemberships')
            .mockResolvedValue([aliasOnlyMembership]);

        try {
            const result = await authService.getMe({ user_id: USER._id });

            // Bare authority is absent → null, even though the alias is populated.
            expect(result.memberships[0].default_location_id).toBeNull();
            expect(result.active_membership.default_location_id).toBeNull();
            // The hydrated alias is still surfaced for display.
            expect(result.memberships[0].default_location).toEqual(aliasOnlyMembership.default_location);
        } finally {
            spy.mockRestore();
        }
    });
});
