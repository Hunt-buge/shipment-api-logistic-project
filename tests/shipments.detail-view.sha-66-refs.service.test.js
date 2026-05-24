// SHA-66 — service-level tests for the new detail-view refs:
//   * routing_refs.package_type (id, key, singular/plural display names)
//   * routing_refs.route_chain_locations (per location hop)
//   * routing_refs.route_chain_partners (per partner hop, with city_id)
//   * routing_refs.route_chain_cities (resolved destinations)
//   * current_holder_entity (per holder kind, fail-soft)

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    findByTrackingId: jest.fn(),
    listShipments: jest.fn(),
    existsByTrackingId: jest.fn(),
    createShipment: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
    createMany: jest.fn(),
}));

jest.mock('../src/modules/shipment_labels/shipment_labels.repository', () => ({}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn().mockResolvedValue([]),
}));

jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
}));
jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/package_types/package_types.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/locations/locations.service', () => ({}));
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/users/users.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/contacts/contacts.service', () => ({
    resolveShipmentContact: jest.fn(),
}));
jest.mock('../src/modules/partners/partners.service', () => ({
    getPartnerById: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const packageTypesRepository = require('../src/modules/package_types/package_types.repository');
const locationsRepository = require('../src/modules/locations/locations.repository');
const usersRepository = require('../src/modules/users/users.repository');
const partnersService = require('../src/modules/partners/partners.service');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const PACKAGE_TYPE_ID = '507f1f77bcf86cd799439022';
const HOP_ACCOUNT_A = '507f1f77bcf86cd799439801';
const HOP_LOCATION_A = '507f1f77bcf86cd7994390L1';
const HOP_PARTNER_A = '507f1f77bcf86cd799439701';
const CITY_DAMASCUS = '507f1f77bcf86cd799439C01';
const CITY_ALEPPO = '507f1f77bcf86cd799439C02';
const DRIVER_USER_ID = '507f1f77bcf86cd799439D01';

function shipmentDoc(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        from_city_id: CITY_DAMASCUS,
        to_city_id: CITY_ALEPPO,
        delivery_type: 'to_address',
        package_count: 1,
        package_type_id: PACKAGE_TYPE_ID,
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'network',
        origin_account_id: HOP_ACCOUNT_A,
        current_account_id: HOP_ACCOUNT_A,
        route_chain: { hops: [] },
        collection_location_id: null,
        current_holder: { holder_type: 'account', account_id: HOP_ACCOUNT_A },
        sender: { name: 'Sender Name', phone: '+963900000001', company_name: 'Acme', contact_id: '507f1f77bcf86cd799439311' },
        recipient: { name: 'Recipient Name', phone: '+963900000002', contact_id: '507f1f77bcf86cd799439312' },
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    destinationsRepository.findById.mockResolvedValue(null);
    shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
    locationsRepository.findById.mockResolvedValue(null);
    packageTypesRepository.findById.mockResolvedValue(null);
    usersRepository.findById.mockResolvedValue(null);
    partnersService.getPartnerById.mockImplementation(async () => {
        const err = new Error('partner_not_found');
        throw err;
    });
    accountsRepository.findById.mockResolvedValue(null);
});

describe('getShipmentViewById — routing_refs.package_type', () => {
    it('resolves package_type with id, key, name, name_ar, name_plural, name_plural_ar', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc());
        // Both attachPackageTypeName and loadDetailPackageTypeRef call the
        // package types repo in parallel, so the mock must be sticky.
        packageTypesRepository.findById.mockResolvedValue({
            _id: PACKAGE_TYPE_ID,
            key: 'box',
            name: 'Box',
            name_ar: 'صندوق',
            name_plural: 'Boxes',
            name_plural_ar: 'صناديق',
        });

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs.package_type).toEqual({
            id: PACKAGE_TYPE_ID,
            key: 'box',
            name: 'Box',
            name_ar: 'صندوق',
            name_plural: 'Boxes',
            name_plural_ar: 'صناديق',
        });
    });

    it('returns package_type:null when the shipment carries no package_type_id', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc({ package_type_id: null }));

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs.package_type).toBeNull();
        expect(packageTypesRepository.findById).not.toHaveBeenCalled();
    });

    it('returns package_type:null when the package_types document is missing', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc());
        packageTypesRepository.findById.mockResolvedValue(null);

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs.package_type).toBeNull();
    });
});

describe('getShipmentViewById — route_chain entity refs', () => {
    it('loads location hops and their cities + parent accounts; partner hops and their cities', async () => {
        const HOP_ACCOUNT_B = '507f1f77bcf86cd799439802';
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'completed' },
                    { index: 1, type: 'location', account_id: HOP_ACCOUNT_B, location_id: HOP_LOCATION_A, status: 'pending' },
                    { index: 2, type: 'partner', partner_id: HOP_PARTNER_A, status: 'pending' },
                ],
            },
        }));

        accountsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === HOP_ACCOUNT_A) return { _id: HOP_ACCOUNT_A, name: 'Origin Logistics' };
            if (String(id) === HOP_ACCOUNT_B) return { _id: HOP_ACCOUNT_B, name: 'Destination Logistics' };
            return null;
        });
        locationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === HOP_LOCATION_A) return {
                _id: HOP_LOCATION_A,
                name: 'Aleppo Branch',
                name_ar: 'فرع حلب',
                destination_id: CITY_ALEPPO,
                account_id: HOP_ACCOUNT_B,
            };
            return null;
        });
        partnersService.getPartnerById.mockImplementation(async ({ id }) => {
            if (String(id) === HOP_PARTNER_A) return { _id: HOP_PARTNER_A, name: 'Damascus Express', city_id: CITY_DAMASCUS };
            const err = new Error('partner_not_found');
            throw err;
        });
        destinationsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === CITY_DAMASCUS) return { _id: CITY_DAMASCUS, name: 'Damascus', name_ar: 'دمشق' };
            if (String(id) === CITY_ALEPPO) return { _id: CITY_ALEPPO, name: 'Aleppo', name_ar: 'حلب' };
            return null;
        });

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs.route_chain_locations.get(HOP_LOCATION_A)).toEqual({
            id: HOP_LOCATION_A,
            name: 'Aleppo Branch',
            name_ar: 'فرع حلب',
            destination_id: CITY_ALEPPO,
            account_id: HOP_ACCOUNT_B,
        });
        expect(result.routing_refs.route_chain_partners.get(HOP_PARTNER_A)).toEqual({
            id: HOP_PARTNER_A,
            name: 'Damascus Express',
            city_id: CITY_DAMASCUS,
        });
        expect(result.routing_refs.route_chain_cities.get(CITY_ALEPPO)).toEqual({
            id: CITY_ALEPPO,
            name: 'Aleppo',
            name_ar: 'حلب',
        });
        expect(result.routing_refs.route_chain_cities.get(CITY_DAMASCUS)).toEqual({
            id: CITY_DAMASCUS,
            name: 'Damascus',
            name_ar: 'دمشق',
        });
    });

    it('collapses unresolved location / partner hop refs to null without breaking the response', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc({
            route_chain: {
                hops: [
                    { index: 0, type: 'location', account_id: HOP_ACCOUNT_A, location_id: HOP_LOCATION_A, status: 'pending' },
                    { index: 1, type: 'partner', partner_id: HOP_PARTNER_A, status: 'pending' },
                ],
            },
        }));

        // locationsRepository default → null, partnersService default → throws partner_not_found
        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs.route_chain_locations.get(HOP_LOCATION_A)).toBeNull();
        expect(result.routing_refs.route_chain_partners.get(HOP_PARTNER_A)).toBeNull();
    });
});

describe('getShipmentViewById — current_holder_entity', () => {
    it('driver holder returns kind=driver with full name and phone', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc({
            current_holder: {
                holder_type: 'driver',
                user_id: DRIVER_USER_ID,
                acquired_at: new Date('2026-04-01T10:30:00Z'),
            },
        }));
        // Both resolveHolderDisplayName and loadCurrentHolderEntity load the
        // driver user in parallel, so the mock must be sticky.
        usersRepository.findById.mockResolvedValue({
            _id: DRIVER_USER_ID,
            first_name: 'Layla',
            last_name: 'Driver',
            phone_number: '+963944000111',
        });

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.current_holder_entity).toEqual({
            kind: 'driver',
            id: DRIVER_USER_ID,
            name: 'Layla Driver',
            phone: '+963944000111',
            parent_account: null,
        });
    });

    it('location holder returns kind=location with name + name_ar and parent_account', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc({
            current_holder: {
                holder_type: 'location',
                account_id: HOP_ACCOUNT_A,
                location_id: HOP_LOCATION_A,
                acquired_at: new Date('2026-04-01T10:30:00Z'),
            },
        }));
        // Sticky mocks — resolveHolderDisplayName + loadCurrentHolderEntity
        // both load the location ref in parallel for a location holder.
        locationsRepository.findById.mockResolvedValue({
            _id: HOP_LOCATION_A,
            name: 'Aleppo Branch',
            name_ar: 'فرع حلب',
            account_id: HOP_ACCOUNT_A,
        });
        accountsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === HOP_ACCOUNT_A) return { _id: HOP_ACCOUNT_A, name: 'Origin Logistics' };
            return null;
        });

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.current_holder_entity).toEqual({
            kind: 'location',
            id: HOP_LOCATION_A,
            name: 'Aleppo Branch',
            name_ar: 'فرع حلب',
            phone: null,
            parent_account: { id: HOP_ACCOUNT_A, name: 'Origin Logistics' },
        });
    });

    it('sender holder reads from the shipment snapshot (contact_id, company_name preferred over name, phone)', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc({
            current_holder: {
                holder_type: 'sender',
                acquired_at: new Date('2026-04-01T10:30:00Z'),
            },
        }));

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.current_holder_entity).toEqual({
            kind: 'sender',
            id: '507f1f77bcf86cd799439311',
            name: 'Acme',
            phone: '+963900000001',
            parent_account: null,
        });
    });

    it('returns a minimal entity (id only, name/phone null) when the holder ref doc is missing', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc({
            current_holder: {
                holder_type: 'driver',
                user_id: DRIVER_USER_ID,
                acquired_at: new Date('2026-04-01T10:30:00Z'),
            },
        }));
        // Default mock returns null; sticky.
        usersRepository.findById.mockResolvedValue(null);

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.current_holder_entity).toEqual({
            kind: 'driver',
            id: DRIVER_USER_ID,
            name: null,
            phone: null,
            parent_account: null,
        });
    });

    it('returns null when a holder lookup throws — the read path stays safe', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc({
            current_holder: {
                holder_type: 'driver',
                user_id: DRIVER_USER_ID,
                acquired_at: new Date('2026-04-01T10:30:00Z'),
            },
        }));
        // Both resolveHolderDisplayName and loadCurrentHolderEntity hit the
        // user repo; with a sticky reject every call throws and the entity
        // loader's catch path returns null.
        usersRepository.findById.mockRejectedValue(new Error('boom'));

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.current_holder_entity).toBeNull();
    });
});
