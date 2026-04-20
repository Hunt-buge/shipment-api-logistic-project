const authService = require('./auth.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

async function requestCode(req, res) {
    try {
        const { phone_number, channel, purpose } = req.body;

        const { otpRequest, code } = await authService.requestCode({
            phone_number,
            channel,
            purpose,
        });

        return res.status(201).json({
            message: 'otp_request_created',
            data: {
                id: otpRequest._id,
                phone_number: otpRequest.phone_number,
                channel: otpRequest.channel,
                purpose: otpRequest.purpose,
                expires_at: otpRequest.expires_at,
                code, // development only
            },
        });
    } catch (error) {
        return res.status(500).json({
            message: 'internal_server_error',
            error: error.message,
        });
    }
}

async function verifyCode(req, res) {
    try {
        const { phone_number, purpose, code } = req.body;

        const { user, session, refreshToken, accessToken } = await authService.verifyCode({
            phone_number,
            purpose,
            code,
        });

        return res.status(200).json({
            message: 'otp_verified',
            data: {
                user: {
                    id: user._id,
                    phone_number: user.phone_number,
                    is_phone_verified: user.is_phone_verified,
                    email: user.email,
                    is_email_verified: user.is_email_verified,
                },
                session: {
                    id: session._id,
                    expires_at: session.expires_at,
                },
                tokens: {
                    access_token: accessToken,
                    refresh_token: refreshToken,
                },
            },
        });
    } catch (error) {
        if (error.message === 'otp_max_attempts_reached') {
            return res.status(400).json({
                message_key: messageKeys.auth.otpMaxAttemptsReached,
                message: mapReadableMessage(messageKeys.auth.otpMaxAttemptsReached),
            });
        }

        if (error.message === 'invalid_otp_code') {
            return res.status(400).json({
                message_key: messageKeys.auth.invalidOtpCode,
                message: mapReadableMessage(messageKeys.auth.invalidOtpCode),
            });
        }

        if (error.message === 'validation.channel_invalid') {
            return res.status(400).json({
                message_key: 'validation.channel_invalid',
                message: mapReadableMessage('validation.channel_invalid'),
            });
        }

        if (error.message === 'user_not_found') {
            return res.status(403).json({
                message_key: messageKeys.auth.userNotFound,
                message: mapReadableMessage(messageKeys.auth.userNotFound),
            });
        }

        if (error.message === 'no_account_access') {
            return res.status(403).json({
                message_key: messageKeys.auth.noAccountAccess,
                message: mapReadableMessage(messageKeys.auth.noAccountAccess),
            });
        }

        return res.status(400).json({
            message: error.message,
        });
    }
}



async function getMe(req, res) {
    try {
        const { user_id } = req.user;

        const result = await authService.getMe({ user_id });

        return res.status(200).json({
            message: 'me',
            data: result,
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

module.exports = {
    requestCode,
    verifyCode,
    getMe,
};