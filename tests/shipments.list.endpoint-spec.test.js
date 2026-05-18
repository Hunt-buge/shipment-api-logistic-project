const express = require('express');
const request = require('supertest');

let mockAccountContext;
let mockCapabilityFailure = null;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) {
        return res.status(400).json({ message: 'no_account_context' });
    }
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    next();
});

// Real requireCapability — exercises the actual capability matrix lookup so
// the capability matrix and the route guard cannot drift apart.
jest.unmock('../src/middleware/requireCapability');

// requireOperatorAdmin is no longer in the GET /shipments middleware chain
// for the production read path, but other routes in the file still use it.
jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => {
    if (mockCapabilityFailure === 'operator-admin-deny') {
        return res.status(403).json({ message: 'forbidden' });
    }
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    generateLabels: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentByTrackingId: jest.fn(),
    listShipments: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

function setAccountContext(account_type, role) {
    mockAccountContext = {
        account: {
            _id: '507f1f77bcf86cd799439500',
            name: `${account_type} test`,
            account_type,
            is_active: true,
        },
        activeMembership: {
            _id: '507f1f77bcf86cd799439501',
            role,
        },
    };
}

describe('GET /shipments — capability-based authorization (shipments.view)', () => {
    const app = buildApp();

    beforeEach(() => {
        mockAccountContext = null;
        mockCapabilityFailure = null;
        jest.clearAllMocks();

        shipmentsService.listShipments.mockResolvedValue({
            items: [],
            pagination: { page: 1, limit: 20, total: 0, total_pages: 1 },
        });
    });

    test.each([
        ['customer', 'admin'],
        ['customer', 'operations'],
        ['logistics', 'admin'],
        ['logistics', 'operations'],
    ])('allows %s/%s', async (account_type, role) => {
        setAccountContext(account_type, role);
        const response = await request(app).get('/shipments');
        expect(response.status).toBe(200);
        expect(shipmentsService.listShipments).toHaveBeenCalled();
    });

    test.each([
        ['customer', 'driver'],
        ['logistics', 'driver'],
    ])('denies %s/%s drivers', async (account_type, role) => {
        setAccountContext(account_type, role);
        const response = await request(app).get('/shipments');
        expect(response.status).toBe(403);
        expect(shipmentsService.listShipments).not.toHaveBeenCalled();
    });

    test.each([
        ['operator', 'admin'],
        ['operator', 'operations'],
        ['operator', 'driver'],
    ])('denies %s/%s', async (account_type, role) => {
        setAccountContext(account_type, role);
        const response = await request(app).get('/shipments');
        expect(response.status).toBe(403);
        expect(shipmentsService.listShipments).not.toHaveBeenCalled();
    });

    it('rejects requests without account context', async () => {
        mockAccountContext = null;
        const response = await request(app).get('/shipments');
        expect(response.status).toBe(400);
        expect(shipmentsService.listShipments).not.toHaveBeenCalled();
    });
});

describe('GET /shipments — list contract for the production list view', () => {
    const app = buildApp();

    beforeEach(() => {
        setAccountContext('customer', 'operations');
        mockCapabilityFailure = null;
        jest.clearAllMocks();

        shipmentsService.listShipments.mockResolvedValue({
            items: [
                {
                    _id: '507f1f77bcf86cd799439030',
                    tracking_id: '123456789012',
                    package_count: 2,
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'location',
                        account_id: { _id: '507f1f77bcf86cd799439099', name: 'Lawazim' },
                        location_id: {
                            _id: '507f1f77bcf86cd799439024',
                            name: 'Damascus Warehouse',
                            name_ar: 'مستودع دمشق',
                        },
                        user_id: null,
                    },
                    active_assignment: null,
                    fulfillment_type: 'network',
                    origin_account_id: '507f1f77bcf86cd799439012',
                    current_account_id: '507f1f77bcf86cd799439088',
                    route_chain: {
                        hops: [{ index: 0, type: 'account', account_id: '507f1f77bcf86cd799439099', status: 'pending' }],
                    },
                    partner_id: null,
                    collection_location_id: '507f1f77bcf86cd799439024',
                    status_reason_code: 'handover_confirmed',
                    last_event_at: new Date('2026-01-01T02:00:00.000Z'),
                    sender: { name: 'Layla Sender', phone: '+963900111222', company_name: 'Acme' },
                    recipient: { name: 'Omar Recipient', phone: '+963900333444', company_name: null },
                    from_city_id: {
                        _id: '507f1f77bcf86cd799439020',
                        name: 'Damascus',
                        name_ar: 'دمشق',
                    },
                    to_city_id: {
                        _id: '507f1f77bcf86cd799439021',
                        name: 'Aleppo',
                        name_ar: 'حلب',
                    },
                    created_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            ],
            pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
        });
    });

    it('returns rows with display fields the portal list needs (no per-row detail fetch)', async () => {
        const response = await request(app).get('/shipments');
        expect(response.status).toBe(200);

        const row = response.body.data[0];
        expect(row).toMatchObject({
            id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
            // Backend-owned lifecycle status DisplayValue. The list never
            // emits the raw enum; the portal renders `.label` verbatim.
            current_status: { key: 'shipment.status.in_transit', label: 'In Transit' },
            sender: { name: 'Layla Sender', phone: '+963900111222' },
            recipient: { name: 'Omar Recipient', phone: '+963900333444' },
            from_city: { id: '507f1f77bcf86cd799439020', name: 'Damascus', name_ar: 'دمشق' },
            to_city: { id: '507f1f77bcf86cd799439021', name: 'Aleppo', name_ar: 'حلب' },
            current_holder: {
                holder_type: 'location',
                // Populated holder refs are flattened back to string IDs in
                // the response body, and the list view receives a single
                // `display_name` so it never has to render the generic
                // word "Account" / "Location".
                account_id: '507f1f77bcf86cd799439099',
                location_id: '507f1f77bcf86cd799439024',
                display_name: 'Damascus Warehouse',
            },
        });
        expect(row.last_event_at).toBeTruthy();
        expect(response.body.pagination).toEqual({
            page: 1,
            limit: 20,
            total: 1,
            total_pages: 1,
        });
    });

    it('emits current_status as a backend DisplayValue and never the raw enum string', async () => {
        const response = await request(app).get('/shipments');
        expect(response.status).toBe(200);
        const { current_status } = response.body.data[0];
        expect(typeof current_status).toBe('object');
        expect(current_status).toEqual({ key: 'shipment.status.in_transit', label: 'In Transit' });
        expect(current_status).not.toBe('in_transit');
    });

    it('resolves the current_status label from the backend dictionary for the Arabic locale', async () => {
        const response = await request(app)
            .get('/shipments')
            .set('Accept-Language', 'ar');
        expect(response.status).toBe(200);
        expect(response.body.data[0].current_status).toEqual({
            key: 'shipment.status.in_transit',
            label: 'قيد النقل',
        });
    });

    it('forwards lifecycle filter, to_city_id, single search query and pagination', async () => {
        const response = await request(app)
            .get('/shipments')
            .query({
                current_status: 'created,awaiting_pickup',
                to_city_id: '507f1f77bcf86cd799439021',
                q: 'Layla',
                page: '2',
                limit: '10',
            });

        expect(response.status).toBe(200);
        expect(shipmentsService.listShipments).toHaveBeenCalledWith(
            expect.objectContaining({
                current_status: 'created,awaiting_pickup',
                to_city_id: '507f1f77bcf86cd799439021',
                q: 'Layla',
                page: '2',
                limit: '10',
            })
        );
    });

    it('rejects oversized search query', async () => {
        const long = 'x'.repeat(101);
        const response = await request(app).get('/shipments').query({ q: long });
        expect(response.status).toBe(400);
        expect(shipmentsService.listShipments).not.toHaveBeenCalled();
    });

    it('rejects current_status with an unknown value (validates each comma part)', async () => {
        const response = await request(app)
            .get('/shipments')
            .query({ current_status: 'created,not_a_real_status' });
        expect(response.status).toBe(400);
        expect(shipmentsService.listShipments).not.toHaveBeenCalled();
    });
});

describe('GET /shipments — list scoping (visibility_account_id)', () => {
    const app = buildApp();

    beforeEach(() => {
        setAccountContext('customer', 'operations');
        mockCapabilityFailure = null;
        jest.clearAllMocks();

        shipmentsService.listShipments.mockResolvedValue({
            items: [],
            pagination: { page: 1, limit: 20, total: 0, total_pages: 1 },
        });
    });

    it('injects visibility_account_id from req.account._id (controller-side)', async () => {
        const response = await request(app).get('/shipments');
        expect(response.status).toBe(200);
        expect(shipmentsService.listShipments).toHaveBeenCalledWith(
            expect.objectContaining({
                visibility_account_id: mockAccountContext.account._id,
            })
        );
    });

    it('strips any client-supplied visibility_account_id from the query', async () => {
        const otherAccount = '507f1f77bcf86cd799439999';
        const response = await request(app)
            .get('/shipments')
            .query({ visibility_account_id: otherAccount });

        expect(response.status).toBe(200);
        const callArg = shipmentsService.listShipments.mock.calls[0][0];
        expect(callArg.visibility_account_id).toBe(mockAccountContext.account._id);
        expect(callArg.visibility_account_id).not.toBe(otherAccount);
    });

    it('preserves client-supplied account-id filters but they only narrow inside scope', async () => {
        // The controller passes account-id filters straight to the service
        // and on to the repository's $and. The query helper has been unit
        // tested to confirm visibility scoping remains in force.
        const otherAccount = '507f1f77bcf86cd799439999';
        const response = await request(app)
            .get('/shipments')
            .query({
                origin_account_id: otherAccount,
                current_account_id: otherAccount,
            });

        expect(response.status).toBe(200);
        const callArg = shipmentsService.listShipments.mock.calls[0][0];
        // Filters are forwarded as the user supplied them...
        expect(callArg.origin_account_id).toBe(otherAccount);
        expect(callArg.current_account_id).toBe(otherAccount);
        // ...but visibility is still injected from the active account.
        expect(callArg.visibility_account_id).toBe(mockAccountContext.account._id);
    });
});
