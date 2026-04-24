const express = require('express');
const request = require('supertest');

let mockDenyOperatorAdmin = false;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => {
    if (mockDenyOperatorAdmin) {
        return res.status(403).json({ message: 'forbidden' });
    }

    next();
});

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

describe('GET /shipments list Phase 3 read contract', () => {
    const app = buildApp();

    beforeEach(() => {
        mockDenyOperatorAdmin = false;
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
                        account_id: '507f1f77bcf86cd799439099',
                        location_id: '507f1f77bcf86cd799439024',
                        user_id: null,
                    },
                    active_assignment: {
                        driver_user_id: '507f1f77bcf86cd799439055',
                        account_id: '507f1f77bcf86cd799439099',
                        assignment_type: 'delivery',
                        assigned_by: '507f1f77bcf86cd799439011',
                        assigned_at: new Date('2026-01-01T01:00:00.000Z'),
                    },
                    fulfillment_type: 'network',
                    fulfillment_account_id: '507f1f77bcf86cd799439099',
                    owner_account_id: '507f1f77bcf86cd799439012',
                    operator_account_id: '507f1f77bcf86cd799439088',
                    pickup_location_id: '507f1f77bcf86cd799439024',
                    status_reason_code: 'handover_confirmed',
                    last_transfer_at: new Date('2026-01-01T02:00:00.000Z'),
                    from_city_id: '507f1f77bcf86cd799439020',
                    to_city_id: '507f1f77bcf86cd799439021',
                    created_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            ],
            pagination: {
                page: 1,
                limit: 20,
                total: 1,
                total_pages: 1,
            },
        });
    });

    it('returns list rows with Phase 3 lifecycle and custody fields', async () => {
        const response = await request(app).get('/shipments');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.shipments_fetched');
        expect(response.body.data[0]).toMatchObject({
            id: '507f1f77bcf86cd799439030',
            tracking_id: '123456789012',
            current_status: 'in_transit',
            current_holder: {
                holder_type: 'location',
                account_id: '507f1f77bcf86cd799439099',
                location_id: '507f1f77bcf86cd799439024',
                user_id: null,
            },
            active_assignment: {
                driver_user_id: '507f1f77bcf86cd799439055',
                assignment_type: 'delivery',
            },
            fulfillment_type: 'network',
            fulfillment_account_id: '507f1f77bcf86cd799439099',
            owner_account_id: '507f1f77bcf86cd799439012',
            operator_account_id: '507f1f77bcf86cd799439088',
            pickup_location_id: '507f1f77bcf86cd799439024',
            status_reason_code: 'handover_confirmed',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
        });
        expect(response.body.data[0].last_transfer_at).toBeTruthy();
        expect(response.body.pagination).toEqual({
            page: 1,
            limit: 20,
            total: 1,
            total_pages: 1,
        });
    });

    it('forwards lifecycle-aware filters to service', async () => {
        const response = await request(app)
            .get('/shipments')
            .query({
                tracking_id: '123456789012',
                current_status: 'in_transit',
                fulfillment_type: 'network',
                owner_account_id: '507f1f77bcf86cd799439012',
                operator_account_id: '507f1f77bcf86cd799439088',
                fulfillment_account_id: '507f1f77bcf86cd799439099',
                current_holder_type: 'location',
                current_holder_account_id: '507f1f77bcf86cd799439099',
                current_holder_location_id: '507f1f77bcf86cd799439024',
                current_holder_user_id: '507f1f77bcf86cd799439055',
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                has_active_assignment: 'true',
                status_reason_code: 'handover_confirmed',
                page: '2',
                limit: '5',
            });

        expect(response.status).toBe(200);
        expect(shipmentsService.listShipments).toHaveBeenCalledWith({
            tracking_id: '123456789012',
            current_status: 'in_transit',
            fulfillment_type: 'network',
            owner_account_id: '507f1f77bcf86cd799439012',
            operator_account_id: '507f1f77bcf86cd799439088',
            fulfillment_account_id: '507f1f77bcf86cd799439099',
            current_holder_type: 'location',
            current_holder_account_id: '507f1f77bcf86cd799439099',
            current_holder_location_id: '507f1f77bcf86cd799439024',
            current_holder_user_id: '507f1f77bcf86cd799439055',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            has_active_assignment: 'true',
            status_reason_code: 'handover_confirmed',
            page: '2',
            limit: '5',
        });
    });

    it('validates invalid filters and does not call service', async () => {
        const response = await request(app)
            .get('/shipments')
            .query({
                fulfillment_type: 'bad-value',
                owner_account_id: 'not-an-id',
                current_holder_user_id: 'not-an-id',
                has_active_assignment: 'maybe',
            });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(shipmentsService.listShipments).not.toHaveBeenCalled();
    });

    it('blocks non-operator admin access to list endpoint', async () => {
        mockDenyOperatorAdmin = true;

        const response = await request(app).get('/shipments');

        expect(response.status).toBe(403);
        expect(shipmentsService.listShipments).not.toHaveBeenCalled();
    });
});
