const otpRequestsService = require('../otp_requests/otp_requests.service');
const usersService = require('../users/users.service');
const sessionsService = require('../sessions/sessions.service');
const { generateAccessToken } = require('../../utils/jwt');
const userRolesService = require('../user_roles/user_roles.service');
const contactsService = require('../contacts/contacts.service');
const { isDevBypassAttempt } = require('../../config/devBypass');

const { SUPPORTED_OTP_CHANNELS } = otpRequestsService;


async function requestCode({ phone_number, channel, purpose }) {
    return otpRequestsService.createOtpRequest({
        phone_number,
        channel,
        purpose,
    });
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
        verifiedOtpRequest = { channel: 'whatsapp' };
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

async function getMe({ user_id }) {
    const user = await usersService.getUserById(user_id);

    if (!user) {
        throw new Error('user_not_found');
    }

    const accountRolePairs = await userRolesService.getUserAccountsWithRoles(user_id);

    const accounts = accountRolePairs.map((item) => ({
        id: item.account._id,
        name: item.account.name,
        account_type: item.account.account_type,
        is_active: item.account.is_active,
    }));

    const activeAccount = accounts.length === 1 ? accounts[0] : null;

    const roles = activeAccount
        ? accountRolePairs
            .filter((item) => String(item.account._id) === String(activeAccount.id))
            .map((item) => item.role)
        : [];

    return {
        user: {
            id: user._id,
            phone_number: user.phone_number,
            is_phone_verified: user.is_phone_verified,
            email: user.email,
            is_email_verified: user.is_email_verified,
            is_active: user.is_active,
        },
        accounts,
        active_account: activeAccount,
        roles,
    };
}
module.exports = {
    requestCode,
    verifyCode,
    getMe,

};