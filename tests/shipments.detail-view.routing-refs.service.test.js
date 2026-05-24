// Service-level test for the detail-only routing-refs resolver wired into
// `getShipmentViewById`. Pins:
//   * locations / partners / accounts are loaded by id from their existing
//     repositories/services.
//   * Resolver failures (not_found / thrown errors) collapse to null
//     entries so the detail response is never broken by a side-document
//     read.
//   * The shipment document is NOT mutated — resolved refs are returned in
//     a separate `routing_refs` slot.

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
jest.mock('../src/modules/package_types/package_types.service', () => ({
    getPackageTypeById: jest.fn(),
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
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const locationsRepository = require('../src/modules/locations/locations.repository');
const partnersService = require('../src/modules/partners/partners.service');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439601';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const HOP_ACCOUNT_A = '507f1f77bcf86cd799439801';
const HOP_ACCOUNT_B = '507f1f77bcf86cd799439802';

function shipmentDoc(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'collection_location',
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'network',
        origin_account_id: HOP_ACCOUNT_A,
        current_account_id: HOP_ACCOUNT_A,
        route_chain: { hops: [] },
        collection_location_id: null,
        current_holder: { holder_type: 'account', account_id: HOP_ACCOUNT_A },
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    destinationsRepository.findById.mockResolvedValue(null);
    shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
    locationsRepository.findById.mockResolvedValue(null);
    partnersService.getPartnerById.mockImplementation(async () => {
        const err = new Error('partner_not_found');
        throw err;
    });
    accountsRepository.findById.mockResolvedValue(null);
});

describe('getShipmentViewById — routing_refs resolver', () => {
    it('loads collection location, partner, and route_chain account names without mutating the shipment', async () => {
        const persistedShipment = shipmentDoc({
            collection_location_id: COLLECTION_LOCATION_ID,
            // Typed partner hop on the route_chain is the only routing
            // truth for the partner ref.
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'completed' },
                    { index: 1, type: 'account', account_id: HOP_ACCOUNT_B, status: 'pending' },
                    { index: 2, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        });
        shipmentsRepository.findById.mockResolvedValue(persistedShipment);

        locationsRepository.findById.mockResolvedValueOnce({
            _id: COLLECTION_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: 'فرع دمشق',
            destination_id: '507f1f77bcf86cd799439021',
        });
        partnersService.getPartnerById.mockImplementationOnce(async () => ({
            _id: PARTNER_ID,
            name: 'Damascus Express',
        }));
        accountsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === HOP_ACCOUNT_A) return { _id: HOP_ACCOUNT_A, name: 'Origin Logistics' };
            if (String(id) === HOP_ACCOUNT_B) return { _id: HOP_ACCOUNT_B, name: 'Destination Logistics' };
            return null;
        });

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs.collection_location).toEqual({
            id: COLLECTION_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: 'فرع دمشق',
            destination_id: '507f1f77bcf86cd799439021',
            address_line: null,
            contact_name: null,
            phone_number: null,
            latitude: null,
            longitude: null,
        });
        expect(result.routing_refs.partner).toEqual({
            id: PARTNER_ID,
            name: 'Damascus Express',
        });
        expect(result.routing_refs.route_chain_accounts).toBeInstanceOf(Map);
        expect(result.routing_refs.route_chain_accounts.get(HOP_ACCOUNT_A)).toEqual({
            id: HOP_ACCOUNT_A,
            name: 'Origin Logistics',
        });
        expect(result.routing_refs.route_chain_accounts.get(HOP_ACCOUNT_B)).toEqual({
            id: HOP_ACCOUNT_B,
            name: 'Destination Logistics',
        });

        // No `_resolved_*` keys leaked onto the shipment doc — refs live in
        // their own slot, not on the persisted shape.
        const leakedKeys = Object.keys(persistedShipment).filter((k) => k.startsWith('_resolved'));
        expect(leakedKeys).toEqual([]);
        expect(persistedShipment.routing).toBeUndefined();
    });

    it('returns null resolved refs when the side-document lookups fail or return missing', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc({
            collection_location_id: COLLECTION_LOCATION_ID,
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
                    { index: 1, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        }));

        // locationsRepository.findById default mock returns null → collection_location null.
        // partnersService.getPartnerById default mock throws partner_not_found → partner null.
        // accountsRepository.findById default mock returns null → hop name null.

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs.collection_location).toBeNull();
        expect(result.routing_refs.partner).toBeNull();
        expect(result.routing_refs.route_chain_accounts.get(HOP_ACCOUNT_A)).toBeNull();
    });

    it('returns an empty account-name map and null refs for shipments with no routing', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc());

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs).toEqual(expect.objectContaining({
            collection_location: null,
            partner: null,
        }));
        expect(result.routing_refs.route_chain_accounts).toBeInstanceOf(Map);
        expect(result.routing_refs.route_chain_accounts.size).toBe(0);
    });

    it('returns null when the shipment itself is missing', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result).toBeNull();
        // No side-document reads should fire when there's no shipment.
        expect(locationsRepository.findById).not.toHaveBeenCalled();
        expect(partnersService.getPartnerById).not.toHaveBeenCalled();
        expect(accountsRepository.findById).not.toHaveBeenCalled();
    });
});
