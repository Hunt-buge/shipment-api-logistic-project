// GET /shipments/:id/view — account-scoped read-only product Shipment
// Detail view. Locks in the strict-standing visibility rule and capability
// gate; standing comes from origin_account_id / current_account_id /
// planned_account_id only. current_holder.account_id is NOT a visibility
// source for this endpoint, and the network+request_pickup broad-read
// exception used by the public tracking endpoint does NOT apply here.

const express = require('express');
const request = require('supertest');

let mockAccountContext;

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
// the matrix and the route guard cannot drift apart.
jest.unmock('../src/middleware/requireCapability');

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());
jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    generateLabels: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentByTrackingId: jest.fn(),
    getShipmentViewById: jest.fn(),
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

const ACTIVE_ACCOUNT = '507f1f77bcf86cd799439500';
const OTHER_ACCOUNT = '507f1f77bcf86cd799439999';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';

function setAccountContext(account_type, role, accountId = ACTIVE_ACCOUNT) {
    mockAccountContext = {
        account: {
            _id: accountId,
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

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        package_count: 2,
        current_status: 'in_transit',
        sender: { name: 'Layla Sender', phone: '+963900111222', company_name: 'Acme' },
        recipient: { name: 'Omar Recipient', phone: '+963900333444' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        from_city_name: 'Damascus',
        to_city_name: 'Aleppo',
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        area: 'Mezzeh',
        address: 'Building 14, Apt 3',
        is_cod: true,
        cod_amount: 50000,
        reference_number: 'REF-1',
        fulfillment_type: 'network',
        origin_account_id: OTHER_ACCOUNT,
        current_account_id: OTHER_ACCOUNT,
        planned_account_id: OTHER_ACCOUNT,
        last_event_at: new Date('2026-01-01T02:00:00Z'),
        current_holder: {
            holder_type: 'location',
            account_id: OTHER_ACCOUNT,
            location_id: '507f1f77bcf86cd799439024',
        },
        ...overrides,
    };
}

function setupResolved(shipmentOverrides = {}, holderDisplayName = 'Damascus Warehouse') {
    shipmentsService.getShipmentViewById.mockResolvedValue({
        shipment: buildShipment(shipmentOverrides),
        packages: [],
        holder_display_name: holderDisplayName,
    });
}

describe('GET /shipments/:id/view — capability gating', () => {
    const app = buildApp();

    beforeEach(() => {
        mockAccountContext = null;
        jest.clearAllMocks();
    });

    test.each([
        ['customer', 'admin'],
        ['customer', 'operations'],
        ['logistics', 'admin'],
        ['logistics', 'operations'],
    ])('allows %s/%s', async (account_type, role) => {
        setAccountContext(account_type, role);
        setupResolved({ origin_account_id: ACTIVE_ACCOUNT });
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);
        expect(response.status).toBe(200);
        expect(shipmentsService.getShipmentViewById).toHaveBeenCalled();
    });

    test.each([
        ['customer', 'driver'],
        ['logistics', 'driver'],
        ['operator', 'admin'],
        ['operator', 'operations'],
        ['operator', 'driver'],
    ])('denies %s/%s', async (account_type, role) => {
        setAccountContext(account_type, role);
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);
        expect(response.status).toBe(403);
        expect(shipmentsService.getShipmentViewById).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated requests (no account context)', async () => {
        mockAccountContext = null;
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);
        expect(response.status).toBe(400);
        expect(shipmentsService.getShipmentViewById).not.toHaveBeenCalled();
    });

    it('rejects invalid id format', async () => {
        setAccountContext('customer', 'admin');
        const response = await request(app).get('/shipments/not-an-id/view');
        expect(response.status).toBe(400);
        expect(shipmentsService.getShipmentViewById).not.toHaveBeenCalled();
    });
});

describe('GET /shipments/:id/view — strict-standing visibility', () => {
    const app = buildApp();

    beforeEach(() => {
        setAccountContext('customer', 'operations');
        jest.clearAllMocks();
    });

    test.each([
        ['origin_account_id', { origin_account_id: ACTIVE_ACCOUNT }],
        ['current_account_id', { current_account_id: ACTIVE_ACCOUNT }],
        ['planned_account_id', { planned_account_id: ACTIVE_ACCOUNT }],
    ])('returns Context view when %s matches the active account', async (_field, overrides) => {
        setupResolved(overrides);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.visibility).toBe('context');
        expect(response.body.data.context).toBeDefined();
        expect(response.body.data.context.recipient_name).toBe('Omar Recipient');
        expect(response.body.data.context.recipient_phone).toBe('+963900333444');
        expect(response.body.data.context.sender).toMatchObject({
            name: 'Layla Sender',
            phone: '+963900111222',
            company_name: 'Acme',
        });
        expect(response.body.data.context.current_holder).toMatchObject({
            type: { key: 'holder.location' },
            display_name: 'Damascus Warehouse',
        });
        expect(response.body.data.context.delivery_address).toBe('Mezzeh, Building 14, Apt 3');
        expect(response.body.data.context.cod_amount).toBe(50000);
        expect(response.body.data.context.reference_number).toBe('REF-1');
        // Detail view never lists per-package rows.
        expect(response.body.data.context.packages).toBeUndefined();
        // Should never leak internal account ids.
        expect(JSON.stringify(response.body.data)).not.toContain(OTHER_ACCOUNT);
    });

    it('returns 404 with no detail payload when none of origin/current/planned match', async () => {
        // Non-standing accounts must NOT receive Base View data from the
        // portal detail endpoint. Returning Base View here would turn the
        // endpoint into an existence/progress oracle for any internal id.
        // The public tracking endpoint is the only surface that returns a
        // Base View, and it requires a tracking_id.
        setupResolved({
            origin_account_id: OTHER_ACCOUNT,
            current_account_id: OTHER_ACCOUNT,
            planned_account_id: OTHER_ACCOUNT,
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
        expect(response.body.message_key).toBe('validation.shipment_not_found');
        // No leakage: tracking, route, status, package_count must NOT be
        // returned to non-standing callers.
        expect(response.body.data).toBeUndefined();
        expect(JSON.stringify(response.body)).not.toContain('123456789012');
        expect(JSON.stringify(response.body)).not.toContain('Damascus');
        expect(JSON.stringify(response.body)).not.toContain('Aleppo');
    });

    it('returns 404 when current_holder.account_id matches but no standing field does', async () => {
        // Custody is operational, not list/detail standing. The detail
        // page must NOT grant access just because the active account is
        // currently holding the shipment, and it must not leak Base View
        // either.
        setupResolved({
            origin_account_id: OTHER_ACCOUNT,
            current_account_id: OTHER_ACCOUNT,
            planned_account_id: OTHER_ACCOUNT,
            current_holder: {
                holder_type: 'account',
                account_id: ACTIVE_ACCOUNT,
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
        expect(response.body.data).toBeUndefined();
    });

    it('does NOT apply the network+request_pickup broad-read exception', async () => {
        // The /by-tracking endpoint grants context to any operator/logistics
        // account on a network+request_pickup shipment so a facility can
        // identify a package handed in by a customer driver. The detail
        // page must NOT inherit that exception — and must NOT return any
        // Base View data either.
        setAccountContext('logistics', 'admin');
        setupResolved({
            origin_account_id: OTHER_ACCOUNT,
            current_account_id: OTHER_ACCOUNT,
            planned_account_id: OTHER_ACCOUNT,
            fulfillment_type: 'network',
            handover_method: 'request_pickup',
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
        expect(response.body.data).toBeUndefined();
    });

    it('returns 404 with the same shape when the shipment does not exist (no probing oracle)', async () => {
        shipmentsService.getShipmentViewById.mockResolvedValue(null);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
        expect(response.body.message_key).toBe('validation.shipment_not_found');
        expect(response.body.data).toBeUndefined();
    });

    it('emits last_event_at and a holder display_name without leaking holder ids', async () => {
        setupResolved({ origin_account_id: ACTIVE_ACCOUNT });
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.body.data.last_event_at).toBeTruthy();
        expect(response.body.data.context.current_holder.display_name).toBe('Damascus Warehouse');
        expect(response.body.data.context.current_holder.account_id).toBeUndefined();
        expect(response.body.data.context.current_holder.location_id).toBeUndefined();
        expect(response.body.data.context.current_holder.user_id).toBeUndefined();
        expect(response.body.data.context.current_holder.partner_id).toBeUndefined();
    });
});
