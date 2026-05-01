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
    linkVerifiedUserToContactsByPhone: jest.fn().mockResolvedValue({ matched_count: 0, modified_count: 0 }),
}));

jest.mock('../src/utils/jwt', () => ({
    generateAccessToken: jest.fn(),
}));

const authService = require('../src/modules/auth/auth.service');
const otpRequestsService = require('../src/modules/otp_requests/otp_requests.service');
const usersService = require('../src/modules/users/users.service');
const sessionsService = require('../src/modules/sessions/sessions.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');
const { generateAccessToken } = require('../src/utils/jwt');

describe('auth.service verifyCode', () => {
    const user = {
        _id: 'user-1',
        phone_number: '+963991234567',
    };

    beforeEach(() => {
        jest.clearAllMocks();

        usersService.getUserByPhoneNumber.mockResolvedValue(user);
        otpRequestsService.verifyOtp.mockResolvedValue({ channel: 'sms' });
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
        });

        expect(usersService.markPhoneAsVerified).toHaveBeenCalledWith(user._id);
        expect(sessionsService.createSession).toHaveBeenCalledWith({
            user_id: user._id,
            login_method: 'sms_otp',
        });
        expect(generateAccessToken).toHaveBeenCalledWith({ user_id: user._id });
        expect(result).toMatchObject({
            refreshToken: 'refresh-token',
            accessToken: 'access-token',
        });
    });

    it('creates a session with whatsapp_otp when OTP channel is whatsapp', async () => {
        mockActiveAccountAccess();
        otpRequestsService.verifyOtp.mockResolvedValue({ channel: 'whatsapp' });

        await authService.verifyCode({
            phone_number: user.phone_number,
            purpose: 'login',
            code: '123456',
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
            })
        ).rejects.toThrow('validation.channel_invalid');

        expect(usersService.markPhoneAsVerified).not.toHaveBeenCalled();
        expect(sessionsService.createSession).not.toHaveBeenCalled();
        expect(generateAccessToken).not.toHaveBeenCalled();
    });
});