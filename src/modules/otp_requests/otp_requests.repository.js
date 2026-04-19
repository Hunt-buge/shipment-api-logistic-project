const OtpRequestsModel = require('./otp_requests.model');

async function createOtpRequest(data) {
    return OtpRequestsModel.create(data);
}

async function findValidOtp({ phone_number, purpose }) {
    const { normalizePhoneNumber } = require('../../utils/phone');
    const normalised = normalizePhoneNumber(phone_number) || phone_number;

    return OtpRequestsModel.findOne({
        phone_number: normalised,
        purpose,
        used_at: null,
        expires_at: { $gt: new Date() },
    }).sort({ created_at: -1 });
}

async function incrementAttemptCount(id) {
    return OtpRequestsModel.findByIdAndUpdate(
        id,
        { $inc: { attempt_count: 1 } },
        { returnDocument: 'after' }
    );
}

async function markOtpAsUsed(id) {
    return OtpRequestsModel.findByIdAndUpdate(
        id,
        { used_at: new Date() },
        { returnDocument: 'after' }
    );
}

module.exports = {
    createOtpRequest,
    findValidOtp,
    incrementAttemptCount,
    markOtpAsUsed,
};