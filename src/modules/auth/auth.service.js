const otpRequestsService = require('../otp_requests/otp_requests.service');
const usersService = require('../users/users.service');
const sessionsService = require('../sessions/sessions.service');
const { generateAccessToken } = require('../../utils/jwt');

const userRolesService = require('../user_roles/user_roles.service');


async function requestCode({ phone_number, channel, purpose }) {
    return otpRequestsService.createOtpRequest({
        phone_number,
        channel,
        purpose,
    });
}

async function verifyCode({ phone_number, purpose, code }) {
    // 1. verify OTP
    await otpRequestsService.verifyOtp({
        phone_number,
        purpose,
        code,
    });

    // 2. resolve user (THIS IS NEW + IMPORTANT)
    const user = await usersService.findOrCreateUserByPhoneNumber({
        phone_number,
    });
    // mark phone as verified if not already
    await usersService.markPhoneAsVerified(user._id);

    // 3. create session
    const { session, refreshToken } = await sessionsService.createSession({
        user_id: user._id,
        login_method: 'whatsapp_otp',
    });

    // 4. create access token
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