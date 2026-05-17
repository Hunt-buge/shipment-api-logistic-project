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

    describe('scanner action does not revive legacy v3-removed lifecycle actions', () => {
        // Pickup scanner preflight is now enabled (see
        // tests/shipments.scanner-result.pickup.test.js for the eligible-driver
        // contract). The cases below pin the v3-removal invariant: regardless
        // of whether the resolver returns a pickup descriptor or null, it
        // must never re-emit pre-v3 lifecycle keys/endpoints such as
        // pickup-from-sender / receive-at-location / handover-to-account /
        // dispatch-to-driver / deliver-to-recipient.
        it('returns null for a clearly-ineligible scanner context (no standing source)', () => {
            // The fixture below intentionally omits origin_account_id /
            // current_account_id and supplies an empty route_chain, so
            // hasAccountStanding fails. The previous "always null" framing
            // relied on this same gap implicitly; the assertion is now
            // explicit about why.
            const ineligibleShipment = {
                shipment: {
                    _id: SHIPMENT_ID,
                    current_status: 'awaiting_pickup',
                    handover_method: 'request_pickup',
                    current_holder: {
                        holder_type: 'account',
                        account_id: '507f1f77bcf86cd799439099',
                    },
                },
            };
            const driverContextOnNonStandingAccount = {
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

            expect(
                shipmentsService.resolveScannerAction(ineligibleShipment, driverContextOnNonStandingAccount)
            ).toBeNull();
        });

        it('does not return any legacy lifecycle endpoint or action key for the empty/null branch', () => {
            const result = shipmentsService.resolveScannerAction({ shipment: {} }, {});
            const json = JSON.stringify(result);
            expect(json).not.toMatch(/pickup-from-sender/);
            expect(json).not.toMatch(/receive-at-location/);
            expect(json).not.toMatch(/handover-to-account/);
            expect(json).not.toMatch(/dispatch-to-driver/);
            expect(json).not.toMatch(/deliver-to-recipient/);
            expect(json).not.toMatch(/shipment\.pickup_from_sender/);
        });

        it('does not return any legacy lifecycle endpoint or action key when the eligible-driver pickup descriptor IS emitted', () => {
            // Eligible: shipment in `created`, origin matches active account,
            // current_holder is the same origin account, driver is on that
            // account. The resolver returns a pickup descriptor — this case
            // pins that the descriptor contains zero legacy strings even
            // when it is non-null.
            const accountId = '507f1f77bcf86cd799439099';
            const result = shipmentsService.resolveScannerAction(
                {
                    shipment: {
                        _id: SHIPMENT_ID,
                        current_status: 'awaiting_pickup',
                        origin_account_id: accountId,
                        current_account_id: accountId,
                        route_chain: { hops: [] },
                        partner_id: null,
                        current_holder: {
                            holder_type: 'account',
                            account_id: accountId,
                        },
                    },
                },
                {
                    account: { _id: accountId },
                    user: { user_id: '507f1f77bcf86cd799439055' },
                    userRoles: [
                        {
                            role: 'driver',
                            is_active: true,
                            is_deleted: false,
                            user_id: '507f1f77bcf86cd799439055',
                            account_id: { _id: accountId },
                        },
                    ],
                    activeMembership: { role: 'driver' },
                }
            );

            // Sanity: the resolver actually emitted a pickup descriptor.
            expect(result).not.toBeNull();
            expect(result.key).toBe('pickup');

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
