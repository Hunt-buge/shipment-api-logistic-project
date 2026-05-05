// Phase 2 focused service tests: route_chain + partner_id at create time.
// Covers explicit-routing-required, persistence shape, hop participant
// validation, partner validation, the partner/route_chain coexistence
// rule, and the absence of the deleted hidden operator-default branch.

// IMPORTANT: this is a service-layer test that mocks the repositories /
// downstream services. It does NOT exercise Mongoose persistence; for that
// we have schema contract tests. Phase 3 will add endpoint-level coverage
// against a real Mongo test database in shipments.create.endpoint-spec.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    createShipment: jest.fn(),
    existsByTrackingId: jest.fn().mockResolvedValue(false),
    findById: jest.fn(),
    findByTrackingId: jest.fn(),
    updateShipmentAssignment: jest.fn(),
    updateShipmentCustodyTransfer: jest.fn(),
    updateShipmentProjection: jest.fn(),
    listShipments: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    createMany: jest.fn().mockResolvedValue([]),
    findByShipmentId: jest.fn(),
}));

jest.mock('../src/modules/shipment_labels/shipment_labels.repository', () => ({}));

jest.mock('../src/modules/shipments/shipment_events.repository', () => ({
    createShipmentEvent: jest.fn().mockResolvedValue({}),
    findByShipmentId: jest.fn(),
    getNextSequenceNo: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
    getOperatorAccount: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/package_types/package_types.service', () => ({
    getPackageTypeById: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.service', () => ({}));
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/users/users.repository', () => ({}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    resolveShipmentContact: jest.fn(),
}));

jest.mock('../src/modules/partners/partners.service', () => ({
    getPartnerById: jest.fn(),
}));

jest.mock('mongoose', () => {
    const actual = jest.requireActual('mongoose');
    return {
        ...actual,
        startSession: jest.fn(),
        isValidObjectId: actual.isValidObjectId,
    };
});

const mongoose = require('mongoose');
const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/shipment_events.repository');
const accountsService = require('../src/modules/accounts/accounts.service');
const partnersService = require('../src/modules/partners/partners.service');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const packageTypesService = require('../src/modules/package_types/package_types.service');
const contactsService = require('../src/modules/contacts/contacts.service');

const ACTIVE_CUSTOMER_ID  = '507f1f77bcf86cd799439001';
const ACTIVE_LOGISTICS_ID = '507f1f77bcf86cd799439002';
const HOP_ACCOUNT_A_ID    = '507f1f77bcf86cd799439101';
const HOP_ACCOUNT_B_ID    = '507f1f77bcf86cd799439102';
const PARTNER_ID          = '507f1f77bcf86cd799439201';
const FROM_CITY_ID        = '507f1f77bcf86cd799439301';
const TO_CITY_ID          = '507f1f77bcf86cd799439302';
const PACKAGE_TYPE_ID     = '507f1f77bcf86cd799439401';
const CREATED_BY_USER_ID  = '507f1f77bcf86cd799439501';

function setupSession() {
    const session = {
        endSession: jest.fn().mockResolvedValue(),
        withTransaction: jest.fn(async (fn) => {
            await fn();
        }),
    };
    mongoose.startSession.mockResolvedValue(session);
    return session;
}

function setupBaseMocks() {
    setupSession();

    destinationsRepository.findById.mockImplementation(async (id) => ({
        _id: String(id),
        type: 'city',
        is_active: true,
    }));

    packageTypesService.getPackageTypeById.mockResolvedValue({
        _id: PACKAGE_TYPE_ID,
        is_active: true,
    });

    contactsService.resolveShipmentContact.mockResolvedValue({ contact_id: null });

    shipmentsRepository.createShipment.mockImplementation(async (data) => ({
        ...data,
        _id: '507f1f77bcf86cd799439aaa',
        tracking_id: data.tracking_id,
    }));
    shipmentsRepository.existsByTrackingId.mockResolvedValue(false);

    accountsService.getAccountById.mockImplementation(async (id) => {
        if (id === ACTIVE_LOGISTICS_ID) {
            return { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true };
        }
        if (id === HOP_ACCOUNT_A_ID || id === HOP_ACCOUNT_B_ID) {
            return { _id: id, account_type: 'logistics', is_active: true };
        }
        return null;
    });

    partnersService.getPartnerById.mockImplementation(async ({ id }) => {
        if (id === PARTNER_ID) {
            return {
                _id: PARTNER_ID,
                account_id: ACTIVE_CUSTOMER_ID,
                is_active: true,
                is_deleted: false,
                linked_account_id: null,
            };
        }
        const err = new Error('partner_not_found');
        throw err;
    });
}

function basePayload(overrides = {}) {
    return {
        sender: { name: 'Sender', phone: '+963900000001' },
        recipient: { name: 'Recipient', phone: '+963900000002' },
        from_city_id: FROM_CITY_ID,
        to_city_id: TO_CITY_ID,
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        area: 'Mezzeh',
        package_type_id: PACKAGE_TYPE_ID,
        package_count: 1,
        is_cod: false,
        fulfillment_type: 'network',
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    setupBaseMocks();
});

describe('createShipment — explicit-routing-required (no hidden operator default)', () => {
    it('rejects a customer + network create with neither route_chain nor partner_id', async () => {
        await expect(
            shipmentsService.createShipment(basePayload(), {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_routing_required');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer + network + request_pickup with neither route_chain nor partner_id (no operator-default fallback)', async () => {
        await expect(
            shipmentsService.createShipment(
                basePayload({ handover_method: 'request_pickup' }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_routing_required');
        // The service must NOT consult any operator account — that whole
        // pathway was deleted.
        expect(accountsService.getOperatorAccount).not.toHaveBeenCalled();
    });

    it('does NOT reach the (deleted) operator-default resolver in any create path', async () => {
        // accountsService.getOperatorAccount is the only entry point the
        // service used to hit when delegating to the network fulfillment
        // resolver. After Phase 2 it must never be called from create.
        await shipmentsService.createShipment(
            basePayload({
                handover_method: 'request_pickup',
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );
        expect(accountsService.getOperatorAccount).not.toHaveBeenCalled();
    });
});

describe('createShipment — account-backed route_chain persists hops', () => {
    it('persists route_chain.hops verbatim from the payload', async () => {
        const hops = [
            { index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'active' },
            { index: 1, account_id: HOP_ACCOUNT_B_ID, status: 'pending' },
        ];

        await shipmentsService.createShipment(
            basePayload({ route_chain: { hops } }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(1);
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain).toEqual({
            hops: [
                { index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'active' },
                { index: 1, account_id: HOP_ACCOUNT_B_ID, status: 'pending' },
            ],
        });
        expect(persisted.partner_id).toBeNull();
        // Phase 1: planned_account_id field is gone — verify it's not snuck in.
        expect(Object.prototype.hasOwnProperty.call(persisted, 'planned_account_id')).toBe(false);
    });

    it('rejects a route_chain hop whose account does not exist', async () => {
        const MISSING_ID = '507f1f77bcf86cd7994390de';
        await expect(
            shipmentsService.createShipment(
                basePayload({
                    route_chain: { hops: [{ index: 0, account_id: MISSING_ID, status: 'active' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_route_chain_hop_account_not_found');
    });

    it('rejects a route_chain hop whose account is not logistics', async () => {
        accountsService.getAccountById.mockImplementationOnce(async (id) => ({
            _id: String(id),
            account_type: 'customer',
            is_active: true,
        }));

        await expect(
            shipmentsService.createShipment(
                basePayload({
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'active' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_route_chain_hop_account_not_logistics');
    });

    it('rejects a route_chain hop whose account is inactive', async () => {
        accountsService.getAccountById.mockImplementationOnce(async (id) => ({
            _id: String(id),
            account_type: 'logistics',
            is_active: false,
        }));

        await expect(
            shipmentsService.createShipment(
                basePayload({
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'active' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_route_chain_hop_account_inactive');
    });
});

describe('createShipment — local partner persists partner_id without standing implications', () => {
    it('persists partner_id when the customer selects a local/off-platform partner alone', async () => {
        await shipmentsService.createShipment(
            basePayload({ partner_id: PARTNER_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.partner_id).toBe(PARTNER_ID);
        expect(persisted.route_chain).toEqual({ hops: [] });
        // partner_id never moves account responsibility: current_account_id
        // is left at whatever the create context computed (null in this
        // path) and is NEVER set to the partner.
        expect(persisted.current_account_id).toBeNull();
    });

    it('rejects an unknown partner_id', async () => {
        partnersService.getPartnerById.mockImplementationOnce(async () => {
            const err = new Error('partner_not_found');
            throw err;
        });

        await expect(
            shipmentsService.createShipment(
                basePayload({ partner_id: PARTNER_ID }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_routing_partner_not_found');
    });

    it('rejects an inactive partner', async () => {
        partnersService.getPartnerById.mockImplementationOnce(async () => ({
            _id: PARTNER_ID,
            account_id: ACTIVE_CUSTOMER_ID,
            is_active: false,
            is_deleted: false,
            linked_account_id: null,
        }));

        await expect(
            shipmentsService.createShipment(
                basePayload({ partner_id: PARTNER_ID }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_routing_partner_inactive');
    });
});

describe('createShipment — partner_id × route_chain coexistence rule', () => {
    it('rejects partner_id alongside a route_chain when partner has no linked_account_id', async () => {
        await expect(
            shipmentsService.createShipment(
                basePayload({
                    partner_id: PARTNER_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'active' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_partner_route_chain_conflict');
    });

    it('rejects partner_id alongside a route_chain when the linked account does not match any hop', async () => {
        partnersService.getPartnerById.mockImplementationOnce(async () => ({
            _id: PARTNER_ID,
            account_id: ACTIVE_CUSTOMER_ID,
            is_active: true,
            is_deleted: false,
            linked_account_id: '507f1f77bcf86cd7994390ee',
        }));

        await expect(
            shipmentsService.createShipment(
                basePayload({
                    partner_id: PARTNER_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'active' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_partner_route_chain_conflict');
    });

    it('accepts partner_id alongside a route_chain when partner.linked_account_id matches a hop', async () => {
        partnersService.getPartnerById.mockImplementationOnce(async () => ({
            _id: PARTNER_ID,
            account_id: ACTIVE_CUSTOMER_ID,
            is_active: true,
            is_deleted: false,
            linked_account_id: HOP_ACCOUNT_A_ID,
        }));

        await shipmentsService.createShipment(
            basePayload({
                partner_id: PARTNER_ID,
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'active' }] },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.partner_id).toBe(PARTNER_ID);
        expect(persisted.route_chain.hops).toEqual([
            { index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'active' },
        ]);
    });
});

describe('createShipment — reported_by_account_id uses active account, not any planned fallback', () => {
    it('seeds the create event with reported_by_account_id = active account id', async () => {
        await shipmentsService.createShipment(
            basePayload({ partner_id: PARTNER_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        expect(shipmentEventsRepository.createShipmentEvent).toHaveBeenCalledTimes(1);
        const event = shipmentEventsRepository.createShipmentEvent.mock.calls[0][0];
        expect(event.event_type).toBe('created');
        expect(event.reported_by_account_id).toBe(ACTIVE_CUSTOMER_ID);
    });
});

describe('createShipment — logistics creator may persist an empty route_chain', () => {
    it('logistics + network with no route_chain or partner_id is allowed (logistics handles itself)', async () => {
        await shipmentsService.createShipment(
            basePayload({ fulfillment_type: 'network', handover_method: undefined }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.origin_account_id).toBe(ACTIVE_LOGISTICS_ID);
        expect(persisted.route_chain).toEqual({ hops: [] });
        expect(persisted.partner_id).toBeNull();
    });
});

// Regression: logistics A creates a shipment whose route_chain has B as a
// pending hop. Without defaulting current_account_id to A on logistics
// create, post-pickup `transfer_to_account` resolution silently fails
// (current_account_id stays null, isCurrentControllingAccount(A) returns
// false, the cascade returns null). The fix defaults current_account_id
// to the origin logistics account on logistics-context create.
describe('createShipment — logistics creator defaults current_account_id to origin (transfer_to_account regression)', () => {
    it('persists current_account_id = origin logistics account when payload omits it (route_chain B pending)', async () => {
        partnersService.getPartnerById.mockImplementationOnce(async () => ({
            _id: PARTNER_ID,
            account_id: ACTIVE_LOGISTICS_ID,
            is_active: true,
            is_deleted: false,
            linked_account_id: HOP_ACCOUNT_B_ID,
        }));

        await shipmentsService.createShipment(
            basePayload({
                fulfillment_type: 'network',
                handover_method: undefined,
                partner_id: PARTNER_ID,
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_ACCOUNT_B_ID, status: 'pending' }],
                },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.origin_account_id).toBe(ACTIVE_LOGISTICS_ID);
        expect(persisted.current_account_id).toBe(ACTIVE_LOGISTICS_ID);
        expect(persisted.route_chain.hops).toEqual([
            { index: 0, account_id: HOP_ACCOUNT_B_ID, status: 'pending' },
        ]);
    });

    it('explicit payload current_account_id still wins over the origin default', async () => {
        await shipmentsService.createShipment(
            basePayload({
                fulfillment_type: 'network',
                handover_method: undefined,
                current_account_id: HOP_ACCOUNT_A_ID,
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.current_account_id).toBe(HOP_ACCOUNT_A_ID);
    });
});

// Regression: simulate the post-pickup state of a logistics-A-with-
// linked-partner-B shipment and assert resolveShipmentNextAction returns
// transfer_to_account for A admin. This is the resolver-side companion
// to the create-time current_account_id default above. Together they
// pin the smoke-tested flow end-to-end at the service layer.
describe('resolveShipmentNextAction — logistics A post-pickup with B pending hop', () => {
    function buildPostPickupShipment() {
        return {
            _id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
            current_status: 'in_transit',
            origin_account_id: ACTIVE_LOGISTICS_ID,
            current_account_id: ACTIVE_LOGISTICS_ID,
            // After pickup, current_holder is the driver who picked up.
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
            route_chain: {
                hops: [{ index: 0, account_id: HOP_ACCOUNT_B_ID, status: 'pending', received_at: null }],
            },
            partner_id: PARTNER_ID,
        };
    }

    it('returns transfer_to_account for A admin when B is the first pending hop', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostPickupShipment(),
            account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            user: { user_id: '507f1f77bcf86cd799439011' },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(action).toEqual({
            key: 'transfer_to_account',
            label: 'Handover Shipment',
            endpoint: '/shipments/507f1f77bcf86cd799439030/actions/transfer-to-account',
            method: 'POST',
            requires: [],
        });
    });

    it('returns transfer_to_account for A operations as well', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostPickupShipment(),
            account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            user: { user_id: '507f1f77bcf86cd799439011' },
            userRoles: [],
            activeMembership: { role: 'operations' },
        });
        expect(action?.key).toBe('transfer_to_account');
    });

    it('does NOT return report_handover (no active-unresolved hop yet)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPostPickupShipment(),
            account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            user: { user_id: '507f1f77bcf86cd799439011' },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(action?.key).not.toBe('report_handover');
    });
});

// Restored from the deleted shipments.create.service.test.js. These tests
// pin still-valid create-service contract behavior that lives at the
// service layer (not only the route validator).
describe('createShipment — origin_account_id context mismatch', () => {
    it('rejects when a customer payload supplies an origin_account_id different from the active account', async () => {
        await expect(
            shipmentsService.createShipment(
                basePayload({ origin_account_id: '507f1f77bcf86cd7994390de' }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                    // Use partner_id so the routing-required gate passes
                    // and we exercise the origin mismatch path.
                }
            )
        ).rejects.toThrow('shipment_origin_account_context_mismatch');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects when a logistics payload supplies an origin_account_id different from the active logistics account', async () => {
        await expect(
            shipmentsService.createShipment(
                basePayload({
                    fulfillment_type: 'network',
                    handover_method: undefined,
                    origin_account_id: '507f1f77bcf86cd7994390df',
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                }
            )
        ).rejects.toThrow('shipment_logistics_origin_account_mismatch');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });
});

describe('createShipment — logistics fulfillment_type contract', () => {
    it('rejects logistics create with fulfillment_type: private', async () => {
        await expect(
            shipmentsService.createShipment(
                basePayload({ fulfillment_type: 'private', handover_method: undefined }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                }
            )
        ).rejects.toThrow('shipment_logistics_fulfillment_type_must_be_network');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });
});

describe('createShipment — delivery_type required at service level', () => {
    it('rejects when delivery_type is missing (defensive against route validator bypass)', async () => {
        const payload = basePayload();
        delete payload.delivery_type;
        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_delivery_type_required');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects when delivery_type is an unsupported enum value', async () => {
        await expect(
            shipmentsService.createShipment(
                basePayload({ delivery_type: 'banana' }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_delivery_type_required');
    });
});

describe('createShipment — customer handover_method required at service level', () => {
    it('rejects a customer create when handover_method is missing (defensive)', async () => {
        const payload = basePayload({ partner_id: PARTNER_ID });
        delete payload.handover_method;
        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_handover_method_required');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer create when handover_method is an unsupported enum value', async () => {
        await expect(
            shipmentsService.createShipment(
                basePayload({ handover_method: 'teleport', partner_id: PARTNER_ID }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_handover_method_required');
    });
});

describe('createShipment — logistics handover_method normalization', () => {
    it('persists handover_method as null for a logistics creator regardless of payload', async () => {
        await shipmentsService.createShipment(
            basePayload({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.handover_method).toBeNull();
    });

    it('persists handover_method as null for logistics even if the payload sends a junk value', async () => {
        await shipmentsService.createShipment(
            basePayload({
                fulfillment_type: 'network',
                handover_method: 'banana',
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.handover_method).toBeNull();
    });
});
