const express = require('express');
const request = require('supertest');

let mockLogisticsContext = false;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (mockLogisticsContext) {
        req.account = {
            _id: '507f1f77bcf86cd799439055',
            account_type: 'logistics',
            is_active: true,
        };
        req.activeMembership = {
            _id: '507f1f77bcf86cd799439013',
            role: 'admin',
        };
        req.userRoles = [
            { account_id: { _id: '507f1f77bcf86cd799439055' }, role: 'admin' },
        ];
    } else {
        req.account = {
            _id: '507f1f77bcf86cd799439012',
            account_type: 'customer',
            is_active: true,
        };
        req.activeMembership = {
            _id: '507f1f77bcf86cd799439013',
            role: 'admin',
        };
        req.userRoles = [
            { account_id: { _id: '507f1f77bcf86cd799439012' }, role: 'admin' },
        ];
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

function buildPayload(overrides = {}) {
    return {
        sender: {
            name: 'Sender',
            phone: '0931234567',
        },
        recipient: {
            name: 'Recipient',
            phone: '0937654321',
        },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        area: 'Mazzeh',
        fulfillment_type: 'private',
        origin_account_id: '507f1f77bcf86cd799439012',
        package_type_id: '507f1f77bcf86cd799439022',
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        ...overrides,
    };
}

describe('POST /shipments create Phase 2 contract', () => {
    const app = buildApp();

    beforeEach(() => {
        jest.clearAllMocks();
        shipmentsService.createShipment.mockResolvedValue({
            shipment: {
                _id: '507f1f77bcf86cd799439030',
                tracking_id: '123456789012',
                sender: { name: 'Sender', phone: '0931234567' },
                recipient: { name: 'Recipient', phone: '0937654321' },
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                pickup_location_id: null,
                package_type_id: '507f1f77bcf86cd799439022',
                package_count: 1,
                is_cod: false,
                cod_amount: 0,
                fulfillment_type: 'private',
                origin_account_id: '507f1f77bcf86cd799439012',
                current_account_id: null,
                // V3: customer private fulfillment persists null planned
                // by default; the service no longer mirrors origin into
                // planned. Mock matches that contract.
                planned_account_id: null,
                current_status: 'created',
                current_holder: {
                    holder_type: 'account',
                    account_id: '507f1f77bcf86cd799439012',
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
                active_assignment: null,
                status_reason_code: null,
                last_event_at: null,
                created_by: '507f1f77bcf86cd799439011',
                created_at: new Date('2026-01-01T00:00:00.000Z'),
                updated_at: new Date('2026-01-01T00:00:00.000Z'),
            },
            packages: [
                {
                    package_tracking_id: '123456789012-01',
                    package_index: 1,
                },
            ],
        });
    });

    it('accepts the Phase 2 request contract and returns the new create response shape', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload());

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.shipment_created');
        expect(response.body.data).toMatchObject({
            tracking_id: '123456789012',
            fulfillment_type: 'private',
            origin_account_id: '507f1f77bcf86cd799439012',
            current_account_id: null,
            // V3: planned_account_id is null for customer private
            // shipments unless an explicit planning decision is made.
            planned_account_id: null,
            current_status: 'created',
            active_assignment: null,
            status_reason_code: null,
            last_event_at: null,
        });
        expect(response.body.data.current_holder).toMatchObject({
            holder_type: 'account',
            account_id: '507f1f77bcf86cd799439012',
        });
    });

    it('rejects legacy create field names', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                logistics_account_id: '507f1f77bcf86cd799439099',
                branch_location_id: '507f1f77bcf86cd799439098',
                status: 'picked_up',
            }));

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some((error) => error.message_key === 'validation.shipment_legacy_lifecycle_unsupported')
        ).toBe(true);
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    it('requires pickup_location_id only for pickup_location delivery', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({
                delivery_type: 'pickup_location',
                handover_method: 'request_pickup',
            }));

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some((error) => error.message_key === 'validation.shipment_pickup_location_required')
        ).toBe(true);
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    it('accepts customer network request_pickup create without planned_account_id', async () => {
        const payload = buildPayload({
            fulfillment_type: 'network',
            handover_method: 'request_pickup',
        });
        delete payload.planned_account_id;

        const response = await request(app)
            .post('/shipments')
            .send(payload);

        expect(response.status).toBe(201);
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
        const calledPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(calledPayload.fulfillment_type).toBe('network');
        expect(calledPayload.handover_method).toBe('request_pickup');
        expect(calledPayload.planned_account_id).toBeUndefined();
    });

    it('accepts customer network request_pickup create matching the manual lifecycle payload (no origin_account_id, no planned_account_id)', async () => {
        const payload = buildPayload({
            fulfillment_type: 'network',
            handover_method: 'request_pickup',
        });
        delete payload.planned_account_id;
        delete payload.origin_account_id;

        const response = await request(app)
            .post('/shipments')
            .send(payload);

        expect(response.status).toBe(201);
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
        const calledPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(calledPayload.origin_account_id).toBeUndefined();
        expect(calledPayload.planned_account_id).toBeUndefined();
        expect(calledPayload.fulfillment_type).toBe('network');
        expect(calledPayload.handover_method).toBe('request_pickup');
    });

    it.each([
        ['arbitrary valid Mongo ID', '507f1f77bcf86cd799439099'],
        ['non-Mongo string', 'not-a-mongo-id'],
        ['numeric value', 12345],
    ])('accepts customer network request_pickup create when planned_account_id is %s (validation does not block; service ignores)', async (_label, fulfillmentAccountId) => {
        const payload = buildPayload({
            fulfillment_type: 'network',
            handover_method: 'request_pickup',
            planned_account_id: fulfillmentAccountId,
        });

        const response = await request(app)
            .post('/shipments')
            .send(payload);

        expect(response.status).toBe(201);
        expect(response.body.message).not.toBe('validation_failed');
        expect(response.body.errors).toBeUndefined();
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);

        const calledPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(calledPayload.fulfillment_type).toBe('network');
        expect(calledPayload.handover_method).toBe('request_pickup');
        // The validator must not have stripped or rejected the field; the value
        // reaches the service exactly as sent (the service is responsible for
        // ignoring it and deriving the operator account).
        expect(calledPayload.planned_account_id).toEqual(fulfillmentAccountId);
    });

    it('accepts private create without planned_account_id (validator passes; backend persists null)', async () => {
        const payload = buildPayload();

        expect(payload.planned_account_id).toBeUndefined();

        const response = await request(app).post('/shipments').send(payload);

        expect(response.status).toBe(201);
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
        const calledPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(calledPayload.fulfillment_type).toBe('private');
        // Validator does not strip the field; payload reaches the
        // service unchanged. The service then persists planned as null
        // for customer private (covered by service tests).
        expect(calledPayload.planned_account_id).toBeUndefined();
    });

    it('rejects private create that supplies planned_account_id', async () => {
        const response = await request(app)
            .post('/shipments')
            .send(buildPayload({ planned_account_id: '507f1f77bcf86cd799439012' }));

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some(
                (error) => error.message_key === 'validation.shipment_customer_planned_account_not_allowed'
            )
        ).toBe(true);
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });
});
describe('POST /shipments create logistics context', () => {
    const logisticsApp = buildApp();

    beforeEach(() => {
        jest.clearAllMocks();
        mockLogisticsContext = true;

        shipmentsService.createShipment.mockResolvedValue({
            shipment: {
                _id: '507f1f77bcf86cd799439030',
                tracking_id: '123456789012',
                sender: { name: 'Sender', phone: '0931234567' },
                recipient: { name: 'Recipient', phone: '0937654321' },
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                pickup_location_id: null,
                package_type_id: '507f1f77bcf86cd799439022',
                package_count: 1,
                is_cod: false,
                cod_amount: 0,
                fulfillment_type: 'network',
                origin_account_id: '507f1f77bcf86cd799439055',
                current_account_id: null,
                planned_account_id: '507f1f77bcf86cd799439055',
                current_status: 'created',
                current_holder: {
                    holder_type: 'account',
                    account_id: '507f1f77bcf86cd799439055',
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
                active_assignment: null,
                status_reason_code: null,
                last_event_at: null,
                created_by: '507f1f77bcf86cd799439011',
                created_at: new Date('2026-01-01T00:00:00.000Z'),
                updated_at: new Date('2026-01-01T00:00:00.000Z'),
            },
            packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
        });
    });

    it('logistics admin can create a network shipment with origin_account_id = active logistics account and receives 201', async () => {
        const response = await request(logisticsApp)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                origin_account_id: '507f1f77bcf86cd799439055',
                planned_account_id: '507f1f77bcf86cd799439055',
            }));

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.shipment_created');
        expect(response.body.data).toMatchObject({
            fulfillment_type: 'network',
            origin_account_id: '507f1f77bcf86cd799439055',
            planned_account_id: '507f1f77bcf86cd799439055',
            current_status: 'created',
        });
        expect(shipmentsService.createShipment).toHaveBeenCalledWith(
            expect.objectContaining({
                fulfillment_type: 'network',
                origin_account_id: '507f1f77bcf86cd799439055',
                planned_account_id: '507f1f77bcf86cd799439055',
            }),
            expect.objectContaining({
                account: expect.objectContaining({
                    _id: '507f1f77bcf86cd799439055',
                    account_type: 'logistics',
                }),
            })
        );
    });

    it('logistics admin can create a network shipment WITHOUT ownership/fulfillment fields and receives 201 (planned defaults to null)', async () => {
        // V3: omitted planned_account_id persists as null. Service mock
        // is overridden here so the response shape reflects the new
        // contract (origin populated, planned null).
        shipmentsService.createShipment.mockResolvedValueOnce({
            shipment: {
                _id: '507f1f77bcf86cd799439030',
                tracking_id: '123456789012',
                sender: { name: 'Sender', phone: '0931234567' },
                recipient: { name: 'Recipient', phone: '0937654321' },
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                pickup_location_id: null,
                package_type_id: '507f1f77bcf86cd799439022',
                package_count: 1,
                is_cod: false,
                cod_amount: 0,
                fulfillment_type: 'network',
                origin_account_id: '507f1f77bcf86cd799439055',
                current_account_id: null,
                planned_account_id: null,
                current_status: 'created',
                current_holder: {
                    holder_type: 'account',
                    account_id: '507f1f77bcf86cd799439055',
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
                active_assignment: null,
                status_reason_code: null,
                last_event_at: null,
                created_by: '507f1f77bcf86cd799439011',
                created_at: new Date('2026-01-01T00:00:00.000Z'),
                updated_at: new Date('2026-01-01T00:00:00.000Z'),
            },
            packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
        });

        const payload = buildPayload();
        delete payload.fulfillment_type;
        delete payload.origin_account_id;
        delete payload.planned_account_id;

        const response = await request(logisticsApp)
            .post('/shipments')
            .send(payload);

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.shipment_created');
        const calledPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(calledPayload.fulfillment_type).toBeUndefined();
        expect(calledPayload.origin_account_id).toBeUndefined();
        expect(calledPayload.planned_account_id).toBeUndefined();
        expect(response.body.data).toMatchObject({
            fulfillment_type: 'network',
            origin_account_id: '507f1f77bcf86cd799439055',
            planned_account_id: null,
        });
    });

    it('logistics admin can create a network shipment without sender.account_id and the request sender carries only name + phone', async () => {
        const response = await request(logisticsApp)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                origin_account_id: '507f1f77bcf86cd799439055',
                planned_account_id: '507f1f77bcf86cd799439055',
                sender: {
                    name: 'External Walkin Sender',
                    phone: '0931234567',
                },
            }));

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.shipment_created');

        const calledPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(calledPayload.sender.name).toBe('External Walkin Sender');
        expect(calledPayload.sender.phone).toBeTruthy();
        expect(calledPayload.sender.account_id).toBeUndefined();
        expect(calledPayload.sender.location_id).toBeUndefined();
        expect(response.body.data.sender.account_id).toBeFalsy();
    });

    it('rejects logistics create when client-supplied origin_account_id mismatches active logistics account', async () => {
        shipmentsService.createShipment.mockRejectedValueOnce(new Error('shipment_logistics_origin_account_mismatch'));

        const response = await request(logisticsApp)
            .post('/shipments')
            .send(buildPayload({
                fulfillment_type: 'network',
                origin_account_id: '507f1f77bcf86cd799439099',
                planned_account_id: '507f1f77bcf86cd799439055',
            }));

        expect(response.status).toBe(400);
        expect(response.body.message_key).toBe('validation.shipment_logistics_origin_account_mismatch');
    });

    it('rejects legacy forbidden fields (logistics_account_id, branch_location_id, status) for logistics create', async () => {
        const response = await request(logisticsApp)
            .post('/shipments')
            .send(buildPayload({
                logistics_account_id: '507f1f77bcf86cd799439099',
                branch_location_id: '507f1f77bcf86cd799439098',
                status: 'picked_up',
            }));

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some((error) => error.message_key === 'validation.shipment_legacy_lifecycle_unsupported')
        ).toBe(true);
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    afterEach(() => {
        mockLogisticsContext = false;
    });
});