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

        // V3 contract: a logistics-created shipment defaults to
        // handover_method: null (intake behavior is customer-facing
        // only) AND planned_account_id: null (planning is an explicit
        // decision, not an executor field). Tests that exercise an
        // explicit planned account id override this with
        // mockResolvedValueOnce.
        shipmentsService.createShipment.mockResolvedValue({
            shipment: {
                _id: '507f1f77bcf86cd799439030',
                tracking_id: '123456789012',
                sender: { name: 'Sender', phone: '0931234567' },
                recipient: { name: 'Recipient', phone: '0937654321' },
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                delivery_type: 'to_address',
                handover_method: null,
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
    });

    it('logistics admin can create a network shipment with origin_account_id = active logistics account and receives 201', async () => {
        // This test exercises an EXPLICIT planned_account_id, so we
        // override the shared mock (which now defaults to null per the
        // V3 logistics contract) to echo the supplied id back.
        shipmentsService.createShipment.mockResolvedValueOnce({
            shipment: {
                _id: '507f1f77bcf86cd799439030',
                tracking_id: '123456789012',
                sender: { name: 'Sender', phone: '0931234567' },
                recipient: { name: 'Recipient', phone: '0937654321' },
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                delivery_type: 'to_address',
                handover_method: null,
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
        // contract (origin populated, planned null, handover null —
        // logistics-created shipments do not preserve customer intake
        // handover_method).
        shipmentsService.createShipment.mockResolvedValueOnce({
            shipment: {
                _id: '507f1f77bcf86cd799439030',
                tracking_id: '123456789012',
                sender: { name: 'Sender', phone: '0931234567' },
                recipient: { name: 'Recipient', phone: '0937654321' },
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                delivery_type: 'to_address',
                handover_method: null,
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

    // V3 contract: handover_method is customer-facing intake behavior.
    // Logistics-created shipments are not required to send it; the
    // validator must NOT reject a logistics request that omits it.
    it('logistics admin can create a shipment WITHOUT handover_method (no validator rejection)', async () => {
        // Override the shared mock so the response shape reflects the
        // null-handover contract end-to-end.
        shipmentsService.createShipment.mockResolvedValueOnce({
            shipment: {
                _id: '507f1f77bcf86cd799439030',
                tracking_id: '123456789012',
                sender: { name: 'Sender', phone: '0931234567' },
                recipient: { name: 'Recipient', phone: '0937654321' },
                from_city_id: '507f1f77bcf86cd799439020',
                to_city_id: '507f1f77bcf86cd799439021',
                delivery_type: 'to_address',
                handover_method: null,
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

        const payload = buildPayload({ fulfillment_type: 'network' });
        delete payload.handover_method;

        const response = await request(logisticsApp).post('/shipments').send(payload);

        expect(response.status).toBe(201);
        expect(response.body.message_key).toBe('success.shipment_created');
        const calledPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(calledPayload.handover_method).toBeUndefined();
        expect(response.body.data.handover_method).toBeNull();
    });

    it('rejects logistics create when delivery_type is missing (delivery_type is required for ALL shipments)', async () => {
        const payload = buildPayload();
        delete payload.delivery_type;

        const response = await request(logisticsApp).post('/shipments').send(payload);

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some((error) => error.message_key === 'validation.delivery_type_invalid'),
        ).toBe(true);
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    // Reviewer coverage: explicit `planned_account_id: null` on a
    // logistics create must pass route validation and reach the
    // service. Pre-fix, `.optional().isMongoId()` would skip undefined
    // but still fail isMongoId on null; post-fix the chain uses
    // `.optional({ nullable: true })` so null is treated as omitted.
    it('logistics admin can create a shipment with explicit planned_account_id: null (passes validation, reaches service)', async () => {
        const payload = buildPayload({
            fulfillment_type: 'network',
            planned_account_id: null,
        });

        const response = await request(logisticsApp).post('/shipments').send(payload);

        expect(response.status).toBe(201);
        expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
        const calledPayload = shipmentsService.createShipment.mock.calls[0][0];
        expect(calledPayload.planned_account_id).toBeNull();
        expect(response.body.data.planned_account_id).toBeNull();
    });

    // Reviewer coverage: a logistics account that does send a handover
    // value must NOT be rejected at the route layer (handover validation
    // is customer-only) AND the response must reflect the V3 contract
    // where logistics handover persists as null regardless of what was
    // sent. The shared logistics mock returns handover=null which proves
    // the contract.
    it.each([['drop_off'], ['request_pickup']])(
        'logistics admin can supply handover_method=%s; request succeeds and persisted handover is null',
        async (suppliedHandover) => {
            const payload = buildPayload({
                fulfillment_type: 'network',
                handover_method: suppliedHandover,
            });

            const response = await request(logisticsApp).post('/shipments').send(payload);

            expect(response.status).toBe(201);
            expect(shipmentsService.createShipment).toHaveBeenCalledTimes(1);
            const calledPayload = shipmentsService.createShipment.mock.calls[0][0];
            // The validator does not strip the field; the service is
            // responsible for normalizing logistics-supplied handover
            // to null at persist time.
            expect(calledPayload.handover_method).toBe(suppliedHandover);
            expect(response.body.data.handover_method).toBeNull();
        },
    );

    afterEach(() => {
        mockLogisticsContext = false;
    });
});

describe('POST /shipments create delivery_type / handover_method contract (customer)', () => {
    const customerApp = buildApp();

    beforeEach(() => {
        jest.clearAllMocks();
        mockLogisticsContext = false;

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
            packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
        });
    });

    it('rejects customer create when handover_method is missing (V3: required only for customer accounts)', async () => {
        const payload = buildPayload();
        delete payload.handover_method;

        const response = await request(customerApp).post('/shipments').send(payload);

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some(
                (error) => error.message_key === 'validation.shipment_handover_method_invalid',
            ),
        ).toBe(true);
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });

    it('rejects customer create when delivery_type is missing', async () => {
        const payload = buildPayload();
        delete payload.delivery_type;

        const response = await request(customerApp).post('/shipments').send(payload);

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(
            response.body.errors.some((error) => error.message_key === 'validation.delivery_type_invalid'),
        ).toBe(true);
        expect(shipmentsService.createShipment).not.toHaveBeenCalled();
    });
});