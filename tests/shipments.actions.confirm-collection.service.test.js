// Slice 2 own-network terminal action — confirm_collection service-level
// eligibility, resolver labels, and orchestrator tests.
//
// See docs/architecture/own-network-terminal-actions-plan.md and the
// Slice 2 prompt at docs/architecture/slice-2-own-network-collection-prompt.md.
// This action is the normal in-network terminal step for a logistics
// account closing its own collection_location shipment after the parcel
// reaches `ready_for_collection` — it is NOT an alias / wrapper / reuse of
// confirm_delivery / report_delivered / report_handover, and the
// operator-only POST /shipments/:id/events surface is not widened.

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
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const locationsRepository = require('../src/modules/locations/locations.repository');

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_OTHER = '507f1f77bcf86cd799439999';
const ORIGIN_ACCOUNT = '507f1f77bcf86cd799439400';
const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439040';
const ADMIN_USER_ID = '507f1f77bcf86cd799439011';
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';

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

function driverContext(accountId, userId = DRIVER_USER_ID) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: userId },
        userRoles: [
            {
                user_id: userId,
                account_id: accountId,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            },
        ],
        activeMembership: { role: 'driver' },
    };
}

// Collection_location own-network shipment in ready_for_collection. By the time
// projection reaches this state, A is the controller and the (only) hop
// has already been activated — see the projection's collection_location
// auto-transition rule. The current_holder for the V1 happy path is
// the account holder.
function buildOwnNetworkReadyForPickupShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        current_status: 'ready_for_collection',
        delivery_type: 'collection_location',
        origin_account_id: ORIGIN_ACCOUNT,
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'account', account_id: ACCOUNT_A, acquired_at: new Date('2026-05-05T01:00:00Z') },
        route_chain: {
            hops: [
                { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-05T01:00:00Z') },
            ],
        },
        partner_id: null,
        collection_location_id: COLLECTION_LOCATION_ID,
        ...overrides,
    };
}

function buildOwnedActiveLocation() {
    return { _id: COLLECTION_LOCATION_ID, account_id: ACCOUNT_A, is_active: true };
}

beforeEach(() => {
    jest.clearAllMocks();
});

// =====================================================================
// Resolver — labels and eligibility shapes
// =====================================================================
describe('resolveShipmentNextAction — confirm_collection cascade', () => {
    it('A admin sees Confirm Collection for own-network collection_location ready_for_collection', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toEqual({
            key: 'confirm_collection',
            label: mapReadableMessage(messageKeys.shipmentAction.confirmCollection),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/confirm-collection`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('A operations sees Confirm Collection under the same eligibility', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment(),
            ...operationsContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('confirm_collection');
    });

    it('driver receives null for confirm_collection in Slice 2 (driver collection confirmation deferred)', () => {
        // Slice 2 has no Path A / Path B receive eligibility for the
        // ready_for_collection state on this shape, so the cascade falls
        // through to confirm_collection — but the driver branch returns
        // null. End-state: null next_action.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment(),
            ...driverContext(ACCOUNT_A),
        });
        expect(action).toBeNull();
    });

    it('does not surface confirm_collection before ready_for_collection — created status', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment({
                current_status: 'created',
                current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
                route_chain: { hops: [{ index: 0, type: 'account', account_id: ACCOUNT_A, status: 'pending', received_at: null }] },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_collection');
    });

    it('does not surface confirm_collection from in_transit (handover/dispatch own that step)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment({
                current_status: 'in_transit',
                current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                route_chain: { hops: [] },
                collection_location_id: null,
                delivery_type: 'to_address',
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_collection');
    });

    it('does not surface confirm_collection for delivery_type=to_address (dispatch + confirm_delivery own that branch)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment({
                delivery_type: 'to_address',
                collection_location_id: null,
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_collection');
    });

    it('does not surface confirm_collection for to_address out_for_delivery (admin/ops surface is the Slice 3 Report Delivered path)', () => {
        // Pre-Slice-3, admin/ops on this shape saw `confirm_delivery`
        // (rank 9). Slice 3 of the Delivery Run lifecycle correction
        // adds a current-controller `report_delivered` path covering
        // exactly this shape; cascade ranks it (4) above
        // `confirm_delivery` (9). The original test intent
        // (`confirm_collection` is NEVER eligible for `to_address`)
        // is preserved below.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment({
                delivery_type: 'to_address',
                current_status: 'out_for_delivery',
                current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                route_chain: { hops: [] },
                collection_location_id: null,
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_collection');
        expect(action?.key).toBe('report_delivered');
    });

    it('does not surface confirm_delivery for collection_location ready_for_collection (branch-separation regression)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_delivery');
    });

    it('does not surface confirm_collection once the shipment is already delivered', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment({
                current_status: 'delivered',
                current_holder: { holder_type: 'recipient', acquired_at: new Date() },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toBeNull();
    });

    it('unrelated account has no standing → cascade returns null', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment(),
            ...adminContext(ACCOUNT_OTHER),
        });
        expect(action).toBeNull();
    });

    // Defense-in-depth: even when status / delivery_type / current-control
    // all line up, a pending downstream route_chain hop must block
    // confirm_collection. This shape is structurally not expected once
    // projection has advanced status to ready_for_collection, but the
    // explicit predicate clause is the structural guard.
    it('does not surface confirm_collection when a pending downstream route_chain hop still exists (defense-in-depth)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkReadyForPickupShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'completed', received_at: new Date('2026-05-05T00:00:00Z') },
                        { index: 1, type: 'account', account_id: ACCOUNT_OTHER, status: 'pending', received_at: null },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_collection');
    });
});

// SHA-10 Slice 2 — confirm_collection stays for real location/account
// collection only. An off-platform partner collection target
// (`collection_partner_id`) reaches `ready_for_collection` but must NOT
// become confirm_collection-eligible — it is closed by the controlling
// account's Report Collection flow (report_delivered Path B).
describe('confirm_collection excludes off-platform partner collection targets', () => {
    const COLLECTION_PARTNER = '507f1f77bcf86cd799439777';

    function buildPartnerCollectionReady(overrides = {}) {
        return buildOwnNetworkReadyForPickupShipment({
            collection_location_id: null,
            collection_partner_id: COLLECTION_PARTNER,
            current_holder: { holder_type: 'partner', partner_id: COLLECTION_PARTNER, acquired_at: new Date('2026-05-05T01:00:00Z') },
            route_chain: {
                hops: [{ index: 0, type: 'partner', partner_id: COLLECTION_PARTNER, status: 'active' }],
            },
            ...overrides,
        });
    }

    it('does NOT surface confirm_collection for a collection_partner shipment at ready_for_collection', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildPartnerCollectionReady(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('confirm_collection');
    });

    it('orchestrator rejects confirm_collection for a collection_partner shipment (fail-closed)', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildPartnerCollectionReady());
        await expect(shipmentsService.performConfirmCollectionAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A),
        )).rejects.toThrow('shipment_confirm_collection_not_eligible');
    });
});

// =====================================================================
// Orchestrator — performConfirmCollectionAction
// =====================================================================
describe('performConfirmCollectionAction', () => {
    function setup(shipmentOverrides = {}, recordImpl) {
        const shipment = buildOwnNetworkReadyForPickupShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        // Default location lookup: the shipment's collection location is
        // owned + active. Tests that flex location ownership override
        // this mock locally.
        locationsRepository.findById.mockResolvedValue(buildOwnedActiveLocation());
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(recordImpl || (async (_id, payload, opts = {}) => {
                // confirm_collection does NOT pass an afterProjectionWrite
                // hook — route_chain is intentionally untouched.
                expect(opts.afterProjectionWrite).toBeUndefined();
                return {
                    event: { _id: 'evt_cc', event_type: 'delivered', confirmation_state: 'reported' },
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

    it('admin records a delivered event with to_holder=recipient and from_holder built from current account holder', async () => {
        const { recordSpy } = setup();

        await shipmentsService.performConfirmCollectionAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('delivered');
        expect(payload.to_holder).toEqual({ holder_type: 'recipient' });
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'account',
            account_id: ACCOUNT_A,
        }));
    });

    it('operations records the same delivered event shape', async () => {
        const { recordSpy } = setup();

        await shipmentsService.performConfirmCollectionAction(
            SHIPMENT_ID,
            {},
            operationsContext(ACCOUNT_A)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('delivered');
        expect(payload.to_holder).toEqual({ holder_type: 'recipient' });
    });

    it('produces reported confirmation_state — recipient is not a Phase 2A confirmable side', async () => {
        const { recordSpy } = setup({}, async (_id, _payload, opts = {}) => {
            expect(opts.afterProjectionWrite).toBeUndefined();
            return {
                event: { _id: 'evt_cc', event_type: 'delivered', confirmation_state: 'reported' },
                projection: {
                    current_status: 'delivered',
                    current_holder: { holder_type: 'recipient', acquired_at: new Date() },
                    current_account_id: ACCOUNT_A,
                    last_event_at: new Date(),
                },
            };
        });
        const result = await shipmentsService.performConfirmCollectionAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.event.confirmation_state).toBe('reported');
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('projection advances to current_status=delivered', async () => {
        setup();
        const result = await shipmentsService.performConfirmCollectionAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.projection.current_status).toBe('delivered');
    });

    it('projection preserves own-network current_account_id (recipient holder is non-account, no responsibility transfer)', async () => {
        const { shipment } = setup();
        const result = await shipmentsService.performConfirmCollectionAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
    });

    it('does NOT mutate route_chain (no updateShipmentRouteChain call, no afterProjectionWrite hook)', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performConfirmCollectionAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects when active account is unrelated (no standing)', async () => {
        setup();
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_OTHER)
            )
        ).rejects.toThrow('shipment_event_no_standing');
    });

    it('rejects when an account has standing but is NOT the current controller', async () => {
        setup({
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_OTHER, status: 'completed', received_at: new Date('2026-05-05') }],
            },
        });
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_OTHER)
            )
        ).rejects.toThrow('shipment_confirm_collection_not_eligible');
    });

    it('rejects an unsupported role (sender/operator/customer-style)', async () => {
        setup();
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                {
                    account: { _id: ACCOUNT_A, account_type: 'logistics' },
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'sender' },
                }
            )
        ).rejects.toThrow('shipment_confirm_collection_role_invalid');
    });

    it('rejects driver role (Slice 2 does not implement driver collection confirmation)', async () => {
        setup();
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_confirm_collection_role_invalid');
    });

    it('rejects a hostile body field at the orchestrator (defense in depth)', async () => {
        setup();
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('rejects a body that smuggles location_id', async () => {
        setup();
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                { location_id: COLLECTION_LOCATION_ID },
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_action_field_not_allowed');
    });

    it('rejects when delivery_type is not collection_location', async () => {
        setup({
            delivery_type: 'to_address',
            collection_location_id: null,
        });
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_confirm_collection_not_eligible');
    });

    it('rejects when status is not ready_for_collection', async () => {
        setup({
            current_status: 'in_transit',
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
        });
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_confirm_collection_not_eligible');
    });

    it('rejects when shipment is already delivered (idempotency — no double-collection)', async () => {
        setup({
            current_status: 'delivered',
            current_holder: { holder_type: 'recipient', acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_confirm_collection_not_eligible');
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_not_found');
    });

    it('rejects when current_holder is missing (action-specific error key — does not leak transfer/report/confirm-delivery keys)', async () => {
        setup({ current_holder: null });
        let captured;
        try {
            await shipmentsService.performConfirmCollectionAction(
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
        expect(captured.message).not.toBe('shipment_confirm_delivery_not_eligible');
        expect(captured.message).toBe('shipment_confirm_collection_not_eligible');
    });

    // Defense-in-depth: even when the predicate passes, the orchestrator
    // re-validates collection_location_id ownership server-side. Mirrors the
    // create-time validateCreateCollectionLocation pattern.
    describe('location ownership defense-in-depth', () => {
        it('rejects when collection_location_id resolves to a missing location', async () => {
            setup();
            locationsRepository.findById.mockResolvedValueOnce(null);
            await expect(
                shipmentsService.performConfirmCollectionAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_confirm_collection_location_invalid');
        });

        it('rejects when collection_location is inactive', async () => {
            setup();
            locationsRepository.findById.mockResolvedValueOnce({
                _id: COLLECTION_LOCATION_ID,
                account_id: ACCOUNT_A,
                is_active: false,
            });
            await expect(
                shipmentsService.performConfirmCollectionAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_confirm_collection_location_invalid');
        });

        it('rejects when collection_location belongs to a different account', async () => {
            setup();
            locationsRepository.findById.mockResolvedValueOnce({
                _id: COLLECTION_LOCATION_ID,
                account_id: ACCOUNT_OTHER,
                is_active: true,
            });
            await expect(
                shipmentsService.performConfirmCollectionAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_confirm_collection_location_invalid');
        });

        it('skips the collection_location_id check when the shipment carries no collection_location_id', async () => {
            const { recordSpy } = setup({ collection_location_id: null });
            await shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            );
            expect(locationsRepository.findById).not.toHaveBeenCalled();
            expect(recordSpy).toHaveBeenCalledTimes(1);
        });

        it('rejects when current_holder is a location holder owned by a different account', async () => {
            const HOLDER_LOCATION_ID = '507f1f77bcf86cd799439041';
            setup({
                collection_location_id: null,
                current_holder: { holder_type: 'location', location_id: HOLDER_LOCATION_ID, acquired_at: new Date() },
            });
            locationsRepository.findById.mockResolvedValueOnce({
                _id: HOLDER_LOCATION_ID,
                account_id: ACCOUNT_OTHER,
                is_active: true,
            });
            await expect(
                shipmentsService.performConfirmCollectionAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_confirm_collection_location_invalid');
        });

        it('accepts when current_holder is a location holder owned by the active account', async () => {
            const HOLDER_LOCATION_ID = '507f1f77bcf86cd799439041';
            const { recordSpy } = setup({
                collection_location_id: null,
                current_holder: { holder_type: 'location', location_id: HOLDER_LOCATION_ID, acquired_at: new Date() },
            });
            locationsRepository.findById.mockResolvedValueOnce({
                _id: HOLDER_LOCATION_ID,
                account_id: ACCOUNT_A,
                is_active: true,
            });
            await shipmentsService.performConfirmCollectionAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            );
            expect(recordSpy).toHaveBeenCalledTimes(1);
        });
    });
});
