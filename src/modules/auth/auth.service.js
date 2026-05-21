const otpRequestsService = require('../otp_requests/otp_requests.service');
const {
    SUPPORTED_OTP_PURPOSES,
    SUPPORTED_OTP_CHANNELS,
    OTP_CHANNEL_WHATSAPP,
} = require('../otp_requests/otp_requests.constants');
const usersService = require('../users/users.service');
const sessionsService = require('../sessions/sessions.service');
const { generateAccessToken } = require('../../utils/jwt');
const userRolesService = require('../user_roles/user_roles.service');
const contactsService = require('../contacts/contacts.service');
const { isDevBypassAttempt } = require('../../config/devBypass');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const { sendAuthOtp } = require('../../integrations/bird/bird.service');

function parseDevOtpPhoneAllowlist(env = process.env) {
    const raw = env.DEV_APPROVED_OTP_PHONES;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return [];
    }

    return raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => normalizePhoneNumber(item) || item);
}

function isBirdDeliveryAllowed(phone_number, env = process.env) {
    const allowedPhones = parseDevOtpPhoneAllowlist(env);
    if (allowedPhones.length === 0) {
        return true;
    }

    return allowedPhones.includes(phone_number);
}

async function requestCode({ phone_number, channel, purpose }) {
    if (!SUPPORTED_OTP_CHANNELS.includes(channel)) {
        throw new Error('validation.channel_invalid');
    }

    if (!SUPPORTED_OTP_PURPOSES.includes(purpose)) {
        throw new Error('validation.otp_purpose_invalid');
    }

    const normalizedPhone = normalizePhoneNumber(phone_number);
    if (!normalizedPhone || !isValidPhoneNumber(normalizedPhone)) {
        throw new Error('validation.phone_number_invalid');
    }

    if (channel !== OTP_CHANNEL_WHATSAPP) {
        throw new Error('otp_delivery_channel_unavailable');
    }

    const result = await otpRequestsService.createOtpRequest({
        phone_number: normalizedPhone,
        channel,
        purpose,
    });

    if (isBirdDeliveryAllowed(result.otpRequest.phone_number)) {
        try {
            await sendAuthOtp({
                destination_phone: result.otpRequest.phone_number,
                otp_code: result.code,
            });
        } catch (error) {
            await otpRequestsService.invalidateOtpRequest(result.otpRequest._id);
            throw error;
        }
    }

    return result;
}

async function verifyCode({ phone_number, purpose, code }) {
    // 1. find user — do NOT create if not found
    const user = await usersService.getUserByPhoneNumber(phone_number);

    if (!user) {
        throw new Error('user_not_found');
    }

    // 2. verify OTP — or accept dev bypass in non-production environments
    let verifiedOtpRequest;
    if (isDevBypassAttempt(code)) {
        console.warn(
            `[DEV OTP BYPASS] Bypass used | phone=${phone_number} | env=${process.env.NODE_ENV || 'undefined'} | time=${new Date().toISOString()}`
        );
        verifiedOtpRequest = { channel: OTP_CHANNEL_WHATSAPP };
    } else {
        verifiedOtpRequest = await otpRequestsService.verifyOtp({
            phone_number,
            purpose,
            code,
        });
    }

    if (!SUPPORTED_OTP_CHANNELS.includes(verifiedOtpRequest.channel)) {
        throw new Error('validation.channel_invalid');
    }

    // 3. mark phone as verified — identity-level, runs before any account
    // access check so a verified user without account access still ends up
    // with a verified phone (and linked contacts below).
    const verifiedUser = await usersService.markPhoneAsVerified(user._id);

    // 4. Best-effort: link the verified user to any matching contacts by
    // phone. Identity-level (see docs/architecture/contacts.md §8/§13) — must
    // run regardless of whether the user has account access. Failures must
    // not break the OTP flow, since contact linking is informational and does
    // not grant account access.
    try {
        await contactsService.linkVerifiedUserToContactsByPhone(verifiedUser || user);
    } catch (linkError) {
        console.error('contact_link_after_otp_failed', {
            user_id: String(user._id),
            error: linkError && linkError.message,
        });
    }

    // 5. check user has at least one active account
    const accountRolePairs = await userRolesService.getUserAccountsWithRoles(user._id);
    const activeAccountRolePairs = accountRolePairs.filter((item) => item.account?.is_active);

    if (!activeAccountRolePairs.length) {
        throw new Error('no_account_access');
    }

    const loginMethod = `${verifiedOtpRequest.channel}_otp`;

    // 5. create session
    const { session, refreshToken } = await sessionsService.createSession({
        user_id: user._id,
        login_method: loginMethod,
    });

    // 6. create access token
    const accessToken = generateAccessToken({
        user_id: user._id,
    });

    return {
        user,
        session,
        refreshToken,
        accessToken,
    };
}

function compareMembershipsForResponse(a, b) {
    const nameA = a.account && typeof a.account.name === 'string' ? a.account.name : '';
    const nameB = b.account && typeof b.account.name === 'string' ? b.account.name : '';
    const nameDiff = nameA.localeCompare(nameB);
    if (nameDiff !== 0) return nameDiff;

    const idA = a.account && a.account.id ? String(a.account.id) : '';
    const idB = b.account && b.account.id ? String(b.account.id) : '';
    return idA.localeCompare(idB);
}

function isSelectableMembership(membership) {
    return Boolean(
        membership &&
        membership.is_active === true &&
        membership.account &&
        membership.account.is_active === true
    );
}

async function getMe({ user_id }) {
    const user = await usersService.getUserById(user_id);

    if (!user) {
        throw new Error('user_not_found');
    }

    const memberships = await userRolesService.getUserMemberships(user_id);
    memberships.sort(compareMembershipsForResponse);

    const selectable = memberships.filter(isSelectableMembership);
    const active_membership = selectable.length === 1 ? selectable[0] : null;

    return {
        user: {
            id: user._id,
            phone_number: user.phone_number,
            is_phone_verified: user.is_phone_verified,
            email: user.email,
            is_email_verified: user.is_email_verified,
            is_active: user.is_active,
        },
        memberships,
        active_membership,
    };
}
module.exports = {
    requestCode,
    verifyCode,
    getMe,

};
