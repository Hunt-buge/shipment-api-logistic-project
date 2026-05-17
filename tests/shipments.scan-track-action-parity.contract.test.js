// Scan / Track Action Parity — Slice 0 contract lock; Slice 1+2 assertions live.
//
// Slice 0 originally landed all parity laws in this file as `test.todo`
// entries. Slice 1 (Backend Descriptor Shape Parity) replaced the two
// descriptor-shape todos with real assertions. Slice 2 (Backend
// Active-Run Visibility Alignment) replaces the three confirm-delivery
// run-gate todos:
//
//   - Scan and detail both expose confirm_delivery for OFD + driver
//     holder-self + active run (Law 1).
//   - Scan, detail, and workspace agree confirm_delivery is not
//     actionable without an active run (Law 7).
//   - Scan, detail, and workspace agree confirm_delivery is not
//     actionable with an expired run (Law 7).
//
// All other parity laws remain pending until the matching slice lands its
// runtime change (Slices 3–6 in the implementation plan).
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

// Mock the two read-paths the controller calls for scanner and detail.
// Keeping the rest of the service real means `resolveShipmentNextAction`
// and `resolveScannerAction` exercise their actual cascades against the
// fixture, which is the point of a parity test.
jest.mock('../src/modules/shipments/shipments.service', () => {
    const actual = jest.requireActual('../src/modules/shipments/shipments.service');
    return {
        ...actual,
        getShipmentByTrackingId: jest.fn(),
        getShipmentViewById: jest.fn(),
    };
});

// The workspace endpoint reads from the shipments repository
// directly. The contract test exercises the workspace path to prove
// the parity across Scan + Detail + Workspace, so we mock the
// shipments list methods here. The completed-bucket helper
// (`listShipmentsByIds`) is also stubbed because the workspace
// service now reads it unconditionally.
jest.mock('../src/modules/shipments/shipments.repository', () => ({
    listDriverWorkspaceShipments: jest.fn(),
    listShipmentsByIds: jest.fn(() => []),
}));

// The workspace endpoint reads recent driver-completed shipment ids
// from the events repository to populate `buckets.completed`. The
// service no longer silently skips when the helper is missing, so
// every workspace-touching test must stub it explicitly.
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    findRecentDriverCompletedShipmentIds: jest.fn(() => []),
    findByShipmentId: jest.fn().mockResolvedValue([]),
}));

// Slice 2 — the controller pre-fetches the driver confirm-delivery run
// gate via `deliveryRunsRepository.findCurrentRunByDriverAccount`. The
// workspace endpoint reads the same repo to compute its `active_run`.
// `endRunIfNotEnded` is mocked so we can assert visibility never
// lazy-ends an expired row.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    endRunIfNotEnded: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/shipments', shipmentsRoutes);
    return app;
}

const TRACKING_ID = '123456789012';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_B = '507f1f77bcf86cd799439501';
const DRIVER_USER_ID = '507f1f77bcf86cd799439040';
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439999';
const PARTNER_ID = '507f1f77bcf86cd799439701';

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
        collection_location_id: null,
        last_event_at: new Date('2026-05-09T01:00:00Z'),
        created_at: new Date('2026-05-09T00:00:00Z'),
        updated_at: new Date('2026-05-09T01:00:00Z'),
        current_holder: {
            holder_type: 'driver',
            user_id: DRIVER_USER_ID,
            acquired_at: new Date('2026-05-09T01:00:00Z'),
        },
    };
}

function buildCrossAccountOriginHandoffShipment() {
    return {
        ...buildOutForDeliveryShipment(),
        current_status: 'in_transit',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_B,
        current_holder: {
            holder_type: 'partner',
            partner_id: PARTNER_ID,
            acquired_at: new Date('2026-05-09T01:00:00Z'),
        },
        route_chain: { hops: [] },
        partner_id: PARTNER_ID,
    };
}

function buildLiveDeliveryRun() {
    return {
        _id: '507f1f77bcf86cd799439701',
        account_id: ACCOUNT_A,
        driver_user_id: DRIVER_USER_ID,
        started_at: new Date('2026-05-09T08:00:00Z'),
        // Far future so the run is unambiguously live regardless of
        // when this test runs.
        expires_at: new Date('2099-12-31T20:00:00Z'),
        ended_at: null,
    };
}

function buildExpiredDeliveryRun() {
    return {
        _id: '507f1f77bcf86cd799439702',
        account_id: ACCOUNT_A,
        driver_user_id: DRIVER_USER_ID,
        started_at: new Date('2020-01-01T00:00:00Z'),
        expires_at: new Date('2020-01-01T12:00:00Z'),
        ended_at: null,
    };
}

function setLiveDeliveryRun() {
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveDeliveryRun());
}

function setNoDeliveryRun() {
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);
}

function setExpiredDeliveryRun() {
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildExpiredDeliveryRun());
}

function primeReadPaths(fixture) {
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
            collection_location: null,
            partner: null,
            route_chain_accounts: new Map(),
        },
    });
    shipmentsRepository.listDriverWorkspaceShipments.mockResolvedValue([fixture]);
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
    // Slice 2 default: live run gate. Tests that exercise the
    // missing/expired branch call `setNoDeliveryRun` /
    // `setExpiredDeliveryRun` to override.
    setLiveDeliveryRun();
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
            primeReadPaths(buildOutForDeliveryShipment());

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
                enabled: true,
                disabled_reason: null,
            });
        });

        // Slice 1 — same eligible fixture proves the scanner envelope and
        // the detail-view `next_action` descriptor share the action
        // fields. The scanner envelope additionally carries `screen`
        // (scanner-routing metadata only). The detail descriptor has no
        // `screen` field.
        it('detail next_action descriptor uses the same action shape (key, label, endpoint, method, requires)', async () => {
            setDriverContext();
            primeReadPaths(buildOutForDeliveryShipment());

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

            // Shared action fields are identical across the two
            // surfaces. Slice 2 (corrected) added `enabled` and
            // `disabled_reason` to the wire shape; live runs produce
            // `enabled: true, disabled_reason: null` on both surfaces.
            const sharedFields = (descriptor) => ({
                key: descriptor.key,
                label: descriptor.label,
                endpoint: descriptor.endpoint,
                method: descriptor.method,
                requires: descriptor.requires,
                enabled: descriptor.enabled,
                disabled_reason: descriptor.disabled_reason,
            });
            const expectedShared = {
                key: 'confirm_delivery',
                label: 'Confirm Delivery',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
                method: 'POST',
                requires: [],
                enabled: true,
                disabled_reason: null,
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
        // Slice 2 — for the canonical confirm-delivery row in audit
        // Table 3 C1 (OFD + driver holder-self + live run), both
        // surfaces emit the same descriptor.
        it('Scan and detail both expose confirm_delivery for OFD + driver holder-self + active run', async () => {
            setDriverContext();
            primeReadPaths(buildOutForDeliveryShipment());
            setLiveDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            expect(scanResponse.body.data.action.key).toBe('confirm_delivery');

            expect(detailResponse.status).toBe(200);
            expect(detailResponse.body.data.next_action?.key).toBe('confirm_delivery');
        });
    });

    describe('Law 7 — driver confirm_delivery visibility agrees with the active-run rule', () => {
        // Slice 2 (corrected) — Audit Table 3 C2: missing run produces
        // a disabled `confirm_delivery` descriptor on Scan and Detail,
        // and a disabled chip on the Workspace card. All three
        // surfaces agree the action is currently not actionable AND
        // surface the same reason ("must start delivery run").
        it('Scan, detail, and workspace agree confirm_delivery is not actionable without an active run', async () => {
            setDriverContext();
            primeReadPaths(buildOutForDeliveryShipment());
            setNoDeliveryRun();

            const [scanResponse, detailResponse, workspaceResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
                request(app).get('/shipments/driver-workspace'),
            ]);

            // Scan: disabled action descriptor with the missing-run reason.
            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            expect(scanResponse.body.data.action.key).toBe('confirm_delivery');
            expect(scanResponse.body.data.action.enabled).toBe(false);
            expect(scanResponse.body.data.action.disabled_reason).toEqual(
                expect.stringMatching(/start delivery run/i),
            );

            // Detail: same descriptor shape, same disabled flag and reason.
            expect(detailResponse.status).toBe(200);
            expect(detailResponse.body.data.next_action.key).toBe('confirm_delivery');
            expect(detailResponse.body.data.next_action.enabled).toBe(false);
            expect(detailResponse.body.data.next_action.disabled_reason).toEqual(
                expect.stringMatching(/start delivery run/i),
            );

            // Workspace: active_run is null; the workspace task is the
            // SAME canonical confirm_delivery descriptor scan and detail
            // emit, disabled with the missing-run reason.
            expect(workspaceResponse.status).toBe(200);
            expect(workspaceResponse.body.data.active_run).toBeNull();
            const workspaceShipment = workspaceResponse.body.data.buckets.in_custody[0];
            expect(workspaceShipment.task.key).toBe('confirm_delivery');
            expect(workspaceShipment.task.enabled).toBe(false);
            expect(workspaceShipment.task.type).toBeUndefined();
            expect(workspaceShipment.task.disabled_reason).toEqual(
                expect.stringMatching(/start delivery run/i),
            );
        });

        // Slice 2 (corrected) — Audit Table 3 C3: expired run produces
        // a disabled descriptor on Scan and Detail with the
        // expired-run reason, while Workspace continues to use its
        // existing missing-run copy (workspace's existing UX is
        // intentionally not modified by this slice).
        it('Scan, detail, and workspace agree confirm_delivery is not actionable with an expired run', async () => {
            setDriverContext();
            primeReadPaths(buildOutForDeliveryShipment());
            setExpiredDeliveryRun();

            const [scanResponse, detailResponse, workspaceResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
                request(app).get('/shipments/driver-workspace'),
            ]);

            // Scan: disabled action descriptor with the expired-run reason.
            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            expect(scanResponse.body.data.action.key).toBe('confirm_delivery');
            expect(scanResponse.body.data.action.enabled).toBe(false);
            expect(scanResponse.body.data.action.disabled_reason).toEqual(
                expect.stringMatching(/expired/i),
            );

            // Detail: same descriptor shape, same disabled flag and reason.
            expect(detailResponse.status).toBe(200);
            expect(detailResponse.body.data.next_action.key).toBe('confirm_delivery');
            expect(detailResponse.body.data.next_action.enabled).toBe(false);
            expect(detailResponse.body.data.next_action.disabled_reason).toEqual(
                expect.stringMatching(/expired/i),
            );

            // Workspace: expired counts as no live run; active_run is
            // null and the task is the same canonical confirm_delivery
            // descriptor scan and detail emit, disabled with the
            // expired-run reason (one resolver path, one copy).
            expect(workspaceResponse.status).toBe(200);
            expect(workspaceResponse.body.data.active_run).toBeNull();
            const workspaceShipment = workspaceResponse.body.data.buckets.in_custody[0];
            expect(workspaceShipment.task.key).toBe('confirm_delivery');
            expect(workspaceShipment.task.enabled).toBe(false);
            expect(workspaceShipment.task.type).toBeUndefined();
            expect(workspaceShipment.task.disabled_reason).toEqual(
                expect.stringMatching(/expired/i),
            );

            // None of the visibility surfaces lazy-end the expired row.
            // Lazy end is owned by `ensureActiveDeliveryRun` (Start Run).
            expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        });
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

    describe('F3C — scanner-only actions stay scanner-only', () => {
        it('take_over_delivery appears only on scanner, not detail next_action or driver workspace task', async () => {
            setDriverContext({ userId: OTHER_DRIVER_USER_ID });
            primeReadPaths(buildOutForDeliveryShipment());
            setNoDeliveryRun();

            const [scanResponse, detailResponse, workspaceResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
                request(app).get('/shipments/driver-workspace'),
            ]);

            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            const takeOverAction = scanResponse.body.data.action;
            // Exact canonical scanner descriptor: contract keys only
            // (`key,label,endpoint,method,requires,enabled,disabled_reason`)
            // plus scanner-only `screen`. No extra/aliased fields.
            expect(Object.keys(takeOverAction).sort()).toEqual(
                ['key', 'label', 'screen', 'method', 'endpoint', 'requires', 'enabled', 'disabled_reason'].sort(),
            );
            expect(takeOverAction).toEqual({
                key: 'take_over_delivery',
                label: 'Take Over Delivery',
                screen: 'confirm',
                method: 'POST',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/take-over-delivery`,
                requires: [],
                enabled: true,
                disabled_reason: null,
            });

            expect(detailResponse.status).toBe(200);
            expect(detailResponse.body.data.next_action?.key).not.toBe('take_over_delivery');
            expect(JSON.stringify(detailResponse.body.data.next_action || null)).not.toContain('take_over_delivery');

            expect(workspaceResponse.status).toBe(200);
            const workspaceRows = [
                ...workspaceResponse.body.data.buckets.in_custody,
                ...workspaceResponse.body.data.buckets.on_route,
            ];
            expect(JSON.stringify(workspaceRows.map((row) => row.task))).not.toContain('take_over_delivery');
        });

        it('origin_last_mile_handoff appears only on scanner, not detail next_action or driver workspace task', async () => {
            setDriverContext();
            primeReadPaths(buildCrossAccountOriginHandoffShipment());
            setNoDeliveryRun();

            const [scanResponse, detailResponse, workspaceResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
                request(app).get('/shipments/driver-workspace'),
            ]);

            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            const handoffAction = scanResponse.body.data.action;
            // Exact canonical scanner descriptor: contract keys only
            // (`key,label,endpoint,method,requires,enabled,disabled_reason`)
            // plus scanner-only `screen`. No extra/aliased fields.
            expect(Object.keys(handoffAction).sort()).toEqual(
                ['key', 'label', 'screen', 'method', 'endpoint', 'requires', 'enabled', 'disabled_reason'].sort(),
            );
            expect(handoffAction).toEqual({
                key: 'origin_last_mile_handoff',
                label: 'Accept Last-Mile Handoff',
                screen: 'confirm',
                method: 'POST',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`,
                requires: [],
                enabled: true,
                disabled_reason: null,
            });

            expect(detailResponse.status).toBe(200);
            expect(detailResponse.body.data.next_action?.key).not.toBe('origin_last_mile_handoff');
            expect(JSON.stringify(detailResponse.body.data.next_action || null)).not.toContain('origin_last_mile_handoff');

            expect(workspaceResponse.status).toBe(200);
            const workspaceRows = [
                ...workspaceResponse.body.data.buckets.in_custody,
                ...workspaceResponse.body.data.buckets.on_route,
            ];
            expect(JSON.stringify(workspaceRows.map((row) => row.task))).not.toContain('origin_last_mile_handoff');
        });
    });

    // Slice 2 (corrected) — disabled `confirm_delivery` descriptor is
    // emitted ONLY when every other resolver precondition holds and
    // the only blocker is the delivery-run gate. Unrelated blockers
    // (wrong holder, wrong account, terminal status) must NOT
    // produce a disabled descriptor — they suppress the whole action.
    describe('Slice 2 (corrected) — disabled descriptor only fires when run is the sole blocker', () => {
        const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439999';

        it('wrong holder (different driver, same account) does NOT receive a disabled confirm_delivery descriptor', async () => {
            // Driver scans an OFD shipment held by a DIFFERENT driver
            // in the same controlling account. The cascade should
            // surface `take_over_delivery` (scanner) /
            // `null` (detail driver branch) — never a disabled
            // confirm_delivery, because the blocker is the holder
            // mismatch, not the run.
            setDriverContext({ userId: OTHER_DRIVER_USER_ID });
            primeReadPaths(buildOutForDeliveryShipment());
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.action?.key).not.toBe('confirm_delivery');
            expect(JSON.stringify(scanResponse.body)).not.toMatch(/"key":"confirm_delivery"/);

            expect(detailResponse.status).toBe(200);
            expect(detailResponse.body.data.next_action?.key).not.toBe('confirm_delivery');
        });

        it('terminal status (delivered) does NOT receive a disabled confirm_delivery descriptor', async () => {
            setDriverContext();
            const fixture = {
                ...buildOutForDeliveryShipment(),
                current_status: 'delivered',
            };
            primeReadPaths(fixture);
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('shipment_view');

            expect(detailResponse.status).toBe(200);
            expect(detailResponse.body.data.next_action?.key).not.toBe('confirm_delivery');
        });

        it('non-eligible delivery_type (collection_location) does NOT receive a disabled confirm_delivery descriptor', async () => {
            setDriverContext();
            const fixture = {
                ...buildOutForDeliveryShipment(),
                delivery_type: 'collection_location',
            };
            primeReadPaths(fixture);
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(JSON.stringify(scanResponse.body)).not.toMatch(/"key":"confirm_delivery"/);
            expect(detailResponse.body.data.next_action?.key).not.toBe('confirm_delivery');
        });
    });

    // Slice 6A — active-run pickup fanout. The orchestrator coverage
    // (`performPickupAction` records `picked_up` then `out_for_delivery`)
    // lives in `tests/shipments.actions.pickup.service.test.js`. Here we
    // lock the *contract* the fanout exists to satisfy: after a driver
    // with a live run picks up an eligible to-address shipment, every
    // surface — scanner-result, detail next_action, and workspace —
    // exposes the same `confirm_delivery` descriptor as it would for
    // any other OFD + driver-self + live-run shipment. The post-pickup
    // shipment shape used here is identical to the post-Start-Run
    // shape; that's the whole point: pickup-during-run produces the
    // same projection state as Start-Run, so the read surfaces agree
    // without any new descriptor or surface code.
    describe('Slice 6A — active-run pickup produces the same parity contract on all three surfaces', () => {
        function buildPostActiveRunPickupShipment(overrides = {}) {
            // Identical shape to the OFD + driver-self + live-run
            // fixture used by the Slice 2 tests above. The only
            // semantic difference is provenance: this state can now
            // arise from active-run pickup, not just Start Delivery
            // Run fanout.
            return {
                ...buildOutForDeliveryShipment(),
                ...overrides,
            };
        }

        it('Scan, detail, and workspace all expose confirm_delivery after active-run pickup (customer-account driver)', async () => {
            setDriverContext();
            primeReadPaths(buildPostActiveRunPickupShipment());
            setLiveDeliveryRun();

            const [scanResponse, detailResponse, workspaceResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
                request(app).get('/shipments/driver-workspace'),
            ]);

            // Scan: enabled confirm_delivery action.
            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            expect(scanResponse.body.data.action.key).toBe('confirm_delivery');
            expect(scanResponse.body.data.action.enabled).toBe(true);

            // Detail: same descriptor on next_action.
            expect(detailResponse.status).toBe(200);
            expect(detailResponse.body.data.next_action.key).toBe('confirm_delivery');
            expect(detailResponse.body.data.next_action.enabled).toBe(true);

            // Workspace: active run wires the on_route bucket; the task
            // is the same canonical enabled confirm_delivery descriptor
            // scan and detail emit.
            expect(workspaceResponse.status).toBe(200);
            expect(workspaceResponse.body.data.active_run).not.toBeNull();
            const workspaceShipment = workspaceResponse.body.data.buckets.on_route[0];
            expect(workspaceShipment.task.key).toBe('confirm_delivery');
            expect(workspaceShipment.task.enabled).toBe(true);
            expect(workspaceShipment.task.type).toBeUndefined();
        });

        it('Scan, detail, and workspace all expose confirm_delivery after active-run pickup (logistics-account driver)', async () => {
            // Active-run lookup is keyed on `(account._id,
            // driver_user_id)` and never branches on account type, so
            // a logistics driver gets the same parity contract.
            setDriverContext();
            mockAccountContext.account.account_type = 'logistics';
            primeReadPaths(buildPostActiveRunPickupShipment());
            setLiveDeliveryRun();

            const [scanResponse, detailResponse, workspaceResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
                request(app).get('/shipments/driver-workspace'),
            ]);

            expect(scanResponse.body.data.action.key).toBe('confirm_delivery');
            expect(scanResponse.body.data.action.enabled).toBe(true);
            expect(detailResponse.body.data.next_action.key).toBe('confirm_delivery');
            expect(detailResponse.body.data.next_action.enabled).toBe(true);
            const workspaceShipment = workspaceResponse.body.data.buckets.on_route[0];
            expect(workspaceShipment.task.enabled).toBe(true);
        });
    });

    // `loadDriverConfirmDeliveryRunGate` short-circuits on shape
    // (role / shape / holder / role-membership) BEFORE reading the
    // delivery-run repository. Only the OFD-eligible shape and the
    // driver-held pre-run shape consult the repo; every unrelated
    // in_transit shape (partner handoff, collection-location dropoff,
    // pending downstream account hop, wrong holder, wrong account)
    // must continue to skip the read entirely.
    describe('run-gate skips the delivery-run repo for unrelated shapes', () => {
        function rejectIfRunRepoCalled() {
            deliveryRunsRepository.findCurrentRunByDriverAccount.mockImplementation(() => {
                throw new Error('delivery_runs repo must not be called for unrelated shapes');
            });
            deliveryRunsRepository.endRunIfNotEnded.mockImplementation(() => {
                throw new Error('endRunIfNotEnded must not be called by visibility paths');
            });
        }

        it('detail-view of a partner-bound in_transit shipment does not call the delivery-run repo', async () => {
            // A typed partner hop on the route means the driver is
            // en-route to a partner handoff; this shape never produces
            // a confirm_delivery descriptor (Start Run also skips it
            // as PENDING_PARTNER_HANDOFF).
            setDriverContext();
            const fixture = {
                ...buildOutForDeliveryShipment(),
                current_status: 'in_transit',
                partner_id: null,
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: '507f1f77bcf86cd799439b01', status: 'pending' },
                    ],
                },
            };
            primeReadPaths(fixture);
            rejectIfRunRepoCalled();

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
            expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        });

        it('detail-view of a planned-location-dropoff in_transit shipment does not call the delivery-run repo', async () => {
            // `collection_location_id` set means the driver is en-route to
            // an own-location dropoff; Start Run also skips this shape
            // as PENDING_LOCATION_DROPOFF and visibility must not emit
            // a disabled confirm_delivery.
            setDriverContext();
            const fixture = {
                ...buildOutForDeliveryShipment(),
                current_status: 'in_transit',
                collection_location_id: '507f1f77bcf86cd799439d03',
            };
            primeReadPaths(fixture);
            rejectIfRunRepoCalled();

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
            expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        });

        it('detail-view of an in_transit shipment with a pending downstream account hop does not call the delivery-run repo', async () => {
            // Pending downstream account hop means the cascade is
            // owned by `transfer_to_account` / `report_handover`;
            // confirm_delivery (enabled or disabled) must not surface.
            setDriverContext();
            const fixture = {
                ...buildOutForDeliveryShipment(),
                current_status: 'in_transit',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd799439c02', status: 'pending', received_at: null },
                    ],
                },
            };
            primeReadPaths(fixture);
            rejectIfRunRepoCalled();

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
            expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        });

        it('detail-view of an in_transit shipment held by a different driver does not call the delivery-run repo', async () => {
            // Wrong-holder driver: the authenticated driver is not the
            // current holder, so the run gate skips the repo read.
            setDriverContext();
            const fixture = {
                ...buildOutForDeliveryShipment(),
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    user_id: '507f1f77bcf86cd799439aaa',
                    acquired_at: new Date('2026-05-09T01:00:00Z'),
                },
            };
            primeReadPaths(fixture);
            rejectIfRunRepoCalled();

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
            expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        });

        it('scanner-result of a created shipment does not call the delivery-run repo', async () => {
            setDriverContext();
            const fixture = {
                ...buildOutForDeliveryShipment(),
                current_status: 'created',
                current_holder: { holder_type: 'sender' },
            };
            primeReadPaths(fixture);
            rejectIfRunRepoCalled();

            const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

            expect(response.status).toBe(200);
            expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
            expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        });
    });

    // Driver-held pre-run confirm-delivery visibility — Scan and Track
    // both emit a disabled `confirm_delivery` descriptor for a
    // to-address shipment in `in_transit` that the authenticated
    // driver currently holds, when no live delivery run exists yet.
    // The disabled reason comes from the shared message-key dictionary
    // (`shipmentConfirmDeliveryRunRequired`) — submit eligibility on
    // `performConfirmDeliveryAction` is unchanged.
    describe('driver-held in_transit pre-run confirm-delivery visibility', () => {
        function buildDriverHeldInTransitShipment(overrides = {}) {
            return {
                ...buildOutForDeliveryShipment(),
                current_status: 'in_transit',
                ...overrides,
            };
        }

        it('Scan emits a disabled confirm_delivery descriptor for driver-held in_transit with no live run', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment());
            setNoDeliveryRun();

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
                enabled: false,
                disabled_reason: expect.stringMatching(/start delivery run/i),
            });
        });

        it('Track detail emits the same disabled descriptor for the same shape', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment());
            setNoDeliveryRun();

            const response = await request(app).get(`/shipments/${SHIPMENT_ID}/view`);

            expect(response.status).toBe(200);
            expect(response.body.data.next_action).toEqual({
                key: 'confirm_delivery',
                label: 'Confirm Delivery',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
                method: 'POST',
                requires: [],
                enabled: false,
                disabled_reason: expect.stringMatching(/start delivery run/i),
            });
        });

        it('Scan and Track emit the same disabled descriptor for the same shape', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment());
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            const sharedFields = (d) => ({
                key: d.key,
                label: d.label,
                endpoint: d.endpoint,
                method: d.method,
                requires: d.requires,
                enabled: d.enabled,
                disabled_reason: d.disabled_reason,
            });
            const scan = scanResponse.body.data.action;
            const detail = detailResponse.body.data.next_action;
            expect(sharedFields(scan)).toEqual(sharedFields(detail));
            expect(scan.enabled).toBe(false);
            expect(detail.enabled).toBe(false);
        });

        // Translation Ownership Law 2 — backend-owned `confirm_delivery`
        // label resolves through the shared message-key dictionary on
        // both surfaces. Arabic locale proves the dictionary path; the
        // English assertions above prove the same call site does not
        // hardcode the English string.
        it('Scan and Track resolve the confirm_delivery label through the shared dictionary for Arabic locale', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment());
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app)
                    .get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`)
                    .set('Accept-Language', 'ar'),
                request(app)
                    .get(`/shipments/${SHIPMENT_ID}/view`)
                    .set('Accept-Language', 'ar'),
            ]);

            expect(scanResponse.body.data.action.key).toBe('confirm_delivery');
            expect(scanResponse.body.data.action.label).toBe('تأكيد التسليم');
            expect(scanResponse.body.data.action.label).not.toBe('Confirm Delivery');

            expect(detailResponse.body.data.next_action.key).toBe('confirm_delivery');
            expect(detailResponse.body.data.next_action.label).toBe('تأكيد التسليم');
            expect(detailResponse.body.data.next_action.label).not.toBe('Confirm Delivery');
        });

        // Linked / on-platform final-hop shape: the controlling
        // account holds an active route-chain hop with no off-platform
        // `partner_id`. Scan and Track must emit the same disabled
        // `confirm_delivery` descriptor as the pure own-network
        // shape — account-backed routing is on-platform delivery, not
        // off-platform partner handoff.
        it('Scan and Track emit the disabled confirm_delivery descriptor for a linked/on-platform final-hop in_transit shipment with no live run', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment({
                partner_id: null,
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'account', account_id: ACCOUNT_A,
                            status: 'active',
                            received_at: new Date('2026-05-09T00:00:00Z'),
                        },
                    ],
                },
            }));
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            expect(scanResponse.body.data.action).toEqual({
                key: 'confirm_delivery',
                label: 'Confirm Delivery',
                screen: 'confirm',
                method: 'POST',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
                requires: [],
                enabled: false,
                disabled_reason: expect.stringMatching(/start delivery run/i),
            });

            expect(detailResponse.status).toBe(200);
            expect(detailResponse.body.data.next_action).toEqual({
                key: 'confirm_delivery',
                label: 'Confirm Delivery',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
                method: 'POST',
                requires: [],
                enabled: false,
                disabled_reason: expect.stringMatching(/start delivery run/i),
            });
        });

        it('wrong driver does NOT receive a disabled confirm_delivery descriptor for the in_transit shape', async () => {
            const OTHER_DRIVER = '507f1f77bcf86cd799439aaa';
            setDriverContext({ userId: OTHER_DRIVER });
            primeReadPaths(buildDriverHeldInTransitShipment());
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(JSON.stringify(scanResponse.body)).not.toMatch(/"key":"confirm_delivery"/);
            expect(detailResponse.body.data.next_action?.key).not.toBe('confirm_delivery');
        });

        it('wrong account does NOT receive a disabled confirm_delivery descriptor for the in_transit shape', async () => {
            // Driver's active account is not the shipment's current
            // controller, so the active account has no standing on
            // this shipment. The detail-view controller responds 404
            // (the portal cannot tell missing from no-standing apart);
            // the scanner-result falls back to `shipment_view`. Either
            // way, no `confirm_delivery` descriptor is emitted.
            const OTHER_ACCOUNT = '507f1f77bcf86cd799439ccc';
            setDriverContext({ accountId: OTHER_ACCOUNT });
            primeReadPaths(buildDriverHeldInTransitShipment());
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(JSON.stringify(scanResponse.body)).not.toMatch(/"key":"confirm_delivery"/);
            expect(JSON.stringify(detailResponse.body)).not.toMatch(/"key":"confirm_delivery"/);
        });

        it('collection-location delivery does NOT receive a confirm_delivery descriptor', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment({
                collection_location_id: '507f1f77bcf86cd799439d03',
            }));
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(JSON.stringify(scanResponse.body)).not.toMatch(/"key":"confirm_delivery"/);
            expect(detailResponse.body.data.next_action?.key).not.toBe('confirm_delivery');
        });

        it('partner shipment (typed partner-hop pre-handoff) does NOT receive a confirm_delivery descriptor', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: '507f1f77bcf86cd799439b01', status: 'pending' },
                    ],
                },
            }));
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(JSON.stringify(scanResponse.body)).not.toMatch(/"key":"confirm_delivery"/);
            expect(detailResponse.body.data.next_action?.key).not.toBe('confirm_delivery');
        });

        it('pending downstream account hop does NOT receive a confirm_delivery descriptor', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd799439c02', status: 'pending', received_at: null },
                    ],
                },
            }));
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(JSON.stringify(scanResponse.body)).not.toMatch(/"key":"confirm_delivery"/);
            expect(detailResponse.body.data.next_action?.key).not.toBe('confirm_delivery');
        });

        it('terminal delivered status does NOT receive a confirm_delivery descriptor', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment({
                current_status: 'delivered',
            }));
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(JSON.stringify(scanResponse.body)).not.toMatch(/"key":"confirm_delivery"/);
            expect(detailResponse.body.data.next_action?.key).not.toBe('confirm_delivery');
        });

        it('terminal cancelled status does NOT receive a confirm_delivery descriptor', async () => {
            setDriverContext();
            primeReadPaths(buildDriverHeldInTransitShipment({
                current_status: 'cancelled',
            }));
            setNoDeliveryRun();

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(JSON.stringify(scanResponse.body)).not.toMatch(/"key":"confirm_delivery"/);
            expect(detailResponse.body.data.next_action?.key).not.toBe('confirm_delivery');
        });
    });

    // =================================================================
    // Slice 6B — driver drop-off / handover descriptor parity.
    //
    // Closes the audit's Bug B partner-handoff and downstream-account-
    // hop rows. After Slice 6B:
    //   - partner-handoff (current_holder = driver, partner_id set,
    //     no hops) → both Scan and Track expose
    //     `transfer_to_partner` with label `Confirm Handover`;
    //   - downstream account-hop (current_holder = driver, expected
    //     receiver hop) → both Scan and Track expose
    //     `transfer_to_account` with label `Confirm Handover`;
    //   - collection-location drop-off remains the positive control with
    //     `transfer_to_location` / `Drop at Location`.
    // Logistics-driver variants are added because the active-run /
    // active-driver-role lookups are account-type-agnostic.
    // =================================================================
    describe('Slice 6B — driver drop-off / handover descriptor parity', () => {
        const PARTNER_ID = '507f1f77bcf86cd799439b01';
        const ACCOUNT_B = '507f1f77bcf86cd799439c02';
        const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439d03';

        function buildPartnerHandoffShipment() {
            return {
                ...buildOutForDeliveryShipment(),
                current_status: 'in_transit',
                delivery_type: 'to_address',
                collection_location_id: null,
                partner_id: null,
                // Typed `partner` hop is the route's next pending step
                // — the plan transfer_to_partner executes.
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
                current_holder: {
                    holder_type: 'driver',
                    user_id: DRIVER_USER_ID,
                    acquired_at: new Date('2026-05-09T01:00:00Z'),
                },
            };
        }

        function buildAccountHopShipment() {
            return {
                ...buildOutForDeliveryShipment(),
                current_status: 'in_transit',
                delivery_type: 'to_address',
                collection_location_id: null,
                partner_id: null,
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }],
                },
                current_holder: {
                    holder_type: 'driver',
                    user_id: DRIVER_USER_ID,
                    acquired_at: new Date('2026-05-09T01:00:00Z'),
                },
            };
        }

        function buildLocationDropoffShipment() {
            return {
                ...buildOutForDeliveryShipment(),
                current_status: 'in_transit',
                delivery_type: 'to_address',
                collection_location_id: PICKUP_LOCATION_ID,
                partner_id: null,
                // Typed `location` hop is the route's next pending step
                // — the plan transfer_to_location executes.
                route_chain: {
                    hops: [
                        { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: PICKUP_LOCATION_ID, status: 'pending' },
                    ],
                },
                current_holder: {
                    holder_type: 'driver',
                    user_id: DRIVER_USER_ID,
                    acquired_at: new Date('2026-05-09T01:00:00Z'),
                },
            };
        }

        it('partner handoff: Scan and Track expose the same transfer_to_partner descriptor', async () => {
            setDriverContext();
            primeReadPaths(buildPartnerHandoffShipment());

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            const scanAction = scanResponse.body.data.action;
            const detailNextAction = detailResponse.body.data.next_action;

            const sharedFields = (d) => ({
                key: d.key,
                label: d.label,
                endpoint: d.endpoint,
                method: d.method,
                requires: d.requires,
                enabled: d.enabled,
                disabled_reason: d.disabled_reason,
            });
            const expectedShared = {
                key: 'transfer_to_partner',
                label: 'Confirm Handover',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
                method: 'POST',
                requires: [],
                enabled: true,
                disabled_reason: null,
            };
            expect(sharedFields(scanAction)).toEqual(expectedShared);
            expect(sharedFields(detailNextAction)).toEqual(expectedShared);
            // Scanner-only metadata.
            expect(scanAction.screen).toBe('confirm');
            expect(detailNextAction.screen).toBeUndefined();
        });

        it('downstream account-hop: Scan and Track expose the same transfer_to_account descriptor', async () => {
            setDriverContext();
            primeReadPaths(buildAccountHopShipment());

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(scanResponse.status).toBe(200);
            expect(scanResponse.body.data.result_type).toBe('action');
            const scanAction = scanResponse.body.data.action;
            const detailNextAction = detailResponse.body.data.next_action;

            const sharedFields = (d) => ({
                key: d.key,
                label: d.label,
                endpoint: d.endpoint,
                method: d.method,
                requires: d.requires,
                enabled: d.enabled,
                disabled_reason: d.disabled_reason,
            });
            const expectedShared = {
                key: 'transfer_to_account',
                label: 'Confirm Handover',
                endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-account`,
                method: 'POST',
                requires: [],
                enabled: true,
                disabled_reason: null,
            };
            expect(sharedFields(scanAction)).toEqual(expectedShared);
            expect(sharedFields(detailNextAction)).toEqual(expectedShared);
            expect(scanAction.screen).toBe('confirm');
            expect(detailNextAction.screen).toBeUndefined();
        });

        it('collection-location dropoff (positive control): Scan and Track still expose the same transfer_to_location descriptor', async () => {
            setDriverContext();
            primeReadPaths(buildLocationDropoffShipment());

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            const scanAction = scanResponse.body.data.action;
            const detailNextAction = detailResponse.body.data.next_action;
            expect(scanAction.key).toBe('transfer_to_location');
            expect(detailNextAction.key).toBe('transfer_to_location');
            expect(scanAction.endpoint).toBe(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`);
            expect(detailNextAction.endpoint).toBe(`/shipments/${SHIPMENT_ID}/actions/transfer-to-location`);
        });

        it('logistics-driver: partner handoff parity holds across both surfaces', async () => {
            // Active-run / active-driver-role lookups are account-type
            // agnostic. The same descriptor must appear regardless of
            // whether the driver's active account is logistics-typed.
            setDriverContext();
            mockAccountContext.account.account_type = 'logistics';
            primeReadPaths(buildPartnerHandoffShipment());

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(scanResponse.body.data.action.key).toBe('transfer_to_partner');
            expect(detailResponse.body.data.next_action.key).toBe('transfer_to_partner');
        });

        it('logistics-driver: downstream account-hop parity holds across both surfaces', async () => {
            setDriverContext();
            mockAccountContext.account.account_type = 'logistics';
            primeReadPaths(buildAccountHopShipment());

            const [scanResponse, detailResponse] = await Promise.all([
                request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`),
                request(app).get(`/shipments/${SHIPMENT_ID}/view`),
            ]);

            expect(scanResponse.body.data.action.key).toBe('transfer_to_account');
            expect(detailResponse.body.data.next_action.key).toBe('transfer_to_account');
        });
    });
});
