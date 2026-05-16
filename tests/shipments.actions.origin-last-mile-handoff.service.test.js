// Slice 5 of the Delivery Run lifecycle correction —
//   `origin_last_mile_handoff` service-level eligibility, scanner
//   resolver mutual-exclusion, and orchestrator tests.
//
// What this slice does:
//   - lets a driver of `shipment.origin_account_id` reclaim final-mile
//     custody from a non-origin current controller via scanner;
//   - records the existing `transferred` event;
//   - status is preserved (`in_transit` → `in_transit`,
//     `out_for_delivery` → `out_for_delivery`) by projection's
//     PRESERVE_ON_TRANSFERRED set;
//   - `current_holder.user_id` advances to the authenticated origin
//     driver;
//   - `current_account_id` snaps back to `origin_account_id` via an
//     atomic `afterProjectionWrite` hook (projection alone leaves
//     `current_account_id` unchanged for driver `to_holder`s);
//   - the route_chain mutation is limited to the audit-approved safe
//     v1 shape: previous controller's active+received_at hop is
//     `completed`, preserving `received_at` for audit;
//   - admin/operations cannot call this action;
//   - takeover (Slice 4) and origin reclaim (Slice 5) are mutually
//     exclusive on `current_account_id` (Slice 4 requires
//     active=current; Slice 5 requires active=origin AND origin ≠
//     current).

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
    updateShipmentCurrentAccountId: jest.fn(),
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
// Slice 5 must NOT consult `deliveryRunsRepository`. Mocks throw on
// any call so accidental coupling is caught immediately.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(() => {
        throw new Error('origin_handoff_must_not_consult_delivery_runs');
    }),
    endRunIfNotEnded: jest.fn(() => {
        throw new Error('origin_handoff_must_not_consult_delivery_runs');
    }),
    createRun: jest.fn(() => {
        throw new Error('origin_handoff_must_not_consult_delivery_runs');
    }),
    isDuplicateKeyError: () => false,
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ORIGIN_ACCOUNT = '507f1f77bcf86cd799439500';
const CARRIER_ACCOUNT = '507f1f77bcf86cd799439501';
const FOREIGN_ACCOUNT = '507f1f77bcf86cd799439999';
const ORIGIN_DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const CARRIER_DRIVER_USER_ID = '507f1f77bcf86cd799439056';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const LOCATION_ID = '507f1f77bcf86cd799439901';

function originDriverContext(overrides = {}) {
    const accountId = overrides.accountId || ORIGIN_ACCOUNT;
    const userId = overrides.userId || ORIGIN_DRIVER_USER_ID;
    const driverRoleAccountId = overrides.driverRoleAccountId || accountId;
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: userId },
        userRoles: [
            {
                user_id: userId,
                account_id: driverRoleAccountId,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            },
        ],
        activeMembership: { role: 'driver' },
    };
}

function adminContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: '507f1f77bcf86cd799439011' },
        userRoles: [],
        activeMembership: { role: 'admin' },
    };
}

function operationsContext(accountId) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: '507f1f77bcf86cd799439011' },
        userRoles: [],
        activeMembership: { role: 'operations' },
    };
}

// Cross-account in_transit shape: origin = ORIGIN_ACCOUNT, current
// controller = CARRIER_ACCOUNT (the linked carrier or partner-handoff
// controller). Holder defaults to a partner; tests override per case.
function buildCrossAccountInTransitShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        tracking_id: '987654321050',
        delivery_type: 'to_address',
        current_status: 'in_transit',
        origin_account_id: ORIGIN_ACCOUNT,
        current_account_id: CARRIER_ACCOUNT,
        current_holder: {
            holder_type: 'partner',
            partner_id: PARTNER_ID,
            acquired_at: new Date('2026-05-08T10:00:00Z'),
        },
        route_chain: { hops: [] },
        partner_id: PARTNER_ID,
        ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    shipmentsRepository.updateShipmentCurrentAccountId.mockResolvedValue(null);
    shipmentsRepository.updateShipmentRouteChain.mockResolvedValue(null);
});

afterEach(() => {
    jest.restoreAllMocks();
});

// =====================================================================
// Detail-view next_action does NOT expose origin_last_mile_handoff
// =====================================================================
describe('resolveShipmentNextAction — origin_last_mile_handoff is NOT a broad next_action', () => {
    it('origin admin viewing detail does NOT see origin_last_mile_handoff', () => {
        const shipment = buildCrossAccountInTransitShipment();
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ORIGIN_ACCOUNT),
        });
        expect(action?.key).not.toBe('origin_last_mile_handoff');
    });

    it('origin driver viewing detail does NOT see origin_last_mile_handoff (scanner-only)', () => {
        const shipment = buildCrossAccountInTransitShipment();
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...originDriverContext(),
        });
        expect(action?.key).not.toBe('origin_last_mile_handoff');
    });
});

// =====================================================================
// Orchestrator — performOriginLastMileHandoffAction
// =====================================================================
describe('performOriginLastMileHandoffAction', () => {
    function setup(shipmentOverrides = {}, recordImpl) {
        const shipment = buildCrossAccountInTransitShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(recordImpl || (async (_id, payload, opts = {}) => {
                // Run the afterProjectionWrite hook with a mocked
                // session so the orchestrator's atomic writes are
                // exercised end-to-end.
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: { id: 'mock-session' }, shipment });
                }
                return {
                    event: { _id: 'evt_olmh', event_type: 'transferred', confirmation_state: 'confirmed' },
                    projection: {
                        // PRESERVE_ON_TRANSFERRED keeps the prior
                        // status (in_transit / out_for_delivery).
                        current_status: shipment.current_status,
                        current_holder: payload.to_holder,
                        // Projection alone does NOT move the account
                        // for a driver to_holder; the snap is done by
                        // afterProjectionWrite + the repository
                        // helper. The mocked projection returns the
                        // origin (since the hook just ran).
                        current_account_id: String(shipment.origin_account_id),
                        last_event_at: new Date(),
                    },
                };
            }));
        return { shipment, recordSpy };
    }

    it('origin driver reclaiming a partner-held in_transit shipment records transferred + status preserved + holder = origin driver', async () => {
        const { recordSpy } = setup();
        const result = await shipmentsService.performOriginLastMileHandoffAction(
            SHIPMENT_ID,
            {},
            originDriverContext()
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({
            holder_type: 'driver',
            user_id: ORIGIN_DRIVER_USER_ID,
        });
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'partner',
            partner_id: PARTNER_ID,
        }));
        expect(result.projection.current_status).toBe('in_transit');
        expect(result.projection.current_holder).toEqual(payload.to_holder);
    });

    it('snaps current_account_id back to origin_account_id via afterProjectionWrite', async () => {
        setup();
        await shipmentsService.performOriginLastMileHandoffAction(
            SHIPMENT_ID,
            {},
            originDriverContext()
        );
        expect(shipmentsRepository.updateShipmentCurrentAccountId).toHaveBeenCalledTimes(1);
        const [shipmentArg, accountArg, optsArg] = shipmentsRepository.updateShipmentCurrentAccountId.mock.calls[0];
        expect(shipmentArg).toBe(SHIPMENT_ID);
        expect(accountArg).toBe(ORIGIN_ACCOUNT);
        // The session must be the one passed by recordShipmentEvent
        // — proving the snap is atomic with the event append.
        expect(optsArg).toEqual({ session: { id: 'mock-session' } });
    });

    it('does NOT mutate route_chain when hops are empty', async () => {
        setup({ route_chain: { hops: [] } });
        await shipmentsService.performOriginLastMileHandoffAction(
            SHIPMENT_ID,
            {},
            originDriverContext()
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });

    it('does NOT mutate route_chain when hops are completed/cancelled-only', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: FOREIGN_ACCOUNT, status: 'cancelled', received_at: null },
                ],
            },
        });
        await shipmentsService.performOriginLastMileHandoffAction(
            SHIPMENT_ID,
            {},
            originDriverContext()
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
    });

    it('completes the previous controller`s active+received_at hop via applyOriginReclaimRouteChain', async () => {
        const stamp = new Date('2026-05-08T01:00:00Z');
        setup({
            current_holder: {
                holder_type: 'driver',
                user_id: CARRIER_DRIVER_USER_ID,
                acquired_at: new Date('2026-05-08T02:00:00Z'),
            },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'active', received_at: stamp },
                ],
            },
        });
        await shipmentsService.performOriginLastMileHandoffAction(
            SHIPMENT_ID,
            {},
            originDriverContext()
        );
        expect(shipmentsRepository.updateShipmentRouteChain).toHaveBeenCalledTimes(1);
        const [, hopsArg] = shipmentsRepository.updateShipmentRouteChain.mock.calls[0];
        expect(hopsArg).toEqual([
            expect.objectContaining({
                index: 0,
                type: 'account', account_id: CARRIER_ACCOUNT,
                status: 'completed',
                received_at: stamp, // preserved for audit
            }),
        ]);
    });

    it('preserves out_for_delivery status across origin reclaim', async () => {
        const { recordSpy } = setup({
            current_status: 'out_for_delivery',
            current_holder: {
                holder_type: 'driver',
                user_id: CARRIER_DRIVER_USER_ID,
                acquired_at: new Date(),
            },
        });
        const result = await shipmentsService.performOriginLastMileHandoffAction(
            SHIPMENT_ID,
            {},
            originDriverContext()
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(result.projection.current_status).toBe('out_for_delivery');
    });

    it('rejects when active account is NOT the shipment origin', async () => {
        setup();
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext({ accountId: CARRIER_ACCOUNT })
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_not_eligible');
    });

    it('rejects when current_account_id is already origin (Slice 4 takeover territory)', async () => {
        setup({ current_account_id: ORIGIN_ACCOUNT });
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_not_eligible');
    });

    it('rejects no-op shape — origin driver is already the current holder', async () => {
        setup({
            current_holder: {
                holder_type: 'driver',
                user_id: ORIGIN_DRIVER_USER_ID,
                acquired_at: new Date(),
            },
        });
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_not_eligible');
    });

    it('rejects collection-location delivery_type', async () => {
        setup({ delivery_type: 'collection_location' });
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_not_eligible');
    });

    it('rejects terminal status (delivered)', async () => {
        setup({
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_not_eligible');
    });

    it('rejects pending downstream account hop (Slice 5 v1 deferral)', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'active', received_at: new Date() },
                    { index: 1, type: 'account', account_id: FOREIGN_ACCOUNT, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_not_eligible');
    });

    it('rejects active+received_at-null hop on the previous controller (Slice 5 v1 deferral)', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'active', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_not_eligible');
    });

    it('does NOT mutate route_chain or call updateShipmentCurrentAccountId for rejected shapes', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'active', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow();
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        expect(shipmentsRepository.updateShipmentCurrentAccountId).not.toHaveBeenCalled();
    });

    it('rejects admin role at the orchestrator role check', async () => {
        setup();
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                adminContext(ORIGIN_ACCOUNT)
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_role_invalid');
    });

    it('rejects operations role at the orchestrator role check', async () => {
        setup();
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                operationsContext(ORIGIN_ACCOUNT)
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_role_invalid');
    });

    it('rejects driver who has no active driver role on origin_account_id', async () => {
        setup();
        // Active membership account is origin, but the userRoles
        // entry is rooted on a different account (FOREIGN_ACCOUNT).
        const ctx = {
            account: { _id: ORIGIN_ACCOUNT, account_type: 'logistics' },
            user: { user_id: ORIGIN_DRIVER_USER_ID },
            userRoles: [
                {
                    user_id: ORIGIN_DRIVER_USER_ID,
                    account_id: FOREIGN_ACCOUNT,
                    role: 'driver',
                    is_active: true,
                    is_deleted: false,
                },
            ],
            activeMembership: { role: 'driver' },
        };
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(SHIPMENT_ID, {}, ctx)
        ).rejects.toThrow('shipment_origin_last_mile_handoff_not_eligible');
    });

    it('rejects a hostile body field', async () => {
        setup();
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                { driver_user_id: ORIGIN_DRIVER_USER_ID },
                originDriverContext()
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow('shipment_not_found');
    });

    it('rejects when active account has no shipment standing', async () => {
        // Standing fails when the active account is not origin AND
        // not current AND not in route_chain. Configure a foreign
        // active account.
        setup();
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext({ accountId: FOREIGN_ACCOUNT })
            )
        ).rejects.toThrow(/shipment_event_no_standing|shipment_origin_last_mile_handoff_not_eligible/);
    });

    it('reclaims account-held cross-account in_transit shipment with empty route_chain', async () => {
        const { recordSpy } = setup({
            current_holder: {
                holder_type: 'account',
                account_id: CARRIER_ACCOUNT,
                acquired_at: new Date(),
            },
            route_chain: { hops: [] },
            partner_id: null,
        });
        await shipmentsService.performOriginLastMileHandoffAction(
            SHIPMENT_ID,
            {},
            originDriverContext()
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'account',
            account_id: CARRIER_ACCOUNT,
        }));
    });

    it('reclaims a different driver`s out_for_delivery shipment cross-account', async () => {
        const { recordSpy } = setup({
            current_status: 'out_for_delivery',
            current_holder: {
                holder_type: 'driver',
                user_id: CARRIER_DRIVER_USER_ID,
                acquired_at: new Date(),
            },
            partner_id: null,
        });
        const result = await shipmentsService.performOriginLastMileHandoffAction(
            SHIPMENT_ID,
            {},
            originDriverContext()
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(result.projection.current_status).toBe('out_for_delivery');
    });

    // Slice 5 fix — Finding 1: response projection must reflect the
    // post-hook origin snap, not the pre-hook previous controller.
    // recordShipmentEvent's projection is the value
    // applyAccountResponsibility produced — for a driver to_holder
    // that's the previous controller. The orchestrator must patch the
    // returned projection so the API response matches the persisted
    // post-afterProjectionWrite truth.
    it('returns current_account_id = origin in the action result even when recordShipmentEvent`s projection still carries the previous controller (post-hook truth wins)', async () => {
        const shipment = buildCrossAccountInTransitShipment();
        shipmentsRepository.findById.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(async (_id, payload, opts = {}) => {
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: { id: 'mock-session' }, shipment });
                }
                // Production projection rule: applyAccountResponsibility
                // is a no-op for driver to_holders, so the in-memory
                // projection still has the previous controller's
                // account_id at this point. The afterProjectionWrite
                // hook has already snapped persistence to origin.
                return {
                    event: { _id: 'evt_olmh', event_type: 'transferred', confirmation_state: 'confirmed' },
                    projection: {
                        current_status: shipment.current_status,
                        current_holder: payload.to_holder,
                        current_account_id: String(shipment.current_account_id), // PREVIOUS CONTROLLER, intentionally stale
                        last_event_at: new Date(),
                    },
                };
            });
        const result = await shipmentsService.performOriginLastMileHandoffAction(
            SHIPMENT_ID,
            {},
            originDriverContext()
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        // The orchestrator must patch the returned projection so the
        // API response reflects the origin snap that the
        // afterProjectionWrite hook persisted.
        expect(result.projection.current_account_id).toBe(ORIGIN_ACCOUNT);
        expect(result.projection.current_account_id).not.toBe(String(shipment.current_account_id));
    });

    // Slice 5 fix — Finding 2: predicate must fail closed on ANY
    // active+received_at-null hop, not only on the current
    // controller's hop. A malformed route_chain whose
    // active-unresolved hop belongs to a third account must defer to
    // the cleanup-design slice.
    it('rejects when route_chain has an active+received_at-null hop on an account that is NOT the current controller (malformed shape, fail closed)', async () => {
        const FOREIGN_HOP = '507f1f77bcf86cd799439987';
        setup({
            // Current controller is CARRIER_ACCOUNT; the malformed
            // active-unresolved hop is on FOREIGN_HOP. The previous
            // controller's hop itself is completed. Slice 5 v1 must
            // still reject — supersede design is deferred.
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: FOREIGN_HOP, status: 'active', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow('shipment_origin_last_mile_handoff_not_eligible');
    });

    it('does NOT call updateShipmentRouteChain or updateShipmentCurrentAccountId when the malformed active+null hop blocks eligibility', async () => {
        const FOREIGN_HOP = '507f1f77bcf86cd799439987';
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: CARRIER_ACCOUNT, status: 'completed', received_at: new Date('2026-05-04') },
                    { index: 1, type: 'account', account_id: FOREIGN_HOP, status: 'active', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performOriginLastMileHandoffAction(
                SHIPMENT_ID,
                {},
                originDriverContext()
            )
        ).rejects.toThrow();
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        expect(shipmentsRepository.updateShipmentCurrentAccountId).not.toHaveBeenCalled();
    });
});
