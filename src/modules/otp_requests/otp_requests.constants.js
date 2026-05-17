const SUPPORTED_OTP_PURPOSES = Object.freeze(['login', 'verify_phone', 'second_factor']);

const OTP_CHANNEL_WHATSAPP = 'whatsapp';
const OTP_CHANNEL_SMS = 'sms';
const SUPPORTED_OTP_CHANNELS = Object.freeze([OTP_CHANNEL_WHATSAPP, OTP_CHANNEL_SMS]);

module.exports = {
  SUPPORTED_OTP_PURPOSES,
  OTP_CHANNEL_WHATSAPP,
  OTP_CHANNEL_SMS,
  SUPPORTED_OTP_CHANNELS,
};
