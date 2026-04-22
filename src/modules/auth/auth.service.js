const otpRequestsService = require('../otp_requests/otp_requests.service');
const usersService = require('../users/users.service');
const sessionsService = require('../sessions/sessions.service');
const { generateAccessToken } = require('../../utils/jwt');
const userRolesService = require('../user_roles/user_roles.service');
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

    // 3. check user has at least one active account
    const accountRolePairs = await userRolesService.getUserAccountsWithRoles(user._id);
    const activeAccountRolePairs = accountRolePairs.filter((item) => item.account?.is_active);

    if (!activeAccountRolePairs.length) {
        throw new Error('no_account_access');
    }

    if (!SUPPORTED_OTP_CHANNELS.includes(verifiedOtpRequest.channel)) {
        throw new Error('validation.channel_invalid');
    }

    // 4. mark phone as verified if not already
    await usersService.markPhoneAsVerified(user._id);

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
        account_profile: item.account.account_profile,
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