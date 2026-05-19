// SHA-10 Slice 1 — recipient-collection target contract at create.
//
// For delivery_type === 'collection_location' exactly one of
// collection_location_id / collection_partner_id is required and the two
// are mutually exclusive. collection_partner_id must be an existing,
// active, non-deleted, off-platform (unlinked) partner that is the
// shipment route's terminal partner target. to_address must carry no
// collection target. Covered for logistics-origin and customer-origin.
//
// Harness mirrors tests/shipments.create.routing.service.test.js (typed
// service-route compile + partners.repository) so the contract is
// exercised through the real createShipment pipeline.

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

jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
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
    findActiveByAccountId: jest.fn(),
}));

jest.mock('../src/modules/users/users.repository', () => ({}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    resolveShipmentContact: jest.fn(),
    resolveShipmentContactWithQuickFill: jest.fn(),
}));

jest.mock('../src/modules/partners/partners.service', () => ({
    getPartnerById: jest.fn(),
}));

jest.mock('../src/modules/partners/partners.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/service_routes/service_routes.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('mongoose', () => {
    const actual = jest.requireActual('mongoose');
    return {
        ...actual,
        startSession: jest.fn(),
    };
});

const mongoose = require('mongoose');
const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const accountsService = require('../src/modules/accounts/accounts.service');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const packageTypesService = require('../src/modules/package_types/package_types.service');
const contactsService = require('../src/modules/contacts/contacts.service');
const locationsRepository = require('../src/modules/locations/locations.repository');
const serviceRoutesRepository = require('../src/modules/service_routes/service_routes.repository');
const partnersRepository = require('../src/modules/partners/partners.repository');

const ACTIVE_CUSTOMER_ID = '507f1f77bcf86cd799439001';
const ACTIVE_LOGISTICS_ID = '507f1f77bcf86cd799439002';
const ROUTE_OWNER_A_ID = '507f1f77bcf86cd799439010';
const ROUTE_OWNER_LOCATION_ID = '507f1f77bcf86cd799439011';
const TARGET_ACCOUNT_B_ID = '507f1f77bcf86cd799439020';
const FROM_CITY_ID = '507f1f77bcf86cd799439301';
const TO_CITY_ID = '507f1f77bcf86cd799439302';
const PACKAGE_TYPE_ID = '507f1f77bcf86cd799439401';
const CREATED_BY_USER_ID = '507f1f77bcf86cd799439501';
const SERVICE_ROUTE_ID = '507f1f77bcf86cd799439700';
const ROUTE_PARTNER_P = '507f1f77bcf86cd799439044';
const OTHER_PARTNER_Q = '507f1f77bcf86cd799439055';
const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439500';

function buildLogisticsMembership() {
    return {
        _id: '507f1f77bcf86cd7994397f0',
        role: 'admin',
        default_location_id: {
            _id: ROUTE_OWNER_LOCATION_ID,
            account_id: ACTIVE_LOGISTICS_ID,
            is_active: true,
            destination_id: { _id: FROM_CITY_ID, type: 'city', is_active: true },
        },
    };
}

function logisticsContext() {
    return {
        created_by: CREATED_BY_USER_ID,
        account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
        membership: buildLogisticsMembership(),
    };
}

function customerContext() {
    return {
        created_by: CREATED_BY_USER_ID,
        account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
        membership: { _id: 'm', role: 'admin' },
    };
}

function setupSession() {
    const session = {
        endSession: jest.fn().mockResolvedValue(),
        withTransaction: jest.fn(async (fn) => { await fn(); }),
    };
    mongoose.startSession.mockResolvedValue(session);
    return session;
}

function setupBaseMocks() {
    setupSession();
    destinationsRepository.findById.mockImplementation(async (id) => ({
        _id: String(id), type: 'city', is_active: true,
    }));
    packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
    contactsService.resolveShipmentContact.mockResolvedValue({ contact_id: null });
    contactsService.resolveShipmentContactWithQuickFill.mockResolvedValue({ contact_id: null });
    shipmentsRepository.createShipment.mockImplementation(async (data) => ({
        ...data, _id: '507f1f77bcf86cd799439aaa', tracking_id: data.tracking_id,
    }));
    shipmentsRepository.existsByTrackingId.mockResolvedValue(false);

    accountsService.getAccountById.mockImplementation(async (id) => {
        const accountMap = {
            [ACTIVE_LOGISTICS_ID]: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
            [ROUTE_OWNER_A_ID]: { _id: ROUTE_OWNER_A_ID, account_type: 'logistics', is_active: true },
            [TARGET_ACCOUNT_B_ID]: { _id: TARGET_ACCOUNT_B_ID, account_type: 'logistics', is_active: true },
        };
        return accountMap[String(id)] || null;
    });

    locationsRepository.findActiveByAccountId.mockImplementation(async (account_id) => {
        if (String(account_id) === ACTIVE_CUSTOMER_ID) {
            return [{
                _id: '507f1f77bcf86cd7994397e0',
                account_id: ACTIVE_CUSTOMER_ID,
                is_active: true,
                destination_id: { _id: FROM_CITY_ID, type: 'city', is_active: true },
                phone_number: '+963900000099',
                contact_name: 'Origin Contact',
            }];
        }
        return [];
    });

    // Default: route owner location resolves to the logistics origin
    // account (logistics own-route) unless a test overrides it.
    locationsRepository.findById.mockImplementation(async (id) => {
        if (String(id) === ROUTE_OWNER_LOCATION_ID) {
            return {
                _id: ROUTE_OWNER_LOCATION_ID,
                account_id: ACTIVE_LOGISTICS_ID,
                destination_id: FROM_CITY_ID,
                is_active: true,
            };
        }
        return null;
    });

    // Default partner record map: P and Q are valid off-platform
    // partners owned by the logistics route owner. Individual tests
    // override findById to exercise the negative partner-state cases.
    partnersRepository.findById.mockImplementation(async (id) => {
        const map = {
            [ROUTE_PARTNER_P]: {
                _id: ROUTE_PARTNER_P, account_id: ACTIVE_LOGISTICS_ID,
                is_active: true, is_deleted: false, linked_account_id: null, name: 'Partner P',
            },
            [OTHER_PARTNER_Q]: {
                _id: OTHER_PARTNER_Q, account_id: ACTIVE_LOGISTICS_ID,
                is_active: true, is_deleted: false, linked_account_id: null, name: 'Partner Q',
            },
        };
        return map[String(id)] || null;
    });
}

function setupLogisticsRoute(hops) {
    serviceRoutesRepository.findById.mockImplementation(async (id) => {
        if (String(id) !== SERVICE_ROUTE_ID) return null;
        return {
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops,
        };
    });
}

function setupCustomerRouteOwnedByA(hops) {
    serviceRoutesRepository.findById.mockImplementation(async (id) => {
        if (String(id) !== SERVICE_ROUTE_ID) return null;
        return {
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops,
        };
    });
    locationsRepository.findById.mockImplementation(async (id) => {
        if (String(id) === ROUTE_OWNER_LOCATION_ID) {
            return {
                _id: ROUTE_OWNER_LOCATION_ID,
                account_id: ROUTE_OWNER_A_ID,
                destination_id: FROM_CITY_ID,
                is_active: true,
            };
        }
        return null;
    });
}

function basePayload(overrides = {}) {
    return {
        sender: { name: 'Sender', phone: '+963900000001' },
        recipient: { name: 'Recipient', phone: '+963900000002' },
        from_city_id: FROM_CITY_ID,
        to_city_id: TO_CITY_ID,
        delivery_type: 'collection_location',
        area: 'Mezzeh',
        package_type_id: PACKAGE_TYPE_ID,
        package_count: 1,
        is_cod: false,
        fulfillment_type: 'network',
        ...overrides,
    };
}

function customerPayload(overrides = {}) {
    const payload = basePayload({ handover_method: 'drop_off', ...overrides });
    delete payload.sender;
    return payload;
}

beforeEach(() => {
    jest.clearAllMocks();
    setupBaseMocks();
});

describe('createShipment — delivery_type collection-target contract', () => {
    it('rejects collection_location with neither collection_location_id nor collection_partner_id', async () => {
        setupLogisticsRoute([{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }]);
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_location_required');
    });

    it('rejects collection_location with BOTH targets supplied', async () => {
        setupLogisticsRoute([{ index: 0, type: 'partner', partner_id: ROUTE_PARTNER_P }]);
        await expect(shipmentsService.createShipment(
            basePayload({
                service_route_id: SERVICE_ROUTE_ID,
                collection_location_id: COLLECTION_LOCATION_ID,
                collection_partner_id: ROUTE_PARTNER_P,
            }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_target_ambiguous');
    });

    it('rejects to_address carrying a collection_location_id', async () => {
        setupLogisticsRoute([{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }]);
        await expect(shipmentsService.createShipment(
            basePayload({
                delivery_type: 'to_address',
                service_route_id: SERVICE_ROUTE_ID,
                collection_location_id: COLLECTION_LOCATION_ID,
            }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_target_forbidden_for_to_address');
    });

    it('rejects to_address carrying a collection_partner_id', async () => {
        setupLogisticsRoute([{ index: 0, type: 'partner', partner_id: ROUTE_PARTNER_P }]);
        await expect(shipmentsService.createShipment(
            basePayload({
                delivery_type: 'to_address',
                service_route_id: SERVICE_ROUTE_ID,
                collection_partner_id: ROUTE_PARTNER_P,
            }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_target_forbidden_for_to_address');
    });
});

describe('createShipment — collection_partner_id fail-closed validation', () => {
    it('rejects a nonexistent collection partner', async () => {
        setupLogisticsRoute([{ index: 0, type: 'partner', partner_id: ROUTE_PARTNER_P }]);
        partnersRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_PARTNER_P) {
                return {
                    _id: ROUTE_PARTNER_P, account_id: ACTIVE_LOGISTICS_ID,
                    is_active: true, is_deleted: false, linked_account_id: null,
                };
            }
            return null;
        });
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_partner_id: OTHER_PARTNER_Q }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_partner_not_found');
    });

    it('rejects an inactive collection partner', async () => {
        setupLogisticsRoute([{ index: 0, type: 'partner', partner_id: ROUTE_PARTNER_P }]);
        partnersRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_PARTNER_P) {
                return {
                    _id: ROUTE_PARTNER_P, account_id: ACTIVE_LOGISTICS_ID,
                    is_active: true, is_deleted: false, linked_account_id: null,
                };
            }
            if (String(id) === OTHER_PARTNER_Q) {
                return {
                    _id: OTHER_PARTNER_Q, account_id: ACTIVE_LOGISTICS_ID,
                    is_active: false, is_deleted: false, linked_account_id: null,
                };
            }
            return null;
        });
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_partner_id: OTHER_PARTNER_Q }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_partner_inactive');
    });

    it('rejects a deleted collection partner', async () => {
        setupLogisticsRoute([{ index: 0, type: 'partner', partner_id: ROUTE_PARTNER_P }]);
        partnersRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_PARTNER_P) {
                return {
                    _id: ROUTE_PARTNER_P, account_id: ACTIVE_LOGISTICS_ID,
                    is_active: true, is_deleted: false, linked_account_id: null,
                };
            }
            if (String(id) === OTHER_PARTNER_Q) {
                return {
                    _id: OTHER_PARTNER_Q, account_id: ACTIVE_LOGISTICS_ID,
                    is_active: true, is_deleted: true, linked_account_id: null,
                };
            }
            return null;
        });
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_partner_id: OTHER_PARTNER_Q }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_partner_deleted');
    });

    it('rejects a linked (on-platform) collection partner', async () => {
        setupLogisticsRoute([{ index: 0, type: 'partner', partner_id: ROUTE_PARTNER_P }]);
        partnersRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_PARTNER_P) {
                return {
                    _id: ROUTE_PARTNER_P, account_id: ACTIVE_LOGISTICS_ID,
                    is_active: true, is_deleted: false, linked_account_id: null,
                };
            }
            if (String(id) === OTHER_PARTNER_Q) {
                return {
                    _id: OTHER_PARTNER_Q, account_id: ACTIVE_LOGISTICS_ID,
                    is_active: true, is_deleted: false, linked_account_id: TARGET_ACCOUNT_B_ID,
                };
            }
            return null;
        });
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_partner_id: OTHER_PARTNER_Q }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_partner_linked_forbidden');
    });

    it('rejects a valid partner that is not the route terminal target (wrong owner / not in route)', async () => {
        // Route terminal is account B; Q is a valid off-platform partner
        // but is not the route's terminal target.
        setupLogisticsRoute([{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }]);
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_partner_id: OTHER_PARTNER_Q }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_partner_not_route_target');
    });

    it('rejects an intermediate (non-final) route partner', async () => {
        // P is at index 0, the route's terminal hop is the account at
        // index 1 — P is intermediate, not the collection target.
        setupLogisticsRoute([
            { index: 0, type: 'partner', partner_id: ROUTE_PARTNER_P },
            { index: 1, type: 'account', account_id: TARGET_ACCOUNT_B_ID },
        ]);
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_partner_id: ROUTE_PARTNER_P }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_partner_not_route_target');
    });

    it('rejects collection_partner_id when there is no compiled route at all', async () => {
        // Logistics self-handling (no service_route_id) has no route
        // context, so there is no terminal partner target.
        await expect(shipmentsService.createShipment(
            basePayload({ collection_partner_id: ROUTE_PARTNER_P }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_partner_not_route_target');
    });
});

describe('createShipment — collection target success paths', () => {
    it('logistics-origin: persists collection_partner_id for a terminal partner route', async () => {
        setupLogisticsRoute([{ index: 0, type: 'partner', partner_id: ROUTE_PARTNER_P }]);
        await shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_partner_id: ROUTE_PARTNER_P }),
            logisticsContext(),
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(String(persisted.collection_partner_id)).toBe(ROUTE_PARTNER_P);
        expect(persisted.collection_location_id).toBeNull();
        expect(persisted.route_chain.hops[persisted.route_chain.hops.length - 1]).toEqual(
            expect.objectContaining({ type: 'partner', partner_id: ROUTE_PARTNER_P }),
        );
    });

    it('customer-origin: persists collection_partner_id for a terminal partner route', async () => {
        setupCustomerRouteOwnedByA([{ index: 0, type: 'partner', partner_id: ROUTE_PARTNER_P }]);
        partnersRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_PARTNER_P) {
                return {
                    _id: ROUTE_PARTNER_P, account_id: ROUTE_OWNER_A_ID,
                    is_active: true, is_deleted: false, linked_account_id: null,
                };
            }
            return null;
        });
        await shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID, collection_partner_id: ROUTE_PARTNER_P }),
            customerContext(),
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(String(persisted.collection_partner_id)).toBe(ROUTE_PARTNER_P);
        expect(persisted.collection_location_id).toBeNull();
        // Customer route compiles [account A (prepended), partner P]; the
        // terminal hop is the partner.
        expect(persisted.route_chain.hops[persisted.route_chain.hops.length - 1]).toEqual(
            expect.objectContaining({ type: 'partner', partner_id: ROUTE_PARTNER_P }),
        );
    });

    it('existing collection_location create still succeeds and persists no collection_partner_id', async () => {
        setupLogisticsRoute([{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }]);
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_OWNER_LOCATION_ID) {
                return { _id: ROUTE_OWNER_LOCATION_ID, account_id: ACTIVE_LOGISTICS_ID, destination_id: FROM_CITY_ID, is_active: true };
            }
            if (String(id) === COLLECTION_LOCATION_ID) {
                return { _id: COLLECTION_LOCATION_ID, account_id: TARGET_ACCOUNT_B_ID, destination_id: TO_CITY_ID, is_active: true };
            }
            return null;
        });
        await shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_location_id: COLLECTION_LOCATION_ID }),
            logisticsContext(),
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(String(persisted.collection_location_id)).toBe(COLLECTION_LOCATION_ID);
        expect(persisted.collection_partner_id).toBeNull();
    });

    it('rejects an invalid existing collection_location (account mismatch) under the new contract', async () => {
        setupLogisticsRoute([{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }]);
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_OWNER_LOCATION_ID) {
                return { _id: ROUTE_OWNER_LOCATION_ID, account_id: ACTIVE_LOGISTICS_ID, destination_id: FROM_CITY_ID, is_active: true };
            }
            if (String(id) === COLLECTION_LOCATION_ID) {
                return { _id: COLLECTION_LOCATION_ID, account_id: '507f1f77bcf86cd7994399aa', destination_id: TO_CITY_ID, is_active: true };
            }
            return null;
        });
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_location_id: COLLECTION_LOCATION_ID }),
            logisticsContext(),
        )).rejects.toThrow('shipment_collection_location_account_mismatch');
    });
});

describe('collection-target message keys map to readable backend copy', () => {
    const { mapReadableMessage } = require('../src/utils/responseMessages');
    const { messageKeys } = require('../src/config/messageKeys');

    const keys = [
        messageKeys.validation.shipmentCollectionLocationRequired,
        messageKeys.validation.shipmentCollectionTargetAmbiguous,
        messageKeys.validation.shipmentCollectionTargetForbiddenForToAddress,
        messageKeys.validation.shipmentCollectionPartnerNotFound,
        messageKeys.validation.shipmentCollectionPartnerInactive,
        messageKeys.validation.shipmentCollectionPartnerDeleted,
        messageKeys.validation.shipmentCollectionPartnerLinkedForbidden,
        messageKeys.validation.shipmentCollectionPartnerNotRouteTarget,
    ];

    it('exposes every collection-target key and resolves EN + AR readable copy', () => {
        for (const key of keys) {
            expect(typeof key).toBe('string');
            const en = mapReadableMessage(key, 'en');
            const ar = mapReadableMessage(key, 'ar');
            expect(typeof en).toBe('string');
            expect(en.length).toBeGreaterThan(0);
            expect(en).not.toBe(key);
            expect(typeof ar).toBe('string');
            expect(ar.length).toBeGreaterThan(0);
            expect(ar).not.toBe(key);
            expect(ar).not.toBe(en);
        }
    });
});
