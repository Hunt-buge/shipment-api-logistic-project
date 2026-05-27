const crypto = require('crypto');
const otpRequestsRepository = require('./otp_requests.repository');
const { AUTH_CONSTANTS } = require('../../config/constants');
const { SUPPORTED_OTP_CHANNELS } = require('./otp_requests.constants');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');


function generateOtpCode() {
  // The keyspace is locked at 1000..9999 (9,000 codes) as a SHA-50
  // product decision — see the issue body. crypto.randomInt(min, max)
  // returns a uniform integer in [min, max). The result is always
  // exactly OTP_LENGTH digits with the current locked range, so no
  // leading-zero codes are emitted. If OTP_LENGTH ever changes, this
  // range must be re-considered alongside the product decision.
  const min = 10 ** (AUTH_CONSTANTS.OTP_LENGTH - 1);
  const maxExclusive = 10 ** AUTH_CONSTANTS.OTP_LENGTH;
  return String(crypto.randomInt(min, maxExclusive));
}

function hashOtpCode(code) {
  const pepper = process.env.OTP_HASH_PEPPER;
  if (typeof pepper !== 'string' || pepper.length === 0) {
    // Boot validation (validateOtpHashPepperConfig) prevents this in
    // production. Throwing here keeps the failure visible if a test
    // bypasses the bootstrap path and forgets to set the env.
    throw new Error('OTP_HASH_PEPPER is not configured.');
  }
  return crypto.createHmac('sha256', pepper).update(code).digest('hex');
}

function getOtpExpiryDate() {
  const expiresAt = new Date();
  expiresAt.setMinutes(expiresAt.getMinutes() + AUTH_CONSTANTS.OTP_EXPIRY_MINUTES);
  return expiresAt;
}

async function createOtpRequest({ user_id, phone_number, channel, purpose }) {
  if (!SUPPORTED_OTP_CHANNELS.includes(channel)) {
    throw new Error('validation.channel_invalid');
  }

  const normalisedPhone = normalizePhoneNumber(phone_number);
  if (!normalisedPhone || !isValidPhoneNumber(normalisedPhone)) {
    throw new Error('validation.phone_number_invalid');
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

  // Constant-time compare. Exploitability against a 4-digit keyspace
  // behind rate-limiting and lockout is essentially zero, but the
  // string `!==` short-circuit is the wrong primitive for crypto hash
  // comparison. Length check first defends timingSafeEqual against
  // length mismatch throws.
  const inputHashBuf = Buffer.from(inputHash, 'hex');
  const storedHashBuf = Buffer.from(otpRequest.code_hash, 'hex');
  const hashesMatch =
    inputHashBuf.length === storedHashBuf.length &&
    crypto.timingSafeEqual(inputHashBuf, storedHashBuf);

  if (!hashesMatch) {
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
  generateOtpCode,
  hashOtpCode,
  verifyOtp,
  invalidateOtpRequest,
};
