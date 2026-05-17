// Phase 1 — service-level tests for the next-action resolver and the
// performPickupAction orchestrator. These cover the rules in
// docs/architecture/shipment-actions-button-plan.md without spinning up
// the full route stack: mocks for the repositories and recordShipmentEvent
// keep the focus on eligibility / driver validation / event payload shape.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRolesByUserId: jest.fn(),
    findUserRole: jest.fn(),
    findUserRolesByAccountId: jest.fn(),
    findUserRoleById: jest.fn(),
}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));
// Slice 6A — pickup orchestrator now consults the delivery-runs repo
// for the driver-actor active-run fanout. Default to "no live run"
// so every pre-existing test in this file preserves its behavior;
// the new fanout describe block overrides per scenario.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    endRunIfNotEnded: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

const ACTIVE_ACCOUNT = '507f1f77bcf86cd799439500';
const OTHER_ACCOUNT = '507f1f77bcf86cd799439999';
const THIRD_ACCOUNT = '507f1f77bcf86cd799439998';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const DRIVER_USER_ID = '507f1f77bcf86cd799439040';
const ADMIN_USER_ID = '507f1f77bcf86cd799439041';

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '123456789012',
        current_status: 'awaiting_pickup',
        fulfillment_type: 'private',
        handover_method: 'drop_off',
        origin_account_id: ACTIVE_ACCOUNT,
        current_account_id: ACTIVE_ACCOUNT,
        current_holder: {
            holder_type: 'account',
            account_id: ACTIVE_ACCOUNT,
        },
        ...overrides,
    };
}

function buildAccount(id = ACTIVE_ACCOUNT, account_type = 'customer') {
    return { _id: id, account_type, is_active: true };
}

function driverRole(userId, accountId) {
    return { user_id: userId, account_id: accountId, role: 'driver', is_active: true, is_deleted: false };
}

describe('resolveShipmentNextAction — Phase 1 (pickup-only)', () => {
    it('returns Record Pickup with driver_user_id requirement for admin on an eligible pickup shipment', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });

        expect(result).toEqual({
            key: 'pickup',
            label: mapReadableMessage(messageKeys.shipmentAction.recordPickup),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/pickup`,
            method: 'POST',
            requires: [
                { key: 'driver_user_id', type: 'driver_select', label: mapReadableMessage(messageKeys.shipmentAction.pickedUpBy), required: true },
            ],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('returns Record Pickup for operations on an eligible pickup shipment', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'operations' },
        });
        expect(result?.key).toBe('pickup');
        expect(result?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.recordPickup));
        expect(result?.requires).toHaveLength(1);
    });

    it('returns Confirm Pickup for a driver with an active driver role on the controlling account', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            account: buildAccount(),
            user: { user_id: DRIVER_USER_ID },
            userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
            activeMembership: { role: 'driver' },
        });

        expect(result).toEqual({
            key: 'pickup',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmPickup),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/pickup`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('returns null for a driver who does NOT have an active driver role on the controlling account', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            account: buildAccount(),
            user: { user_id: DRIVER_USER_ID },
            userRoles: [driverRole(DRIVER_USER_ID, OTHER_ACCOUNT)],
            activeMembership: { role: 'driver' },
        });
        expect(result).toBeNull();
    });

    it('returns Confirm Pickup for a driver of the expected first pending hop in a network request-pickup shipment', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                origin_account_id: OTHER_ACCOUNT,
                current_account_id: OTHER_ACCOUNT,
                current_holder: { holder_type: 'account', account_id: OTHER_ACCOUNT },
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACTIVE_ACCOUNT, status: 'pending' },
                        { index: 1, type: 'account', account_id: THIRD_ACCOUNT, status: 'pending' },
                    ],
                },
            }),
            account: buildAccount(),
            user: { user_id: DRIVER_USER_ID },
            userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
            activeMembership: { role: 'driver' },
        });

        expect(result).toEqual(expect.objectContaining({
            key: 'pickup',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmPickup),
            requires: [],
        }));
    });

    it('returns null for a driver of a pending route-chain hop that is not the expected receiver', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                origin_account_id: OTHER_ACCOUNT,
                current_account_id: OTHER_ACCOUNT,
                current_holder: { holder_type: 'account', account_id: OTHER_ACCOUNT },
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: THIRD_ACCOUNT, status: 'pending' },
                        { index: 1, type: 'account', account_id: ACTIVE_ACCOUNT, status: 'pending' },
                    ],
                },
            }),
            account: buildAccount(),
            user: { user_id: DRIVER_USER_ID },
            userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
            activeMembership: { role: 'driver' },
        });

        expect(result).toBeNull();
    });

    it('returns null for a driver whose role is not active or has been deleted', () => {
        const inactiveRole = { ...driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT), is_active: false };
        expect(
            shipmentsService.resolveShipmentNextAction({
                shipment: buildShipment(),
                account: buildAccount(),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [inactiveRole],
                activeMembership: { role: 'driver' },
            })
        ).toBeNull();

        const deletedRole = { ...driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT), is_deleted: true };
        expect(
            shipmentsService.resolveShipmentNextAction({
                shipment: buildShipment(),
                account: buildAccount(),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [deletedRole],
                activeMembership: { role: 'driver' },
            })
        ).toBeNull();
    });

    it('returns null for a non-standing account (origin/current/route-chain all OTHER_ACCOUNT)', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment({
                origin_account_id: OTHER_ACCOUNT,
                current_account_id: OTHER_ACCOUNT,
            }),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(result).toBeNull();
    });

    it('returns null when current_holder.account_id matches the active account but no standing field does', () => {
        // current_holder.account_id alone is NOT account standing.
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment({
                origin_account_id: OTHER_ACCOUNT,
                current_account_id: OTHER_ACCOUNT,
                current_holder: { holder_type: 'account', account_id: ACTIVE_ACCOUNT },
            }),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(result).toBeNull();
    });

    it('returns null for an admin of a completed route-chain hop', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment({
                origin_account_id: OTHER_ACCOUNT,
                current_account_id: OTHER_ACCOUNT,
                current_holder: { holder_type: 'account', account_id: OTHER_ACCOUNT },
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: ACTIVE_ACCOUNT, status: 'completed' }],
                },
            }),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });

        expect(result).toBeNull();
    });

    it('returns null for an admin of a cancelled route-chain hop', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment({
                origin_account_id: OTHER_ACCOUNT,
                current_account_id: OTHER_ACCOUNT,
                current_holder: { holder_type: 'account', account_id: OTHER_ACCOUNT },
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: ACTIVE_ACCOUNT, status: 'cancelled' }],
                },
            }),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });

        expect(result).toBeNull();
    });

    it('returns null for created and terminal / non-in-transit states (pickup is awaiting_pickup-only; created is the birth event, not the pickup queue status; dispatch_to_driver fills the in_transit slot and is asserted in its own suite)', () => {
        // `created` is the shipment birth/timeline event, not an
        // operational pickup status — pickup surfaces from
        // `awaiting_pickup` only. `in_transit` is intentionally excluded
        // — dispatch_to_driver fills that slot for the current
        // controlling admin/operations when the shipment is held by a
        // non-partner holder. Coverage for that branch lives in
        // tests/shipments.actions.dispatch-to-driver.service.test.js.
        for (const status of ['created', 'out_for_delivery', 'delivered', 'returned', 'cancelled']) {
            const result = shipmentsService.resolveShipmentNextAction({
                shipment: buildShipment({ current_status: status }),
                account: buildAccount(),
                user: { user_id: ADMIN_USER_ID },
                userRoles: [],
                activeMembership: { role: 'admin' },
            });
            expect(result).toBeNull();
        }
    });

    it('returns null when the role is unknown (e.g. legacy "owner")', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'owner' },
        });
        expect(result).toBeNull();
    });

    it('returns null when the controlling-account resolution fails', () => {
        // current_holder.account_id is some third party — request_pickup
        // exception only covers customer-origin / expected-receiver flips.
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment({
                origin_account_id: ACTIVE_ACCOUNT,
                current_account_id: ACTIVE_ACCOUNT,
                current_holder: { holder_type: 'account', account_id: OTHER_ACCOUNT },
            }),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(result).toBeNull();
    });

    it('uses concrete endpoint URLs (no path templates) including the shipment id', () => {
        const result = shipmentsService.resolveShipmentNextAction({
            shipment: buildShipment(),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(result?.endpoint).toBe(`/shipments/${SHIPMENT_ID}/actions/pickup`);
        expect(result?.endpoint).not.toContain(':id');
    });

    it('does NOT expose any internal account/user/location id VALUES inside next_action', () => {
        // The descriptor exposes field NAMES the portal will collect (e.g.
        // `driver_user_id` as a select-field key), but never internal id
        // values like the active account id or the authenticated user id.
        const json = JSON.stringify(
            shipmentsService.resolveShipmentNextAction({
                shipment: buildShipment(),
                account: buildAccount(),
                user: { user_id: ADMIN_USER_ID },
                userRoles: [],
                activeMembership: { role: 'admin' },
            })
        );
        expect(json).not.toContain(ACTIVE_ACCOUNT);
        expect(json).not.toContain(ADMIN_USER_ID);
        expect(json).not.toContain(SHIPMENT_ID + '"'); // the shipment id is in the URL only, not as its own field
    });
});

describe('performPickupAction — Phase 1 orchestrator', () => {
    let recordShipmentEventSpy;

    beforeEach(() => {
        jest.clearAllMocks();
        // Spy on recordShipmentEvent so we can assert what payload is forwarded
        // to the existing event-recording path (which owns confirmation
        // derivation).
        recordShipmentEventSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockResolvedValue({ event: { _id: 'evt_1' }, projection: { current_status: 'in_transit' } });
        // Slice 6A — every pre-existing test in this describe expects
        // the legacy single-event behavior (`picked_up` only). Default
        // to "no live run" so the fanout branch is skipped; the new
        // fanout describe at the bottom of the file overrides per case.
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);
        deliveryRunsRepository.endRunIfNotEnded.mockResolvedValue({
            matchedCount: 0,
            modifiedCount: 0,
        });
    });

    afterEach(() => {
        recordShipmentEventSpy.mockRestore();
    });

    it('admin forwards a picked_up event to recordShipmentEvent with the supplied driver_user_id', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment());
        userRolesRepository.findUserRole.mockResolvedValue(driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT));

        const result = await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            {
                account: buildAccount(),
                user: { user_id: ADMIN_USER_ID },
                userRoles: [],
                activeMembership: { role: 'admin' },
                initiated_by_user_id: ADMIN_USER_ID,
            }
        );

        expect(userRolesRepository.findUserRole).toHaveBeenCalledWith({
            user_id: DRIVER_USER_ID,
            account_id: ACTIVE_ACCOUNT,
            role: 'driver',
        });
        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(1);
        const [calledShipmentId, calledPayload, calledContext] = recordShipmentEventSpy.mock.calls[0];
        expect(calledShipmentId).toBe(SHIPMENT_ID);
        expect(calledPayload).toMatchObject({
            event_type: 'picked_up',
            from_holder: { holder_type: 'account', account_id: ACTIVE_ACCOUNT },
            to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        });
        expect(calledContext.initiated_by_user_id).toBe(ADMIN_USER_ID);
        expect(result.event).toBeDefined();
        expect(result.projection).toBeDefined();
    });

    it('admin pickup rejects when driver_user_id is missing (server-side enforcement, not just at validator)', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment());

        await expect(
            shipmentsService.performPickupAction(
                SHIPMENT_ID,
                {},
                {
                    account: buildAccount(),
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'admin' },
                    initiated_by_user_id: ADMIN_USER_ID,
                }
            )
        ).rejects.toThrow(/shipment_pickup_driver_user_id_required/);

        expect(recordShipmentEventSpy).not.toHaveBeenCalled();
    });

    it('admin pickup rejects when the selected driver does not belong to the controlling account', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment());
        // findUserRole already enforces is_active + !is_deleted, so a null
        // result covers both "not on account" and "inactive/deleted".
        userRolesRepository.findUserRole.mockResolvedValue(null);

        await expect(
            shipmentsService.performPickupAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                {
                    account: buildAccount(),
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'admin' },
                    initiated_by_user_id: ADMIN_USER_ID,
                }
            )
        ).rejects.toThrow(/shipment_pickup_driver_invalid/);

        expect(recordShipmentEventSpy).not.toHaveBeenCalled();
    });

    it('driver pickup uses the authenticated user_id and ignores any client-supplied driver_user_id', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment());

        await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            // hostile body — the driver tries to pick another driver
            { driver_user_id: 'attacker_user_id' },
            {
                account: buildAccount(),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
                activeMembership: { role: 'driver' },
                initiated_by_user_id: DRIVER_USER_ID,
            }
        );

        const [, calledPayload] = recordShipmentEventSpy.mock.calls[0];
        expect(calledPayload.to_holder.user_id).toBe(DRIVER_USER_ID);
        expect(calledPayload.to_holder.user_id).not.toBe('attacker_user_id');
        // Drivers don't go through the userRolesRepository — the in-memory
        // userRoles attached by requireAccountContext is the source of truth.
        expect(userRolesRepository.findUserRole).not.toHaveBeenCalled();
    });

    it('driver pickup rejects when the authenticated user does not have an active driver role on the controlling account', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment());

        await expect(
            shipmentsService.performPickupAction(
                SHIPMENT_ID,
                {},
                {
                    account: buildAccount(),
                    user: { user_id: DRIVER_USER_ID },
                    // wrong account or no driver role
                    userRoles: [driverRole(DRIVER_USER_ID, OTHER_ACCOUNT)],
                    activeMembership: { role: 'driver' },
                    initiated_by_user_id: DRIVER_USER_ID,
                }
            )
        ).rejects.toThrow(/shipment_pickup_driver_invalid/);

        expect(recordShipmentEventSpy).not.toHaveBeenCalled();
    });

    it('rejects non-standing accounts before reading the role/driver — no event recorded, no probing', async () => {
        // Active account doesn't appear in origin/current/route-chain standing.
        shipmentsRepository.findById.mockResolvedValue(
            buildShipment({
                origin_account_id: OTHER_ACCOUNT,
                current_account_id: OTHER_ACCOUNT,
            })
        );

        await expect(
            shipmentsService.performPickupAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                {
                    account: buildAccount(),
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'admin' },
                    initiated_by_user_id: ADMIN_USER_ID,
                }
            )
        ).rejects.toThrow(/shipment_event_no_standing/);

        expect(recordShipmentEventSpy).not.toHaveBeenCalled();
    });

    it('rejects when current_holder.account_id is the only match (custody is not standing)', async () => {
        shipmentsRepository.findById.mockResolvedValue(
            buildShipment({
                origin_account_id: OTHER_ACCOUNT,
                current_account_id: OTHER_ACCOUNT,
                current_holder: { holder_type: 'account', account_id: ACTIVE_ACCOUNT },
            })
        );

        await expect(
            shipmentsService.performPickupAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                {
                    account: buildAccount(),
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'admin' },
                    initiated_by_user_id: ADMIN_USER_ID,
                }
            )
        ).rejects.toThrow(/shipment_event_no_standing/);

        expect(recordShipmentEventSpy).not.toHaveBeenCalled();
    });

    it('rejects when shipment is already past the pickup state', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment({ current_status: 'in_transit' }));

        await expect(
            shipmentsService.performPickupAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                {
                    account: buildAccount(),
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'admin' },
                    initiated_by_user_id: ADMIN_USER_ID,
                }
            )
        ).rejects.toThrow(/shipment_pickup_action_not_eligible/);

        expect(recordShipmentEventSpy).not.toHaveBeenCalled();
    });

    it('rejects an unknown role (the route guard should also stop this — defensive at service layer)', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment());

        await expect(
            shipmentsService.performPickupAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                {
                    account: buildAccount(),
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'owner' },
                    initiated_by_user_id: ADMIN_USER_ID,
                }
            )
        ).rejects.toThrow(/shipment_pickup_action_role_invalid/);

        expect(recordShipmentEventSpy).not.toHaveBeenCalled();
    });

    it('does not duplicate confirmation-state derivation — recordShipmentEvent owns it', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildShipment());
        userRolesRepository.findUserRole.mockResolvedValue(driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT));

        await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            {
                account: buildAccount(),
                user: { user_id: ADMIN_USER_ID },
                userRoles: [],
                activeMembership: { role: 'admin' },
                initiated_by_user_id: ADMIN_USER_ID,
            }
        );

        // The forwarded payload must NOT carry a client confirmation_state.
        // recordShipmentEvent's deriveConfirmationState is the single source
        // of reported/confirmed truth.
        const [, calledPayload] = recordShipmentEventSpy.mock.calls[0];
        expect(calledPayload).not.toHaveProperty('confirmation_state');
    });
});

// =====================================================================
// Slice 6A — active-run pickup fanout
// =====================================================================
//
// Bug fixed: a driver with a live `delivery_runs` row picks up a
// newly-created eligible to-address shipment; pickup historically left
// the shipment as `in_transit`, the Confirm Delivery gate
// (`loadDriverConfirmDeliveryRunGate`) short-circuits on non-OFD,
// and Scan / Track surfaces emitted no `confirm_delivery` descriptor.
//
// New behavior: when the actor is a driver AND a live run exists for
// `(active account, driver_user_id)` AND the just-picked-up shipment
// passes `isStartDeliveryRunShipmentEligible`, pickup also emits
// `out_for_delivery` immediately after `picked_up`. Same predicate,
// same event payload shape, and same `current_account_id` preservation
// as Start Delivery Run fanout.
describe('performPickupAction — Slice 6A active-run fanout', () => {
    let recordShipmentEventSpy;

    // Post-`picked_up` shipment shape — the projection sets
    // `current_status: 'in_transit'` and `current_holder = driver`,
    // and `current_account_id` is preserved by
    // `applyAccountResponsibility` because `to_holder` is a driver
    // (non-account holder).
    function buildPostPickupShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            tracking_id: '123456789012',
            current_status: 'in_transit',
            delivery_type: 'to_address',
            origin_account_id: ACTIVE_ACCOUNT,
            current_account_id: ACTIVE_ACCOUNT,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: { hops: [] },
            partner_id: null,
            collection_location_id: null,
            ...overrides,
        };
    }

    function buildLiveRun(overrides = {}) {
        const now = new Date();
        return {
            _id: '507f1f77bcf86cd799439ab1',
            account_id: ACTIVE_ACCOUNT,
            driver_user_id: DRIVER_USER_ID,
            started_at: now,
            expires_at: new Date(now.getTime() + 60 * 60 * 1000),
            ended_at: null,
            ...overrides,
        };
    }

    function buildExpiredRun() {
        return buildLiveRun({
            started_at: new Date('2020-01-01T00:00:00Z'),
            expires_at: new Date('2020-01-01T12:00:00Z'),
        });
    }

    beforeEach(() => {
        jest.clearAllMocks();
        // Belt-and-braces — `clearAllMocks` resets `.mock.calls` but
        // does NOT drain `mockResolvedValueOnce` queues. Reset the
        // findById mock entirely so per-test queues don't leak across
        // scenarios.
        shipmentsRepository.findById.mockReset();
        recordShipmentEventSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockResolvedValue({
                event: { _id: 'evt_picked_up' },
                projection: { current_status: 'in_transit' },
            });
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);
        deliveryRunsRepository.endRunIfNotEnded.mockResolvedValue({
            matchedCount: 0,
            modifiedCount: 0,
        });
    });

    afterEach(() => {
        recordShipmentEventSpy.mockRestore();
    });

    it('driver pickup with NO active run records picked_up only and never reads the run repo a second time', async () => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildShipment())                  // pre-pickup load
            .mockResolvedValueOnce(buildPostPickupShipment());        // post-pickup reload
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);

        await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            {},
            {
                account: buildAccount(),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
                activeMembership: { role: 'driver' },
                initiated_by_user_id: DRIVER_USER_ID,
            }
        );

        // Only the picked_up event was recorded; no out_for_delivery
        // fanout because no live run exists.
        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(1);
        expect(recordShipmentEventSpy.mock.calls[0][1].event_type).toBe('picked_up');
        // The fanout reload + run lookup happen once each.
        expect(shipmentsRepository.findById).toHaveBeenCalledTimes(2);
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).toHaveBeenCalledTimes(1);
        // No lazy end of any row from the pickup path.
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });

    it('driver pickup with EXPIRED run records picked_up only and does not lazy-end the row', async () => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildShipment())
            .mockResolvedValueOnce(buildPostPickupShipment());
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildExpiredRun());

        await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            {},
            {
                account: buildAccount(),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
                activeMembership: { role: 'driver' },
                initiated_by_user_id: DRIVER_USER_ID,
            }
        );

        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(1);
        expect(recordShipmentEventSpy.mock.calls[0][1].event_type).toBe('picked_up');
        // Critical: pickup path must NOT lazy-end an expired row.
        // That transition is owned exclusively by
        // `ensureActiveDeliveryRun` (Start Delivery Run).
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });

    it('driver pickup with LIVE active run + eligible to-address shipment records picked_up THEN out_for_delivery', async () => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildShipment())
            .mockResolvedValueOnce(buildPostPickupShipment());
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        const result = await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            {},
            {
                account: buildAccount(),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
                activeMembership: { role: 'driver' },
                initiated_by_user_id: DRIVER_USER_ID,
            }
        );

        // Two events in strict order.
        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(2);
        expect(recordShipmentEventSpy.mock.calls[0][1].event_type).toBe('picked_up');

        const [, ofdPayload, ofdContext] = recordShipmentEventSpy.mock.calls[1];
        expect(ofdPayload).toMatchObject({
            event_type: 'out_for_delivery',
            from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        });
        // Carries the same actor context, including initiated_by_user_id.
        expect(ofdContext.initiated_by_user_id).toBe(DRIVER_USER_ID);
        // Returned event/projection is the FINAL state so callers see
        // the post-fanout truth, not the intermediate picked_up.
        expect(result).toBeDefined();
    });

    // Linked / on-platform final-hop pickup: the post-pickup
    // projection carries a non-cancelled hop on the controlling
    // account with no off-platform `partner_id`. The same picked_up +
    // out_for_delivery sequence must fire — account-backed routing is
    // on-platform delivery, not off-platform partner handoff.
    it('driver pickup with LIVE active run fans out for a linked/on-platform final-hop route-chain shape (no partner_id)', async () => {
        const linkedHop = {
            index: 0,
            type: 'account', account_id: ACTIVE_ACCOUNT,
            status: 'active',
            received_at: new Date('2026-05-09T00:00:00Z'),
        };
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildShipment({ route_chain: { hops: [linkedHop] } }))
            .mockResolvedValueOnce(buildPostPickupShipment({ route_chain: { hops: [linkedHop] } }));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            {},
            {
                account: buildAccount(),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
                activeMembership: { role: 'driver' },
                initiated_by_user_id: DRIVER_USER_ID,
            }
        );

        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(2);
        expect(recordShipmentEventSpy.mock.calls.map(([, p]) => p.event_type)).toEqual([
            'picked_up',
            'out_for_delivery',
        ]);
    });

    it('does NOT lazy-end any row even on the live-run + fanout success path (Start Run still owns end transitions)', async () => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildShipment())
            .mockResolvedValueOnce(buildPostPickupShipment());
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            {},
            {
                account: buildAccount(),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
                activeMembership: { role: 'driver' },
                initiated_by_user_id: DRIVER_USER_ID,
            }
        );
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });

    it.each([
        [
            'typed partner-hop pre-handoff shape',
            { route_chain: { hops: [{ index: 0, type: 'partner', partner_id: '507f1f77bcf86cd799439701', status: 'pending' }] } },
        ],
        [
            'collection_location_id (planned own-location dropoff)',
            { collection_location_id: '507f1f77bcf86cd799439901' },
        ],
        [
            'pending downstream account hop (route still owns the step)',
            { route_chain: { hops: [{ index: 0, type: 'account', account_id: OTHER_ACCOUNT, status: 'pending' }] } },
        ],
        [
            'pending typed location hop (transfer_to_location still owns the step)',
            { route_chain: { hops: [{ index: 0, type: 'location', account_id: ACTIVE_ACCOUNT, location_id: '507f1f77bcf86cd799439abc', status: 'pending' }] } },
        ],
        [
            'delivery_type: collection_location (collection shape, not to-address)',
            { delivery_type: 'collection_location' },
        ],
    ])('driver pickup with live run does NOT fan out for ineligible shape: %s', async (_label, overrides) => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildShipment(overrides))
            .mockResolvedValueOnce(buildPostPickupShipment(overrides));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            {},
            {
                account: buildAccount(),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
                activeMembership: { role: 'driver' },
                initiated_by_user_id: DRIVER_USER_ID,
            }
        );

        // Only picked_up — start-run eligibility predicate rejected the fanout.
        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(1);
        expect(recordShipmentEventSpy.mock.calls[0][1].event_type).toBe('picked_up');
    });

    it('admin pickup does NOT trigger driver active-run fanout even if the named driver has a live run', async () => {
        // Admin path returns before the post-pickup reload, so a
        // single findById response is the right fixture (sticky to
        // avoid leaking unconsumed queue entries into adjacent tests).
        shipmentsRepository.findById.mockResolvedValue(buildShipment());
        userRolesRepository.findUserRole.mockResolvedValue(driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT));
        // Even with a live run wired up for the named driver, admin
        // pickup never enters the driver-actor fanout branch.
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            {
                account: buildAccount(),
                user: { user_id: ADMIN_USER_ID },
                userRoles: [],
                activeMembership: { role: 'admin' },
                initiated_by_user_id: ADMIN_USER_ID,
            }
        );

        // Only picked_up; admin/ops orchestration semantics are unchanged.
        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(1);
        expect(recordShipmentEventSpy.mock.calls[0][1].event_type).toBe('picked_up');
        // Run repo is not consulted at all for admin/ops.
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
    });

    it('logistics-account driver with live run triggers the same picked_up + out_for_delivery sequence', async () => {
        // Same fixture shape as the customer-driver case above; the
        // active account is a logistics account. The active-run lookup
        // is keyed on `(account._id, driver_user_id)` and never
        // branches on account type, so the fanout fires identically.
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildShipment())
            .mockResolvedValueOnce(buildPostPickupShipment());
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performPickupAction(
            SHIPMENT_ID,
            {},
            {
                account: buildAccount(ACTIVE_ACCOUNT, 'logistics'),
                user: { user_id: DRIVER_USER_ID },
                userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
                activeMembership: { role: 'driver' },
                initiated_by_user_id: DRIVER_USER_ID,
            }
        );

        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(2);
        expect(recordShipmentEventSpy.mock.calls.map(([, p]) => p.event_type)).toEqual([
            'picked_up',
            'out_for_delivery',
        ]);
        // Active-run lookup carried the active account id verbatim.
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).toHaveBeenCalledWith({
            account_id: ACTIVE_ACCOUNT,
            driver_user_id: DRIVER_USER_ID,
        });
    });

    it('reload after picked_up sees a missing shipment defensively (skips fanout, no throw)', async () => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildShipment())  // pre-pickup
            .mockResolvedValueOnce(null);             // post-pickup reload (defensive)
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await expect(
            shipmentsService.performPickupAction(
                SHIPMENT_ID,
                {},
                {
                    account: buildAccount(),
                    user: { user_id: DRIVER_USER_ID },
                    userRoles: [driverRole(DRIVER_USER_ID, ACTIVE_ACCOUNT)],
                    activeMembership: { role: 'driver' },
                    initiated_by_user_id: DRIVER_USER_ID,
                }
            )
        ).resolves.toBeDefined();

        expect(recordShipmentEventSpy).toHaveBeenCalledTimes(1);
        // Fanout branch must short-circuit on a missing reload before
        // ever consulting the delivery-runs repo.
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
    });
});
