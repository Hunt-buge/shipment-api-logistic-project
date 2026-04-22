const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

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

describe('POST /shipments/:id/generate-labels', () => {
    const app = buildApp();
    const SHIPMENT_ID = '507f1f77bcf86cd799439100';

    beforeEach(() => {
        jest.clearAllMocks();
        shipmentsService.generateLabels.mockResolvedValue({
            shipment: { _id: SHIPMENT_ID, tracking_id: '123456789012' },
            version: 2,
            labels: [
                {
                    package_index: 1,
                    package_tracking_id: '123456789012-01',
                    label_url: '/tmp/labels/123456789012-01.pdf',
                },
            ],
        });
    });

    it('returns generated labels response payload with version', async () => {
        const res = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/generate-labels`)
            .send({ regenerate: true });

        expect(res.status).toBe(200);
        expect(res.body.message_key).toBe('success.shipment_labels_generated');
        expect(res.body.data.version).toBe(2);
        expect(res.body.data.labels).toEqual([
            expect.objectContaining({
                package_index: 1,
                package_tracking_id: '123456789012-01',
            }),
        ]);

        expect(shipmentsService.generateLabels).toHaveBeenCalledWith(
            SHIPMENT_ID,
            expect.objectContaining({ regenerate: true })
        );
    });

    it('returns 409 when generation lock is held', async () => {
        shipmentsService.generateLabels.mockRejectedValue(new Error('shipment_labels_generation_in_progress'));

        const res = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/generate-labels`)
            .send({ regenerate: true });

        expect(res.status).toBe(409);
        expect(res.body.message_key).toBe('validation.shipment_labels_generation_in_progress');
    });

    it('validates regenerate type', async () => {
        const res = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/generate-labels`)
            .send({ regenerate: 'yes' });

        expect(res.status).toBe(400);
        expect(Array.isArray(res.body.errors)).toBe(true);
    });

    it('rejects package_indices explicitly in v1', async () => {
        const res = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/generate-labels`)
            .send({ package_indices: [1, 2] });

        expect(res.status).toBe(400);
        expect(res.body.message_key).toBe('validation.shipment_labels_package_indices_not_supported');
        expect(shipmentsService.generateLabels).not.toHaveBeenCalled();
    });

    it('maps cancelled shipment generation error', async () => {
        shipmentsService.generateLabels.mockRejectedValue(new Error('shipment_labels_cancelled_not_allowed'));

        const res = await request(app)
            .post(`/shipments/${SHIPMENT_ID}/generate-labels`)
            .send({ regenerate: true });

        expect(res.status).toBe(400);
        expect(res.body.message_key).toBe('validation.shipment_labels_cancelled_not_allowed');
    });
});
