// Focused service-level test for the label routing-refs wiring.
//
// Pins:
//   * generateLabels() loads the same routing-ref bag that the detail
//     view uses, and passes it into buildShipmentLabelTemplateData.
//   * The refs come from the existing locations/partners/accounts
//     repositories — no new pipeline.
//   * Per-package template-data calls all receive the same routingRefs
//     reference (resolver runs once per shipment, not once per package).

jest.mock('mongoose', () => {
    const actual = jest.requireActual('mongoose');
    return {
        ...actual,
        startSession: jest.fn(async () => ({
            withTransaction: async (fn) => fn(),
            endSession: async () => undefined,
        })),
        isValidObjectId: () => true,
    };
});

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

jest.mock('../src/modules/shipment_labels/shipment_labels.repository', () => ({
    findActiveByShipmentId: jest.fn(),
    allocateNextVersion: jest.fn(),
    deactivateActiveByShipmentId: jest.fn(),
    insertManyForVersion: jest.fn(),
    countByShipmentIdAndVersion: jest.fn(),
    findByShipmentIdAndVersion: jest.fn(),
}));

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

jest.mock('../src/modules/shipments/label/helpers/labelTemplateData', () => ({
    buildShipmentLabelTemplateData: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/helpers/barcode', () => ({
    generateCode128Svg: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/helpers/qrcode', () => ({
    generateQrCodeSvg: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/builders/buildShipmentLabelHtml', () => ({
    buildShipmentLabelHtml: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/renderers/renderShipmentLabel', () => ({
    renderShipmentLabel: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/storage/labelStorageAdapter', () => ({
    putPdf: jest.fn(),
    putPreview: jest.fn(),
    deleteObject: jest.fn(),
    objectExists: jest.fn(),
    getObjectUrl: jest.fn(),
}));
jest.mock('../src/modules/shipments/label/locks/shipment_label_lock.repository', () => ({
    acquireLock: jest.fn(),
    extendLock: jest.fn(),
    assertLockOwned: jest.fn(),
    releaseLock: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const shipmentLabelsRepository = require('../src/modules/shipment_labels/shipment_labels.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const locationsRepository = require('../src/modules/locations/locations.repository');
const partnersService = require('../src/modules/partners/partners.service');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const { buildShipmentLabelTemplateData } = require('../src/modules/shipments/label/helpers/labelTemplateData');
const { generateCode128Svg } = require('../src/modules/shipments/label/helpers/barcode');
const { generateQrCodeSvg } = require('../src/modules/shipments/label/helpers/qrcode');
const { buildShipmentLabelHtml } = require('../src/modules/shipments/label/builders/buildShipmentLabelHtml');
const { renderShipmentLabel } = require('../src/modules/shipments/label/renderers/renderShipmentLabel');
const labelStorageAdapter = require('../src/modules/shipments/label/storage/labelStorageAdapter');
const labelLockRepository = require('../src/modules/shipments/label/locks/shipment_label_lock.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439100';
const PACKAGE_ID = '507f1f77bcf86cd799439200';
const FROM_CITY_ID = '507f1f77bcf86cd799439020';
const TO_CITY_ID = '507f1f77bcf86cd799439021';
const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439601';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const HOP_ACCOUNT_A = '507f1f77bcf86cd799439801';
const HOP_ACCOUNT_B = '507f1f77bcf86cd799439802';
const GENERATED_BY = '507f1f77bcf86cd799439011';

// Tracks the package count the current test expects so the post-insert
// verification step (`countByShipmentIdAndVersion`) returns a matching
// number without per-test wiring.
let packageCountForCurrentTest = 1;

function setupBaseMocks(shipmentOverrides = {}, { packages } = {}) {
    labelLockRepository.acquireLock.mockResolvedValue(true);
    labelLockRepository.extendLock.mockResolvedValue(true);
    labelLockRepository.assertLockOwned.mockResolvedValue(true);
    labelLockRepository.releaseLock.mockResolvedValue(true);

    const shipment = {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'created',
        package_count: packages ? packages.length : 1,
        from_city_id: FROM_CITY_ID,
        to_city_id: TO_CITY_ID,
        sender: { name: 'Sender', phone: '+963900000001' },
        recipient: { name: 'Recipient', phone: '+963900000002' },
        delivery_type: 'collection_location',
        is_cod: false,
        cod_amount: 0,
        route_chain: { hops: [] },
        collection_location_id: null,
        ...shipmentOverrides,
    };
    packageCountForCurrentTest = shipment.package_count;
    shipmentsRepository.findById.mockResolvedValue(shipment);

    shipmentPackagesRepository.findByShipmentId.mockResolvedValue(
        packages || [{
            _id: PACKAGE_ID,
            package_tracking_id: '123456789012-01',
            package_index: 1,
        }]
    );

    shipmentLabelsRepository.findActiveByShipmentId.mockResolvedValue([]);
    shipmentLabelsRepository.allocateNextVersion.mockResolvedValue(1);
    shipmentLabelsRepository.deactivateActiveByShipmentId.mockResolvedValue(undefined);
    shipmentLabelsRepository.insertManyForVersion.mockImplementation(async (rows) => rows);
    shipmentLabelsRepository.countByShipmentIdAndVersion.mockImplementation(async (_id, _v) => {
        // Return whatever package_count the active call asked for so the
        // post-insert verification step accepts the row count.
        return Number(packageCountForCurrentTest);
    });
    shipmentLabelsRepository.findByShipmentIdAndVersion.mockResolvedValue([]);

    destinationsRepository.findById.mockImplementation(async (id) => {
        if (String(id) === FROM_CITY_ID) return { _id: id, name: 'Hama', name_ar: 'حماة' };
        if (String(id) === TO_CITY_ID) return { _id: id, name: 'Damascus', name_ar: 'دمشق' };
        return null;
    });

    // Resolver defaults — return nothing so tests opt into specific refs.
    locationsRepository.findById.mockResolvedValue(null);
    partnersService.getPartnerById.mockImplementation(async () => {
        throw new Error('partner_not_found');
    });
    accountsRepository.findById.mockResolvedValue(null);

    generateCode128Svg.mockReturnValue('<svg class="barcode-svg"></svg>');
    generateQrCodeSvg.mockReturnValue('<svg class="qr-svg"></svg>');
    buildShipmentLabelTemplateData.mockReturnValue({ shipment_tracking_id: shipment.tracking_id });
    // The downstream `buildMultiPageLabelHtml` expects each label page to
    // expose a <head> block and a <div class="label-wrapper"> followed by
    // </body>. Return a minimal but well-formed page so the multi-page
    // assembly step doesn't reject the test fixture.
    buildShipmentLabelHtml.mockResolvedValue(
        '<html><head><style>.x{}</style></head><body><div class="label-wrapper"></div></body></html>'
    );
    renderShipmentLabel.mockResolvedValue({ pdf: Buffer.from('pdf'), preview: Buffer.from('png') });
    // putPdf returns the persisted storage handle the service later
    // surfaces in the labels rows ({ storage_key, label_url }).
    labelStorageAdapter.putPdf.mockResolvedValue({
        storage_key: 'shipments/123456789012/v1/123456789012-shipment.pdf',
        label_url: 'https://example.test/labels/123456789012.pdf',
    });
    labelStorageAdapter.putPreview.mockResolvedValue({
        storage_key: 'shipments/123456789012/v1/123456789012-preview.png',
        label_url: 'https://example.test/labels/123456789012-preview.png',
    });
    labelStorageAdapter.objectExists.mockResolvedValue(true);
    labelStorageAdapter.getObjectUrl.mockResolvedValue('https://example.test/labels/123456789012-preview.png');

    return shipment;
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('generateLabels — routing refs wiring', () => {
    it('passes a routingRefs object into buildShipmentLabelTemplateData', async () => {
        setupBaseMocks();

        await shipmentsService.generateLabels(SHIPMENT_ID, { regenerate: true, generated_by: GENERATED_BY });

        expect(buildShipmentLabelTemplateData).toHaveBeenCalledTimes(1);
        const args = buildShipmentLabelTemplateData.mock.calls[0][0];
        expect(args).toHaveProperty('routingRefs');
        expect(args.routingRefs).toEqual(expect.objectContaining({
            collection_location: null,
            partner: null,
            route_chain_accounts: expect.any(Map),
        }));
    });

    it('resolves collection location and partner via the existing repositories/services', async () => {
        setupBaseMocks({
            collection_location_id: COLLECTION_LOCATION_ID,
            // Typed partner hop on the route_chain is the only routing
            // truth for partner refs.
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        });

        locationsRepository.findById.mockResolvedValueOnce({
            _id: COLLECTION_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: 'فرع دمشق',
            destination_id: TO_CITY_ID,
        });
        partnersService.getPartnerById.mockImplementationOnce(async () => ({
            _id: PARTNER_ID,
            name: 'Damascus Express',
        }));

        await shipmentsService.generateLabels(SHIPMENT_ID, { regenerate: true, generated_by: GENERATED_BY });

        const refs = buildShipmentLabelTemplateData.mock.calls[0][0].routingRefs;
        expect(refs.collection_location).toEqual({
            id: COLLECTION_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: 'فرع دمشق',
            destination_id: TO_CITY_ID,
            address_line: null,
            contact_name: null,
            phone_number: null,
            latitude: null,
            longitude: null,
        });
        expect(refs.partner).toEqual({ id: PARTNER_ID, name: 'Damascus Express' });
        // The same loader is used by the detail view — locations repo
        // called with the raw collection_location_id; partners service
        // called with the partner_id resolved from the typed partner hop.
        expect(locationsRepository.findById).toHaveBeenCalledWith(COLLECTION_LOCATION_ID);
        expect(partnersService.getPartnerById).toHaveBeenCalledWith({ id: PARTNER_ID });
    });

    it('resolves route_chain hop accounts and surfaces a Map keyed by account_id', async () => {
        setupBaseMocks({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'completed' },
                    { index: 1, type: 'account', account_id: HOP_ACCOUNT_B, status: 'pending' },
                ],
            },
        });

        accountsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === HOP_ACCOUNT_A) return { _id: HOP_ACCOUNT_A, name: 'Origin Logistics' };
            if (String(id) === HOP_ACCOUNT_B) return { _id: HOP_ACCOUNT_B, name: 'Destination Logistics' };
            return null;
        });

        await shipmentsService.generateLabels(SHIPMENT_ID, { regenerate: true, generated_by: GENERATED_BY });

        const refs = buildShipmentLabelTemplateData.mock.calls[0][0].routingRefs;
        expect(refs.route_chain_accounts).toBeInstanceOf(Map);
        expect(refs.route_chain_accounts.get(HOP_ACCOUNT_A)).toEqual({
            id: HOP_ACCOUNT_A,
            name: 'Origin Logistics',
        });
        expect(refs.route_chain_accounts.get(HOP_ACCOUNT_B)).toEqual({
            id: HOP_ACCOUNT_B,
            name: 'Destination Logistics',
        });
    });

    it('runs the routing-ref resolver once per shipment and shares it across packages', async () => {
        setupBaseMocks(
            {
                package_count: 3,
                collection_location_id: COLLECTION_LOCATION_ID,
            },
            {
                packages: [
                    { _id: PACKAGE_ID, package_tracking_id: '123456789012-01', package_index: 1 },
                    { _id: '507f1f77bcf86cd799439201', package_tracking_id: '123456789012-02', package_index: 2 },
                    { _id: '507f1f77bcf86cd799439202', package_tracking_id: '123456789012-03', package_index: 3 },
                ],
            }
        );
        locationsRepository.findById.mockResolvedValueOnce({
            _id: COLLECTION_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: null,
            destination_id: TO_CITY_ID,
        });

        await shipmentsService.generateLabels(SHIPMENT_ID, { regenerate: true, generated_by: GENERATED_BY });

        // Exactly one location lookup despite three pages — the resolver
        // runs once per shipment, not once per package.
        expect(locationsRepository.findById).toHaveBeenCalledTimes(1);
        // All three template-data calls received the same routingRefs ref.
        expect(buildShipmentLabelTemplateData).toHaveBeenCalledTimes(3);
        const callArgs = buildShipmentLabelTemplateData.mock.calls.map((c) => c[0]);
        const firstRefs = callArgs[0].routingRefs;
        for (const args of callArgs) {
            expect(args.routingRefs).toBe(firstRefs);
        }
    });

    it('still passes routingRefs (with null/empty entries) when the shipment has no routing data', async () => {
        setupBaseMocks();

        await shipmentsService.generateLabels(SHIPMENT_ID, { regenerate: true, generated_by: GENERATED_BY });

        const refs = buildShipmentLabelTemplateData.mock.calls[0][0].routingRefs;
        expect(refs.collection_location).toBeNull();
        expect(refs.partner).toBeNull();
        expect(refs.route_chain_accounts).toBeInstanceOf(Map);
        expect(refs.route_chain_accounts.size).toBe(0);
        // No side-document reads when nothing to look up.
        expect(locationsRepository.findById).not.toHaveBeenCalled();
        expect(partnersService.getPartnerById).not.toHaveBeenCalled();
        expect(accountsRepository.findById).not.toHaveBeenCalled();
    });
});

// The unique compound index `{shipment_id, version, shipment_package_id}`
// can reject `insertManyForVersion` with a Mongo duplicate-key error
// when a concurrent generator races to the same version slot. The
// service must translate the duplicate-key at the write boundary to
// the existing typed `shipment_label_generation_failed` domain error
// so the outer catch routes it through its typed re-throw list and
// never embeds raw Mongo text into a `shipment_label_generation_failed:<message>`
// wrapper.
describe('generateLabels — duplicate-key translation at insertManyForVersion', () => {
    function buildDuplicateKeyError({ withCode = true } = {}) {
        const message =
            'E11000 duplicate key error collection: shanoo.shipment_labels ' +
            'index: shipment_id_1_version_1_shipment_package_id_1 ' +
            'dup key: { shipment_id: ObjectId(\'507f1f77bcf86cd799439100\'), version: 1, shipment_package_id: ObjectId(\'507f1f77bcf86cd799439200\') }';
        const err = new Error(message);
        if (withCode) {
            err.code = 11000;
            err.name = 'MongoServerError';
            err.keyPattern = { shipment_id: 1, version: 1, shipment_package_id: 1 };
        }
        return err;
    }

    it('translates a code:11000 duplicate-key on insertManyForVersion to bare shipment_label_generation_failed (no prefix-embed)', async () => {
        setupBaseMocks();
        shipmentLabelsRepository.insertManyForVersion.mockRejectedValueOnce(buildDuplicateKeyError());

        let thrown;
        try {
            await shipmentsService.generateLabels(SHIPMENT_ID, {
                regenerate: true,
                generated_by: GENERATED_BY,
            });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeDefined();
        // Exact bare typed string — NOT the prefix-embedded form
        // `shipment_label_generation_failed:E11000 ...`.
        expect(thrown.message).toBe('shipment_label_generation_failed');
        // No raw Mongo text leaks into the typed error.
        expect(thrown.message).not.toMatch(/E11000/);
        expect(thrown.message).not.toMatch(/duplicate key/);
        expect(thrown.message).not.toMatch(/shipment_id_1_version_1_shipment_package_id_1/);
        expect(thrown.message).not.toMatch(/ObjectId\(/);
    });

    it('translates a message-only duplicate-key shape on insertManyForVersion the same way', async () => {
        setupBaseMocks();
        shipmentLabelsRepository.insertManyForVersion.mockRejectedValueOnce(
            buildDuplicateKeyError({ withCode: false })
        );

        let thrown;
        try {
            await shipmentsService.generateLabels(SHIPMENT_ID, {
                regenerate: true,
                generated_by: GENERATED_BY,
            });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeDefined();
        expect(thrown.message).toBe('shipment_label_generation_failed');
    });

    it('does not translate non-duplicate-key insertManyForVersion errors', async () => {
        setupBaseMocks();
        const unrelated = new Error('database_unavailable');
        shipmentLabelsRepository.insertManyForVersion.mockRejectedValueOnce(unrelated);

        let thrown;
        try {
            await shipmentsService.generateLabels(SHIPMENT_ID, {
                regenerate: true,
                generated_by: GENERATED_BY,
            });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeDefined();
        // Falls through the outer catch and is wrapped with the
        // existing `shipment_label_generation_failed:<message>` form
        // (unchanged behavior for unrelated errors).
        expect(thrown.message).toMatch(/^shipment_label_generation_failed/);
        expect(thrown.message).toContain('database_unavailable');
    });
});
