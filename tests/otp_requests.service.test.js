jest.mock('../src/modules/otp_requests/otp_requests.repository', () => ({
    createOtpRequest: jest.fn(),
    findValidOtp: jest.fn(),
    markOtpAsUsed: jest.fn(),
    incrementAttemptCount: jest.fn(),
}));

const otpRequestsService = require('../src/modules/otp_requests/otp_requests.service');
const otpRequestsRepository = require('../src/modules/otp_requests/otp_requests.repository');

describe('otp_requests.service createOtpRequest', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('rejects unsupported voice channel before repository create', async () => {
        await expect(
            otpRequestsService.createOtpRequest({
                phone_number: '+963991234567',
                channel: 'voice',
                purpose: 'login',
            })
        ).rejects.toThrow('validation.channel_invalid');

        expect(otpRequestsRepository.createOtpRequest).not.toHaveBeenCalled();
    });

    it('allows whatsapp channel', async () => {
        otpRequestsRepository.createOtpRequest.mockResolvedValue({
            _id: 'otp-1',
            phone_number: '+963991234567',
            channel: 'whatsapp',
            purpose: 'login',
        });

        const result = await otpRequestsService.createOtpRequest({
            phone_number: '+963991234567',
            channel: 'whatsapp',
            purpose: 'login',
        });

        expect(otpRequestsRepository.createOtpRequest).toHaveBeenCalled();
        expect(result.otpRequest.channel).toBe('whatsapp');
    });

    it('allows sms channel', async () => {
        otpRequestsRepository.createOtpRequest.mockResolvedValue({
            _id: 'otp-2',
            phone_number: '+963991234567',
            channel: 'sms',
            purpose: 'login',
        });

        const result = await otpRequestsService.createOtpRequest({
            phone_number: '+963991234567',
            channel: 'sms',
            purpose: 'login',
        });

        expect(otpRequestsRepository.createOtpRequest).toHaveBeenCalled();
        expect(result.otpRequest.channel).toBe('sms');
    });
});

describe('otp_requests.service invalidateOtpRequest', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('marks the OTP as used through the repository', async () => {
        otpRequestsRepository.markOtpAsUsed.mockResolvedValue({
            _id: 'otp-1',
            used_at: new Date(),
        });

        await otpRequestsService.invalidateOtpRequest('otp-1');

        expect(otpRequestsRepository.markOtpAsUsed).toHaveBeenCalledWith('otp-1');
    });
});