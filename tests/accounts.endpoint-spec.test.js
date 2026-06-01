const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: 'test-user-id' };
    next();
});

let mockOperatorAdminDeny = false;
jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => {
    if (mockOperatorAdminDeny) return res.status(403).json({ message: 'forbidden' });
    next();
});

let mockAccountContext;

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    next();
});

let mockAccountRolesDeny = false;
jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => {
    if (mockAccountRolesDeny) return res.status(403).json({ message: 'forbidden' });
    next();
});

jest.mock('../src/modules/accounts/accounts.service', () => ({
    listAccounts: jest.fn(),
    getAccountDetails: jest.fn(),
    createAccount: jest.fn(),
    updateAccount: jest.fn(),
    addUserToAccount: jest.fn(),
    editAccountMember: jest.fn(),
    inactivateAccountMember: jest.fn(),
    activateAccountMember: jest.fn(),
    removeAccountMember: jest.fn(),
    getAccountMembers: jest.fn(),
}));

const accountsService = require('../src/modules/accounts/accounts.service');
const accountsRoutes = require('../src/modules/accounts/accounts.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/accounts', accountsRoutes);
    return app;
}

// Reusable populated default-location fixture for the active-membership /
// member-list rows. Mirrors the shape user_roles.repository builds via
// .populate('default_location_id', { populate: 'destination_id' }).
const LOCATION_ID = '69e3fe91f104639da44ca501';
const CITY_ID = '69e3fe91f104639da44ca301';

function buildPopulatedDefaultLocation({
    locationId = LOCATION_ID,
    locationName = 'Damascus Hub',
    locationNameAr = 'مركز دمشق',
    locationActive = true,
    cityId = CITY_ID,
    cityName = 'Damascus',
    cityNameAr = 'دمشق',
    cityActive = true,
} = {}) {
    return {
        _id: locationId,
        name: locationName,
        name_ar: locationNameAr,
        is_active: locationActive,
        destination_id: {
            _id: cityId,
            name: cityName,
            name_ar: cityNameAr,
            type: 'city',
            is_active: cityActive,
        },
    };
}

describe('Accounts endpoint requirements (spec suite)', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        mockOperatorAdminDeny = false;
        mockAccountRolesDeny = false;

        accountsService.listAccounts.mockResolvedValue([]);
        mockAccountContext = {
            account: {
                _id: '69e3fe91f104639da44ca2af',
                name: 'Operator Account',
                account_type: 'operator',
                is_active: true,
            },
            activeMembership: {
                _id: '69e3fe91f104639da44ca300',
                role: 'admin',
                default_location_id: buildPopulatedDefaultLocation(),
            },
        };
        accountsService.getAccountDetails.mockResolvedValue({
            _id: '69e3fe91f104639da44ca2af',
            name: 'Test Account',
            account_type: 'customer',
            is_active: true,
            members_count: 2,
            created_at: new Date('2026-01-01T00:00:00.000Z'),
            updated_at: new Date('2026-01-01T00:00:00.000Z'),
        });

        accountsService.createAccount.mockResolvedValue({
            _id: '69e3fe91f104639da44ca2af',
            name: 'Test Customer Business',
            account_type: 'customer',
            is_active: true,
        });

        accountsService.updateAccount.mockResolvedValue({
            _id: '69e3fe91f104639da44ca2af',
            name: 'Updated Name',
            account_type: 'customer',
            is_active: false,
            members_count: 2,
            created_at: new Date('2026-01-01T00:00:00.000Z'),
            updated_at: new Date('2026-01-02T00:00:00.000Z'),
        });

        accountsService.addUserToAccount.mockResolvedValue({
            user: {
                _id: '69e50ac60f0fe9a7a51c6967',
                phone_number: '+963900005601',
                is_phone_verified: true,
            },
            user_role: {
                _id: '69e50ac60f0fe9a7a51c6968',
                user_id: '69e50ac60f0fe9a7a51c6967',
                account_id: '69e3fe91f104639da44ca2af',
                role: 'admin',
                is_active: true,
            },
        });

        accountsService.editAccountMember.mockResolvedValue({
            _id: '69e50ac60f0fe9a7a51c6968',
            account_id: '69e3fe91f104639da44ca2af',
            role: 'admin',
        });

        accountsService.inactivateAccountMember.mockResolvedValue({
            _id: '69e50ac60f0fe9a7a51c6968',
            is_active: false,
        });

        accountsService.activateAccountMember.mockResolvedValue({
            _id: '69e50ac60f0fe9a7a51c6968',
            is_active: true,
        });

        accountsService.removeAccountMember.mockResolvedValue({
            _id: '69e50ac60f0fe9a7a51c6968',
            is_active: false,
            is_deleted: true,
        });

        accountsService.getAccountMembers.mockResolvedValue([]);
    });

    it('GET /accounts returns accounts list contract', async () => {
        accountsService.listAccounts.mockResolvedValue([
            {
                _id: '69e3fe91f104639da44ca2af',
                name: 'Customer A',
                account_type: 'customer',
                is_active: true,
                members_count: 1,
            },
        ]);

        const response = await request(app).get('/accounts?account_type=customer');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.accounts_fetched');
        expect(response.body.data.accounts).toHaveLength(1);
        expect(response.body.data.accounts[0]).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            name: 'Customer A',
            account_type: 'customer',
        });
        expect(response.body.data.accounts[0]).not.toHaveProperty('account_profile');
    });

    it('POST /accounts rejects invalid account type', async () => {
        const response = await request(app)
            .post('/accounts')
            .send({
                name: 'Bad Account',
                account_type: 'wrong',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.account_type_invalid')).toBe(true);
    });

    it('POST /accounts creates account and returns success contract', async () => {
        const response = await request(app)
            .post('/accounts')
            .send({
                name: 'Test Customer Business',
                account_type: 'customer',
            });

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.account_created');
        expect(response.body.data).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            name: 'Test Customer Business',
            account_type: 'customer',
        });
        expect(response.body.data).not.toHaveProperty('account_profile');
    });

    it('GET /accounts/:accountId rejects invalid id', async () => {
        const response = await request(app).get('/accounts/not-an-id');

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.account_id_invalid')).toBe(true);
    });

    it('GET /accounts/:accountId returns account details contract', async () => {
        const response = await request(app).get('/accounts/69e3fe91f104639da44ca2af');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.account_fetched');
        expect(response.body.data.account).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            name: 'Test Account',
            account_type: 'customer',
        });
    });

    it('PATCH /accounts/:accountId rejects invalid is_active type', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af')
            .send({ is_active: 'not-a-boolean' });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.is_active_invalid')).toBe(true);
    });

    it('PATCH /accounts/:accountId returns updated account contract', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af')
            .send({
                name: 'Updated Name',
                is_active: false,
            });

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.account_updated');
        expect(response.body.data.account).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            name: 'Updated Name',
            is_active: false,
        });
        expect(response.body.data.account).not.toHaveProperty('account_profile');
    });

    it('GET /accounts/context/current returns context contract with hydrated default_location', async () => {
        const response = await request(app).get('/accounts/context/current');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.account_context_loaded');
        expect(response.body.data.account).toMatchObject({
            id: '69e3fe91f104639da44ca2af',
            account_type: 'operator',
            account_type_display: { key: 'operator', label: 'Operator' },
        });
        expect(response.body.data.account).not.toHaveProperty('account_profile');
        expect(response.body.data.membership).toMatchObject({
            membership_id: '69e3fe91f104639da44ca300',
            role: 'admin',
            default_location_id: LOCATION_ID,
            default_location: {
                id: LOCATION_ID,
                name: 'Damascus Hub',
                name_ar: 'مركز دمشق',
                is_active: true,
                destination_id: CITY_ID,
                destination: {
                    id: CITY_ID,
                    name: 'Damascus',
                    name_ar: 'دمشق',
                    type: 'city',
                    is_active: true,
                },
            },
        });
        expect(response.body.data.membership).not.toHaveProperty('default_ship_from_city_id');
        expect(response.body.data.membership).not.toHaveProperty('default_ship_from_city');
        expect(response.body.data.capabilities).toEqual({
            'shipments.create': false,
            'shipments.view': false,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
            'contacts.manage': false,
        });
    });

    it('GET /accounts/context/current returns null default_location when membership has none', async () => {
        mockAccountContext = {
            account: {
                _id: '69e3fe91f104639da44ca2bf',
                name: 'Customer Account',
                account_type: 'customer',
                is_active: true,
            },
            activeMembership: {
                _id: '69e3fe91f104639da44ca310',
                role: 'operations',
                default_location_id: null,
            },
        };

        const response = await request(app).get('/accounts/context/current');

        expect(response.status).toBe(200);
        expect(response.body.data.membership).toMatchObject({
            membership_id: '69e3fe91f104639da44ca310',
            role: 'operations',
            default_location_id: null,
            default_location: null,
        });
        expect(response.body.data.membership).not.toHaveProperty('default_ship_from_city_id');
        expect(response.body.data.membership).not.toHaveProperty('default_ship_from_city');
    });

    it('GET /accounts/context/current returns scan capability for customer account context', async () => {
        mockAccountContext = {
            account: {
                _id: '69e3fe91f104639da44ca2bf',
                name: 'Customer Account',
                account_type: 'customer',
                is_active: true,
            },
            activeMembership: {
                _id: '69e3fe91f104639da44ca310',
                role: 'operations',
                default_location_id: null,
            },
        };

        const response = await request(app).get('/accounts/context/current');

        expect(response.status).toBe(200);
        expect(response.body.data.account).toMatchObject({
            id: '69e3fe91f104639da44ca2bf',
            account_type: 'customer',
        });
        expect(response.body.data.membership).toMatchObject({
            membership_id: '69e3fe91f104639da44ca310',
            role: 'operations',
        });
        expect(response.body.data.capabilities).toMatchObject({
            'shipments.create': true,
            'shipments.scan': true,
            'shipments.track': true,
            'contacts.manage': true,
        });
    });

    describe('GET /accounts/context/current — shipments.view matrix', () => {
        // Production Shipments List page is gated on this capability. Only
        // admin/operations on customer or logistics accounts should be
        // allowed; drivers and any operator role must be denied.
        test.each([
            ['customer', 'admin', true],
            ['customer', 'operations', true],
            ['customer', 'driver', false],
            ['logistics', 'admin', true],
            ['logistics', 'operations', true],
            ['logistics', 'driver', false],
            ['operator', 'admin', false],
            ['operator', 'operations', false],
            ['operator', 'driver', false],
        ])('%s/%s -> shipments.view=%s', async (account_type, role, expected) => {
            mockAccountContext = {
                account: {
                    _id: '69e3fe91f104639da44ca2bf',
                    name: `${account_type} test account`,
                    account_type,
                    is_active: true,
                },
                activeMembership: {
                    _id: '69e3fe91f104639da44ca310',
                    role,
                    default_location_id: null,
                },
            };

            const response = await request(app).get('/accounts/context/current');

            expect(response.status).toBe(200);
            expect(response.body.data.capabilities['shipments.view']).toBe(expected);
        });
    });

    describe('GET /accounts/context/current — contacts.manage matrix', () => {
        // Each row asserts the contacts.manage flag on the response for the
        // (account_type, role) combination. Drivers and operator accounts must
        // resolve to false, matching the route-level guard on /contacts.
        test.each([
            ['customer', 'admin', true],
            ['customer', 'operations', true],
            ['customer', 'driver', false],
            ['logistics', 'admin', true],
            ['logistics', 'operations', true],
            ['logistics', 'driver', false],
            ['operator', 'admin', false],
            ['operator', 'operations', false],
            ['operator', 'driver', false],
        ])('%s/%s -> contacts.manage=%s', async (account_type, role, expected) => {
            mockAccountContext = {
                account: {
                    _id: '69e3fe91f104639da44ca2bf',
                    name: `${account_type} test account`,
                    account_type,
                    is_active: true,
                },
                activeMembership: {
                    _id: '69e3fe91f104639da44ca310',
                    role,
                    default_location_id: null,
                },
            };

            const response = await request(app).get('/accounts/context/current');

            expect(response.status).toBe(200);
            expect(response.body.data.capabilities['contacts.manage']).toBe(expected);
        });
    });

    it('POST /accounts/users rejects invalid role', async () => {
        const response = await request(app)
            .post('/accounts/users')
            .send({
                first_name: 'Ahmad',
                last_name: 'Ali',
                phone_number: '+963900005601',
                role: 'wrong',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.role_invalid')).toBe(true);
    });

    it('POST /accounts/users returns success contract', async () => {
        const response = await request(app)
            .post('/accounts/users')
            .send({
                first_name: 'Ahmad',
                last_name: 'Ali',
                phone_number: '+963900005601',
                role: 'admin',
            });

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.user_added_to_account');
        expect(response.body.data.user).toMatchObject({
            id: '69e50ac60f0fe9a7a51c6967',
            phone_number: '+963900005601',
        });
        expect(response.body.data.user_role).toMatchObject({
            role: 'admin',
            account_id: '69e3fe91f104639da44ca2af',
        });
    });

    it('PATCH /accounts/:accountId/members/:userRoleId rejects invalid userRoleId', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/not-an-id')
            .send({
                first_name: 'Ahmad',
                last_name: 'Ali',
                phone_number: '+963900005602',
                role: 'operations',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.user_role_id_invalid')).toBe(true);
    });

    it('PATCH /accounts/:accountId/members/:userRoleId accepts default_location_id and returns success', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968')
            .send({
                first_name: 'Ahmad',
                last_name: 'Ali',
                phone_number: '+963900005602',
                role: 'operations',
                default_location_id: LOCATION_ID,
            });

        expect(response.status).toBe(200);
        expect(response.body.message).toBe('Member updated successfully');
        expect(accountsService.editAccountMember).toHaveBeenCalledWith({
            account_id: '69e3fe91f104639da44ca2af',
            user_role_id: '69e50ac60f0fe9a7a51c6968',
            first_name: 'Ahmad',
            last_name: 'Ali',
            phone_number: '+963900005602',
            email: undefined,
            role: 'operations',
            default_location_id: LOCATION_ID,
        });
    });

    it('PATCH /accounts/:accountId/members/:userRoleId rejects malformed default_location_id', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968')
            .send({
                role: 'operations',
                default_location_id: 'not-an-id',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_invalid')).toBe(true);
    });

    it('PATCH /accounts/:accountId/members/:userRoleId rejects retired default_ship_from_city_id field name', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968')
            .send({
                role: 'operations',
                default_ship_from_city_id: LOCATION_ID,
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_forbidden')).toBe(true);
    });

    it('PATCH /accounts/:accountId/members/:userRoleId/inactivate returns success', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968/inactivate');

        expect(response.status).toBe(200);
        expect(response.body.message).toBe('Member inactivated successfully');
        expect(accountsService.inactivateAccountMember).toHaveBeenCalledWith({
            account_id: '69e3fe91f104639da44ca2af',
            user_role_id: '69e50ac60f0fe9a7a51c6968',
        });
    });

    it('PATCH /accounts/:accountId/members/:userRoleId/activate returns success', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968/activate');

        expect(response.status).toBe(200);
        expect(response.body.message).toBe('Member activated successfully');
        expect(accountsService.activateAccountMember).toHaveBeenCalledWith({
            account_id: '69e3fe91f104639da44ca2af',
            user_role_id: '69e50ac60f0fe9a7a51c6968',
        });
    });

    // Member edit — is_active is part of the unified PATCH contract. The
    // toggle in the portal Edit Member modal must save through the same
    // request as role/name/phone/default location, not via the dedicated
    // /activate /inactivate routes which remain available for row-level
    // actions.
    it('PATCH /accounts/:accountId/members/:userRoleId forwards is_active=false alongside other fields', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968')
            .send({
                first_name: 'Ahmad',
                last_name: 'Ali',
                phone_number: '+963900005602',
                role: 'operations',
                default_location_id: LOCATION_ID,
                is_active: false,
            });

        expect(response.status).toBe(200);
        expect(response.body.message).toBe('Member updated successfully');
        expect(accountsService.editAccountMember).toHaveBeenCalledWith(
            expect.objectContaining({
                account_id: '69e3fe91f104639da44ca2af',
                user_role_id: '69e50ac60f0fe9a7a51c6968',
                role: 'operations',
                default_location_id: LOCATION_ID,
                is_active: false,
            })
        );
    });

    it('PATCH /accounts/:accountId/members/:userRoleId forwards is_active=true to reactivate', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968')
            .send({
                role: 'admin',
                is_active: true,
            });

        expect(response.status).toBe(200);
        expect(accountsService.editAccountMember).toHaveBeenCalledWith(
            expect.objectContaining({
                role: 'admin',
                is_active: true,
            })
        );
    });

    it('PATCH /accounts/:accountId/members/:userRoleId rejects non-boolean is_active at the validator', async () => {
        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968')
            .send({
                role: 'operations',
                is_active: 'not-a-boolean',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(response.body.errors.some((err) => err.message_key === 'validation.is_active_invalid')).toBe(true);
        expect(accountsService.editAccountMember).not.toHaveBeenCalled();
    });

    // express-validator's `.isBoolean()` accepts the strings "true"
    // and "false" (and "0"/"1") as valid. The unified member edit
    // contract requires real JSON booleans only — string booleans
    // must reject, otherwise the service receives a truthy "false"
    // string that bypasses the last-active-admin guard while Mongoose
    // boolean-casts it on persist.
    it.each(['"false"', '"true"', '0', '1', 'null'])(
        'PATCH /accounts/:accountId/members/:userRoleId rejects is_active=%s as a non-boolean (no string-boolean coercion)',
        async (raw) => {
            const value = JSON.parse(raw);
            const response = await request(app)
                .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968')
                .send({
                    role: 'operations',
                    is_active: value,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.is_active_invalid')).toBe(true);
            expect(accountsService.editAccountMember).not.toHaveBeenCalled();
        }
    );

    it('PATCH /accounts/:accountId/members/:userRoleId surfaces last_active_admin_required when service rejects status flip', async () => {
        accountsService.editAccountMember.mockRejectedValueOnce(new Error('last_active_admin_required'));

        const response = await request(app)
            .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968')
            .send({
                role: 'admin',
                is_active: false,
            });

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('account.last_active_admin_required');
    });

    it('DELETE /accounts/:accountId/members/:userRoleId returns success', async () => {
        const response = await request(app)
            .delete('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968');

        expect(response.status).toBe(200);
        expect(response.body.message).toBe('Member removed successfully');
        expect(accountsService.removeAccountMember).toHaveBeenCalledWith({
            account_id: '69e3fe91f104639da44ca2af',
            user_role_id: '69e50ac60f0fe9a7a51c6968',
        });
    });

    describe('Member create — default_location_id forwarding', () => {
        it('POST /accounts/users forwards default_location_id to the service', async () => {
            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Layla',
                    last_name: 'Khalil',
                    phone_number: '+963900005611',
                    role: 'driver',
                    default_location_id: LOCATION_ID,
                });

            expect(response.status).toBe(201);
            expect(accountsService.addUserToAccount).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: '69e3fe91f104639da44ca2af',
                    role: 'driver',
                    default_location_id: LOCATION_ID,
                })
            );
        });

        it('POST /accounts/users still works without default_location_id (controller forwards undefined)', async () => {
            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Omar',
                    last_name: 'Hassan',
                    phone_number: '+963900005612',
                    role: 'admin',
                });

            expect(response.status).toBe(201);
            const callArg = accountsService.addUserToAccount.mock.calls[0][0];
            // Controller passes undefined through; the service decides
            // whether the active account requires the field.
            expect(callArg.default_location_id).toBeUndefined();
        });

        it('POST /accounts/:accountId/members forwards default_location_id (operator-admin path)', async () => {
            const response = await request(app)
                .post('/accounts/69e3fe91f104639da44ca2af/members')
                .send({
                    first_name: 'Yara',
                    last_name: 'Saleh',
                    phone_number: '+963900005613',
                    role: 'operations',
                    default_location_id: LOCATION_ID,
                });

            expect(response.status).toBe(201);
            expect(accountsService.addUserToAccount).toHaveBeenCalledWith(
                expect.objectContaining({
                    default_location_id: LOCATION_ID,
                })
            );
        });

        it('POST /accounts/users rejects a malformed default_location_id at the validator', async () => {
            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Bad',
                    last_name: 'Location',
                    phone_number: '+963900005614',
                    role: 'admin',
                    default_location_id: 'not-an-id',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_invalid')).toBe(true);
            expect(accountsService.addUserToAccount).not.toHaveBeenCalled();
        });

        // Empty string is not a "missing" value — it must be rejected as
        // invalid by the validator, regardless of the active account
        // type. This guards against `?? null` / `|| null` collapsing in
        // form code that would otherwise let `""` reach the service as
        // "no default" and bypass the logistics requirement.
        it('POST /accounts/users rejects empty-string default_location_id as invalid (validator-level)', async () => {
            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Empty',
                    last_name: 'String',
                    phone_number: '+963900005626',
                    role: 'admin',
                    default_location_id: '',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_invalid')).toBe(true);
            expect(accountsService.addUserToAccount).not.toHaveBeenCalled();
        });

        // The active account context in the default mock is operator
        // (i.e. exempt from the requirement), so the empty-string body
        // would otherwise reach the service with the field treated as
        // absent. The validator must still surface "invalid", not pass
        // through.
        it('POST /accounts/users on a non-logistics (operator) active context still rejects empty-string default_location_id', async () => {
            mockAccountContext = {
                account: {
                    _id: '69e3fe91f104639da44ca2af',
                    name: 'Operator Account',
                    account_type: 'operator',
                    is_active: true,
                },
                activeMembership: {
                    _id: '69e3fe91f104639da44ca300',
                    role: 'admin',
                    default_location_id: null,
                },
            };

            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Empty',
                    last_name: 'String',
                    phone_number: '+963900005627',
                    role: 'admin',
                    default_location_id: '',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_invalid')).toBe(true);
            expect(accountsService.addUserToAccount).not.toHaveBeenCalled();
        });

        // Operator-admin path. Same shape as above; account-type
        // resolution lives in the service, but the validator runs first
        // and must still reject the empty string.
        it('POST /accounts/:accountId/members on a logistics target rejects empty-string default_location_id as invalid', async () => {
            const response = await request(app)
                .post('/accounts/69e3fe91f104639da44ca2bf/members')
                .send({
                    first_name: 'Empty',
                    last_name: 'String',
                    phone_number: '+963900005628',
                    role: 'driver',
                    default_location_id: '',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_invalid')).toBe(true);
            expect(accountsService.addUserToAccount).not.toHaveBeenCalled();
        });

        // Edit path — same rule on the active-account variant.
        it('PATCH /accounts/users/:userRoleId rejects empty-string default_location_id as invalid', async () => {
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                .send({
                    role: 'driver',
                    default_location_id: '',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_invalid')).toBe(true);
            expect(accountsService.editAccountMember).not.toHaveBeenCalled();
        });

        it('POST /accounts/users rejects retired default_ship_from_city_id field name', async () => {
            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Old',
                    last_name: 'Field',
                    phone_number: '+963900005624',
                    role: 'admin',
                    default_ship_from_city_id: LOCATION_ID,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_forbidden')).toBe(true);
            expect(accountsService.addUserToAccount).not.toHaveBeenCalled();
        });

        it('POST /accounts/:accountId/members rejects retired default_ship_from_city_id field name on the operator-admin path', async () => {
            const response = await request(app)
                .post('/accounts/69e3fe91f104639da44ca2af/members')
                .send({
                    first_name: 'Old',
                    last_name: 'Field',
                    phone_number: '+963900005625',
                    role: 'admin',
                    default_ship_from_city_id: LOCATION_ID,
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_forbidden')).toBe(true);
            expect(accountsService.addUserToAccount).not.toHaveBeenCalled();
        });

        it('POST /accounts/users surfaces user_already_member_of_account with the membership message_key', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('user_already_member_of_account')
            );

            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Dup',
                    last_name: 'Member',
                    phone_number: '+963900005700',
                    role: 'operations',
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('account.user_already_member_of_account');
            expect(response.body.message).toBe('User already belongs to this account');
        });

        it('POST /accounts/:accountId/members surfaces user_already_member_of_account with the membership message_key', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('user_already_member_of_account')
            );

            const response = await request(app)
                .post('/accounts/69e3fe91f104639da44ca2af/members')
                .send({
                    first_name: 'Dup',
                    last_name: 'Member',
                    phone_number: '+963900005701',
                    role: 'admin',
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('account.user_already_member_of_account');
            expect(response.body.message).toBe('User already belongs to this account');
        });

        // The service must never let raw Mongo duplicate-key text escape, but
        // the endpoint contract is the place to pin that the response body
        // carries no Mongo internals for the well-known domain conflict. Both
        // operator-admin and active-account variants are pinned.
        it('POST /accounts/users response carries no Mongo duplicate-key internals for user_already_member_of_account', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('user_already_member_of_account')
            );

            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Dup',
                    last_name: 'Member',
                    phone_number: '+963900005702',
                    role: 'admin',
                });

            expect(response.status).toBe(400);
            const bodyText = JSON.stringify(response.body);
            for (const forbidden of ['E11000', 'duplicate key', 'ObjectId(', 'user_roles', 'shanoo']) {
                expect(bodyText).not.toContain(forbidden);
            }
        });

        it('POST /accounts/:accountId/members response carries no Mongo duplicate-key internals for user_already_member_of_account', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('user_already_member_of_account')
            );

            const response = await request(app)
                .post('/accounts/69e3fe91f104639da44ca2af/members')
                .send({
                    first_name: 'Dup',
                    last_name: 'Member',
                    phone_number: '+963900005703',
                    role: 'admin',
                });

            expect(response.status).toBe(400);
            const bodyText = JSON.stringify(response.body);
            for (const forbidden of ['E11000', 'duplicate key', 'ObjectId(', 'user_roles', 'shanoo']) {
                expect(bodyText).not.toContain(forbidden);
            }
        });

        it('POST /accounts/users surfaces user_email_already_in_use with the validation message_key', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('user_email_already_in_use')
            );

            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Email',
                    last_name: 'Taken',
                    phone_number: '+963900005704',
                    role: 'admin',
                    email: 'taken@example.com',
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('validation.user_email_already_in_use');
            expect(response.body.message).toBe('Email is already in use by another user');
            const bodyText = JSON.stringify(response.body);
            for (const forbidden of ['E11000', 'duplicate key', 'ObjectId(', 'users']) {
                expect(bodyText).not.toContain(forbidden);
            }
        });

        it('POST /accounts/:accountId/members surfaces user_email_already_in_use with the validation message_key', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('user_email_already_in_use')
            );

            const response = await request(app)
                .post('/accounts/69e3fe91f104639da44ca2af/members')
                .send({
                    first_name: 'Email',
                    last_name: 'Taken',
                    phone_number: '+963900005705',
                    role: 'admin',
                    email: 'taken@example.com',
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('validation.user_email_already_in_use');
            expect(response.body.message).toBe('Email is already in use by another user');
            const bodyText = JSON.stringify(response.body);
            for (const forbidden of ['E11000', 'duplicate key', 'ObjectId(', 'users']) {
                expect(bodyText).not.toContain(forbidden);
            }
        });

        // Pathological re-read miss after a phone duplicate-key race. The
        // service throws the typed conflict and the endpoint must surface a
        // 409 with a stable message_key, never raw Mongo text.
        it('POST /accounts/users surfaces user_phone_duplicate_conflict as a 409 with the validation message_key', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('user_phone_duplicate_conflict')
            );

            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Phone',
                    last_name: 'Race',
                    phone_number: '+963900005706',
                    role: 'admin',
                });

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe('validation.user_phone_duplicate_conflict');
            const bodyText = JSON.stringify(response.body);
            for (const forbidden of ['E11000', 'duplicate key', 'ObjectId(', 'users']) {
                expect(bodyText).not.toContain(forbidden);
            }
        });

        it('POST /accounts/:accountId/members surfaces user_phone_duplicate_conflict as a 409 with the validation message_key', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('user_phone_duplicate_conflict')
            );

            const response = await request(app)
                .post('/accounts/69e3fe91f104639da44ca2af/members')
                .send({
                    first_name: 'Phone',
                    last_name: 'Race',
                    phone_number: '+963900005707',
                    role: 'admin',
                });

            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe('validation.user_phone_duplicate_conflict');
            const bodyText = JSON.stringify(response.body);
            for (const forbidden of ['E11000', 'duplicate key', 'ObjectId(', 'users']) {
                expect(bodyText).not.toContain(forbidden);
            }
        });

        it('POST /accounts/users surfaces the member_default_location_required service error', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('member_default_location_required')
            );

            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'No',
                    last_name: 'Location',
                    phone_number: '+963900005615',
                    role: 'admin',
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('validation.member_default_location_required');
        });

        it('POST /accounts/users surfaces the member_default_location_invalid_or_inactive service error', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('member_default_location_invalid_or_inactive')
            );

            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Bad',
                    last_name: 'Location',
                    phone_number: '+963900005616',
                    role: 'admin',
                    default_location_id: LOCATION_ID,
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('validation.member_default_location_invalid_or_inactive');
        });

        it('POST /accounts/users surfaces the member_default_location_account_mismatch service error', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('member_default_location_account_mismatch')
            );

            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Wrong',
                    last_name: 'Account',
                    phone_number: '+963900005617',
                    role: 'admin',
                    default_location_id: LOCATION_ID,
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('validation.member_default_location_account_mismatch');
        });

        it('POST /accounts/users surfaces the member_default_location_destination_invalid service error', async () => {
            accountsService.addUserToAccount.mockRejectedValueOnce(
                new Error('member_default_location_destination_invalid')
            );

            const response = await request(app)
                .post('/accounts/users')
                .send({
                    first_name: 'Bad',
                    last_name: 'Destination',
                    phone_number: '+963900005618',
                    role: 'admin',
                    default_location_id: LOCATION_ID,
                });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('validation.member_default_location_destination_invalid');
        });
    });

    describe('Member list responses — default_location hydration', () => {
        const memberRow = {
            _id: '69e50ac60f0fe9a7a51c6968',
            role: 'operations',
            is_active: true,
            default_location_id: buildPopulatedDefaultLocation(),
            user_id: {
                _id: '69e50ac60f0fe9a7a51c6967',
                first_name: 'Ahmad',
                last_name: 'Ali',
                phone_number: '+963900005601',
                email: 'ahmad@example.com',
                is_phone_verified: true,
            },
        };

        it('GET /accounts/:accountId/members returns hydrated default_location and not the retired city fields', async () => {
            accountsService.getAccountMembers.mockResolvedValueOnce([memberRow]);

            const response = await request(app).get('/accounts/69e3fe91f104639da44ca2af/members');

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.members_fetched');
            expect(response.body.data.members).toHaveLength(1);
            expect(response.body.data.members[0]).toMatchObject({
                user_role_id: '69e50ac60f0fe9a7a51c6968',
                role: 'operations',
                is_active: true,
                default_location_id: LOCATION_ID,
                default_location: {
                    id: LOCATION_ID,
                    name: 'Damascus Hub',
                    name_ar: 'مركز دمشق',
                    is_active: true,
                    destination_id: CITY_ID,
                    destination: {
                        id: CITY_ID,
                        name: 'Damascus',
                        name_ar: 'دمشق',
                        type: 'city',
                        is_active: true,
                    },
                },
            });
            expect(response.body.data.members[0]).not.toHaveProperty('default_ship_from_city_id');
            expect(response.body.data.members[0]).not.toHaveProperty('default_ship_from_city');
            // Role is emitted as a backend DisplayValue alongside the raw enum.
            expect(response.body.data.members[0].role).toBe('operations');
            expect(response.body.data.members[0].role_display).toEqual({ key: 'operations', label: 'Operations' });
            // The selectable role options ride on the list for the picker.
            expect(response.body.data.role_options).toEqual([
                { key: 'admin', label: 'Admin' },
                { key: 'operations', label: 'Operations' },
                { key: 'driver', label: 'Driver' },
            ]);
        });

        it('GET /accounts/users returns hydrated default_location and not the retired city fields', async () => {
            accountsService.getAccountMembers.mockResolvedValueOnce([memberRow]);

            const response = await request(app).get('/accounts/users');

            expect(response.status).toBe(200);
            expect(response.body.data.members[0]).toMatchObject({
                default_location_id: LOCATION_ID,
                default_location: {
                    id: LOCATION_ID,
                    destination: {
                        id: CITY_ID,
                        type: 'city',
                    },
                },
            });
            expect(response.body.data.members[0]).not.toHaveProperty('default_ship_from_city_id');
            expect(response.body.data.members[0]).not.toHaveProperty('default_ship_from_city');
            // role_display per row + role_options on the list for the picker.
            expect(response.body.data.members[0].role_display).toEqual({ key: 'operations', label: 'Operations' });
            expect(response.body.data.role_options).toEqual([
                { key: 'admin', label: 'Admin' },
                { key: 'operations', label: 'Operations' },
                { key: 'driver', label: 'Driver' },
            ]);
        });

        it('GET /accounts/users returns null default_location when membership has none', async () => {
            const memberWithoutLocation = {
                ...memberRow,
                default_location_id: null,
            };
            accountsService.getAccountMembers.mockResolvedValueOnce([memberWithoutLocation]);

            const response = await request(app).get('/accounts/users');

            expect(response.status).toBe(200);
            expect(response.body.data.members[0]).toMatchObject({
                default_location_id: null,
                default_location: null,
            });
        });
    });

    describe('Member management is admin-only on the active-account path', () => {
        // /accounts/users (POST + GET + member management) is gated by
        // requireAccountRoles(['admin']). Operations, drivers, and
        // unrelated roles must not be able to manage members through it.
        // The mock is deny-aware via mockAccountRolesDeny so we prove the
        // gate is in the chain without resolving real roles.
        it('POST /accounts/users denies non-admin (operations) callers with 403', async () => {
            mockAccountRolesDeny = true;
            const response = await request(app)
                .post('/accounts/users')
                .send({ first_name: 'O', last_name: 'U', phone_number: '+963900005617', role: 'admin' });
            expect(response.status).toBe(403);
            expect(accountsService.addUserToAccount).not.toHaveBeenCalled();
        });

        it('GET /accounts/users denies non-admin (operations) callers with 403', async () => {
            mockAccountRolesDeny = true;
            const response = await request(app).get('/accounts/users');
            expect(response.status).toBe(403);
        });

        it('PATCH /accounts/users/:userRoleId denies non-admin with 403', async () => {
            mockAccountRolesDeny = true;
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                .send({ role: 'operations' });
            expect(response.status).toBe(403);
            expect(accountsService.editAccountMember).not.toHaveBeenCalled();
        });

        it('PATCH /accounts/users/:userRoleId/activate denies non-admin with 403', async () => {
            mockAccountRolesDeny = true;
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968/activate');
            expect(response.status).toBe(403);
            expect(accountsService.activateAccountMember).not.toHaveBeenCalled();
        });

        it('PATCH /accounts/users/:userRoleId/inactivate denies non-admin with 403', async () => {
            mockAccountRolesDeny = true;
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968/inactivate');
            expect(response.status).toBe(403);
            expect(accountsService.inactivateAccountMember).not.toHaveBeenCalled();
        });

        it('DELETE /accounts/users/:userRoleId denies non-admin with 403', async () => {
            mockAccountRolesDeny = true;
            const response = await request(app)
                .delete('/accounts/users/69e50ac60f0fe9a7a51c6968');
            expect(response.status).toBe(403);
            expect(accountsService.removeAccountMember).not.toHaveBeenCalled();
        });
    });

    describe('Active-account member management — admin happy path', () => {
        // The new /accounts/users/:userRoleId* routes resolve account_id
        // from req.account so a customer/logistics admin can manage their
        // own account's members without the operator-admin tool. They
        // forward to the same service methods used by the operator-admin
        // path.
        it('PATCH /accounts/users/:userRoleId forwards active account id to editAccountMember', async () => {
            accountsService.editAccountMember.mockResolvedValueOnce(undefined);
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                .send({
                    first_name: 'Layla',
                    last_name: 'Khalil',
                    role: 'driver',
                    default_location_id: LOCATION_ID,
                });

            expect(response.status).toBe(200);
            expect(response.body.message).toBe('Member updated successfully');
            expect(accountsService.editAccountMember).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: '69e3fe91f104639da44ca2af',
                    user_role_id: '69e50ac60f0fe9a7a51c6968',
                    role: 'driver',
                    default_location_id: LOCATION_ID,
                })
            );
        });

        it('PATCH /accounts/users/:userRoleId rejects malformed default_location_id', async () => {
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                .send({ role: 'driver', default_location_id: 'not-an-id' });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_invalid')).toBe(true);
            expect(accountsService.editAccountMember).not.toHaveBeenCalled();
        });

        it('PATCH /accounts/users/:userRoleId rejects retired default_ship_from_city_id field name', async () => {
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                .send({ role: 'driver', default_ship_from_city_id: LOCATION_ID });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.member_default_location_id_forbidden')).toBe(true);
            expect(accountsService.editAccountMember).not.toHaveBeenCalled();
        });

        it('PATCH /accounts/users/:userRoleId surfaces member_default_location_required service error', async () => {
            accountsService.editAccountMember.mockRejectedValueOnce(new Error('member_default_location_required'));

            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                .send({ role: 'driver', default_location_id: null });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('validation.member_default_location_required');
        });

        it('PATCH /accounts/users/:userRoleId/activate forwards active account id', async () => {
            accountsService.activateAccountMember.mockResolvedValueOnce(undefined);
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968/activate');

            expect(response.status).toBe(200);
            expect(accountsService.activateAccountMember).toHaveBeenCalledWith({
                account_id: '69e3fe91f104639da44ca2af',
                user_role_id: '69e50ac60f0fe9a7a51c6968',
            });
        });

        it('PATCH /accounts/users/:userRoleId/inactivate forwards active account id', async () => {
            accountsService.inactivateAccountMember.mockResolvedValueOnce(undefined);
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968/inactivate');

            expect(response.status).toBe(200);
            expect(accountsService.inactivateAccountMember).toHaveBeenCalledWith({
                account_id: '69e3fe91f104639da44ca2af',
                user_role_id: '69e50ac60f0fe9a7a51c6968',
            });
        });

        // is_active joins the unified PATCH contract on the active-account
        // path the same way it joins the operator-admin path. The active
        // /activate and /inactivate routes stay available for row-level
        // toggles but are not required for modal-driven member edits.
        it('PATCH /accounts/users/:userRoleId forwards is_active=false to editAccountMember', async () => {
            accountsService.editAccountMember.mockResolvedValueOnce(undefined);
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                .send({
                    role: 'driver',
                    is_active: false,
                });

            expect(response.status).toBe(200);
            expect(accountsService.editAccountMember).toHaveBeenCalledWith(
                expect.objectContaining({
                    account_id: '69e3fe91f104639da44ca2af',
                    user_role_id: '69e50ac60f0fe9a7a51c6968',
                    role: 'driver',
                    is_active: false,
                })
            );
        });

        it('PATCH /accounts/users/:userRoleId rejects non-boolean is_active at the validator', async () => {
            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                .send({
                    role: 'driver',
                    is_active: 'nope',
                });

            expect(response.status).toBe(400);
            expect(response.body.message).toBe('validation_failed');
            expect(response.body.errors.some((err) => err.message_key === 'validation.is_active_invalid')).toBe(true);
            expect(accountsService.editAccountMember).not.toHaveBeenCalled();
        });

        // Active-account path: strict JSON-boolean contract. String
        // booleans and numeric 0/1 are not accepted; coercion would
        // let "false" survive truthy through the service guard and
        // then get cast to false on persist.
        it.each(['"false"', '"true"', '0', '1', 'null'])(
            'PATCH /accounts/users/:userRoleId rejects is_active=%s as a non-boolean (no string-boolean coercion)',
            async (raw) => {
                const value = JSON.parse(raw);
                const response = await request(app)
                    .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                    .send({
                        role: 'driver',
                        is_active: value,
                    });

                expect(response.status).toBe(400);
                expect(response.body.message).toBe('validation_failed');
                expect(response.body.errors.some((err) => err.message_key === 'validation.is_active_invalid')).toBe(true);
                expect(accountsService.editAccountMember).not.toHaveBeenCalled();
            }
        );

        it('DELETE /accounts/users/:userRoleId forwards active account id', async () => {
            accountsService.removeAccountMember.mockResolvedValueOnce(undefined);
            const response = await request(app)
                .delete('/accounts/users/69e50ac60f0fe9a7a51c6968');

            expect(response.status).toBe(200);
            expect(accountsService.removeAccountMember).toHaveBeenCalledWith({
                account_id: '69e3fe91f104639da44ca2af',
                user_role_id: '69e50ac60f0fe9a7a51c6968',
            });
        });

        // last_active_admin_required must surface as a controlled 400
        // with message_key = account.last_active_admin_required, not as a
        // generic error. This regression-locks the
        // messageKeys.accounts.lastActiveAdminRequired (vs the typo
        // messageKeys.account.lastActiveAdminRequired) used to throw a
        // generic 500-style payload here.
        it('PATCH /accounts/users/:userRoleId surfaces last_active_admin_required as 400 with the expected message_key', async () => {
            accountsService.editAccountMember.mockRejectedValueOnce(new Error('last_active_admin_required'));

            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968')
                .send({ role: 'driver' });

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('account.last_active_admin_required');
            expect(response.body.message).toBeTruthy();
        });

        it('PATCH /accounts/users/:userRoleId/inactivate surfaces last_active_admin_required as 400 with the expected message_key', async () => {
            accountsService.inactivateAccountMember.mockRejectedValueOnce(new Error('last_active_admin_required'));

            const response = await request(app)
                .patch('/accounts/users/69e50ac60f0fe9a7a51c6968/inactivate');

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('account.last_active_admin_required');
            expect(response.body.message).toBeTruthy();
        });

        it('DELETE /accounts/users/:userRoleId surfaces last_active_admin_required as 400 with the expected message_key', async () => {
            accountsService.removeAccountMember.mockRejectedValueOnce(new Error('last_active_admin_required'));

            const response = await request(app)
                .delete('/accounts/users/69e50ac60f0fe9a7a51c6968');

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('account.last_active_admin_required');
            expect(response.body.message).toBeTruthy();
        });
    });

    describe('Member management is operator-admin-only on the account-id path', () => {
        // /accounts/:accountId/members{,/:userRoleId{,/inactivate,/activate}}
        // remain operator-admin tools (create/edit/activate/inactivate/remove).
        // Non-operator-admin callers must be denied at the route gate.
        it('POST /accounts/:accountId/members denies non-operator-admin with 403', async () => {
            mockOperatorAdminDeny = true;
            const response = await request(app)
                .post('/accounts/69e3fe91f104639da44ca2af/members')
                .send({
                    first_name: 'Op',
                    last_name: 'User',
                    phone_number: '+963900005621',
                    role: 'admin',
                });
            expect(response.status).toBe(403);
            expect(accountsService.addUserToAccount).not.toHaveBeenCalled();
        });

        it('PATCH /accounts/:accountId/members/:userRoleId denies non-operator-admin with 403', async () => {
            mockOperatorAdminDeny = true;
            const response = await request(app)
                .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968')
                .send({ role: 'operations' });
            expect(response.status).toBe(403);
            expect(accountsService.editAccountMember).not.toHaveBeenCalled();
        });

        it('PATCH .../activate denies non-operator-admin with 403', async () => {
            mockOperatorAdminDeny = true;
            const response = await request(app)
                .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968/activate');
            expect(response.status).toBe(403);
            expect(accountsService.activateAccountMember).not.toHaveBeenCalled();
        });

        it('PATCH .../inactivate denies non-operator-admin with 403', async () => {
            mockOperatorAdminDeny = true;
            const response = await request(app)
                .patch('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968/inactivate');
            expect(response.status).toBe(403);
            expect(accountsService.inactivateAccountMember).not.toHaveBeenCalled();
        });

        it('DELETE /accounts/:accountId/members/:userRoleId denies non-operator-admin with 403', async () => {
            mockOperatorAdminDeny = true;
            const response = await request(app)
                .delete('/accounts/69e3fe91f104639da44ca2af/members/69e50ac60f0fe9a7a51c6968');
            expect(response.status).toBe(403);
            expect(accountsService.removeAccountMember).not.toHaveBeenCalled();
        });
    });
});
