jest.mock('ioredis', () => require('ioredis-mock'));

jest.mock('../src/modules/otp_requests/otp_requests.service', () => ({
    SUPPORTED_OTP_CHANNELS: ['whatsapp', 'sms'],
    verifyOtp: jest.fn(),
}));

jest.mock('../src/modules/users/users.service', () => ({
    getUserByPhoneNumber: jest.fn(),
    markPhoneAsVerified: jest.fn(),
    getUserById: jest.fn(),
}));

jest.mock('../src/modules/sessions/sessions.service', () => ({
    createSession: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.service', () => ({
    getUserAccountsWithRoles: jest.fn(),
}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    linkVerifiedUserToContactsByPhone: jest.fn(),
}));

jest.mock('../src/utils/jwt', () => ({
    generateAccessToken: jest.fn(),
}));

const { flushTestRedis } = require('./helpers/redisMock');
const authService = require('../src/modules/auth/auth.service');
const otpRequestsService = require('../src/modules/otp_requests/otp_requests.service');
const usersService = require('../src/modules/users/users.service');
const sessionsService = require('../src/modules/sessions/sessions.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');
const contactsService = require('../src/modules/contacts/contacts.service');
const { generateAccessToken } = require('../src/utils/jwt');

const USER = {
    _id: 'user-1',
    phone_number: '+963991234567',
    is_phone_verified: false,
    is_active: true,
};

const VERIFIED_USER = {
    ...USER,
    is_phone_verified: true,
};

describe('auth.service verifyCode → contact linking integration', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        await flushTestRedis();
        usersService.getUserByPhoneNumber.mockResolvedValue(USER);
        usersService.markPhoneAsVerified.mockResolvedValue(VERIFIED_USER);
        otpRequestsService.verifyOtp.mockResolvedValue({ channel: 'sms' });
        sessionsService.createSession.mockResolvedValue({
            session: { _id: 'session-1' },
            refreshToken: 'refresh-token',
        });
        generateAccessToken.mockReturnValue('access-token');
        userRolesService.getUserAccountsWithRoles.mockResolvedValue([
            { account: { _id: 'account-1', is_active: true }, role: 'admin' },
        ]);
        contactsService.linkVerifiedUserToContactsByPhone.mockResolvedValue({
            matched_count: 0,
            modified_count: 0,
        });
    });

    it('invokes contact linking with the verified user after OTP verification', async () => {
        await authService.verifyCode({
            phone_number: USER.phone_number,
            purpose: 'login',
            code: '123456',
            ip: '203.0.113.1',
        });

        expect(contactsService.linkVerifiedUserToContactsByPhone).toHaveBeenCalledTimes(1);
        const arg = contactsService.linkVerifiedUserToContactsByPhone.mock.calls[0][0];
        expect(String(arg._id)).toBe(USER._id);
        expect(arg.is_phone_verified).toBe(true);
    });

    it('does not abort login when contact linking fails', async () => {
        contactsService.linkVerifiedUserToContactsByPhone.mockRejectedValue(new Error('boom'));
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        const result = await authService.verifyCode({
            phone_number: USER.phone_number,
            purpose: 'login',
            code: '123456',
            ip: '203.0.113.1',
        });

        expect(result).toMatchObject({
            refreshToken: 'refresh-token',
            accessToken: 'access-token',
        });
        expect(sessionsService.createSession).toHaveBeenCalled();
        errorSpy.mockRestore();
    });

    it('does not invoke contact linking when OTP verification fails', async () => {
        otpRequestsService.verifyOtp.mockRejectedValue(new Error('auth.invalid_otp_code'));

        await expect(
            authService.verifyCode({
                phone_number: USER.phone_number,
                purpose: 'login',
                code: 'wrong',
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('auth.invalid_otp_code');

        expect(contactsService.linkVerifiedUserToContactsByPhone).not.toHaveBeenCalled();
    });

    it('still invokes contact linking and marks phone verified when user has no active account', async () => {
        // Identity-level work: even with no account access, OTP success must
        // mark the phone verified and run contact linking. The session must
        // not be created.
        userRolesService.getUserAccountsWithRoles.mockResolvedValue([
            { account: { _id: 'account-1', is_active: false }, role: 'admin' },
        ]);

        await expect(
            authService.verifyCode({
                phone_number: USER.phone_number,
                purpose: 'login',
                code: '123456',
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('no_account_access');

        expect(usersService.markPhoneAsVerified).toHaveBeenCalledWith(USER._id);
        expect(contactsService.linkVerifiedUserToContactsByPhone).toHaveBeenCalledTimes(1);
        expect(sessionsService.createSession).not.toHaveBeenCalled();
    });

    it('still invokes contact linking when user has no account roles at all', async () => {
        userRolesService.getUserAccountsWithRoles.mockResolvedValue([]);

        await expect(
            authService.verifyCode({
                phone_number: USER.phone_number,
                purpose: 'login',
                code: '123456',
                ip: '203.0.113.1',
            })
        ).rejects.toThrow('no_account_access');

        expect(contactsService.linkVerifiedUserToContactsByPhone).toHaveBeenCalledTimes(1);
    });
});

