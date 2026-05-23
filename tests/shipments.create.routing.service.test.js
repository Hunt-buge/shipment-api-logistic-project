// Service-layer create-routing tests for the typed-account service-route
// cut. The old direct-route_chain / direct-partner_id / coverage-gate
// behavior is gone; routing comes from `service_route_id` and the
// shipment service compiles it into typed `account` hops.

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
    refreshContactAddressMemory: jest.fn(),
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

function buildLogisticsMembership(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd7994397f0',
        role: 'admin',
        default_location_id: {
            _id: ROUTE_OWNER_LOCATION_ID,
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
}

function setupAccountServiceRouteOwnedByA() {
    serviceRoutesRepository.findById.mockImplementation(async (id) => {
        if (String(id) !== SERVICE_ROUTE_ID) return null;
        return {
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }],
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

function customerPayload(overrides = {}) {
    const payload = basePayload(overrides);
    delete payload.sender;
    return payload;
}

beforeEach(() => {
    jest.clearAllMocks();
    setupBaseMocks();
});

describe('createShipment — service-level forbidden-field guard (direct caller)', () => {
    it('rejects a direct service call whose payload includes route_chain', async () => {
        await expect(shipmentsService.createShipment(
            customerPayload({
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID, status: 'pending' }],
                },
            }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_forbidden_field');
    });

    it('rejects a direct service call whose payload includes top-level partner_id', async () => {
        await expect(shipmentsService.createShipment(
            customerPayload({ partner_id: '507f1f77bcf86cd7994399ab' }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_forbidden_field');
    });
});

describe('createShipment — service_route_id required for customer-network', () => {
    it('rejects customer + network when service_route_id is omitted', async () => {
        await expect(shipmentsService.createShipment(
            customerPayload(),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_required');
    });

    it('rejects customer + private when service_route_id is supplied', async () => {
        await expect(shipmentsService.createShipment(
            customerPayload({ fulfillment_type: 'private', service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_forbidden_for_private');
    });
});

describe('createShipment — customer-network service-route compile', () => {
    it('compiles a customer service route owned by A → account B into [account A, account B]', async () => {
        setupAccountServiceRouteOwnedByA();
        await shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain.hops).toEqual([
            { index: 0, type: 'account', account_id: ROUTE_OWNER_A_ID, status: 'pending' },
            { index: 1, type: 'account', account_id: TARGET_ACCOUNT_B_ID, status: 'pending' },
        ]);
        expect(Object.prototype.hasOwnProperty.call(persisted, 'partner_id')).toBe(false);
    });

    it("rejects when the service route's origin city does not match the customer origin", async () => {
        setupAccountServiceRouteOwnedByA();
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_OWNER_LOCATION_ID) {
                return {
                    _id: ROUTE_OWNER_LOCATION_ID,
                    account_id: ROUTE_OWNER_A_ID,
                    destination_id: '507f1f77bcf86cd7994399ff',
                    is_active: true,
                };
            }
            return null;
        });
        await expect(shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_origin_city_mismatch');
    });

    it('rejects when the service route is not found', async () => {
        serviceRoutesRepository.findById.mockResolvedValue(null);
        await expect(shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_not_found');
    });

    it('rejects when the service route is inactive', async () => {
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: false,
            hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }],
        });
        await expect(shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_inactive');
    });

    it('compiles a customer service route owned by A → location L into [account A, location L]', async () => {
        const TARGET_LOCATION_ID = '507f1f77bcf86cd799439033';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [
                {
                    index: 0,
                    type: 'location',
                    account_id: TARGET_ACCOUNT_B_ID,
                    location_id: TARGET_LOCATION_ID,
                },
            ],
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
            if (String(id) === TARGET_LOCATION_ID) {
                return {
                    _id: TARGET_LOCATION_ID,
                    account_id: TARGET_ACCOUNT_B_ID,
                    is_active: true,
                };
            }
            return null;
        });
        await shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain.hops).toEqual([
            { index: 0, type: 'account', account_id: ROUTE_OWNER_A_ID, status: 'pending' },
            {
                index: 1,
                type: 'location',
                account_id: TARGET_ACCOUNT_B_ID,
                location_id: TARGET_LOCATION_ID,
                status: 'pending',
            },
        ]);
        expect(Object.prototype.hasOwnProperty.call(persisted, 'partner_id')).toBe(false);
    });

    it('compiles a customer service route whose terminal location hop is owner-owned (account A, location L_A) into [account A, location L_A]', async () => {
        const OWNER_OWN_LOCATION_ID = '507f1f77bcf86cd799439034';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [
                {
                    index: 0,
                    type: 'location',
                    account_id: ROUTE_OWNER_A_ID,
                    location_id: OWNER_OWN_LOCATION_ID,
                },
            ],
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
            if (String(id) === OWNER_OWN_LOCATION_ID) {
                return {
                    _id: OWNER_OWN_LOCATION_ID,
                    account_id: ROUTE_OWNER_A_ID,
                    destination_id: TO_CITY_ID,
                    is_active: true,
                };
            }
            return null;
        });
        await shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain.hops).toEqual([
            { index: 0, type: 'account', account_id: ROUTE_OWNER_A_ID, status: 'pending' },
            {
                index: 1,
                type: 'location',
                account_id: ROUTE_OWNER_A_ID,
                location_id: OWNER_OWN_LOCATION_ID,
                status: 'pending',
            },
        ]);
        expect(Object.prototype.hasOwnProperty.call(persisted, 'partner_id')).toBe(false);
    });

    it('compiles a customer service route owned by A → partner P into [account A, partner P] (top-level partner_id is not written)', async () => {
        const TARGET_PARTNER_ID = '507f1f77bcf86cd799439044';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'partner', partner_id: TARGET_PARTNER_ID }],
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
        partnersRepository.findById.mockResolvedValue({
            _id: TARGET_PARTNER_ID,
            account_id: ROUTE_OWNER_A_ID,
            is_active: true,
            is_deleted: false,
            linked_account_id: null,
            name: 'Off-Platform Partner',
        });
        await shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain.hops).toEqual([
            { index: 0, type: 'account', account_id: ROUTE_OWNER_A_ID, status: 'pending' },
            { index: 1, type: 'partner', partner_id: TARGET_PARTNER_ID, status: 'pending' },
        ]);
        // Service-route-created shipments never write top-level partner_id;
        // the partner target lives only on the typed route hop.
        expect(Object.prototype.hasOwnProperty.call(persisted, 'partner_id')).toBe(false);
    });

    it('rejects a service route whose partner template hop references a linked partner', async () => {
        const LINKED_PARTNER_ID = '507f1f77bcf86cd799439045';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'partner', partner_id: LINKED_PARTNER_ID }],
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
        partnersRepository.findById.mockResolvedValue({
            _id: LINKED_PARTNER_ID,
            account_id: ROUTE_OWNER_A_ID,
            is_active: true,
            is_deleted: false,
            linked_account_id: TARGET_ACCOUNT_B_ID,
            name: 'Linked Partner',
        });
        await expect(shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_unsupported_template');
    });

    it('rejects a service route whose partner template hop references a foreign-owned partner', async () => {
        const FOREIGN_PARTNER_ID = '507f1f77bcf86cd799439046';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'partner', partner_id: FOREIGN_PARTNER_ID }],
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
        partnersRepository.findById.mockResolvedValue({
            _id: FOREIGN_PARTNER_ID,
            account_id: TARGET_ACCOUNT_B_ID,
            is_active: true,
            is_deleted: false,
            linked_account_id: null,
            name: 'Other Account Partner',
        });
        await expect(shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_unsupported_template');
    });

    it('rejects a service route whose partner template hop is soft-deleted', async () => {
        const DELETED_PARTNER_ID = '507f1f77bcf86cd799439047';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'partner', partner_id: DELETED_PARTNER_ID }],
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
        partnersRepository.findById.mockResolvedValue({
            _id: DELETED_PARTNER_ID,
            account_id: ROUTE_OWNER_A_ID,
            is_active: true,
            is_deleted: true,
            linked_account_id: null,
            name: 'Soft Deleted',
        });
        await expect(shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_unsupported_template');
    });

    it('rejects a service route whose partner template hop is inactive', async () => {
        const INACTIVE_PARTNER_ID = '507f1f77bcf86cd799439048';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'partner', partner_id: INACTIVE_PARTNER_ID }],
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
        partnersRepository.findById.mockResolvedValue({
            _id: INACTIVE_PARTNER_ID,
            account_id: ROUTE_OWNER_A_ID,
            is_active: false,
            is_deleted: false,
            linked_account_id: null,
            name: 'Inactive',
        });
        await expect(shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_unsupported_template');
    });

    it('rejects a service route whose partner template hop is missing', async () => {
        const MISSING_PARTNER_ID = '507f1f77bcf86cd799439049';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'partner', partner_id: MISSING_PARTNER_ID }],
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
        partnersRepository.findById.mockResolvedValue(null);
        await expect(shipmentsService.createShipment(
            customerPayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_CUSTOMER_ID, account_type: 'customer', is_active: true },
                membership: { _id: 'm', role: 'admin' },
            }
        )).rejects.toThrow('shipment_service_route_unsupported_template');
    });
});

describe('createShipment — logistics-network service-route compile', () => {
    it('compiles a logistics service route owned by self → account B into [account B] (no owner duplication)', async () => {
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }],
        });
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
        await shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain.hops).toEqual([
            { index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID, status: 'pending' },
        ]);
        expect(Object.prototype.hasOwnProperty.call(persisted, 'partner_id')).toBe(false);
    });

    it('rejects logistics consumption of a cross-account service route', async () => {
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }],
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
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        )).rejects.toThrow('shipment_service_route_cross_account');
    });

    it("rejects when the route's origin location is not the active member default location's city", async () => {
        // The route's origin location is at a different city than the
        // member's default location — different location_id AND different
        // city, so the exact-location check rejects.
        const OTHER_LOCATION_ID = '507f1f77bcf86cd79943999c';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: OTHER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }],
        });
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === OTHER_LOCATION_ID) {
                return {
                    _id: OTHER_LOCATION_ID,
                    account_id: ACTIVE_LOGISTICS_ID,
                    destination_id: '507f1f77bcf86cd7994399ff',
                    is_active: true,
                };
            }
            return null;
        });
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        )).rejects.toThrow('shipment_service_route_origin_location_mismatch');
    });

    it("rejects when the route's origin location is in the same city but is a different location than the member's default", async () => {
        // Same owner, same city, but the route's origin_location_id is
        // NOT the active member's default location. Two own-locations
        // in the same city must not be interchangeable.
        const OTHER_SAME_CITY_LOCATION_ID = '507f1f77bcf86cd79943999d';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: OTHER_SAME_CITY_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'account', account_id: TARGET_ACCOUNT_B_ID }],
        });
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === OTHER_SAME_CITY_LOCATION_ID) {
                return {
                    _id: OTHER_SAME_CITY_LOCATION_ID,
                    account_id: ACTIVE_LOGISTICS_ID,
                    destination_id: FROM_CITY_ID,
                    is_active: true,
                };
            }
            return null;
        });
        await expect(shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        )).rejects.toThrow('shipment_service_route_origin_location_mismatch');
    });

    it('compiles a logistics service route owned by self → location L into [location L] (no owner duplication)', async () => {
        const TARGET_LOCATION_ID = '507f1f77bcf86cd799439034';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [
                {
                    index: 0,
                    type: 'location',
                    account_id: ACTIVE_LOGISTICS_ID,
                    location_id: TARGET_LOCATION_ID,
                },
            ],
        });
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === ROUTE_OWNER_LOCATION_ID) {
                return {
                    _id: ROUTE_OWNER_LOCATION_ID,
                    account_id: ACTIVE_LOGISTICS_ID,
                    destination_id: FROM_CITY_ID,
                    is_active: true,
                };
            }
            if (String(id) === TARGET_LOCATION_ID) {
                return {
                    _id: TARGET_LOCATION_ID,
                    account_id: ACTIVE_LOGISTICS_ID,
                    is_active: true,
                };
            }
            return null;
        });
        await shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain.hops).toEqual([
            {
                index: 0,
                type: 'location',
                account_id: ACTIVE_LOGISTICS_ID,
                location_id: TARGET_LOCATION_ID,
                status: 'pending',
            },
        ]);
        expect(Object.prototype.hasOwnProperty.call(persisted, 'partner_id')).toBe(false);
    });

    it('compiles a logistics service route owned by self → partner P into [partner P] (no owner duplication, top-level partner_id is not written)', async () => {
        const TARGET_PARTNER_ID = '507f1f77bcf86cd799439055';
        serviceRoutesRepository.findById.mockResolvedValue({
            _id: SERVICE_ROUTE_ID,
            origin_location_id: ROUTE_OWNER_LOCATION_ID,
            destination_city_id: TO_CITY_ID,
            is_active: true,
            hops: [{ index: 0, type: 'partner', partner_id: TARGET_PARTNER_ID }],
        });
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
        partnersRepository.findById.mockResolvedValue({
            _id: TARGET_PARTNER_ID,
            account_id: ACTIVE_LOGISTICS_ID,
            is_active: true,
            is_deleted: false,
            linked_account_id: null,
            name: 'Logistics-owned Off-Platform',
        });
        await shipmentsService.createShipment(
            basePayload({ service_route_id: SERVICE_ROUTE_ID }),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain.hops).toEqual([
            { index: 0, type: 'partner', partner_id: TARGET_PARTNER_ID, status: 'pending' },
        ]);
        expect(Object.prototype.hasOwnProperty.call(persisted, 'partner_id')).toBe(false);
    });

    it('logistics self-handling without service_route_id still persists empty hops', async () => {
        await shipmentsService.createShipment(
            basePayload(),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.route_chain.hops).toEqual([]);
        expect(Object.prototype.hasOwnProperty.call(persisted, 'partner_id')).toBe(false);
    });
});

describe('createShipment — first-mile operational status', () => {
    const shipmentEventsRepository = require('../src/modules/shipments/events/shipments.events.repository');

    it('persists current_status: awaiting_pickup for a newly created shipment', async () => {
        await shipmentsService.createShipment(
            basePayload(),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        );
        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.current_status).toBe('awaiting_pickup');
    });

    it('still appends the created event so the timeline keeps the birth fact', async () => {
        await shipmentsService.createShipment(
            basePayload(),
            {
                created_by: CREATED_BY_USER_ID,
                account: { _id: ACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: true },
                membership: buildLogisticsMembership(),
            }
        );
        const event = shipmentEventsRepository.createShipmentEvent.mock.calls[0][0];
        expect(event.event_type).toBe('created');
        expect(event.sequence_no).toBe(1);
        expect(event.confirmation_state).toBe('confirmed');
    });
});
