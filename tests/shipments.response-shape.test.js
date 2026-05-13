// Phase 2 focused response-shape tests.
//
// Verifies that:
//   - `formatShipment` (used by create / detail / assignment responses)
//     surfaces `route_chain` and `partner_id` and never emits
//     `planned_account_id`.
//   - The route_chain output never includes the backend product policy
//     constant (no `route_chain.max_hops`).
//
// We require the controller's exports indirectly through Node module
// resolution — the controller does not export `formatShipment`, so we
// exercise its shape via the public createShipment handler with mocked
// services. That keeps the test focused on the response shape contract.

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    listShipments: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentViewById: jest.fn(),
    resolveShipmentNextAction: jest.fn().mockReturnValue(null),
}));

jest.mock('../src/utils/responseMessages', () => ({
    mapReadableMessage: (key) => key,
}));

jest.mock('../src/utils/locale', () => ({
    resolveLocale: () => 'en',
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsController = require('../src/modules/shipments/shipments.controller');

function buildResponse() {
    let statusCode = null;
    let body = null;
    return {
        status(code) { statusCode = code; return this; },
        json(payload) { body = payload; return this; },
        get statusCode() { return statusCode; },
        get body() { return body; },
    };
}

describe('formatShipment response shape — Phase 2 route_chain + partner_id', () => {
    it('returns route_chain + partner_id and NEVER emits planned_account_id (create handler)', async () => {
        shipmentsService.createShipment.mockResolvedValue({
            shipment: {
                _id: 'shp_1',
                tracking_id: '111122223333',
                sender: { name: 'S', phone: '+963900000001' },
                recipient: { name: 'R', phone: '+963900000002' },
                from_city_id: 'city_a',
                to_city_id: 'city_b',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                pickup_location_id: null,
                area: 'Mezzeh',
                package_type_id: 'pkg_1',
                package_count: 1,
                is_cod: false,
                fulfillment_type: 'network',
                origin_account_id: 'acc_origin',
                current_account_id: null,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: 'acc_hop_a', status: 'active' },
                        { index: 1, type: 'account', account_id: 'acc_hop_b', status: 'pending' },
                    ],
                },
                partner_id: 'partner_1',
                current_status: 'created',
                created_by: 'user_1',
            },
            packages: [{ package_index: 1, package_tracking_id: '111122223333-01' }],
        });

        const req = { user: { user_id: 'user_1' }, account: { _id: 'acc_origin', account_type: 'customer' } };
        const res = buildResponse();
        await shipmentsController.createShipment(req, res, () => {});

        expect(res.statusCode).toBe(201);
        const data = res.body.data;

        // Affirmative: route_chain + partner_id surfaced.
        expect(data.route_chain).toEqual({
            hops: [
                { index: 0, type: 'account', account_id: 'acc_hop_a', status: 'active' },
                { index: 1, type: 'account', account_id: 'acc_hop_b', status: 'pending' },
            ],
        });
        expect(data.partner_id).toBe('partner_1');

        // Negative: planned_account_id MUST NOT appear in any response.
        expect(Object.prototype.hasOwnProperty.call(data, 'planned_account_id')).toBe(false);

        // The backend product policy hop limit must not leak into the
        // response. Only `hops` is exposed.
        expect(Object.keys(data.route_chain)).toEqual(['hops']);
        expect(data.route_chain.max_hops).toBeUndefined();
    });

    it('preserves typed location-hop refs (account_id + location_id) and never carries partner_id on a location hop', async () => {
        shipmentsService.createShipment.mockResolvedValue({
            shipment: {
                _id: 'shp_loc',
                tracking_id: '111122223340',
                sender: { name: 'S', phone: '+963900000001' },
                recipient: { name: 'R', phone: '+963900000002' },
                from_city_id: 'city_a',
                to_city_id: 'city_b',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                pickup_location_id: null,
                package_type_id: 'pkg_1',
                package_count: 1,
                is_cod: false,
                fulfillment_type: 'network',
                origin_account_id: 'acc_origin',
                current_account_id: null,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: 'acc_hop_a', status: 'pending' },
                        { index: 1, type: 'location', account_id: 'acc_loc_owner', location_id: 'loc_dest', status: 'pending' },
                    ],
                },
                partner_id: null,
                current_status: 'created',
                created_by: 'user_1',
            },
            packages: [],
        });

        const req = { user: { user_id: 'user_1' }, account: { _id: 'acc_origin', account_type: 'customer' } };
        const res = buildResponse();
        await shipmentsController.createShipment(req, res, () => {});

        const data = res.body.data;
        expect(data.route_chain).toEqual({
            hops: [
                { index: 0, type: 'account', account_id: 'acc_hop_a', status: 'pending' },
                {
                    index: 1,
                    type: 'location',
                    account_id: 'acc_loc_owner',
                    location_id: 'loc_dest',
                    status: 'pending',
                },
            ],
        });
        // Per-type ref discipline: location hop must NOT carry partner_id;
        // account hop must NOT carry location_id or partner_id.
        const accountHop = data.route_chain.hops[0];
        const locationHop = data.route_chain.hops[1];
        expect(Object.prototype.hasOwnProperty.call(accountHop, 'location_id')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(accountHop, 'partner_id')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(locationHop, 'partner_id')).toBe(false);
    });

    it('preserves typed partner-hop ref (partner_id) and never carries account_id or location_id on a partner hop', async () => {
        shipmentsService.createShipment.mockResolvedValue({
            shipment: {
                _id: 'shp_p',
                tracking_id: '111122223341',
                sender: { name: 'S', phone: '+963900000001' },
                recipient: { name: 'R', phone: '+963900000002' },
                from_city_id: 'city_a',
                to_city_id: 'city_b',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                pickup_location_id: null,
                package_type_id: 'pkg_1',
                package_count: 1,
                is_cod: false,
                fulfillment_type: 'network',
                origin_account_id: 'acc_origin',
                current_account_id: null,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: 'acc_hop_a', status: 'pending' },
                        { index: 1, type: 'partner', partner_id: 'partner_dest', status: 'pending' },
                    ],
                },
                // Typed partner-hop shipments persist top-level partner_id
                // as null — typed partner hops are the only routing truth.
                partner_id: null,
                current_status: 'created',
                created_by: 'user_1',
            },
            packages: [],
        });

        const req = { user: { user_id: 'user_1' }, account: { _id: 'acc_origin', account_type: 'customer' } };
        const res = buildResponse();
        await shipmentsController.createShipment(req, res, () => {});

        const data = res.body.data;
        expect(data.route_chain).toEqual({
            hops: [
                { index: 0, type: 'account', account_id: 'acc_hop_a', status: 'pending' },
                { index: 1, type: 'partner', partner_id: 'partner_dest', status: 'pending' },
            ],
        });
        // Top-level partner_id stays null; the partner_id is on the typed hop.
        expect(data.partner_id).toBeNull();
        const partnerHop = data.route_chain.hops[1];
        expect(Object.prototype.hasOwnProperty.call(partnerHop, 'account_id')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(partnerHop, 'location_id')).toBe(false);
    });

    it('emits an empty hops array when no account-backed routing exists, with partner_id null', async () => {
        shipmentsService.createShipment.mockResolvedValue({
            shipment: {
                _id: 'shp_2',
                tracking_id: '111122223334',
                sender: { name: 'S', phone: '+963900000001' },
                recipient: { name: 'R', phone: '+963900000002' },
                from_city_id: 'city_a',
                to_city_id: 'city_b',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                pickup_location_id: null,
                area: 'Mezzeh',
                package_type_id: 'pkg_1',
                package_count: 1,
                is_cod: false,
                fulfillment_type: 'private',
                origin_account_id: 'acc_origin',
                current_account_id: null,
                route_chain: { hops: [] },
                partner_id: null,
                current_status: 'created',
                created_by: 'user_1',
            },
            packages: [],
        });

        const req = { user: { user_id: 'user_1' }, account: { _id: 'acc_origin', account_type: 'customer' } };
        const res = buildResponse();
        await shipmentsController.createShipment(req, res, () => {});

        const data = res.body.data;
        expect(data.route_chain).toEqual({ hops: [] });
        expect(data.partner_id).toBeNull();
        expect(Object.prototype.hasOwnProperty.call(data, 'planned_account_id')).toBe(false);
    });
});

describe('detail (per-shipment GET) response shape — Phase 2 route_chain + partner_id', () => {
    // GET /shipments/:id goes through `formatShipment`, which is the
    // canonical raw shipment response shape. The product Shipment Detail
    // page (`getShipmentDetailView`) is a separate curated user-facing
    // view and intentionally does NOT echo internal routing fields; it
    // is unaffected by the Phase 2 routing surface and not asserted here.
    it('GET /shipments/:id emits route_chain + partner_id, excludes planned_account_id, and never exposes route_chain.max_hops', async () => {
        shipmentsService.getShipmentById.mockResolvedValue({
            shipment: {
                _id: 'shp_detail',
                tracking_id: '111122223336',
                sender: { name: 'S', phone: '+963900000001' },
                recipient: { name: 'R', phone: '+963900000002' },
                from_city_id: 'city_a',
                to_city_id: 'city_b',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                pickup_location_id: null,
                area: 'Mezzeh',
                package_type_id: 'pkg_1',
                package_count: 1,
                is_cod: false,
                fulfillment_type: 'network',
                origin_account_id: 'acc_origin',
                current_account_id: 'acc_origin',
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: 'acc_hop_a', status: 'pending' }],
                },
                partner_id: 'partner_detail',
                current_status: 'created',
                current_holder: { holder_type: 'account', account_id: 'acc_origin' },
                created_by: 'user_1',
            },
            packages: [],
        });

        const req = { params: { id: 'shp_detail' }, account: { _id: 'acc_origin' } };
        const res = buildResponse();
        await shipmentsController.getShipmentById(req, res, () => {});

        expect(res.statusCode).toBe(200);
        const data = res.body.data;

        // Detail-style response must surface route_chain and partner_id.
        expect(data.route_chain).toEqual({
            hops: [{ index: 0, type: 'account', account_id: 'acc_hop_a', status: 'pending' }],
        });
        expect(data.partner_id).toBe('partner_detail');

        // planned_account_id MUST NOT appear anywhere in the response.
        const serialized = JSON.stringify(data);
        expect(serialized).not.toContain('planned_account_id');

        // Backend product-policy hop limit must not leak.
        expect(Object.keys(data.route_chain)).toEqual(['hops']);
        expect(data.route_chain.max_hops).toBeUndefined();
    });
});

describe('controller error mapping — planned-account branch is gone', () => {
    it('does not retain a shipment_planned_account_context_mismatch handler in generateLabels', () => {
        // The controller previously had a special 403 mapping for
        // `shipment_planned_account_context_mismatch`. Phase 2 review
        // removes that branch entirely (no source code throws this any
        // more). Read the controller source to assert the branch is
        // gone — this is a structural contract check, not a behavior
        // round-trip.
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(
            path.join(__dirname, '..', 'src', 'modules', 'shipments', 'shipments.controller.js'),
            'utf8'
        );
        expect(source).not.toContain('shipment_planned_account_context_mismatch');
        expect(source).not.toContain('shipmentPlannedAccount');
    });
});

describe('list response shape — Phase 2 route_chain + partner_id', () => {
    it('emits route_chain + partner_id per row and NEVER emits planned_account_id', async () => {
        shipmentsService.listShipments.mockResolvedValue({
            items: [{
                _id: 'shp_3',
                tracking_id: '111122223335',
                sender: { name: 'S', phone: '+963900000001' },
                recipient: { name: 'R', phone: '+963900000002' },
                from_city_id: 'city_a',
                to_city_id: 'city_b',
                package_count: 1,
                current_status: 'in_transit',
                fulfillment_type: 'network',
                origin_account_id: 'acc_origin',
                current_account_id: 'acc_hop_a',
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: 'acc_hop_a', status: 'active' }],
                },
                partner_id: null,
                current_holder: { holder_type: 'account', account_id: 'acc_hop_a' },
                created_at: new Date().toISOString(),
            }],
            pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
        });

        const req = { account: { _id: 'acc_origin' }, query: {} };
        const res = buildResponse();
        await shipmentsController.listShipments(req, res, () => {});

        const row = res.body.data[0];
        expect(row.route_chain).toEqual({
            hops: [{ index: 0, type: 'account', account_id: 'acc_hop_a', status: 'active' }],
        });
        expect(row.partner_id).toBeNull();
        expect(Object.prototype.hasOwnProperty.call(row, 'planned_account_id')).toBe(false);
    });
});
