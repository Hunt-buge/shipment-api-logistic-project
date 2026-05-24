// Service-level test for the extended collection_location fields on the
// detail-view routing-refs resolver. Pins:
//   * address_line, contact_name, phone_number, latitude, longitude are
//     all present in routing_refs.collection_location when the location
//     document carries them.
//   * Each field falls back to null (never undefined) when absent on the
//     location document, mirroring the ?? null pattern used for name/name_ar.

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
const locationsRepository = require('../src/modules/locations/locations.repository');
const partnersService = require('../src/modules/partners/partners.service');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439601';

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
        origin_account_id: '507f1f77bcf86cd799439801',
        current_account_id: '507f1f77bcf86cd799439801',
        route_chain: { hops: [] },
        collection_location_id: COLLECTION_LOCATION_ID,
        current_holder: { holder_type: 'account', account_id: '507f1f77bcf86cd799439801' },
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
});

describe('getShipmentViewById — collection_location extended fields', () => {
    it('exposes address_line, contact_name, phone_number, latitude, longitude on routing_refs.collection_location', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc());

        locationsRepository.findById.mockResolvedValueOnce({
            _id: COLLECTION_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: 'فرع دمشق',
            destination_id: '507f1f77bcf86cd799439021',
            address_line: 'Mezzeh, Street 10, Building 4',
            contact_name: 'Ahmad Karimi',
            phone_number: '+963911222333',
            latitude: 33.5102,
            longitude: 36.2913,
        });

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs.collection_location).toEqual({
            id: COLLECTION_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: 'فرع دمشق',
            destination_id: '507f1f77bcf86cd799439021',
            address_line: 'Mezzeh, Street 10, Building 4',
            contact_name: 'Ahmad Karimi',
            phone_number: '+963911222333',
            latitude: 33.5102,
            longitude: 36.2913,
        });
    });

    it('returns null for each extended field when the location document omits them', async () => {
        shipmentsRepository.findById.mockResolvedValue(shipmentDoc());

        // Sparse location — only required fields present on the document
        locationsRepository.findById.mockResolvedValueOnce({
            _id: COLLECTION_LOCATION_ID,
            name: 'Aleppo Branch',
            name_ar: null,
            destination_id: null,
            // address_line, contact_name, phone_number, latitude, longitude intentionally absent
        });

        const result = await shipmentsService.getShipmentViewById(SHIPMENT_ID);

        expect(result.routing_refs.collection_location).toEqual({
            id: COLLECTION_LOCATION_ID,
            name: 'Aleppo Branch',
            name_ar: null,
            destination_id: null,
            address_line: null,
            contact_name: null,
            phone_number: null,
            latitude: null,
            longitude: null,
        });
    });
});
