const SessionsModel = require('../src/modules/sessions/sessions.model');
const sessionsRepository = require('../src/modules/sessions/sessions.repository');

describe('sessions.repository', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('createSession', () => {
        it('persists the session document through the model', async () => {
            const created = { _id: 'session-1' };
            jest.spyOn(SessionsModel, 'create').mockResolvedValue(created);
            const data = {
                user_id: 'user-1',
                refresh_token_hash: 'hash-1',
                login_method: 'sms_otp',
                expires_at: new Date(),
            };

            const result = await sessionsRepository.createSession(data);

            expect(SessionsModel.create).toHaveBeenCalledWith(data);
            expect(result).toBe(created);
        });
    });

    describe('findByRefreshTokenHash', () => {
        it('queries a single session by refresh_token_hash', async () => {
            const session = { _id: 'session-1' };
            jest.spyOn(SessionsModel, 'findOne').mockResolvedValue(session);

            const result = await sessionsRepository.findByRefreshTokenHash('hash-abc');

            expect(SessionsModel.findOne).toHaveBeenCalledWith({ refresh_token_hash: 'hash-abc' });
            expect(result).toBe(session);
        });
    });

    describe('markRevokedById', () => {
        it('sets revoked_at only on a session that is still live (revoked_at null), addressed by _id', async () => {
            jest.spyOn(SessionsModel, 'updateOne').mockResolvedValue({
                matchedCount: 1,
                modifiedCount: 1,
            });
            const revokedAt = new Date();

            await sessionsRepository.markRevokedById('session-1', revokedAt);

            // The `revoked_at: null` filter keeps the write idempotent
            // and prevents an in-flight bound logout from re-stamping
            // an already-revoked session.
            expect(SessionsModel.updateOne).toHaveBeenCalledWith(
                { _id: 'session-1', revoked_at: null },
                { $set: { revoked_at: revokedAt } }
            );
        });
    });

    describe('touchLastUsedById', () => {
        it('sets last_used_at on the session identified by id', async () => {
            jest.spyOn(SessionsModel, 'updateOne').mockResolvedValue({
                matchedCount: 1,
                modifiedCount: 1,
            });
            const lastUsedAt = new Date();

            await sessionsRepository.touchLastUsedById('session-1', lastUsedAt);

            expect(SessionsModel.updateOne).toHaveBeenCalledWith(
                { _id: 'session-1' },
                { $set: { last_used_at: lastUsedAt } }
            );
        });
    });

    describe('sessions.model schema indexes', () => {
        const indexes = SessionsModel.schema.indexes();

        function findIndex(predicate) {
            return indexes.find(([fields]) => predicate(fields));
        }

        it('declares a unique index on refresh_token_hash for direct refresh lookup', () => {
            const index = findIndex((fields) => fields.refresh_token_hash === 1);
            expect(index).toBeTruthy();
            expect(index[1]).toEqual(expect.objectContaining({ unique: true }));
        });

        it('declares an index on user_id', () => {
            const index = findIndex(
                (fields) => fields.user_id === 1 && Object.keys(fields).length === 1
            );
            expect(index).toBeTruthy();
        });

        it('declares a TTL index on expires_at so expired sessions are removed', () => {
            const index = findIndex((fields) => fields.expires_at === 1);
            expect(index).toBeTruthy();
            expect(index[1]).toEqual(expect.objectContaining({ expireAfterSeconds: 0 }));
        });
    });
});
