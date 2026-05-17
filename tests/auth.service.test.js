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
const birdService = require('../src/integrations/bird/bird.service');
const usersService = require('../src/modules/users/users.service');
const sessionsService = require('../src/modules/sessions/sessions.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');
const { generateAccessToken } = require('../src/utils/jwt');
const {
    OTP_CHANNEL_WHATSAPP,
    OTP_CHANNEL_SMS,
} = require('../src/modules/otp_requests/otp_requests.constants');

describe('auth.service requestCode', () => {
    const previousApprovedPhones = process.env.DEV_APPROVED_OTP_PHONES;

    beforeEach(() => {
        jest.clearAllMocks();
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
    };

    beforeEach(() => {
        jest.clearAllMocks();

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
        otpRequestsService.verifyOtp.mockResolvedValue({ channel: OTP_CHANNEL_WHATSAPP });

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
