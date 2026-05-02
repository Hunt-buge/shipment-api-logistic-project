// Phase 1 v3 contract proof: the legacy lifecycle action surface is
// physically gone from the backend. These tests intentionally do not
// reintroduce any pre-v3 payload vocabulary (no `confirmation_method`,
// `override_reason`, `to_holder_type`, `status_before`, `status_after`,
// `occurred_at`, `proof_ref`). Full lifecycle behavioral coverage will be
// reintroduced once the v3 event-command phase lands.

const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    req.account = { _id: '507f1f77bcf86cd799439099', account_type: 'logistics', is_active: true };
    req.activeMembership = { account_id: { _id: '507f1f77bcf86cd799439099' }, role: 'driver' };
    req.userRoles = [req.activeMembership];
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsController = require('../src/modules/shipments/shipments.controller');
const shipmentsValidation = require('../src/modules/shipments/shipments.validation');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

describe('shipments — v3 Phase 1 legacy lifecycle removal', () => {
    const SHIPMENT_ID = '507f1f77bcf86cd799439030';
    const LEGACY_PATHS = [
        `/shipments/${SHIPMENT_ID}/pickup-from-sender`,
        `/shipments/${SHIPMENT_ID}/receive-at-location`,
        `/shipments/${SHIPMENT_ID}/handover-to-account`,
        `/shipments/${SHIPMENT_ID}/dispatch-to-driver`,
        `/shipments/${SHIPMENT_ID}/deliver-to-recipient`,
    ];

    describe('legacy lifecycle action endpoints are not mounted', () => {
        let app;

        beforeAll(() => {
            app = buildApp();
        });

        for (const path of LEGACY_PATHS) {
            it(`POST ${path} → 404`, async () => {
                const res = await request(app).post(path).send({});
                expect(res.status).toBe(404);
            });
        }
    });

    describe('legacy lifecycle service functions are not exported', () => {
        const REMOVED_SERVICE_EXPORTS = [
            'pickupFromSender',
            'receiveAtLocation',
            'handoverToAccount',
            'dispatchToDriver',
            'deliverToRecipient',
        ];

        for (const name of REMOVED_SERVICE_EXPORTS) {
            it(`shipments.service does not export ${name}`, () => {
                expect(shipmentsService[name]).toBeUndefined();
            });
        }
    });

    describe('legacy lifecycle controller handlers are not exported', () => {
        const REMOVED_CONTROLLER_EXPORTS = [
            'pickupFromSender',
            'receiveAtLocation',
            'handoverToAccount',
            'dispatchToDriver',
            'deliverToRecipient',
        ];

        for (const name of REMOVED_CONTROLLER_EXPORTS) {
            it(`shipments.controller does not export ${name}`, () => {
                expect(shipmentsController[name]).toBeUndefined();
            });
        }
    });

    describe('legacy lifecycle validators are not exported', () => {
        const REMOVED_VALIDATORS = [
            'pickupFromSenderValidation',
            'receiveAtLocationValidation',
            'handoverToAccountValidation',
            'dispatchToDriverValidation',
            'deliverToRecipientValidation',
        ];

        for (const name of REMOVED_VALIDATORS) {
            it(`shipments.validation does not export ${name}`, () => {
                expect(shipmentsValidation[name]).toBeUndefined();
            });
        }
    });

    describe('scanner action does not resolve or dispatch legacy lifecycle actions', () => {
        it('resolveScannerAction returns null regardless of input', () => {
            const eligibleShipment = {
                shipment: {
                    _id: SHIPMENT_ID,
                    current_status: 'created',
                    fulfillment_account_id: '507f1f77bcf86cd799439099',
                    handover_method: 'request_pickup',
                    current_holder: {
                        holder_type: 'account',
                        account_id: '507f1f77bcf86cd799439099',
                    },
                },
            };
            const eligibleContext = {
                account: { _id: '507f1f77bcf86cd799439099' },
                user: { user_id: '507f1f77bcf86cd799439055' },
                userRoles: [
                    {
                        role: 'driver',
                        is_active: true,
                        user_id: '507f1f77bcf86cd799439055',
                        account_id: { _id: '507f1f77bcf86cd799439099' },
                    },
                ],
                activeMembership: { role: 'driver' },
            };

            // Even with a previously-eligible shipment + actor, no legacy
            // action is dispatched in v3 Phase 1.
            expect(shipmentsService.resolveScannerAction(eligibleShipment, eligibleContext)).toBeNull();
        });

        it('does not return any legacy lifecycle endpoint or action key', () => {
            const result = shipmentsService.resolveScannerAction({ shipment: {} }, {});
            // Whatever the service returns must not carry pre-v3 lifecycle wiring.
            const json = JSON.stringify(result);
            expect(json).not.toMatch(/pickup-from-sender/);
            expect(json).not.toMatch(/receive-at-location/);
            expect(json).not.toMatch(/handover-to-account/);
            expect(json).not.toMatch(/dispatch-to-driver/);
            expect(json).not.toMatch(/deliver-to-recipient/);
            expect(json).not.toMatch(/shipment\.pickup_from_sender/);
        });
    });
});
