// GET /shipments/:id/view — non-mocked next_action resolver integration.
//
// Most detail-view endpoint specs mock shipmentsService.resolveShipmentNextAction
// to pin controller wiring. This file keeps the real shipments service and
// mocks only repositories/middleware so route -> controller -> service resolver
// regressions are caught for account-custody actions.

const express = require('express');
const request = require('supertest');

let mockAccountContext;

jest.mock('../src/middleware/auth.middleware', () => (req, _res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    req.userRoles = [];
    next();
});


jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) {
        return res.status(400).json({ message: 'no_account_context' });
    }
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    req.userRoles = mockAccountContext.userRoles || [];
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (_req, _res, next) => next());
jest.mock('../src/middleware/requireOperatorAdmin', () => (_req, _res, next) => next());

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/accounts/accounts.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/partners/partners.service', () => ({
    getPartnerById: jest.fn(),
}));
jest.mock('../src/modules/users/users.repository', () => ({
    findById: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439801';
const ACCOUNT_B = '507f1f77bcf86cd799439802';
const ACCOUNT_C = '507f1f77bcf86cd799439803';

function setAccountAAdminContext() {
    mockAccountContext = {
        account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
        userRoles: [],
    };
}

function buildHandoverShipment() {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        package_count: 1,
        current_status: 'in_transit',
        sender: { name: 'Sender', phone: '+963900111222' },
        recipient: { name: 'Recipient', phone: '+963900333444' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'network',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_B,
        current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
        route_chain: {
            hops: [
                { index: 0, account_id: ACCOUNT_A, status: 'completed', received_at: new Date('2026-05-04T00:00:00Z') },
                { index: 1, account_id: ACCOUNT_B, status: 'active', received_at: null },
                { index: 2, account_id: ACCOUNT_C, status: 'pending', received_at: null },
            ],
        },
        partner_id: null,
        pickup_location_id: null,
        last_event_at: new Date('2026-05-04T01:00:00Z'),
        created_at: new Date('2026-05-04T00:00:00Z'),
        updated_at: new Date('2026-05-04T01:00:00Z'),
    };
}

describe('GET /shipments/:id/view — real resolver next_action integration', () => {
    const app = buildApp();

    beforeEach(() => {
        jest.clearAllMocks();
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildHandoverShipment());
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('surfaces report_handover for prior accepted custodian when B is active unresolved and C is pending', async () => {
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'report_handover',
            label: 'Report Handover',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-handover`,
            method: 'POST',
            requires: [],
        });
        expect(response.body.data.available_actions).toBeUndefined();
    });
});

// Regression: logistics A creates a shipment whose route_chain has B as
// a pending hop, then records pickup. The resolver must surface
// transfer_to_account for A admin via the detail-view endpoint. Before
// the fix, the create-context defaulted current_account_id to null, so
// post-pickup `isCurrentControllingAccount(A)` returned false and the
// cascade fell through to null.
describe('GET /shipments/:id/view — post-pickup logistics A with B pending hop', () => {
    const app = buildApp();

    function buildLogisticsAPostPickupShipment() {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789013',
            package_count: 1,
            sender: { name: 'Sender', phone: '+963900111222' },
            recipient: { name: 'Recipient', phone: '+963900333444' },
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            delivery_type: 'to_address',
            handover_method: null,
            is_cod: false,
            cod_amount: 0,
            fulfillment_type: 'network',
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            // After the create-time fix, A is the controller.
            current_account_id: ACCOUNT_A,
            // After pickup, current_holder is the driver.
            current_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439055' },
            route_chain: {
                hops: [{ index: 0, account_id: ACCOUNT_B, status: 'pending', received_at: null }],
            },
            partner_id: null,
            pickup_location_id: null,
            last_event_at: new Date('2026-05-04T01:00:00Z'),
            created_at: new Date('2026-05-04T00:00:00Z'),
            updated_at: new Date('2026-05-04T01:00:00Z'),
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        setAccountAAdminContext();
        shipmentsRepository.findById.mockResolvedValue(buildLogisticsAPostPickupShipment());
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
        destinationsRepository.findById.mockResolvedValue({ name: 'City', name_ar: 'City AR' });
        accountsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            name: `Account ${String(id).slice(-3)}`,
        }));
    });

    it('returns transfer_to_account (NOT null, NOT report_handover) for A admin', async () => {
        const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

        expect(response.status).toBe(200);
        expect(response.body.data.next_action).toEqual({
            key: 'transfer_to_account',
            label: 'Handover Shipment',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-account`,
            method: 'POST',
            requires: [],
        });
    });
});