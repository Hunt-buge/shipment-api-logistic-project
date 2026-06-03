jest.mock('../src/modules/service_routes/service_routes.repository', () => ({
    createRoute: jest.fn(),
    findById: jest.fn(),
    findBySignature: jest.fn(),
    findByOriginLocations: jest.fn(),
    findByOriginLocation: jest.fn(),
    findRoutesWithPartnerHop: jest.fn(),
    updateById: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
    findByIds: jest.fn(),
    findAll: jest.fn(),
}));

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
    findByIds: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/partners/partners.repository', () => ({
    findById: jest.fn(),
    findActiveByAccount: jest.fn(),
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
// Single-active-branch resolution for `TARGET_ACCOUNT` in `TO_CITY`. The
// terminal-account-hop rule auto-promotes the persisted hop to a
// `location` hop carrying this branch when the route's destination city
// resolves to exactly one active location for the target account.
const TARGET_ACCOUNT_BRANCH = '507f1f77bcf86cd79943000a';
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

    // Default branch-resolution mock: TARGET_ACCOUNT has exactly one
    // active location in TO_CITY (TARGET_ACCOUNT_BRANCH); every other
    // (account_id, destination_id) lookup returns an empty array so
    // tests that depend on zero/multiple branches set their own mocks.
    locationsRepository.findAll.mockImplementation(async (filter) => {
        const accountId = filter && filter.account_id ? String(filter.account_id) : null;
        const destinationId = filter && filter.destination_id ? String(filter.destination_id) : null;
        if (
            accountId === TARGET_ACCOUNT
            && destinationId === TO_CITY
            && filter.is_active === true
        ) {
            return [
                {
                    _id: TARGET_ACCOUNT_BRANCH,
                    account_id: TARGET_ACCOUNT,
                    destination_id: TO_CITY,
                    is_active: true,
                    name: 'Target Branch',
                },
            ];
        }
        return [];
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

    // Batch id-set resolvers used by the display read model. They reuse
    // the single-id mocks above so fixtures stay defined in one place.
    locationsRepository.findByIds.mockImplementation(async (ids) => {
        const out = [];
        for (const id of ids || []) {
            const doc = await locationsRepository.findById(id);
            if (doc) out.push(doc);
        }
        return out;
    });
    destinationsRepository.findByIds.mockImplementation(async (ids) => {
        const out = [];
        for (const id of ids || []) {
            const doc = await destinationsRepository.findById(id);
            if (doc) out.push(doc);
        }
        return out;
    });

    // Owner's partner directory used by the display read model to resolve
    // a linked partner from a converted `location`/`account` hop and to
    // name an off-platform `partner` hop. Mirrors findActiveByAccount:
    // non-deleted rows for the account, inactive included when asked.
    partnersRepository.findActiveByAccount.mockImplementation(async ({ account_id, linked_account_id } = {}) => {
        if (String(account_id) !== OWNER_ACCOUNT) return [];
        const all = [
            {
                _id: OFF_PLATFORM_PARTNER,
                account_id: OWNER_ACCOUNT,
                name: 'Off-Platform Carrier',
                is_active: true,
                is_deleted: false,
                linked_account_id: null,
            },
            {
                _id: LINKED_PARTNER,
                account_id: OWNER_ACCOUNT,
                name: 'Linked Partner',
                is_active: true,
                is_deleted: false,
                linked_account_id: TARGET_ACCOUNT,
            },
        ];
        if (linked_account_id) {
            return all.filter((p) => String(p.linked_account_id) === String(linked_account_id));
        }
        return all;
    });

    serviceRoutesRepository.createRoute.mockImplementation(async (data) => ({
        _id: ROUTE_ID,
        ...data,
        created_at: new Date('2026-05-12T00:00:00Z'),
        updated_at: new Date('2026-05-12T00:00:00Z'),
    }));
    serviceRoutesRepository.findById.mockResolvedValue(null);
    // No duplicate route exists by default; duplicate tests opt in.
    serviceRoutesRepository.findBySignature.mockResolvedValue(null);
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

        it('auto-promotes a terminal account hop to a location hop when the target account has exactly one active destination-city branch', async () => {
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
                {
                    index: 0,
                    type: 'location',
                    account_id: TARGET_ACCOUNT,
                    location_id: TARGET_ACCOUNT_BRANCH,
                },
            ]);
            // Branch resolution must query the locations repo with the
            // exact (account_id, destination_id, is_active) filter — no
            // "first matching" downstream pick is allowed.
            expect(locationsRepository.findAll).toHaveBeenCalledWith({
                account_id: TARGET_ACCOUNT,
                destination_id: TO_CITY,
                is_active: true,
            });
        });

        it('allows operator-admin to author for any logistics owner account', async () => {
            const route = await serviceRoutesService.createRoute(basePayload(), { user_id: OPERATOR_USER });
            expect(route._id).toBe(ROUTE_ID);
            expect(serviceRoutesRepository.createRoute.mock.calls[0][0].created_by).toBe(OPERATOR_USER);
        });

        it('rejects a terminal account hop when the target account has zero active destination-city locations', async () => {
            const ZERO_BRANCH_ACCOUNT = '507f1f77bcf86cd7994300b1';
            accountsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_ACCOUNT) return { _id: OWNER_ACCOUNT, account_type: 'logistics', is_active: true };
                if (String(id) === ZERO_BRANCH_ACCOUNT) return { _id: ZERO_BRANCH_ACCOUNT, account_type: 'logistics', is_active: true };
                return null;
            });
            // Default findAll mock returns [] for any account other
            // than TARGET_ACCOUNT — i.e. zero branches for this account.
            await expect(
                serviceRoutesService.createRoute(
                    {
                        ...basePayload(),
                        hops: [{ index: 0, type: 'account', account_id: ZERO_BRANCH_ACCOUNT }],
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_account_zero_branches_in_destination');
            expect(serviceRoutesRepository.createRoute).not.toHaveBeenCalled();
        });

        it('rejects a terminal account hop when the target account has multiple active destination-city locations (caller must author a location hop)', async () => {
            const MULTI_BRANCH_ACCOUNT = '507f1f77bcf86cd7994300b2';
            const MULTI_BRANCH_A = '507f1f77bcf86cd7994300b3';
            const MULTI_BRANCH_B = '507f1f77bcf86cd7994300b4';
            accountsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_ACCOUNT) return { _id: OWNER_ACCOUNT, account_type: 'logistics', is_active: true };
                if (String(id) === MULTI_BRANCH_ACCOUNT) return { _id: MULTI_BRANCH_ACCOUNT, account_type: 'logistics', is_active: true };
                return null;
            });
            locationsRepository.findAll.mockImplementation(async (filter) => {
                if (
                    filter && String(filter.account_id) === MULTI_BRANCH_ACCOUNT
                    && String(filter.destination_id) === TO_CITY
                    && filter.is_active === true
                ) {
                    return [
                        { _id: MULTI_BRANCH_A, account_id: MULTI_BRANCH_ACCOUNT, destination_id: TO_CITY, is_active: true, name: 'A' },
                        { _id: MULTI_BRANCH_B, account_id: MULTI_BRANCH_ACCOUNT, destination_id: TO_CITY, is_active: true, name: 'B' },
                    ];
                }
                return [];
            });
            await expect(
                serviceRoutesService.createRoute(
                    {
                        ...basePayload(),
                        hops: [{ index: 0, type: 'account', account_id: MULTI_BRANCH_ACCOUNT }],
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_account_requires_exact_branch');
            expect(serviceRoutesRepository.createRoute).not.toHaveBeenCalled();
        });

        it('terminal-account branch resolution ignores inactive locations and locations in other destination cities', async () => {
            const ACCOUNT_X = '507f1f77bcf86cd7994300b5';
            const X_INACTIVE = '507f1f77bcf86cd7994300b6';
            const X_WRONG_CITY = '507f1f77bcf86cd7994300b7';
            const X_ONLY_VALID = '507f1f77bcf86cd7994300b8';
            accountsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_ACCOUNT) return { _id: OWNER_ACCOUNT, account_type: 'logistics', is_active: true };
                if (String(id) === ACCOUNT_X) return { _id: ACCOUNT_X, account_type: 'logistics', is_active: true };
                return null;
            });
            // The repo applies the (account_id, destination_id, is_active)
            // filter at the DB layer; the helper must not see inactive or
            // wrong-city rows. Returning ONLY the lone matching active
            // row in the destination city proves the helper relies on
            // the repo filter, not on a client-side "first matching" walk.
            locationsRepository.findAll.mockImplementation(async (filter) => {
                if (
                    filter && String(filter.account_id) === ACCOUNT_X
                    && String(filter.destination_id) === TO_CITY
                    && filter.is_active === true
                ) {
                    return [
                        { _id: X_ONLY_VALID, account_id: ACCOUNT_X, destination_id: TO_CITY, is_active: true, name: 'Only Valid' },
                    ];
                }
                return [];
            });
            await serviceRoutesService.createRoute(
                {
                    ...basePayload(),
                    hops: [{ index: 0, type: 'account', account_id: ACCOUNT_X }],
                },
                { user_id: ADMIN_USER }
            );
            const stored = serviceRoutesRepository.createRoute.mock.calls[0][0];
            expect(stored.hops).toEqual([
                { index: 0, type: 'location', account_id: ACCOUNT_X, location_id: X_ONLY_VALID },
            ]);
            // The helper does not call findAll without the is_active and
            // destination_id filters anywhere in the create path.
            const findAllCalls = locationsRepository.findAll.mock.calls;
            for (const [filter] of findAllCalls) {
                if (filter && String(filter.account_id) === ACCOUNT_X) {
                    expect(filter.is_active).toBe(true);
                    expect(String(filter.destination_id)).toBe(TO_CITY);
                }
            }
        });

        it('non-terminal account hop is unaffected by the destination-city branch rule', async () => {
            const NON_TERMINAL_ACCOUNT = '507f1f77bcf86cd7994300b9';
            accountsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_ACCOUNT) return { _id: OWNER_ACCOUNT, account_type: 'logistics', is_active: true };
                if (String(id) === NON_TERMINAL_ACCOUNT) return { _id: NON_TERMINAL_ACCOUNT, account_type: 'logistics', is_active: true };
                if (String(id) === TARGET_LOCATION_OWNER) return { _id: TARGET_LOCATION_OWNER, account_type: 'logistics', is_active: true };
                return null;
            });
            // NON_TERMINAL_ACCOUNT has zero active destination-city
            // branches; the route still creates because the rule only
            // applies to the terminal hop.
            const payload = {
                origin_location_id: OWNER_LOCATION,
                destination_city_id: TO_CITY,
                hops: [
                    { index: 0, type: 'account', account_id: NON_TERMINAL_ACCOUNT },
                    {
                        index: 1,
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
                { index: 0, type: 'account', account_id: NON_TERMINAL_ACCOUNT },
                { index: 1, type: 'location', account_id: TARGET_LOCATION_OWNER, location_id: TARGET_LOCATION },
            ]);
            // Branch resolution must not be invoked for the non-terminal
            // account hop. The only findAll call against
            // NON_TERMINAL_ACCOUNT, if any, would prove the rule leaked.
            const branchCalls = locationsRepository.findAll.mock.calls.filter(
                ([filter]) => filter && String(filter.account_id) === NON_TERMINAL_ACCOUNT
            );
            expect(branchCalls).toHaveLength(0);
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

        it('accepts a location hop whose location.destination_id equals route.destination_city_id', async () => {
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
            expect(stored.destination_city_id).toBe(TO_CITY);
            expect(stored.hops).toEqual([
                {
                    index: 0,
                    type: 'location',
                    account_id: TARGET_LOCATION_OWNER,
                    location_id: TARGET_LOCATION,
                },
            ]);
        });

        it('rejects a location hop whose location.destination_id !== route.destination_city_id', async () => {
            const MISMATCH_LOCATION = '507f1f77bcf86cd799430066';
            locationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_LOCATION) {
                    return {
                        _id: OWNER_LOCATION,
                        account_id: OWNER_ACCOUNT,
                        destination_id: FROM_CITY,
                        is_active: true,
                    };
                }
                if (String(id) === MISMATCH_LOCATION) {
                    return {
                        _id: MISMATCH_LOCATION,
                        account_id: TARGET_LOCATION_OWNER,
                        // active + account match, but destination is the
                        // wrong city for this route.
                        destination_id: FROM_CITY,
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
                        account_id: TARGET_LOCATION_OWNER,
                        location_id: MISMATCH_LOCATION,
                    },
                ],
            };
            await expect(
                serviceRoutesService.createRoute(payload, { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_template_hop_location_destination_mismatch');
        });

        it('accepts a location hop whose account_id is the route owner when the location is an active branch in the destination city', async () => {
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
            const route = await serviceRoutesService.createRoute(payload, { user_id: ADMIN_USER });
            expect(route._id).toBe(ROUTE_ID);
            const stored = serviceRoutesRepository.createRoute.mock.calls[0][0];
            expect(stored.hops).toEqual([
                {
                    index: 0,
                    type: 'location',
                    account_id: OWNER_ACCOUNT,
                    location_id: OWNER_OWN_LOCATION,
                },
            ]);
        });

        it('rejects an owner-owned location hop when the location is inactive', async () => {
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
                        is_active: false,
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
            ).rejects.toThrow('service_route_template_hop_location_inactive');
        });

        it('rejects an owner-owned location hop when the location.destination_id !== route.destination_city_id', async () => {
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
                        destination_id: FROM_CITY,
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
            ).rejects.toThrow('service_route_template_hop_location_destination_mismatch');
        });

        it('rejects an owner-owned location hop when the location.account_id does not match hop.account_id', async () => {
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
                        account_id: TARGET_LOCATION_OWNER,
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
            ).rejects.toThrow('service_route_template_hop_location_account_mismatch');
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

        it('persists a route_signature on successful create', async () => {
            await serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER });
            const stored = serviceRoutesRepository.createRoute.mock.calls[0][0];
            expect(typeof stored.route_signature).toBe('string');
            expect(stored.route_signature.length).toBeGreaterThan(0);
        });

        it('rejects creating a route identical to an existing active route', async () => {
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce({
                _id: '507f1f77bcf86cd7994300e1',
                is_active: true,
            });
            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_duplicate_active');
            expect(serviceRoutesRepository.createRoute).not.toHaveBeenCalled();
        });

        it('rejects creating a route identical to an existing inactive route and carries the existing route id', async () => {
            const EXISTING_INACTIVE = '507f1f77bcf86cd7994300e2';
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce({
                _id: EXISTING_INACTIVE,
                is_active: false,
            });
            let thrown;
            try {
                await serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER });
            } catch (error) {
                thrown = error;
            }
            expect(thrown).toBeDefined();
            expect(thrown.message).toBe('service_route_duplicate_inactive');
            expect(String(thrown.existing_route_id)).toBe(EXISTING_INACTIVE);
            expect(serviceRoutesRepository.createRoute).not.toHaveBeenCalled();
        });

        it('detects a duplicate from canonical normalized hops, not the raw payload (terminal account hop and explicit location hop are the same identity)', async () => {
            // A terminal `account` hop for TARGET_ACCOUNT auto-promotes
            // to a `location` hop carrying TARGET_ACCOUNT_BRANCH. An
            // explicit `location` hop naming the same account+branch
            // persists the identical canonical shape — so duplicate
            // detection must derive the same signature for both.
            locationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_LOCATION) {
                    return {
                        _id: OWNER_LOCATION,
                        account_id: OWNER_ACCOUNT,
                        destination_id: FROM_CITY,
                        is_active: true,
                    };
                }
                if (String(id) === TARGET_ACCOUNT_BRANCH) {
                    return {
                        _id: TARGET_ACCOUNT_BRANCH,
                        account_id: TARGET_ACCOUNT,
                        destination_id: TO_CITY,
                        is_active: true,
                    };
                }
                return null;
            });

            await serviceRoutesService.createRoute(
                {
                    origin_location_id: OWNER_LOCATION,
                    destination_city_id: TO_CITY,
                    hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
                },
                { user_id: ADMIN_USER }
            );
            const signatureFromAccountHop = serviceRoutesRepository.findBySignature.mock.calls[0][0];

            await serviceRoutesService.createRoute(
                {
                    origin_location_id: OWNER_LOCATION,
                    destination_city_id: TO_CITY,
                    hops: [
                        {
                            index: 0,
                            type: 'location',
                            account_id: TARGET_ACCOUNT,
                            location_id: TARGET_ACCOUNT_BRANCH,
                        },
                    ],
                },
                { user_id: ADMIN_USER }
            );
            const signatureFromLocationHop = serviceRoutesRepository.findBySignature.mock.calls[1][0];

            expect(typeof signatureFromAccountHop).toBe('string');
            expect(signatureFromAccountHop).toBe(signatureFromLocationHop);
        });

        // Preflight (assertNoDuplicateRoute) is not atomic with the write
        // it protects. A concurrent writer that committed between the
        // preflight read and this caller's insert surfaces as a Mongo
        // duplicate-key error on the `route_signature` unique index. The
        // service must catch it at the write boundary and translate to
        // the existing typed active-duplicate domain error so direct
        // service callers — not just the controller — see one stable
        // contract.
        it('translates a Mongo duplicate-key error from createRoute to service_route_duplicate_active', async () => {
            const mongoError = Object.assign(
                new Error(
                    'E11000 duplicate key error collection: shanoo_dev.service_routes index: route_signature_1 dup key: { route_signature: "abc" }'
                ),
                { code: 11000, name: 'MongoServerError', keyPattern: { route_signature: 1 } }
            );
            serviceRoutesRepository.createRoute.mockRejectedValueOnce(mongoError);

            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_duplicate_active');

            expect(serviceRoutesRepository.createRoute).toHaveBeenCalledTimes(1);
        });

        it('translates a message-only duplicate-key shape from createRoute to service_route_duplicate_active', async () => {
            const legacyError = new Error(
                'MongoServerError: E11000 duplicate key error collection: shanoo_dev.service_routes index: route_signature_1 dup key: { route_signature: "abc" }'
            );
            serviceRoutesRepository.createRoute.mockRejectedValueOnce(legacyError);

            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER })
            ).rejects.toThrow('service_route_duplicate_active');
        });

        it('does not translate non-duplicate-key createRoute errors', async () => {
            serviceRoutesRepository.createRoute.mockRejectedValueOnce(new Error('database_unavailable'));

            await expect(
                serviceRoutesService.createRoute(basePayload(), { user_id: ADMIN_USER })
            ).rejects.toThrow('database_unavailable');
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

    describe('listRoutesForDisplay', () => {
        // The owner's own branch in the destination city. Owned by
        // OWNER_ACCOUNT, so a location hop pointing here is an own-network
        // handler (handler_type=location), not a linked partner.
        const OWNER_BRANCH = '507f1f77bcf86cd79943000b';

        function withOwnerLocationLookup() {
            // listRoutesForAccount loads owner locations to find anchored
            // routes; the display read model resolves origin + branch names
            // by id. Both go through the same locations mocks.
            const baseFindById = locationsRepository.findById.getMockImplementation();
            locationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_BRANCH) {
                    return {
                        _id: OWNER_BRANCH,
                        account_id: OWNER_ACCOUNT,
                        destination_id: TO_CITY,
                        is_active: true,
                        name: 'Owner Aleppo Branch',
                        name_ar: 'فرع حلب',
                    };
                }
                return baseFindById(id);
            });
        }

        function singleRoute(route) {
            locationsRepository.findAll.mockImplementation(async (filter) => {
                if (
                    filter
                    && String(filter.account_id) === OWNER_ACCOUNT
                    && filter.destination_id === undefined
                    && filter.is_active === undefined
                ) {
                    return [{ _id: OWNER_LOCATION, account_id: OWNER_ACCOUNT, is_active: true }];
                }
                return [];
            });
            serviceRoutesRepository.findByOriginLocation.mockResolvedValue([route]);
        }

        const baseRoute = (overrides = {}) => ({
            _id: ROUTE_ID,
            origin_location_id: OWNER_LOCATION,
            destination_city_id: TO_CITY,
            is_active: true,
            hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
            created_by: ADMIN_USER,
            created_at: new Date('2026-05-12T00:00:00Z'),
            updated_at: new Date('2026-05-12T00:00:00Z'),
            ...overrides,
        });

        it('preserves every raw field and adds an additive display block', async () => {
            singleRoute(baseRoute());
            const rows = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(rows).toHaveLength(1);
            const { route, display } = rows[0];
            // Raw route untouched.
            expect(route.origin_location_id).toBe(OWNER_LOCATION);
            expect(route.destination_city_id).toBe(TO_CITY);
            expect(route.is_active).toBe(true);
            expect(route.hops).toEqual([{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }]);
            expect(display).toBeDefined();
        });

        it('resolves origin location + its city, and destination city, as labels (never raw ids)', async () => {
            singleRoute(baseRoute());
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.origin).toEqual({
                id: OWNER_LOCATION,
                label: 'Owner Origin',
                city: { id: FROM_CITY, label: 'Damascus' },
            });
            expect(display.destination).toEqual({ id: TO_CITY, label: 'Aleppo' });
        });

        it('locale-selects the Arabic dynamic name for the origin location', async () => {
            singleRoute(baseRoute());
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'ar' },
                { user_id: ADMIN_USER }
            );
            expect(display.origin.label).toBe('موقع الانطلاق');
        });

        it('emits a location handler for an own-network location hop (no linked partner)', async () => {
            withOwnerLocationLookup();
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'location', account_id: OWNER_ACCOUNT, location_id: OWNER_BRANCH }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toEqual({ key: 'location', label: 'Location' });
            expect(display.handler).toEqual({
                id: OWNER_BRANCH,
                label: 'Owner Aleppo Branch',
                official: null,
                branch: null,
            });
        });

        it('emits a partner handler with an official badge + branch for a linked-partner location hop', async () => {
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'location', account_id: TARGET_ACCOUNT, location_id: TARGET_LOCATION }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toEqual({ key: 'partner', label: 'Shipping Partner' });
            expect(display.handler).toEqual({
                id: LINKED_PARTNER,
                label: 'Linked Partner',
                official: { key: 'official', label: 'Official Partner' },
                branch: { id: TARGET_LOCATION, label: 'Target Branch' },
            });
        });

        it('emits a partner handler with no official badge for an off-platform partner hop', async () => {
            singleRoute(baseRoute());
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toEqual({ key: 'partner', label: 'Shipping Partner' });
            expect(display.handler).toEqual({
                id: OFF_PLATFORM_PARTNER,
                label: 'Off-Platform Carrier',
                official: null,
                branch: null,
            });
        });

        it('resolves an account hop that maps to a linked partner as an official partner handler', async () => {
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toEqual({ key: 'partner', label: 'Shipping Partner' });
            expect(display.handler.label).toBe('Linked Partner');
            expect(display.handler.official).toEqual({ key: 'official', label: 'Official Partner' });
            expect(display.handler.branch).toBeNull();
        });

        it('fails neutral (null handler) for an anomalous account hop with no matching linked partner', async () => {
            const ORPHAN_ACCOUNT = '507f1f77bcf86cd7994300c1';
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'account', account_id: ORPHAN_ACCOUNT }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toBeNull();
            expect(display.handler).toBeNull();
        });

        it('emits is_active as a localized DisplayValue in en and ar', async () => {
            singleRoute(baseRoute({ is_active: false }));
            const [{ display: en }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(en.is_active).toEqual({ key: 'inactive', label: 'Inactive' });

            singleRoute(baseRoute({ is_active: true }));
            const [{ display: ar }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'ar' },
                { user_id: ADMIN_USER }
            );
            expect(ar.is_active).toEqual({ key: 'active', label: 'نشط' });
        });

        it('localizes handler_type + official labels from the dictionary in ar (no title-cased keys)', async () => {
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'location', account_id: TARGET_ACCOUNT, location_id: TARGET_LOCATION }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'ar' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toEqual({ key: 'partner', label: 'شريك شحن' });
            expect(display.handler.official).toEqual({ key: 'official', label: 'شريك رسمي' });
        });

        it('shows a null label rather than a raw id when the destination city is unresolvable', async () => {
            const GHOST_CITY = '507f1f77bcf86cd7994300d1';
            singleRoute(baseRoute({ destination_city_id: GHOST_CITY }));
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.destination).toEqual({ id: GHOST_CITY, label: null });
        });

        it('fails neutral for a cross-account location hop whose linked partner cannot be resolved (no location masquerade, no id leak)', async () => {
            // account_id is another account that is NOT the owner and is NOT
            // any owner partner's linked_account_id — i.e. a converted
            // linked-partner branch whose partner was unlinked/deleted.
            singleRoute(
                baseRoute({
                    hops: [
                        { index: 0, type: 'location', account_id: TARGET_LOCATION_OWNER, location_id: TARGET_LOCATION },
                    ],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            // Must NOT masquerade as an own-location handler.
            expect(display.handler_type).toBeNull();
            expect(display.handler).toBeNull();
            // No ObjectId may leak anywhere in the handler display.
            const serialized = JSON.stringify({ handler_type: display.handler_type, handler: display.handler });
            expect(serialized).not.toContain(TARGET_LOCATION_OWNER);
            expect(serialized).not.toContain(TARGET_LOCATION);
        });

        it('shows the real name for an INACTIVE referenced own-location (record exists but inactive)', async () => {
            const INACTIVE_OWNER_LOC = '507f1f77bcf86cd79943000e';
            const baseFindById = locationsRepository.findById.getMockImplementation();
            locationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === INACTIVE_OWNER_LOC) {
                    return {
                        _id: INACTIVE_OWNER_LOC,
                        account_id: OWNER_ACCOUNT,
                        destination_id: TO_CITY,
                        is_active: false,
                        name: 'Retired Branch',
                        name_ar: 'فرع متوقف',
                    };
                }
                return baseFindById(id);
            });
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'location', account_id: OWNER_ACCOUNT, location_id: INACTIVE_OWNER_LOC }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toEqual({ key: 'location', label: 'Location' });
            expect(display.handler.label).toBe('Retired Branch');
        });

        it('shows the real name for an INACTIVE off-platform partner hop (record exists but inactive)', async () => {
            const INACTIVE_PARTNER = '507f1f77bcf86cd79943000f';
            partnersRepository.findActiveByAccount.mockImplementation(async ({ account_id } = {}) => {
                if (String(account_id) !== OWNER_ACCOUNT) return [];
                return [
                    {
                        _id: INACTIVE_PARTNER,
                        account_id: OWNER_ACCOUNT,
                        name: 'Dormant Carrier',
                        is_active: false,
                        is_deleted: false,
                        linked_account_id: null,
                    },
                ];
            });
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'partner', partner_id: INACTIVE_PARTNER }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toEqual({ key: 'partner', label: 'Shipping Partner' });
            expect(display.handler.label).toBe('Dormant Carrier');
        });

        it('localizes the location handler_type label from the dictionary in ar', async () => {
            withOwnerLocationLookup();
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'location', account_id: OWNER_ACCOUNT, location_id: OWNER_BRANCH }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'ar' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toEqual({ key: 'location', label: 'موقع' });
            expect(display.handler.label).toBe('فرع حلب');
        });

        it('emits a null branch label (never a raw id) when a linked-partner branch location is unresolvable', async () => {
            const GHOST_LOCATION = '507f1f77bcf86cd7994300e1';
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'location', account_id: TARGET_ACCOUNT, location_id: GHOST_LOCATION }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            // Linked partner still resolves; only the branch location is gone.
            expect(display.handler_type).toEqual({ key: 'partner', label: 'Shipping Partner' });
            expect(display.handler.label).toBe('Linked Partner');
            expect(display.handler.branch).toEqual({ id: GHOST_LOCATION, label: null });
        });

        it('emits a null handler label (never a raw id) when an own-location handler location is unresolvable', async () => {
            const GHOST_OWNER_LOC = '507f1f77bcf86cd7994300e2';
            singleRoute(
                baseRoute({
                    hops: [{ index: 0, type: 'location', account_id: OWNER_ACCOUNT, location_id: GHOST_OWNER_LOC }],
                })
            );
            const [{ display }] = await serviceRoutesService.listRoutesForDisplay(
                { account_id: OWNER_ACCOUNT, locale: 'en' },
                { user_id: ADMIN_USER }
            );
            expect(display.handler_type).toEqual({ key: 'location', label: 'Location' });
            expect(display.handler).toEqual({
                id: GHOST_OWNER_LOC,
                label: null,
                official: null,
                branch: null,
            });
        });

        it('rejects callers without authority on the account', async () => {
            await expect(
                serviceRoutesService.listRoutesForDisplay(
                    { account_id: OWNER_ACCOUNT, locale: 'en' },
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

        it('rejects an update whose location hop destination_id !== route.destination_city_id', async () => {
            const MISMATCH_LOCATION = '507f1f77bcf86cd799430067';
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            locationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_LOCATION) {
                    return {
                        _id: OWNER_LOCATION,
                        account_id: OWNER_ACCOUNT,
                        destination_id: FROM_CITY,
                        is_active: true,
                    };
                }
                if (String(id) === MISMATCH_LOCATION) {
                    return {
                        _id: MISMATCH_LOCATION,
                        account_id: TARGET_LOCATION_OWNER,
                        // active + account match, wrong destination city.
                        destination_id: FROM_CITY,
                        is_active: true,
                    };
                }
                return null;
            });
            await expect(
                serviceRoutesService.updateRoute(
                    {
                        id: ROUTE_ID,
                        update: {
                            hops: [
                                {
                                    index: 0,
                                    type: 'location',
                                    account_id: TARGET_LOCATION_OWNER,
                                    location_id: MISMATCH_LOCATION,
                                },
                            ],
                        },
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_location_destination_mismatch');
        });

        it('accepts an update whose location hop destination_id === route.destination_city_id', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            await serviceRoutesService.updateRoute(
                {
                    id: ROUTE_ID,
                    update: {
                        hops: [
                            {
                                index: 0,
                                type: 'location',
                                account_id: TARGET_LOCATION_OWNER,
                                location_id: TARGET_LOCATION,
                            },
                        ],
                    },
                },
                { user_id: ADMIN_USER }
            );
            const persisted = serviceRoutesRepository.updateById.mock.calls[0][1];
            expect(persisted.hops).toEqual([
                {
                    index: 0,
                    type: 'location',
                    account_id: TARGET_LOCATION_OWNER,
                    location_id: TARGET_LOCATION,
                },
            ]);
        });

        it('accepts an update whose location hop targets an owner-owned active branch in the route destination city', async () => {
            const OWNER_OWN_LOCATION = '507f1f77bcf86cd799430078';
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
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
            await serviceRoutesService.updateRoute(
                {
                    id: ROUTE_ID,
                    update: {
                        hops: [
                            {
                                index: 0,
                                type: 'location',
                                account_id: OWNER_ACCOUNT,
                                location_id: OWNER_OWN_LOCATION,
                            },
                        ],
                    },
                },
                { user_id: ADMIN_USER }
            );
            const persisted = serviceRoutesRepository.updateById.mock.calls[0][1];
            expect(persisted.hops).toEqual([
                {
                    index: 0,
                    type: 'location',
                    account_id: OWNER_ACCOUNT,
                    location_id: OWNER_OWN_LOCATION,
                },
            ]);
        });

        it('location-destination invariant does not affect account or partner hops on update', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            await serviceRoutesService.updateRoute(
                {
                    id: ROUTE_ID,
                    update: {
                        hops: [
                            { index: 0, type: 'account', account_id: TARGET_ACCOUNT },
                            { index: 1, type: 'partner', partner_id: OFF_PLATFORM_PARTNER },
                        ],
                    },
                },
                { user_id: ADMIN_USER }
            );
            const persisted = serviceRoutesRepository.updateById.mock.calls[0][1];
            expect(persisted.hops).toEqual([
                { index: 0, type: 'account', account_id: TARGET_ACCOUNT },
                { index: 1, type: 'partner', partner_id: OFF_PLATFORM_PARTNER },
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

        it('update path applies the terminal-account branch rule and auto-promotes to a location hop on exactly_one', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            await serviceRoutesService.updateRoute(
                {
                    id: ROUTE_ID,
                    update: {
                        hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
                    },
                },
                { user_id: ADMIN_USER }
            );
            const persisted = serviceRoutesRepository.updateById.mock.calls[0][1];
            expect(persisted.hops).toEqual([
                { index: 0, type: 'location', account_id: TARGET_ACCOUNT, location_id: TARGET_ACCOUNT_BRANCH },
            ]);
        });

        it('update path rejects a terminal account hop with zero active destination-city branches', async () => {
            const ZERO_BRANCH_ACCOUNT = '507f1f77bcf86cd7994300c1';
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            accountsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_ACCOUNT) return { _id: OWNER_ACCOUNT, account_type: 'logistics', is_active: true };
                if (String(id) === ZERO_BRANCH_ACCOUNT) return { _id: ZERO_BRANCH_ACCOUNT, account_type: 'logistics', is_active: true };
                return null;
            });
            await expect(
                serviceRoutesService.updateRoute(
                    {
                        id: ROUTE_ID,
                        update: {
                            hops: [{ index: 0, type: 'account', account_id: ZERO_BRANCH_ACCOUNT }],
                        },
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_account_zero_branches_in_destination');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('update path rejects a terminal account hop with multiple active destination-city branches', async () => {
            const MULTI_BRANCH_ACCOUNT = '507f1f77bcf86cd7994300c2';
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            accountsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_ACCOUNT) return { _id: OWNER_ACCOUNT, account_type: 'logistics', is_active: true };
                if (String(id) === MULTI_BRANCH_ACCOUNT) return { _id: MULTI_BRANCH_ACCOUNT, account_type: 'logistics', is_active: true };
                return null;
            });
            locationsRepository.findAll.mockImplementation(async (filter) => {
                if (
                    filter && String(filter.account_id) === MULTI_BRANCH_ACCOUNT
                    && String(filter.destination_id) === TO_CITY
                    && filter.is_active === true
                ) {
                    return [
                        { _id: '507f1f77bcf86cd7994300c3', account_id: MULTI_BRANCH_ACCOUNT, destination_id: TO_CITY, is_active: true, name: 'A' },
                        { _id: '507f1f77bcf86cd7994300c4', account_id: MULTI_BRANCH_ACCOUNT, destination_id: TO_CITY, is_active: true, name: 'B' },
                    ];
                }
                return [];
            });
            await expect(
                serviceRoutesService.updateRoute(
                    {
                        id: ROUTE_ID,
                        update: {
                            hops: [{ index: 0, type: 'account', account_id: MULTI_BRANCH_ACCOUNT }],
                        },
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_template_hop_account_requires_exact_branch');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('persists a recomputed route_signature when hops change', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            await serviceRoutesService.updateRoute(
                {
                    id: ROUTE_ID,
                    update: {
                        hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                    },
                },
                { user_id: ADMIN_USER }
            );
            const persisted = serviceRoutesRepository.updateById.mock.calls[0][1];
            expect(typeof persisted.route_signature).toBe('string');
            expect(persisted.route_signature.length).toBeGreaterThan(0);
        });

        it('rejects changing hops to match another active route', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce({
                _id: '507f1f77bcf86cd7994300e3',
                is_active: true,
            });
            await expect(
                serviceRoutesService.updateRoute(
                    {
                        id: ROUTE_ID,
                        update: {
                            hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                        },
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_duplicate_active');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('rejects changing hops to match another inactive route and carries the existing route id', async () => {
            const EXISTING_INACTIVE = '507f1f77bcf86cd7994300e4';
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce({
                _id: EXISTING_INACTIVE,
                is_active: false,
            });
            let thrown;
            try {
                await serviceRoutesService.updateRoute(
                    {
                        id: ROUTE_ID,
                        update: {
                            hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                        },
                    },
                    { user_id: ADMIN_USER }
                );
            } catch (error) {
                thrown = error;
            }
            expect(thrown).toBeDefined();
            expect(thrown.message).toBe('service_route_duplicate_inactive');
            expect(String(thrown.existing_route_id)).toBe(EXISTING_INACTIVE);
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('allows an hops update whose only signature match is the route being updated (self-exclusion)', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce({
                _id: ROUTE_ID,
                is_active: true,
            });
            await serviceRoutesService.updateRoute(
                {
                    id: ROUTE_ID,
                    update: {
                        hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                    },
                },
                { user_id: ADMIN_USER }
            );
            expect(serviceRoutesRepository.updateById).toHaveBeenCalledTimes(1);
        });

        it('reactivates a route through is_active without recomputing the signature or checking duplicates', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce({ ...STORED, is_active: false });
            await serviceRoutesService.updateRoute(
                { id: ROUTE_ID, update: { is_active: true } },
                { user_id: ADMIN_USER }
            );
            const persisted = serviceRoutesRepository.updateById.mock.calls[0][1];
            expect(persisted).toEqual({ is_active: true });
            expect(serviceRoutesRepository.findBySignature).not.toHaveBeenCalled();
        });

        // Same write-boundary contract as createRoute: if a concurrent
        // writer commits a route with the same identity between this
        // update's preflight (assertNoDuplicateRoute with self-exclusion)
        // and the persist call, Mongo throws on the `route_signature`
        // unique index. The service must translate it to the typed
        // active-duplicate domain error.
        it('translates a Mongo duplicate-key error from updateById to service_route_duplicate_active', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce(null);
            const mongoError = Object.assign(
                new Error(
                    'E11000 duplicate key error collection: shanoo_dev.service_routes index: route_signature_1 dup key: { route_signature: "abc" }'
                ),
                { code: 11000, name: 'MongoServerError', keyPattern: { route_signature: 1 } }
            );
            serviceRoutesRepository.updateById.mockRejectedValueOnce(mongoError);

            await expect(
                serviceRoutesService.updateRoute(
                    {
                        id: ROUTE_ID,
                        update: {
                            hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                        },
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_duplicate_active');
        });

        it('translates a message-only duplicate-key shape from updateById to service_route_duplicate_active', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce(null);
            const legacyError = new Error(
                'MongoServerError: E11000 duplicate key error collection: shanoo_dev.service_routes index: route_signature_1 dup key: { route_signature: "abc" }'
            );
            serviceRoutesRepository.updateById.mockRejectedValueOnce(legacyError);

            await expect(
                serviceRoutesService.updateRoute(
                    {
                        id: ROUTE_ID,
                        update: {
                            hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                        },
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('service_route_duplicate_active');
        });

        it('does not translate non-duplicate-key updateById errors', async () => {
            serviceRoutesRepository.findById.mockResolvedValueOnce(STORED);
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce(null);
            serviceRoutesRepository.updateById.mockRejectedValueOnce(new Error('database_unavailable'));

            await expect(
                serviceRoutesService.updateRoute(
                    {
                        id: ROUTE_ID,
                        update: {
                            hops: [{ index: 0, type: 'partner', partner_id: OFF_PLATFORM_PARTNER }],
                        },
                    },
                    { user_id: ADMIN_USER }
                )
            ).rejects.toThrow('database_unavailable');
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

        describe('delivery_partner (Deliver Through identity)', () => {
            it('account hop: exposes the downstream account as the delivery partner and leaves owner_account as the origin owner', async () => {
                locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
                serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([activeAccountRoute()]);
                const options = await serviceRoutesService.listAvailability({
                    from_city_id: FROM_CITY,
                    to_city_id: TO_CITY,
                });
                expect(options).toHaveLength(1);
                const row = options[0];
                // owner_account is unchanged — still the origin location's owner.
                expect(String(row.owner_account.id)).toBe(OWNER_ACCOUNT);
                expect(row.owner_account.name).toBe('Owner Co');
                // delivery_partner is the downstream carrier (TARGET_ACCOUNT),
                // not the origin owner.
                expect(row.delivery_partner).toEqual({
                    type: 'account',
                    name: 'Target Co',
                    account: { id: TARGET_ACCOUNT, name: 'Target Co' },
                });
            });

            it('location hop: exposes the location and its owning account when the location is on a different account', async () => {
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
                expect(options[0].delivery_partner).toEqual({
                    type: 'location',
                    name: 'Branch Owner Co',
                    location: {
                        id: TARGET_LOCATION,
                        name: 'Target Hub',
                        account_id: TARGET_LOCATION_OWNER,
                        account_name: 'Branch Owner Co',
                    },
                    account: { id: TARGET_LOCATION_OWNER, name: 'Branch Owner Co' },
                });
            });

            it('partner hop: exposes the off-platform partner as the delivery partner', async () => {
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
                expect(options[0].delivery_partner).toEqual({
                    type: 'partner',
                    name: 'Off-Platform Carrier',
                    partner: { id: OFF_PLATFORM_PARTNER, name: 'Off-Platform Carrier' },
                });
            });

            it('multi-hop with an own-network branch first: skips the owner-owned branch and surfaces the next non-owner handoff', async () => {
                const OWN_TERMINAL_BRANCH = '507f1f77bcf86cd799430021';
                locationsRepository.findAll.mockResolvedValueOnce([originLocation()]);
                serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([
                    {
                        _id: ROUTE_ID,
                        origin_location_id: OWNER_LOCATION,
                        destination_city_id: TO_CITY,
                        is_active: true,
                        hops: [
                            // Hop 0: own-network branch (owned by OWNER_ACCOUNT).
                            // Per the Deliver-Through contract this is not a
                            // handoff to a partner; the resolver must skip it.
                            {
                                index: 0,
                                type: 'location',
                                account_id: OWNER_ACCOUNT,
                                location_id: OWN_TERMINAL_BRANCH,
                            },
                            // Hop 1: downstream account — the first true
                            // non-owner handoff. This is what Deliver Through
                            // must surface.
                            { index: 1, type: 'account', account_id: TARGET_ACCOUNT },
                        ],
                    },
                ]);
                locationsRepository.findById.mockImplementation(async (id) => {
                    if (String(id) === OWNER_LOCATION) return originLocation();
                    if (String(id) === OWN_TERMINAL_BRANCH) {
                        return {
                            _id: OWN_TERMINAL_BRANCH,
                            account_id: OWNER_ACCOUNT,
                            is_active: true,
                            name: 'Owner Aleppo Branch',
                        };
                    }
                    return null;
                });
                const options = await serviceRoutesService.listAvailability({
                    from_city_id: FROM_CITY,
                    to_city_id: TO_CITY,
                });
                expect(options).toHaveLength(1);
                expect(options[0].delivery_partner).toEqual({
                    type: 'account',
                    name: 'Target Co',
                    account: { id: TARGET_ACCOUNT, name: 'Target Co' },
                });
            });

            it('all-owner route: returns delivery_partner: null when no hop is a non-owner handoff', async () => {
                const OWN_TERMINAL_BRANCH = '507f1f77bcf86cd799430022';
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
                                account_id: OWNER_ACCOUNT,
                                location_id: OWN_TERMINAL_BRANCH,
                            },
                        ],
                    },
                ]);
                locationsRepository.findById.mockImplementation(async (id) => {
                    if (String(id) === OWNER_LOCATION) return originLocation();
                    if (String(id) === OWN_TERMINAL_BRANCH) {
                        return {
                            _id: OWN_TERMINAL_BRANCH,
                            account_id: OWNER_ACCOUNT,
                            is_active: true,
                            name: 'Owner Aleppo Branch',
                        };
                    }
                    return null;
                });
                const options = await serviceRoutesService.listAvailability({
                    from_city_id: FROM_CITY,
                    to_city_id: TO_CITY,
                });
                expect(options).toHaveLength(1);
                expect(options[0].delivery_partner).toBeNull();
                // owner_account is still surfaced — Portal decides how to
                // render an all-owner route, this module does not guess.
                expect(String(options[0].owner_account.id)).toBe(OWNER_ACCOUNT);
            });
        });

        describe('with explicit origin_location_id', () => {
            const SIBLING_LOCATION = '507f1f77bcf86cd799430014';
            const SIBLING_ROUTE_ID = '507f1f77bcf86cd799430015';
            const OTHER_CITY = '507f1f77bcf86cd799430016';

            it('returns only routes anchored at the requested location, not other locations in the same city', async () => {
                // Two own-locations in FROM_CITY: OWNER_LOCATION and
                // SIBLING_LOCATION. Each has its own route to TO_CITY.
                // An exact-origin request for OWNER_LOCATION must return
                // only that location's route, never the sibling's.
                locationsRepository.findById.mockImplementation(async (id) => {
                    if (String(id) === OWNER_LOCATION) return originLocation();
                    if (String(id) === SIBLING_LOCATION) {
                        return originLocation({
                            _id: SIBLING_LOCATION,
                            name: 'Sibling Origin',
                        });
                    }
                    return null;
                });
                serviceRoutesRepository.findByOriginLocations.mockImplementationOnce(
                    async ({ origin_location_ids }) => {
                        const ids = (origin_location_ids || []).map(String);
                        const all = [
                            {
                                _id: ROUTE_ID,
                                origin_location_id: OWNER_LOCATION,
                                destination_city_id: TO_CITY,
                                is_active: true,
                                hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
                            },
                            {
                                _id: SIBLING_ROUTE_ID,
                                origin_location_id: SIBLING_LOCATION,
                                destination_city_id: TO_CITY,
                                is_active: true,
                                hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
                            },
                        ];
                        return all.filter((r) =>
                            ids.includes(String(r.origin_location_id))
                        );
                    }
                );
                const options = await serviceRoutesService.listAvailability({
                    from_city_id: FROM_CITY,
                    to_city_id: TO_CITY,
                    origin_location_id: OWNER_LOCATION,
                });
                expect(options).toHaveLength(1);
                expect(String(options[0].origin_location.id)).toBe(OWNER_LOCATION);
                // City-wide fan-out must not have run.
                expect(locationsRepository.findAll).not.toHaveBeenCalledWith(
                    expect.objectContaining({ destination_id: FROM_CITY })
                );
                // The repository was queried for exactly that one origin.
                const repoCall = serviceRoutesRepository.findByOriginLocations.mock.calls[0][0];
                expect(repoCall.origin_location_ids.map(String)).toEqual([OWNER_LOCATION]);
            });

            it('returns empty when the requested origin is anchored at a different city', async () => {
                locationsRepository.findById.mockImplementationOnce(async () =>
                    originLocation({ destination_id: OTHER_CITY })
                );
                const options = await serviceRoutesService.listAvailability({
                    from_city_id: FROM_CITY,
                    to_city_id: TO_CITY,
                    origin_location_id: OWNER_LOCATION,
                });
                expect(options).toEqual([]);
                expect(serviceRoutesRepository.findByOriginLocations).not.toHaveBeenCalled();
            });

            it('returns empty when the requested origin is inactive', async () => {
                locationsRepository.findById.mockImplementationOnce(async () =>
                    originLocation({ is_active: false })
                );
                const options = await serviceRoutesService.listAvailability({
                    from_city_id: FROM_CITY,
                    to_city_id: TO_CITY,
                    origin_location_id: OWNER_LOCATION,
                });
                expect(options).toEqual([]);
                expect(serviceRoutesRepository.findByOriginLocations).not.toHaveBeenCalled();
            });

            it('returns empty when the requested origin does not exist', async () => {
                locationsRepository.findById.mockImplementationOnce(async () => null);
                const options = await serviceRoutesService.listAvailability({
                    from_city_id: FROM_CITY,
                    to_city_id: TO_CITY,
                    origin_location_id: '507f1f77bcf86cd7994300fa',
                });
                expect(options).toEqual([]);
                expect(serviceRoutesRepository.findByOriginLocations).not.toHaveBeenCalled();
            });
        });

        it('without origin_location_id, returns routes from every active origin location in the from city', async () => {
            const SIBLING_LOCATION = '507f1f77bcf86cd799430014';
            const SIBLING_ROUTE_ID = '507f1f77bcf86cd799430015';
            locationsRepository.findAll.mockImplementationOnce(async () => [
                originLocation(),
                originLocation({ _id: SIBLING_LOCATION, name: 'Sibling Origin' }),
            ]);
            locationsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === OWNER_LOCATION) return originLocation();
                if (String(id) === SIBLING_LOCATION) {
                    return originLocation({
                        _id: SIBLING_LOCATION,
                        name: 'Sibling Origin',
                    });
                }
                return null;
            });
            serviceRoutesRepository.findByOriginLocations.mockResolvedValueOnce([
                {
                    _id: ROUTE_ID,
                    origin_location_id: OWNER_LOCATION,
                    destination_city_id: TO_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
                },
                {
                    _id: SIBLING_ROUTE_ID,
                    origin_location_id: SIBLING_LOCATION,
                    destination_city_id: TO_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT }],
                },
            ]);
            const options = await serviceRoutesService.listAvailability({
                from_city_id: FROM_CITY,
                to_city_id: TO_CITY,
            });
            expect(options).toHaveLength(2);
            const originIds = options.map((o) => String(o.origin_location.id)).sort();
            expect(originIds).toEqual([OWNER_LOCATION, SIBLING_LOCATION].sort());
            const repoCall = serviceRoutesRepository.findByOriginLocations.mock.calls[0][0];
            expect(repoCall.origin_location_ids.map(String).sort()).toEqual(
                [OWNER_LOCATION, SIBLING_LOCATION].sort()
            );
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

    // Partner-link template conversion. When a partner is linked to a
    // logistics account, matching `partner` template hops on routes
    // owned by the partner's account are rewritten to `account` hops.
    // The helper pre-validates every affected route before any persist
    // call runs so a conversion conflict leaves all templates and the
    // partner link untouched.
    describe('convertServiceRouteTemplatesForPartnerLink', () => {
        const PARTNER_ID = '507f1f77bcf86cd799430030';
        const PARTNER_OWNER_ACCOUNT = '507f1f77bcf86cd799430031';
        const LINKED_ACCOUNT = '507f1f77bcf86cd799430032';
        const OTHER_ACCOUNT_HOP = '507f1f77bcf86cd799430033';
        const ORIGIN_LOC_A = '507f1f77bcf86cd799430034';
        const ORIGIN_LOC_B = '507f1f77bcf86cd799430035';
        const ROUTE_ACTIVE = '507f1f77bcf86cd799430036';
        const ROUTE_INACTIVE = '507f1f77bcf86cd799430037';
        const ROUTE_NO_MATCH = '507f1f77bcf86cd799430038';
        const ROUTE_DEST_CITY = '507f1f77bcf86cd799430039';
        // Single resolved branches for the new exact-location conversion
        // contract: the linked account (and, for owner-duplication tests,
        // the route owner account) each have exactly one active branch
        // in the route's destination city.
        const LINKED_ACCOUNT_BRANCH = '507f1f77bcf86cd79943003a';
        const PARTNER_OWNER_BRANCH = '507f1f77bcf86cd79943003b';

        beforeEach(() => {
            // Default: the partner-owner account has two origin
            // locations, and both the linked account and the owner
            // account have exactly one active branch in
            // ROUTE_DEST_CITY. Tests opt into zero/multiple branch
            // scenarios per the conversion contract.
            locationsRepository.findAll.mockImplementation(async (filter) => {
                if (!filter) return [];
                const accountId = filter.account_id ? String(filter.account_id) : null;
                const destinationId = filter.destination_id ? String(filter.destination_id) : null;
                if (accountId === PARTNER_OWNER_ACCOUNT && !destinationId) {
                    return [
                        { _id: ORIGIN_LOC_A, account_id: PARTNER_OWNER_ACCOUNT },
                        { _id: ORIGIN_LOC_B, account_id: PARTNER_OWNER_ACCOUNT },
                    ];
                }
                if (
                    accountId === LINKED_ACCOUNT
                    && destinationId === ROUTE_DEST_CITY
                    && filter.is_active === true
                ) {
                    return [
                        {
                            _id: LINKED_ACCOUNT_BRANCH,
                            account_id: LINKED_ACCOUNT,
                            destination_id: ROUTE_DEST_CITY,
                            is_active: true,
                            name: 'Linked Branch',
                        },
                    ];
                }
                if (
                    accountId === PARTNER_OWNER_ACCOUNT
                    && destinationId === ROUTE_DEST_CITY
                    && filter.is_active === true
                ) {
                    return [
                        {
                            _id: PARTNER_OWNER_BRANCH,
                            account_id: PARTNER_OWNER_ACCOUNT,
                            destination_id: ROUTE_DEST_CITY,
                            is_active: true,
                            name: 'Owner Branch',
                        },
                    ];
                }
                return [];
            });
        });

        it('rewrites a matching partner hop to an exact-location hop and persists the converted template (active route)', async () => {
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
            ]);
            serviceRoutesRepository.updateById.mockImplementation(async (id, update) => ({
                _id: id,
                ...update,
            }));

            const result = await serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                partner_id: PARTNER_ID,
                partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                linked_account_id: LINKED_ACCOUNT,
            });

            // Repo finder receives every owner-account origin location id
            // and the (absent) session options bag — proves the helper
            // forwards a session reference whenever the caller supplies
            // one (here `undefined` because this test runs the helper
            // without the link-orchestration transaction wrapper).
            expect(serviceRoutesRepository.findRoutesWithPartnerHop)
                .toHaveBeenCalledWith(
                    {
                        origin_location_ids: [ORIGIN_LOC_A, ORIGIN_LOC_B],
                        partner_id: PARTNER_ID,
                    },
                    { session: undefined }
                );
            // Branch resolution must query the linked account against
            // the affected route's destination city with the active
            // filter — no client-side "first matching" walk.
            expect(locationsRepository.findAll).toHaveBeenCalledWith({
                account_id: LINKED_ACCOUNT,
                destination_id: ROUTE_DEST_CITY,
                is_active: true,
            });
            // The route's matching partner hop is rewritten as a
            // location hop carrying the linked account's exact branch in
            // the route's destination city. The bare `account` hop form
            // is no longer produced by conversion.
            expect(serviceRoutesRepository.updateById).toHaveBeenCalledTimes(1);
            const [updatedId, updatedPayload] = serviceRoutesRepository.updateById.mock.calls[0];
            expect(String(updatedId)).toBe(ROUTE_ACTIVE);
            expect(updatedPayload.hops).toEqual([
                {
                    index: 0,
                    type: 'location',
                    account_id: LINKED_ACCOUNT,
                    location_id: LINKED_ACCOUNT_BRANCH,
                },
            ]);
            expect(result.converted).toHaveLength(1);
        });

        it('converts inactive routes alongside active ones (route active state is preserved by the persist call)', async () => {
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
                {
                    _id: ROUTE_INACTIVE,
                    origin_location_id: ORIGIN_LOC_B,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: false,
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
            ]);
            serviceRoutesRepository.updateById.mockImplementation(async (id, update) => ({
                _id: id,
                ...update,
            }));

            const result = await serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                partner_id: PARTNER_ID,
                partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                linked_account_id: LINKED_ACCOUNT,
            });

            expect(serviceRoutesRepository.updateById).toHaveBeenCalledTimes(2);
            // The persist call ships `hops` and the recomputed
            // `route_signature`; `is_active` is never mentioned and
            // therefore not modified by updateById.
            const updateCalls = serviceRoutesRepository.updateById.mock.calls;
            for (const [, update] of updateCalls) {
                expect(Object.keys(update).sort()).toEqual(['hops', 'route_signature']);
            }
            expect(result.converted).toHaveLength(2);
        });

        it('preserves hop index and order; unrelated hops in the same template stay untouched', async () => {
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'account', account_id: OTHER_ACCOUNT_HOP },
                        { index: 1, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
            ]);
            serviceRoutesRepository.updateById.mockImplementation(async (id, update) => ({
                _id: id,
                ...update,
            }));

            await serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                partner_id: PARTNER_ID,
                partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                linked_account_id: LINKED_ACCOUNT,
            });

            const [, updatedPayload] = serviceRoutesRepository.updateById.mock.calls[0];
            expect(updatedPayload.hops).toEqual([
                { index: 0, type: 'account', account_id: OTHER_ACCOUNT_HOP },
                {
                    index: 1,
                    type: 'location',
                    account_id: LINKED_ACCOUNT,
                    location_id: LINKED_ACCOUNT_BRANCH,
                },
            ]);
        });

        it('rejects with partner_link_service_route_conversion_zero_branches_in_destination when the linked account has no active location in an affected route destination city', async () => {
            const NO_BRANCH_ACCOUNT = '507f1f77bcf86cd79943003c';
            // Override: linked account has zero branches anywhere; the
            // default mock returns [] for any unknown account.
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
            ]);

            await expect(
                serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                    partner_id: PARTNER_ID,
                    partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                    linked_account_id: NO_BRANCH_ACCOUNT,
                })
            ).rejects.toThrow('partner_link_service_route_conversion_zero_branches_in_destination');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('rejects with partner_link_service_route_conversion_requires_exact_branch when the linked account has multiple active locations in an affected route destination city', async () => {
            const MULTI_BRANCH_ACCOUNT = '507f1f77bcf86cd79943003d';
            const MULTI_BRANCH_A = '507f1f77bcf86cd79943003e';
            const MULTI_BRANCH_B = '507f1f77bcf86cd79943003f';
            locationsRepository.findAll.mockImplementation(async (filter) => {
                if (!filter) return [];
                const accountId = filter.account_id ? String(filter.account_id) : null;
                const destinationId = filter.destination_id ? String(filter.destination_id) : null;
                if (accountId === PARTNER_OWNER_ACCOUNT && !destinationId) {
                    return [
                        { _id: ORIGIN_LOC_A, account_id: PARTNER_OWNER_ACCOUNT },
                        { _id: ORIGIN_LOC_B, account_id: PARTNER_OWNER_ACCOUNT },
                    ];
                }
                if (
                    accountId === MULTI_BRANCH_ACCOUNT
                    && destinationId === ROUTE_DEST_CITY
                    && filter.is_active === true
                ) {
                    return [
                        { _id: MULTI_BRANCH_A, account_id: MULTI_BRANCH_ACCOUNT, destination_id: ROUTE_DEST_CITY, is_active: true, name: 'A' },
                        { _id: MULTI_BRANCH_B, account_id: MULTI_BRANCH_ACCOUNT, destination_id: ROUTE_DEST_CITY, is_active: true, name: 'B' },
                    ];
                }
                return [];
            });
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
            ]);

            await expect(
                serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                    partner_id: PARTNER_ID,
                    partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                    linked_account_id: MULTI_BRANCH_ACCOUNT,
                })
            ).rejects.toThrow('partner_link_service_route_conversion_requires_exact_branch');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('fails atomically before any persist when one of multiple affected routes has zero branches at its destination city', async () => {
            const OTHER_CITY = '507f1f77bcf86cd799430041';
            const ROUTE_B = '507f1f77bcf86cd799430042';
            // Linked account has exactly one branch in ROUTE_DEST_CITY
            // (the default), but ZERO branches in OTHER_CITY. The second
            // route — whose destination is OTHER_CITY — must fail the
            // whole batch before either route's persist call lands.
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
                {
                    _id: ROUTE_B,
                    origin_location_id: ORIGIN_LOC_B,
                    destination_city_id: OTHER_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
            ]);

            await expect(
                serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                    partner_id: PARTNER_ID,
                    partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                    linked_account_id: LINKED_ACCOUNT,
                })
            ).rejects.toThrow('partner_link_service_route_conversion_zero_branches_in_destination');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('skips routes that the repo finder does not return (no matching partner hop on the route)', async () => {
            // Repo finder narrows to routes that contain a matching
            // partner hop. When no such route exists, the helper is a
            // no-op — no persist call.
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([]);

            const result = await serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                partner_id: PARTNER_ID,
                partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                linked_account_id: LINKED_ACCOUNT,
            });

            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
            expect(result.converted).toEqual([]);
        });

        it('rejects with partner_link_service_route_conversion_conflict when the converted account hop equals the route owner (owner duplication)', async () => {
            // Linked account == partner owner. The converted hop would
            // duplicate the route owner inside the template, which the
            // template invariant forbids. The helper throws BEFORE any
            // persist call lands.
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
            ]);

            await expect(
                serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                    partner_id: PARTNER_ID,
                    partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                    linked_account_id: PARTNER_OWNER_ACCOUNT,
                })
            ).rejects.toThrow('partner_link_service_route_conversion_conflict');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('rejects with partner_link_service_route_conversion_conflict when the converted account hop duplicates another account hop on the same template', async () => {
            // Existing account hop already names the to-be-linked
            // account. After conversion the same account_id would appear
            // twice on the template.
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'account', account_id: LINKED_ACCOUNT },
                        { index: 1, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
            ]);

            await expect(
                serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                    partner_id: PARTNER_ID,
                    partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                    linked_account_id: LINKED_ACCOUNT,
                })
            ).rejects.toThrow('partner_link_service_route_conversion_conflict');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('fails before any persist call when ONE of multiple routes would conflict (atomic pre-validation)', async () => {
            // Two affected routes. The first is fine; the second would
            // duplicate the route owner after conversion. The whole
            // batch rejects with zero persist calls.
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
                {
                    _id: ROUTE_NO_MATCH,
                    origin_location_id: ORIGIN_LOC_B,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    // After conversion, the partner hop becomes
                    // `account_id: PARTNER_OWNER_ACCOUNT` (the route
                    // owner) → duplicate.
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID },
                    ],
                },
            ]);

            await expect(
                serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                    partner_id: PARTNER_ID,
                    partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                    linked_account_id: PARTNER_OWNER_ACCOUNT,
                })
            ).rejects.toThrow('partner_link_service_route_conversion_conflict');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('returns empty conversion list when the partner-owner account has no origin locations', async () => {
            locationsRepository.findAll.mockResolvedValueOnce([]);

            const result = await serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                partner_id: PARTNER_ID,
                partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                linked_account_id: LINKED_ACCOUNT,
            });

            expect(serviceRoutesRepository.findRoutesWithPartnerHop).not.toHaveBeenCalled();
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
            expect(result.converted).toEqual([]);
        });

        it('rejects with partner_link_service_route_conversion_invalid_args when required args are missing', async () => {
            await expect(
                serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({})
            ).rejects.toThrow('partner_link_service_route_conversion_invalid_args');
        });

        it('forwards the caller-supplied Mongo session to every route find/update so the conversion batch joins the link transaction', async () => {
            // Two affected routes — same destination city, so both
            // resolve to the same exact branch and both persist. The
            // assertion is "every write carried the session".
            const ROUTE_TWO = '507f1f77bcf86cd799430043';
            const fakeSession = { id: 'session#atomic' };
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: PARTNER_ID }],
                },
                {
                    _id: ROUTE_TWO,
                    origin_location_id: ORIGIN_LOC_B,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: PARTNER_ID }],
                },
            ]);
            serviceRoutesRepository.updateById.mockImplementation(async (id, update) => ({
                _id: id,
                ...update,
            }));

            await serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                partner_id: PARTNER_ID,
                partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                linked_account_id: LINKED_ACCOUNT,
                session: fakeSession,
            });

            // The affected-routes read joined the session.
            expect(serviceRoutesRepository.findRoutesWithPartnerHop)
                .toHaveBeenCalledWith(
                    {
                        origin_location_ids: [ORIGIN_LOC_A, ORIGIN_LOC_B],
                        partner_id: PARTNER_ID,
                    },
                    { session: fakeSession }
                );
            // Every persist call joined the same session — atomicity
            // depends on a single transactional context.
            expect(serviceRoutesRepository.updateById).toHaveBeenCalledTimes(2);
            const updateCalls = serviceRoutesRepository.updateById.mock.calls;
            for (const [, , options] of updateCalls) {
                expect(options).toEqual({ session: fakeSession });
            }
        });

        it('throws mid-batch when one route update fails and does NOT proceed to remaining routes (real transaction would roll back the earlier write)', async () => {
            // Two affected routes; both pre-validate cleanly. The
            // first `updateById` succeeds; the second throws. The
            // helper propagates the throw without invoking any further
            // writes. A real `withTransaction` wrapping this call
            // would abort and roll back the first write; the unit
            // assertion proves the helper does not swallow the error
            // and does not partially "persist + continue".
            const ROUTE_TWO = '507f1f77bcf86cd799430044';
            const fakeSession = { id: 'session#mid-batch' };
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: PARTNER_ID }],
                },
                {
                    _id: ROUTE_TWO,
                    origin_location_id: ORIGIN_LOC_B,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: PARTNER_ID }],
                },
            ]);
            serviceRoutesRepository.updateById
                .mockImplementationOnce(async (id, update) => ({ _id: id, ...update }))
                .mockImplementationOnce(async () => {
                    throw new Error('write_failure_on_route_two');
                });

            await expect(
                serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                    partner_id: PARTNER_ID,
                    partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                    linked_account_id: LINKED_ACCOUNT,
                    session: fakeSession,
                })
            ).rejects.toThrow('write_failure_on_route_two');

            // The first write went through and the second threw — no
            // further calls. The helper neither retried nor swallowed.
            expect(serviceRoutesRepository.updateById).toHaveBeenCalledTimes(2);
        });

        it('persists the recomputed route_signature on every converted route', async () => {
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: PARTNER_ID }],
                },
            ]);
            serviceRoutesRepository.updateById.mockImplementation(async (id, update) => ({
                _id: id,
                ...update,
            }));

            await serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                partner_id: PARTNER_ID,
                partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                linked_account_id: LINKED_ACCOUNT,
            });

            const [, updatePayload] = serviceRoutesRepository.updateById.mock.calls[0];
            expect(updatePayload.hops).toBeDefined();
            expect(typeof updatePayload.route_signature).toBe('string');
            expect(updatePayload.route_signature.length).toBeGreaterThan(0);
        });

        it('fails before any persist when a converted route would collide with a different existing route', async () => {
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: PARTNER_ID }],
                },
            ]);
            // A different, unrelated route already carries the identity
            // the converted template would take.
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce({
                _id: '507f1f77bcf86cd7994300e9',
                is_active: true,
            });

            await expect(
                serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                    partner_id: PARTNER_ID,
                    partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                    linked_account_id: LINKED_ACCOUNT,
                })
            ).rejects.toThrow('partner_link_service_route_conversion_conflict');
            expect(serviceRoutesRepository.updateById).not.toHaveBeenCalled();
        });

        it('does not treat an affected route as its own cross-route collision', async () => {
            // findBySignature resolves to one of the routes being
            // converted in this same batch — that is the route's own
            // (pre-conversion) row, not a foreign collision.
            serviceRoutesRepository.findRoutesWithPartnerHop.mockResolvedValueOnce([
                {
                    _id: ROUTE_ACTIVE,
                    origin_location_id: ORIGIN_LOC_A,
                    destination_city_id: ROUTE_DEST_CITY,
                    is_active: true,
                    hops: [{ index: 0, type: 'partner', partner_id: PARTNER_ID }],
                },
            ]);
            serviceRoutesRepository.findBySignature.mockResolvedValueOnce({
                _id: ROUTE_ACTIVE,
                is_active: true,
            });
            serviceRoutesRepository.updateById.mockImplementation(async (id, update) => ({
                _id: id,
                ...update,
            }));

            const result = await serviceRoutesService.convertServiceRouteTemplatesForPartnerLink({
                partner_id: PARTNER_ID,
                partner_owner_account_id: PARTNER_OWNER_ACCOUNT,
                linked_account_id: LINKED_ACCOUNT,
            });
            expect(result.converted).toHaveLength(1);
            expect(serviceRoutesRepository.updateById).toHaveBeenCalledTimes(1);
        });
    });
});

// Canonical route-signature helper. The signature is the persisted route
// identity: `origin_location_id + destination_city_id + canonical hops`.
// It is the single authority duplicate detection and the cleanup script
// both rely on, so it must be deterministic and must change whenever any
// identity-bearing field changes.
describe('computeRouteSignature', () => {
    const computeRouteSignature = require('../src/modules/service_routes/service_routes.signature');

    const ORIGIN = '507f1f77bcf86cd799430002';
    const DEST = '507f1f77bcf86cd799430004';
    const ACCOUNT = '507f1f77bcf86cd799430005';
    const LOCATION = '507f1f77bcf86cd799430006';
    const PARTNER = '507f1f77bcf86cd799430008';

    it('is deterministic for identical canonical input', () => {
        const input = {
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [{ index: 0, type: 'account', account_id: ACCOUNT }],
        };
        expect(computeRouteSignature(input)).toBe(computeRouteSignature(input));
    });

    it('treats string and ObjectId-like id values as equal', () => {
        const asString = computeRouteSignature({
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [{ index: 0, type: 'location', account_id: ACCOUNT, location_id: LOCATION }],
        });
        const asObjectLike = computeRouteSignature({
            origin_location_id: { toString: () => ORIGIN },
            destination_city_id: { toString: () => DEST },
            hops: [
                {
                    index: 0,
                    type: 'location',
                    account_id: { toString: () => ACCOUNT },
                    location_id: { toString: () => LOCATION },
                },
            ],
        });
        expect(asString).toBe(asObjectLike);
    });

    it('orders hops by index regardless of input order', () => {
        const ordered = computeRouteSignature({
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [
                { index: 0, type: 'account', account_id: ACCOUNT },
                { index: 1, type: 'partner', partner_id: PARTNER },
            ],
        });
        const shuffled = computeRouteSignature({
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [
                { index: 1, type: 'partner', partner_id: PARTNER },
                { index: 0, type: 'account', account_id: ACCOUNT },
            ],
        });
        expect(ordered).toBe(shuffled);
    });

    it('changes when the origin location changes', () => {
        const base = {
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [{ index: 0, type: 'account', account_id: ACCOUNT }],
        };
        expect(computeRouteSignature(base)).not.toBe(
            computeRouteSignature({ ...base, origin_location_id: '507f1f77bcf86cd7994300ff' })
        );
    });

    it('changes when the destination city changes', () => {
        const base = {
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [{ index: 0, type: 'account', account_id: ACCOUNT }],
        };
        expect(computeRouteSignature(base)).not.toBe(
            computeRouteSignature({ ...base, destination_city_id: '507f1f77bcf86cd7994300fe' })
        );
    });

    it('changes when a hop target changes', () => {
        const base = {
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [{ index: 0, type: 'account', account_id: ACCOUNT }],
        };
        expect(computeRouteSignature(base)).not.toBe(
            computeRouteSignature({
                ...base,
                hops: [{ index: 0, type: 'account', account_id: '507f1f77bcf86cd7994300fd' }],
            })
        );
    });

    it('distinguishes an account hop from a location hop that names the same account', () => {
        const accountHop = computeRouteSignature({
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [{ index: 0, type: 'account', account_id: ACCOUNT }],
        });
        const locationHop = computeRouteSignature({
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [{ index: 0, type: 'location', account_id: ACCOUNT, location_id: LOCATION }],
        });
        expect(accountHop).not.toBe(locationHop);
    });

    it('throws when origin_location_id is missing', () => {
        expect(() =>
            computeRouteSignature({
                destination_city_id: DEST,
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when destination_city_id is missing', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when hops are empty', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when hops is not an array', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: { index: 0, type: 'account', account_id: ACCOUNT },
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when a hop is not an object', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: ['account'],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when a hop index is not a non-negative integer', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [{ index: -1, type: 'account', account_id: ACCOUNT }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when an account hop is missing account_id (no empty-token signing)', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [{ index: 0, type: 'account' }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when a location hop is missing account_id', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [{ index: 0, type: 'location', location_id: LOCATION }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when a location hop is missing location_id', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [{ index: 0, type: 'location', account_id: ACCOUNT }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when a partner hop is missing partner_id', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [{ index: 0, type: 'partner' }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when a hop type is unsupported', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [{ index: 0, type: 'driver', account_id: ACCOUNT }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when a hop type is missing', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [{ index: 0, account_id: ACCOUNT }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when hop indexes are duplicated', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT },
                    { index: 0, type: 'partner', partner_id: PARTNER },
                ],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when hop indexes have a gap (not contiguous 0..N-1)', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT },
                    { index: 2, type: 'partner', partner_id: PARTNER },
                ],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('throws when hop indexes do not start at 0', () => {
        expect(() =>
            computeRouteSignature({
                origin_location_id: ORIGIN,
                destination_city_id: DEST,
                hops: [{ index: 1, type: 'account', account_id: ACCOUNT }],
            })
        ).toThrow('service_route_signature_invalid');
    });

    it('accepts a canonical 0..N-1 index set supplied out of array order and signs it deterministically', () => {
        // Persisted arrays are not guaranteed to be stored in index
        // order. A canonical index set (exactly 0..N-1, unique) is
        // accepted and signed by index order — out-of-order input is
        // not a malformed shape, only incidental ordering.
        const inOrder = computeRouteSignature({
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [
                { index: 0, type: 'account', account_id: ACCOUNT },
                { index: 1, type: 'partner', partner_id: PARTNER },
            ],
        });
        const outOfOrder = computeRouteSignature({
            origin_location_id: ORIGIN,
            destination_city_id: DEST,
            hops: [
                { index: 1, type: 'partner', partner_id: PARTNER },
                { index: 0, type: 'account', account_id: ACCOUNT },
            ],
        });
        expect(inOrder).toBe(outOfOrder);
    });
});
