// Scan / Track Action Parity — Slice 0 contract lock; Slice 1 assertions live.
//
// Slice 0 originally landed all parity laws in this file as `test.todo`
// entries. Slice 1 (Backend Descriptor Shape Parity) replaces two of those
// todos with real assertions:
//
//   - scanner action descriptor includes key, label, endpoint, method,
//     requires (Law 6);
//   - detail next_action descriptor uses the same action shape (Law 6).
//
// All other parity laws remain pending until the matching slice lands its
// runtime change (Slices 2–6 in the implementation plan).
//
// References:
//   - docs/architecture/scan-track-action-parity-implementation-plan.md
//   - docs/architecture/scan-track-action-parity-audit.md
//   - docs/architecture/ai-development-prompting-guide.md § 8 (Project Laws)

const express = require('express');
const request = require('supertest');

let mockAccountContext;

jest.mock('../src/middleware/auth.middleware', () => (req, _res, next) => {
    req.user = { user_id: mockAccountContext?.user?.user_id ?? '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) {
        return res.status(400).json({ message: 'no_account_context' });
    }
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    req.userRoles = mockAccountContext.userRoles ?? [];
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (_req, _res, next) => next());
jest.mock('../src/middleware/requireOperatorAdmin', () => (_req, _res, next) => next());

// Mock the two service entry points the controller calls. Keeping the rest
// of the service real means `resolveShipmentNextAction` and
// `resolveScannerAction` exercise their actual cascades against the
// fixture, which is the point of a parity test.
jest.mock('../src/modules/shipments/shipments.service', () => {
    const actual = jest.requireActual('../src/modules/shipments/shipments.service');
    return {
        ...actual,
        getShipmentByTrackingId: jest.fn(),
        getShipmentViewById: jest.fn(),
    };
});

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const TRACKING_ID = '123456789012';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const DRIVER_USER_ID = '507f1f77bcf86cd799439040';

function setDriverContext({ accountId = ACCOUNT_A, userId = DRIVER_USER_ID } = {}) {
    mockAccountContext = {
        account: { _id: accountId, account_type: 'logistics', is_active: true },
        activeMembership: {
            _id: '507f1f77bcf86cd799439501',
            role: 'driver',
            default_location_id: null,
        },
        user: { user_id: userId },
        userRoles: [
            {
                role: 'driver',
                is_active: true,
                is_deleted: false,
                user_id: userId,
                account_id: accountId,
            },
        ],
    };
}

function buildOutForDeliveryShipment() {
    return {
        _id: SHIPMENT_ID,
        tracking_id: TRACKING_ID,
        package_count: 1,
        current_status: 'out_for_delivery',
        sender: { name: 'Sender', phone: '+963900111222' },
        recipient: { name: 'Recipient', phone: '+963900333444' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        from_city_name: 'Damascus',
        to_city_name: 'Aleppo',
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'network',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        route_chain: { hops: [] },
        partner_id: null,
        pickup_location_id: null,
        last_event_at: new Date('2026-05-06T01:00:00Z'),
        created_at: new Date('2026-05-06T00:00:00Z'),
        updated_at: new Date('2026-05-06T01:00:00Z'),
        current_holder: {
            holder_type: 'driver',
            user_id: DRIVER_USER_ID,
            acquired_at: new Date('2026-05-06T01:00:00Z'),
        },
    };
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
});

describe('Scan / Track Action Parity — Slice 0 contract lock', () => {
    describe('Law 6 — scanner action and detail next_action share one descriptor shape', () => {
        // Slice 1 — `buildScannerActionEnvelope` was extended to include
        // `requires`, defaulting to `[]` when the resolver does not
        // advertise required inputs. The scanner envelope additionally
        // carries `screen` as scanner-routing metadata (not action
        // authority).
        it('scanner action descriptor includes key, label, endpoint, method, requires', async () => {
            setDriverContext();
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: buildOutForDeliveryShipment(),
                packages: [],
                holder_display_name: 'Driver Name',
            });

            const response = await request(app).get(
                `/shipments/by-tracking/${TRACKING_ID}/scanner-result`,
            );

            expect(response.status).toBe(200);
            expect(response.body.data.result_type).toBe('action');
            expect(response.body.data.action).toEqual({
                key: 'confirm_delivery',
                label: 'Confirm Delivery',
                screen: 'confirm',
                method: 'POST',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
                requires: [],
            });
        });

        // Slice 1 — same eligible fixture proves the scanner envelope and
        // the detail-view `next_action` descriptor share the action
        // fields. The scanner envelope additionally carries `screen`
        // (scanner-routing metadata only). The detail descriptor has no
        // `screen` field.
        it('detail next_action descriptor uses the same action shape (key, label, endpoint, method, requires)', async () => {
            setDriverContext();
            const fixture = buildOutForDeliveryShipment();
            shipmentsService.getShipmentByTrackingId.mockResolvedValue({
                shipment: fixture,
                packages: [],
                holder_display_name: 'Driver Name',
            });
            shipmentsService.getShipmentViewById.mockResolvedValue({
                shipment: fixture,
                packages: [],
                holder_display_name: 'Driver Name',
                routing_refs: {
                    pickup_location: null,
                    partner: null,
                    route_chain_accounts: new Map(),
                },
            });

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            const scanAction = scanResponse.body.data.action;

            expect(detailResponse.status).toBe(200);
            const detailNextAction = detailResponse.body.data.next_action;
            expect(detailNextAction).not.toBeNull();

            // Shared action fields are identical across the two surfaces.
            const sharedFields = (descriptor) => ({
                key: descriptor.key,
                label: descriptor.label,
                endpoint: descriptor.endpoint,
                method: descriptor.method,
                requires: descriptor.requires,
            });
            const expectedShared = {
                key: 'confirm_delivery',
                label: 'Confirm Delivery',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
                method: 'POST',
                requires: [],
            };
            expect(sharedFields(scanAction)).toEqual(expectedShared);
            expect(sharedFields(detailNextAction)).toEqual(expectedShared);

            // Scanner-only metadata: `screen` is scanner routing, not
            // action authority. The detail descriptor does not carry it.
            expect(scanAction.screen).toBe('confirm');
            expect(detailNextAction.screen).toBeUndefined();
        });
    });

    describe('Law 1 — same actor + same shipment + same state ⇒ same actionable outcome', () => {
        // Slice 2 — once the resolver includes the active-run gate, this
        // becomes a real cross-surface fixture assertion (audit Table 3
        // C1). Today the scanner resolver omits the run gate; the Law 7
        // todos below capture the same rule from the no-run / expired
        // sides, so this row is the consolidated positive case.
        test.todo('Scan and detail both expose confirm_delivery for OFD + driver holder-self + active run');
    });

    describe('Law 7 — driver confirm_delivery visibility agrees with the active-run rule', () => {
        // Slice 2 — resolver-level run check; defense-in-depth at the
        // orchestrator stays. Audit Table 3 C2.
        test.todo('Scan, detail, and workspace agree confirm_delivery is not actionable without an active run');

        // Slice 2 — same resolver-level check, expired-run branch.
        // Audit Table 3 C3.
        test.todo('Scan, detail, and workspace agree confirm_delivery is not actionable with an expired run');
    });

    describe('Laws 4 and 5 — workspace.task is list-row only; detail uses shipment.next_action', () => {
        // Slice 4 — `ShipmentViewScreen` reads `shipment.next_action`;
        // `TrackScreen` stops passing `workspaceTask` into it.
        test.todo('Track detail must render shipment.next_action, not workspace.task');

        // Slice 4 — `workspace.task` continues to drive the workspace
        // card chip and nothing else.
        test.todo('workspace.task remains list-row only (workspace card render only)');
    });

    describe('Law 8 — post-action CTA matches entry context', () => {
        // Slice 5 — Scan path supplies "Scan Another Shipment" via the
        // shared completion-CTA prop.
        test.todo('post-action CTA is "Scan Another Shipment" when entered from Scan');

        // Slice 5 — Track path supplies "Back to Track" via the same prop.
        test.todo('post-action CTA is "Back to Track" when entered from Track');
    });

    describe('Laws 2 and 3 — backend owns availability; mobile must not infer eligibility', () => {
        // Slice 4 + Slice 6 — mobile renders backend descriptors verbatim;
        // no client-side branching on status, holder, route, account, or
        // run state to alter action behavior.
        test.todo('no frontend eligibility inference is allowed (mobile renders backend descriptors verbatim)');
    });
});
