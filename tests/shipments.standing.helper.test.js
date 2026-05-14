const {
    HOP_STATUSES,
    hasShipmentStanding,
    hasShipmentCurrentControl,
    hasRouteChainStanding,
    isExpectedRouteReceiver,
    getExpectedRouteReceiverAccountId,
} = require('../src/modules/shipments/route_chain/shipments.route_chain.custody');

const ORIGIN_ID = '507f1f77bcf86cd799439001';
const CURRENT_ID = '507f1f77bcf86cd799439002';
const HOP_PENDING_ID = '507f1f77bcf86cd799439003';
const HOP_ACTIVE_ID = '507f1f77bcf86cd799439004';
const HOP_COMPLETED_ID = '507f1f77bcf86cd799439005';
const HOP_CANCELLED_ID = '507f1f77bcf86cd799439006';
const PARTNER_ID = '507f1f77bcf86cd799439007';
const UNRELATED_ID = '507f1f77bcf86cd7994390ff';

function buildShipment(overrides = {}) {
    return {
        origin_account_id: ORIGIN_ID,
        current_account_id: CURRENT_ID,
        partner_id: PARTNER_ID,
        route_chain: {
            hops: [
                { index: 0, type: 'account', account_id: HOP_COMPLETED_ID, status: HOP_STATUSES.COMPLETED },
                { index: 1, type: 'account', account_id: HOP_ACTIVE_ID,    status: HOP_STATUSES.ACTIVE },
                { index: 2, type: 'account', account_id: HOP_PENDING_ID,   status: HOP_STATUSES.PENDING },
                { index: 3, type: 'account', account_id: HOP_CANCELLED_ID, status: HOP_STATUSES.CANCELLED },
            ],
        },
        ...overrides,
    };
}

describe('shipments.route_chain.custody — hasShipmentStanding', () => {
    it('grants standing to origin_account_id', () => {
        expect(hasShipmentStanding(buildShipment(), ORIGIN_ID)).toBe(true);
    });

    it('grants standing to current_account_id', () => {
        expect(hasShipmentStanding(buildShipment(), CURRENT_ID)).toBe(true);
    });

    it('grants standing to a pending route_chain hop account', () => {
        expect(hasShipmentStanding(buildShipment(), HOP_PENDING_ID)).toBe(true);
    });

    it('grants standing to an active route_chain hop account', () => {
        expect(hasShipmentStanding(buildShipment(), HOP_ACTIVE_ID)).toBe(true);
    });

    it('grants standing to a completed route_chain hop account', () => {
        expect(hasShipmentStanding(buildShipment(), HOP_COMPLETED_ID)).toBe(true);
    });

    it('does NOT grant standing to a cancelled route_chain hop account', () => {
        expect(hasShipmentStanding(buildShipment(), HOP_CANCELLED_ID)).toBe(false);
    });

    it('does NOT grant standing to partner_id', () => {
        expect(hasShipmentStanding(buildShipment(), PARTNER_ID)).toBe(false);
    });

    it('does NOT grant standing to an unrelated account', () => {
        expect(hasShipmentStanding(buildShipment(), UNRELATED_ID)).toBe(false);
    });

    it('returns false for missing/null/undefined accountId', () => {
        expect(hasShipmentStanding(buildShipment(), null)).toBe(false);
        expect(hasShipmentStanding(buildShipment(), undefined)).toBe(false);
        expect(hasShipmentStanding(buildShipment(), '')).toBe(false);
    });

    it('returns false for missing/null shipment', () => {
        expect(hasShipmentStanding(null, ORIGIN_ID)).toBe(false);
        expect(hasShipmentStanding(undefined, ORIGIN_ID)).toBe(false);
    });

    it('handles shipment with no route_chain (treats as empty hops)', () => {
        const shipment = buildShipment({ route_chain: undefined });
        expect(hasShipmentStanding(shipment, ORIGIN_ID)).toBe(true);
        expect(hasShipmentStanding(shipment, HOP_PENDING_ID)).toBe(false);
    });

    it('treats Mongoose-style ObjectIds (toHexString) as the same as string IDs', () => {
        const shipment = buildShipment({
            origin_account_id: { toHexString: () => ORIGIN_ID },
        });
        expect(hasShipmentStanding(shipment, ORIGIN_ID)).toBe(true);
    });
});

describe('shipments.route_chain.custody — hasRouteChainStanding (granular)', () => {
    it('does NOT include origin/current — only route_chain membership', () => {
        expect(hasRouteChainStanding(buildShipment(), ORIGIN_ID)).toBe(false);
        expect(hasRouteChainStanding(buildShipment(), CURRENT_ID)).toBe(false);
    });

    it('grants for non-cancelled hops, denies for cancelled', () => {
        expect(hasRouteChainStanding(buildShipment(), HOP_PENDING_ID)).toBe(true);
        expect(hasRouteChainStanding(buildShipment(), HOP_ACTIVE_ID)).toBe(true);
        expect(hasRouteChainStanding(buildShipment(), HOP_COMPLETED_ID)).toBe(true);
        expect(hasRouteChainStanding(buildShipment(), HOP_CANCELLED_ID)).toBe(false);
    });
});

describe('shipments.route_chain.custody — hasShipmentCurrentControl', () => {
    it('grants current-control to current_account_id', () => {
        expect(hasShipmentCurrentControl(buildShipment(), CURRENT_ID)).toBe(true);
    });

    it('does NOT grant current-control to origin_account_id by itself', () => {
        // Origin keeps STANDING but not current-control unless it equals
        // current_account_id. Build a shipment where origin !== current.
        expect(hasShipmentCurrentControl(buildShipment(), ORIGIN_ID)).toBe(false);
    });

    it('grants current-control when origin equals current (self-handling shipment)', () => {
        const shipment = buildShipment({ current_account_id: ORIGIN_ID });
        expect(hasShipmentCurrentControl(shipment, ORIGIN_ID)).toBe(true);
    });

    it('does NOT grant current-control to a completed hop account', () => {
        expect(hasShipmentCurrentControl(buildShipment(), HOP_COMPLETED_ID)).toBe(false);
    });

    it('does NOT grant current-control to a cancelled hop account', () => {
        expect(hasShipmentCurrentControl(buildShipment(), HOP_CANCELLED_ID)).toBe(false);
    });

    it('grants current-control to active hop account ONLY when aligned with current_account_id', () => {
        // Default fixture: active hop is HOP_ACTIVE_ID, current is CURRENT_ID — misaligned.
        expect(hasShipmentCurrentControl(buildShipment(), HOP_ACTIVE_ID)).toBe(false);

        // Aligned: current_account_id === active hop account_id.
        const aligned = buildShipment({ current_account_id: HOP_ACTIVE_ID });
        expect(hasShipmentCurrentControl(aligned, HOP_ACTIVE_ID)).toBe(true);
    });

    it('does NOT grant current-control to a pending hop account by itself', () => {
        expect(hasShipmentCurrentControl(buildShipment(), HOP_PENDING_ID)).toBe(false);
    });

    it('does NOT grant current-control to partner_id', () => {
        expect(hasShipmentCurrentControl(buildShipment(), PARTNER_ID)).toBe(false);
    });

    it('returns false for missing accountId or shipment', () => {
        expect(hasShipmentCurrentControl(buildShipment(), null)).toBe(false);
        expect(hasShipmentCurrentControl(null, CURRENT_ID)).toBe(false);
    });
});

describe('shipments.route_chain.custody — expected route receiver', () => {
    it('returns the lowest-index pending hop as the expected receiver', () => {
        expect(getExpectedRouteReceiverAccountId(buildShipment())).toBe(HOP_PENDING_ID);
    });

    it('returns null when no pending hop exists', () => {
        const shipment = buildShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_COMPLETED_ID, status: HOP_STATUSES.COMPLETED },
                    { index: 1, type: 'account', account_id: HOP_ACTIVE_ID,    status: HOP_STATUSES.ACTIVE },
                ],
            },
        });
        expect(getExpectedRouteReceiverAccountId(shipment)).toBeNull();
    });

    it('isExpectedRouteReceiver matches the first pending hop only', () => {
        const shipment = buildShipment({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: HOP_ACTIVE_ID,  status: HOP_STATUSES.ACTIVE },
                    { index: 1, type: 'account', account_id: HOP_PENDING_ID, status: HOP_STATUSES.PENDING },
                    { index: 2, type: 'account', account_id: '507f1f77bcf86cd799439010', status: HOP_STATUSES.PENDING },
                ],
            },
        });
        expect(isExpectedRouteReceiver(shipment, HOP_PENDING_ID)).toBe(true);
        expect(isExpectedRouteReceiver(shipment, '507f1f77bcf86cd799439010')).toBe(false);
        expect(isExpectedRouteReceiver(shipment, HOP_ACTIVE_ID)).toBe(false);
    });

    it('isExpectedRouteReceiver returns false for missing accountId', () => {
        expect(isExpectedRouteReceiver(buildShipment(), null)).toBe(false);
    });

    it('isExpectedRouteReceiver returns false when route_chain has no pending hops', () => {
        const shipment = buildShipment({
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: HOP_ACTIVE_ID, status: HOP_STATUSES.ACTIVE }],
            },
        });
        expect(isExpectedRouteReceiver(shipment, HOP_PENDING_ID)).toBe(false);
    });
});

// Future-proofing guards: when location-hop and partner-hop runtime
// ships in a later cut, account-route readers MUST NOT silently accept
// those hops as account hops. The route-plan rules module is the
// authority for typed-hop invariants; these tests pin the same gate
// in the account-route surface that lives in `shipments.route_chain.custody.js`.
describe('shipments.route_chain.custody — non-account hop guards', () => {
    const LOCATION_ID = '507f1f77bcf86cd7994390aa';
    const FUTURE_PARTNER_ID = '507f1f77bcf86cd7994390bb';

    it('does NOT grant account standing from a location hop whose account_id matches', () => {
        const shipment = buildShipment({
            route_chain: {
                hops: [
                    {
                        index: 0,
                        type: 'location',
                        account_id: HOP_PENDING_ID,
                        location_id: LOCATION_ID,
                        status: HOP_STATUSES.PENDING,
                    },
                ],
            },
        });
        expect(hasRouteChainStanding(shipment, HOP_PENDING_ID)).toBe(false);
    });

    it('does NOT grant account standing from a partner hop', () => {
        const shipment = buildShipment({
            route_chain: {
                hops: [
                    {
                        index: 0,
                        type: 'partner',
                        partner_id: FUTURE_PARTNER_ID,
                        status: HOP_STATUSES.PENDING,
                    },
                ],
            },
        });
        // Partner hops carry no account_id, and `hasRouteChainStanding`
        // is account-typed: any random accountId checked against this
        // chain must be false.
        expect(hasRouteChainStanding(shipment, HOP_PENDING_ID)).toBe(false);
        expect(hasRouteChainStanding(shipment, FUTURE_PARTNER_ID)).toBe(false);
    });

    it('does NOT grant standing for cancelled account hops even with matching account_id', () => {
        const shipment = buildShipment({
            route_chain: {
                hops: [
                    {
                        index: 0,
                        type: 'account',
                        account_id: HOP_CANCELLED_ID,
                        status: HOP_STATUSES.CANCELLED,
                    },
                ],
            },
        });
        expect(hasRouteChainStanding(shipment, HOP_CANCELLED_ID)).toBe(false);
    });

    it('getExpectedRouteReceiverAccountId returns null when the next pending hop is a location hop', () => {
        // First-pending overall is the location hop at index 0; the
        // account-route receiver getter must NOT skip past it to the
        // later account hop at index 1.
        const shipment = buildShipment({
            route_chain: {
                hops: [
                    {
                        index: 0,
                        type: 'location',
                        account_id: HOP_PENDING_ID,
                        location_id: LOCATION_ID,
                        status: HOP_STATUSES.PENDING,
                    },
                    {
                        index: 1,
                        type: 'account',
                        account_id: HOP_PENDING_ID,
                        status: HOP_STATUSES.PENDING,
                    },
                ],
            },
        });
        expect(getExpectedRouteReceiverAccountId(shipment)).toBeNull();
    });

    it('getExpectedRouteReceiverAccountId returns null when the next pending hop is a partner hop', () => {
        const shipment = buildShipment({
            route_chain: {
                hops: [
                    {
                        index: 0,
                        type: 'partner',
                        partner_id: FUTURE_PARTNER_ID,
                        status: HOP_STATUSES.PENDING,
                    },
                    {
                        index: 1,
                        type: 'account',
                        account_id: HOP_PENDING_ID,
                        status: HOP_STATUSES.PENDING,
                    },
                ],
            },
        });
        expect(getExpectedRouteReceiverAccountId(shipment)).toBeNull();
    });

    it('getExpectedRouteReceiverAccountId returns the account_id when the next pending hop is account', () => {
        // Lower-index location hop is COMPLETED so it does not block;
        // first pending overall is the account hop at index 1.
        const shipment = buildShipment({
            route_chain: {
                hops: [
                    {
                        index: 0,
                        type: 'location',
                        account_id: HOP_COMPLETED_ID,
                        location_id: LOCATION_ID,
                        status: HOP_STATUSES.COMPLETED,
                    },
                    {
                        index: 1,
                        type: 'account',
                        account_id: HOP_PENDING_ID,
                        status: HOP_STATUSES.PENDING,
                    },
                ],
            },
        });
        expect(getExpectedRouteReceiverAccountId(shipment)).toBe(HOP_PENDING_ID);
    });
});
