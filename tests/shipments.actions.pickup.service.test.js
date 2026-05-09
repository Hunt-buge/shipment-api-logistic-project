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
jest.mock('../src/modules/shipments/shipment_events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');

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
        current_status: 'created',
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
            label: 'Record Pickup',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/pickup`,
            method: 'POST',
            requires: [
                { key: 'driver_user_id', type: 'driver_select', label: 'Picked up by', required: true },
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
        expect(result?.label).toBe('Record Pickup');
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
            label: 'Confirm Pickup',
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
                        { index: 0, account_id: ACTIVE_ACCOUNT, status: 'pending' },
                        { index: 1, account_id: THIRD_ACCOUNT, status: 'pending' },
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
            label: 'Confirm Pickup',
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
                        { index: 0, account_id: THIRD_ACCOUNT, status: 'pending' },
                        { index: 1, account_id: ACTIVE_ACCOUNT, status: 'pending' },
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
                    hops: [{ index: 0, account_id: ACTIVE_ACCOUNT, status: 'completed' }],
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
                    hops: [{ index: 0, account_id: ACTIVE_ACCOUNT, status: 'cancelled' }],
                },
            }),
            account: buildAccount(),
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });

        expect(result).toBeNull();
    });

    it('returns null for terminal / non-in-transit states (pickup is created-only; dispatch_to_driver legitimately fills the in_transit slot and is asserted in its own suite)', () => {
        // `in_transit` is intentionally excluded — V1 dispatch_to_driver
        // fills that slot for the current controlling admin/operations
        // when the shipment is held by a non-partner holder. Coverage
        // for that branch lives in
        // tests/shipments.actions.dispatch-to-driver.service.test.js.
        for (const status of ['out_for_delivery', 'delivered', 'returned', 'cancelled']) {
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
