const crypto = require('crypto');
const otpRequestsRepository = require('./otp_requests.repository');
const { AUTH_CONSTANTS } = require('../../config/constants');
const { SUPPORTED_OTP_CHANNELS } = require('./otp_requests.constants');


function generateOtpCode() {
  const min = 10 ** (AUTH_CONSTANTS.OTP_LENGTH - 1);
  const max = 10 ** AUTH_CONSTANTS.OTP_LENGTH - 1;

  return String(Math.floor(min + Math.random() * (max - min + 1)));
}

function hashOtpCode(code) {
  return crypto.createHash('sha256').update(code).digest('hex');
}

function getOtpExpiryDate() {
  const expiresAt = new Date();
  expiresAt.setMinutes(expiresAt.getMinutes() + AUTH_CONSTANTS.OTP_EXPIRY_MINUTES);
  return expiresAt;
}

async function createOtpRequest({ user_id, phone_number, channel, purpose }) {
  const { normalizePhoneNumber } = require('../../utils/phone');
  const normalisedPhone = normalizePhoneNumber(phone_number) || phone_number;

  if (!SUPPORTED_OTP_CHANNELS.includes(channel)) {
    throw new Error('validation.channel_invalid');
  }

  const code = generateOtpCode();
  const code_hash = hashOtpCode(code);
  const expires_at = getOtpExpiryDate();

  const otpRequest = await otpRequestsRepository.createOtpRequest({
    user_id,
    phone_number: normalisedPhone,
    channel,
    purpose,
    code_hash,
    expires_at,
  });

  return {
    otpRequest,
    code,
  };
}
async function verifyOtp({ phone_number, purpose, code }) {
  const otpRequest = await otpRequestsRepository.findValidOtp({
    phone_number,
    purpose,
  });

  if (!otpRequest) {
    throw new Error('invalid_or_expired_otp');
  }

  // block immediately if already at max attempts
  if (otpRequest.attempt_count >= AUTH_CONSTANTS.OTP_MAX_ATTEMPTS) {
    await otpRequestsRepository.markOtpAsUsed(otpRequest._id);
    throw new Error('otp_max_attempts_reached');
  }

  const inputHash = hashOtpCode(code);

  if (inputHash !== otpRequest.code_hash) {
    const updatedOtpRequest = await otpRequestsRepository.incrementAttemptCount(
      otpRequest._id
    );

    if (updatedOtpRequest.attempt_count >= AUTH_CONSTANTS.OTP_MAX_ATTEMPTS) {
      await otpRequestsRepository.markOtpAsUsed(otpRequest._id);
      throw new Error('otp_max_attempts_reached');
    }

    throw new Error('invalid_otp_code');
  }

  await otpRequestsRepository.markOtpAsUsed(otpRequest._id);

  return otpRequest;
}

async function invalidateOtpRequest(id) {
  return otpRequestsRepository.markOtpAsUsed(id);
}

module.exports = {
  createOtpRequest,
  hashOtpCode,
  verifyOtp,
  invalidateOtpRequest,
};