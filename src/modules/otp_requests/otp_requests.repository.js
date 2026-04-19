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