const express = require('express');
const request = require('supertest');

let mockDenyOperatorAdmin = false;
let mockActiveAccountId = '507f1f77bcf86cd799439099';
let mockActiveAccountType = 'logistics';
let mockAccountContextStatus = 'ok'; // 'ok' | 'missing' | 'forbidden'
let mockAccountRoleStatus = 'ok'; // 'ok' | 'forbidden'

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

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (mockAccountContextStatus === 'missing') {
        return res.status(400).json({
            message_key: 'account_context.missing_account_id',
            message: 'Missing account context',
        });
    }

    if (mockAccountContextStatus === 'forbidden') {
        return res.status(403).json({
            message_key: 'account_context.forbidden_account',
            message: 'Forbidden',
        });
    }

    req.account = { _id: mockActiveAccountId, account_type: mockActiveAccountType, is_active: true };
    req.activeMembership = { account_id: { _id: mockActiveAccountId }, role: 'driver' };
    req.userRoles = [req.activeMembership];
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => {
    if (mockAccountRoleStatus === 'forbidden') {
        return res.status(403).json({
            message_key: 'auth.forbidden',
            message: 'Forbidden',
        });
    }

    next();
});

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    generateLabels: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentByTrackingId: jest.fn(),
    listShipments: jest.fn(),
    resolveScannerAction: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

function buildShipment(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd799439030',
        tracking_id: '123456789012',
        sender: { name: 'Sender', phone: '0931234567' },
        recipient: { name: 'Recipient', phone: '0937654321' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        pickup_location_id: '507f1f77bcf86cd799439024',
        area: 'Mazzeh',
        address: 'Street 1',
        package_type_id: '507f1f77bcf86cd799439022',
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        unit_price: 0,
        total_amount: 0,
        fulfillment_type: 'network',
        owner_account_id: '507f1f77bcf86cd799439012',
        operator_account_id: '507f1f77bcf86cd799439088',
        fulfillment_account_id: '507f1f77bcf86cd799439099',
        reference_number: 'REF-1',
        current_status: 'in_transit',
        current_holder: {
            holder_type: 'location',
            account_id: '507f1f77bcf86cd799439099',
            location_id: '507f1f77bcf86cd799439024',
            user_id: null,
            acquired_at: new Date('2026-01-01T00:00:00.000Z'),
        },
        active_assignment: {
            driver_user_id: '507f1f77bcf86cd799439055',
            account_id: '507f1f77bcf86cd799439099',
            assignment_type: 'delivery',
            assigned_by: '507f1f77bcf86cd799439011',
            assigned_at: new Date('2026-01-01T01:00:00.000Z'),
        },
        status_reason_code: 'handover_confirmed',
        last_transfer_at: new Date('2026-01-01T02:00:00.000Z'),
        created_by: '507f1f77bcf86cd799439011',
        created_at: new Date('2026-01-01T00:00:00.000Z'),
        updated_at: new Date('2026-01-01T02:00:00.000Z'),
        ...overrides,
    };
}

describe('Shipment detail endpoints Phase 3 read contract', () => {
    const app = buildApp();

    beforeEach(() => {
        mockDenyOperatorAdmin = false;
        mockActiveAccountId = '507f1f77bcf86cd799439099';
        mockActiveAccountType = 'logistics';
        mockAccountContextStatus = 'ok';
        mockAccountRoleStatus = 'ok';
        jest.clearAllMocks();
    });

    it('GET /shipments/:id returns detail with lifecycle and custody fields', async () => {
        shipmentsService.getShipmentById.mockResolvedValue({
            shipment: buildShipment({
                from_city_name: 'Hama',
                from_city_name_ar: '\u062d\u0645\u0627\u0629',
                to_city_name: 'Damascus',
                to_city_name_ar: '\u062f\u0645\u0634\u0642',
            }),
            packages: [{ package_tracking_id: '123456789012-01', package_index: 1 }],
        });

        const response = await request(app).get('/shipments/507f1f77bcf86cd799439030');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.shipment_fetched');
        expect(response.body.data).toMatchObject({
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
            fulfillment_account_id: '507f1f77bcf86cd799439099',
            owner_account_id: '507f1f77bcf86cd799439012',
            operator_account_id: '507f1f77bcf86cd799439088',
            pickup_location_id: '507f1f77bcf86cd799439024',
            status_reason_code: 'handover_confirmed',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            from_city_name: 'Hama',
            from_city_name_ar: '\u062d\u0645\u0627\u0629',
            to_city_name: 'Damascus',
            to_city_name_ar: '\u062f\u0645\u0634\u0642',
        });
        expect(response.body.data.last_transfer_at).toBeTruthy();
        expect(response.body.data.packages).toEqual([
            { package_tracking_id: '123456789012-01', package_index: 1 },
        ]);
        expect(shipmentsService.getShipmentById).toHaveBeenCalledWith('507f1f77bcf86cd799439030');
    });

    it('GET /shipments/:id returns null city names when service did not resolve them', async () => {
        shipmentsService.getShipmentById.mockResolvedValue({
            shipment: buildShipment(),
            packages: [],
        });

        const response = await request(app).get('/shipments/507f1f77bcf86cd799439030');

        expect(response.status).toBe(200);
        expect(response.body.data.from_city_name).toBeNull();
        expect(response.body.data.from_city_name_ar).toBeNull();
        expect(response.body.data.to_city_name).toBeNull();
        expect(response.body.data.to_city_name_ar).toBeNull();
    });

    it('GET /shipments/by-tracking/:tracking_id returns Context View for involved account', async () => {
        shipmentsService.getShipmentByTrackingId.mockResolvedValue({
            shipment: buildShipment({
                tracking_id: '999999999999',
                from_city_name: 'Hama',
                from_city_name_ar: '\u062d\u0645\u0627\u0629',
                to_city_name: 'Damascus',
                to_city_name_ar: '\u062f\u0645\u0634\u0642',
            }),
            packages: [{ package_tracking_id: '999999999999-01', package_index: 1 }],
        });

        const response = await request(app).get('/shipments/by-tracking/999999999999');

        expect(response.status).toBe(200);
        expect(response.body.message_key).toBe('success.shipment_fetched');
        expect(response.body.data).toMatchObject({
            visibility: 'context',
            tracking_id: '999999999999',
            current_status: { key: 'shipment.status.in_transit', label: 'In Transit' },
            from_city: 'Hama',
            to_city: 'Damascus',
            package_count: 1,
        });
        expect(Array.isArray(response.body.data.timeline)).toBe(true);
        expect(response.body.data.context).toBeDefined();
        expect(response.body.data.context.recipient_name).toBe('Recipient');
        expect(response.body.data.context.current_holder).toEqual({
            type: { key: 'holder.location', label: 'Location' },
        });
        expect(response.body.data.context.packages).toEqual([
            { tracking_id: '999999999999-01', package_index: 1 },
        ]);
        // Forbidden top-level internal fields must not leak.
        expect(response.body.data.owner_account_id).toBeUndefined();
        expect(response.body.data.fulfillment_account_id).toBeUndefined();
        expect(response.body.data.operator_account_id).toBeUndefined();
        expect(response.body.data.current_holder).toBeUndefined();
        expect(response.body.data.active_assignment).toBeUndefined();
        expect(response.body.data.unit_price).toBeUndefined();
        expect(response.body.data.total_amount).toBeUndefined();
        expect(response.body.data.restriction_message).toBeUndefined();
        // Direct by-tracking endpoint must NOT wrap the response in a scanner-result envelope.
        expect(response.body.data.result_type).toBeUndefined();
        expect(response.body.data.shipment_view).toBeUndefined();
        expect(response.body.data.action).toBeUndefined();
        expect(response.body.data.shipment).toBeUndefined();
        expect(shipmentsService.getShipmentByTrackingId).toHaveBeenCalledWith(
            '999999999999',
            expect.objectContaining({ locale: expect.any(String) })
        );
    });

    it('GET /shipments/by-tracking/:tracking_id returns city fallback strings when service did not resolve them', async () => {
        shipmentsService.getShipmentByTrackingId.mockResolvedValue({
            shipment: buildShipment({ tracking_id: '999999999999' }),
            packages: [],
        });

        const response = await request(app).get('/shipments/by-tracking/999999999999');

        expect(response.status).toBe(200);
        expect(response.body.data.from_city).toBe('Origin unavailable');
        expect(response.body.data.to_city).toBe('Destination unavailable');
        expect(typeof response.body.data.from_city).toBe('string');
        expect(typeof response.body.data.to_city).toBe('string');
        // Legacy raw city name fields must not be reintroduced.
        expect(response.body.data.from_city_name).toBeUndefined();
        expect(response.body.data.from_city_name_ar).toBeUndefined();
        expect(response.body.data.to_city_name).toBeUndefined();
        expect(response.body.data.to_city_name_ar).toBeUndefined();
    });

    it('returns 404 when shipment is not found by id', async () => {
        shipmentsService.getShipmentById.mockResolvedValue(null);

        const response = await request(app).get('/shipments/507f1f77bcf86cd799439030');

        expect(response.status).toBe(404);
        expect(response.body.message_key).toBe('validation.shipment_not_found');
    });

    it('returns validation_failed for invalid id', async () => {
        const response = await request(app).get('/shipments/not-an-id');

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(shipmentsService.getShipmentById).not.toHaveBeenCalled();
    });

    it('returns validation_failed for invalid tracking id', async () => {
        const response = await request(app).get('/shipments/by-tracking/TRK-001');

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(shipmentsService.getShipmentByTrackingId).not.toHaveBeenCalled();
    });

    it('returns validation_failed for invalid tracking id on scanner-result route', async () => {
        const response = await request(app).get('/shipments/by-tracking/TRK-001/scanner-result');

        expect(response.status).toBe(400);
        expect(response.body.message).toBe('validation_failed');
        expect(shipmentsService.getShipmentByTrackingId).not.toHaveBeenCalled();
        expect(shipmentsService.resolveScannerAction).not.toHaveBeenCalled();
    });

    it('blocks non-operator admin access to detail endpoints', async () => {
        mockDenyOperatorAdmin = true;

        const response = await request(app).get('/shipments/507f1f77bcf86cd799439030');

        expect(response.status).toBe(403);
        expect(shipmentsService.getShipmentById).not.toHaveBeenCalled();
    });

    describe('GET /shipments/by-tracking/:tracking_id account-scoped visibility', () => {
        const trackingId = '111111111111';

        function setupShipment(overrides = {}) {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({ tracking_id: trackingId, ...overrides }),
                packages: [{ package_tracking_id: `${trackingId}-01`, package_index: 1 }],
            });
        }

        it('allows operator driver when active account matches fulfillment_account_id', async () => {
            setupShipment({
                owner_account_id: '507f1f77bcf86cd799439012',
                operator_account_id: '507f1f77bcf86cd799439088',
                fulfillment_account_id: '507f1f77bcf86cd799439099',
                current_holder: {
                    holder_type: 'account',
                    account_id: '507f1f77bcf86cd799439012',
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            });
            mockActiveAccountId = '507f1f77bcf86cd799439099';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.tracking_id).toBe(trackingId);
            expect(response.body.data.visibility).toBe('context');
        });

        it('allows operator driver when active account matches operator_account_id', async () => {
            setupShipment({
                owner_account_id: '507f1f77bcf86cd799439012',
                operator_account_id: '507f1f77bcf86cd799439088',
                fulfillment_account_id: '507f1f77bcf86cd799439077',
                current_holder: {
                    holder_type: 'account',
                    account_id: '507f1f77bcf86cd799439012',
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            });
            mockActiveAccountId = '507f1f77bcf86cd799439088';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.visibility).toBe('context');
            expect(response.body.data.context).toBeDefined();
        });

        it('allows customer admin/operations when active account matches owner_account_id', async () => {
            setupShipment({
                owner_account_id: '507f1f77bcf86cd799439012',
                operator_account_id: '507f1f77bcf86cd799439088',
                fulfillment_account_id: '507f1f77bcf86cd799439099',
                current_holder: {
                    holder_type: 'location',
                    account_id: '507f1f77bcf86cd799439099',
                    location_id: '507f1f77bcf86cd799439024',
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            });
            mockActiveAccountId = '507f1f77bcf86cd799439012';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.visibility).toBe('context');
        });

        it('allows account when it matches current_holder.account_id only', async () => {
            setupShipment({
                owner_account_id: '507f1f77bcf86cd799439012',
                operator_account_id: '507f1f77bcf86cd799439088',
                fulfillment_account_id: '507f1f77bcf86cd799439077',
                current_holder: {
                    holder_type: 'account',
                    account_id: '507f1f77bcf86cd799439066',
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            });
            mockActiveAccountId = '507f1f77bcf86cd799439066';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.visibility).toBe('context');
        });

        it('returns Base View 200 when active account is unrelated to the shipment', async () => {
            setupShipment({
                owner_account_id: '507f1f77bcf86cd799439012',
                operator_account_id: '507f1f77bcf86cd799439088',
                fulfillment_account_id: '507f1f77bcf86cd799439099',
                current_holder: {
                    holder_type: 'location',
                    account_id: '507f1f77bcf86cd799439099',
                    location_id: '507f1f77bcf86cd799439024',
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            });
            mockActiveAccountId = '507f1f77bcf86cd799439055';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.message_key).toBe('success.shipment_fetched');
            expect(response.body.data.visibility).toBe('base');
            expect(response.body.data.tracking_id).toBe(trackingId);
            expect(response.body.data.context).toBeUndefined();
            expect(response.body.data.restriction_message).toBe(
                'Some details are limited based on your access.'
            );
            expect(response.body.data.read_only_reason).toEqual({
                code: 'not_involved',
                message_key: 'shipment.read_only.not_involved',
                message: 'You can view tracking details, but this shipment is handled by another account.',
            });
            // Sensitive fields must not leak in Base View.
            expect(response.body.data.recipient_name).toBeUndefined();
            expect(response.body.data.delivery_address).toBeUndefined();
            expect(response.body.data.cod_amount).toBeUndefined();
        });

        it('rejects when account context is missing', async () => {
            mockAccountContextStatus = 'missing';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('account_context.missing_account_id');
            expect(shipmentsService.getShipmentByTrackingId).not.toHaveBeenCalled();
        });

        it('rejects when role is outside admin/operations/driver', async () => {
            mockAccountRoleStatus = 'forbidden';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(403);
            expect(response.body.message_key).toBe('auth.forbidden');
            expect(shipmentsService.getShipmentByTrackingId).not.toHaveBeenCalled();
        });

        it('returns 404 when shipment does not exist', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue(null);

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(404);
            expect(response.body.message_key).toBe('validation.shipment_not_found');
        });

        describe('network request_pickup broad-read exception', () => {
            const UNLINKED_OPERATOR_ID = '507f1f77bcf86cd799439aa1';
            const UNLINKED_LOGISTICS_ID = '507f1f77bcf86cd799439aa2';
            const UNLINKED_CUSTOMER_ID = '507f1f77bcf86cd799439aa3';

            it('allows unrelated operator account to read a network request_pickup shipment', async () => {
                setupShipment({
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    owner_account_id: '507f1f77bcf86cd799439012',
                    operator_account_id: '507f1f77bcf86cd799439088',
                    fulfillment_account_id: '507f1f77bcf86cd799439088',
                    current_holder: {
                        holder_type: 'driver',
                        account_id: '507f1f77bcf86cd799439012',
                        location_id: null,
                        user_id: '507f1f77bcf86cd799439055',
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                });
                mockActiveAccountId = UNLINKED_OPERATOR_ID;
                mockActiveAccountType = 'operator';

                const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

                expect(response.status).toBe(200);
                expect(response.body.data.tracking_id).toBe(trackingId);
                expect(response.body.data.visibility).toBe('context');
            });

            it('allows unrelated logistics account to read a network request_pickup shipment', async () => {
                setupShipment({
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    owner_account_id: '507f1f77bcf86cd799439012',
                    operator_account_id: '507f1f77bcf86cd799439088',
                    fulfillment_account_id: '507f1f77bcf86cd799439088',
                    current_holder: {
                        holder_type: 'driver',
                        account_id: '507f1f77bcf86cd799439012',
                        location_id: null,
                        user_id: '507f1f77bcf86cd799439055',
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                });
                mockActiveAccountId = UNLINKED_LOGISTICS_ID;
                mockActiveAccountType = 'logistics';

                const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

                expect(response.status).toBe(200);
                expect(response.body.data.visibility).toBe('context');
            });

            it('returns Base View 200 for unrelated customer account on a network request_pickup shipment', async () => {
                setupShipment({
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    owner_account_id: '507f1f77bcf86cd799439012',
                    operator_account_id: '507f1f77bcf86cd799439088',
                    fulfillment_account_id: '507f1f77bcf86cd799439088',
                    current_holder: {
                        holder_type: 'driver',
                        account_id: '507f1f77bcf86cd799439012',
                        location_id: null,
                        user_id: '507f1f77bcf86cd799439055',
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                });
                mockActiveAccountId = UNLINKED_CUSTOMER_ID;
                mockActiveAccountType = 'customer';

                const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

                expect(response.status).toBe(200);
                expect(response.body.data.visibility).toBe('base');
                expect(response.body.data.read_only_reason.code).toBe('not_involved');
            });

            it('returns Base View 200 for unrelated operator/logistics on a non-network shipment', async () => {
                setupShipment({
                    fulfillment_type: 'private',
                    handover_method: 'request_pickup',
                    owner_account_id: '507f1f77bcf86cd799439012',
                    operator_account_id: null,
                    fulfillment_account_id: '507f1f77bcf86cd799439012',
                    current_holder: {
                        holder_type: 'account',
                        account_id: '507f1f77bcf86cd799439012',
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                });
                mockActiveAccountId = UNLINKED_OPERATOR_ID;
                mockActiveAccountType = 'operator';

                const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

                expect(response.status).toBe(200);
                expect(response.body.data.visibility).toBe('base');
            });

            it('returns Base View 200 for unrelated operator/logistics on a network drop_off shipment', async () => {
                setupShipment({
                    fulfillment_type: 'network',
                    handover_method: 'drop_off',
                    owner_account_id: '507f1f77bcf86cd799439012',
                    operator_account_id: '507f1f77bcf86cd799439088',
                    fulfillment_account_id: '507f1f77bcf86cd799439088',
                    current_holder: {
                        holder_type: 'account',
                        account_id: '507f1f77bcf86cd799439012',
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                });
                mockActiveAccountId = UNLINKED_LOGISTICS_ID;
                mockActiveAccountType = 'logistics';

                const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

                expect(response.status).toBe(200);
                expect(response.body.data.visibility).toBe('base');
            });

            it('still allows existing linked-account visibility for network request_pickup shipment', async () => {
                setupShipment({
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    owner_account_id: '507f1f77bcf86cd799439012',
                    operator_account_id: '507f1f77bcf86cd799439088',
                    fulfillment_account_id: '507f1f77bcf86cd799439088',
                    current_holder: {
                        holder_type: 'driver',
                        account_id: '507f1f77bcf86cd799439012',
                        location_id: null,
                        user_id: '507f1f77bcf86cd799439055',
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                });
                mockActiveAccountId = '507f1f77bcf86cd799439012';
                mockActiveAccountType = 'customer';

                const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

                expect(response.status).toBe(200);
                expect(response.body.data.visibility).toBe('context');
            });
        });
    });

    describe('GET /shipments/by-tracking/:tracking_id Shipment View shape', () => {
        const trackingId = '222222222222';
        const INVOLVED_ACCOUNT_ID = '507f1f77bcf86cd799439099';
        const UNRELATED_ACCOUNT_ID = '507f1f77bcf86cd799439aaa';

        function setupShipment(overrides = {}) {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    from_city_name: 'Hama',
                    to_city_name: 'Damascus',
                    ...overrides,
                }),
                packages: [{ package_tracking_id: `${trackingId}-01`, package_index: 1 }],
            });
        }

        it('Base View excludes sensitive fields and pricing internals', async () => {
            setupShipment({ is_cod: true, cod_amount: 1500 });
            mockActiveAccountId = UNRELATED_ACCOUNT_ID;
            mockActiveAccountType = 'customer';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            const data = response.body.data;
            expect(data.visibility).toBe('base');
            expect(data.context).toBeUndefined();
            // Forbidden fields:
            expect(data.sender).toBeUndefined();
            expect(data.recipient).toBeUndefined();
            expect(data.recipient_name).toBeUndefined();
            expect(data.recipient_phone).toBeUndefined();
            expect(data.delivery_address).toBeUndefined();
            expect(data.address).toBeUndefined();
            expect(data.cod_amount).toBeUndefined();
            expect(data.current_holder).toBeUndefined();
            expect(data.active_assignment).toBeUndefined();
            expect(data.owner_account_id).toBeUndefined();
            expect(data.fulfillment_account_id).toBeUndefined();
            expect(data.operator_account_id).toBeUndefined();
            expect(data.unit_price).toBeUndefined();
            expect(data.total_amount).toBeUndefined();
            expect(data.status_reason_code).toBeUndefined();
        });

        it('Context View includes context fields and excludes pricing/relationship internals', async () => {
            setupShipment({ is_cod: true, cod_amount: 2500 });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            const data = response.body.data;
            expect(data.visibility).toBe('context');
            expect(data.context.recipient_name).toBe('Recipient');
            expect(data.context.recipient_phone).toBe('0937654321');
            expect(data.context.delivery_address).toBe('Mazzeh, Street 1');
            expect(data.context.cod_amount).toBe(2500);
            expect(data.context.delivery_requirements).toEqual([
                { key: 'shipment.requirement.cod_required', label: 'COD required' },
            ]);
            expect(data.context.current_holder).toEqual({
                type: { key: 'holder.location', label: 'Location' },
            });
            expect(data.context.handover_method).toEqual({
                key: 'shipment.handover_method.drop_off',
                label: 'Drop off',
            });
            expect(data.context.delivery_type).toEqual({
                key: 'shipment.delivery_type.to_address',
                label: 'To address',
            });
            // No pricing/relationship internals at top level or inside context.
            expect(data.unit_price).toBeUndefined();
            expect(data.total_amount).toBeUndefined();
            expect(data.owner_account_id).toBeUndefined();
            expect(data.fulfillment_account_id).toBeUndefined();
            expect(data.context.owner_account_id).toBeUndefined();
            expect(data.context.unit_price).toBeUndefined();
        });

        it('Base View does not include delivery_type and never returns it as a raw string', async () => {
            // delivery_type belongs to Context View only. On Base View it must
            // be omitted entirely, and the raw schema string ('to_address')
            // must never appear anywhere on the response surface.
            setupShipment();
            mockActiveAccountId = UNRELATED_ACCOUNT_ID;
            mockActiveAccountType = 'customer';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            const data = response.body.data;
            expect(data.visibility).toBe('base');
            expect(data.context).toBeUndefined();
            expect(data.delivery_type).toBeUndefined();
            // Raw schema string must not leak anywhere on the wire.
            expect(JSON.stringify(response.body)).not.toMatch(/"delivery_type"\s*:\s*"to_address"/);
        });

        it('Context View delivery_type localizes pickup_location key', async () => {
            // Confirms the second known schema value also resolves to a
            // DisplayValue and that the raw schema string never leaks.
            setupShipment({ delivery_type: 'pickup_location' });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.context.delivery_type).toEqual({
                key: 'shipment.delivery_type.pickup_location',
                label: 'Pickup location',
            });
            expect(JSON.stringify(response.body)).not.toMatch(
                /"delivery_type"\s*:\s*"pickup_location"/
            );
        });

        it('current_status is normalized to a DisplayValue', async () => {
            setupShipment({ current_status: 'out_for_delivery' });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.body.data.current_status).toEqual({
                key: 'shipment.status.out_for_delivery',
                label: 'Out for Delivery',
            });
        });

        it('unknown current_status falls back to a stable unavailable DisplayValue', async () => {
            setupShipment({ current_status: 'mystery_status' });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.body.data.current_status).toEqual({
                key: 'shipment.status.unavailable',
                label: 'Shipment status unavailable',
            });
        });

        it('missing/null current_status falls back to a stable unavailable DisplayValue', async () => {
            setupShipment({ current_status: null });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.current_status).toEqual({
                key: 'shipment.status.unavailable',
                label: 'Shipment status unavailable',
            });
        });

        it('timeline uses stable non-sensitive keys and human-readable labels', async () => {
            setupShipment({ current_status: 'in_transit' });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            const timeline = response.body.data.timeline;
            expect(timeline.map((t) => t.key)).toEqual([
                'created',
                'picked_up_or_received',
                'in_transit',
                'out_for_delivery',
                'delivered',
            ]);
            expect(timeline.map((t) => t.label)).toEqual([
                'Shipment created',
                'Picked up / received',
                'In transit',
                'Out for delivery',
                'Delivered',
            ]);
            expect(timeline[0].status).toBe('completed');
            expect(timeline[1].status).toBe('completed');
            expect(timeline[2].status).toBe('current');
            expect(timeline[3].status).toBe('pending');
            expect(timeline[4].status).toBe('pending');
        });

        it('delivery_requirements is a DisplayValue[] containing the COD required entry when is_cod is true', async () => {
            setupShipment({ is_cod: true, cod_amount: 1000 });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.body.data.context.delivery_requirements).toEqual([
                { key: 'shipment.requirement.cod_required', label: 'COD required' },
            ]);
        });

        it('cod_amount is exposed only in Context View', async () => {
            setupShipment({ is_cod: true, cod_amount: 1750 });
            mockActiveAccountId = UNRELATED_ACCOUNT_ID;
            mockActiveAccountType = 'customer';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.body.data.cod_amount).toBeUndefined();
            expect(response.body.data.context).toBeUndefined();
        });

        it('read_only_reason exposes code, message_key, and message', async () => {
            setupShipment({ current_status: 'delivered' });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.body.data.read_only_reason).toEqual({
                code: 'shipment_completed',
                message_key: 'shipment.read_only.completed',
                message: 'This shipment is completed.',
            });
        });

        it('shipment_completed takes precedence over not_involved', async () => {
            setupShipment({ current_status: 'delivered' });
            mockActiveAccountId = UNRELATED_ACCOUNT_ID;
            mockActiveAccountType = 'customer';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.body.data.visibility).toBe('base');
            expect(response.body.data.read_only_reason.code).toBe('shipment_completed');
        });

        it('not_your_turn applies when involved viewer is not the current holder', async () => {
            setupShipment({
                current_status: 'in_transit',
                owner_account_id: INVOLVED_ACCOUNT_ID,
                current_holder: {
                    holder_type: 'account',
                    account_id: '507f1f77bcf86cd799439bbb',
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.body.data.visibility).toBe('context');
            expect(response.body.data.read_only_reason.code).toBe('not_your_turn');
        });

        it('not_involved applies for Base View on an active shipment', async () => {
            setupShipment({ current_status: 'in_transit' });
            mockActiveAccountId = UNRELATED_ACCOUNT_ID;
            mockActiveAccountType = 'customer';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.body.data.visibility).toBe('base');
            expect(response.body.data.read_only_reason.code).toBe('not_involved');
        });
    });

    describe('GET /shipments/by-tracking/:tracking_id/scanner-result envelope', () => {
        const trackingId = '222222222222';
        const ACTOR_ACCOUNT_ID = '507f1f77bcf86cd799439777';

        function setupActionableShipment(overrides = {}) {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'created',
                    current_holder: {
                        holder_type: 'account',
                        account_id: ACTOR_ACCOUNT_ID,
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                    is_cod: true,
                    cod_amount: 1500,
                    from_city_name: 'Hama',
                    to_city_name: 'Damascus',
                    ...overrides,
                }),
                packages: [{ package_tracking_id: `${trackingId}-01`, package_index: 1 }],
            });
            shipmentsService.resolveScannerAction.mockReturnValue({
                key: 'shipment.pickup_from_sender',
                screen: 'confirm',
                method: 'POST',
                endpoint: `/shipments/507f1f77bcf86cd799439030/pickup-from-sender`,
                confirmation_type: 'hold',
            });
            mockActiveAccountId = ACTOR_ACCOUNT_ID;
        }

        it('returns an action envelope when a scanner action applies', async () => {
            setupActionableShipment();

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}/scanner-result`);

            expect(response.status).toBe(200);
            const { data } = response.body;
            expect(data.result_type).toBe('action');
            expect(data.shipment_view).toBeUndefined();

            // Controller MUST forward scanner actor context (account, user,
            // userRoles, activeMembership) to the service so executability
            // can be checked. It must NOT pass req.account alone.
            expect(shipmentsService.resolveScannerAction).toHaveBeenCalledTimes(1);
            const [, contextArg] = shipmentsService.resolveScannerAction.mock.calls[0];
            expect(contextArg).toEqual(expect.objectContaining({
                account: expect.objectContaining({ _id: ACTOR_ACCOUNT_ID }),
                user: expect.objectContaining({ user_id: expect.any(String) }),
                userRoles: expect.any(Array),
                activeMembership: expect.objectContaining({ role: expect.any(String) }),
            }));

            expect(data.action).toEqual({
                key: 'shipment.pickup_from_sender',
                label: 'Pick up shipment',
                screen: 'confirm',
                method: 'POST',
                endpoint: '/shipments/507f1f77bcf86cd799439030/pickup-from-sender',
            });

            expect(data.shipment).toBeDefined();
            expect(data.shipment.id).toBe('507f1f77bcf86cd799439030');
            expect(data.shipment.tracking_id).toBe(trackingId);
            expect(data.shipment.from_city).toBe('Hama');
            expect(data.shipment.to_city).toBe('Damascus');
            expect(data.shipment.package_count).toBe(1);
            expect(data.shipment.recipient).toEqual({ name: 'Recipient', phone: '0937654321' });
            expect(data.shipment.delivery_address).toBe('Mazzeh, Street 1');
            expect(data.shipment.is_cod).toBe(true);
            expect(data.shipment.cod_amount).toBe(1500);
            expect(data.shipment.packages).toEqual([
                { tracking_id: `${trackingId}-01`, package_index: 1 },
            ]);

            // Display-safe operational context.
            expect(data.shipment.current_status).toEqual({
                key: 'shipment.status.created',
                label: 'Shipment Created',
            });
            expect(data.shipment.current_holder).toEqual({
                type: { key: 'holder.account', label: 'Account' },
            });
            expect(data.shipment.handover_method).toEqual({
                key: 'shipment.handover_method.drop_off',
                label: 'Drop off',
            });
            expect(data.shipment.delivery_type).toEqual({
                key: 'shipment.delivery_type.to_address',
                label: 'To address',
            });
            expect(data.shipment.delivery_requirements).toEqual([
                { key: 'shipment.requirement.cod_required', label: 'COD required' },
            ]);

            // Action endpoint must end with the confirm path.
            expect(data.action.endpoint.endsWith('/pickup-from-sender')).toBe(true);

            // Forbidden internals must not leak in the action envelope.
            expect(data.shipment.owner_account_id).toBeUndefined();
            expect(data.shipment.operator_account_id).toBeUndefined();
            expect(data.shipment.fulfillment_account_id).toBeUndefined();
            // current_holder must be the safe ShipmentHolderDisplay only — no raw fields.
            expect(data.shipment.current_holder.account_id).toBeUndefined();
            expect(data.shipment.current_holder.location_id).toBeUndefined();
            expect(data.shipment.current_holder.user_id).toBeUndefined();
            expect(data.shipment.current_holder.holder_type).toBeUndefined();
            expect(data.shipment.active_assignment).toBeUndefined();
            expect(data.shipment.status_reason_code).toBeUndefined();
            expect(data.shipment.read_only_reason).toBeUndefined();
            expect(data.read_only_reason).toBeUndefined();

            // Action object shape MUST be exactly { key, label, screen, method, endpoint }.
            expect(Object.keys(data.action).sort()).toEqual(
                ['endpoint', 'key', 'label', 'method', 'screen'].sort()
            );
            expect(data.action.type).toBeUndefined();
            expect(data.action.confirmation).toBeUndefined();
            expect(data.action.confirmation_type).toBeUndefined();
        });

        it('falls back to shipment_view envelope when no action applies', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'in_transit',
                }),
                packages: [],
            });
            shipmentsService.resolveScannerAction.mockReturnValue(null);
            mockActiveAccountId = ACTOR_ACCOUNT_ID;
            mockActiveAccountType = 'customer';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}/scanner-result`);

            expect(response.status).toBe(200);
            expect(response.body.data.result_type).toBe('shipment_view');
            expect(response.body.data.action).toBeUndefined();
            expect(response.body.data.shipment).toBeUndefined();
            expect(response.body.data.shipment_view.visibility).toBe('base');
        });

        it('completed shipments use the shipment_view envelope with shipment_completed read-only reason', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'delivered',
                }),
                packages: [],
            });
            shipmentsService.resolveScannerAction.mockReturnValue(null);
            mockActiveAccountId = ACTOR_ACCOUNT_ID;
            mockActiveAccountType = 'customer';

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}/scanner-result`);

            expect(response.status).toBe(200);
            expect(response.body.data.result_type).toBe('shipment_view');
            expect(response.body.data.shipment_view.read_only_reason.code).toBe('shipment_completed');
            expect(response.body.data.action).toBeUndefined();
        });

        it('still returns 404 when the tracking id does not match a shipment', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue(null);

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}/scanner-result`);

            expect(response.status).toBe(404);
            expect(response.body.message_key).toBe('validation.shipment_not_found');
            expect(shipmentsService.resolveScannerAction).not.toHaveBeenCalled();
        });
    });

    describe('Backend localization (Accept-Language)', () => {
        const trackingId = '333333333333';
        const ACTOR_ACCOUNT_ID = '507f1f77bcf86cd799439777';

        function setupContextShipment(overrides = {}) {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'in_transit',
                    is_cod: true,
                    cod_amount: 1500,
                    from_city_name: 'Hama',
                    to_city_name: 'Damascus',
                    current_holder: {
                        holder_type: 'location',
                        account_id: '507f1f77bcf86cd799439099',
                        location_id: '507f1f77bcf86cd799439024',
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                    ...overrides,
                }),
                packages: [{ package_tracking_id: `${trackingId}-01`, package_index: 1 }],
            });
        }

        function setupActionShipment(overrides = {}) {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'created',
                    current_holder: {
                        holder_type: 'account',
                        account_id: ACTOR_ACCOUNT_ID,
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                    is_cod: true,
                    cod_amount: 1500,
                    from_city_name: 'Hama',
                    to_city_name: 'Damascus',
                    ...overrides,
                }),
                packages: [{ package_tracking_id: `${trackingId}-01`, package_index: 1 }],
            });
            shipmentsService.resolveScannerAction.mockReturnValue({
                key: 'shipment.pickup_from_sender',
                screen: 'confirm',
                method: 'POST',
                endpoint: `/shipments/507f1f77bcf86cd799439030/pickup-from-sender`,
            });
            mockActiveAccountId = ACTOR_ACCOUNT_ID;
        }

        it('returns English labels for direct by-tracking when no Accept-Language is sent', async () => {
            setupContextShipment();

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.message).toBe('Shipment fetched successfully');
            expect(response.body.data.current_status).toEqual({
                key: 'shipment.status.in_transit',
                label: 'In Transit',
            });
            expect(response.body.data.context.current_holder).toEqual({
                type: { key: 'holder.location', label: 'Location' },
            });
            expect(response.body.data.context.delivery_requirements).toEqual([
                { key: 'shipment.requirement.cod_required', label: 'COD required' },
            ]);
            const inTransitMilestone = response.body.data.timeline.find((t) => t.key === 'in_transit');
            expect(inTransitMilestone.label).toBe('In transit');
        });

        it('returns Arabic labels for direct by-tracking when Accept-Language=ar', async () => {
            setupContextShipment();

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}`)
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(response.body.message).toBe('تم جلب الشحنة بنجاح');
            // Stable backend-owned keys are preserved exactly.
            expect(response.body.data.current_status.key).toBe('shipment.status.in_transit');
            expect(response.body.data.current_status.label).toBe('قيد النقل');
            expect(response.body.data.context.current_holder.type.key).toBe('holder.location');
            expect(response.body.data.context.current_holder.type.label).toBe('موقع');
            expect(response.body.data.context.handover_method).toEqual({
                key: 'shipment.handover_method.drop_off',
                label: 'تسليم في الموقع',
            });
            expect(response.body.data.context.delivery_type).toEqual({
                key: 'shipment.delivery_type.to_address',
                label: 'إلى العنوان',
            });
            expect(response.body.data.context.delivery_requirements[0]).toEqual({
                key: 'shipment.requirement.cod_required',
                label: 'الدفع عند الاستلام مطلوب',
            });
            const created = response.body.data.timeline.find((t) => t.key === 'created');
            expect(created.label).toBe('تم إنشاء الشحنة');
        });

        it('falls back to English when Accept-Language is unsupported', async () => {
            setupContextShipment();

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}`)
                .set('Accept-Language', 'fr-FR,fr;q=0.9');

            expect(response.status).toBe(200);
            expect(response.body.data.current_status.label).toBe('In Transit');
        });

        it('parses primary subtag from a multi-locale Accept-Language header', async () => {
            setupContextShipment();

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}`)
                .set('Accept-Language', 'ar-SA,ar;q=0.9,en;q=0.8');

            expect(response.status).toBe(200);
            expect(response.body.data.current_status.label).toBe('قيد النقل');
        });

        it('returns Base View read_only_reason and restriction_message in Arabic', async () => {
            setupContextShipment({
                owner_account_id: '507f1f77bcf86cd799439012',
                operator_account_id: '507f1f77bcf86cd799439088',
                fulfillment_account_id: '507f1f77bcf86cd799439099',
                current_holder: {
                    holder_type: 'location',
                    account_id: '507f1f77bcf86cd799439099',
                    location_id: '507f1f77bcf86cd799439024',
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
            });
            mockActiveAccountId = '507f1f77bcf86cd799439aaa';
            mockActiveAccountType = 'customer';

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}`)
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(response.body.data.visibility).toBe('base');
            expect(response.body.data.restriction_message).toBe(
                'بعض التفاصيل محدودة بناءً على صلاحياتك.'
            );
            expect(response.body.data.read_only_reason).toEqual({
                code: 'not_involved',
                message_key: 'shipment.read_only.not_involved',
                message: 'يمكنك عرض تفاصيل التتبع، لكن هذه الشحنة تتم إدارتها من قبل حساب آخر.',
            });
        });

        it('localizes scanner-result action.label and shipment DisplayValues', async () => {
            setupActionShipment();

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}/scanner-result`)
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            const { data } = response.body;
            expect(data.result_type).toBe('action');
            // Key is stable; label is localized.
            expect(data.action.key).toBe('shipment.pickup_from_sender');
            expect(data.action.label).toBe('استلام الشحنة');
            // Shape unchanged.
            expect(Object.keys(data.action).sort()).toEqual(
                ['endpoint', 'key', 'label', 'method', 'screen'].sort()
            );
            expect(data.action.type).toBeUndefined();
            expect(data.action.confirmation).toBeUndefined();
            expect(data.action.confirmation_type).toBeUndefined();

            expect(data.shipment.current_status).toEqual({
                key: 'shipment.status.created',
                label: 'تم إنشاء الشحنة',
            });
            expect(data.shipment.current_holder).toEqual({
                type: { key: 'holder.account', label: 'حساب' },
            });
            expect(data.shipment.handover_method).toEqual({
                key: 'shipment.handover_method.drop_off',
                label: 'تسليم في الموقع',
            });
            expect(data.shipment.delivery_type).toEqual({
                key: 'shipment.delivery_type.to_address',
                label: 'إلى العنوان',
            });
            expect(data.shipment.delivery_requirements).toEqual([
                { key: 'shipment.requirement.cod_required', label: 'الدفع عند الاستلام مطلوب' },
            ]);
        });

        it('localizes scanner-result shipment_view branch', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'delivered',
                }),
                packages: [],
            });
            shipmentsService.resolveScannerAction.mockReturnValue(null);
            mockActiveAccountId = ACTOR_ACCOUNT_ID;
            mockActiveAccountType = 'customer';

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}/scanner-result`)
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(response.body.data.result_type).toBe('shipment_view');
            expect(response.body.data.shipment_view.current_status).toEqual({
                key: 'shipment.status.delivered',
                label: 'تم التسليم',
            });
            expect(response.body.data.shipment_view.read_only_reason).toEqual({
                code: 'shipment_completed',
                message_key: 'shipment.read_only.completed',
                message: 'هذه الشحنة مكتملة.',
            });
        });

        it('localizes 404 not-found message for direct by-tracking', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue(null);

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}`)
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(404);
            expect(response.body.message_key).toBe('validation.shipment_not_found');
            expect(response.body.message).toBe('لم يتم العثور على الشحنة');
        });
    });

    describe('Package status formatting', () => {
        const trackingId = '444444444444';
        const ACTOR_ACCOUNT_ID = '507f1f77bcf86cd799439777';

        beforeEach(() => {
            shipmentsService.resolveScannerAction.mockReturnValue({
                key: 'shipment.pickup_from_sender',
                screen: 'confirm',
                method: 'POST',
                endpoint: '/shipments/507f1f77bcf86cd799439030/pickup-from-sender',
            });
            mockActiveAccountId = ACTOR_ACCOUNT_ID;
        });

        it('returns localized DisplayValue for known package statuses (English)', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'created',
                    current_holder: {
                        holder_type: 'account',
                        account_id: ACTOR_ACCOUNT_ID,
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                }),
                packages: [
                    { package_tracking_id: `${trackingId}-01`, package_index: 1, status: 'in_transit' },
                ],
            });

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}/scanner-result`);

            expect(response.status).toBe(200);
            expect(response.body.data.shipment.packages[0].status).toEqual({
                key: 'shipment.package.status.in_transit',
                label: 'In Transit',
            });
            // Never leak the raw enum string as a label.
            expect(response.body.data.shipment.packages[0].status.label).not.toBe('in_transit');
        });

        it('returns localized DisplayValue for known package statuses (Arabic)', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'created',
                    current_holder: {
                        holder_type: 'account',
                        account_id: ACTOR_ACCOUNT_ID,
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                }),
                packages: [
                    { package_tracking_id: `${trackingId}-01`, package_index: 1, status: 'delivered' },
                ],
            });

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}/scanner-result`)
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(response.body.data.shipment.packages[0].status).toEqual({
                key: 'shipment.package.status.delivered',
                label: 'تم التسليم',
            });
        });

        it('omits status for unknown package statuses (does not leak raw label)', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'created',
                    current_holder: {
                        holder_type: 'account',
                        account_id: ACTOR_ACCOUNT_ID,
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                }),
                packages: [
                    {
                        package_tracking_id: `${trackingId}-01`,
                        package_index: 1,
                        status: 'totally_unknown_status',
                    },
                ],
            });

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}/scanner-result`);

            expect(response.status).toBe(200);
            const pkg = response.body.data.shipment.packages[0];
            expect(pkg.status).toBeUndefined();
            // Sanity: the raw value must not appear anywhere in the package entry.
            expect(JSON.stringify(pkg)).not.toContain('totally_unknown_status');
        });

        it('localizes context.packages status in Shipment View', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'in_transit',
                }),
                packages: [
                    { package_tracking_id: `${trackingId}-01`, package_index: 1, status: 'out_for_delivery' },
                ],
            });
            // Active account matches fulfillment_account_id from buildShipment so
            // visibility is `context` and context.packages is included.
            mockActiveAccountId = '507f1f77bcf86cd799439099';

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}`)
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(response.body.data.visibility).toBe('context');
            expect(response.body.data.context.packages[0].status).toEqual({
                key: 'shipment.package.status.out_for_delivery',
                label: 'في طريقه للتسليم',
            });
        });
    });

    describe('current_holder.display_name (Context View + scanner-result)', () => {
        const trackingId = '555555555555';
        const ACTOR_ACCOUNT_ID = '507f1f77bcf86cd799439777';
        const HOLDER_ACCOUNT_ID = '507f1f77bcf86cd799439099';

        function buildHolderShipment(holder) {
            return buildShipment({
                tracking_id: trackingId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: holder.holder_type,
                    account_id: holder.account_id || null,
                    location_id: holder.location_id || null,
                    user_id: holder.user_id || null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
                fulfillment_account_id: HOLDER_ACCOUNT_ID,
            });
        }

        beforeEach(() => {
            // Active account matches fulfillment_account_id from buildHolderShipment so
            // visibility is `context`.
            mockActiveAccountId = HOLDER_ACCOUNT_ID;
        });

        it('returns account holder display_name when service resolved the account name', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'account',
                    account_id: HOLDER_ACCOUNT_ID,
                }),
                packages: [],
                holder_display_name: 'High Speed Logistics',
            });

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.visibility).toBe('context');
            expect(response.body.data.context.current_holder).toEqual({
                type: { key: 'holder.account', label: 'Account' },
                display_name: 'High Speed Logistics',
            });
            // Raw holder fields and IDs must never leak.
            expect(response.body.data.context.current_holder.account_id).toBeUndefined();
            expect(response.body.data.context.current_holder.location_id).toBeUndefined();
            expect(response.body.data.context.current_holder.user_id).toBeUndefined();
            expect(response.body.data.context.current_holder.holder_type).toBeUndefined();
            expect(response.body.data.current_holder).toBeUndefined();
        });

        it('returns location holder display_name as the location/branch name', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'location',
                    account_id: HOLDER_ACCOUNT_ID,
                    location_id: '507f1f77bcf86cd799439024',
                }),
                packages: [],
                holder_display_name: 'Damascus Hub',
            });

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.context.current_holder).toEqual({
                type: { key: 'holder.location', label: 'Location' },
                display_name: 'Damascus Hub',
            });
            expect(response.body.data.context.current_holder.location_id).toBeUndefined();
        });

        it('returns driver holder display_name as the user name', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'driver',
                    account_id: HOLDER_ACCOUNT_ID,
                    user_id: '507f1f77bcf86cd799439055',
                }),
                packages: [],
                holder_display_name: 'Ahmad Khalil',
            });

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.context.current_holder).toEqual({
                type: { key: 'holder.driver', label: 'Driver' },
                display_name: 'Ahmad Khalil',
            });
            expect(response.body.data.context.current_holder.user_id).toBeUndefined();
        });

        it('omits display_name when the holder name cannot be resolved', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'account',
                    account_id: HOLDER_ACCOUNT_ID,
                }),
                packages: [],
                holder_display_name: undefined,
            });

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.context.current_holder).toEqual({
                type: { key: 'holder.account', label: 'Account' },
            });
            expect(response.body.data.context.current_holder.display_name).toBeUndefined();
        });

        it('omits display_name when service returns an empty/whitespace value', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'account',
                    account_id: HOLDER_ACCOUNT_ID,
                }),
                packages: [],
                holder_display_name: '   ',
            });

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.context.current_holder.display_name).toBeUndefined();
        });

        it('forwards locale to the service so name lookups can localize (Arabic)', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'location',
                    account_id: HOLDER_ACCOUNT_ID,
                    location_id: '507f1f77bcf86cd799439024',
                }),
                packages: [],
                holder_display_name: 'مركز دمشق',
            });

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}`)
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(shipmentsService.getShipmentByTrackingId).toHaveBeenCalledWith(
                trackingId,
                { locale: 'ar' }
            );
            expect(response.body.data.context.current_holder).toEqual({
                type: { key: 'holder.location', label: 'موقع' },
                display_name: 'مركز دمشق',
            });
        });

        it('direct by-tracking response is the Shipment View, not a scanner-result envelope', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'account',
                    account_id: HOLDER_ACCOUNT_ID,
                }),
                packages: [],
                holder_display_name: 'High Speed Logistics',
            });

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.result_type).toBeUndefined();
            expect(response.body.data.shipment_view).toBeUndefined();
            expect(response.body.data.action).toBeUndefined();
            expect(response.body.data.shipment).toBeUndefined();
            // Direct view exposes the holder display contract under `context`.
            expect(response.body.data.context.current_holder.display_name).toBe('High Speed Logistics');
        });

        it('scanner-result shipment_view branch carries the same safe holder display contract', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'account',
                    account_id: HOLDER_ACCOUNT_ID,
                }),
                packages: [],
                holder_display_name: 'High Speed Logistics',
            });
            shipmentsService.resolveScannerAction.mockReturnValue(null);

            const response = await request(app).get(
                `/shipments/by-tracking/${trackingId}/scanner-result`
            );

            expect(response.status).toBe(200);
            expect(response.body.data.result_type).toBe('shipment_view');
            const view = response.body.data.shipment_view;
            expect(view.context.current_holder).toEqual({
                type: { key: 'holder.account', label: 'Account' },
                display_name: 'High Speed Logistics',
            });
            expect(view.context.current_holder.account_id).toBeUndefined();
            expect(view.context.current_holder.location_id).toBeUndefined();
            expect(view.context.current_holder.user_id).toBeUndefined();
        });

        it('scanner-result shipment_view branch exposes localized delivery_type DisplayValue under context', async () => {
            // When scanner-result falls back to the shipment_view envelope and
            // visibility resolves to `context`, delivery_type must be present
            // on shipment_view.context as a DisplayValue { key, label } — same
            // contract as the direct by-tracking Context View.
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'account',
                    account_id: HOLDER_ACCOUNT_ID,
                }),
                packages: [],
                holder_display_name: 'High Speed Logistics',
            });
            shipmentsService.resolveScannerAction.mockReturnValue(null);

            const response = await request(app).get(
                `/shipments/by-tracking/${trackingId}/scanner-result`
            );

            expect(response.status).toBe(200);
            expect(response.body.data.result_type).toBe('shipment_view');
            const view = response.body.data.shipment_view;
            expect(view.visibility).toBe('context');
            expect(view.context.delivery_type).toEqual({
                key: 'shipment.delivery_type.to_address',
                label: 'To address',
            });
            // Raw schema string must not leak anywhere on the wire.
            expect(JSON.stringify(response.body)).not.toMatch(
                /"delivery_type"\s*:\s*"to_address"/
            );
        });

        it('scanner-result action.shipment.current_holder uses the same safe holder display contract', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildHolderShipment({
                    holder_type: 'account',
                    account_id: ACTOR_ACCOUNT_ID,
                }),
                packages: [],
                holder_display_name: 'Sender Co.',
            });
            shipmentsService.resolveScannerAction.mockReturnValue({
                key: 'shipment.pickup_from_sender',
                screen: 'confirm',
                method: 'POST',
                endpoint: '/shipments/507f1f77bcf86cd799439030/pickup-from-sender',
            });
            mockActiveAccountId = ACTOR_ACCOUNT_ID;

            const response = await request(app).get(
                `/shipments/by-tracking/${trackingId}/scanner-result`
            );

            expect(response.status).toBe(200);
            expect(response.body.data.result_type).toBe('action');
            const holder = response.body.data.shipment.current_holder;
            expect(holder).toEqual({
                type: { key: 'holder.account', label: 'Account' },
                display_name: 'Sender Co.',
            });
            expect(holder.account_id).toBeUndefined();
            expect(holder.location_id).toBeUndefined();
            expect(holder.user_id).toBeUndefined();
            expect(holder.holder_type).toBeUndefined();
        });
    });
});
