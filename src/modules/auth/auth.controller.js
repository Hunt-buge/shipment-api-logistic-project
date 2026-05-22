const authService = require('./auth.service');
const sessionsService = require('../sessions/sessions.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

const OTP_CODE_EXPOSURE_ENV_VALUES = new Set(['development', 'test']);

function canExposeOtpCode() {
    if (process.env.DEV_RETURN_OTP_CODE !== 'true') {
        return false;
    }

    return OTP_CODE_EXPOSURE_ENV_VALUES.has((process.env.NODE_ENV || '').toLowerCase());
}

async function requestCode(req, res) {
    try {
        const { phone_number, channel, purpose } = req.body;

        const { otpRequest, code } = await authService.requestCode({
            phone_number,
            channel,
            purpose,
        });

        const data = {
            id: otpRequest._id,
            phone_number: otpRequest.phone_number,
            channel: otpRequest.channel,
            purpose: otpRequest.purpose,
            expires_at: otpRequest.expires_at,
        };

        if (canExposeOtpCode()) {
            data.code = code;
        }

        return res.status(201).json({
            message: 'otp_request_created',
            data,
        });
    } catch (error) {
        if (error.message === 'otp_delivery_channel_unavailable') {
            return res.status(400).json({
                message: 'otp_delivery_channel_unavailable',
            });
        }

        if (error.message === 'bird_otp_send_failed') {
            return res.status(502).json({
                message: 'otp_delivery_failed',
            });
        }

        if (error.message === 'validation.phone_number_invalid') {
            return res.status(400).json({
                message_key: 'validation.phone_number_invalid',
                message: mapReadableMessage('validation.phone_number_invalid'),
            });
        }

        if (error.message === 'validation.otp_purpose_invalid') {
            return res.status(400).json({
                message_key: 'validation.otp_purpose_invalid',
                message: mapReadableMessage('validation.otp_purpose_invalid'),
            });
        }

        if (error.message === 'validation.channel_invalid') {
            return res.status(400).json({
                message_key: 'validation.channel_invalid',
                message: mapReadableMessage('validation.channel_invalid'),
            });
        }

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



async function refresh(req, res) {
    try {
        const { refresh_token } = req.body;

        const { accessToken } = await sessionsService.refreshAccessToken(refresh_token);

        return res.status(200).json({
            message: 'token_refreshed',
            data: {
                tokens: {
                    access_token: accessToken,
                },
            },
        });
    } catch (error) {
        if (error.message === 'invalid_refresh_token') {
            return res.status(401).json({
                message_key: messageKeys.auth.invalidOrExpiredToken,
                message: mapReadableMessage(messageKeys.auth.invalidOrExpiredToken),
            });
        }

        return res.status(500).json({
            message: 'internal_server_error',
            error: error.message,
        });
    }
}

async function logout(req, res) {
    try {
        const { refresh_token } = req.body;

        await sessionsService.revokeSession(refresh_token);

        return res.status(200).json({
            message: 'logged_out',
        });
    } catch (error) {
        return res.status(500).json({
            message: 'internal_server_error',
            error: error.message,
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
    refresh,
    logout,
    getMe,
};
