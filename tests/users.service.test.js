jest.mock('../src/modules/users/users.repository', () => ({
    findByPhoneNumber: jest.fn(),
    createUser: jest.fn(),
    findById: jest.fn(),
    markPhoneAsVerified: jest.fn(),
    updateById: jest.fn(),
}));

jest.mock('../src/modules/sessions/sessions.service', () => ({
    revokeAllSessionsForUser: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.service', () => ({
    getUserRolesByUserId: jest.fn(),
}));

const usersService = require('../src/modules/users/users.service');
const usersRepository = require('../src/modules/users/users.repository');
const sessionsService = require('../src/modules/sessions/sessions.service');
const userRolesService = require('../src/modules/user_roles/user_roles.service');

const PHONE = '+963900005700';
const EXISTING_USER_ID = '69e50ac60f0fe9a7a51c6967';

function buildDuplicateKeyError({ field, withCode = true } = {}) {
    const message = `E11000 duplicate key error collection: shanoo.users index: ${field}_1 dup key: { ${field}: "value" }`;
    const err = new Error(message);
    if (withCode) {
        err.code = 11000;
        err.name = 'MongoServerError';
        err.keyPattern = { [field]: 1 };
    }
    return err;
}

describe('usersService.findOrCreateUserByPhoneNumber', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('returns the existing user without create when phone lookup hits', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce({
            _id: EXISTING_USER_ID,
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: 'ahmad@example.com',
        });

        const result = await usersService.findOrCreateUserByPhoneNumber({
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
        });

        expect(result._id).toBe(EXISTING_USER_ID);
        expect(usersRepository.createUser).not.toHaveBeenCalled();
        expect(usersRepository.updateById).not.toHaveBeenCalled();
    });

    it('fills missing optional fields on the existing user when present in payload', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce({
            _id: EXISTING_USER_ID,
            phone_number: PHONE,
            first_name: null,
            last_name: null,
            email: null,
        });
        usersRepository.updateById.mockImplementation(async (id, updates) => ({
            _id: id,
            phone_number: PHONE,
            ...updates,
        }));

        const result = await usersService.findOrCreateUserByPhoneNumber({
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: 'ahmad@example.com',
        });

        expect(usersRepository.updateById).toHaveBeenCalledWith(EXISTING_USER_ID, {
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: 'ahmad@example.com',
        });
        expect(result.email).toBe('ahmad@example.com');
        expect(usersRepository.createUser).not.toHaveBeenCalled();
    });

    it('creates a new user when phone lookup misses', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null);
        usersRepository.createUser.mockResolvedValueOnce({
            _id: 'new-id',
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
        });

        const result = await usersService.findOrCreateUserByPhoneNumber({
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
        });

        expect(usersRepository.createUser).toHaveBeenCalledWith({
            phone_number: PHONE,
            is_phone_verified: false,
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: undefined,
        });
        expect(result._id).toBe('new-id');
    });

    it('converges on the existing row when createUser races on phone_number duplicate-key (code:11000 shape)', async () => {
        // Pre-check sees no user; concurrent caller inserts first; this
        // caller's create hits the unique phone_number index.
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null);
        usersRepository.createUser.mockRejectedValueOnce(buildDuplicateKeyError({ field: 'phone_number' }));

        // Re-read by phone returns the winner's row.
        const winnerRow = {
            _id: 'winner-id',
            phone_number: PHONE,
            first_name: null,
            last_name: null,
            email: null,
        };
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(winnerRow);
        usersRepository.updateById.mockImplementation(async (id, updates) => ({
            _id: id,
            phone_number: PHONE,
            ...updates,
        }));

        const result = await usersService.findOrCreateUserByPhoneNumber({
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: 'ahmad@example.com',
        });

        // Convergence: returns the winner row, applying the same
        // missing-field updates the cooperative branch would.
        expect(usersRepository.findByPhoneNumber).toHaveBeenCalledTimes(2);
        expect(usersRepository.updateById).toHaveBeenCalledWith('winner-id', {
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: 'ahmad@example.com',
        });
        expect(result._id).toBe('winner-id');
        expect(result.email).toBe('ahmad@example.com');
    });

    it('converges on the existing row when createUser races with a legacy message-only duplicate-key shape', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null);
        usersRepository.createUser.mockRejectedValueOnce(
            buildDuplicateKeyError({ field: 'phone_number', withCode: false })
        );
        usersRepository.findByPhoneNumber.mockResolvedValueOnce({
            _id: 'winner-id',
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: 'ahmad@example.com',
        });

        const result = await usersService.findOrCreateUserByPhoneNumber({
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: 'ahmad@example.com',
        });

        expect(result._id).toBe('winner-id');
        // No update needed — winner row already has the optional fields.
        expect(usersRepository.updateById).not.toHaveBeenCalled();
    });

    it('throws user_phone_duplicate_conflict when phone duplicate-key fires but re-read returns null', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null);
        usersRepository.createUser.mockRejectedValueOnce(buildDuplicateKeyError({ field: 'phone_number' }));
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null); // pathological re-read miss

        await expect(
            usersService.findOrCreateUserByPhoneNumber({
                phone_number: PHONE,
                first_name: 'Ahmad',
                last_name: 'Ali',
            })
        ).rejects.toThrow('user_phone_duplicate_conflict');
    });

    it('throws user_email_already_in_use when createUser hits the email unique index — and does NOT converge', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null);
        usersRepository.createUser.mockRejectedValueOnce(buildDuplicateKeyError({ field: 'email' }));

        await expect(
            usersService.findOrCreateUserByPhoneNumber({
                phone_number: PHONE,
                first_name: 'Ahmad',
                last_name: 'Ali',
                email: 'taken@example.com',
            })
        ).rejects.toThrow('user_email_already_in_use');

        // Convergence is bounded to phone_number duplicates only. An
        // email duplicate must not trigger a phone re-read: re-reading
        // would imply the helper is willing to swap which user a
        // caller ends up with on an unrelated conflict.
        expect(usersRepository.findByPhoneNumber).toHaveBeenCalledTimes(1);
    });

    it('throws user_email_already_in_use when the existing-user updateById hits the email unique index', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce({
            _id: EXISTING_USER_ID,
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: null,
        });
        usersRepository.updateById.mockRejectedValueOnce(buildDuplicateKeyError({ field: 'email' }));

        await expect(
            usersService.findOrCreateUserByPhoneNumber({
                phone_number: PHONE,
                first_name: 'Ahmad',
                last_name: 'Ali',
                email: 'taken@example.com',
            })
        ).rejects.toThrow('user_email_already_in_use');

        // The existing-user branch must not retry or re-read on email
        // conflict — the caller decides what to do next.
        expect(usersRepository.findByPhoneNumber).toHaveBeenCalledTimes(1);
        expect(usersRepository.createUser).not.toHaveBeenCalled();
    });

    it('does not translate or converge on unrelated createUser errors', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null);
        usersRepository.createUser.mockRejectedValueOnce(new Error('database_unavailable'));

        await expect(
            usersService.findOrCreateUserByPhoneNumber({
                phone_number: PHONE,
            })
        ).rejects.toThrow('database_unavailable');

        // Convergence is bounded to phone_number duplicates only.
        // Unrelated errors must propagate without a second find.
        expect(usersRepository.findByPhoneNumber).toHaveBeenCalledTimes(1);
        expect(usersRepository.updateById).not.toHaveBeenCalled();
    });

    it('does not converge on a duplicate-key error whose keyPattern names neither phone_number nor email', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null);

        // A users-collection duplicate-key that points at a field
        // outside this service's classification surface must surface
        // as a typed conflict, not silently re-read by phone.
        const unrelatedDuplicate = Object.assign(
            new Error('E11000 duplicate key error collection: shanoo.users index: external_id_1'),
            { code: 11000, name: 'MongoServerError', keyPattern: { external_id: 1 } }
        );
        usersRepository.createUser.mockRejectedValueOnce(unrelatedDuplicate);

        await expect(
            usersService.findOrCreateUserByPhoneNumber({
                phone_number: PHONE,
            })
        ).rejects.toThrow('user_phone_duplicate_conflict');

        // No phone re-read: the service must not converge on a row
        // for a conflict it did not classify as phone.
        expect(usersRepository.findByPhoneNumber).toHaveBeenCalledTimes(1);
    });

    // keyPattern is the authoritative field signal. The Mongo message text
    // can mention other field names (other column references in the
    // error context), and trusting the message over keyPattern would
    // misclassify the conflict. These tests pin that the service follows
    // keyPattern even when the message disagrees.
    it('classifies a phone duplicate as phone when keyPattern.phone_number is set, even if the message text mentions email', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null);

        const misleadingMessage =
            'E11000 duplicate key error collection: shanoo.users index: phone_number_1 ' +
            'dup key: { phone_number: "+963900005800" } -- email rate-limit context';
        const err = Object.assign(new Error(misleadingMessage), {
            code: 11000,
            name: 'MongoServerError',
            keyPattern: { phone_number: 1 },
        });
        usersRepository.createUser.mockRejectedValueOnce(err);

        // Re-read returns the winner's row so convergence completes.
        usersRepository.findByPhoneNumber.mockResolvedValueOnce({
            _id: 'winner-id',
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
            email: null,
        });

        const result = await usersService.findOrCreateUserByPhoneNumber({
            phone_number: PHONE,
            first_name: 'Ahmad',
            last_name: 'Ali',
        });

        // Must NOT throw user_email_already_in_use just because the
        // message text contains the word "email".
        expect(result._id).toBe('winner-id');
        expect(usersRepository.findByPhoneNumber).toHaveBeenCalledTimes(2);
    });

    it('classifies an email duplicate as email when keyPattern.email is set, even if the message text mentions phone_number', async () => {
        usersRepository.findByPhoneNumber.mockResolvedValueOnce(null);

        const misleadingMessage =
            'E11000 duplicate key error collection: shanoo.users index: email_1 ' +
            'dup key: { email: "taken@example.com" } -- phone_number lookup tag';
        const err = Object.assign(new Error(misleadingMessage), {
            code: 11000,
            name: 'MongoServerError',
            keyPattern: { email: 1 },
        });
        usersRepository.createUser.mockRejectedValueOnce(err);

        await expect(
            usersService.findOrCreateUserByPhoneNumber({
                phone_number: PHONE,
                first_name: 'Ahmad',
                last_name: 'Ali',
                email: 'taken@example.com',
            })
        ).rejects.toThrow('user_email_already_in_use');

        // Must NOT have re-read by phone (no phone classification).
        expect(usersRepository.findByPhoneNumber).toHaveBeenCalledTimes(1);
    });
});

describe('usersService.updateUserById', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('returns the updated user on success', async () => {
        usersRepository.updateById.mockResolvedValueOnce({
            _id: EXISTING_USER_ID,
            email: 'new@example.com',
        });

        const result = await usersService.updateUserById(EXISTING_USER_ID, { email: 'new@example.com' });

        expect(result.email).toBe('new@example.com');
    });

    it('throws user_email_already_in_use on email duplicate-key (code:11000 shape)', async () => {
        usersRepository.updateById.mockRejectedValueOnce(buildDuplicateKeyError({ field: 'email' }));

        await expect(
            usersService.updateUserById(EXISTING_USER_ID, { email: 'taken@example.com' })
        ).rejects.toThrow('user_email_already_in_use');
    });

    it('throws user_email_already_in_use on email duplicate-key (legacy message-only shape)', async () => {
        usersRepository.updateById.mockRejectedValueOnce(
            buildDuplicateKeyError({ field: 'email', withCode: false })
        );

        await expect(
            usersService.updateUserById(EXISTING_USER_ID, { email: 'taken@example.com' })
        ).rejects.toThrow('user_email_already_in_use');
    });

    it('does not translate unrelated update errors', async () => {
        usersRepository.updateById.mockRejectedValueOnce(new Error('database_unavailable'));

        await expect(
            usersService.updateUserById(EXISTING_USER_ID, { first_name: 'Ahmad' })
        ).rejects.toThrow('database_unavailable');
    });
});

// SHA-55 Fix 01 — service-level authorization + validation for the
// global "deactivate user + revoke sessions" path. Route-level
// `requireOperatorAdmin` is the first line of defense; this block
// covers the implementation-laws §12 contract that the service
// itself must fail closed when called directly. The collaborators
// `userRolesService.getUserRolesByUserId` and
// `sessionsService.revokeAllSessionsForUser` plus the user repository
// are mocked so the service's own invariants are exercised in
// isolation.
describe('usersService.deactivateUserAndRevokeSessions', () => {
    const ACTOR_USER_ID = '507f1f77bcf86cd799439001';
    const TARGET_USER_ID = '507f1f77bcf86cd7994390a0';

    function operatorAdminRoleRow() {
        return {
            _id: '507f1f77bcf86cd7994390b0',
            role: 'admin',
            is_active: true,
            account_id: {
                _id: '507f1f77bcf86cd7994390c0',
                account_type: 'operator',
                is_active: true,
            },
        };
    }

    function inactiveOperatorAdminRoleRow() {
        return {
            _id: '507f1f77bcf86cd7994390b3',
            role: 'admin',
            is_active: true,
            account_id: {
                _id: '507f1f77bcf86cd7994390c0',
                account_type: 'operator',
                is_active: false,
            },
        };
    }

    function logisticsAdminRoleRow() {
        return {
            _id: '507f1f77bcf86cd7994390b1',
            role: 'admin',
            is_active: true,
            account_id: {
                _id: '507f1f77bcf86cd7994390c1',
                account_type: 'logistics',
                is_active: true,
            },
        };
    }

    function operatorDriverRoleRow() {
        return {
            _id: '507f1f77bcf86cd7994390b2',
            role: 'driver',
            is_active: true,
            account_id: {
                _id: '507f1f77bcf86cd7994390c0',
                account_type: 'operator',
                is_active: true,
            },
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        userRolesService.getUserRolesByUserId.mockResolvedValue([operatorAdminRoleRow()]);
        usersRepository.updateById.mockResolvedValue({
            _id: TARGET_USER_ID,
            is_active: false,
            phone_number: '+963991234567',
        });
        sessionsService.revokeAllSessionsForUser.mockResolvedValue({
            revokedCount: 1,
            revokedAt: new Date('2026-05-27T10:00:00.000Z'),
        });
    });

    it('happy path: valid operator-admin actor deactivates the target and revokes their live sessions', async () => {
        const result = await usersService.deactivateUserAndRevokeSessions({
            user_id: TARGET_USER_ID,
            actor_user_id: ACTOR_USER_ID,
        });

        expect(userRolesService.getUserRolesByUserId).toHaveBeenCalledWith(ACTOR_USER_ID);
        expect(usersRepository.updateById).toHaveBeenCalledWith(TARGET_USER_ID, { is_active: false });
        expect(sessionsService.revokeAllSessionsForUser).toHaveBeenCalledWith(TARGET_USER_ID);
        expect(result).toEqual({
            user: { _id: TARGET_USER_ID, is_active: false, phone_number: '+963991234567' },
            revokedCount: 1,
            revokedAt: new Date('2026-05-27T10:00:00.000Z'),
        });

        // Deactivate-write must happen before revoke so a partial
        // failure leaves the user already stopped at refresh.
        const updateOrder = usersRepository.updateById.mock.invocationCallOrder[0];
        const revokeOrder = sessionsService.revokeAllSessionsForUser.mock.invocationCallOrder[0];
        expect(updateOrder).toBeLessThan(revokeOrder);
    });

    it.each([
        ['undefined actor', undefined],
        ['null actor', null],
        ['empty-string actor', ''],
        ['non-objectid actor', 'not-a-mongo-id'],
        ['short hex actor', 'abc123'],
        ['number actor', 42],
    ])('rejects with forbidden_operator_admin and writes nothing for %s (no role lookup, no updateById, no revoke)', async (_label, value) => {
        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: TARGET_USER_ID,
                actor_user_id: value,
            })
        ).rejects.toThrow('forbidden_operator_admin');

        expect(userRolesService.getUserRolesByUserId).not.toHaveBeenCalled();
        expect(usersRepository.updateById).not.toHaveBeenCalled();
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

    it('rejects with forbidden_operator_admin when the actor has no roles at all (no writes)', async () => {
        userRolesService.getUserRolesByUserId.mockResolvedValue([]);

        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: TARGET_USER_ID,
                actor_user_id: ACTOR_USER_ID,
            })
        ).rejects.toThrow('forbidden_operator_admin');

        expect(usersRepository.updateById).not.toHaveBeenCalled();
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

    it('rejects with forbidden_operator_admin when the actor is admin on a deactivated operator account (no writes)', async () => {
        // `accounts.is_active=false` is a distinct boundary from
        // `user_roles.is_active=true`. The role row stays active
        // after the operator account is suspended/offboarded; the
        // service-level auth must require both, otherwise a former
        // operator-admin keeps the ability to deactivate any user.
        userRolesService.getUserRolesByUserId.mockResolvedValue([inactiveOperatorAdminRoleRow()]);

        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: TARGET_USER_ID,
                actor_user_id: ACTOR_USER_ID,
            })
        ).rejects.toThrow('forbidden_operator_admin');

        expect(usersRepository.updateById).not.toHaveBeenCalled();
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

    it('rejects with forbidden_operator_admin when the actor is admin on a logistics account but not an operator (no writes)', async () => {
        userRolesService.getUserRolesByUserId.mockResolvedValue([logisticsAdminRoleRow()]);

        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: TARGET_USER_ID,
                actor_user_id: ACTOR_USER_ID,
            })
        ).rejects.toThrow('forbidden_operator_admin');

        expect(usersRepository.updateById).not.toHaveBeenCalled();
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

    it('rejects with forbidden_operator_admin when the actor is a driver on the operator account (no writes)', async () => {
        userRolesService.getUserRolesByUserId.mockResolvedValue([operatorDriverRoleRow()]);

        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: TARGET_USER_ID,
                actor_user_id: ACTOR_USER_ID,
            })
        ).rejects.toThrow('forbidden_operator_admin');

        expect(usersRepository.updateById).not.toHaveBeenCalled();
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

    it('accepts an actor with mixed memberships as long as one is operator-admin', async () => {
        userRolesService.getUserRolesByUserId.mockResolvedValue([
            logisticsAdminRoleRow(),
            operatorDriverRoleRow(),
            operatorAdminRoleRow(),
        ]);

        await usersService.deactivateUserAndRevokeSessions({
            user_id: TARGET_USER_ID,
            actor_user_id: ACTOR_USER_ID,
        });

        expect(usersRepository.updateById).toHaveBeenCalledTimes(1);
        expect(sessionsService.revokeAllSessionsForUser).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['undefined target', undefined],
        ['null target', null],
        ['empty-string target', ''],
        ['non-objectid target', 'not-a-mongo-id'],
        ['short hex target', 'abc123'],
    ])('rejects with invalid_user_id and writes nothing for %s after a valid operator-admin actor (no updateById, no revoke)', async (_label, value) => {
        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: value,
                actor_user_id: ACTOR_USER_ID,
            })
        ).rejects.toThrow('invalid_user_id');

        // Authorization happened first (role lookup ran), then target
        // ObjectId validation rejected. No repository write occurred.
        expect(userRolesService.getUserRolesByUserId).toHaveBeenCalledWith(ACTOR_USER_ID);
        expect(usersRepository.updateById).not.toHaveBeenCalled();
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

    it('rejects with user_not_found when the target ObjectId is well-formed but no user row exists, and does not revoke sessions', async () => {
        usersRepository.updateById.mockResolvedValue(null);

        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: TARGET_USER_ID,
                actor_user_id: ACTOR_USER_ID,
            })
        ).rejects.toThrow('user_not_found');

        expect(usersRepository.updateById).toHaveBeenCalledWith(TARGET_USER_ID, { is_active: false });
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

    it('does not leak target information through the authorization branch: an unauthorized caller gets forbidden_operator_admin even when the target user_id is malformed', async () => {
        userRolesService.getUserRolesByUserId.mockResolvedValue([logisticsAdminRoleRow()]);

        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: 'not-a-mongo-id',
                actor_user_id: ACTOR_USER_ID,
            })
        ).rejects.toThrow('forbidden_operator_admin');
    });

    it('rejects with cannot_deactivate_self when an operator-admin targets their own user_id (no updateById, no revoke)', async () => {
        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: ACTOR_USER_ID,
                actor_user_id: ACTOR_USER_ID,
            })
        ).rejects.toThrow('cannot_deactivate_self');

        expect(usersRepository.updateById).not.toHaveBeenCalled();
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

    // The self-deactivation guard is security-critical. Mongo's
    // ObjectId hex parser is case-insensitive and `validator.isMongoId`
    // accepts uppercase, so a caller whose JWT carries the canonical
    // lowercase actor id could target the same id in uppercase URL
    // form. A naive `String() === String()` compare would miss this
    // and let the operator-admin self-deactivate; the guard must
    // compare canonical ObjectId values.
    it('rejects self-target when the same ObjectId is presented with different hex casing (no updateById, no revoke)', async () => {
        const lowerHex = '507f1f77bcf86cd799439001';
        const upperHex = lowerHex.toUpperCase();
        expect(lowerHex).not.toBe(upperHex);

        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: upperHex,
                actor_user_id: lowerHex,
            })
        ).rejects.toThrow('cannot_deactivate_self');

        expect(usersRepository.updateById).not.toHaveBeenCalled();
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

    it('rejects self-target in the reverse casing direction too (uppercase actor, lowercase target)', async () => {
        const lowerHex = '507f1f77bcf86cd799439001';
        const upperHex = lowerHex.toUpperCase();

        await expect(
            usersService.deactivateUserAndRevokeSessions({
                user_id: lowerHex,
                actor_user_id: upperHex,
            })
        ).rejects.toThrow('cannot_deactivate_self');

        expect(usersRepository.updateById).not.toHaveBeenCalled();
        expect(sessionsService.revokeAllSessionsForUser).not.toHaveBeenCalled();
    });

});
