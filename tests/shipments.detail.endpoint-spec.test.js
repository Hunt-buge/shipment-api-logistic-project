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
    getShipmentViewById: jest.fn(),
    listShipments: jest.fn(),
    resolveScannerAction: jest.fn(),
    // The scanner-result controller pre-fetches both run gates before
    // calling `resolveScannerAction`. Both mocks return null (non-driver
    // default) so existing tests in this file are unaffected.
    loadDriverConfirmDeliveryRunGate: jest.fn().mockResolvedValue(null),
    loadPostCustodyConfirmDeliveryDriverRunGate: jest.fn().mockResolvedValue(null),
    // Detail-view next_action is out of scope for the city-localization
    // fix; default to null so the view builds. next_action locale
    // behavior is proven in shipments.detail-view.next-action.integration.
    resolveShipmentNextAction: jest.fn().mockReturnValue(null),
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
        collection_location_id: '507f1f77bcf86cd799439024',
        area: 'Mazzeh',
        address: 'Street 1',
        package_type_id: '507f1f77bcf86cd799439022',
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        unit_price: 0,
        total_amount: 0,
        fulfillment_type: 'network',
        origin_account_id: '507f1f77bcf86cd799439012',
        current_account_id: '507f1f77bcf86cd799439088',
        // Default to an empty route_chain so each visibility test opts in
        // explicitly via override.
        route_chain: { hops: [] },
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
        last_event_at: new Date('2026-01-01T02:00:00.000Z'),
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
            // route_chain is part of the response shape; top-level
            // partner_id is retired; planned_account_id never appears.
            route_chain: { hops: [] },
            origin_account_id: '507f1f77bcf86cd799439012',
            current_account_id: '507f1f77bcf86cd799439088',
            collection_location_id: '507f1f77bcf86cd799439024',
            status_reason_code: 'handover_confirmed',
            from_city_id: '507f1f77bcf86cd799439020',
            to_city_id: '507f1f77bcf86cd799439021',
            from_city_name: 'Hama',
            from_city_name_ar: '\u062d\u0645\u0627\u0629',
            to_city_name: 'Damascus',
            to_city_name_ar: '\u062f\u0645\u0634\u0642',
        });
        expect(response.body.data.last_event_at).toBeTruthy();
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
        expect(response.body.data.origin_account_id).toBeUndefined();
        expect(response.body.data.planned_account_id).toBeUndefined();
        expect(response.body.data.current_account_id).toBeUndefined();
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

    describe('Shipment View city localization (Translation Ownership)', () => {
        const AR_HAMA = 'حماة';
        const AR_DAMASCUS = 'دمشق';

        it('GET /shipments/:id/view with Accept-Language: ar emits Arabic from_city / to_city', async () => {
            shipmentsService.getShipmentViewById.mockResolvedValue({
                shipment: buildShipment({
                    current_account_id: mockActiveAccountId,
                    from_city_name: 'Hama',
                    from_city_name_ar: AR_HAMA,
                    to_city_name: 'Damascus',
                    to_city_name_ar: AR_DAMASCUS,
                }),
                packages: [],
            });

            const response = await request(app)
                .get('/shipments/507f1f77bcf86cd799439030/view')
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(response.body.data.from_city).toBe(AR_HAMA);
            expect(response.body.data.to_city).toBe(AR_DAMASCUS);
        });

        it('GET /shipments/:id/view with default/English locale keeps English from_city / to_city', async () => {
            shipmentsService.getShipmentViewById.mockResolvedValue({
                shipment: buildShipment({
                    current_account_id: mockActiveAccountId,
                    from_city_name: 'Hama',
                    from_city_name_ar: AR_HAMA,
                    to_city_name: 'Damascus',
                    to_city_name_ar: AR_DAMASCUS,
                }),
                packages: [],
            });

            const response = await request(app).get('/shipments/507f1f77bcf86cd799439030/view');

            expect(response.status).toBe(200);
            expect(response.body.data.from_city).toBe('Hama');
            expect(response.body.data.to_city).toBe('Damascus');
        });

        it('GET /shipments/by-tracking/:tracking_id with Accept-Language: ar emits Arabic city strings', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: '999999999999',
                    from_city_name: 'Hama',
                    from_city_name_ar: AR_HAMA,
                    to_city_name: 'Damascus',
                    to_city_name_ar: AR_DAMASCUS,
                }),
                packages: [{ package_tracking_id: '999999999999-01', package_index: 1 }],
            });

            const response = await request(app)
                .get('/shipments/by-tracking/999999999999')
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(response.body.data.from_city).toBe(AR_HAMA);
            expect(response.body.data.to_city).toBe(AR_DAMASCUS);
        });
    });

    describe('Shipment View package type (data-owned, structured detail contract)', () => {
        const AR_BOX = 'صندوق';
        const AR_BOXES = 'صناديق';
        const PACKAGE_TYPE_ID = '507f1f77bcf86cd799439022';

        function packageTypeRef(overrides = {}) {
            return {
                id: PACKAGE_TYPE_ID,
                key: 'box',
                name: 'Box',
                name_ar: AR_BOX,
                name_plural: 'Boxes',
                name_plural_ar: AR_BOXES,
                ...overrides,
            };
        }

        function routingRefs(overrides = {}) {
            return {
                collection_location: null,
                partner: null,
                route_chain_accounts: new Map(),
                route_chain_locations: new Map(),
                route_chain_partners: new Map(),
                route_chain_cities: new Map(),
                package_type: packageTypeRef(),
                ...overrides,
            };
        }

        it('GET /shipments/:id/view default locale returns the structured package_type and a singular package_summary label, and never leaks package_type_id', async () => {
            shipmentsService.getShipmentViewById.mockResolvedValue({
                shipment: buildShipment({
                    current_account_id: mockActiveAccountId,
                    package_count: 1,
                    package_type_name: 'Box',
                    package_type_name_ar: AR_BOX,
                }),
                packages: [],
                routing_refs: routingRefs(),
            });

            const response = await request(app).get('/shipments/507f1f77bcf86cd799439030/view');

            expect(response.status).toBe(200);
            expect(response.body.data.package_type).toEqual({
                id: PACKAGE_TYPE_ID,
                key: 'box',
                name: 'Box',
                name_plural: 'Boxes',
            });
            expect(response.body.data.package_summary).toEqual({
                count: 1,
                label: '1 Box',
            });
            expect(response.body.data.package_type_id).toBeUndefined();
            expect(response.body.data.package_type_name).toBeUndefined();
            expect(response.body.data.package_type_name_ar).toBeUndefined();
        });

        it('GET /shipments/:id/view with Accept-Language: ar returns Arabic singular/plural display names', async () => {
            shipmentsService.getShipmentViewById.mockResolvedValue({
                shipment: buildShipment({
                    current_account_id: mockActiveAccountId,
                    package_count: 3,
                }),
                packages: [],
                routing_refs: routingRefs(),
            });

            const response = await request(app)
                .get('/shipments/507f1f77bcf86cd799439030/view')
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(response.body.data.package_type).toEqual({
                id: PACKAGE_TYPE_ID,
                key: 'box',
                name: AR_BOX,
                name_plural: AR_BOXES,
            });
            expect(response.body.data.package_summary).toEqual({
                count: 3,
                label: `3 ${AR_BOXES}`,
            });
        });

        it('GET /shipments/:id/view with package_count > 1 uses the plural display name for the summary label', async () => {
            shipmentsService.getShipmentViewById.mockResolvedValue({
                shipment: buildShipment({
                    current_account_id: mockActiveAccountId,
                    package_count: 3,
                }),
                packages: [],
                routing_refs: routingRefs(),
            });

            const response = await request(app).get('/shipments/507f1f77bcf86cd799439030/view');

            expect(response.status).toBe(200);
            expect(response.body.data.package_summary).toEqual({
                count: 3,
                label: '3 Boxes',
            });
        });

        it('GET /shipments/by-tracking/:tracking_id with Accept-Language: ar keeps the lean { label } shape (public/base view is unchanged by SHA-66)', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: '999999999999',
                    package_type_name: 'Box',
                    package_type_name_ar: AR_BOX,
                }),
                packages: [{ package_tracking_id: '999999999999-01', package_index: 1 }],
            });

            const response = await request(app)
                .get('/shipments/by-tracking/999999999999')
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            expect(response.body.data.package_type).toEqual({ label: AR_BOX });
            expect(response.body.data.package_type_id).toBeUndefined();
            // The public tracking surface does not carry the detail package_summary.
            expect(response.body.data.package_summary).toBeUndefined();
        });

        it('GET /shipments/:id/view with an unresolved package type yields package_type null and a backend-owned generic package_summary label', async () => {
            shipmentsService.getShipmentViewById.mockResolvedValue({
                shipment: buildShipment({
                    current_account_id: mockActiveAccountId,
                    package_count: 1,
                    package_type_name: null,
                    package_type_name_ar: null,
                }),
                packages: [],
                routing_refs: routingRefs({ package_type: null }),
            });

            const response = await request(app).get('/shipments/507f1f77bcf86cd799439030/view');

            expect(response.status).toBe(200);
            expect(response.body.data.package_type).toBeNull();
            expect(response.body.data.package_summary).toEqual({
                count: 1,
                label: '1 package',
            });
            expect(response.body.data.package_type_id).toBeUndefined();
        });

        it('GET /shipments/:id/view with an unresolved package type and count > 1 returns the plural generic noun', async () => {
            shipmentsService.getShipmentViewById.mockResolvedValue({
                shipment: buildShipment({
                    current_account_id: mockActiveAccountId,
                    package_count: 4,
                }),
                packages: [],
                routing_refs: routingRefs({ package_type: null }),
            });

            const response = await request(app).get('/shipments/507f1f77bcf86cd799439030/view');

            expect(response.status).toBe(200);
            expect(response.body.data.package_summary).toEqual({
                count: 4,
                label: '4 packages',
            });
        });

        it('GET /shipments/:id/view with a package type missing its plural display field returns package_type null and the generic fallback', async () => {
            shipmentsService.getShipmentViewById.mockResolvedValue({
                shipment: buildShipment({
                    current_account_id: mockActiveAccountId,
                    package_count: 2,
                }),
                packages: [],
                routing_refs: routingRefs({
                    package_type: packageTypeRef({ name_plural: null, name_plural_ar: null }),
                }),
            });

            const response = await request(app).get('/shipments/507f1f77bcf86cd799439030/view');

            expect(response.status).toBe(200);
            // Plural is required for the structured contract; without it the
            // detail view degrades rather than fabricating a fake plural.
            expect(response.body.data.package_type).toBeNull();
            expect(response.body.data.package_summary).toEqual({
                count: 2,
                label: '2 packages',
            });
        });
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

        it('allows account when active matches a non-cancelled route_chain hop', async () => {
            setupShipment({
                origin_account_id: '507f1f77bcf86cd799439012',
                current_account_id: '507f1f77bcf86cd799439088',
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: '507f1f77bcf86cd799439099', status: 'pending' }],
                },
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

        it('allows operator driver when active account matches current_account_id', async () => {
            setupShipment({
                origin_account_id: '507f1f77bcf86cd799439012',
                current_account_id: '507f1f77bcf86cd799439088',
                route_chain: { hops: [] },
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

        it('allows customer admin/operations when active account matches origin_account_id', async () => {
            setupShipment({
                origin_account_id: '507f1f77bcf86cd799439012',
                current_account_id: '507f1f77bcf86cd799439088',
                route_chain: { hops: [] },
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
                origin_account_id: '507f1f77bcf86cd799439012',
                current_account_id: '507f1f77bcf86cd799439088',
                route_chain: { hops: [] },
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
                origin_account_id: '507f1f77bcf86cd799439012',
                current_account_id: '507f1f77bcf86cd799439088',
                route_chain: { hops: [] },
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
                    origin_account_id: '507f1f77bcf86cd799439012',
                    current_account_id: '507f1f77bcf86cd799439088',
                    route_chain: { hops: [] },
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
                    origin_account_id: '507f1f77bcf86cd799439012',
                    current_account_id: '507f1f77bcf86cd799439088',
                    route_chain: { hops: [] },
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
                    origin_account_id: '507f1f77bcf86cd799439012',
                    current_account_id: '507f1f77bcf86cd799439088',
                    route_chain: { hops: [] },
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
                    origin_account_id: '507f1f77bcf86cd799439012',
                    current_account_id: null,
                    route_chain: { hops: [] },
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
                    origin_account_id: '507f1f77bcf86cd799439012',
                    current_account_id: '507f1f77bcf86cd799439088',
                    route_chain: { hops: [] },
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
                    origin_account_id: '507f1f77bcf86cd799439012',
                    current_account_id: '507f1f77bcf86cd799439088',
                    route_chain: { hops: [] },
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
            expect(data.origin_account_id).toBeUndefined();
            expect(data.planned_account_id).toBeUndefined();
            expect(data.current_account_id).toBeUndefined();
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
            expect(data.origin_account_id).toBeUndefined();
            expect(data.planned_account_id).toBeUndefined();
            expect(data.context.origin_account_id).toBeUndefined();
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

        it('Context View delivery_type localizes collection_location key', async () => {
            // Confirms the second known schema value also resolves to a
            // DisplayValue and that the raw schema string never leaks.
            setupShipment({ delivery_type: 'collection_location' });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            expect(response.body.data.context.delivery_type).toEqual({
                key: 'shipment.delivery_type.collection_location',
                label: 'Collection location',
            });
            expect(JSON.stringify(response.body)).not.toMatch(
                /"delivery_type"\s*:\s*"collection_location"/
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

        it('timeline uses stable non-sensitive keys and backend-resolved labels for the no-handoff baseline', async () => {
            setupShipment({ current_status: 'in_transit' });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            const timeline = response.body.data.timeline;
            expect(timeline.map((t) => t.key)).toEqual([
                'created',
                'picked_up',
                'out_for_delivery',
                'delivered',
            ]);
            expect(timeline.map((t) => t.label)).toEqual([
                'Shipment created',
                'Picked up',
                'Out for delivery',
                'Delivered',
            ]);
            expect(timeline[0].status).toBe('completed');
            expect(timeline[1].status).toBe('current');
            expect(timeline[2].status).toBe('pending');
            expect(timeline[3].status).toBe('pending');
            // No internal action names or admin/driver identifiers in public output.
            expect(timeline.some((entry) => entry.actor_label !== undefined)).toBe(false);
        });

        it('event-backed timeline emits handed_to_shipping_partner and arrived_at_destination_city with carrier actor labels', async () => {
            const created_at = new Date('2026-05-01T00:00:00.000Z');
            const picked_up_at = new Date('2026-05-01T01:00:00.000Z');
            const handed_to_a_at = new Date('2026-05-01T02:00:00.000Z');
            const a_driver_custody_at = new Date('2026-05-01T02:30:00.000Z');
            const arrived_at_b_at = new Date('2026-05-01T03:00:00.000Z');
            const out_for_delivery_at = new Date('2026-05-01T04:00:00.000Z');
            const delivered_at = new Date('2026-05-01T05:00:00.000Z');

            const carrierAId = '507f1f77bcf86cd799439401';
            const carrierBId = '507f1f77bcf86cd799439402';

            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'delivered',
                    current_account_id: carrierBId,
                    delivery_type: 'to_address',
                    created_at,
                    last_event_at: delivered_at,
                    route_chain: {
                        hops: [
                            { index: 0, type: 'account', account_id: carrierAId, status: 'completed' },
                            { index: 1, type: 'account', account_id: carrierBId, status: 'active' },
                        ],
                    },
                }),
                packages: [],
                events: [
                    { event_type: 'created', confirmation_state: 'confirmed', created_at, to_holder: { holder_type: 'account', account_id: '507f1f77bcf86cd799439012' } },
                    { event_type: 'picked_up', confirmation_state: 'reported', created_at: picked_up_at },
                    { event_type: 'transferred', confirmation_state: 'confirmed', created_at: handed_to_a_at, to_holder: { holder_type: 'account', account_id: carrierAId } },
                    // Carrier A's driver takes custody to move the shipment
                    // toward the destination city — this is the qualifying
                    // evidence for `heading_to_destination_city`.
                    { event_type: 'transferred', confirmation_state: 'confirmed', created_at: a_driver_custody_at, reported_by_account_id: carrierAId, to_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439555' } },
                    { event_type: 'transferred', confirmation_state: 'confirmed', created_at: arrived_at_b_at, to_holder: { holder_type: 'account', account_id: carrierBId } },
                    { event_type: 'out_for_delivery', confirmation_state: 'reported', created_at: out_for_delivery_at },
                    { event_type: 'delivered', confirmation_state: 'reported', created_at: delivered_at, to_holder: { holder_type: 'recipient' } },
                ],
                route_chain_accounts: new Map([
                    [carrierAId, { id: carrierAId, name: 'Carrier A' }],
                    [carrierBId, { id: carrierBId, name: 'Carrier B' }],
                ]),
            });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app).get(`/shipments/by-tracking/${trackingId}`);

            expect(response.status).toBe(200);
            const timeline = response.body.data.timeline;
            expect(timeline.map((t) => t.key)).toEqual([
                'created',
                'picked_up',
                'handed_to_shipping_partner',
                'heading_to_destination_city',
                'arrived_at_destination_city',
                'out_for_delivery',
                'delivered',
            ]);
            expect(timeline.map((t) => t.status)).toEqual([
                'completed',
                'completed',
                'completed',
                'completed',
                'completed',
                'completed',
                'current',
            ]);
            const byKey = Object.fromEntries(timeline.map((entry) => [entry.key, entry]));
            expect(byKey.handed_to_shipping_partner.actor_label).toBe('Carrier A');
            expect(byKey.heading_to_destination_city.actor_label).toBeUndefined();
            expect(byKey.arrived_at_destination_city.actor_label).toBe('Carrier B');
            expect(byKey.handed_to_shipping_partner.timestamp).toBe(handed_to_a_at.toISOString());
            // Heading completes from the carrier-driver custody event, not
            // from the account handoff.
            expect(byKey.heading_to_destination_city.timestamp).toBe(a_driver_custody_at.toISOString());
            expect(byKey.arrived_at_destination_city.timestamp).toBe(arrived_at_b_at.toISOString());
            expect(byKey.delivered.timestamp).toBe(delivered_at.toISOString());

            // Public privacy: no admin/driver/user names, no IDs, no internal action names.
            const flatTimeline = JSON.stringify(timeline);
            expect(flatTimeline).not.toMatch(/transfer_to_account|receive_from_account|dispatch_to_driver/);
            expect(flatTimeline).not.toMatch(/driver|admin|user_id/i);
            expect(response.body.data.context.timeline).toBeUndefined();
        });

        it('event-backed Arabic timeline labels resolve through the backend dictionary', async () => {
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildShipment({
                    tracking_id: trackingId,
                    current_status: 'in_transit',
                    delivery_type: 'to_address',
                    route_chain: {
                        hops: [
                            { index: 0, type: 'account', account_id: '507f1f77bcf86cd799439401', status: 'active' },
                        ],
                    },
                }),
                packages: [],
                events: [
                    { event_type: 'created', confirmation_state: 'confirmed', created_at: new Date('2026-05-01T00:00:00.000Z') },
                    { event_type: 'picked_up', confirmation_state: 'reported', created_at: new Date('2026-05-01T01:00:00.000Z') },
                    { event_type: 'transferred', confirmation_state: 'confirmed', created_at: new Date('2026-05-01T02:00:00.000Z'), to_holder: { holder_type: 'account', account_id: '507f1f77bcf86cd799439401' } },
                ],
                route_chain_accounts: new Map([
                    ['507f1f77bcf86cd799439401', { id: '507f1f77bcf86cd799439401', name: 'شركة الشحن' }],
                ]),
            });
            mockActiveAccountId = INVOLVED_ACCOUNT_ID;

            const response = await request(app)
                .get(`/shipments/by-tracking/${trackingId}`)
                .set('Accept-Language', 'ar');

            expect(response.status).toBe(200);
            const labelsByKey = Object.fromEntries(response.body.data.timeline.map((t) => [t.key, t.label]));
            expect(labelsByKey.created).toBe('تم إنشاء الشحنة');
            expect(labelsByKey.picked_up).toBe('تم الاستلام');
            expect(labelsByKey.handed_to_shipping_partner).toBe('تم التسليم إلى شركة الشحن');
            expect(labelsByKey.heading_to_destination_city).toBe('في الطريق إلى مدينة الوجهة');
            expect(labelsByKey.out_for_delivery).toBe('في طريقه للتسليم');
            expect(labelsByKey.delivered).toBe('تم التسليم');
            // Dynamic carrier names stay data-owned (not translated through catalogues).
            const handedEntry = response.body.data.timeline.find((t) => t.key === 'handed_to_shipping_partner');
            expect(handedEntry.actor_label).toBe('شركة الشحن');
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
                origin_account_id: INVOLVED_ACCOUNT_ID,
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
                // Pending route_chain hop on the actor account so visibility
                // is `context` via non-cancelled hop standing.
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: HOLDER_ACCOUNT_ID, status: 'pending' }],
                },
            });
        }

        beforeEach(() => {
            // Active account matches the route_chain hop in buildHolderShipment
            // so visibility is `context`.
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
                expect.objectContaining({ locale: 'ar' })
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
    });
});
