const OtpRequestsModel = require('./otp_requests.model');

async function createOtpRequest(data) {
    return OtpRequestsModel.create(data);
}

async function findValidOtp({ phone_number, purpose }) {
    // Callers (auth.service.verifyCode) are required to pass an already-
    // normalized phone. Defensive normalize here too so a stray direct
    // caller cannot bypass the canonical form, but on normalization
    // failure return no match — there is no fallback to raw input,
    // which would silently shard OTP rows under two different keys.
    const { normalizePhoneNumber } = require('../../utils/phone');
    const normalised = normalizePhoneNumber(phone_number);
    if (!normalised) {
        return null;
    }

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