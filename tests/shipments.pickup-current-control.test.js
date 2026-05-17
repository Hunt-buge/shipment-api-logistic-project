// Phase 2 review fix #1 — request_pickup pickup-from-sender current-control.
//
// `resolvePickupFromSenderControllingAccount` must NOT use route-chain
// standing for the request-pickup exception. Standing covers pending,
// active, AND completed hops, but only the EXPECTED ROUTE RECEIVER (the
// first pending hop) may take pickup custody from the customer at this
// step. Completed / cancelled / non-expected pending / partner_id /
// unrelated accounts must all be rejected.

const shipmentsService = require('../src/modules/shipments/shipments.service');
const { resolvePickupFromSenderControllingAccount } = shipmentsService;

const ORIGIN_ID            = '507f1f77bcf86cd799439001';
const EXPECTED_RECEIVER_ID = '507f1f77bcf86cd799439002';
const NON_EXPECTED_PENDING = '507f1f77bcf86cd799439003';
const COMPLETED_HOP_ID     = '507f1f77bcf86cd799439004';
const ACTIVE_HOP_ID        = '507f1f77bcf86cd799439005';
const CANCELLED_HOP_ID     = '507f1f77bcf86cd799439006';
const PARTNER_ID           = '507f1f77bcf86cd799439007';
const UNRELATED_ID         = '507f1f77bcf86cd7994390ff';

function buildRequestPickupShipment(overrides = {}) {
    return {
        fulfillment_type: 'network',
        handover_method: 'request_pickup',
        current_status: 'awaiting_pickup',
        origin_account_id: ORIGIN_ID,
        current_holder: {
            holder_type: 'account',
            account_id: ORIGIN_ID,
        },
        partner_id: PARTNER_ID,
        route_chain: {
            hops: [
                { index: 0, type: 'account', account_id: COMPLETED_HOP_ID,     status: 'completed' },
                { index: 1, type: 'account', account_id: ACTIVE_HOP_ID,        status: 'active' },
                // Expected receiver = first pending by index. With index
                // 2 below and index 3 after it, the first pending hop is
                // EXPECTED_RECEIVER_ID.
                { index: 2, type: 'account', account_id: EXPECTED_RECEIVER_ID, status: 'pending' },
                { index: 3, type: 'account', account_id: NON_EXPECTED_PENDING, status: 'pending' },
                { index: 4, type: 'account', account_id: CANCELLED_HOP_ID,     status: 'cancelled' },
            ],
        },
        ...overrides,
    };
}

describe('resolvePickupFromSenderControllingAccount — request_pickup current-control', () => {
    it('allows the expected route receiver (first pending hop) to take pickup', () => {
        const shipment = buildRequestPickupShipment();
        const account = { _id: EXPECTED_RECEIVER_ID };
        expect(resolvePickupFromSenderControllingAccount(shipment, account)).toBe(EXPECTED_RECEIVER_ID);
    });

    it('rejects a completed hop (route standing yes, current-control NO)', () => {
        const shipment = buildRequestPickupShipment();
        const account = { _id: COMPLETED_HOP_ID };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });

    it('rejects a cancelled hop', () => {
        const shipment = buildRequestPickupShipment();
        const account = { _id: CANCELLED_HOP_ID };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });

    it('rejects an active hop that is not the holder (default-rule miss; exception requires expected receiver)', () => {
        const shipment = buildRequestPickupShipment();
        const account = { _id: ACTIVE_HOP_ID };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });

    it('rejects a non-expected pending hop (later in the chain)', () => {
        const shipment = buildRequestPickupShipment();
        const account = { _id: NON_EXPECTED_PENDING };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });

    it('rejects an unrelated account', () => {
        const shipment = buildRequestPickupShipment();
        const account = { _id: UNRELATED_ID };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });

    it('rejects partner_id even when set on the shipment (local partner never grants current-control)', () => {
        const shipment = buildRequestPickupShipment();
        const account = { _id: PARTNER_ID };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });

    it('does NOT extend the exception to non-request_pickup shipments (default rule applies)', () => {
        // Drop_off shipment with route_chain containing the active account
        // as expected receiver — the exception MUST NOT fire because the
        // exception is request_pickup-specific.
        const shipment = buildRequestPickupShipment({ handover_method: 'drop_off' });
        const account = { _id: EXPECTED_RECEIVER_ID };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });

    it('does NOT extend the exception when current_status is not "created"', () => {
        const shipment = buildRequestPickupShipment({ current_status: 'in_transit' });
        const account = { _id: EXPECTED_RECEIVER_ID };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });

    it('does NOT extend the exception when the holder is not the origin account', () => {
        const shipment = buildRequestPickupShipment({
            current_holder: {
                holder_type: 'account',
                account_id: ACTIVE_HOP_ID,
            },
        });
        const account = { _id: EXPECTED_RECEIVER_ID };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });

    it('default rule still applies: holder account taking custody from itself returns its id', () => {
        // The current-holder account is also a (cancelled-here) hop —
        // doesn't matter, the default rule returns it because account
        // === holder.
        const shipment = buildRequestPickupShipment({
            current_holder: { holder_type: 'account', account_id: ORIGIN_ID },
        });
        const account = { _id: ORIGIN_ID };
        expect(resolvePickupFromSenderControllingAccount(shipment, account)).toBe(ORIGIN_ID);
    });

    it('rejects when route_chain is empty (no expected receiver, no exception)', () => {
        const shipment = buildRequestPickupShipment({
            route_chain: { hops: [] },
        });
        const account = { _id: EXPECTED_RECEIVER_ID };
        expect(() => resolvePickupFromSenderControllingAccount(shipment, account))
            .toThrow('shipment_holder_account_mismatch');
    });
});
