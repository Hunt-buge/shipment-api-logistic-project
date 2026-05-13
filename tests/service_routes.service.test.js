jest.mock('../src/modules/service_routes/service_routes.repository', () => ({
    createRoute: jest.fn(),
    findById: jest.fn(),
    findByOriginLocations: jest.fn(),
    findByOriginLocation: jest.fn(),
    updateById: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
    findAll: jest.fn(),
}));

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/partners/partners.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRolesByUserId: jest.fn(),
}));

// account_coverage runtime module was removed; service_routes never
// imported it. There is nothing to mock for the boundary check anymore.

const serviceRoutesService = require('../src/modules/service_routes/service_routes.service');
const serviceRoutesRepository = require('../src/modules/service_routes/service_routes.repository');
const locationsRepository = require('../src/modules/locations/locations.repository');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const partnersRepository = require('../src/modules/partners/partners.repository');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');

const OWNER_ACCOUNT = '507f1f77bcf86cd799430001';
const OWNER_LOCATION = '507f1f77bcf86cd799430002';
const FROM_CITY = '507f1f77bcf86cd799430003';
const TO_CITY = '507f1f77bcf86cd799430004';
const TARGET_ACCOUNT = '507f1f77bcf86cd799430005';
const TARGET_LOCATION = '507f1f77bcf86cd799430006';
const TARGET_LOCATION_OWNER = '507f1f77bcf86cd799430007';
const OFF_PLATFORM_PARTNER = '507f1f77bcf86cd799430008';
const LINKED_PARTNER = '507f1f77bcf86cd799430009';
const ADMIN_USER = '507f1f77bcf86cd799430010';
const OPERATOR_USER = '507f1f77bcf86cd799430011';
const CUSTOMER_USER = '507f1f77bcf86cd799430012';
const OUTSIDE_USER = '507f1f77bcf86cd799430013';
const ROUTE_ID = '507f1f77bcf86cd799430020';

function rolesForLogisticsAdmin(account_id) {
    return [
        {
            user_id: ADMIN_USER,
            role: 'admin',
            account_id: { _id: account_id, account_type: 'logistics' },
        },
    ];
}

function rolesForOperatorAdmin() {
    return [
        {
            user_id: OPERATOR_USER,
            role: 'admin',
            account_id: { _id: '507f1f77bcf86cd7994300ff', account_type: 'operator' },
        },
    ];
}

function rolesForCustomerAdmin() {
    // Customer admin user has admin role ONLY on a customer account — not
    // on the logistics OWNER_ACCOUNT that owns the route. Authority gate
    // must reject this caller for any service-route write surface.
    return [
        {
            user_id: CUSTOMER_USER,
            role: 'admin',
            account_id: { _id: '507f1f77bcf86cd799430088', account_type: 'customer' },
        },
    ];
}

function rolesForOutsideAdmin(other_account_id) {
    return [
        {
            user_id: OUTSIDE_USER,
            role: 'admin',
            account_id: { _id: other_account_id, account_type: 'logistics' },
        },
    ];
}

function defaultMocks() {
    locationsRepository.findById.mockImplementation(async (id) => {
        if (String(id) === OWNER_LOCATION) {
            return {
                _id: OWNER_LOCATION,
                account_id: OWNER_ACCOUNT,
                destination_id: FROM_CITY,
                is_active: true,
                name: 'Owner Origin',
                name_ar: 'موقع الانطلاق',
            };
        }
        if (String(id) === TARGET_LOCATION) {
            return {
                _id: TARGET_LOCATION,
                account_id: TARGET_LOCATION_OWNER,
                destination_id: TO_CITY,
                is_active: true,
                name: 'Target Branch',
            };
        }
        return null;
    });

    accountsRepository.findById.mockImplementation(async (id) => {
        const accounts = {
            [OWNER_ACCOUNT]: { _id: OWNER_ACCOUNT, name: 'Owner Co', account_type: 'logistics', is_active: true },
            [TARGET_ACCOUNT]: { _id: TARGET_ACCOUNT, name: 'Target Co', account_type: 'logistics', is_active: true },
            [TARGET_LOCATION_OWNER]: { _id: TARGET_LOCATION_OWNER, name: 'Branch Owner Co', account_type: 'logistics', is_active: true },
        };
        return accounts[String(id)] || null;
    });

    destinationsRepository.findById.mockImplementation(async (id) => {
        if (String(id) === TO_CITY) {
            return { _id: TO_CITY, type: 'city', is_active: true, name: 'Aleppo' };
        }
        if (String(id) === FROM_CITY) {
            return { _id: FROM_CITY, type: 'city', is_active: true, name: 'Damascus' };
        }
        return null;
    });

    partnersRepository.findById.mockImplementation(async (id) => {
        if (String(id) === OFF_PLATFORM_PARTNER) {
            return {
                _id: OFF_PLATFORM_PARTNER,
                account_id: OWNER_ACCOUNT,
                name: 'Off-Platform Carrier',
                is_active: true,
                is_deleted: false,
                linked_account_id: null,
            };
        }
        if (String(id) === LINKED_PARTNER) {
            return {
                _id: LINKED_PARTNER,
                account_id: OWNER_ACCOUNT,
                name: 'Linked Partner',
                is_active: true,
                is_deleted: false,
                linked_account_id: TARGET_ACCOUNT,
            };
        }
        return null;
    });

    serviceRoutesRepository.createRoute.mockImplementation(async (data) => ({
        _id: ROUTE_ID,
        ...data,
        created_at: new Date('2026-05-12T00:00:00Z'),
        updated_at: new Date('2026-05-12T00:00:00Z'),
    }));
    serviceRoutesRepository.findById.mockResolvedValue(null);
    serviceRoutesRepository.findByOriginLocations.mockResolvedValue([]);
    serviceRoutesRepository.findByOriginLocation.mockResolvedValue([]);
    serviceRoutesRepository.updateById.mockImplementation(async (id, update) => ({
        _id: id,
        ...update,
    }));

    userRolesRepository.findUserRolesByUserId.mockImplementation(async (user_id) => {
        if (user_id === ADMIN_USER) return rolesForLogisticsAdmin(OWNER_ACCOUNT);
        if (user_id === OPERATOR_USER) return rolesForOperatorAdmin();
        if (user_id === CUSTOMER_USER) return rolesForCustomerAdmin();
        if (user_id === OUTSIDE_USER) return rolesForOutsideAdmin('507f1f77bcf86cd799430099');
        return [];
    });
}

describe('service_routes.service', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        defaultMocks();
    });

    describe('createRoute', () => {
        const basePayload = () => ({
            origin_location_id: OWNER_LOCATION,
            destination_city_id: TO_CITY,
            hops: [
                { index: 0, type: 'account', account_id: TARGET_ACCOUNT },
            ],
        });

        it('creates an account-hop route for a logistics admin of the owner account', async () => {
            const route = await serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER });
            expect(route._id).toBe(ROUTE_ID);
            const stored = serviceRoutesRepository.createRoute.mock.calls[0][0];
            expect(stored).toEqual(
                expect.objectContaining({
                    origin_location_id: OWNER_LOCATION,
                    destination_city_id: TO_CITY,
                    is_active: true,
                    created_by: ADMIN_USER,
                })
            );
            expect(stored.hops).toEqual([
                { index: 0, type: 'account', account_id: TARGET_ACCOUNT },
            ]);
        });

        it('allows operator-admin to author for any logistics owner account', async () => {
            const route = await serviceRoutesService.createRoute(basePayload(), { user_id: OPERATOR_USER });
            expect(route._id).toBe(ROUTE_ID);
            expect(serviceRoutesRepository.createRoute.mock.calls[0][0].created_by).toBe(OPERATOR_USER);
        });

        it('rejects when the caller is a customer-account admin', async () => {
            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: CUSTOMER_USER })
            ).rejects.toThrow('service_route_forbidden');
        });

        it('rejects when the caller has no role on the owner account', async () => {
            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: OUTSIDE_USER })
            ).rejects.toThrow('service_route_forbidden');
        });

        it('rejects when the origin location is inactive', async () => {
            locationsRepository.findById.mockResolvedValueOnce({
                _id: OWNER_LOCATION,
                account_id: OWNER_ACCOUNT,
                destination_id: FROM_CITY,
                is_active: false,
            });
            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_origin_location_inactive');
        });

        it('rejects when the origin location belongs to a non-logistics account', async () => {
            accountsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_ACCOUNT) {
                    return { _id: OWNER_ACCOUNT, account_type: 'customer', is_active: true };
                }
                return { _id: TARGET_ACCOUNT, account_type: 'logistics', is_active: true };
            });
            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_origin_location_not_logistics');
        });

        it('rejects when the destination is not an active city', async () => {
            destinationsRepository.findById.mockResolvedValueOnce({ _id: TO_CITY, type: 'city', is_active: false });
            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_destination_inactive');
        });

        it('rejects when the destination is not a city type', async () => {
            destinationsRepository.findById.mockResolvedValueOnce({ _id: TO_CITY, type: 'governorate', is_active: true });
            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_destination_not_city');
        });

        it('rejects an empty hop template', async () => {
            await expect(
                serviceRoutesService.createRoute(
                    { ...basePayload(), hops: [] },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_empty');
        });

        it('rejects a hop with non-sequential index', async () => {
            await expect(
                serviceRoutesService.createRoute(
                    {
                        ...basePayload(),
                        hops: [
                            { index: 1, type: 'account', account_id: TARGET_ACCOUNT },
                        ],
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_index_invalid');
        });

        it('rejects a hop with an unsupported type', async () => {
            await expect(
                serviceRoutesService.createRoute(
                    {
                        ...basePayload(),
                        hops: [{ index: 0, type: 'driver', account_id: TARGET_ACCOUNT }],
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_type_invalid');
        });

        it('rejects an account hop targeting the route owner account', async () => {
            await expect(
                serviceRoutesService.createRoute(
                    {
                        ...basePayload(),
                        hops: [{ index: 0, type: 'account', account_id: OWNER_ACCOUNT }],
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_owner_account_duplicate');
        });

        it('rejects an account hop whose target is not logistics', async () => {
            accountsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_ACCOUNT) return { _id: OWNER_ACCOUNT, account_type: 'logistics', is_active: true };
                if (String(id) === TARGET_ACCOUNT) return { _id: TARGET_ACCOUNT, account_type: 'customer', is_active: true };
                return null;
            });
            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_template_hop_account_not_logistics');
        });

        it('accepts a location hop whose location belongs to the supplied account', async () => {
            const payload = {
                origin_location_id: OWNER_LOCATION,
                destination_city_id: TO_CITY,
                hops: [
                    {
                        index: 0,
                        type: 'location',
                        account_id: TARGET_LOCATION_OWNER,
                        location_id: TARGET_LOCATION,
                    },
                ],
            };
            const route = await serviceRoutesService.createRoute(payload, { user_id: ADMIN_USER });
            expect(route._id).toBe(ROUTE_ID);
            const stored = serviceRoutesRepository.createRoute.mock.calls[0][0];
            expect(stored.hops).toEqual([
                {
                    index: 0,
                    type: 'location',
                    account_id: TARGET_LOCATION_OWNER,
                    location_id: TARGET_LOCATION,
                },
            ]);
        });

        it('rejects a location hop whose location does not belong to the supplied account', async () => {
            const payload = {
                origin_location_id: OWNER_LOCATION,
                destination_city_id: TO_CITY,
                hops: [
                    {
                        index: 0,
                        type: 'location',
                        account_id: TARGET_ACCOUNT,
                        location_id: TARGET_LOCATION,
                    },
                ],
            };
            await expect(
                serviceRoutesService.createRoute(payload, { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_template_hop_location_account_mismatch');
        });

        it('rejects a location hop whose account_id is the route owner (owner-duplication guard)', async () => {
            const OWNER_OWN_LOCATION = '507f1f77bcf86cd799430077';
            locationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_LOCATION) {
                    return {
                        _id: OWNER_LOCATION,
                        account_id: OWNER_ACCOUNT,
                        destination_id: FROM_CITY,
                        is_active: true,
                    };
                }
                if (String(id) === OWNER_OWN_LOCATION) {
                    return {
                        _id: OWNER_OWN_LOCATION,
                        account_id: OWNER_ACCOUNT,
                        destination_id: TO_CITY,
                        is_active: true,
                    };
                }
                return null;
            });
            const payload = {
                origin_location_id: OWNER_LOCATION,
                destination_city_id: TO_CITY,
                hops: [
                    {
                        index: 0,
                        type: 'location',
                        account_id: OWNER_ACCOUNT,
                        location_id: OWNER_OWN_LOCATION,
                    },
                ],
            };
            await expect(
                serviceRoutesService.createRoute(payload, { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_template_owner_account_duplicate');
        });

        it('accepts an off-platform partner hop owned by the route owner account', async () => {
            const payload = {
                origin_location_id: OWNER_LOCATION,
                destination_city_id: TO_CITY,
                hops: [
                    { index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER },
                ],
            };
            const route = await serviceRoutesService.createRoute(payload, { user_id: ADMIN_USER });
            expect(route._id).toBe(ROUTE_ID);
            const stored = serviceRoutesRepository.createRoute.mock.calls[0][0];
            expect(stored.hops).toEqual([
                { index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER },
            ]);
        });

        it('rejects a partner hop when the partner is linked to a logistics account', async () => {
            const payload = {
                origin_location_id: OWNER_LOCATION,
                destination_city_id: TO_CITY,
                hops: [{ index: 0, type: 'partner', partner_id: LINKED_PARTNER }],
            };
            await expect(
                serviceRoutesService.createRoute(payload, { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_template_hop_partner_linked_forbidden');
        });

        it('rejects a partner hop whose partner belongs to another account', async () => {
            partnersRepository.findById.mockResolvedValueOnce({
                _id: OFF_PLATFORM_PARTNER,
                account_id: TARGET_ACCOUNT,
                is_active: true,
                is_deleted: false,
                linked_account_id: null,
            });
            const payload = {
                origin_location_id: OWNER_LOCATION,
                destination_city_id: TO_CITY,
                hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
            };
            await expect(
                serviceRoutesService.createRoute(payload, { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_template_hop_partner_account_mismatch');
        });

        it('rejects an account hop carrying a partner_id reference (unknown field for type)', async () => {
            await expect(
                serviceRoutesService.createRoute(
                    {
                        origin_location_id: OWNER_LOCATION,
                        destination_city_id: TO_CITY,
                        hops: [
                            {
                                index: 0,
                                type: 'account',
                                account_id: TARGET_ACCOUNT,
                                partner_id: OFF_PLATFORM_PARTNER,
                            },
                        ],
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_unknown_field');
        });

        it.each([
            ['status', 'pending'],
            ['received_at', new Date().toISOString()],
            ['holder', { account_id: TARGET_ACCOUNT }],
            ['current_holder', { holder_type: 'account', account_id: TARGET_ACCOUNT }],
            ['foo', 'bar'],
        ])('rejects an account hop carrying a runtime/unknown field `%s`', async (field, value) => {
            await expect(
                serviceRoutesService.createRoute(
                    {
                        origin_location_id: OWNER_LOCATION,
                        destination_city_id: TO_CITY,
                        hops: [
                            {
                                index: 0,
                                type: 'account',
                                account_id: TARGET_ACCOUNT,
                                [field]: value,
                            },
                        ],
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_unknown_field');
        });

        it('rejects a location hop carrying a runtime field `received_at`', async () => {
            await expect(
                serviceRoutesService.createRoute(
                    {
                        origin_location_id: OWNER_LOCATION,
                        destination_city_id: TO_CITY,
                        hops: [
                            {
                                index: 0,
                                type: 'location',
                                account_id: TARGET_LOCATION_OWNER,
                                location_id: TARGET_LOCATION,
                                received_at: new Date().toISOString(),
                            },
                        ],
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_unknown_field');
        });

        it('rejects a partner hop carrying a runtime field `holder`', async () => {
            await expect(
                serviceRoutesService.createRoute(
                    {
                        origin_location_id: OWNER_LOCATION,
                        destination_city_id: TO_CITY,
                        hops: [
                            {
                                index: 0,
                                type: 'partner',
                                partner_id: OFF_PLATFORM_PARTNER,
                                holder: { holder_type: 'partner' },
                            },
                        ],
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_unknown_field');
        });

        it('rejects a template that exceeds the persisted hop cap', async () => {
            const tooMany = Array.from({ length: 5 }, (_, i) => ({
                index: i,
                type: 'account',
                account_id: TARGET_ACCOUNT,
            }));
            await expect(
                serviceRoutesService.createRoute(
                    {
                        origin_location_id: OWNER_LOCATION,
                        destination_city_id: TO_CITY,
                        hops: tooMany,
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_too_long');
        });

    });

    describe('listRoutesForAccount', () => {
        it('returns routes for every active location owned by the account', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([
                { _id: OWNER_LOCATION, account_id: OWNER_ACCOUNT, is_active: true },
            ]);
            serviceRoutesRepository.findByOriginLocation.mockResolvedValueOnce([
                { _id: ROUTE_ID, origin_location_id: OWNER_LOCATION, hops: [] },
            ]);
            const rows = await serviceRoutesService.listRoutesForAccount(
                { account_id: OWNER_ACCOUNT },
                { user_id: ADMIN_USER }
            );
            expect(rows).toHaveLength(1);
            expect(locationsRepository.findAll).toHaveBeenCalledWith({ account_id: OWNER_ACCOUNT });
        });

        it('rejects callers without authority on the account', async () => {
            await expect(
                serviceRoutesService.listRoutesForAccount(
                    { account_id: OWNER_ACCOUNT },
                    { user_id: OUTSIDE_USER }
                )
            ).rejects.toThrow('service_route_forbidden');
        });
    });

    describe('updateRoute and deactivateRoute', () => {
        const STORED = {
            _id: ROUTE_ID,
            origin_location_id: OWNER_LOCATION,
            destination_city_id: TO_CITY,
            is_active: true,
            hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
        };

        it('replaces hops when supplied a valid new template', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            await serviceRoutesService.updateRoute(
                {
                    id: ROUTE_ID,
                    update: {
                        hops: [
                            { index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER },
                        ],
                    },
                },
                { user_id: ADMIN_USER }
            );
            const persisted = serviceRoutesRepository.updateById.mock.calls[0][1];
            expect(persisted.hops).toEqual([
                { index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER },
            ]);
        });

        it('toggles is_active without revalidating hops', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            await serviceRoutesService.updateRoute(
                { id: ROUTE_ID, update: { is_active: false } },
                { user_id: ADMIN_USER }
            );
            const persisted = serviceRoutesRepository.updateById.mock.calls[0][1];
            expect(persisted).toEqual({ is_active: false });
        });

        it('rejects updates from callers without authority', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            await expect(
                serviceRoutesService.updateRoute(
                    { id: ROUTE_ID, update: { is_active: false } },
                    { user_id: OUTSIDE_USER }
                )
            ).rejects.toThrow('service_route_forbidden');
        });

        it('rejects updates that include unsupported fields', async () => {
            await expect(
                serviceRoutesService.updateRoute(
                    { id: ROUTE_ID, update: { origin_location_id: TARGET_LOCATION } },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_update_field_not_allowed');
        });

        it('deactivates a route by setting is_active=false', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            await serviceRoutesService.deactivateRoute({ id: ROUTE_ID }, { user_id: ADMIN_USER });
            const persisted = serviceRoutesRepository.updateById.mock.calls[0][1];
            expect(persisted).toEqual({ is_active: false });
        });
    });

    describe('listAvailability', () => {
        function originLocation(overrides = {}) {
            return {
                _id: OWNER_LOCATION,
                account_id: OWNER_ACCOUNT,
                destination_id: FROM_CITY,
                is_active: true,
                name: 'Owner Origin',
                name_ar: 'موقع الانطلاق',
                ...overrides,
            };
        }

        function activeAccountRoute() {
            return {
                _id: ROUTE_ID,
                origin_location_id: OWNER_LOCATION,
                destination_city_id: TO_CITY,
                is_active: true,
                hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
            };
        }

        it('includes an active route with an account hop', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([activeAccountRoute()]);
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toHaveLength(1);
            expect(options[0]).toEqual(
                expect.objectContaining({
                    owner_account: expect.objectContaining({ id: OWNER_ACCOUNT }),
                    hops: [
                        expect.objectContaining({
                            type: 'account',
                            account: expect.objectContaining({ id: TARGET_ACCOUNT }),
                        }),
                    ],
                })
            );
        });

        it('returns nothing when no active origin location is in the from city', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([]);
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toEqual([]);
            expect(serviceRoutesRepository.findByOriginLocations).not.toHaveBeenCalled();
        });

        it('excludes inactive routes (the repository already filters; verify findByOriginLocations contract)', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([]);
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toEqual([]);
        });

        it('excludes a route whose destination city is inactive', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([activeAccountRoute()]);
            destinationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === TO_CITY) return { _id: TO_CITY, type: 'city', is_active: false };
                return null;
            });
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toEqual([]);
        });

        it('excludes a route whose target account is inactive', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([activeAccountRoute()]);
            accountsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_ACCOUNT) return { _id: OWNER_ACCOUNT, account_type: 'logistics', is_active: true };
                if (String(id) === TARGET_ACCOUNT) return { _id: TARGET_ACCOUNT, account_type: 'logistics', is_active: false };
                return null;
            });
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toEqual([]);
        });

        it('excludes a route whose target location is inactive', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([
                {
                    _id: ROUTE_ID,
                    origin_location_id: OWNER_LOCATION,
                    destination_city_id: TO_CITY,
                    is_active: true,
                    hops: [
                        {
                            index: 0,
                            type: 'location',
                            account_id: TARGET_LOCATION_OWNER,
                            location_id: TARGET_LOCATION,
                        },
                    ],
                },
            ]);
            locationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_LOCATION) return originLocation();
                if (String(id) === TARGET_LOCATION) {
                    return {
                        _id: TARGET_LOCATION,
                        account_id: TARGET_LOCATION_OWNER,
                        is_active: false,
                    };
                }
                return null;
            });
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toEqual([]);
        });

        it('includes an active route whose template has an off-platform partner hop owned by the route owner', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([
                {
                    _id: ROUTE_ID,
                    origin_location_id: OWNER_LOCATION,
                    destination_city_id: TO_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                },
            ]);
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toHaveLength(1);
            expect(options[0].hops).toEqual([
                expect.objectContaining({
                    type: 'partner',
                    partner: expect.objectContaining({ id: OFF_PLATFORM_PARTNER }),
                }),
            ]);
        });

        it('excludes a route whose stored partner hop is owned by a different account (drift defense)', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([
                {
                    _id: ROUTE_ID,
                    origin_location_id: OWNER_LOCATION,
                    destination_city_id: TO_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                },
            ]);
            partnersRepository.findById.mockResolvedValueOnce({
                _id: OFF_PLATFORM_PARTNER,
                account_id: TARGET_ACCOUNT,
                name: 'Other Account Private Partner',
                is_active: true,
                is_deleted: false,
                linked_account_id: null,
            });
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toEqual([]);
            // The other account's private partner name must not be hydrated
            // into a returned option.
            const serialized = JSON.stringify(options);
            expect(serialized).not.toContain('Other Account Private Partner');
        });

        it('excludes a route whose stored partner hop has become linked (drift defense)', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([
                {
                    _id: ROUTE_ID,
                    origin_location_id: OWNER_LOCATION,
                    destination_city_id: TO_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                },
            ]);
            partnersRepository.findById.mockResolvedValueOnce({
                _id: OFF_PLATFORM_PARTNER,
                account_id: OWNER_ACCOUNT,
                is_active: true,
                is_deleted: false,
                linked_account_id: TARGET_ACCOUNT,
            });
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toEqual([]);
        });

        it('includes an active route whose template has a location hop (account-owned location)', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([
                {
                    _id: ROUTE_ID,
                    origin_location_id: OWNER_LOCATION,
                    destination_city_id: TO_CITY,
                    is_active: true,
                    hops: [
                        {
                            index: 0,
                            type: 'location',
                            account_id: TARGET_LOCATION_OWNER,
                            location_id: TARGET_LOCATION,
                        },
                    ],
                },
            ]);
            locationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_LOCATION) return originLocation();
                if (String(id) === TARGET_LOCATION) {
                    return {
                        _id: TARGET_LOCATION,
                        account_id: TARGET_LOCATION_OWNER,
                        is_active: true,
                        name: 'Target Hub',
                        name_ar: 'مستودع الهدف',
                    };
                }
                return null;
            });
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toHaveLength(1);
            expect(options[0].hops).toEqual([
                expect.objectContaining({
                    type: 'location',
                    location: expect.objectContaining({ id: TARGET_LOCATION }),
                }),
            ]);
        });
    });
});
