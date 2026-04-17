const OtpRequestsModel = require('./otp_requests.model');

async function createOtpRequest(data) {
  return OtpRequestsModel.create(data);
}

async function findValidOtp({ phone_number, purpose }) {
  return OtpRequestsModel.findOne({
    phone_number,
    purpose,
    used_at: null,
    expires_at: { $gt: new Date() },
  }).sort({ created_at: -1 });
}

module.exports = {
  createOtpRequest,
  findValidOtp,
};