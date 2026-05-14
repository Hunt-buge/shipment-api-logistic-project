// collection_location_id validation at create time. Direct route_chain
// and partner_id are no longer accepted on create; routing comes from a
// service_route_id compiled into typed account hops. The recipient
// collection location must:
//   - exist + be active;
//   - have a destination matching to_city_id;
//   - belong to a routing-eligible account (any compiled account hop,
//     or the origin account for logistics self-handling).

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

const ACTIVE_LOGISTICS_ID = '507f1f77bcf86cd799439002';
const HOP_ACCOUNT_B = '507f1f77bcf86cd799439101';
const ROUTE_OWNER_LOCATION = '507f1f77bcf86cd799439011';
const FROM_CITY_ID = '507f1f77bcf86cd799439301';
const TO_CITY_ID = '507f1f77bcf86cd799439302';
const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439500';
const PACKAGE_TYPE_ID = '507f1f77bcf86cd799439401';
const CREATED_BY_USER_ID = '507f1f77bcf86cd799439501';
const SERVICE_ROUTE_ID = '507f1f77bcf86cd799439700';

function buildLogisticsMembership() {
    return {
        _id: '507f1f77bcf86cd7994397f0',
        role: 'admin',
        default_location_id: {
            _id: ROUTE_OWNER_LOCATION,
            account_id: ACTIVE_LOGISTICS_ID,
            is_active: true,
            destination_id: { _id: FROM_CITY_ID, type: 'city', is_active: true },
        },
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

    accountsService.getAccountById.mockImplementation(async (id) => {
        const accountMap = {
            [ACTIVE_LOGISTICS_ID]: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
            [HOP_ACCOUNT_B]: { _id: HOP_ACCOUNT_B, account_type: 'logistics', is_active: true },
        };
        return accountMap[String(id)] || null;
    });
}

function setupOwnServiceRouteToB() {
    serviceRoutesRepository.findById.mockImplementation(async (id) => {
        if (String(id) !== SERVICE_ROUTE_ID) return null;
        return {
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'account', account_id: HOP_ACCOUNT_B }],
        };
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

function logisticsContext() {
    return {
        created_by: CREATED_BY_USER_ID,
        account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
        membership: buildLogisticsMembership(),
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    setupBaseMocks();
});

describe('validateCreateCollectionLocation — typed-account compile contract', () => {
    it('rejects a nonexistent collection_location_id', async () => {
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_OWNER_LOCATION) {
                return { _id: ROUTE_OWNER_LOCATION, account_id: ACTIVE_LOGISTICS_ID, destination_id: FROM_CITY_ID, is_active: true };
            }
            return null;
        });
        setupOwnServiceRouteToB();
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_location_id: COLLECTION_LOCATION_ID }),
            logisticsContext()
        )).rejects.toThrow('shipment_collection_location_not_found');
    });

    it('rejects an inactive collection location', async () => {
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_OWNER_LOCATION) {
                return { _id: ROUTE_OWNER_LOCATION, account_id: ACTIVE_LOGISTICS_ID, destination_id: FROM_CITY_ID, is_active: true };
            }
            if (String(id) === COLLECTION_LOCATION_ID) {
                return { _id: COLLECTION_LOCATION_ID, account_id: HOP_ACCOUNT_B, destination_id: TO_CITY_ID, is_active: false };
            }
            return null;
        });
        setupOwnServiceRouteToB();
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_location_id: COLLECTION_LOCATION_ID }),
            logisticsContext()
        )).rejects.toThrow('shipment_collection_location_inactive');
    });

    it('rejects a collection location whose destination does not match to_city_id', async () => {
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_OWNER_LOCATION) {
                return { _id: ROUTE_OWNER_LOCATION, account_id: ACTIVE_LOGISTICS_ID, destination_id: FROM_CITY_ID, is_active: true };
            }
            if (String(id) === COLLECTION_LOCATION_ID) {
                return { _id: COLLECTION_LOCATION_ID, account_id: HOP_ACCOUNT_B, destination_id: '507f1f77bcf86cd7994399ff', is_active: true };
            }
            return null;
        });
        setupOwnServiceRouteToB();
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_location_id: COLLECTION_LOCATION_ID }),
            logisticsContext()
        )).rejects.toThrow('shipment_collection_location_city_mismatch');
    });

    it('accepts a collection location owned by a compiled account hop', async () => {
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_OWNER_LOCATION) {
                return { _id: ROUTE_OWNER_LOCATION, account_id: ACTIVE_LOGISTICS_ID, destination_id: FROM_CITY_ID, is_active: true };
            }
            if (String(id) === COLLECTION_LOCATION_ID) {
                return { _id: COLLECTION_LOCATION_ID, account_id: HOP_ACCOUNT_B, destination_id: TO_CITY_ID, is_active: true };
            }
            return null;
        });
        setupOwnServiceRouteToB();
        await shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_location_id: COLLECTION_LOCATION_ID }),
            logisticsContext()
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.collection_location_id).toBe(COLLECTION_LOCATION_ID);
        expect(persisted.route_chain.hops[0]).toEqual(
            expect.objectContaining({ type: 'account', account_id: HOP_ACCOUNT_B })
        );
    });

    it('logistics self-handling (no service_route_id) accepts a collection location owned by the origin account', async () => {
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === COLLECTION_LOCATION_ID) {
                return { _id: COLLECTION_LOCATION_ID, account_id: ACTIVE_LOGISTICS_ID, destination_id: TO_CITY_ID, is_active: true };
            }
            return null;
        });
        await shipmentsService.createShipment(
            basePayload({ collection_location_id: COLLECTION_LOCATION_ID }),
            logisticsContext()
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.collection_location_id).toBe(COLLECTION_LOCATION_ID);
        expect(persisted.route_chain.hops).toEqual([]);
    });

    it('rejects a collection location whose account is neither a route hop nor the origin', async () => {
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_OWNER_LOCATION) {
                return { _id: ROUTE_OWNER_LOCATION, account_id: ACTIVE_LOGISTICS_ID, destination_id: FROM_CITY_ID, is_active: true };
            }
            if (String(id) === COLLECTION_LOCATION_ID) {
                return { _id: COLLECTION_LOCATION_ID, account_id: '507f1f77bcf86cd7994399aa', destination_id: TO_CITY_ID, is_active: true };
            }
            return null;
        });
        setupOwnServiceRouteToB();
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID, collection_location_id: COLLECTION_LOCATION_ID }),
            logisticsContext()
        )).rejects.toThrow('shipment_collection_location_account_mismatch');
    });
});
