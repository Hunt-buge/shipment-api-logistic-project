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
    assertCustomerShipmentCoverage: jest.fn(),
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
const locationsRepository = require('../src/modules/locations/locations.repository');

const ACTIVE_CUSTOMER_ID  = '507f1f77bcf86cd799439001';
const ACTIVE_LOGISTICS_ID = '507f1f77bcf86cd799439002';
const HOP_ACCOUNT_A_ID    = '507f1f77bcf86cd799439101';
const HOP_ACCOUNT_B_ID    = '507f1f77bcf86cd799439102';
const PARTNER_ID          = '507f1f77bcf86cd799439201';
const FROM_CITY_ID        = '507f1f77bcf86cd799439301';
const TO_CITY_ID          = '507f1f77bcf86cd799439302';
const PACKAGE_TYPE_ID     = '507f1f77bcf86cd799439401';
const CREATED_BY_USER_ID  = '507f1f77bcf86cd799439501';
const LOGISTICS_LOCATION_ID = '507f1f77bcf86cd799439601';

// Slice 2 of the Default Location plan: shipment-create derives or
// matches `from_city_id` against the active member's default location.
// Logistics-origin tests now pass a populated membership pointing at a
// location whose `destination_id` equals `FROM_CITY_ID` so the existing
// logistics flows continue to match the explicit `from_city_id` carried
// by `basePayload`. Tests that exercise mismatch / missing default /
// invalid default override this fixture inline.
function buildLogisticsMembership(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd799439701',
        role: 'admin',
        default_location_id: {
            _id: LOGISTICS_LOCATION_ID,
            account_id: ACTIVE_LOGISTICS_ID,
            is_active: true,
            destination_id: {
                _id: FROM_CITY_ID,
                type: 'city',
                is_active: true,
            },
            ...((overrides.default_location_id_overrides) || {}),
        },
        ...overrides,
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

    partnersService.assertCustomerShipmentCoverage.mockResolvedValue(undefined);

    // Slice 2 of the customer-create plan: customer-origin shipment
    // create resolves the active origin location for `from_city_id` +
    // sender snapshot derivation. The default fixture returns one
    // usable active location whose destination is `FROM_CITY_ID`, so
    // existing customer-context tests that pass `from_city_id:
    // FROM_CITY_ID` continue to match. Tests that exercise the
    // resolver's failure branches override this fixture inline.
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

// Slice 2 of the customer-create plan: customer-origin create no longer
// accepts a client-supplied `sender` — the backend derives sender from
// the active account origin location resolver. The defensive
// service-level guard inside `createShipment` rejects supplied sender
// for customer accounts. This helper drops `sender` from the base
// payload so customer-context tests exercise the post-Slice 2 contract.
function customerPayload(overrides = {}) {
    const payload = basePayload(overrides);
    delete payload.sender;
    return payload;
}

beforeEach(() => {
    jest.clearAllMocks();
    setupBaseMocks();
});

describe('createShipment — explicit-routing-required (no hidden operator default)', () => {
    it('rejects a customer + network create with neither route_chain nor partner_id', async () => {
        await expect(
            shipmentsService.createShipment(customerPayload(), {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_routing_required');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer + network + drop_off with neither route_chain nor partner_id (no operator-default fallback)', async () => {
        await expect(
            shipmentsService.createShipment(
                customerPayload({ handover_method: 'drop_off' }),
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
            customerPayload({
                handover_method: 'drop_off',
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
            customerPayload({ route_chain: { hops } }),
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
                customerPayload({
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
                customerPayload({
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
                customerPayload({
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

// Customer create now derives `current_account_id` from the active
// customer account so post-pickup admin/ops actions surface for the
// origin (mirrors the logistics-origin pattern). The portal must
// continue to omit `current_account_id` from the wire payload — these
// tests pin the backend derivation, not a portal behavior change.
describe('createShipment — customer current_account_id derivation', () => {
    it('persists current_account_id as the customer origin for a private customer create', async () => {
        const payload = customerPayload({ fulfillment_type: 'private' });
        delete payload.handover_method;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.fulfillment_type).toBe('private');
        expect(persisted.origin_account_id).toBe(ACTIVE_CUSTOMER_ID);
        expect(persisted.current_account_id).toBe(ACTIVE_CUSTOMER_ID);
    });

    it('persists current_account_id as the customer origin for a customer + linked/account-backed network create', async () => {
        const payload = customerPayload({
            route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
        });

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.fulfillment_type).toBe('network');
        expect(persisted.origin_account_id).toBe(ACTIVE_CUSTOMER_ID);
        expect(persisted.current_account_id).toBe(ACTIVE_CUSTOMER_ID);
        // Defensive: the linked-account hop must NOT be substituted for
        // current_account_id at create time. The hop becomes the
        // controller only after a reported transfer.
        expect(persisted.current_account_id).not.toBe(HOP_ACCOUNT_A_ID);
    });

    it('persists current_account_id as the customer origin for a customer + local/off-platform partner network create', async () => {
        const payload = customerPayload({ partner_id: PARTNER_ID });

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.fulfillment_type).toBe('network');
        expect(persisted.partner_id).toBe(PARTNER_ID);
        expect(persisted.origin_account_id).toBe(ACTIVE_CUSTOMER_ID);
        expect(persisted.current_account_id).toBe(ACTIVE_CUSTOMER_ID);
        // partner_id grants no Shanoo standing — it must NOT be
        // substituted for current_account_id.
        expect(persisted.current_account_id).not.toBe(PARTNER_ID);
    });
});

// Slice 6 P1 fix — customer create must reject any caller-supplied
// `current_account_id`. The portal already omits the field (it is a
// lifecycle projection field per the customer-create plan), but the
// service is the defensive boundary for direct service / API callers.
// Allowing override would let a caller poison lifecycle control and
// break post-pickup admin/ops actions. Mirrors the
// `shipment_sender_forbidden_for_account_origin` guard shape:
// presence-only (including `null`).
describe('createShipment — customer current_account_id is forbidden on the wire (rejects any caller-supplied value)', () => {
    it('rejects a customer PRIVATE create that supplies a mismatched current_account_id (does not persist)', async () => {
        const payload = customerPayload({
            fulfillment_type: 'private',
            current_account_id: HOP_ACCOUNT_A_ID,
        });
        delete payload.handover_method;

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_current_account_id_forbidden_for_account_origin');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer LINKED/account-backed network create that supplies a mismatched current_account_id (does not persist)', async () => {
        const payload = customerPayload({
            current_account_id: HOP_ACCOUNT_B_ID,
            route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
        });

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_current_account_id_forbidden_for_account_origin');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer LOCAL/off-platform partner network create that supplies a mismatched current_account_id (does not persist)', async () => {
        const payload = customerPayload({
            partner_id: PARTNER_ID,
            current_account_id: HOP_ACCOUNT_A_ID,
        });

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_current_account_id_forbidden_for_account_origin');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer create that supplies `current_account_id: null` — presence is the spoof shape, not just a mismatched value', async () => {
        const payload = customerPayload({ fulfillment_type: 'private' });
        delete payload.handover_method;
        payload.current_account_id = null;

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_current_account_id_forbidden_for_account_origin');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects even an exact-match supplied `current_account_id` (the field must NOT appear on the wire at all for customer creates)', async () => {
        const payload = customerPayload({
            fulfillment_type: 'private',
            current_account_id: ACTIVE_CUSTOMER_ID,
        });
        delete payload.handover_method;

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_current_account_id_forbidden_for_account_origin');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('omitted current_account_id still derives the customer origin (private)', async () => {
        const payload = customerPayload({ fulfillment_type: 'private' });
        delete payload.handover_method;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.current_account_id).toBe(ACTIVE_CUSTOMER_ID);
    });

    it('omitted current_account_id still derives the customer origin (linked/account-backed network)', async () => {
        const payload = customerPayload({
            route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
        });

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.current_account_id).toBe(ACTIVE_CUSTOMER_ID);
    });

    it('omitted current_account_id still derives the customer origin (local/off-platform partner network)', async () => {
        const payload = customerPayload({ partner_id: PARTNER_ID });

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.current_account_id).toBe(ACTIVE_CUSTOMER_ID);
    });
});

describe('createShipment — local partner persists partner_id without standing implications', () => {
    it('persists partner_id when the customer selects a local/off-platform partner alone', async () => {
        await shipmentsService.createShipment(
            customerPayload({ partner_id: PARTNER_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.partner_id).toBe(PARTNER_ID);
        expect(persisted.route_chain).toEqual({ hops: [] });
        // partner_id never moves account responsibility. The customer
        // create context now derives `current_account_id` to the
        // customer origin so post-pickup admin/ops actions surface; the
        // partner is NEVER substituted for it.
        expect(persisted.current_account_id).toBe(ACTIVE_CUSTOMER_ID);
        expect(persisted.current_account_id).not.toBe(PARTNER_ID);
    });

    it('rejects an unknown partner_id', async () => {
        partnersService.getPartnerById.mockImplementationOnce(async () => {
            const err = new Error('partner_not_found');
            throw err;
        });

        await expect(
            shipmentsService.createShipment(
                customerPayload({ partner_id: PARTNER_ID }),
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
                customerPayload({ partner_id: PARTNER_ID }),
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
                customerPayload({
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
                customerPayload({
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

    it('rejects partner_id alongside a route_chain even when partner.linked_account_id matches a hop (dual-mode write rejected)', async () => {
        partnersService.getPartnerById.mockImplementationOnce(async () => ({
            _id: PARTNER_ID,
            account_id: ACTIVE_CUSTOMER_ID,
            is_active: true,
            is_deleted: false,
            linked_account_id: HOP_ACCOUNT_A_ID,
        }));

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    partner_id: PARTNER_ID,
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'active' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_partner_route_chain_conflict');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('linked/on-platform create persists route_chain.hops[0] and partner_id: null (single-mode write)', async () => {
        await shipmentsService.createShipment(
            customerPayload({
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain.hops).toEqual([
            { index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' },
        ]);
        expect(persisted.partner_id ?? null).toBeNull();
    });

    it('off-platform create persists partner_id and an empty route_chain (single-mode write)', async () => {
        await shipmentsService.createShipment(
            customerPayload({ partner_id: PARTNER_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.partner_id).toBe(PARTNER_ID);
        expect(persisted.route_chain.hops).toEqual([]);
    });
});

describe('createShipment — reported_by_account_id uses active account, not any planned fallback', () => {
    it('seeds the create event with reported_by_account_id = active account id', async () => {
        await shipmentsService.createShipment(
            customerPayload({ partner_id: PARTNER_ID }),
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
                membership: buildLogisticsMembership(),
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
        await shipmentsService.createShipment(
            basePayload({
                fulfillment_type: 'network',
                handover_method: undefined,
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_ACCOUNT_B_ID, status: 'pending' }],
                },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                membership: buildLogisticsMembership(),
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
                membership: buildLogisticsMembership(),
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
            label: 'Report Handover',
            endpoint: '/shipments/507f1f77bcf86cd799439030/actions/transfer-to-account',
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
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
                customerPayload({ origin_account_id: '507f1f77bcf86cd7994390de' }),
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
        const payload = customerPayload();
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
                customerPayload({ delivery_type: 'banana' }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_delivery_type_required');
    });
});

describe('createShipment — customer network handover_method required at service level', () => {
    it('rejects a customer network create when handover_method is missing (defensive)', async () => {
        const payload = customerPayload({ partner_id: PARTNER_ID });
        delete payload.handover_method;
        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_handover_method_required');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer network create when handover_method is an unsupported enum value', async () => {
        await expect(
            shipmentsService.createShipment(
                customerPayload({ handover_method: 'teleport', partner_id: PARTNER_ID }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_handover_method_required');
    });

    it('persists handover_method as null for customer private fulfillment when omitted', async () => {
        const payload = customerPayload({ fulfillment_type: 'private' });
        delete payload.handover_method;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.fulfillment_type).toBe('private');
        expect(persisted.handover_method).toBeNull();
    });

    it('normalizes customer private handover_method to null if a direct caller supplies one', async () => {
        await shipmentsService.createShipment(
            customerPayload({ fulfillment_type: 'private', handover_method: 'drop_off' }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.fulfillment_type).toBe('private');
        expect(persisted.handover_method).toBeNull();
    });
});

// Customer sender-forbidden guard runs for EVERY customer create —
// private and network — and rejects before origin-location resolution
// runs. The fix moved the guard out of the customer-network-only
// handover block so a private direct service caller can no longer
// sneak `sender` past the validator.
describe('createShipment — customer sender-forbidden guard runs for every customer create', () => {
    it('rejects a customer PRIVATE create with a supplied sender BEFORE the origin-location resolver runs', async () => {
        const payload = customerPayload({ fulfillment_type: 'private' });
        delete payload.handover_method;
        // Sneak a `sender` onto the payload — must be rejected.
        payload.sender = { name: 'Spoof', phone: '+963900000099' };

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_sender_forbidden_for_account_origin');

        // Hard contract: the guard must short-circuit before the
        // origin-location resolver even looks up the active customer
        // location, and before any persistence runs. Otherwise a
        // missing/ambiguous origin location would mask the sender error.
        expect(locationsRepository.findActiveByAccountId).not.toHaveBeenCalled();
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer PRIVATE create where `sender` is explicitly null (presence, not truthiness)', async () => {
        const payload = customerPayload({ fulfillment_type: 'private' });
        delete payload.handover_method;
        // `sender: null` is presence — same spoof shape, must be rejected.
        payload.sender = null;

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_sender_forbidden_for_account_origin');

        expect(locationsRepository.findActiveByAccountId).not.toHaveBeenCalled();
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer NETWORK create with a supplied sender (existing contract, still enforced)', async () => {
        const payload = customerPayload({
            fulfillment_type: 'network',
            handover_method: 'drop_off',
            partner_id: PARTNER_ID,
        });
        payload.sender = { name: 'Spoof', phone: '+963900000099' };

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            })
        ).rejects.toThrow('shipment_sender_forbidden_for_account_origin');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('does NOT reject a logistics create that submits sender (sender remains required for logistics)', async () => {
        await shipmentsService.createShipment(
            basePayload({
                fulfillment_type: 'network',
                handover_method: undefined,
                partner_id: PARTNER_ID,
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                membership: buildLogisticsMembership(),
            }
        );
        // Logistics path must persist normally — the customer guard
        // must not bleed across account types.
        expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(1);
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
                membership: buildLogisticsMembership(),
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
                membership: buildLogisticsMembership(),
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.handover_method).toBeNull();
    });
});

// Slice 2 of the Default Location plan: shipment-create derives or
// matches `from_city_id` against the active member's default location.
// These tests pin the new behavior at the service layer; the service
// throws location-named errors that the controller maps to wire keys.
describe('createShipment — Slice 2 default-location derive/match', () => {
    it('derives from_city_id from activeMembership.default_location_id.destination_id when the payload omits it (logistics)', async () => {
        const payload = basePayload({
            fulfillment_type: 'network',
            handover_method: undefined,
        });
        delete payload.from_city_id;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            membership: buildLogisticsMembership(),
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
        expect(persisted.origin_account_id).toBe(ACTIVE_LOGISTICS_ID);
    });

    it('accepts an explicit from_city_id that matches the active member default location destination', async () => {
        await shipmentsService.createShipment(
            basePayload({
                fulfillment_type: 'network',
                handover_method: undefined,
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                membership: buildLogisticsMembership(),
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
    });

    it('rejects an explicit from_city_id that does not match the active member default location destination', async () => {
        const OTHER_CITY = '507f1f77bcf86cd7994399f1';
        await expect(
            shipmentsService.createShipment(
                basePayload({
                    fulfillment_type: 'network',
                    handover_method: undefined,
                    from_city_id: OTHER_CITY,
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                    membership: buildLogisticsMembership(),
                }
            )
        ).rejects.toThrow('shipment_from_city_id_member_default_location_mismatch');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects when active membership has no default_location_id (logistics path requires authority)', async () => {
        const payload = basePayload({
            fulfillment_type: 'network',
            handover_method: undefined,
        });
        delete payload.from_city_id;

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                membership: { _id: '507f1f77bcf86cd799439701', role: 'admin', default_location_id: null },
            })
        ).rejects.toThrow('member_default_location_required');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects when activeMembership is missing entirely on a logistics-origin create', async () => {
        const payload = basePayload({
            fulfillment_type: 'network',
            handover_method: undefined,
        });
        delete payload.from_city_id;

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            })
        ).rejects.toThrow('member_default_location_required');
    });

    it('rejects when the default location is inactive', async () => {
        const member = buildLogisticsMembership();
        member.default_location_id.is_active = false;

        await expect(
            shipmentsService.createShipment(
                basePayload({
                    fulfillment_type: 'network',
                    handover_method: undefined,
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                    membership: member,
                }
            )
        ).rejects.toThrow('member_default_location_invalid_or_inactive');
    });

    it('rejects when the default location belongs to a different account', async () => {
        const member = buildLogisticsMembership();
        member.default_location_id.account_id = '507f1f77bcf86cd7994399c1';

        await expect(
            shipmentsService.createShipment(
                basePayload({
                    fulfillment_type: 'network',
                    handover_method: undefined,
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                    membership: member,
                }
            )
        ).rejects.toThrow('member_default_location_account_mismatch');
    });

    it('rejects when the default location has no destination', async () => {
        const member = buildLogisticsMembership();
        member.default_location_id.destination_id = null;

        await expect(
            shipmentsService.createShipment(
                basePayload({
                    fulfillment_type: 'network',
                    handover_method: undefined,
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                    membership: member,
                }
            )
        ).rejects.toThrow('member_default_location_destination_invalid');
    });

    it('rejects when the default location destination is inactive', async () => {
        const member = buildLogisticsMembership();
        member.default_location_id.destination_id.is_active = false;

        await expect(
            shipmentsService.createShipment(
                basePayload({
                    fulfillment_type: 'network',
                    handover_method: undefined,
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                    membership: member,
                }
            )
        ).rejects.toThrow('member_default_location_destination_invalid');
    });

    it('rejects when the default location destination is not city-type', async () => {
        const member = buildLogisticsMembership();
        member.default_location_id.destination_id.type = 'governorate';

        await expect(
            shipmentsService.createShipment(
                basePayload({
                    fulfillment_type: 'network',
                    handover_method: undefined,
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                    membership: member,
                }
            )
        ).rejects.toThrow('member_default_location_destination_invalid');
    });

    it('falls back to repository lookup when membership.default_location_id is a raw id (not populated)', async () => {
        // Direct service callers may pass an unpopulated membership.
        // The service must still resolve the location and destination
        // through their existing repositories rather than refuse the
        // request.
        const RAW_LOCATION_ID = '507f1f77bcf86cd7994396a1';
        locationsRepository.findById.mockResolvedValueOnce({
            _id: RAW_LOCATION_ID,
            account_id: ACTIVE_LOGISTICS_ID,
            is_active: true,
            destination_id: FROM_CITY_ID,
        });
        // destinationsRepository.findById has the default mock returning
        // an active city for any id; that satisfies the destination-side
        // resolution.

        const payload = basePayload({
            fulfillment_type: 'network',
            handover_method: undefined,
        });
        delete payload.from_city_id;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            membership: { _id: '507f1f77bcf86cd799439701', role: 'admin', default_location_id: RAW_LOCATION_ID },
        });

        expect(locationsRepository.findById).toHaveBeenCalledWith(RAW_LOCATION_ID);
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
    });

    it('falls back to repository lookup when membership.default_location_id is a Mongoose ObjectId (not populated)', async () => {
        // Mongoose ObjectIds are objects that may expose `_id`-shaped
        // surface; the resolver must still classify them as raw ids and
        // load the location through the repository rather than treat
        // the ObjectId itself as a populated document.
        const RAW_LOCATION_ID = '507f1f77bcf86cd7994396a2';
        const objectIdValue = new mongoose.Types.ObjectId(RAW_LOCATION_ID);
        locationsRepository.findById.mockResolvedValueOnce({
            _id: RAW_LOCATION_ID,
            account_id: ACTIVE_LOGISTICS_ID,
            is_active: true,
            destination_id: FROM_CITY_ID,
        });

        const payload = basePayload({
            fulfillment_type: 'network',
            handover_method: undefined,
        });
        delete payload.from_city_id;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            membership: {
                _id: '507f1f77bcf86cd799439701',
                role: 'admin',
                default_location_id: objectIdValue,
            },
        });

        expect(locationsRepository.findById).toHaveBeenCalledWith(RAW_LOCATION_ID);
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
    });

    it('falls back to destinations repository when populated location.destination_id is a Mongoose ObjectId', async () => {
        // The location is a populated document but its `destination_id`
        // is an unpopulated ObjectId. The resolver must identify the
        // ObjectId, load the destination through the repository, and
        // validate it against the city / active rules.
        const member = buildLogisticsMembership();
        const destinationObjectId = new mongoose.Types.ObjectId(FROM_CITY_ID);
        member.default_location_id.destination_id = destinationObjectId;

        // Default destinationsRepository mock returns an active city for
        // any id — capture the call to confirm the fallback fired.
        const findByIdSpy = destinationsRepository.findById;
        findByIdSpy.mockClear();

        const payload = basePayload({
            fulfillment_type: 'network',
            handover_method: undefined,
        });
        delete payload.from_city_id;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
            membership: member,
        });

        // destinationsRepository.findById is also used by validateCity
        // for from/to city checks downstream, so we only assert it was
        // called WITH the membership-default destination id at least
        // once.
        const calledWithDestinationId = findByIdSpy.mock.calls.some(
            (args) => String(args[0]) === FROM_CITY_ID
        );
        expect(calledWithDestinationId).toBe(true);

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
    });

    it('rejects logistics create with from_city_id: "" without attempting derivation', async () => {
        // Empty string is an invalid id, not an omission. The service
        // must throw `from_city_id_invalid` BEFORE the membership
        // default-location resolver runs, so the resolver mocks must
        // never fire.
        locationsRepository.findById.mockClear();
        destinationsRepository.findById.mockClear();

        await expect(
            shipmentsService.createShipment(
                basePayload({
                    fulfillment_type: 'network',
                    handover_method: undefined,
                    from_city_id: '',
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                    membership: buildLogisticsMembership(),
                }
            )
        ).rejects.toThrow('from_city_id_invalid');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
        expect(locationsRepository.findById).not.toHaveBeenCalled();
    });
});

// Customer-create plan Slice 2: customer-origin path is exempt from the
// membership default-location rule (customer memberships don't carry
// `default_location_id`). Pre-Slice 2 the customer was required to
// supply `from_city_id` directly; from Slice 2 the backend derives it
// from the active account's single usable origin location resolver.
// Empty-string `from_city_id` remains invalid regardless of origin path.
describe('createShipment — customer-origin exemption from member default location', () => {
    it('succeeds for a customer-origin create that omits from_city_id by deriving via the origin-location resolver', async () => {
        const payload = customerPayload({ partner_id: PARTNER_ID });
        delete payload.from_city_id;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', name: 'Acme Co' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
        expect(persisted.origin_account_id).toBe(ACTIVE_CUSTOMER_ID);
        // Sender snapshot derived from the origin location resolver.
        expect(persisted.sender.name).toBe('Origin Contact');
        expect(persisted.sender.phone).toBe('+963900000099');
        expect(persisted.sender.company_name).toBe('Acme Co');
    });

    it('rejects a customer-origin create with from_city_id: "" as invalid (not as required)', async () => {
        // Empty string is invalid, not omitted. The service throws
        // `from_city_id_invalid` (which maps to the same validator
        // wire key) regardless of origin path, so it surfaces the
        // same shape error a direct caller would get if it had gone
        // through the route validator.
        await expect(
            shipmentsService.createShipment(
                customerPayload({ partner_id: PARTNER_ID, from_city_id: '' }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('from_city_id_invalid');
    });

    it('does NOT consult member default-location validation on a customer-origin create', async () => {
        // Customer-origin path is exempt from the membership-default
        // rule by design, so `member_default_location_*` errors must
        // never surface here. The customer supplies from_city_id
        // explicitly and proceeds.
        await shipmentsService.createShipment(
            customerPayload({ partner_id: PARTNER_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                // No membership passed; if the customer path tried to
                // consume it, this would throw member_default_location_required.
            }
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
        expect(persisted.origin_account_id).toBe(ACTIVE_CUSTOMER_ID);
    });
});

// Customer-create plan Slice 2: backend customer-create contract.
//   * customer create may omit `sender` AND `from_city_id`; the backend
//     derives both from the active account origin location resolver.
//   * a customer-supplied matching `from_city_id` is accepted (direct
//     API back-compat); a mismatch is rejected.
//   * a customer-supplied `sender` is rejected defensively at the service
//     layer too — not just at the validator.
//   * customer + network still requires explicit routing.
describe('createShipment — Slice 2 customer-create contract', () => {
    it('persists backend-derived sender and from_city_id when customer omits both', async () => {
        const payload = customerPayload({ partner_id: PARTNER_ID });
        delete payload.from_city_id;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', name: 'Acme Co' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
        expect(persisted.sender).toEqual(expect.objectContaining({
            name: 'Origin Contact',
            phone: '+963900000099',
            company_name: 'Acme Co',
        }));
        // Customer accounts derive sender; no contact_id / external_id
        // is carried because client-side sender is forbidden.
        expect(persisted.sender.contact_id).toBeNull();
        expect(persisted.sender.external_id).toBeNull();
    });

    it('falls back to account.name for sender.name when origin location has no contact_name', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValueOnce([{
            _id: '507f1f77bcf86cd799439701',
            account_id: ACTIVE_CUSTOMER_ID,
            is_active: true,
            destination_id: { _id: FROM_CITY_ID, type: 'city', is_active: true },
            phone_number: '+963900000099',
            contact_name: '',
        }]);

        const payload = customerPayload({ partner_id: PARTNER_ID });
        delete payload.from_city_id;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', name: 'Acme Co' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.name).toBe('Acme Co');
    });

    it('accepts a customer-supplied from_city_id when it matches the derived origin city', async () => {
        const payload = customerPayload({ partner_id: PARTNER_ID, from_city_id: FROM_CITY_ID });

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', name: 'Acme Co' },
        });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
    });

    it('rejects a customer-supplied from_city_id that mismatches the derived origin city with shipment_from_city_id_origin_location_mismatch', async () => {
        const OTHER_CITY = '507f1f77bcf86cd799439999';

        await expect(
            shipmentsService.createShipment(
                customerPayload({ partner_id: PARTNER_ID, from_city_id: OTHER_CITY }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', name: 'Acme Co' },
                }
            )
        ).rejects.toThrow('shipment_from_city_id_origin_location_mismatch');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects a customer-supplied sender at the service layer with shipment_sender_forbidden_for_account_origin', async () => {
        const payload = basePayload({ partner_id: PARTNER_ID });
        // basePayload includes `sender`; customerPayload would strip it.
        // We use basePayload here intentionally so the service-level
        // defensive guard fires — proving the service rejects supplied
        // sender even when a direct caller bypasses the route validator.

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', name: 'Acme Co' },
            })
        ).rejects.toThrow('shipment_sender_forbidden_for_account_origin');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
        // Resolver must not be consulted when the service rejects the
        // supplied sender — the guard fires before context resolution.
        expect(locationsRepository.findActiveByAccountId).not.toHaveBeenCalled();
    });

    it('rejects a customer payload with `sender: null` at the service layer (review fix P2)', async () => {
        // The Slice 2 service guard checks property presence, not value
        // truthiness — `sender: null` carries the same spoof intent as a
        // sender object and must be rejected. "Key absent" is the only
        // acceptable customer shape.
        const payload = customerPayload({ partner_id: PARTNER_ID });
        payload.sender = null;
        expect(Object.prototype.hasOwnProperty.call(payload, 'sender')).toBe(true);

        await expect(
            shipmentsService.createShipment(payload, {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', name: 'Acme Co' },
            })
        ).rejects.toThrow('shipment_sender_forbidden_for_account_origin');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
        expect(locationsRepository.findActiveByAccountId).not.toHaveBeenCalled();
    });

    it('still throws shipment_routing_required for customer + network with neither route_chain nor partner_id', async () => {
        await expect(
            shipmentsService.createShipment(
                customerPayload({ fulfillment_type: 'network', handover_method: 'drop_off' }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', name: 'Acme Co' },
                }
            )
        ).rejects.toThrow('shipment_routing_required');
    });

    it('propagates resolver failures to the caller (e.g. shipment_origin_location_required)', async () => {
        locationsRepository.findActiveByAccountId.mockResolvedValueOnce([]);

        await expect(
            shipmentsService.createShipment(
                customerPayload({ partner_id: PARTNER_ID }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', name: 'Acme Co' },
                }
            )
        ).rejects.toThrow('shipment_origin_location_required');
    });

    it('does NOT consult the customer-origin resolver on a logistics create (logistics behavior unchanged)', async () => {
        await shipmentsService.createShipment(
            basePayload({ origin_account_id: ACTIVE_LOGISTICS_ID, route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] } }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics' },
                membership: buildLogisticsMembership(),
            }
        );

        expect(locationsRepository.findActiveByAccountId).not.toHaveBeenCalled();

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.from_city_id).toBe(FROM_CITY_ID);
        // Logistics creates persist the client-supplied sender unchanged.
        expect(persisted.sender.name).toBe('Sender');
        expect(persisted.sender.phone).toBe('+963900000001');
    });
});

describe('createShipment — customer-origin coverage protection (write-time)', () => {
    it('passes through when a linked/on-platform route_chain hop has valid pair coverage', async () => {
        partnersService.assertCustomerShipmentCoverage.mockResolvedValue(undefined);

        await shipmentsService.createShipment(
            customerPayload({
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        expect(partnersService.assertCustomerShipmentCoverage).toHaveBeenCalledWith(
            expect.objectContaining({
                linked_account_ids: expect.arrayContaining([HOP_ACCOUNT_A_ID]),
                from_city_id: FROM_CITY_ID,
                to_city_id: TO_CITY_ID,
            })
        );
        expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(1);
    });

    it('rejects customer + linked/on-platform route_chain hop when origin coverage is missing/inactive (shipment_coverage_ship_from_not_allowed)', async () => {
        partnersService.assertCustomerShipmentCoverage.mockRejectedValue(
            new Error('shipment_coverage_ship_from_not_allowed')
        );

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_coverage_ship_from_not_allowed');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects customer + linked/on-platform route_chain hop when destination coverage is missing/inactive (shipment_coverage_deliver_to_not_allowed)', async () => {
        partnersService.assertCustomerShipmentCoverage.mockRejectedValue(
            new Error('shipment_coverage_deliver_to_not_allowed')
        );

        await expect(
            shipmentsService.createShipment(
                customerPayload({
                    route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
                }),
                {
                    created_by: CREATED_BY_USER_ID,
                    account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
                }
            )
        ).rejects.toThrow('shipment_coverage_deliver_to_not_allowed');
        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('skips coverage validation for unlinked/off-platform partners (no linked_account_id, no hops)', async () => {
        partnersService.assertCustomerShipmentCoverage.mockResolvedValue(undefined);
        // Default partner fixture has linked_account_id: null and no hops are supplied.
        await shipmentsService.createShipment(
            customerPayload({ partner_id: PARTNER_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        expect(partnersService.assertCustomerShipmentCoverage).not.toHaveBeenCalled();
        expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(1);
    });

    it('does NOT gate logistics-origin create on customer-origin coverage', async () => {
        partnersService.assertCustomerShipmentCoverage.mockResolvedValue(undefined);

        await shipmentsService.createShipment(
            basePayload({
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        );

        expect(partnersService.assertCustomerShipmentCoverage).not.toHaveBeenCalled();
    });

    it('skips coverage on customer private fulfillment (no network routing)', async () => {
        partnersService.assertCustomerShipmentCoverage.mockResolvedValue(undefined);

        const payload = customerPayload({ fulfillment_type: 'private' });
        delete payload.handover_method;

        await shipmentsService.createShipment(payload, {
            created_by: CREATED_BY_USER_ID,
            account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
        });

        expect(partnersService.assertCustomerShipmentCoverage).not.toHaveBeenCalled();
    });

    it('aggregates a route_chain hop account_id into the coverage check for customer + network', async () => {
        partnersService.assertCustomerShipmentCoverage.mockResolvedValue(undefined);

        await shipmentsService.createShipment(
            customerPayload({
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A_ID, status: 'pending' }] },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer' },
            }
        );

        expect(partnersService.assertCustomerShipmentCoverage).toHaveBeenCalledWith(
            expect.objectContaining({
                linked_account_ids: expect.arrayContaining([HOP_ACCOUNT_A_ID]),
                from_city_id: FROM_CITY_ID,
                to_city_id: TO_CITY_ID,
            })
        );
    });
});
