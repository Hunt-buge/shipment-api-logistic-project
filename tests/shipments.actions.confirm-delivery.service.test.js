// Slice 1 own-network terminal action — confirm_delivery service-level
// eligibility, resolver labels, and orchestrator tests.
//
// See docs/architecture/own-network-terminal-actions-plan.md and the
// Slice 1 prompt at docs/architecture/slice-1-own-network-action-prompt.md.
// This action is the normal in-network terminal step for a logistics
// account closing its own to_address shipment after dispatch — it is NOT
// an alias / wrapper / reuse of report_delivered / report_handover, and
// the operator-only POST /shipments/:id/events surface is not widened.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
    findUserRolesByUserId: jest.fn(),
}));
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    endRunIfNotEnded: jest.fn(),
    createRun: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

// Default the run gate to "active run exists, not expired" so the
// existing Slice-1 driver tests do not have to be rewritten — the
// dedicated Slice-2 active-run-gate suite at the bottom of this file
// flips the mock per-test to exercise the missing/expired branches.
// `ACCOUNT_A` and `DRIVER_USER_ID` are declared further down — define
// the helper as a closure that reads them at call time.
function buildActiveRun(overrides = {}) {
    const now = new Date();
    return {
        _id: '507f1f77bcf86cd799439ab1',
        account_id: ACCOUNT_A,
        driver_user_id: DRIVER_USER_ID,
        started_at: now,
        expires_at: new Date(now.getTime() + 60 * 60 * 1000),
        ended_at: null,
        ...overrides,
    };
}

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_OTHER = '507f1f77bcf86cd799439999';
const ADMIN_USER_ID = '507f1f77bcf86cd799439011';
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439056';

function adminContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
        activeMembership: { role: 'admin' },
    };
}

function operationsContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
        activeMembership: { role: 'operations' },
    };
}

function driverContext(accountId, userId = DRIVER_USER_ID, controllingAccountId = null) {
    const targetAccountId = controllingAccountId || accountId;
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: userId },
        userRoles: [
            {
                user_id: userId,
                account_id: targetAccountId,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            },
        ],
        activeMembership: { role: 'driver' },
        // Scan / Track Action Parity Slice 2 — driver visibility for
        // confirm_delivery now requires a live (non-expired) delivery
        // run. Unit-level resolver tests in this file pin
        // post-dispatch shapes; pass a live gate by default so the
        // existing driver assertions still surface the confirm_delivery
        // descriptor. Tests that exercise no-run / expired-run live in
        // tests/shipments.scanner-result.slice-4.test.js,
        // tests/shipments.detail-view.next-action.integration.test.js,
        // and tests/shipments.scan-track-action-parity.contract.test.js.
        confirmDeliveryDriverRunGate: { live: true, missing: false, expired: false, run_id: 'run-stub' },
    };
}

// Own-network to_address shipment after dispatch: A is origin and current
// controller; current_holder is the dispatched driver; status is
// out_for_delivery; route_chain has no expected downstream receiver.
function buildOwnNetworkOutForDeliveryShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        current_status: 'out_for_delivery',
        delivery_type: 'to_address',
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-04T01:00:00Z') },
        route_chain: { hops: [] },
        partner_id: null,
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    // Default the Slice 2 run gate to "current row exists, not
    // expired" so existing Slice-1 driver tests stay focused on
    // confirm_delivery semantics. The Slice-2 active-run-gate suite
    // below overrides this per-test to exercise the missing/expired
    // branches against the real production-reachable shapes.
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildActiveRun());
});

// =====================================================================
// Resolver — labels and eligibility shapes
// =====================================================================
describe('resolveShipmentNextAction — confirm_delivery cascade', () => {
    it('A admin sees Report Delivered (Slice 3 admin/ops vocabulary) for own-network to_address out_for_delivery', () => {
        // Slice 3 of the Delivery Run lifecycle correction adds a
        // current-controller `report_delivered` path covering this
        // shape (status `out_for_delivery`, current controller,
        // to_address, driver-held). The cascade ranks
        // `report_delivered` (rank 4) above `confirm_delivery`
        // (rank 9), so admin/ops now see `Report Delivered` here —
        // the lifecycle-correction plan §3.3 explicitly assigns
        // `Confirm Delivery` to drivers and `Report Delivered` to
        // admin/ops.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toEqual({
            key: 'report_delivered',
            label: 'Report Delivered',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/report-delivered`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('A operations sees Report Delivered under the same eligibility (Slice 3)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment(),
            ...operationsContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('report_delivered');
        expect(action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.reportDelivered));
    });

    it('current driver (current_holder.user_id === auth user) sees Confirm Delivery', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment(),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'confirm_delivery',
            label: 'Confirm Delivery',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-delivery`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('same-account non-holder driver sees null (not the current holder)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment({
                current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID, acquired_at: new Date() },
            }),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID),
        });
        expect(action).toBeNull();
    });

    it('does not surface confirm_delivery before dispatch — created status returns the pickup action, not confirm_delivery', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment({
                current_status: 'created',
                current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_delivery');
    });

    it('does not surface confirm_delivery from in_transit (out_for_delivery is the only confirm_delivery status)', () => {
        // The test's intent is "in_transit must NOT emit confirm_delivery".
        // Pre-Slice-3 the cascade winner here was dispatch_to_driver;
        // post-Slice-3 it's transfer_to_location (own-location custody
        // ranks above last-mile dispatch). What's pinned is the
        // confirm_delivery exclusion.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment({
                current_status: 'in_transit',
                current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_delivery');
    });

    it('does not surface confirm_delivery for delivery_type=collection_location (collection lifecycle uses ready_for_collection + confirm_collection)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment({
                delivery_type: 'collection_location',
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_delivery');
    });

    it('does not surface confirm_delivery for ready_for_collection status (collection path is separate)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment({
                delivery_type: 'collection_location',
                current_status: 'ready_for_collection',
                current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_delivery');
    });

    it('does not surface confirm_delivery once the shipment is already delivered', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment({
                current_status: 'delivered',
                current_holder: { holder_type: 'recipient', acquired_at: new Date() },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toBeNull();
    });

    it('unrelated account has no standing → cascade returns null', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment(),
            ...adminContext(ACCOUNT_OTHER),
        });
        expect(action).toBeNull();
    });

    // Defense-in-depth: even when status / delivery_type / current-control
    // all line up, a pending downstream route_chain hop must block
    // confirm_delivery. This shape is not expected to occur in normal
    // own-network flow (the prompt-shaped happy path has no hops), but
    // the predicate's `getExpectedRouteReceiverAccountId(shipment) !==
    // null` clause is the structural guard against a misaligned
    // route_chain ever surfacing the terminal action prematurely.
    it('does not surface confirm_delivery when a pending downstream route_chain hop still exists (defense-in-depth)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkOutForDeliveryShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_OTHER, status: 'pending', received_at: null },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_delivery');
    });
});

// =====================================================================
// Orchestrator — performConfirmDeliveryAction
// =====================================================================
describe('performConfirmDeliveryAction', () => {
    function setup(shipmentOverrides = {}, recordImpl) {
        const shipment = buildOwnNetworkOutForDeliveryShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(recordImpl || (async (_id, payload, opts = {}) => {
                // confirm_delivery does NOT pass an afterProjectionWrite
                // hook — route_chain is intentionally untouched.
                expect(opts.afterProjectionWrite).toBeUndefined();
                return {
                    event: { _id: 'evt_cd', event_type: 'delivered', confirmation_state: 'reported' },
                    projection: {
                        current_status: 'delivered',
                        current_holder: { holder_type: 'recipient', acquired_at: new Date() },
                        current_account_id: shipment.current_account_id,
                        last_event_at: new Date(),
                    },
                };
            }));
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('admin records a delivered event with to_holder=recipient and from_holder built from current driver holder', async () => {
        const { recordSpy } = setup();

        await shipmentsService.performConfirmDeliveryAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('delivered');
        expect(payload.to_holder).toEqual({ holder_type: 'recipient' });
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'driver',
            user_id: DRIVER_USER_ID,
        }));
    });

    it('current driver records a delivered event with to_holder=recipient (empty body)', async () => {
        const { recordSpy } = setup();

        await shipmentsService.performConfirmDeliveryAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('delivered');
        expect(payload.to_holder).toEqual({ holder_type: 'recipient' });
    });

    it('produces reported confirmation_state — recipient is not a Phase 2A confirmable side', async () => {
        const { recordSpy } = setup({}, async (_id, _payload, opts = {}) => {
            // Recipient anchor: deriveConfirmationState returns 'reported'
            // unconditionally for delivered events in Phase 2A. Mirror
            // that here.
            expect(opts.afterProjectionWrite).toBeUndefined();
            return {
                event: { _id: 'evt_cd', event_type: 'delivered', confirmation_state: 'reported' },
                projection: {
                    current_status: 'delivered',
                    current_holder: { holder_type: 'recipient', acquired_at: new Date() },
                    current_account_id: ACCOUNT_A,
                    last_event_at: new Date(),
                },
            };
        });
        const result = await shipmentsService.performConfirmDeliveryAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.event.confirmation_state).toBe('reported');
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('projection advances to current_status=delivered', async () => {
        setup();
        const result = await shipmentsService.performConfirmDeliveryAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.projection.current_status).toBe('delivered');
    });

    it('projection preserves own-network current_account_id (recipient holder is non-account, no responsibility transfer)', async () => {
        const { shipment } = setup();
        const result = await shipmentsService.performConfirmDeliveryAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
    });

    it('does NOT mutate route_chain (no updateShipmentRouteChain call, no afterProjectionWrite hook)', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performConfirmDeliveryAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects when active account is not the current controlling account', async () => {
        // Standing comes from origin/current/non-cancelled-hop. ACCOUNT_OTHER
        // is none of these, so the request fails at the standing gate.
        setup();
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_OTHER)
            )
        ).rejects.toThrow('shipment_event_no_standing');
    });

    it('rejects when an account has standing but is NOT the current controller', async () => {
        // Construct a shipment where ACCOUNT_OTHER appears as a non-cancelled
        // route_chain hop (so it has standing) but is not current_account_id.
        // The orchestrator should fall through to the eligibility check
        // and reject with the action-specific not_eligible error.
        setup({
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_OTHER, status: 'completed', received_at: new Date('2026-05-04') }],
            },
        });
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_OTHER)
            )
        ).rejects.toThrow('shipment_confirm_delivery_not_eligible');
    });

    it('rejects an unsupported role (sender/operator/customer-style)', async () => {
        setup();
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                {
                    account: { _id: ACCOUNT_A, account_type: 'logistics' },
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'sender' },
                }
            )
        ).rejects.toThrow('shipment_confirm_delivery_role_invalid');
    });

    it('rejects a driver who is not the current holder', async () => {
        setup({
            current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID, acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_confirm_delivery_role_invalid');
    });

    it('rejects a hostile body field at the orchestrator (defense in depth — wire validator covers the route)', async () => {
        setup();
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('rejects when status is not out_for_delivery', async () => {
        setup({ current_status: 'in_transit' });
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_confirm_delivery_not_eligible');
    });

    it('rejects when delivery_type is not to_address (collection_location is handled by confirm_collection, not confirm_delivery)', async () => {
        setup({ delivery_type: 'collection_location' });
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_confirm_delivery_not_eligible');
    });

    it('rejects when shipment is already delivered (idempotency — no double-delivery)', async () => {
        setup({
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_confirm_delivery_not_eligible');
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_not_found');
    });

    // Defense-in-depth at the orchestrator: a pending downstream
    // route_chain hop must block the action even if status /
    // delivery_type / current-control all line up. Mirrors the resolver
    // assertion above; pins both ends of the predicate.
    it('rejects when a pending downstream route_chain hop still exists (defense-in-depth)', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_OTHER, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_confirm_delivery_not_eligible');
    });

    it('rejects when current_holder is missing (action-specific error key — does not leak transfer/report keys)', async () => {
        setup({ current_holder: null });
        let captured;
        try {
            await shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            );
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        expect(captured.message).not.toBe('shipment_transfer_to_account_not_eligible');
        expect(captured.message).not.toBe('shipment_report_delivered_not_eligible');
        expect(captured.message).toBe('shipment_confirm_delivery_not_eligible');
    });
});

// =====================================================================
// Slice 2 — driver active-run gate on performConfirmDeliveryAction
// =====================================================================
//
// A driver can confirm delivery only inside an active, non-expired
// delivery run scoped to (active account, driver). The gate is
// driver-only — admin/operations confirmations are unaffected.
describe('performConfirmDeliveryAction — Slice 2 driver active-run gate', () => {
    function setupDriverHolderShipment() {
        const shipment = buildOwnNetworkOutForDeliveryShipment();
        shipmentsRepository.findById.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, payload) => ({
                event: { _id: 'evt_cd', event_type: 'delivered', confirmation_state: 'reported' },
                projection: {
                    current_status: 'delivered',
                    current_holder: { holder_type: 'recipient', acquired_at: new Date() },
                    current_account_id: shipment.current_account_id,
                    last_event_at: new Date(),
                },
            }));
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('rejects driver confirm with `_required` when no current run row exists for the (account, driver) pair', async () => {
        const { recordSpy } = setupDriverHolderShipment();
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(null);

        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_confirm_delivery_run_required');
        expect(recordSpy).not.toHaveBeenCalled();
    });

    it('looks up the current run scoped to (active account, authenticated driver) — without a now filter', async () => {
        setupDriverHolderShipment();
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildActiveRun());

        await shipmentsService.performConfirmDeliveryAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).toHaveBeenCalledTimes(1);
        // The new repository contract takes only `(account_id,
        // driver_user_id)` — the expiry check happens in the service
        // so the same row drives both `_required` and `_expired`
        // failure shapes.
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).toHaveBeenCalledWith({
            account_id: ACCOUNT_A,
            driver_user_id: DRIVER_USER_ID,
        });
    });

    it('admin/ops confirmation does NOT consult the run gate (driver-only)', async () => {
        setupDriverHolderShipment();
        // Even if the run lookup is configured to throw, admin/ops must
        // succeed because the gate is driver-only.
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockRejectedValue(
            new Error('repository_should_not_be_called')
        );

        await shipmentsService.performConfirmDeliveryAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
    });

    it('rejects driver confirm with `_expired` when the current row is non-ended but `expires_at` is in the past (production-reachable)', async () => {
        // This is the exact shape the production repository returns:
        // a row with `ended_at: null` whose TTL has elapsed. The
        // start_delivery_run service ends it lazily; in the meantime
        // confirm_delivery surfaces a distinct `_expired` key so the
        // client can prompt "your run expired; start a new one"
        // instead of the generic "you must start a delivery run".
        const { recordSpy } = setupDriverHolderShipment();
        const past = new Date(Date.now() - 60 * 60 * 1000);
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(
            buildActiveRun({ expires_at: past })
        );

        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_confirm_delivery_run_expired');
        expect(recordSpy).not.toHaveBeenCalled();
    });

    it('rejects driver confirm with `_expired` when expires_at is missing on the row (defensive)', async () => {
        const { recordSpy } = setupDriverHolderShipment();
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(
            buildActiveRun({ expires_at: null })
        );

        await expect(
            shipmentsService.performConfirmDeliveryAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_confirm_delivery_run_expired');
        expect(recordSpy).not.toHaveBeenCalled();
    });

    it('admits driver confirm when a current, non-expired run exists', async () => {
        const { recordSpy } = setupDriverHolderShipment();
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValueOnce(buildActiveRun());

        await shipmentsService.performConfirmDeliveryAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('delivered');
    });
});
