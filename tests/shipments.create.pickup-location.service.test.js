// Routing Closure Slice — pickup_location_id business validation tests.
//
// Pinning rules from docs/architecture/shipment-routing-plan.md:
//   * pickup_location_id is concrete-and-optional (no default; no auto-fill).
//   * When provided, the location must exist, be active, and live in the
//     shipment's destination city.
//   * Local/off-platform partner routing (partner_id only, no route_chain
//     hops) cannot carry a pickup_location_id — the local partner is the
//     pickup party.
//   * Account-backed routing must own the location: location.account_id
//     must equal one of the non-cancelled route_chain hop accounts. Logistics
//     creators with no route_chain may use their own origin account's
//     locations.
//   * to_address never requires pickup_location_id; if provided, the same
//     existence/active/city/account checks apply.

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

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/package_types/package_types.service', () => ({
    getPackageTypeById: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.service', () => ({}));
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
    // Slice 1 / Slice 2 of the customer-create plan: customer-origin
    // create resolves `from_city_id` and the sender snapshot from the
    // active account's single usable origin location.
    findActiveByAccountId: jest.fn(),
}));

jest.mock('../src/modules/users/users.repository', () => ({}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    resolveShipmentContact: jest.fn(),
    resolveShipmentContactWithQuickFill: jest.fn(),
}));

jest.mock('../src/modules/partners/partners.service', () => ({
    getPartnerById: jest.fn(),
    assertCustomerShipmentCoverage: jest.fn().mockResolvedValue(undefined),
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
const accountsService = require('../src/modules/accounts/accounts.service');
const partnersService = require('../src/modules/partners/partners.service');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const packageTypesService = require('../src/modules/package_types/package_types.service');
const locationsRepository = require('../src/modules/locations/locations.repository');
const contactsService = require('../src/modules/contacts/contacts.service');

const ACTIVE_CUSTOMER_ID  = '507f1f77bcf86cd799439001';
const ACTIVE_LOGISTICS_ID = '507f1f77bcf86cd799439002';
const HOP_ACCOUNT_A_ID    = '507f1f77bcf86cd799439101';
const HOP_ACCOUNT_B_ID    = '507f1f77bcf86cd799439102';
const PARTNER_ID          = '507f1f77bcf86cd799439201';
const FROM_CITY_ID        = '507f1f77bcf86cd799439301';
const TO_CITY_ID          = '507f1f77bcf86cd799439302';
const OTHER_CITY_ID       = '507f1f77bcf86cd799439303';
const PACKAGE_TYPE_ID     = '507f1f77bcf86cd799439401';
const CREATED_BY_USER_ID  = '507f1f77bcf86cd799439501';
const PICKUP_LOCATION_ID  = '507f1f77bcf86cd799439601';
const LOGISTICS_DEFAULT_LOCATION_ID = '507f1f77bcf86cd799439602';

// Slice 2 of the Default Location plan: shipment-create derives or
// matches `from_city_id` against the active member's default location.
// The single logistics-context test in this file passes a populated
// membership pointing at FROM_CITY_ID so the explicit `from_city_id`
// in `basePayload` matches.
function buildLogisticsMembership() {
    return {
        _id: '507f1f77bcf86cd799439701',
        role: 'admin',
        default_location_id: {
            _id: LOGISTICS_DEFAULT_LOCATION_ID,
            account_id: ACTIVE_LOGISTICS_ID,
            is_active: true,
            destination_id: {
                _id: FROM_CITY_ID,
                type: 'city',
                is_active: true,
            },
        },
    };
}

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
    contactsService.resolveShipmentContactWithQuickFill.mockResolvedValue({ contact_id: null });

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

    locationsRepository.findById.mockResolvedValue(null);

    // Customer-create Slice 2: default origin-location resolver fixture.
    // Returns one usable active origin location whose destination is
    // `FROM_CITY_ID` so customer-context tests that pass
    // `from_city_id: FROM_CITY_ID` continue to match. Tests exercising
    // resolver failure branches override this fixture inline.
    locationsRepository.findActiveByAccountId.mockImplementation(async (account_id) => {
        if (String(account_id) === ACTIVE_CUSTOMER_ID) {
            return [{
                _id: '507f1f77bcf86cd799439701',
                account_id: ACTIVE_CUSTOMER_ID,
                is_active: true,
                destination_id: {
                    _id: FROM_CITY_ID,
                    type: 'city',
                    is_active: true,
                },
                phone_number: '+963900000099',
                contact_name: 'Origin Contact',
            }];
        }
        return [];
    });
}

function basePayload(overrides = {}) {
    return {
        sender: { name: 'Sender', phone: '+963900000001' },
        recipient: { name: 'Recipient', phone: '+963900000002' },
        from_city_id: FROM_CITY_ID,
        to_city_id: TO_CITY_ID,
        delivery_type: 'pickup_location',
        handover_method: 'drop_off',
        package_type_id: PACKAGE_TYPE_ID,
        package_count: 1,
        is_cod: false,
        fulfillment_type: 'network',
        ...overrides,
    };
}

// Customer-create Slice 2: customer accounts must NOT submit `sender`
// (the backend derives it from the origin-location resolver). The
// service-level defensive guard rejects supplied sender for customer
// accounts. Customer-context tests use this helper to drop sender from
// the base payload.
function customerPayload(overrides = {}) {
    const payload = basePayload(overrides);
    delete payload.sender;
    return payload;
}

beforeEach(() => {
    jest.clearAllMocks();
    setupBaseMocks();
});

describe('createShipment — pickup_location_id business validation', () => {
    it('rejects a nonexistent pickup_location_id', async () => {
        // Default mock: locationsRepository.findById returns null.
        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    partner_id: PARTNER_ID,
                    pickup_location_id: PICKUP_LOCATION_ID,
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_not_found');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects an inactive pickup location', async () => {
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: HOP_ACCOUNT_A_ID,
            destination_id: TO_CITY_ID,
            is_active: false,
        });

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    pickup_location_id: PICKUP_LOCATION_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_inactive');
    });

    it('rejects a pickup location whose destination does not match to_city_id', async () => {
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: HOP_ACCOUNT_A_ID,
            destination_id: OTHER_CITY_ID,
            is_active: true,
        });

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    pickup_location_id: PICKUP_LOCATION_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_city_mismatch');
    });

    it('rejects a local/off-platform partner_id alongside a pickup_location_id', async () => {
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: HOP_ACCOUNT_A_ID,
            destination_id: TO_CITY_ID,
            is_active: true,
        });

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    partner_id: PARTNER_ID,
                    pickup_location_id: PICKUP_LOCATION_ID,
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_local_partner_forbidden');
    });

    it('rejects a pickup location that does not belong to any non-cancelled route_chain hop account', async () => {
        // Location belongs to a different account than any route_chain hop.
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: HOP_ACCOUNT_B_ID,
            destination_id: TO_CITY_ID,
            is_active: true,
        });

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    pickup_location_id: PICKUP_LOCATION_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_account_mismatch');
    });

    it('accepts an account-backed route_chain + pickup_location_id whose location belongs to a route_chain hop account', async () => {
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: HOP_ACCOUNT_A_ID,
            destination_id: TO_CITY_ID,
            is_active: true,
        });

        await shipmentsService.createShipment(
            customerPayload({
                pickup_location_id: PICKUP_LOCATION_ID,
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(1);
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.pickup_location_id).toBe(PICKUP_LOCATION_ID);
        expect(persisted.route_chain.hops).toHaveLength(1);
    });

    it('accepts a logistics-creator pickup_location_id when the location belongs to the origin account', async () => {
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: ACTIVE_LOGISTICS_ID,
            destination_id: TO_CITY_ID,
            is_active: true,
        });

        await shipmentsService.createShipment(
            basePayload({
                pickup_location_id: PICKUP_LOCATION_ID,
                handover_method: undefined,
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                membership: buildLogisticsMembership(),
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.pickup_location_id).toBe(PICKUP_LOCATION_ID);
    });

    it('rejects partner_id + all-cancelled route_chain + pickup_location_id with local_partner_forbidden, not coexistence-conflict', async () => {
        // Cancelled hops grant no routing eligibility, so partner_id +
        // all-cancelled hops + a supplied pickup_location_id is
        // local/off-platform partner pickup routing. The carve-out must
        // surface shipment_pickup_location_local_partner_forbidden BEFORE
        // the generic shipment_partner_route_chain_conflict check fires.
        partnersService.getPartnerById.mockImplementationOnce(async () => ({
            _id: PARTNER_ID,
            account_id: ACTIVE_CUSTOMER_ID,
            is_active: true,
            is_deleted: false,
            linked_account_id: null,
        }));

        // No locationsRepository.findById queue: the carve-out short-
        // circuits inside validateCreateRouting before
        // validateCreatePickupLocation runs. Queuing a mockResolvedValueOnce
        // here would leak into subsequent tests via Jest's per-call queue.

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    partner_id: PARTNER_ID,
                    pickup_location_id: PICKUP_LOCATION_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'cancelled' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_local_partner_forbidden');
    });

    it('rejects a customer-origin pickup_location_id when route_chain hops are all cancelled (no logistics-self-handling fallback for customers)', async () => {
        // Customer context, every hop cancelled → no non-cancelled hops AND
        // no partner_id. The location happens to be owned by the customer
        // origin, but customers never operate as the logistics handler, so
        // the origin-account fallback must NOT apply.
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: ACTIVE_CUSTOMER_ID,
            destination_id: TO_CITY_ID,
            is_active: true,
        });

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    pickup_location_id: PICKUP_LOCATION_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'cancelled' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_account_mismatch');
    });

    it('rejects a pickup location with a missing destination_id', async () => {
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: HOP_ACCOUNT_A_ID,
            destination_id: null,
            is_active: true,
        });

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    pickup_location_id: PICKUP_LOCATION_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_city_mismatch');
    });

    it('skips a cancelled hop when matching the location account_id (cancelled hops never grant routing)', async () => {
        // Only hop is cancelled → no permitted hop accounts. Even though
        // the location belongs to the cancelled hop account, the create
        // must reject because a cancelled hop never grants routing.
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: HOP_ACCOUNT_A_ID,
            destination_id: TO_CITY_ID,
            is_active: true,
        });

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    pickup_location_id: PICKUP_LOCATION_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'cancelled' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_account_mismatch');
    });
});

describe('createShipment — pickup_location_id absence and delivery_type interactions', () => {
    it('to_address: accepts a missing pickup_location_id (still optional)', async () => {
        await shipmentsService.createShipment(
            customerPayload({ delivery_type: 'to_address', area: 'Mezzeh', partner_id: PARTNER_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.pickup_location_id).toBeNull();
    });

    it('pickup_location: accepts a missing pickup_location_id when only a local partner is selected', async () => {
        // Local partner is the pickup party — no concrete location needed.
        await shipmentsService.createShipment(
            customerPayload({ partner_id: PARTNER_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.pickup_location_id).toBeNull();
        expect(persisted.partner_id).toBe(PARTNER_ID);
    });

    it('to_address: validates a provided pickup_location_id even though it is not required', async () => {
        // Bad location → service must still reject because the field was
        // explicitly supplied. No "to_address skips validation" loophole.
        locationsRepository.findById.mockResolvedValueOnce({
            _id: PICKUP_LOCATION_ID,
            account_id: HOP_ACCOUNT_A_ID,
            destination_id: OTHER_CITY_ID,
            is_active: true,
        });

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    delivery_type: 'to_address',
                    area: 'Mezzeh',
                    pickup_location_id: PICKUP_LOCATION_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_pickup_location_city_mismatch');
    });
});
