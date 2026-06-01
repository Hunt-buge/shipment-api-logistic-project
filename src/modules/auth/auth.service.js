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
const { resolveCapabilities } = require('../capabilities/capabilities.service');
const contactsService = require('../contacts/contacts.service');
const { isDevBypassAttempt } = require('../../config/devBypass');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const { sendAuthOtp } = require('../../integrations/bird/bird.service');
const rateLimit = require('./rateLimit.service');

const ONE_HOUR_MS = 60 * 60 * 1000;

const REQUEST_PHONE_LIMIT = 5;
const REQUEST_IP_LIMIT = 20;
// Fixed backend-owned resend cooldown for login OTP request-code calls.
// A successful login request blocks the next login request for this many
// seconds per normalized phone, independent of the hourly request caps.
const LOGIN_RESEND_COOLDOWN_SECONDS = 60;
const VERIFY_PHONE_LIMIT = 30;
const VERIFY_IP_LIMIT = 60;
const VERIFY_FAIL_LIMIT = 10;
const VERIFY_FAIL_WINDOW_MS = 60 * 60 * 1000;
const VERIFY_LOCKOUT_SECONDS = 15 * 60;

// Failure modes counted as a "failed verify" for lockout purposes. Only
// signals that an attacker submitted a guess against an active OTP row.
// Validation errors, expired/missing OTP, and unknown-phone (which fire
// BEFORE any code check) are excluded so an attacker cannot grind a
// phone — registered or not — into permanent lockout. Per-phone and
// per-IP sliding-window rate limits still cover those paths.
const FAILED_VERIFY_ERRORS = new Set([
    'invalid_otp_code',
    'otp_max_attempts_reached',
]);

function requestPhoneKey(normalizedPhone) {
    return `auth:otp:request:phone:${normalizedPhone}`;
}

function requestIpKey(ip) {
    return `auth:otp:request:ip:${ip}`;
}

function requestLoginCooldownKey(normalizedPhone) {
    return `auth:otp:request:cooldown:login:${normalizedPhone}`;
}

function verifyPhoneKey(normalizedPhone) {
    return `auth:otp:verify:phone:${normalizedPhone}`;
}

function verifyIpKey(ip) {
    return `auth:otp:verify:ip:${ip}`;
}

function verifyFailKey(normalizedPhone) {
    return `auth:otp:verify-fail:phone:${normalizedPhone}`;
}

function verifyLockKey(normalizedPhone) {
    return `auth:otp:verify-lock:phone:${normalizedPhone}`;
}

function tooManyAttemptsError(retryAfterSeconds) {
    const seconds = Math.max(1, Math.ceil(Number(retryAfterSeconds) || 0));
    return new Error(`too_many_attempts:${seconds}`);
}

// Distinct from tooManyAttemptsError: a login OTP was already sent and the
// fixed resend cooldown is still active. The controller maps this to the
// auth.resend_cooldown message so clients show "code already sent" copy
// instead of the abuse-flavored too_many_attempts message.
function resendCooldownError(retryAfterSeconds) {
    const seconds = Math.max(1, Math.ceil(Number(retryAfterSeconds) || 0));
    return new Error(`resend_cooldown:${seconds}`);
}

function assertIpPresent(ip) {
    if (typeof ip !== 'string' || ip.length === 0) {
        // The controller guards req.ip presence and surfaces 503. This
        // service-level guard is a defensive backstop for any future
        // caller that bypasses the controller.
        throw new Error(rateLimit.RATE_LIMIT_UNAVAILABLE);
    }
}

async function bestEffortRefund(key, member, label) {
    if (typeof member !== 'string' || member.length === 0) {
        return;
    }
    try {
        await rateLimit.refundSlidingWindow({ key, member });
    } catch (refundErr) {
        // Refund failures must not mask the original error (e.g., the
        // Bird delivery failure). Log and move on.
        console.warn(`[auth] ${label} refund failed:`, refundErr.message);
    }
}

async function bestEffortInvalidateOtp(otpRequestId) {
    try {
        await otpRequestsService.invalidateOtpRequest(otpRequestId);
    } catch (invalidateErr) {
        console.warn('[auth] otp invalidate after request failure failed:', invalidateErr.message);
    }
}

async function bestEffortClearCooldown(cooldownKey, label) {
    if (!cooldownKey) {
        return;
    }
    try {
        await rateLimit.clearKey(cooldownKey);
    } catch (clearErr) {
        // Clearing the cooldown is cleanup after a failed request; a
        // failure here must not mask the original error.
        console.warn(`[auth] ${label} cooldown clear failed:`, clearErr.message);
    }
}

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

async function requestCode({ phone_number, channel, purpose, ip }) {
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

    assertIpPresent(ip);

    const phoneKey = requestPhoneKey(normalizedPhone);
    const ipKey = requestIpKey(ip);
    const isLogin = purpose === 'login';
    const cooldownKey = isLogin ? requestLoginCooldownKey(normalizedPhone) : null;

    // Inspect the hourly windows WITHOUT consuming budget. A request
    // denied by an exhausted hourly window must not burn the phone or IP
    // budget, and it must be rejected before the cooldown gate so we never
    // claim a cooldown for a request the hourly cap already refused. When
    // both windows are blocked the client must honor the longest wait.
    const hourlyWaitSeconds = [];

    const phonePeek = await rateLimit.peekSlidingWindow({
        key: phoneKey,
        windowMs: ONE_HOUR_MS,
        limit: REQUEST_PHONE_LIMIT,
    });
    if (phonePeek.blocked) {
        hourlyWaitSeconds.push(phonePeek.retryAfterSeconds);
    }

    const ipPeek = await rateLimit.peekSlidingWindow({
        key: ipKey,
        windowMs: ONE_HOUR_MS,
        limit: REQUEST_IP_LIMIT,
    });
    if (ipPeek.blocked) {
        hourlyWaitSeconds.push(ipPeek.retryAfterSeconds);
    }

    if (hourlyWaitSeconds.length > 0) {
        // An hourly window already denies this request, so we must not
        // acquire or refresh a cooldown for it. For login, read any
        // already-active cooldown TTL read-only and honor the longest
        // active wait — otherwise a short hourly wait could mask a longer
        // cooldown the backend still enforces.
        const blockingWaitSeconds = [...hourlyWaitSeconds];
        if (cooldownKey) {
            const cooldownTtl = await rateLimit.getLockTtlSeconds(cooldownKey);
            if (cooldownTtl > 0) {
                blockingWaitSeconds.push(cooldownTtl);
            }
        }
        throw tooManyAttemptsError(Math.max(...blockingWaitSeconds));
    }

    // No hourly window blocks — login resend cooldown gate. The acquire is
    // atomic (`SET NX`), so of any concurrent login requests for this
    // phone exactly one wins and the rest are rejected with the holder's
    // remaining TTL — closing the read-then-write race where several
    // callers could all pass and send OTPs before a cooldown is written.
    if (cooldownKey) {
        const cooldownGate = await rateLimit.acquireExpiringFlag({
            key: cooldownKey,
            ttlSeconds: LOGIN_RESEND_COOLDOWN_SECONDS,
        });
        if (!cooldownGate.acquired) {
            throw resendCooldownError(cooldownGate.retryAfterSeconds);
        }
    }

    // Cooldown held (login) and hourly windows open — consume them.
    // Per-phone first, then per-IP; on a denial (a race filled a window
    // between peek and consume) refund any prior consume and release the
    // cooldown so a denied request leaves no budget or cooldown behind.
    const phoneConsume = await rateLimit.consumeSlidingWindow({
        key: phoneKey,
        windowMs: ONE_HOUR_MS,
        limit: REQUEST_PHONE_LIMIT,
    });
    if (!phoneConsume.allowed) {
        await bestEffortClearCooldown(cooldownKey, 'request (phone-denied)');
        throw tooManyAttemptsError(phoneConsume.retryAfterSeconds);
    }

    const ipConsume = await rateLimit.consumeSlidingWindow({
        key: ipKey,
        windowMs: ONE_HOUR_MS,
        limit: REQUEST_IP_LIMIT,
    });
    if (!ipConsume.allowed) {
        await bestEffortRefund(phoneKey, phoneConsume.member, 'request phone (ip-denied)');
        await bestEffortClearCooldown(cooldownKey, 'request (ip-denied)');
        throw tooManyAttemptsError(ipConsume.retryAfterSeconds);
    }

    let result;
    try {
        result = await otpRequestsService.createOtpRequest({
            phone_number: normalizedPhone,
            channel,
            purpose,
        });
    } catch (createErr) {
        // The cooldown is already held and the hourly budgets consumed.
        // A request that never produced an OTP must not leave either
        // behind, so release them before surfacing the create failure.
        await bestEffortClearCooldown(cooldownKey, 'request (create-failed)');
        await bestEffortRefund(phoneKey, phoneConsume.member, 'request phone (create-failed)');
        await bestEffortRefund(ipKey, ipConsume.member, 'request ip (create-failed)');
        throw createErr;
    }

    if (cooldownKey) {
        result.resendAfterSeconds = LOGIN_RESEND_COOLDOWN_SECONDS;
    }

    if (isBirdDeliveryAllowed(result.otpRequest.phone_number)) {
        try {
            await sendAuthOtp({
                destination_phone: result.otpRequest.phone_number,
                otp_code: result.code,
            });
        } catch (error) {
            // Invalidate the OTP row first, then best-effort undo the
            // cooldown and hourly budgets. Each cleanup is wrapped so a
            // Redis blip cannot replace the original Bird delivery error
            // with rate_limit_unavailable — the caller must see the real
            // 502 reason, and no cooldown may outlive a failed delivery.
            await bestEffortInvalidateOtp(result.otpRequest._id);
            await bestEffortClearCooldown(cooldownKey, 'request (bird-failed)');
            await bestEffortRefund(phoneKey, phoneConsume.member, 'request phone (bird-failed)');
            await bestEffortRefund(ipKey, ipConsume.member, 'request ip (bird-failed)');
            throw error;
        }
    }

    return result;
}

async function verifyCode({ phone_number, purpose, code, ip }) {
    const normalizedPhone = normalizePhoneNumber(phone_number);
    if (!normalizedPhone || !isValidPhoneNumber(normalizedPhone)) {
        throw new Error('validation.phone_number_invalid');
    }

    const lockKey = verifyLockKey(normalizedPhone);
    const failKey = verifyFailKey(normalizedPhone);
    const phoneLimitKey = verifyPhoneKey(normalizedPhone);

    const devBypassActive = isDevBypassAttempt(code);

    if (!devBypassActive) {
        assertIpPresent(ip);

        const lockTtl = await rateLimit.getLockTtlSeconds(lockKey);
        if (lockTtl > 0) {
            throw tooManyAttemptsError(lockTtl);
        }

        // Per-IP first so an attacker rotating phones from one IP is
        // capped on total verify attempts before any phone-level budget
        // is consumed.
        const ipLimitKey = verifyIpKey(ip);
        const ipConsume = await rateLimit.consumeSlidingWindow({
            key: ipLimitKey,
            windowMs: ONE_HOUR_MS,
            limit: VERIFY_IP_LIMIT,
        });
        if (!ipConsume.allowed) {
            throw tooManyAttemptsError(ipConsume.retryAfterSeconds);
        }

        const phoneConsume = await rateLimit.consumeSlidingWindow({
            key: phoneLimitKey,
            windowMs: ONE_HOUR_MS,
            limit: VERIFY_PHONE_LIMIT,
        });
        if (!phoneConsume.allowed) {
            throw tooManyAttemptsError(phoneConsume.retryAfterSeconds);
        }
    }

    // Wraps OTP verification + user lookup so any failure that matches
    // FAILED_VERIFY_ERRORS bumps the lockout counter exactly once.
    // Validation errors and unknown-phone / expired-OTP errors re-throw
    // without counting — those fire before any guess against an active
    // OTP row.
    const runOtpAndUserSteps = async () => {
        const user = await usersService.getUserByPhoneNumber(normalizedPhone);
        // Globally deactivated users collapse into the same
        // `user_not_found` branch as unknown phones so the controller's
        // enumeration-resistant invalid_otp_code response covers both
        // and an attacker cannot probe `/auth/verify-code` to learn
        // whether a phone was deactivated vs never registered.
        if (!user || user.is_active !== true) {
            throw new Error('user_not_found');
        }

        let verifiedOtpRequest;
        if (devBypassActive) {
            // The bypass warning runs before account-access validation,
            // so downstream failures may be collapsed by the controller
            // into a generic response. The warning must not carry phone
            // numbers, OTP codes, tokens, or secrets; only the event
            // marker and non-sensitive env/time context are emitted.
            console.warn(
                `[DEV OTP BYPASS] Bypass used | env=${process.env.NODE_ENV || 'undefined'} | time=${new Date().toISOString()}`
            );
            verifiedOtpRequest = { channel: OTP_CHANNEL_WHATSAPP };
        } else {
            verifiedOtpRequest = await otpRequestsService.verifyOtp({
                phone_number: normalizedPhone,
                purpose,
                code,
            });
        }

        if (!SUPPORTED_OTP_CHANNELS.includes(verifiedOtpRequest.channel)) {
            throw new Error('validation.channel_invalid');
        }

        return { user, verifiedOtpRequest };
    };

    let user;
    let verifiedOtpRequest;
    try {
        ({ user, verifiedOtpRequest } = await runOtpAndUserSteps());
    } catch (error) {
        if (!devBypassActive && FAILED_VERIFY_ERRORS.has(error.message)) {
            const failConsume = await rateLimit.consumeSlidingWindow({
                key: failKey,
                windowMs: VERIFY_FAIL_WINDOW_MS,
                limit: VERIFY_FAIL_LIMIT + 1,
            });
            if (failConsume.count >= VERIFY_FAIL_LIMIT) {
                await rateLimit.setLock({
                    key: lockKey,
                    ttlSeconds: VERIFY_LOCKOUT_SECONDS,
                });
                // Clear the sliding-window counter alongside setting the
                // lock so the next post-lock attempt does not immediately
                // re-lock. The 60-minute window outlives the 15-minute
                // lock; without this, one failed guess after expiry
                // re-triggers lockout indefinitely.
                try {
                    await rateLimit.clearKey(failKey);
                } catch (clearError) {
                    console.warn('[auth] verify-fail clear on lockout failed:', clearError.message);
                }
                throw tooManyAttemptsError(VERIFY_LOCKOUT_SECONDS);
            }
        }
        throw error;
    }

    // Successful verification — identity-level updates run regardless of
    // account access so the user's phone is marked verified and any
    // matching contact rows are linked. Account access is enforced
    // immediately after.
    const verifiedUser = await usersService.markPhoneAsVerified(user._id);

    try {
        await contactsService.linkVerifiedUserToContactsByPhone(verifiedUser || user);
    } catch (linkError) {
        console.error('contact_link_after_otp_failed', {
            user_id: String(user._id),
            error: linkError && linkError.message,
        });
    }

    const accountRolePairs = await userRolesService.getUserAccountsWithRoles(user._id);
    const activeAccountRolePairs = accountRolePairs.filter((item) => item.account?.is_active);

    if (!activeAccountRolePairs.length) {
        throw new Error('no_account_access');
    }

    const loginMethod = `${verifiedOtpRequest.channel}_otp`;

    const { session, refreshToken } = await sessionsService.createSession({
        user_id: user._id,
        login_method: loginMethod,
    });

    const accessToken = generateAccessToken({
        user_id: user._id,
        session_id: session._id,
    });

    // Clear the failed-verify counter only after a fully successful
    // verification (including session creation).
    try {
        await rateLimit.clearKey(failKey);
    } catch (clearError) {
        console.warn('[auth] verify-fail clear failed:', clearError.message);
    }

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

// Attach the authority a cold-load client needs to seed account context
// without a second account-context round trip: the server-resolved
// capabilities for this account/role, and the bare default-location id.
// Capabilities come only from the capabilities service (the single source
// of truth) — getMe never derives them from account_type/role itself.
// The default-location authority is the membership's persisted bare
// default_location_id; the hydrated default_location alias is display-only
// and must not by itself produce a non-null id, so an alias present without
// the bare authority resolves to null.
function attachMembershipAuthority(membership) {
    return {
        ...membership,
        capabilities: resolveCapabilities({ account: membership.account, membership }),
        default_location_id: membership.default_location_id ?? null,
    };
}

async function getMe({ user_id, locale }) {
    const user = await usersService.getUserById(user_id);

    if (!user) {
        throw new Error('user_not_found');
    }

    // Fail closed for globally deactivated users. Collapsing into
    // the existing `user_not_found` domain error keeps the controller
    // response shape unchanged: a client whose access token is still
    // inside its TTL is forced through a fresh identity rejection on
    // the next call to this endpoint.
    if (user.is_active !== true) {
        throw new Error('user_not_found');
    }

    const memberships = (await userRolesService.getUserMemberships(user_id, locale))
        .map(attachMembershipAuthority);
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
            first_name: user.first_name ?? null,
            last_name: user.last_name ?? null,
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
    _testing: {
        requestPhoneKey,
        requestIpKey,
        requestLoginCooldownKey,
        verifyPhoneKey,
        verifyIpKey,
        verifyFailKey,
        verifyLockKey,
        REQUEST_PHONE_LIMIT,
        REQUEST_IP_LIMIT,
        LOGIN_RESEND_COOLDOWN_SECONDS,
        VERIFY_PHONE_LIMIT,
        VERIFY_IP_LIMIT,
        VERIFY_FAIL_LIMIT,
        VERIFY_FAIL_WINDOW_MS,
        VERIFY_LOCKOUT_SECONDS,
        ONE_HOUR_MS,
    },
};
