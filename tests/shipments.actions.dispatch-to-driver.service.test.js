// Custody-handoff dispatch — service-level eligibility, resolver labels,
// and orchestrator tests for dispatch_to_driver.
//
// Slice 1 semantics: admin/operations dispatch a selected active driver,
// or a driver picks up custody for themselves. Either way the recorded
// event is `transferred` (not `out_for_delivery`), `current_status`
// stays `in_transit`, the new `current_holder` is the driver, and
// `current_account_id` / `route_chain` are not mutated. Drivers see a
// pickup-for-route descriptor (`Pick Up For Delivery` /
// `Pick Up For Dropoff`); the legacy `Start Delivery` label is gone.
// Re-dispatch is blocked when the shipment is already driver-held
// (driver-to-driver custody movement is not within this action's
// scope — that is `take_over_delivery`).
//
// This file covers ONLY the dispatch_to_driver surface. Pickup, account-
// custody actions, transfer_to_partner, and report_* live in their own
// suites. Cascade-protection assertions in this file pin the shapes
// that must NOT collide with dispatch (pending account hop, partner
// handoff, post-partner-handoff partner holder).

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

// The driver self-pickup branch reads `deliveryRunsRepository` after
// recording `transferred` to decide whether to fan out `out_for_delivery`
// (active-run dispatch fanout). Default mock returns `null` (no live
// run) so existing dispatch tests preserve their `in_transit` behavior.
jest.mock('../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    endRunIfNotEnded: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/events/shipments.events.repository');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');
const deliveryRunsRepository = require('../src/modules/delivery_runs/delivery_runs.repository');

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');
// Suppress unused-import warning for the events repo mock; some tests
// don't reference it directly, but the auto-mock pulls it in for hooks.
void shipmentEventsRepository;

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_B = '507f1f77bcf86cd799439501';
const ACCOUNT_C = '507f1f77bcf86cd799439502';
const PARTNER_ID = '507f1f77bcf86cd799439701';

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
    // hasActiveDriverRoleInAccount inspects userRoles. Synthesize a
    // membership entry that grants the driver role on the controlling
    // account so the resolver/orchestrator's driver-membership check
    // passes. Defaults to the same account for convenience.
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
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

// =====================================================================
// Resolver — labels and eligibility shapes
// =====================================================================
describe('resolveShipmentNextAction — dispatch_to_driver cascade', () => {
    it('B admin in in_transit own-network shape sees dispatch_to_driver when shipment has no predetermined collection_location_id', () => {
        // transfer_to_location only surfaces when the shipment carries a
        // predetermined target location (`collection_location_id`). Without
        // one, the cascade falls through to last-mile dispatch.
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('customer origin admin sees dispatch_to_driver for a private-fleet customer shipment whose driver has not yet picked up (account-held in_transit)', () => {
        // Slice 6: customer create derives current_account_id to the
        // customer origin. Private-fleet customer shipments have no
        // route_chain hops and no partner_id. The dispatch cascade must
        // surface for origin admin/ops while the shipment is still
        // account-held (driver-held shipments are blocked by the
        // re-dispatch rule — driver-to-driver custody movement belongs
        // to Slice 5 `take_over_delivery`).
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            route_chain: { hops: [] },
            partner_id: null,
            fulfillment_type: 'private',
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            account: { _id: ACCOUNT_A, account_type: 'customer' },
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.label).toBe(mapReadableMessage(messageKeys.shipmentAction.dispatchToDriver));
        expect(action?.endpoint).toBe(
            `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
        );
    });

    it('customer origin admin does NOT see dispatch_to_driver once the shipment is driver-held (re-dispatch block; cascade returns null)', () => {
        // After private-fleet pickup, current_holder becomes the driver.
        // Slice 1 blocks re-dispatch in the driver-held shape so admin/ops
        // cannot reroute custody to a different driver. No other action
        // fills the slot for this shape; the cascade returns null.
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: { hops: [] },
            partner_id: null,
            fulfillment_type: 'private',
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            account: { _id: ACCOUNT_A, account_type: 'customer' },
            user: { user_id: ADMIN_USER_ID },
            userRoles: [],
            activeMembership: { role: 'admin' },
        });
        expect(action).toBeNull();
    });

    it('B operations under the same eligibility (no collection_location_id) also falls through to dispatch_to_driver', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date() },
                ],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...operationsContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('B driver sees Pick Up For Delivery for to_address shipment with no collection_location_id', () => {
        // Slice 1 corrected: drivers see a pickup-for-route descriptor
        // labelled `Pick Up For Delivery` for the final-mile to_address
        // shape. The legacy `Start Delivery` label must NOT appear.
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date() },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'dispatch_to_driver',
            label: 'Pick Up For Delivery',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
        expect(action.label).not.toBe('Start Delivery');
    });

    it('B driver sees Pick Up For Dropoff when a pending typed `location` route hop is the next route step (route not exhausted)', () => {
        // The next pending non-cancelled hop is a typed `location` —
        // `transfer_to_location` owns that step. The route is not
        // exhausted, so the dispatch label must reflect a dropoff
        // step, not a final-mile delivery.
        const NEXT_LOCATION = '507f1f77bcf86cd799439abc';
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'location', account_id: ACCOUNT_B, location_id: NEXT_LOCATION, status: 'pending' },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'dispatch_to_driver',
            label: 'Pick Up For Dropoff',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('B driver sees Pick Up For Dropoff when shipment has a collection_location_id (planned location dropoff)', () => {
        // Driver-side cascade does NOT shadow with transfer_to_location
        // (which requires the driver to already be the current_holder).
        // The dispatch driver branch surfaces with the dropoff label so
        // the planned-location shape is reachable for drivers.
        const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439901';
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date() },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: PICKUP_LOCATION_ID,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'dispatch_to_driver',
            label: 'Pick Up For Dropoff',
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('B driver sees Pick Up For Dropoff when delivery_type is collection_location (no route_chain hops — collection-location collection guard does not fire)', () => {
        // collection_location delivery_type is the carry-to-collection-location
        // shape. The collection-location collection guard only fires when
        // route_chain hops exist AND the account is the final receiver;
        // a customer-style no-hops shipment dispatches normally and the
        // driver sees the Pick Up For Dropoff descriptor.
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_B,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: { hops: [] },
            partner_id: null,
            delivery_type: 'collection_location',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.label).toBe('Pick Up For Dropoff');
    });

    it('Driver from a wrong account (no membership in B) sees null', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date() },
                ],
            },
            partner_id: null,
        };
        // Driver belongs to ACCOUNT_C, not ACCOUNT_B. Active account is
        // ACCOUNT_B (the current controller); driver lacks membership.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, OTHER_DRIVER_USER_ID, ACCOUNT_C),
        });
        expect(action).toBeNull();
    });

    // Cascade protection — a pending downstream account hop means
    // transfer_to_account / report_handover own the next step, NOT
    // dispatch.
    it('A admin after pickup with B pending downstream still sees transfer_to_account, not dispatch_to_driver', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_account');
    });

    it('Typed partner-hop shipment after pickup surfaces transfer_to_partner, not dispatch_to_driver', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                ],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_partner');
    });

    it('After transfer_to_partner, current_holder=partner does NOT surface dispatch_to_driver (partner outcome report owns this state)', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            route_chain: {
                hops: [
                    { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active', received_at: null },
                ],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
        expect(action?.key).toBe('report_delivered');
    });

    // Admin/ops must wait for receive confirmation before dispatching.
    it('B admin with B active hop received_at=null sees receive_from_account, NOT dispatch_to_driver', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null }],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('receive_from_account');
    });

    it('B driver with B active hop received_at=null and no downstream hop sees Pick Up For Delivery (no-reliance + final-mile rule)', () => {
        // Driver no-reliance: drivers do NOT wait for admin/ops to
        // confirm receipt before carrying the parcel forward. The
        // active driver role on the controlling account is the
        // driver's authority. `received_at` is admin/ops-owned audit
        // state — it is NOT a physical-route step.
        //
        // The pickup label is governed by the canonical final-mile
        // predicate (`isDriverPickupForDeliveryShape`): when no
        // downstream pending hop remains and the shipment is
        // `to_address` without a `collection_location_id`, driver
        // pickup IS the final-mile delivery step regardless of
        // whether admin has stamped `received_at` on the current
        // active account hop.
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null }],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'dispatch_to_driver',
            label: mapReadableMessage(messageKeys.shipmentAction.driverPickupForDelivery),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/dispatch-to-driver`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('B driver with B active hop received_at=null AND a downstream pending hop still sees Pick Up For Dropoff (route not at final mile)', () => {
        // Mirror of the no-reliance test above with one downstream
        // pending hop. The driver still sees `dispatch_to_driver`
        // (no-reliance survives) but the label correctly reflects
        // that another physical route step remains.
        const NEXT_LOCATION = '507f1f77bcf86cd799439abc';
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                    { index: 1, type: 'location', account_id: ACCOUNT_B, location_id: NEXT_LOCATION, status: 'pending' },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        // A downstream pending location hop produces
        // `PENDING_LOCATION_DROPOFF`-style routing: pickup remains a
        // dropoff/handoff step, NOT final-mile.
        // The next action key may surface as `transfer_to_location`
        // (route's expected location receiver is the downstream hop)
        // because the cascade prefers the typed-hop action over
        // dispatch when the driver is the current holder — but for
        // the account-held shape here, the dispatch branch wins with
        // the dropoff label.
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.driverPickupForDropoff),
        );
    });

    it('admin does NOT see dispatch_to_driver when current_holder is already a driver (resolver-level re-dispatch block)', () => {
        // Driver-to-driver custody movement is not within this action's
        // scope. Admin/ops must not be able to re-dispatch a driver-held
        // shipment to a different driver. The cascade returns null for
        // this shape (no other action fits Slice 1).
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date() },
                ],
            },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_B),
        });
        expect(action).toBeNull();
    });

    it('driver does NOT see dispatch_to_driver when current_holder is already a driver (predicate fires for drivers too)', () => {
        // The driver-held re-dispatch block lives in the shared
        // `isDispatchToDriverEligibleCommon` predicate, so the driver
        // branch inherits it automatically. Driver-to-driver custody
        // movement is `take_over_delivery`, not dispatch.
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date() },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action).toBeNull();
    });

    it('does not surface dispatch when status is not in_transit', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'created',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            route_chain: { hops: [] },
            partner_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
    });

    // Route-position truth lives in the route-plan rule layer
    // (`hasDownstreamPendingHop`); dispatch eligibility lives in the
    // service layer (`isDispatchPickupHolderState`). A downstream
    // pending account hop affects the driver's pickup LABEL and the
    // post-dispatch fanout, but it does NOT block dispatch from the
    // current account/location holder.
    it('B driver with B account-held + downstream pending account hop sees Pick Up For Dropoff (route position is dropoff, not blocker)', () => {
        const NEXT_ACCOUNT = '507f1f77bcf86cd799439aaa';
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                    { index: 1, type: 'account', account_id: NEXT_ACCOUNT, status: 'pending' },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.driverPickupForDropoff),
        );
    });

    it('B admin with B account-held (received) + downstream pending account hop sees dispatch_to_driver, NOT transfer_to_account', () => {
        // transfer_to_account requires driver-held outbound custody. From
        // the account-held post-receipt state the parcel must first be
        // dispatched to a B driver; the account-to-account handoff is
        // not yet available.
        const NEXT_ACCOUNT = '507f1f77bcf86cd799439aaa';
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                    { index: 1, type: 'account', account_id: NEXT_ACCOUNT, status: 'pending' },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.key).not.toBe('transfer_to_account');
    });

    it('B admin with B account-held + downstream pending account hop AND received_at=null still sees receive_from_account first (cascade rank 2 wins over dispatch)', () => {
        // The admin receipt rule is unchanged: an active account hop
        // with `received_at: null` surfaces `receive_from_account`
        // ahead of every outbound action. The fix only enables
        // dispatch eligibility for the driver path here — admin still
        // sees the receipt audit step.
        const NEXT_ACCOUNT = '507f1f77bcf86cd799439aaa';
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: NEXT_ACCOUNT, status: 'pending' },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('receive_from_account');
    });

    it('B driver with B account-held + downstream pending account hop AND received_at=null still sees Pick Up For Dropoff (no-reliance + dropoff route position)', () => {
        const NEXT_ACCOUNT = '507f1f77bcf86cd799439aaa';
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                    { index: 1, type: 'account', account_id: NEXT_ACCOUNT, status: 'pending' },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.driverPickupForDropoff),
        );
    });

    it('B driver with B location-held shipment + downstream pending account hop sees Pick Up For Dropoff (location is a pickup-origin holder state)', () => {
        const NEXT_ACCOUNT = '507f1f77bcf86cd799439aaa';
        const LOCATION_ID = '507f1f77bcf86cd799439abc';
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'location', account_id: ACCOUNT_B, location_id: LOCATION_ID },
            route_chain: {
                hops: [
                    { index: 0, type: 'location', account_id: ACCOUNT_B, location_id: LOCATION_ID, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                    { index: 1, type: 'account', account_id: NEXT_ACCOUNT, status: 'pending' },
                ],
            },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action?.key).toBe('dispatch_to_driver');
        expect(action?.label).toBe(
            mapReadableMessage(messageKeys.shipmentAction.driverPickupForDropoff),
        );
    });

    // Holder-state predicate negative cases. Each non-pickup-origin
    // holder type must NOT surface dispatch, regardless of route
    // position. The driver-held and partner-held cases already have
    // dedicated tests above; the recipient/sender/missing cases are
    // defensive but pinned here so any future drift surfaces.
    it('recipient holder does NOT surface dispatch (no pickup origin)', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'recipient' },
            route_chain: { hops: [] },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
    });

    it('sender holder does NOT surface dispatch (pre-pickup state is owned by the sender pickup action)', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'sender' },
            route_chain: { hops: [] },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
    });

    it('missing current_holder does NOT surface dispatch (no pickup origin)', () => {
        const shipment = {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: null,
            route_chain: { hops: [] },
            partner_id: null,
            delivery_type: 'to_address',
            collection_location_id: null,
        };
        const action = shipmentsService.resolveShipmentNextAction({
            shipment,
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
    });
});

// =====================================================================
// Orchestrator — performDispatchToDriverAction
// =====================================================================
describe('performDispatchToDriverAction', () => {
    function buildBShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04') },
                ],
            },
            partner_id: null,
            ...overrides,
        };
    }

    function setup(shipmentOverrides = {}, recordImpl) {
        const shipment = buildBShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(recordImpl || (async (_id, payload, opts = {}) => {
                expect(opts.afterProjectionWrite).toBeUndefined();
                return {
                    event: { _id: 'evt_d', event_type: 'transferred', confirmation_state: 'reported' },
                    projection: {
                        current_status: 'in_transit',
                        current_holder: payload.to_holder,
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

    it('admin records transferred to the selected driver and shipment stays in_transit', async () => {
        const { shipment, recordSpy } = setup();
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });

        const result = await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            adminContext(ACCOUNT_B)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({ holder_type: 'driver', user_id: DRIVER_USER_ID });
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'account',
            account_id: ACCOUNT_B,
        }));
        expect(result.projection.current_status).toBe('in_transit');
        expect(result.projection.current_holder).toEqual(payload.to_holder);
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
    });

    it('operations records transferred to the selected driver (admin/ops parity)', async () => {
        const { recordSpy } = setup();
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            operationsContext(ACCOUNT_B)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
    });

    it('driver self-pickup with empty body records transferred to self and stays in_transit', async () => {
        const { shipment, recordSpy } = setup();

        const result = await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({ holder_type: 'driver', user_id: DRIVER_USER_ID });
        expect(result.projection.current_status).toBe('in_transit');
        expect(result.projection.current_holder).toEqual(payload.to_holder);
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
        // Driver self-pickup must NOT consult the userRoles repository
        // (membership comes from context.userRoles, not a server lookup).
        expect(userRolesRepository.findUserRole).not.toHaveBeenCalled();
    });

    it('driver self-pickup with own user_id in body records transferred to self', async () => {
        const { recordSpy } = setup();

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            driverContext(ACCOUNT_B, DRIVER_USER_ID)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({ holder_type: 'driver', user_id: DRIVER_USER_ID });
    });

    it('admin missing driver_user_id is rejected', async () => {
        setup();
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_driver_user_id_required');
    });

    it('admin with an invalid driver (no active driver membership) is rejected', async () => {
        setup();
        userRolesRepository.findUserRole.mockResolvedValueOnce(null);

        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_driver_invalid');
    });

    it('driver attempting to dispatch another driver via body is rejected with shipment_dispatch_driver_invalid', async () => {
        // Drivers cannot dispatch a different driver. The supplied
        // `driver_user_id` must equal the authenticated user; otherwise
        // the orchestrator rejects with the action-specific error key
        // `shipment_dispatch_driver_invalid` (NOT `_role_invalid`,
        // because the role gate accepts drivers).
        setup();
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: OTHER_DRIVER_USER_ID },
                driverContext(ACCOUNT_B, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_dispatch_driver_invalid');
    });

    it('driver without an active driver role on the controlling account is rejected', async () => {
        setup();
        // Build a driver context whose userRoles do NOT include an
        // active driver role on the controlling account.
        const badContext = {
            account: { _id: ACCOUNT_B, account_type: 'logistics' },
            user: { user_id: DRIVER_USER_ID },
            userRoles: [],
            activeMembership: { role: 'driver' },
        };
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                {},
                badContext
            )
        ).rejects.toThrow('shipment_dispatch_driver_invalid');
    });

    it('admin rejected when active route_chain hop exists but received_at is null', async () => {
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('driver self-pickup is admitted on the received_at=null shape (no-reliance rule)', async () => {
        // Drivers do NOT depend on admin/operations confirming receipt
        // first. The active driver role on the controlling account is
        // the driver's authority; `received_at` is admin/ops-only.
        const { recordSpy } = setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                ],
            },
        });
        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({ holder_type: 'driver', user_id: DRIVER_USER_ID });
    });

    it('admin rejected when current_holder is already a driver (re-dispatch block)', async () => {
        // Driver-to-driver custody movement is `take_over_delivery`
        // (Slice 5). Slice 1 must reject admin/ops re-dispatch in this
        // shape; the orchestrator returns the standard not-eligible key.
        setup({
            current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID },
        });
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('pending account receiver blocks dispatch (cascade-protection at the orchestrator)', async () => {
        setup({
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null },
                ],
            },
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('partner-handoff shape blocks dispatch (transfer_to_partner owns this step)', async () => {
        setup({
            current_account_id: ACCOUNT_A,
            current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
            route_chain: { hops: [] },
            partner_id: PARTNER_ID,
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('isDispatchToDriverEligibleCommon (via resolver + orchestrator) rejects the driver-held shape consistently', async () => {
        // The driver-held re-dispatch block lives in the shared
        // eligibility predicate, not in an orchestrator-only guard. This
        // test pins that the resolver and orchestrator agree: the same
        // shipment fixture must surface no `dispatch_to_driver` action
        // AND must throw `shipment_dispatch_to_driver_not_eligible` at
        // the orchestrator. If a future change moves the guard to one
        // call site only, this pin catches the drift.
        const driverHeldShipment = buildBShipment({
            current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID },
        });

        const resolved = shipmentsService.resolveShipmentNextAction({
            shipment: driverHeldShipment,
            ...adminContext(ACCOUNT_B),
        });
        expect(resolved).toBeNull();

        shipmentsRepository.findById.mockResolvedValue(driverHeldShipment);
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('post-partner-handoff (current_holder=partner) is rejected', async () => {
        setup({
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
            route_chain: { hops: [] },
            partner_id: PARTNER_ID,
        });
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('does NOT mutate route_chain (no updateShipmentRouteChain call, no afterProjectionWrite hook)', async () => {
        const { recordSpy } = setup();
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });
        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            adminContext(ACCOUNT_B)
        );
        expect(shipmentsRepository.updateShipmentRouteChain).not.toHaveBeenCalled();
        // recordSpy assertion for missing afterProjectionWrite is in setup().
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves current_account_id (driver to_holder is non-account, applyAccountResponsibility no-op)', async () => {
        const { shipment } = setup();
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });
        const result = await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            adminContext(ACCOUNT_B)
        );
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
    });

    it('admin/ops path produces reported confirmation_state via the existing event-recording derivation', async () => {
        const { recordSpy } = setup({}, async (_id, payload, opts = {}) => {
            // Simulate recordShipmentEvent's confirmation derivation:
            // an admin actor on a driver to_holder is the receiving side
            // mismatch shape → derives 'reported'.
            expect(opts.afterProjectionWrite).toBeUndefined();
            return {
                event: { _id: 'evt_a', event_type: 'transferred', confirmation_state: 'reported' },
                projection: {
                    current_status: 'in_transit',
                    current_holder: payload.to_holder,
                    current_account_id: ACCOUNT_B,
                    last_event_at: new Date(),
                },
            };
        });
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });
        const result = await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            adminContext(ACCOUNT_B)
        );
        expect(result.event.confirmation_state).toBe('reported');
        expect(recordSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_not_found');
    });

    it('rejects when active account has no standing', async () => {
        setup();
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext('507f1f77bcf86cd799439999')
            )
        ).rejects.toThrow('shipment_event_no_standing');
    });

    it('rejects an unsupported role', async () => {
        setup();
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                {
                    account: { _id: ACCOUNT_B, account_type: 'logistics' },
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'sender' },
                }
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_role_invalid');
    });
});

// =====================================================================
// performDispatchToDriverAction — active-run dispatch fanout
// =====================================================================
//
// Bug fixed: driver self-pickup via `dispatch_to_driver` records
// `transferred` and leaves the shipment `in_transit`. For a `to_address`
// final-mile shape, neither detail nor scanner exposes
// `confirm_delivery` (which is `out_for_delivery`-only). If the driver
// already has a live delivery run, Start Delivery Run is hidden and the
// shipment is stuck `in_transit` with the "delivery has not started"
// disabled hint.
//
// New behavior: when the driver-self-pickup branch runs AND the driver
// has a live `(account, driver)` delivery run AND the post-dispatch
// shipment shape satisfies `isStartDeliveryRunShipmentEligible`, the
// orchestrator records `out_for_delivery` immediately after
// `transferred`. Mirrors the active-run pickup fanout in
// `performPickupAction`.
describe('performDispatchToDriverAction — active-run dispatch fanout', () => {
    function buildPreDispatchShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            delivery_type: 'to_address',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
            route_chain: { hops: [] },
            partner_id: null,
            collection_location_id: null,
            ...overrides,
        };
    }

    // Post-`transferred` shipment shape: projection set
    // `current_holder = driver` and preserved `in_transit`.
    function buildPostDispatchShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            current_status: 'in_transit',
            delivery_type: 'to_address',
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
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
            account_id: ACCOUNT_B,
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

    let recordSpy;

    beforeEach(() => {
        jest.clearAllMocks();
        shipmentsRepository.findById.mockReset();
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);
        deliveryRunsRepository.endRunIfNotEnded.mockResolvedValue({
            matchedCount: 0,
            modifiedCount: 0,
        });
        recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockResolvedValue({
                event: { _id: 'evt_dispatched', event_type: 'transferred' },
                projection: { current_status: 'in_transit' },
            });
    });

    afterEach(() => {
        recordSpy.mockRestore();
    });

    it('driver self-pickup with LIVE active run + eligible to-address shipment records transferred THEN out_for_delivery', async () => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildPreDispatchShipment())
            .mockResolvedValueOnce(buildPostDispatchShipment());
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(2);
        expect(recordSpy.mock.calls[0][1].event_type).toBe('transferred');
        expect(recordSpy.mock.calls[0][1].to_holder).toEqual({
            holder_type: 'driver',
            user_id: DRIVER_USER_ID,
        });
        expect(recordSpy.mock.calls[1][1].event_type).toBe('out_for_delivery');
        expect(recordSpy.mock.calls[1][1].to_holder).toEqual({
            holder_type: 'driver',
            user_id: DRIVER_USER_ID,
        });
        // Fanout reload + run lookup happen once each.
        expect(shipmentsRepository.findById).toHaveBeenCalledTimes(2);
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).toHaveBeenCalledTimes(1);
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });

    // Linked / on-platform final-hop dispatch: the post-dispatch
    // shape carries an active route-chain hop on the controlling
    // account with no off-platform `partner_id`. The same
    // transferred + out_for_delivery sequence must fire — account-
    // backed routing is on-platform delivery, not off-platform
    // partner handoff.
    it('driver self-pickup with LIVE active run fans out for a linked/on-platform final-hop route-chain shape (no partner_id)', async () => {
        const linkedHop = {
            index: 0,
            type: 'account', account_id: ACCOUNT_B,
            status: 'active',
            received_at: new Date('2026-05-09T00:00:00Z'),
        };
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildPreDispatchShipment({ route_chain: { hops: [linkedHop] } }))
            .mockResolvedValueOnce(buildPostDispatchShipment({ route_chain: { hops: [linkedHop] } }));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(2);
        expect(recordSpy.mock.calls.map(([, p]) => p.event_type)).toEqual([
            'transferred',
            'out_for_delivery',
        ]);
    });

    it('driver self-pickup with NO active run records transferred only and preserves in_transit', async () => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildPreDispatchShipment())
            .mockResolvedValueOnce(buildPostDispatchShipment());
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(null);

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(recordSpy.mock.calls[0][1].event_type).toBe('transferred');
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });

    it('driver self-pickup with an EXPIRED run preserves in_transit and does NOT lazy-end the run', async () => {
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildPreDispatchShipment())
            .mockResolvedValueOnce(buildPostDispatchShipment());
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildExpiredRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(recordSpy.mock.calls[0][1].event_type).toBe('transferred');
        // Start Delivery Run owns expired-run transitions.
        expect(deliveryRunsRepository.endRunIfNotEnded).not.toHaveBeenCalled();
    });

    it('admin/ops dispatch with a live run for the dispatched driver does NOT fan out (admin/ops do not carry runs)', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildPreDispatchShipment());
        userRolesRepository.findUserRole.mockResolvedValueOnce({
            user_id: DRIVER_USER_ID,
            account_id: ACCOUNT_B,
            role: 'driver',
            is_active: true,
        });
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            { driver_user_id: DRIVER_USER_ID },
            adminContext(ACCOUNT_B),
        );

        // Admin/ops branch never enters the fanout — only the
        // initial `transferred` event is recorded, and the runs
        // repository is never consulted.
        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(recordSpy.mock.calls[0][1].event_type).toBe('transferred');
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
    });

    it('driver self-pickup with a live run skips the fanout when the post-dispatch shape is NOT eligible (e.g. collection_location dropoff)', async () => {
        // `delivery_type === 'collection_location'` makes the shipment
        // ineligible for `isStartDeliveryRunShipmentEligible` (last-
        // mile run is to_address only). Fanout must be skipped.
        const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439901';
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildPreDispatchShipment({
                delivery_type: 'collection_location',
                collection_location_id: PICKUP_LOCATION_ID,
            }))
            .mockResolvedValueOnce(buildPostDispatchShipment({
                delivery_type: 'collection_location',
                collection_location_id: PICKUP_LOCATION_ID,
            }));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(recordSpy.mock.calls[0][1].event_type).toBe('transferred');
        // Eligibility predicate rejected before the run lookup ran.
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
    });

    it('driver self-pickup with a live run skips the fanout when a pending downstream account hop exists', async () => {
        const NEXT_ACCOUNT = '507f1f77bcf86cd799439aaa';
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildPreDispatchShipment())
            .mockResolvedValueOnce(buildPostDispatchShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04') },
                        { index: 1, type: 'account', account_id: NEXT_ACCOUNT, status: 'pending' },
                    ],
                },
            }));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(recordSpy.mock.calls[0][1].event_type).toBe('transferred');
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
    });

    it('driver self-pickup with a live run skips the fanout when a pending typed `location` route hop exists (route not exhausted)', async () => {
        // The shipment's next route step is a typed `location` hop —
        // `transfer_to_location` owns that step. The route is not
        // exhausted, so `isStartDeliveryRunShipmentEligible` must skip
        // and the orchestrator must NOT record `out_for_delivery`.
        const NEXT_LOCATION = '507f1f77bcf86cd799439abc';
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildPreDispatchShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'location', account_id: ACCOUNT_B, location_id: NEXT_LOCATION, status: 'pending' },
                    ],
                },
            }))
            .mockResolvedValueOnce(buildPostDispatchShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'location', account_id: ACCOUNT_B, location_id: NEXT_LOCATION, status: 'pending' },
                    ],
                },
            }));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(recordSpy.mock.calls[0][1].event_type).toBe('transferred');
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
    });

    it('regression: driver self-pickup with a live run still fans out to out_for_delivery when the route is exhausted (final-mile to_address)', async () => {
        // The shipment carries a resolved (active + received_at set)
        // single account hop, so the route IS exhausted. The
        // post-dispatch shape is final-mile delivery, so the fanout
        // must fire and `out_for_delivery` follows `transferred`.
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildPreDispatchShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04') },
                    ],
                },
            }))
            .mockResolvedValueOnce(buildPostDispatchShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04') },
                    ],
                },
            }));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(2);
        expect(recordSpy.mock.calls.map(([, p]) => p.event_type)).toEqual([
            'transferred',
            'out_for_delivery',
        ]);
    });

    it('driver self-pickup with a live run fans out to out_for_delivery even when the current active account hop still has received_at=null (no-reliance + final-mile)', async () => {
        // The shipment's only route hop is B account active with
        // `received_at: null`. The audit-receipt slot is pending,
        // but there is no downstream physical hop, so the canonical
        // `hasDownstreamPendingHop` predicate returns false and the
        // post-dispatch shape is final-mile delivery. Active-run
        // fanout fires; `out_for_delivery` follows `transferred`.
        //
        // The admin-side `received_at` audit is NOT stamped by this
        // path (see the receipt-audit assertion below).
        const preDispatch = buildPreDispatchShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                ],
            },
        });
        const postDispatch = buildPostDispatchShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                ],
            },
        });
        shipmentsRepository.findById
            .mockResolvedValueOnce(preDispatch)
            .mockResolvedValueOnce(postDispatch);
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(2);
        expect(recordSpy.mock.calls.map(([, p]) => p.event_type)).toEqual([
            'transferred',
            'out_for_delivery',
        ]);
        // Receipt audit is NOT faked: neither the pre-dispatch nor
        // the post-dispatch route_chain has had its
        // active-hop `received_at` stamped by the dispatch path.
        expect(preDispatch.route_chain.hops[0].received_at).toBeNull();
        expect(postDispatch.route_chain.hops[0].received_at).toBeNull();
    });

    it('driver self-pickup with a live run skips fanout when a pending downstream hop coexists with an active+received_at=null current hop', async () => {
        // The no-reliance rule does NOT bypass downstream physical
        // route steps. Pending hop strictly downstream means the
        // canonical predicate returns true → fanout suppressed →
        // only `transferred` is recorded.
        const NEXT_LOCATION = '507f1f77bcf86cd799439abc';
        const routeChain = {
            hops: [
                { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null },
                { index: 1, type: 'location', account_id: ACCOUNT_B, location_id: NEXT_LOCATION, status: 'pending' },
            ],
        };
        shipmentsRepository.findById
            .mockResolvedValueOnce(buildPreDispatchShipment({ route_chain: routeChain }))
            .mockResolvedValueOnce(buildPostDispatchShipment({ route_chain: routeChain }));
        deliveryRunsRepository.findCurrentRunByDriverAccount.mockResolvedValue(buildLiveRun());

        await shipmentsService.performDispatchToDriverAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_B, DRIVER_USER_ID),
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(recordSpy.mock.calls[0][1].event_type).toBe('transferred');
        expect(deliveryRunsRepository.findCurrentRunByDriverAccount).not.toHaveBeenCalled();
    });
});

// V1 collection_location auto-collection — dispatch_to_driver is for last-
// mile delivery to an address, NOT for recipient pickup collection. The
// shipment auto-transitions to ready_for_collection on final-hop receipt
// (see projection rule). The dispatch resolver/orchestrator must
// therefore NOT surface for the collection shape, and must block
// defensively even if a stale current_status still reads in_transit.
describe('dispatch_to_driver — collection_location collection state', () => {
    function buildBFinalReceivedShipment(overrides = {}) {
        return {
            _id: SHIPMENT_ID,
            current_status: 'in_transit', // intentionally stale to exercise the defensive guard
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_B,
            current_holder: { holder_type: 'account', account_id: ACCOUNT_B, acquired_at: new Date() },
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: new Date('2026-05-04T01:00:00Z') },
                ],
            },
            partner_id: null,
            delivery_type: 'collection_location',
            ...overrides,
        };
    }

    it('admin does NOT see dispatch_to_driver for the collection_location final-hop received shape (returns null next_action)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildBFinalReceivedShipment(),
            ...adminContext(ACCOUNT_B),
        });
        expect(action).toBeNull();
    });

    it('driver does NOT see dispatch_to_driver for the collection_location final-hop received shape (returns null next_action)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildBFinalReceivedShipment(),
            ...driverContext(ACCOUNT_B, DRIVER_USER_ID),
        });
        expect(action).toBeNull();
    });

    it('admin orchestrator rejects dispatch with shipment_dispatch_to_driver_not_eligible for the collection_location final-hop received shape', async () => {
        shipmentsRepository.findById.mockResolvedValue(buildBFinalReceivedShipment());
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                { driver_user_id: DRIVER_USER_ID },
                adminContext(ACCOUNT_B)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('driver orchestrator rejects dispatch with shipment_dispatch_to_driver_not_eligible for the collection_location final-hop received shape', async () => {
        // The role gate accepts drivers; the collection-location collection
        // guard inside `isDispatchToDriverEligibleCommon` blocks the
        // action for both admin/ops and driver actors.
        shipmentsRepository.findById.mockResolvedValue(buildBFinalReceivedShipment());
        await expect(
            shipmentsService.performDispatchToDriverAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_B, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_dispatch_to_driver_not_eligible');
    });

    it('to_address final-hop received shape (same route_chain) does NOT trigger collection-location collection scope guards', () => {
        // The test's intent is to prove the dispatch_to_driver scope
        // guard is gated on delivery_type (collection_location is the
        // excluded shape). For a to_address shipment without a
        // predetermined collection_location_id, transfer_to_location is not
        // eligible, and the collection-location-collection branch
        // (`confirm_collection`) does not fire either.
        //
        // Slice 3 update: this fixture (current controller, in_transit,
        // to_address, account-held, B's hop with received_at set, no
        // collection_location_id) ALSO matches the new current-controller
        // `report_delivered` predicate. Cascade ranks
        // `report_delivered` (4) above `dispatch_to_driver` (8), so the
        // surfaced action is `report_delivered` post-Slice-3. The
        // original test intent — "neither confirm_collection nor
        // transfer_to_location surfaces" — remains pinned below.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildBFinalReceivedShipment({ delivery_type: 'to_address' }),
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('report_delivered');
        expect(action?.key).not.toBe('confirm_collection');
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('collection_location with status already projected as ready_for_collection never surfaces dispatch_to_driver', () => {
        // Pre-Slice-2 this returned null; Slice 2 now correctly surfaces
        // confirm_collection for own-network admin/ops on this exact
        // shape. Dispatch_to_driver remains correctly excluded — the
        // dispatch resolver/orchestrator scope guard is what this test
        // suite is asserting; the cascade can return the right
        // collection action instead.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildBFinalReceivedShipment({ current_status: 'ready_for_collection' }),
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).not.toBe('dispatch_to_driver');
        expect(action?.key).toBe('confirm_collection');
    });
});
