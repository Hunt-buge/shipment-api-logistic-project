// V3 Phase 2A — endpoint-spec tests for POST /shipments/:id/events.
//
// Covers route wiring, validation rejections, and the controller's mapping
// from service errors to HTTP status. The shipments.service is fully mocked;
// these tests do NOT exercise the service implementation (that is covered by
// shipments.event-command.service.test.js).

const express = require('express');
const request = require('supertest');

let mockAccountId = '507f1f77bcf86cd799439001';
let mockRoleStatus = 'ok'; // 'ok' | 'forbidden'
let mockAccountContextStatus = 'ok'; // 'ok' | 'missing'
let mockAuthStatus = 'ok'; // 'ok' | 'unauthenticated'
let mockAccountType = 'operator';
// Active user's role on the active account context. The role-allowlist
// mock honors this: if mockUserRole is not in the route's allowed list,
// the mock returns 403 — same shape as the real requireAccountRoles
// middleware. Defaults to 'admin' so existing tests are unaffected.
let mockUserRole = 'admin'; // 'admin' | 'operations' | 'driver' | other

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    if (mockAuthStatus === 'unauthenticated') {
        return res.status(401).json({ message_key: 'auth.unauthenticated' });
    }
    req.user = { user_id: '507f1f77bcf86cd799439010' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (mockAccountContextStatus === 'missing') {
        return res.status(400).json({ message_key: 'account_context.missing_account_id' });
    }
    req.account = { _id: mockAccountId, account_type: mockAccountType, is_active: true };
    req.activeMembership = { _id: '507f1f77bcf86cd799439013', role: mockUserRole };
    req.userRoles = [{ account_id: { _id: mockAccountId }, role: mockUserRole }];
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => (allowed) => (req, res, next) => {
    if (mockRoleStatus === 'forbidden') {
        return res.status(403).json({ message_key: 'auth.forbidden' });
    }
    // Mirror the real middleware: 403 when the active user's role on the
    // active account context isn't in the route's allowed list. This mirrors
    // the current /events contract: operations/drivers are intentionally
    // blocked and only active operator-admin reaches the service.
    if (Array.isArray(allowed) && !allowed.includes(mockUserRole)) {
        return res.status(403).json({ message_key: 'auth.forbidden' });
    }
    next();
});

jest.mock('../src/modules/shipments/shipments.service', () => ({
    createShipment: jest.fn(),
    generateLabels: jest.fn(),
    getShipmentById: jest.fn(),
    getShipmentByTrackingId: jest.fn(),
    getShipmentScannerResultByTrackingId: jest.fn(),
    listShipments: jest.fn(),
    assignShipment: jest.fn(),
    unassignShipment: jest.fn(),
    resolveScannerAction: jest.fn(),
    recordShipmentEvent: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const CONTACT_ID = '507f1f77bcf86cd799439022';
const DRIVER_USER_ID = '507f1f77bcf86cd799439011';
const LOCATION_ID = '507f1f77bcf86cd799439020';
const PARTNER_ID = '507f1f77bcf86cd799439021';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

function buildBody(overrides = {}) {
    return {
        event_type: 'picked_up',
        confirmation_state: 'reported',
        from_holder: { holder_type: 'sender', contact_id: CONTACT_ID },
        to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        ...overrides,
    };
}

describe('POST /shipments/:id/events — V3 Phase 2A', () => {
    const app = buildApp();

    beforeEach(() => {
        jest.clearAllMocks();
        mockAccountId = '507f1f77bcf86cd799439001';
        mockRoleStatus = 'ok';
        mockAccountContextStatus = 'ok';
        mockAuthStatus = 'ok';
        mockAccountType = 'operator';
        mockUserRole = 'admin';

        // V3 Phase 2B contract: the service returns BOTH the recorded
        // event AND the recomputed projection delta. The controller
        // surfaces them under `data.event` and `data.shipment_projection`.
        shipmentsService.recordShipmentEvent.mockResolvedValue({
            event: {
                _id: '507f1f77bcf86cd799439040',
                shipment_id: SHIPMENT_ID,
                sequence_no: 2,
                event_type: 'picked_up',
                from_holder: { holder_type: 'sender', contact_id: CONTACT_ID },
                to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                confirmation_state: 'reported',
                corrects_event_id: null,
                initiated_by_user_id: '507f1f77bcf86cd799439010',
                reported_by_account_id: '507f1f77bcf86cd799439001',
                created_at: new Date('2026-05-02T00:00:00.000Z'),
                updated_at: new Date('2026-05-02T00:00:00.000Z'),
            },
            projection: {
                current_status: 'in_transit',
                current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                current_account_id: '507f1f77bcf86cd799439001',
                last_event_at: new Date('2026-05-02T00:00:00.000Z'),
            },
        });
    });

    describe('happy path', () => {
        it('returns 201 with the recorded event envelope', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());

            expect(response.status).toBe(201);
            expect(response.body.message_key).toBe('success.shipment_event_recorded');
            expect(response.body.data.event).toEqual(expect.objectContaining({
                _id: '507f1f77bcf86cd799439040',
                shipment_id: SHIPMENT_ID,
                sequence_no: 2,
                event_type: 'picked_up',
                confirmation_state: 'reported',
                corrects_event_id: null,
                initiated_by_user_id: '507f1f77bcf86cd799439010',
                reported_by_account_id: '507f1f77bcf86cd799439001',
            }));
            expect(response.body.data.event.from_holder).toEqual(expect.objectContaining({ holder_type: 'sender' }));
            expect(response.body.data.event.to_holder).toEqual(expect.objectContaining({ holder_type: 'driver' }));
        });

        it('forwards account + user + initiated_by_user_id to the service', async () => {
            await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());

            expect(shipmentsService.recordShipmentEvent).toHaveBeenCalledTimes(1);
            const [shipmentArg, payloadArg, contextArg] = shipmentsService.recordShipmentEvent.mock.calls[0];
            expect(shipmentArg).toBe(SHIPMENT_ID);
            expect(payloadArg).toEqual(expect.objectContaining({
                event_type: 'picked_up',
                confirmation_state: 'reported',
            }));
            // V3 Phase 2A1: the controller MUST forward the authenticated
            // user object so the service can derive confirmation_state.
            expect(contextArg).toEqual(expect.objectContaining({
                account: expect.objectContaining({ _id: mockAccountId }),
                user: expect.objectContaining({ user_id: '507f1f77bcf86cd799439010' }),
                initiated_by_user_id: '507f1f77bcf86cd799439010',
            }));
        });

        it('forwards client confirmation_state as advisory only (controller does not pre-derive)', async () => {
            // The controller must NOT pre-resolve or strip the client value;
            // it forwards whatever the body has and lets the service derive.
            // (The service mock captures it; in production the service ignores
            // it and uses deriveConfirmationState.)
            await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ confirmation_state: 'confirmed' }));

            const [, payloadArg] = shipmentsService.recordShipmentEvent.mock.calls[0];
            expect(payloadArg.confirmation_state).toBe('confirmed');
        });

        // V3 Phase 2B: the response now includes the four updated
        // projection fields under `data.shipment_projection`. The full
        // shipment is still NOT returned (clients fetch it from the
        // read endpoints), and projection fields are NOT promoted to
        // the top of `data` — they live nested under
        // `data.shipment_projection`.
        it('returns the recomputed projection under data.shipment_projection (Phase 2B)', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());

            expect(response.body.data).toHaveProperty('shipment_projection');
            expect(response.body.data.shipment_projection).toEqual(expect.objectContaining({
                current_status: 'in_transit',
                current_holder: expect.objectContaining({
                    holder_type: 'driver',
                    user_id: DRIVER_USER_ID,
                }),
                current_account_id: '507f1f77bcf86cd799439001',
            }));
            expect(response.body.data.shipment_projection.last_event_at).toBeTruthy();

            // The full shipment is intentionally NOT returned from this
            // endpoint; projection fields are nested under
            // `data.shipment_projection` and never promoted to the top
            // of `data`.
            expect(response.body.data).not.toHaveProperty('shipment');
            expect(response.body.data).not.toHaveProperty('current_status');
            expect(response.body.data).not.toHaveProperty('current_holder');
        });

        it('does not surface shipment_projection when the service returns no projection (defensive)', async () => {
            shipmentsService.recordShipmentEvent.mockResolvedValueOnce({
                event: {
                    _id: '507f1f77bcf86cd799439041',
                    shipment_id: SHIPMENT_ID,
                    sequence_no: 3,
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: { holder_type: 'location', location_id: '507f1f77bcf86cd799439020' },
                    confirmation_state: 'reported',
                    corrects_event_id: null,
                    initiated_by_user_id: '507f1f77bcf86cd799439010',
                    reported_by_account_id: '507f1f77bcf86cd799439001',
                    created_at: new Date('2026-05-02T01:00:00.000Z'),
                    updated_at: new Date('2026-05-02T01:00:00.000Z'),
                },
                projection: null,
            });

            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());

            expect(response.status).toBe(201);
            expect(response.body.data).toHaveProperty('event');
            expect(response.body.data.shipment_projection).toBeNull();
        });
    });

    describe('auth / context / role enforcement', () => {
        it('rejects when auth middleware fails', async () => {
            mockAuthStatus = 'unauthenticated';
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(401);
            expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
        });

        it('rejects when active account context is missing', async () => {
            mockAccountContextStatus = 'missing';
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(400);
            expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
        });

        it('rejects when role middleware forbids', async () => {
            mockRoleStatus = 'forbidden';
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(403);
            expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
        });

        it('allows operator admin to record events', async () => {
            mockAccountType = 'operator';
            mockUserRole = 'admin';
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(201);
            expect(shipmentsService.recordShipmentEvent).toHaveBeenCalledTimes(1);
        });

        it('rejects operator operations role', async () => {
            mockAccountType = 'operator';
            mockUserRole = 'operations';
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(403);
            expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
        });

        it('rejects operator driver role', async () => {
            mockAccountType = 'operator';
            mockUserRole = 'driver';
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(403);
            expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
        });

        it('rejects non-operator admin active account', async () => {
            mockAccountType = 'logistics';
            mockUserRole = 'admin';
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(403);
            expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
        });

        it('rejects unrelated role (e.g. accountant) with 403', async () => {
            mockUserRole = 'accountant';
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(403);
            expect(response.body.message_key).toBe('auth.forbidden');
            expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
        });
    });

    describe('payload validation', () => {
        it('rejects invalid :id', async () => {
            const response = await request(app)
                .post('/shipments/not-a-mongo-id/events')
                .send(buildBody());
            expect(response.status).toBe(400);
            expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
        });

        for (const event_type of ['created', 'create_shipment', 'receive_at_location', 'handover_to_account', 'dispatch_to_driver', 'deliver_to_recipient', 'delivery_attempted', 'delivery_failed', 'return_started', 'returned', 'corrected', 'disputed', 'cancelled']) {
            it(`rejects deferred / legacy event_type: ${event_type}`, async () => {
                const response = await request(app)
                    .post(`/shipments/${SHIPMENT_ID}/events`)
                    .send(buildBody({ event_type }));
                expect(response.status).toBe(400);
                expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_event_type_invalid');
                expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
            });
        }

        for (const confirmation_state of ['rejected', 'corrected', 'disputed', 'unconfirmed', 'mystery']) {
            it(`rejects deferred / invalid confirmation_state: ${confirmation_state}`, async () => {
                const response = await request(app)
                    .post(`/shipments/${SHIPMENT_ID}/events`)
                    .send(buildBody({ confirmation_state }));
                expect(response.status).toBe(400);
                expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_confirmation_state_invalid');
                expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
            });
        }

        it('rejects missing event_type', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send({
                    confirmation_state: 'reported',
                    from_holder: { holder_type: 'sender', contact_id: CONTACT_ID },
                    to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                });
            expect(response.status).toBe(400);
        });

        // V3 Phase 2A1: confirmation_state is server-derived. Missing /
        // null in the request body is allowed; the service derives the
        // final value from event_type + holders + actor context. The
        // controller still surfaces 201 with the recorded event.
        it('accepts missing confirmation_state (server derives final value)', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send({
                    event_type: 'picked_up',
                    from_holder: { holder_type: 'sender', contact_id: CONTACT_ID },
                    to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                });
            expect(response.status).toBe(201);
            // The service mock returns confirmation_state = 'reported' in the
            // recorded envelope; the request body did NOT supply one.
            expect(response.body.data.event.confirmation_state).toBe('reported');
        });

        it('accepts null confirmation_state (server derives final value)', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ confirmation_state: null }));
            expect(response.status).toBe(201);
        });

        it('rejects missing from_holder', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ from_holder: undefined }));
            expect(response.status).toBe(400);
        });

        it('rejects missing to_holder', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ to_holder: undefined }));
            expect(response.status).toBe(400);
        });

        it('rejects holder_type = contact', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ from_holder: { holder_type: 'contact', contact_id: CONTACT_ID } }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_from_holder_holder_type_invalid');
        });

        it('rejects sender holder carrying account_id', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({
                    from_holder: { holder_type: 'sender', account_id: '507f1f77bcf86cd799439001' },
                }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_from_holder_person_holder_authority_forbidden');
        });

        it('rejects recipient holder carrying location_id', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({
                    to_holder: { holder_type: 'recipient', location_id: LOCATION_ID },
                }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_to_holder_person_holder_authority_forbidden');
        });

        it('rejects recipient holder carrying partner_id', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({
                    to_holder: { holder_type: 'recipient', partner_id: PARTNER_ID },
                }));
            expect(response.status).toBe(400);
        });

        it('rejects account holder missing account_id', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ from_holder: { holder_type: 'account' } }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_from_holder_account_id_required');
        });

        it('rejects driver holder missing user_id', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ to_holder: { holder_type: 'driver' } }));
            expect(response.status).toBe(400);
        });

        it('rejects location holder missing location_id', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ to_holder: { holder_type: 'location' } }));
            expect(response.status).toBe(400);
        });

        it('rejects partner holder missing partner_id', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ to_holder: { holder_type: 'partner' } }));
            expect(response.status).toBe(400);
        });

        it('rejects non-null corrects_event_id', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ corrects_event_id: '507f1f77bcf86cd799439055' }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_corrects_event_id_forbidden');
        });

        it('rejects unknown top-level fields', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({ status_before: 'created', occurred_at: new Date().toISOString() }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.some((e) => e.message_key === 'validation.shipment_event_field_not_allowed')).toBe(true);
        });

        it('rejects unknown holder fields', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, action: 'pickup' },
                }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_from_holder_unknown_field');
        });

        // V3 Phase 2A1 trust boundary: client cannot smuggle a fabricated
        // account_id on a location/partner holder. Validation rejects at
        // the wire layer before the service runs.
        it('rejects to_holder.location with smuggled account_id (Phase 2A1 trust boundary)', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: {
                        holder_type: 'location',
                        location_id: LOCATION_ID,
                        account_id: '507f1f77bcf86cd799439001',
                    },
                }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_to_holder_holder_ref_not_allowed');
            expect(shipmentsService.recordShipmentEvent).not.toHaveBeenCalled();
        });

        it('rejects to_holder.partner with smuggled account_id (Phase 2A1 trust boundary)', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({
                    event_type: 'transferred',
                    from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    to_holder: {
                        holder_type: 'partner',
                        partner_id: PARTNER_ID,
                        account_id: '507f1f77bcf86cd799439001',
                    },
                }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_to_holder_holder_ref_not_allowed');
        });

        it('rejects driver holder carrying smuggled account_id (Phase 2A1 trust boundary)', async () => {
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody({
                    to_holder: {
                        holder_type: 'driver',
                        user_id: DRIVER_USER_ID,
                        account_id: '507f1f77bcf86cd799439001',
                    },
                }));
            expect(response.status).toBe(400);
            expect(response.body.errors?.[0]?.message_key).toBe('validation.shipment_event_to_holder_holder_ref_not_allowed');
        });
    });

    describe('controller error mapping', () => {
        it('maps shipment_not_found → 404', async () => {
            shipmentsService.recordShipmentEvent.mockRejectedValue(new Error('shipment_not_found'));
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(404);
            expect(response.body.message_key).toBe('validation.shipment_not_found');
        });

        it('maps shipment_event_no_standing → 403', async () => {
            shipmentsService.recordShipmentEvent.mockRejectedValue(new Error('shipment_event_no_standing'));
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(403);
            expect(response.body.message_key).toBe('validation.shipment_event_no_standing');
        });

        it('maps shipment_event_sequence_conflict → 409', async () => {
            shipmentsService.recordShipmentEvent.mockRejectedValue(new Error('shipment_event_sequence_conflict'));
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(409);
            expect(response.body.message_key).toBe('validation.shipment_event_sequence_conflict');
        });

        it('maps service-side payload-invalid → 400', async () => {
            shipmentsService.recordShipmentEvent.mockRejectedValue(new Error('shipment_event_payload_invalid'));
            const response = await request(app)
                .post(`/shipments/${SHIPMENT_ID}/events`)
                .send(buildBody());
            expect(response.status).toBe(400);
            expect(response.body.message_key).toBe('validation.shipment_event_payload_invalid');
        });
    });
});
