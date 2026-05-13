// GET /shipments/:id/view — account-scoped read-only product Shipment
// Detail view. Locks in the strict-standing visibility rule;
// standing comes from origin_account_id / current_account_id / a
// non-cancelled `route_chain.hops[].account_id` only. current_holder
// .account_id, partner_id, and the network+request_pickup broad-read
// exception used by the public tracking endpoint do NOT apply here.
//
// Route-level role gate is requireAccountRoles(['admin','operations','driver'])
// (matches /shipments/by-tracking/:tracking_id). Drivers can reach this
// endpoint when they have account standing — they see Confirm Pickup as
// their next_action when eligible. Drivers without standing get 404 from
// the controller, just like any other non-standing caller.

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
    resolveShipmentNextAction: jest.fn(),
    performPickupAction: jest.fn(),
    // Scan / Track Action Parity Slice 2 — the controller pre-fetches
    // the driver confirm-delivery run gate before calling
    // `resolveShipmentNextAction`. This mock returns null (non-driver
    // default) so existing tests in this file are unaffected.
    loadDriverConfirmDeliveryRunGate: jest.fn().mockResolvedValue(null),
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
        route_chain: { hops: [] },
        partner_id: null,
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

describe('GET /shipments/:id/view — role and standing gating', () => {
    const app = buildApp();

    beforeEach(() => {
        mockAccountContext = null;
        jest.clearAllMocks();
        // resolveShipmentNextAction is exercised by its own describe block;
        // here we just need a stable default so the formatter doesn't blow
        // up while we focus on the route gate.
        shipmentsService.resolveShipmentNextAction.mockReturnValue(null);
    });

    test.each([
        ['customer', 'admin'],
        ['customer', 'operations'],
        ['customer', 'driver'],
        ['logistics', 'admin'],
        ['logistics', 'operations'],
        ['logistics', 'driver'],
    ])('allows standing %s/%s and reaches the service', async (account_type, role) => {
        setAccountContext(account_type, role);
        setupResolved({ origin_account_id: ACTIVE_ACCOUNT });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(shipmentsService.getShipmentViewById).toHaveBeenCalled();
    });

    test.each([
        // Operator accounts cannot have standing on a customer/logistics
        // shipment by definition; the controller's standing check returns
        // 404 with no detail payload regardless of role.
        ['operator', 'admin'],
        ['operator', 'operations'],
        ['operator', 'driver'],
    ])('denies non-standing %s/%s with 404 and no detail payload', async (account_type, role) => {
        setAccountContext(account_type, role);
        setupResolved({
            origin_account_id: OTHER_ACCOUNT,
            current_account_id: OTHER_ACCOUNT,
            route_chain: { hops: [] },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
        expect(response.body.data).toBeUndefined();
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
        shipmentsService.resolveShipmentNextAction.mockReturnValue(null);
    });

    test.each([
        ['origin_account_id', { origin_account_id: ACTIVE_ACCOUNT }],
        ['current_account_id', { current_account_id: ACTIVE_ACCOUNT }],
        // Non-cancelled route_chain hops grant standing per the v3 routing
        // plan. Pending, active, and completed hops are all valid; cancelled
        // hops are not (covered separately below).
        ['route_chain pending hop', {
            route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE_ACCOUNT, status: 'pending' }] },
        }],
        ['route_chain active hop', {
            route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE_ACCOUNT, status: 'active' }] },
        }],
        ['route_chain completed hop', {
            route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE_ACCOUNT, status: 'completed' }] },
        }],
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

    it('returns 404 with no detail payload when no standing source matches', async () => {
        // Non-standing accounts must NOT receive Base View data from the
        // portal detail endpoint. Returning Base View here would turn the
        // endpoint into an existence/progress oracle for any internal id.
        // The public tracking endpoint is the only surface that returns a
        // Base View, and it requires a tracking_id.
        setupResolved({
            origin_account_id: OTHER_ACCOUNT,
            current_account_id: OTHER_ACCOUNT,
            route_chain: { hops: [] },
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

    it('returns 404 when the active account is ONLY a cancelled route_chain hop (cancelled hops grant nothing)', async () => {
        setupResolved({
            origin_account_id: OTHER_ACCOUNT,
            current_account_id: OTHER_ACCOUNT,
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACTIVE_ACCOUNT, status: 'cancelled' }],
            },
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
        expect(response.body.data).toBeUndefined();
    });

    it('returns 404 when partner_id matches but no other standing source does (partner_id never grants standing)', async () => {
        setupResolved({
            origin_account_id: OTHER_ACCOUNT,
            current_account_id: OTHER_ACCOUNT,
            route_chain: { hops: [] },
            partner_id: ACTIVE_ACCOUNT,
        });

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
        expect(response.body.data).toBeUndefined();
    });

    it('returns 404 when current_holder.account_id matches but no standing field does', async () => {
        // Custody is operational, not list/detail standing. The detail
        // page must NOT grant access just because the active account is
        // currently holding the shipment, and it must not leak Base View
        // either.
        setupResolved({
            origin_account_id: OTHER_ACCOUNT,
            current_account_id: OTHER_ACCOUNT,
            route_chain: { hops: [] },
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
            route_chain: { hops: [] },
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

describe('GET /shipments/:id/view — next_action wiring', () => {
    // Phase 1: the detail response always carries `next_action`. The
    // resolver itself is service-level and tested in isolation; these
    // tests prove the controller passes actor context through and that
    // the resolver result is surfaced under data.next_action.
    const app = buildApp();
    const ADMIN_PICKUP_ACTION = {
        key: 'pickup',
        label: 'Record Pickup',
        endpoint: `/shipments/${SHIPMENT_ID}/actions/pickup`,
        method: 'POST',
        requires: [
            { key: 'driver_user_id', type: 'driver_select', label: 'Picked up by', required: true },
        ],
    };

    beforeEach(() => {
        setAccountContext('customer', 'admin');
        jest.clearAllMocks();
        setupResolved({ origin_account_id: ACTIVE_ACCOUNT });
    });

    it('emits next_action: null by default and never adds available_actions', async () => {
        shipmentsService.resolveShipmentNextAction.mockReturnValue(null);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
        expect(response.body.data.available_actions).toBeUndefined();
    });

    it('surfaces the resolver-produced pickup action descriptor under data.next_action', async () => {
        shipmentsService.resolveShipmentNextAction.mockReturnValue(ADMIN_PICKUP_ACTION);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual(ADMIN_PICKUP_ACTION);
        // Concrete endpoint URL — never a placeholder template.
        expect(response.body.data.next_action.endpoint).toBe(
            `/shipments/${SHIPMENT_ID}/actions/pickup`
        );
    });

    it('passes account, user, userRoles, activeMembership to the resolver', async () => {
        shipmentsService.resolveShipmentNextAction.mockReturnValue(null);

        await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(shipmentsService.resolveShipmentNextAction).toHaveBeenCalledWith(
            expect.objectContaining({
                account: expect.objectContaining({ _id: ACTIVE_ACCOUNT }),
                user: expect.objectContaining({ user_id: expect.any(String) }),
                activeMembership: expect.objectContaining({ role: 'admin' }),
            })
        );
    });
});

describe('GET /shipments/:id/view — driver next_action coverage', () => {
    // These tests prove a standing driver can reach the safe detail
    // endpoint and receive the Confirm Pickup descriptor, while a
    // non-standing driver still gets 404 with no detail payload. The
    // resolver itself is mocked here — its rules are pinned in
    // shipments.actions.pickup.service.test.js.
    const app = buildApp();
    const DRIVER_PICKUP_ACTION = {
        key: 'pickup',
        label: 'Confirm Pickup',
        endpoint: `/shipments/${SHIPMENT_ID}/actions/pickup`,
        method: 'POST',
        requires: [],
    };

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('eligible standing driver receives next_action.label === "Confirm Pickup" with empty requires', async () => {
        setAccountContext('customer', 'driver');
        setupResolved({ origin_account_id: ACTIVE_ACCOUNT });
        shipmentsService.resolveShipmentNextAction.mockReturnValue(DRIVER_PICKUP_ACTION);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toMatchObject({
            key: 'pickup',
            label: 'Confirm Pickup',
            requires: [],
            method: 'POST',
        });
    });

    it('non-standing driver gets 404 with no detail payload (matches non-standing contract)', async () => {
        setAccountContext('customer', 'driver');
        setupResolved({
            origin_account_id: OTHER_ACCOUNT,
            current_account_id: OTHER_ACCOUNT,
            route_chain: { hops: [] },
        });
        shipmentsService.resolveShipmentNextAction.mockReturnValue(null);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(404);
        expect(response.body.data).toBeUndefined();
        // The resolver MUST NOT have been consulted because the controller
        // 404s before formatting the detail envelope when standing fails.
        expect(shipmentsService.resolveShipmentNextAction).not.toHaveBeenCalled();
    });

    it('standing driver who is not the controlling-account driver sees next_action: null (visible detail, not actionable)', async () => {
        // The driver has standing on the shipment (e.g. driver role on
        // the planned account) but is not eligible to pick up — the
        // resolver returns null, so the safe detail still loads but
        // there is no actionable card.
        setAccountContext('customer', 'driver');
        setupResolved({ origin_account_id: ACTIVE_ACCOUNT });
        shipmentsService.resolveShipmentNextAction.mockReturnValue(null);

        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toBeNull();
        expect(shipmentsService.resolveShipmentNextAction).toHaveBeenCalledTimes(1);
    });
});
