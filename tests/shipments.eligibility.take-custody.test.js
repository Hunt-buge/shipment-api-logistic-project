// Unit tests for `isTakeCustodyEligible` — the scanner-only same-account
// driver-to-driver custody substitution predicate. The predicate must
// admit only the structurally meaningful shapes (a driver-to-driver
// custody change inside the current controlling account) and reject
// everything else. It does NOT prove that custody substitution would
// unlock a follow-up action — that proof lives in the scanner via the
// post-custody eligibility check.

const {
    isTakeCustodyEligible,
} = require('../src/modules/shipments/lifecycle/shipments.service.lifecycle.eligibility');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_OTHER = '507f1f77bcf86cd799439999';
const DRIVER_B = '507f1f77bcf86cd799439055'; // scanning user
const DRIVER_A = '507f1f77bcf86cd799439056'; // current holder
const LOCATION_ID = '507f1f77bcf86cd799439060';
const PARTNER_ID = '507f1f77bcf86cd799439701';

function driverRolesFor(userId, accountId) {
    return [
        {
            user_id: userId,
            account_id: accountId,
            role: 'driver',
            is_active: true,
            is_deleted: false,
        },
    ];
}

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        delivery_type: 'to_address',
        current_status: 'out_for_delivery',
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'driver', user_id: DRIVER_A },
        route_chain: { hops: [] },
        ...overrides,
    };
}

describe('isTakeCustodyEligible — positive cases', () => {
    it('admits an out_for_delivery driver-A-held shipment when driver-B has an active driver role on the controlling account', () => {
        const shipment = buildShipment();
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(true);
    });

    it('admits an in_transit driver-A-held shipment when driver-B has an active driver role on the controlling account', () => {
        const shipment = buildShipment({ current_status: 'in_transit' });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(true);
    });
});

describe('isTakeCustodyEligible — status rejection', () => {
    it.each([
        ['awaiting_pickup'],
        ['created'],
        ['delivered'],
        ['ready_for_collection'],
        ['cancelled'],
        ['returned'],
    ])('rejects status %s', (current_status) => {
        const shipment = buildShipment({ current_status });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });
});

describe('isTakeCustodyEligible — holder rejection', () => {
    it('rejects when current_holder is missing', () => {
        const shipment = buildShipment({ current_holder: null });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects when current_holder is an account', () => {
        const shipment = buildShipment({
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
        });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects when current_holder is a location', () => {
        const shipment = buildShipment({
            current_holder: { holder_type: 'location', location_id: LOCATION_ID },
        });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects when current_holder is a partner', () => {
        const shipment = buildShipment({
            current_holder: { holder_type: 'partner', partner_id: PARTNER_ID },
        });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects when current_holder is the recipient', () => {
        const shipment = buildShipment({ current_holder: { holder_type: 'recipient' } });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects when current_holder is the sender', () => {
        const shipment = buildShipment({ current_holder: { holder_type: 'sender' } });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects when current_holder is a driver but has no user_id', () => {
        const shipment = buildShipment({ current_holder: { holder_type: 'driver' } });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects when the scanning user IS the current holder (self-scan)', () => {
        const shipment = buildShipment({
            current_holder: { holder_type: 'driver', user_id: DRIVER_B },
        });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });
});

describe('isTakeCustodyEligible — account rejection', () => {
    it('rejects when the active account is not the current controller', () => {
        const shipment = buildShipment({ current_account_id: ACCOUNT_OTHER });
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });
});

describe('isTakeCustodyEligible — role rejection', () => {
    it('rejects when the scanning user has no driver role on the controlling account', () => {
        const shipment = buildShipment();
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, [])
        ).toBe(false);
    });

    it('rejects when the scanning user has a driver role only on a different account', () => {
        const shipment = buildShipment();
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_OTHER))
        ).toBe(false);
    });

    it('rejects when the driver role on the controlling account is inactive', () => {
        const shipment = buildShipment();
        const roles = driverRolesFor(DRIVER_B, ACCOUNT_A);
        roles[0].is_active = false;
        expect(isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, roles)).toBe(false);
    });

    it('rejects when the driver role on the controlling account is deleted', () => {
        const shipment = buildShipment();
        const roles = driverRolesFor(DRIVER_B, ACCOUNT_A);
        roles[0].is_deleted = true;
        expect(isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, roles)).toBe(false);
    });

    it('rejects when the role on the controlling account is not driver', () => {
        const shipment = buildShipment();
        const roles = driverRolesFor(DRIVER_B, ACCOUNT_A);
        roles[0].role = 'operations';
        expect(isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, roles)).toBe(false);
    });
});

describe('isTakeCustodyEligible — defensive input rejection', () => {
    it('rejects null shipment', () => {
        expect(
            isTakeCustodyEligible(null, ACCOUNT_A, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects missing accountId', () => {
        const shipment = buildShipment();
        expect(
            isTakeCustodyEligible(shipment, null, DRIVER_B, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects missing userId', () => {
        const shipment = buildShipment();
        expect(
            isTakeCustodyEligible(shipment, ACCOUNT_A, null, driverRolesFor(DRIVER_B, ACCOUNT_A))
        ).toBe(false);
    });

    it('rejects missing userRoles', () => {
        const shipment = buildShipment();
        expect(isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, null)).toBe(false);
        expect(isTakeCustodyEligible(shipment, ACCOUNT_A, DRIVER_B, undefined)).toBe(false);
    });
});
