// GET /shipments/by-tracking/:tracking_id/scanner-result — Slice 4
// driver-scanner extensions for own-network actions.
//
// Covers:
//   - confirm_delivery: out_for_delivery to_address own-network shipment
//     whose current driver is the authenticated user.
//   - transfer_to_location: in_transit own-network shipment whose
//     current driver is the authenticated user. Mobile submits an
//     empty body — the action endpoint server-derives the receiving
//     location from `shipment.collection_location_id`, so the scanner
//     does NOT gate on the actor's membership default_location_id.
//
// Pickup (status='created') is covered by shipments.scanner-result.pickup.test.js.
// Scanner remains driver-only for Slice 4. confirm_collection is
// intentionally NOT exposed via scanner.

const express = require('express');
const request = require('supertest');

// Slice 2 (corrected) — disabled-reason copy is owned by the shared
// message-key dictionary, not codified in test literals. Tests resolve
// the expected string through `mapReadableMessage(...)` so they
// continue to pass when the dictionary phrasing or locale changes.
const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

const RUN_REQUIRED_REASON_EN = mapReadableMessage(
    messageKeys.validation.shipmentConfirmDeliveryRunRequired,
    'en',
);
const RUN_EXPIRED_REASON_EN = mapReadableMessage(
    messageKeys.validation.shipmentConfirmDeliveryRunExpired,
    'en',
);

let mockAccountContext;

jest.mock('../src/middleware/auth.middleware', () => (req, res, next) => {
    req.user = { user_id: mockAccountContext?.user?.user_id ?? '507f1f77bcf86cd799439011' };
    next();
});

jest.mock('../src/middleware/requireAccountContext', () => (req, res, next) => {
    if (!mockAccountContext) {
        return res.status(400).json({ message: 'no_account_context' });
    }
    req.account = mockAccountContext.account;
    req.activeMembership = mockAccountContext.activeMembership;
    req.userRoles = mockAccountContext.userRoles;
    next();
});

jest.mock('../src/middleware/requireAccountRoles', () => () => (req, res, next) => next());
jest.mock('../src/middleware/requireOperatorAdmin', () => (req, res, next) => next());

jest.mock('../src/modules/shipments/shipments.service', () => {
    const actual = jest.requireActual('../src/modules/shipments/shipments.service');
    return {
        ...actual,
        getShipmentByTrackingId: jest.fn(),
    };
});

// Scan / Track Action Parity Slice 2 — driver confirm-delivery
// visibility may consult `deliveryRunsRepository.findCurrentRunByDriverAccount`
// (read-only) when the request shape can produce
// `confirm_delivery`. `loadDriverConfirmDeliveryRunGate` short-
// circuits before the repo read for any non-confirm shape (non-OFD
// status, non-current-holder driver, role mismatch, etc.), so most
// scanner flows never touch this mock. `endRunIfNotEnded` is mocked
// too so we can assert the visibility path never lazy-ends an
// expired row.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    endRunIfNotEnded: jest.fn(),
}));

const shipmentsRoutes = require('../src/modules/shipments/shipments.routes');
const shipmentsService = require('../src/modules/shipments/shipments.service');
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
const ACCOUNT_OTHER = '507f1f77bcf86cd799439999';
const DRIVER_USER_ID = '507f1f77bcf86cd799439040';
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439041';
const ADMIN_USER_ID = '507f1f77bcf86cd799439050';
const LOCATION_ID = '507f1f77bcf86cd799439060';
const PARTNER_ID = '507f1f77bcf86cd799439701';

function setDriverContext({ accountId = ACCOUNT_A, userId = DRIVER_USER_ID, defaultLocationId = LOCATION_ID } = {}) {
    mockAccountContext = {
        account: { _id: accountId, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver', default_location_id: defaultLocationId },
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

function setAdminContext() {
    mockAccountContext = {
        account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
        activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'admin' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
    };
}

function buildOutForDeliveryShipment(overrides = {}) {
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
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-06T01:00:00Z') },
        ...overrides,
    };
}

function buildInTransitShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: TRACKING_ID,
        package_count: 1,
        current_status: 'in_transit',
        sender: { name: 'Sender', phone: '+963900111222' },
        recipient: { name: 'Recipient', phone: '+963900333444' },
        from_city_id: '507f1f77bcf86cd799439020',
        to_city_id: '507f1f77bcf86cd799439021',
        from_city_name: 'Damascus',
        to_city_name: 'Aleppo',
        // transfer_to_location executes the shipment's predetermined
        // target. The route_chain carries a typed `location` hop as the
        // next pending step (the plan the action executes);
        // `collection_location_id` is set to the same location id so the
        // recipient-collection projection branch also fires on transfer.
        delivery_type: 'collection_location',
        collection_location_id: '507f1f77bcf86cd799439040',
        handover_method: 'drop_off',
        is_cod: false,
        cod_amount: 0,
        fulfillment_type: 'network',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        route_chain: {
            hops: [
                { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: '507f1f77bcf86cd799439040', status: 'pending' },
            ],
        },
        partner_id: null,
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-06T00:30:00Z') },
        ...overrides,
    };
}

function setupTrackingFetch(shipment) {
    shipmentsService.getShipmentByTrackingId.mockResolvedValue({
        shipment,
        packages: [],
        holder_display_name: 'Damascus Warehouse',
    });
}

function buildLiveDeliveryRun({ driver_user_id = DRIVER_USER_ID, account_id = ACCOUNT_A } = {}) {
    return {
        _id: '507f1f77bcf86cd799439701',
        account_id,
        driver_user_id,
        started_at: new Date('2026-05-09T08:00:00Z'),
        // 12h after `started_at`, well in the future relative to fixtures.
        expires_at: new Date('2099-12-31T20:00:00Z'),
        ended_at: null,
    };
}

function buildExpiredDeliveryRun({ driver_user_id = DRIVER_USER_ID, account_id = ACCOUNT_A } = {}) {
    return {
        _id: '507f1f77bcf86cd799439702',
        account_id,
        driver_user_id,
        started_at: new Date('2020-01-01T00:00:00Z'),
        expires_at: new Date('2020-01-01T12:00:00Z'),
        ended_at: null,
    };
}

function setLiveDeliveryRun(overrides = {}) {
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveDeliveryRun(overrides));
}

function setNoDeliveryRun() {
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);
}

function setExpiredDeliveryRun(overrides = {}) {
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildExpiredDeliveryRun(overrides));
}

const app = buildApp();

beforeEach(() => {
    mockAccountContext = null;
    jest.clearAllMocks();
    // Slice 2 default: driver scanner requests need a live run gate
    // before any confirm-delivery descriptor can surface. Tests that
    // exercise the missing/expired branch override this.
    setLiveDeliveryRun();
});

describe('GET /shipments/by-tracking/:tracking_id/scanner-result — confirm_delivery', () => {
    it('returns confirm_delivery action for the current driver on out_for_delivery to_address own-network shipment', async () => {
        setDriverContext();
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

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

    it('non-current driver in the SAME controlling account sees take_custody with the Take Over Delivery label', async () => {
        // When a different active driver in the controlling account
        // scans an out_for_delivery shipment held by another driver,
        // the scanner runs the post-custody eligibility check; the
        // post-custody direct resolver yields `confirm_delivery`, which
        // maps to the Take Over Delivery label. The current-holder
        // driver still sees the existing `confirm_delivery` directly
        // (test above) — the direct cascade wins for self-holder.
        setDriverContext({ userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'take_custody',
            label: mapReadableMessage(messageKeys.shipmentAction.takeCustodyDelivery),
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/take-custody`,
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('foreign-account driver (no active driver role on the controlling account) does NOT see take_custody', async () => {
        // The driver context is scoped to a DIFFERENT account, not
        // ACCOUNT_A. Scanner falls back to shipment_view because the
        // take_custody predicate's `hasActiveDriverRoleInAccount` clause
        // fails for the controlling account.
        const FOREIGN_ACCOUNT = '507f1f77bcf86cd799439999';
        setDriverContext({ accountId: FOREIGN_ACCOUNT, userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for an admin actor (scanner is driver-only)', async () => {
        setAdminContext();
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for delivery_type=collection_location even when out_for_delivery (collection branch is admin/ops only)', async () => {
        setDriverContext();
        setupTrackingFetch(buildOutForDeliveryShipment({ delivery_type: 'collection_location' }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('does not return confirm_collection for any scanner caller (deferred — admin/ops detail-view only)', async () => {
        setDriverContext();
        setupTrackingFetch({
            ...buildOutForDeliveryShipment(),
            delivery_type: 'collection_location',
            current_status: 'ready_for_collection',
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-06T00:30:00Z') }],
            },
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(JSON.stringify(response.body)).not.toMatch(/confirm_collection/);
    });

    // Scan / Track Action Parity Slice 2 (corrected) — driver
    // confirm-delivery visibility is run-aware. When the only blocker
    // is a missing/expired delivery run, the scanner emits a
    // `confirm_delivery` descriptor with `enabled: false` and a
    // backend-supplied `disabled_reason` so mobile renders Confirm
    // Delivery as visibly disabled with the gate-supplied copy. The
    // orchestrator (`performConfirmDeliveryAction`) still owns the
    // authoritative `_run_required` / `_run_expired` errors and these
    // visibility tests do not exercise the POST path.
    describe('Slice 2 — confirm-delivery driver run visibility', () => {
        it('with no active delivery run, scanner emits a disabled confirm_delivery descriptor (key-backed reason)', async () => {
            setDriverContext();
            setupTrackingFetch(buildOutForDeliveryShipment());
            setNoDeliveryRun();

            const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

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
                disabled_reason: RUN_REQUIRED_REASON_EN,
            });
        });

        it('with no active delivery run + Accept-Language: ar, scanner emits the Arabic disabled reason (not English fallback)', async () => {
            // Translation Ownership Law 2: the disabled reason is
            // routed through `mapReadableMessage` and the Arabic
            // dictionary now carries entries for both run-gate keys,
            // so `ar` requests must receive the actual Arabic copy —
            // not the English fallback that surfaces for unmapped
            // keys. The assertion pairs an equality check against the
            // dictionary's `ar` resolution with an explicit
            // not-equal-to-English check so a future regression that
            // drops the AR entry (or breaks locale threading) fails
            // here.
            setDriverContext();
            setupTrackingFetch(buildOutForDeliveryShipment());
            setNoDeliveryRun();

            const response = await request(app)
                .get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`)
                .set('Accept-Language', 'ar');

            const arRequiredReason = mapReadableMessage(
                messageKeys.validation.shipmentConfirmDeliveryRunRequired,
                'ar',
            );

            expect(response.status).toBe(200);
            expect(response.body.data.action.enabled).toBe(false);
            expect(response.body.data.action.disabled_reason).toBe(arRequiredReason);
            expect(arRequiredReason).not.toBe(RUN_REQUIRED_REASON_EN);
            expect(response.body.data.action.disabled_reason).not.toBe(RUN_REQUIRED_REASON_EN);
        });

        it('with an expired delivery run, scanner emits a disabled confirm_delivery descriptor with the expired-run reason (key-backed)', async () => {
            setDriverContext();
            setupTrackingFetch(buildOutForDeliveryShipment());
            setExpiredDeliveryRun();

            const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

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
                disabled_reason: RUN_EXPIRED_REASON_EN,
            });
        });

        it('with an expired delivery run + Accept-Language: ar, scanner emits the Arabic expired-run reason (not English fallback)', async () => {
            setDriverContext();
            setupTrackingFetch(buildOutForDeliveryShipment());
            setExpiredDeliveryRun();

            const response = await request(app)
                .get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`)
                .set('Accept-Language', 'ar');

            const arExpiredReason = mapReadableMessage(
                messageKeys.validation.shipmentConfirmDeliveryRunExpired,
                'ar',
            );

            expect(response.status).toBe(200);
            expect(response.body.data.action.enabled).toBe(false);
            expect(response.body.data.action.disabled_reason).toBe(arExpiredReason);
            expect(arExpiredReason).not.toBe(RUN_EXPIRED_REASON_EN);
            expect(response.body.data.action.disabled_reason).not.toBe(RUN_EXPIRED_REASON_EN);
        });

        it('expired-run resolver path is read-only and does NOT lazy-end the delivery_runs row', async () => {
            // Visibility is read-only; `endRunIfNotEnded` is owned by
            // `ensureActiveDeliveryRun` (Start Delivery Run). The
            // visibility helper must never mutate the row, even when
            // emitting the disabled descriptor.
            setDriverContext();
            setupTrackingFetch(buildOutForDeliveryShipment());
            setExpiredDeliveryRun();

            await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

            expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
        });

        it('with a live delivery run, scanner emits an enabled confirm_delivery descriptor (positive control)', async () => {
            setDriverContext();
            setupTrackingFetch(buildOutForDeliveryShipment());
            setLiveDeliveryRun();

            const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

            expect(response.status).toBe(200);
            expect(response.body.data.result_type).toBe('action');
            expect(response.body.data.action.key).toBe('confirm_delivery');
            expect(response.body.data.action.enabled).toBe(true);
            expect(response.body.data.action.disabled_reason).toBeNull();
        });
    });
});

describe('GET /shipments/by-tracking/:tracking_id/scanner-result — transfer_to_location', () => {
    it('returns transfer_to_location action for the current driver (server derives target; no default_location_id gating)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'transfer_to_location',
            label: mapReadableMessage(messageKeys.shipmentAction.dropAtLocation),
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-location`,
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('still surfaces transfer_to_location when the active membership has no default_location_id (server derives target from shipment plan)', async () => {
        setDriverContext({ defaultLocationId: null });
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action?.key).toBe('transfer_to_location');
    });

    it('resolves the transfer_to_location label through the shared message-key dictionary for Arabic (Translation Ownership Law 2)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app)
            .get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`)
            .set('Accept-Language', 'ar');

        expect(response.status).toBe(200);
        expect(response.body.data.action?.key).toBe('transfer_to_location');
        expect(response.body.data.action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.dropAtLocation, 'ar'),
        );
        // The Arabic dictionary entry must NOT match the English label.
        expect(response.body.data.action?.label).not.toBe(
            mapReadableMessage(messageKeys.shipmentAction.dropAtLocation),
        );
    });

    it('non-current driver in the SAME controlling account now sees take_custody with the Take Over Drop-off label', async () => {
        // Driver-A holds an in_transit collection_location shape with a
        // pending location hop. Direct transfer_to_location requires
        // holder-self and so fails for driver-B. The post-custody
        // probe puts driver-B as holder; the direct resolver returns
        // `transfer_to_location`, which maps to Take Over Drop-off.
        setDriverContext({ userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.takeCustodyDropoff),
        );
        expect(response.body.data.action.endpoint).toBe(
            `/shipments/${SHIPMENT_ID}/actions/take-custody`,
        );
    });

    it('falls back to shipment_view for admin/ops actors', async () => {
        setAdminContext();
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    // Scanner parity for the typed-partner-hop pre-handoff state. The
    // route_chain carries a pending partner hop and current_holder is
    // the driver who picked up the parcel. The scanner must surface
    // the same `transfer_to_partner` descriptor as the detail view.
    it('returns transfer_to_partner action for the current driver on a typed partner-hop pre-handoff shipment', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({
            partner_id: null,
            collection_location_id: null,
            delivery_type: 'to_address',
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-06T00:30:00Z') },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'transfer_to_partner',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover),
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-partner`,
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('falls back to shipment_view when current_holder is a partner (post-partner-handoff)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            partner_id: PARTNER_ID,
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    // Slice 1 regression — even after Slice 1 surfaces report_delivered
    // for the partner outcome report at the detail view, the scanner
    // must remain read-only for partner-held shapes. Scanner scope did
    // not widen: no transfer_to_partner, no report_delivered, no
    // report_handover, no confirm_collection. The action contract
    // exposed to mobile remains pickup / transfer_to_location /
    // confirm_delivery only.
    it('partner-held post-handoff to_address shipment still returns shipment_view (scanner does NOT surface report_delivered)', async () => {
        setDriverContext();
        setupTrackingFetch({
            ...buildInTransitShipment(),
            delivery_type: 'to_address',
            collection_location_id: null,
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            partner_id: PARTNER_ID,
        });

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
        expect(JSON.stringify(response.body)).not.toMatch(/report_delivered/);
    });

    it('partner-held post-handoff collection_location shipment still returns shipment_view (scanner does NOT surface report_collected)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({
            delivery_type: 'collection_location',
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            partner_id: PARTNER_ID,
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
        expect(JSON.stringify(response.body)).not.toMatch(/report_delivered/);
        expect(JSON.stringify(response.body)).not.toMatch(/Report Collected/);
    });

    // Slice 6B (Scan / Track Action Parity) — downstream account-hop
    // scanner parity. A current-holder driver on the current
    // controlling account with a downstream pending hop now sees
    // `transfer_to_account`. The previous fixture's `collection_location_id`
    // is dropped so `transfer_to_location` doesn't shadow the new
    // descriptor; predicate disjointness is enforced by
    // `isTransferToLocationEligible`'s exclusion of expected-receiver
    // routes.
    it('returns transfer_to_account action for the current driver when a pending downstream account hop exists (Slice 6B)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({
            delivery_type: 'to_address',
            collection_location_id: null,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-06T00:30:00Z') },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_OTHER, status: 'pending', received_at: null }],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'transfer_to_account',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmHandover),
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-account`,
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    // Negative: a non-holder driver in the same account must not see
    // either Slice 6B descriptor — the resolver gates on
    // current_holder.user_id === actor user.
    it('non-holder driver on a partner-handoff shape now sees take_custody with the Take Over Handover label', async () => {
        // The direct partner-handoff resolver requires holder-self.
        // The post-custody probe puts driver-B as holder; the direct
        // resolver returns `transfer_to_partner`, which maps to Take
        // Over Handover.
        setDriverContext({ userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch(buildInTransitShipment({
            partner_id: null,
            collection_location_id: null,
            delivery_type: 'to_address',
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date() },
            route_chain: {
                hops: [{ index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' }],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);
        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.takeCustodyHandover),
        );
    });

    it('non-holder driver on a downstream account-hop shape now sees take_custody with the Take Over Handover label', async () => {
        // The direct transfer_to_account resolver requires holder-self.
        // The post-custody probe puts driver-B as holder; the direct
        // resolver returns `transfer_to_account`, which maps to Take
        // Over Handover.
        setDriverContext({ userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch(buildInTransitShipment({
            delivery_type: 'to_address',
            collection_location_id: null,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date() },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_OTHER, status: 'pending', received_at: null }],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);
        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('take_custody');
        expect(response.body.data.action.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.takeCustodyHandover),
        );
    });

    // Slice 6B review fix — current-holder driver WITHOUT an active
    // driver role in the active account must still suppress the
    // partner-handoff descriptor on Scan. The scanner already enforced
    // this; the test pins the behavior so any future drift is caught.
    it('current-holder driver WITHOUT an active driver role still falls back to shipment_view on partner handoff (Slice 6B review fix)', async () => {
        // Auth user matches the holder, but `userRoles` is empty so
        // `hasActiveDriverRoleInAccount` returns false.
        mockAccountContext = {
            account: { _id: ACCOUNT_A, account_type: 'logistics', is_active: true },
            activeMembership: { _id: '507f1f77bcf86cd799439501', role: 'driver', default_location_id: LOCATION_ID },
            user: { user_id: DRIVER_USER_ID },
            userRoles: [],
        };
        setupTrackingFetch(buildInTransitShipment({
            partner_id: PARTNER_ID,
            collection_location_id: null,
            delivery_type: 'to_address',
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date() },
            route_chain: { hops: [] },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);
        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for a collection-location collection shape (in_transit + final-hop received_at set)', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment({
            delivery_type: 'collection_location',
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A, acquired_at: new Date() },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-06T01:00:00Z') },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });
});

describe('resolveScannerAction unit-level Slice 4 dispatch', () => {
    // Scan / Track Action Parity Slice 2 — driver confirm-delivery
    // visibility now requires `context.confirmDeliveryDriverRunGate.live === true`.
    // The HTTP-level tests above pre-fetch this gate via the controller;
    // these unit tests pass it directly. Tests that should suppress
    // confirm_delivery (non-driver, ineligible status) still return
    // null because earlier checks short-circuit before the gate is read.
    const LIVE_RUN_GATE = { live: true, missing: false, expired: false, run_id: 'run-stub' };

    function call({
        shipment,
        account = { _id: ACCOUNT_A },
        user = { user_id: DRIVER_USER_ID },
        userRoles,
        role = 'driver',
        confirmDeliveryDriverRunGate = LIVE_RUN_GATE,
    } = {}) {
        const driverRoles = userRoles ?? [
            {
                role: 'driver',
                is_active: true,
                is_deleted: false,
                user_id: DRIVER_USER_ID,
                account_id: ACCOUNT_A,
            },
        ];
        return shipmentsService.resolveScannerAction(
            { shipment },
            {
                account,
                user,
                userRoles: driverRoles,
                activeMembership: { role },
                confirmDeliveryDriverRunGate,
            }
        );
    }

    it('dispatches to confirm_delivery on out_for_delivery for an eligible current driver', () => {
        const action = call({ shipment: buildOutForDeliveryShipment() });
        expect(action?.key).toBe('confirm_delivery');
    });

    it('emits a disabled confirm_delivery descriptor on out_for_delivery when the run gate is not live (Slice 2 visibility)', () => {
        // Unit-level resolver test: the gate is supplied directly,
        // so the test owns the disabled_reason value. Use the same
        // dictionary-resolved string the controller-level path
        // produces, to keep the resolver's pass-through contract
        // explicit.
        const action = call({
            shipment: buildOutForDeliveryShipment(),
            confirmDeliveryDriverRunGate: {
                live: false,
                missing: true,
                expired: false,
                disabled_reason: RUN_REQUIRED_REASON_EN,
            },
        });
        expect(action).toEqual({
            key: 'confirm_delivery',
            label: 'Confirm Delivery',
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
            enabled: false,
            disabled_reason: RUN_REQUIRED_REASON_EN,
        });
    });

    it('returns null on out_for_delivery when the run gate is null (safe default — gate could not prove run is the only blocker)', () => {
        const action = call({
            shipment: buildOutForDeliveryShipment(),
            confirmDeliveryDriverRunGate: null,
        });
        expect(action).toBeNull();
    });

    it('dispatches to transfer_to_location on in_transit for an eligible current driver (no default_location_id needed)', () => {
        const action = call({ shipment: buildInTransitShipment() });
        expect(action?.key).toBe('transfer_to_location');
    });

    it('returns null on delivered/ready_for_collection/returned (not scanner-supported statuses)', () => {
        for (const current_status of ['delivered', 'ready_for_collection', 'returned', 'cancelled']) {
            const shipment = { ...buildInTransitShipment(), current_status };
            expect(call({ shipment })).toBeNull();
        }
    });

    it('returns null for non-driver active membership across all statuses', () => {
        for (const role of ['admin', 'operations', 'sender']) {
            expect(call({ shipment: buildOutForDeliveryShipment(), role })).toBeNull();
            expect(call({ shipment: buildInTransitShipment(), role })).toBeNull();
        }
    });
});

// =====================================================================
// Slice 5 — origin_last_mile_handoff scanner cases
// =====================================================================
//
// Origin reclaim surfaces only when the active membership account IS
// the shipment origin AND the origin is NOT the current controller.
// Mutual exclusion vs Slice 4 takeover is enforced by the predicate's
// `current_account_id !== origin_account_id` clause.
const ORIGIN_ACCOUNT = ACCOUNT_A; // shipment fixtures already set origin_account_id = ACCOUNT_A
const CARRIER_ACCOUNT = '507f1f77bcf86cd799439700';
const ORIGIN_DRIVER_USER_ID = DRIVER_USER_ID;
const PARTNER_ID_HANDOFF = '507f1f77bcf86cd799439750';

function buildCrossAccountInTransitShipment(overrides = {}) {
    // Origin reclaim's predicate requires `delivery_type === 'to_address'`,
    // so override the in_transit fixture which is wired for collection_location.
    return {
        ...buildInTransitShipment(),
        delivery_type: 'to_address',
        collection_location_id: null,
        origin_account_id: ORIGIN_ACCOUNT,
        current_account_id: CARRIER_ACCOUNT,
        current_holder: {
            holder_type: 'partner',
            partner_id: PARTNER_ID_HANDOFF,
            acquired_at: new Date('2026-05-08T10:00:00Z'),
        },
        partner_id: PARTNER_ID_HANDOFF,
        route_chain: { hops: [] },
        ...overrides,
    };
}

function buildCrossAccountOutForDeliveryShipment(overrides = {}) {
    return {
        ...buildOutForDeliveryShipment(),
        origin_account_id: ORIGIN_ACCOUNT,
        current_account_id: CARRIER_ACCOUNT,
        current_holder: {
            holder_type: 'driver',
            user_id: '507f1f77bcf86cd799439088',
            acquired_at: new Date('2026-05-08T10:30:00Z'),
        },
        partner_id: null,
        route_chain: { hops: [] },
        ...overrides,
    };
}

describe('GET /shipments/by-tracking/:tracking_id/scanner-result — origin_last_mile_handoff', () => {
    it('returns Accept Last-Mile Handoff for in_transit cross-account shipment when origin driver scans (active account = origin)', async () => {
        // Active account is origin (ACCOUNT_A); shipment is currently
        // controlled by CARRIER_ACCOUNT. The origin driver scans and
        // gets the reclaim descriptor.
        setDriverContext({ accountId: ORIGIN_ACCOUNT, userId: ORIGIN_DRIVER_USER_ID });
        setupTrackingFetch(buildCrossAccountInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action).toEqual({
            key: 'origin_last_mile_handoff',
            label: mapReadableMessage(messageKeys.shipmentAction.acceptLastMileHandoff),
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/origin-last-mile-handoff`,
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('returns Accept Last-Mile Handoff for out_for_delivery cross-account shipment when origin driver scans', async () => {
        setDriverContext({ accountId: ORIGIN_ACCOUNT, userId: ORIGIN_DRIVER_USER_ID });
        setupTrackingFetch(buildCrossAccountOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('origin_last_mile_handoff');
    });

    it('does NOT return origin_last_mile_handoff when active account is the carrier (current controller, not origin)', async () => {
        setDriverContext({ accountId: CARRIER_ACCOUNT, userId: '507f1f77bcf86cd799439088' });
        setupTrackingFetch(buildCrossAccountOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        // Carrier driver scanning their own out_for_delivery shipment
        // sees the standard `confirm_delivery` (current-holder driver).
        // Origin reclaim must NOT shadow that.
        expect(response.body.data.action?.key).toBe('confirm_delivery');
        expect(JSON.stringify(response.body)).not.toMatch(/origin_last_mile_handoff/);
    });

    it('preserves confirm_delivery priority for current-holder driver in same-origin shape', async () => {
        // Standard same-account shape: origin = current = ACCOUNT_A.
        // Driver IS current holder. Existing confirm_delivery wins —
        // origin reclaim's `current_account_id !== origin_account_id`
        // clause keeps it from firing here.
        setDriverContext({ accountId: ORIGIN_ACCOUNT, userId: ORIGIN_DRIVER_USER_ID });
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action?.key).toBe('confirm_delivery');
    });

    it('preserves take_custody priority for same-controller non-holder driver (substitution wins when active account = current)', async () => {
        // Active account = ACCOUNT_A (current controller); shipment
        // is held by a different driver in ACCOUNT_A. Same-account
        // substitution surfaces — origin reclaim is predicate-
        // ineligible here because `current_account_id ===
        // origin_account_id`.
        setDriverContext({ accountId: ACCOUNT_A, userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch(buildOutForDeliveryShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action?.key).toBe('take_custody');
    });

    it('preserves transfer_to_location priority for current-holder in_transit driver (Slice 5 ranks below)', async () => {
        // Same-account in_transit, holder = scanning driver, shipment
        // has a collection_location_id. transfer_to_location wins.
        setDriverContext({ accountId: ACCOUNT_A, userId: DRIVER_USER_ID });
        setupTrackingFetch(buildInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.action?.key).toBe('transfer_to_location');
    });

    it('falls back to shipment_view when origin driver active account is NOT origin (multi-membership active-context guard)', async () => {
        // Same auth user; the user is a driver of ACCOUNT_A (origin)
        // but their active membership is on a foreign account here,
        // so the predicate's `account === origin` clause fails.
        const FOREIGN_ACCOUNT = '507f1f77bcf86cd799439999';
        setDriverContext({ accountId: FOREIGN_ACCOUNT, userId: ORIGIN_DRIVER_USER_ID });
        setupTrackingFetch(buildCrossAccountInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for admin (scanner is driver-only)', async () => {
        setAdminContext();
        setupTrackingFetch(buildCrossAccountInTransitShipment());

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(response.body.data.action).toBeUndefined();
    });

    it('falls back to shipment_view for collection-location delivery type (origin-last-mile-handoff predicate rejects it)', async () => {
        setDriverContext({ accountId: ORIGIN_ACCOUNT, userId: ORIGIN_DRIVER_USER_ID });
        setupTrackingFetch(buildCrossAccountInTransitShipment({
            delivery_type: 'collection_location',
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
    });

    it('falls back to shipment_view when a pending downstream account hop exists (Slice 5 v1 deferral)', async () => {
        const ANOTHER_HOP = '507f1f77bcf86cd799439800';
        setDriverContext({ accountId: ORIGIN_ACCOUNT, userId: ORIGIN_DRIVER_USER_ID });
        setupTrackingFetch(buildCrossAccountInTransitShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'active', received_at: new Date() },
                    { index: 1, type: 'account', account_id: ANOTHER_HOP, status: 'pending', received_at: null },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
    });

    it('falls back to shipment_view when prior controller has active+received_at-null hop (Slice 5 v1 deferral)', async () => {
        setDriverContext({ accountId: ORIGIN_ACCOUNT, userId: ORIGIN_DRIVER_USER_ID });
        setupTrackingFetch(buildCrossAccountInTransitShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'active', received_at: null },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
    });

    // Slice 5 fix — Finding 2: any active+received_at-null hop must
    // fail closed, not only the previous controller's. A malformed
    // route_chain with an active-unresolved hop on a third account
    // must NOT surface Accept Last-Mile Handoff via scanner.
    it('falls back to shipment_view when route_chain has an active+received_at-null hop on a third (non-current-controller) account (malformed shape)', async () => {
        const FOREIGN_HOP = '507f1f77bcf86cd799439987';
        setDriverContext({ accountId: ORIGIN_ACCOUNT, userId: ORIGIN_DRIVER_USER_ID });
        setupTrackingFetch(buildCrossAccountInTransitShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: FOREIGN_HOP, status: 'active', received_at: null },
                ],
            },
        }));

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(JSON.stringify(response.body)).not.toMatch(/origin_last_mile_handoff/);
    });
});

// =====================================================================
// Slice 2 fix — `loadDriverConfirmDeliveryRunGate` short-circuits before
// any delivery-run read for shapes that cannot produce driver
// `confirm_delivery`. These insulation tests pin that invariant for
// the three other scanner flows by installing a throw-on-call mock and
// asserting the response still succeeds.
// =====================================================================
describe('Slice 2 — non-confirm scanner paths do not depend on the delivery-run repo', () => {
    function rejectIfRunRepoCalled() {
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockImplementation(() => {
            throw new Error('delivery_runs repo must not be called for non-confirm scanner shapes');
        });
        deliveryRunsRepository.endRunIfNotEnded.mockImplementation(() => {
            throw new Error('endRunIfNotEnded must not be called by visibility paths');
        });
    }

    it('transfer_to_location (in_transit) — gate skips on status, repo not called', async () => {
        setDriverContext();
        setupTrackingFetch(buildInTransitShipment());
        rejectIfRunRepoCalled();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('transfer_to_location');
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });

    it('take_custody (in_transit partner-hop, holder ≠ self) — post-custody direct resolver is transfer_to_partner, no run repo call', async () => {
        // In-transit, driver-A holds, route's next pending step is a
        // typed partner hop. Driver-B scans from the same controlling
        // account. The post-custody direct resolver yields
        // `transfer_to_partner`, which has no run-gate dependency, so
        // neither the direct gate nor the post-custody gate reads the
        // delivery-run repository.
        setDriverContext({ userId: OTHER_DRIVER_USER_ID });
        setupTrackingFetch({
            ...buildOutForDeliveryShipment(),
            current_status: 'in_transit',
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
        });
        rejectIfRunRepoCalled();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('take_custody');
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });

    it('origin_last_mile_handoff (cross-account) — gate skips because origin driver is not the current holder, repo not called', async () => {
        // Origin driver scans a partner-held cross-account shipment.
        // Holder is the partner, not the driver, so the gate's
        // holder-self check skips before the repo is consulted.
        setDriverContext({ accountId: ORIGIN_ACCOUNT, userId: ORIGIN_DRIVER_USER_ID });
        setupTrackingFetch(buildCrossAccountInTransitShipment({
            current_status: 'out_for_delivery',
        }));
        rejectIfRunRepoCalled();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('action');
        expect(response.body.data.action.key).toBe('origin_last_mile_handoff');
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });

    it('admin/ops scanner request — gate skips on role, repo not called', async () => {
        setAdminContext();
        setupTrackingFetch(buildOutForDeliveryShipment());
        rejectIfRunRepoCalled();

        const response = await request(app).get(`/shipments/by-tracking/${TRACKING_ID}/scanner-result`);

        expect(response.status).toBe(200);
        expect(response.body.data.result_type).toBe('shipment_view');
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });
});
