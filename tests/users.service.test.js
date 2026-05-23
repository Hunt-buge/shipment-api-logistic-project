jest.mock('../src/modules/users/users.repository', () => ({
    findByPhoneNumber: jest.fn(),
    createUser: jest.fn(),
    findById: jest.fn(),
    markPhoneAsVerified: jest.fn(),
    updateById: jest.fn(),
}));

const usersService = require('../src/modules/users/users.service');
const usersRepository = require('../src/modules/users/users.repository');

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
