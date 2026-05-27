// SHA-55 operator-admin deactivate-user endpoint contract.
//
// Locks in:
//   - POST /users/:user_id/deactivate
//
// The route is guarded by authMiddleware + requireOperatorAdmin. The
// service layer is mocked so this file exercises only the route
// plumbing, validators, authorization, and response shaping. The
// service composition (sets `users.is_active=false`, then revokes
// every live session) is covered in `tests/sessions.service.test.js`
// (`revokeAllSessionsForUser`) and the underlying repository tests.

const express = require('express');
const request = require('supertest');

const ACTIVE_USER_ID = '507f1f77bcf86cd799439001';
const TARGET_USER_ID = '507f1f77bcf86cd7994390a0';

let mockOperatorAdmin;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: ACTIVE_USER_ID };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => {
    if (!mockOperatorAdmin) {
        return res.status(403).json({ message_key: 'auth.forbidden' });
    }
    next();
});

jest.mock('../src/modules/users/users.service', () => ({
    deactivateUserAndRevokeSessions: jest.fn(),
}));

const usersService = require('../src/modules/users/users.service');
const usersRoutes = require('../src/modules/users/users.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/users', usersRoutes);
    return app;
}

function buildDeactivationResult(overrides = {}) {
    return {
        user: {
            _id: TARGET_USER_ID,
            is_active: false,
            phone_number: '+963991234567',
        },
        revokedCount: 2,
        revokedAt: new Date('2026-05-27T10:00:00.000Z'),
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockOperatorAdmin = true;
    usersService.deactivateUserAndRevokeSessions.mockResolvedValue(buildDeactivationResult());
});

describe('POST /users/:user_id/deactivate', () => {
    it('requires operator admin (403 when requireOperatorAdmin denies, service never reached)', async () => {
        mockOperatorAdmin = false;
        const app = buildApp();

        const res = await request(app).post(`/users/${TARGET_USER_ID}/deactivate`);

        expect(res.status).toBe(403);
        expect(usersService.deactivateUserAndRevokeSessions).not.toHaveBeenCalled();
    });

    it('rejects a non-MongoId :user_id at the validator (400, service never reached)', async () => {
        const app = buildApp();

        const res = await request(app).post('/users/not-a-mongo-id/deactivate');

        expect(res.status).toBe(400);
        expect(usersService.deactivateUserAndRevokeSessions).not.toHaveBeenCalled();
    });

    it('forwards :user_id and the authenticated actor_user_id to the service and returns the deactivation result', async () => {
        const app = buildApp();

        const res = await request(app).post(`/users/${TARGET_USER_ID}/deactivate`);

        expect(res.status).toBe(200);
        expect(usersService.deactivateUserAndRevokeSessions).toHaveBeenCalledTimes(1);
        expect(usersService.deactivateUserAndRevokeSessions).toHaveBeenCalledWith({
            user_id: TARGET_USER_ID,
            actor_user_id: ACTIVE_USER_ID,
        });
        expect(res.body).toEqual({
            message: 'user_deactivated',
            data: {
                user_id: TARGET_USER_ID,
                is_active: false,
                revoked_sessions_count: 2,
                revoked_at: '2026-05-27T10:00:00.000Z',
            },
        });
    });

    it('emits a single structured audit log on success carrying actor, target, revoked-count, and timestamp', async () => {
        const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
        const app = buildApp();

        const res = await request(app).post(`/users/${TARGET_USER_ID}/deactivate`);

        expect(res.status).toBe(200);
        expect(infoSpy).toHaveBeenCalledTimes(1);
        const logLine = infoSpy.mock.calls[0].join(' ');
        expect(logLine).toContain('[users.admin] action=deactivate');
        expect(logLine).toContain(`actor_user_id=${ACTIVE_USER_ID}`);
        expect(logLine).toContain(`target_user_id=${TARGET_USER_ID}`);
        expect(logLine).toContain('revoked_sessions_count=2');
        expect(logLine).toContain('at=2026-05-27T10:00:00.000Z');

        infoSpy.mockRestore();
    });

    it('returns 400 cannot_deactivate_self when the service rejects a self-target', async () => {
        usersService.deactivateUserAndRevokeSessions.mockRejectedValue(
            new Error('cannot_deactivate_self')
        );
        const app = buildApp();

        const res = await request(app).post(`/users/${TARGET_USER_ID}/deactivate`);

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ message: 'cannot_deactivate_self' });
    });

    it('returns 403 with the forbidden message_key when the service rejects with forbidden_operator_admin', async () => {
        usersService.deactivateUserAndRevokeSessions.mockRejectedValue(
            new Error('forbidden_operator_admin')
        );
        const app = buildApp();

        const res = await request(app).post(`/users/${TARGET_USER_ID}/deactivate`);

        expect(res.status).toBe(403);
        expect(res.body.message_key).toBe('auth.forbidden');
        expect(typeof res.body.message).toBe('string');
        expect(res.body.message.length).toBeGreaterThan(0);
    });

    it('returns 404 when the target user_id does not exist', async () => {
        usersService.deactivateUserAndRevokeSessions.mockRejectedValue(new Error('user_not_found'));
        const app = buildApp();

        const res = await request(app).post(`/users/${TARGET_USER_ID}/deactivate`);

        expect(res.status).toBe(404);
        expect(res.body).toEqual({ message: 'user_not_found' });
    });

    it('returns 500 with a generic body for any unexpected error (no error.message leak)', async () => {
        usersService.deactivateUserAndRevokeSessions.mockRejectedValue(new Error('mongo_unavailable'));
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const app = buildApp();

        const res = await request(app).post(`/users/${TARGET_USER_ID}/deactivate`);

        expect(res.status).toBe(500);
        expect(res.body).toEqual({ message: 'internal_server_error' });
        warnSpy.mockRestore();
    });
});
