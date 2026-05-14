const {
    ROUTE_HOP_TYPES,
    HOP_STATUS,
    normalizeRoutePlanHops,
    validatePersistedRoutePlanHops,
    compileServiceRouteTemplateHops,
    getFirstPendingHop,
    getActiveHop,
    hasActiveUnresolvedHop,
    isRouteExhausted,
    hasDownstreamPendingHop,
    getExpectedAccountReceiverId,
    getExpectedLocationReceiver,
    getExpectedPartnerReceiverId,
    hasAccountRouteStanding,
    advanceTransferToAccount,
    advanceReceiveFromAccount,
    advanceReportHandover,
    advanceTransferToLocation,
    advanceTransferToPartner,
    advanceOriginReclaim,
} = require('../src/modules/shipments/route_plan/shipments.route_plan.rules');

const A = '507f1f77bcf86cd799400001';
const B = '507f1f77bcf86cd799400002';
const C = '507f1f77bcf86cd799400003';
const L = '507f1f77bcf86cd799400011';
const L2 = '507f1f77bcf86cd799400012';
const P = '507f1f77bcf86cd799400021';
const P2 = '507f1f77bcf86cd799400022';

function pendingAccount(index, account_id) {
    return { index, type: 'account', account_id, status: HOP_STATUS.PENDING };
}
function pendingLocation(index, account_id, location_id) {
    return { index, type: 'location', account_id, location_id, status: HOP_STATUS.PENDING };
}
function pendingPartner(index, partner_id) {
    return { index, type: 'partner', partner_id, status: HOP_STATUS.PENDING };
}
function activeAccount(index, account_id, received_at = null) {
    return { index, type: 'account', account_id, status: HOP_STATUS.ACTIVE, received_at };
}
function completedAccount(index, account_id) {
    return { index, type: 'account', account_id, status: HOP_STATUS.COMPLETED, received_at: new Date('2026-05-12T00:00:00Z') };
}
function cancelledAccount(index, account_id) {
    return { index, type: 'account', account_id, status: HOP_STATUS.CANCELLED };
}

describe('shipments.route_plan.rules — constants', () => {
    it('exposes the three typed hop types', () => {
        expect(ROUTE_HOP_TYPES).toEqual(['account', 'location', 'partner']);
    });
});

describe('shipments.route_plan.rules — normalizeRoutePlanHops', () => {
    it('returns a fresh array (does not mutate input)', () => {
        const input = [pendingAccount(0, A)];
        const result = normalizeRoutePlanHops(input);
        expect(result).not.toBe(input);
        expect(result[0]).not.toBe(input[0]);
    });

    it('preserves only fields valid for an account hop', () => {
        const result = normalizeRoutePlanHops([
            {
                index: 0,
                type: 'account',
                account_id: A,
                status: HOP_STATUS.ACTIVE,
                received_at: new Date('2026-01-01T00:00:00Z'),
                stray_runtime_field: 'should not survive a clone',
            },
        ]);
        expect(result).toEqual([
            {
                index: 0,
                type: 'account',
                account_id: A,
                status: HOP_STATUS.ACTIVE,
                received_at: new Date('2026-01-01T00:00:00Z'),
            },
        ]);
    });

    it('preserves only fields valid for a location hop', () => {
        const result = normalizeRoutePlanHops([
            {
                index: 0,
                type: 'location',
                account_id: A,
                location_id: L,
                status: HOP_STATUS.PENDING,
                received_at: null,
                bogus: 1,
            },
        ]);
        expect(result).toEqual([
            { index: 0, type: 'location', account_id: A, location_id: L, status: 'pending', received_at: null },
        ]);
    });

    it('preserves only fields valid for a partner hop', () => {
        const result = normalizeRoutePlanHops([
            {
                index: 0,
                type: 'partner',
                partner_id: P,
                status: HOP_STATUS.PENDING,
                account_id: 'should not survive',
                location_id: 'should not survive',
            },
        ]);
        expect(result).toEqual([
            { index: 0, type: 'partner', partner_id: P, status: 'pending', received_at: null },
        ]);
    });
});

describe('shipments.route_plan.rules — validatePersistedRoutePlanHops', () => {
    it('accepts a valid account-only chain', () => {
        const hops = [pendingAccount(0, A), pendingAccount(1, B)];
        expect(() => validatePersistedRoutePlanHops(hops)).not.toThrow();
    });

    it('accepts a typed chain with one of each hop type', () => {
        const hops = [
            pendingAccount(0, A),
            pendingLocation(1, B, L),
            pendingPartner(2, P),
        ];
        expect(() => validatePersistedRoutePlanHops(hops)).not.toThrow();
    });

    it('rejects non-array input', () => {
        expect(() => validatePersistedRoutePlanHops(null)).toThrow('shipment_route_plan_hops_invalid');
        expect(() => validatePersistedRoutePlanHops({})).toThrow('shipment_route_plan_hops_invalid');
    });

    it('rejects more hops than the cap', () => {
        const hops = [
            pendingAccount(0, A),
            pendingAccount(1, B),
            pendingAccount(2, C),
            pendingAccount(3, A),
            pendingAccount(4, B),
        ];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hops_too_many');
    });

    it('rejects non-contiguous indexes', () => {
        const hops = [pendingAccount(0, A), pendingAccount(2, B)];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_index_invalid');
    });

    it('rejects duplicate indexes', () => {
        const hops = [pendingAccount(0, A), pendingAccount(0, B)];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_index_invalid');
    });

    it('rejects a hop with an unsupported type', () => {
        const hops = [{ index: 0, type: 'driver', account_id: A, status: 'pending' }];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_type_invalid');
    });

    it('rejects an account hop missing account_id', () => {
        const hops = [{ index: 0, type: 'account', status: 'pending' }];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_account_id_required');
    });

    it('rejects a location hop missing location_id', () => {
        const hops = [{ index: 0, type: 'location', account_id: A, status: 'pending' }];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_location_id_required');
    });

    it('rejects a partner hop missing partner_id', () => {
        const hops = [{ index: 0, type: 'partner', status: 'pending' }];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_partner_id_required');
    });

    it('rejects an account hop carrying a wrong id field (location_id)', () => {
        const hops = [{ index: 0, type: 'account', account_id: A, location_id: L, status: 'pending' }];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_unknown_field');
    });

    it('rejects a partner hop carrying a wrong id field (account_id)', () => {
        const hops = [{ index: 0, type: 'partner', partner_id: P, account_id: A, status: 'pending' }];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_unknown_field');
    });

    it.each(['status_runtime', 'holder', 'current_holder', 'foo'])(
        'rejects an unknown field `%s` on a persisted hop',
        (field) => {
            const hops = [
                {
                    index: 0,
                    type: 'account',
                    account_id: A,
                    status: 'pending',
                    [field]: 'should not be accepted',
                },
            ];
            expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_unknown_field');
        }
    );

    it('rejects an invalid status value', () => {
        const hops = [{ index: 0, type: 'account', account_id: A, status: 'awaiting' }];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_status_invalid');
    });

    it('rejects more than one active hop', () => {
        const hops = [
            activeAccount(0, A),
            activeAccount(1, B),
        ];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_active_singleton_violation');
    });

    it('rejects received_at that is not a Date', () => {
        const hops = [
            {
                index: 0,
                type: 'account',
                account_id: A,
                status: 'active',
                received_at: 'not-a-date',
            },
        ];
        expect(() => validatePersistedRoutePlanHops(hops)).toThrow('shipment_route_plan_hop_received_at_invalid');
    });
});

describe('shipments.route_plan.rules — compileServiceRouteTemplateHops', () => {
    it('customer A → account B compiles to [account A, account B]', () => {
        const { hops } = compileServiceRouteTemplateHops({
            templateHops: [{ index: 0, type: 'account', account_id: B }],
            routeOwnerAccountId: A,
            originAccountId: 'cust-1',
            isCustomerOrigin: true,
        });
        expect(hops).toEqual([
            { index: 0, type: 'account', account_id: A, status: 'pending' },
            { index: 1, type: 'account', account_id: B, status: 'pending' },
        ]);
        expect(hops.every((h) => h.received_at === undefined)).toBe(true);
    });

    it('customer A → location L compiles to [account A, location L]', () => {
        const { hops } = compileServiceRouteTemplateHops({
            templateHops: [{ index: 0, type: 'location', account_id: B, location_id: L }],
            routeOwnerAccountId: A,
            originAccountId: 'cust-1',
            isCustomerOrigin: true,
        });
        expect(hops).toEqual([
            { index: 0, type: 'account', account_id: A, status: 'pending' },
            { index: 1, type: 'location', account_id: B, location_id: L, status: 'pending' },
        ]);
    });

    it('customer A → partner P compiles to [account A, partner P]', () => {
        const { hops } = compileServiceRouteTemplateHops({
            templateHops: [{ index: 0, type: 'partner', partner_id: P }],
            routeOwnerAccountId: A,
            originAccountId: 'cust-1',
            isCustomerOrigin: true,
        });
        expect(hops).toEqual([
            { index: 0, type: 'account', account_id: A, status: 'pending' },
            { index: 1, type: 'partner', partner_id: P, status: 'pending' },
        ]);
    });

    it('logistics A → account B compiles to [account B] (no owner duplication)', () => {
        const { hops } = compileServiceRouteTemplateHops({
            templateHops: [{ index: 0, type: 'account', account_id: B }],
            routeOwnerAccountId: A,
            originAccountId: A,
            isCustomerOrigin: false,
        });
        expect(hops).toEqual([
            { index: 0, type: 'account', account_id: B, status: 'pending' },
        ]);
    });

    it('logistics A → location L compiles to [location L]', () => {
        const { hops } = compileServiceRouteTemplateHops({
            templateHops: [{ index: 0, type: 'location', account_id: B, location_id: L }],
            routeOwnerAccountId: A,
            originAccountId: A,
            isCustomerOrigin: false,
        });
        expect(hops).toEqual([
            { index: 0, type: 'location', account_id: B, location_id: L, status: 'pending' },
        ]);
    });

    it('logistics A → partner P compiles to [partner P]', () => {
        const { hops } = compileServiceRouteTemplateHops({
            templateHops: [{ index: 0, type: 'partner', partner_id: P }],
            routeOwnerAccountId: A,
            originAccountId: A,
            isCustomerOrigin: false,
        });
        expect(hops).toEqual([
            { index: 0, type: 'partner', partner_id: P, status: 'pending' },
        ]);
    });

    it('rewrites template indexes to contiguous 0..N-1', () => {
        const { hops } = compileServiceRouteTemplateHops({
            templateHops: [
                { index: 10, type: 'account', account_id: B },
                { index: 22, type: 'partner', partner_id: P },
            ],
            routeOwnerAccountId: A,
            originAccountId: A,
            isCustomerOrigin: false,
        });
        expect(hops.map((h) => h.index)).toEqual([0, 1]);
    });

    it('rejects when the post-customer-prepend total exceeds the hop cap', () => {
        const templateHops = [
            { index: 0, type: 'account', account_id: B },
            { index: 1, type: 'account', account_id: C },
            { index: 2, type: 'account', account_id: A },
            { index: 3, type: 'account', account_id: B },
        ];
        // customer prepend → 5 hops total
        expect(() =>
            compileServiceRouteTemplateHops({
                templateHops,
                routeOwnerAccountId: A,
                originAccountId: 'cust-1',
                isCustomerOrigin: true,
            })
        ).toThrow('shipment_route_plan_hops_too_many');
    });

    it('rejects an account template hop missing account_id', () => {
        expect(() =>
            compileServiceRouteTemplateHops({
                templateHops: [{ index: 0, type: 'account' }],
                routeOwnerAccountId: A,
                originAccountId: A,
                isCustomerOrigin: false,
            })
        ).toThrow('shipment_route_plan_hop_account_id_required');
    });

    it('rejects a location template hop missing account_id', () => {
        expect(() =>
            compileServiceRouteTemplateHops({
                templateHops: [{ index: 0, type: 'location', location_id: L }],
                routeOwnerAccountId: A,
                originAccountId: A,
                isCustomerOrigin: false,
            })
        ).toThrow('shipment_route_plan_hop_account_id_required');
    });

    it('rejects a location template hop missing location_id', () => {
        expect(() =>
            compileServiceRouteTemplateHops({
                templateHops: [{ index: 0, type: 'location', account_id: B }],
                routeOwnerAccountId: A,
                originAccountId: A,
                isCustomerOrigin: false,
            })
        ).toThrow('shipment_route_plan_hop_location_id_required');
    });

    it('rejects a partner template hop missing partner_id', () => {
        expect(() =>
            compileServiceRouteTemplateHops({
                templateHops: [{ index: 0, type: 'partner' }],
                routeOwnerAccountId: A,
                originAccountId: A,
                isCustomerOrigin: false,
            })
        ).toThrow('shipment_route_plan_hop_partner_id_required');
    });

    it('rejects an unsupported template hop type', () => {
        expect(() =>
            compileServiceRouteTemplateHops({
                templateHops: [{ index: 0, type: 'driver', account_id: B }],
                routeOwnerAccountId: A,
                originAccountId: A,
                isCustomerOrigin: false,
            })
        ).toThrow('shipment_route_plan_hop_type_invalid');
    });

    it('allows up to MAX hops in logistics-origin compile (no prepend)', () => {
        const templateHops = [
            { index: 0, type: 'account', account_id: B },
            { index: 1, type: 'account', account_id: C },
            { index: 2, type: 'account', account_id: A },
            { index: 3, type: 'account', account_id: B },
        ];
        const { hops } = compileServiceRouteTemplateHops({
            templateHops,
            routeOwnerAccountId: A,
            originAccountId: A,
            isCustomerOrigin: false,
        });
        expect(hops).toHaveLength(4);
    });
});

describe('shipments.route_plan.rules — route state queries', () => {
    it('getFirstPendingHop returns the lowest-index pending non-cancelled hop', () => {
        const chain = {
            hops: [
                cancelledAccount(0, A),
                pendingAccount(1, B),
                pendingAccount(2, C),
            ],
        };
        expect(getFirstPendingHop(chain).account_id).toBe(B);
    });

    it('getActiveHop returns the active hop or null', () => {
        expect(getActiveHop({ hops: [pendingAccount(0, A)] })).toBeNull();
        expect(getActiveHop({ hops: [activeAccount(0, A)] }).account_id).toBe(A);
    });

    it('hasActiveUnresolvedHop is true only for active+received_at-null', () => {
        expect(hasActiveUnresolvedHop({ hops: [activeAccount(0, A, null)] })).toBe(true);
        expect(
            hasActiveUnresolvedHop({ hops: [activeAccount(0, A, new Date('2026-05-12T00:00:00Z'))] })
        ).toBe(false);
        expect(hasActiveUnresolvedHop({ hops: [pendingAccount(0, A)] })).toBe(false);
    });

    it('isRouteExhausted true: empty chain', () => {
        expect(isRouteExhausted({ hops: [] })).toBe(true);
    });

    it('isRouteExhausted true: only completed/cancelled hops', () => {
        expect(
            isRouteExhausted({ hops: [completedAccount(0, A), cancelledAccount(1, B)] })
        ).toBe(true);
    });

    it('isRouteExhausted true: only an active+received_at hop and no pending', () => {
        expect(
            isRouteExhausted({ hops: [activeAccount(0, A, new Date('2026-05-12T00:00:00Z'))] })
        ).toBe(true);
    });

    it('isRouteExhausted false: pending hop remains', () => {
        expect(isRouteExhausted({ hops: [pendingAccount(0, A)] })).toBe(false);
    });

    it('isRouteExhausted false: active-unresolved hop remains', () => {
        expect(isRouteExhausted({ hops: [activeAccount(0, A, null)] })).toBe(false);
    });
});

describe('shipments.route_plan.rules — hasDownstreamPendingHop', () => {
    it('false: empty chain', () => {
        expect(hasDownstreamPendingHop({ hops: [] })).toBe(false);
    });

    it('false: only completed/cancelled hops', () => {
        expect(
            hasDownstreamPendingHop({ hops: [completedAccount(0, A), cancelledAccount(1, B)] })
        ).toBe(false);
    });

    it('false: a single active account hop with received_at=null and no pending downstream', () => {
        // Admin-receipt audit pending on the CURRENT active hop is
        // NOT a downstream physical step. Driver no-reliance reads
        // this predicate; admin receipt is gated separately.
        expect(
            hasDownstreamPendingHop({ hops: [activeAccount(0, A, null)] })
        ).toBe(false);
    });

    it('false: a single active location hop after transfer_to_location (received_at=null, no downstream)', () => {
        // Location hops never get `received_at` stamped. The parcel
        // IS at the location; nothing physically downstream remains.
        expect(
            hasDownstreamPendingHop({
                hops: [
                    completedAccount(0, A),
                    { index: 1, type: 'location', account_id: B, location_id: L, status: HOP_STATUS.ACTIVE, received_at: null },
                ],
            })
        ).toBe(false);
    });

    it('true: pending account hop exists with no active hop', () => {
        expect(hasDownstreamPendingHop({ hops: [pendingAccount(0, A)] })).toBe(true);
    });

    it('true: pending hop strictly downstream of the active hop', () => {
        const chain = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingAccount(1, B),
            ],
        };
        expect(hasDownstreamPendingHop(chain)).toBe(true);
    });

    it('true: pending location hop downstream of an active+received_at=null account hop (no-reliance + downstream-hop)', () => {
        // Even with admin receipt pending on the current active hop,
        // the existence of ANY pending downstream hop blocks the
        // final-mile rule.
        const chain = {
            hops: [
                activeAccount(0, A, null),
                pendingLocation(1, A, L),
            ],
        };
        expect(hasDownstreamPendingHop(chain)).toBe(true);
    });

    it('false: cancelled hops at higher indexes do not count as downstream', () => {
        const chain = {
            hops: [
                activeAccount(0, A, null),
                cancelledAccount(1, B),
            ],
        };
        expect(hasDownstreamPendingHop(chain)).toBe(false);
    });

    it('false: a pending hop at a stable index <= the active hop is not downstream (defense against malformed routes)', () => {
        // The "current route position" is the active hop's stable
        // index. A pending hop at a smaller index belongs to a route
        // history step the parcel has already passed; it must not
        // count as downstream.
        const chain = {
            hops: [
                pendingAccount(0, A),
                activeAccount(1, B, null),
            ],
        };
        expect(hasDownstreamPendingHop(chain)).toBe(false);
    });
});

describe('shipments.route_plan.rules — expected receiver getters', () => {
    it('getExpectedAccountReceiverId returns account_id when next pending hop is account', () => {
        const chain = { hops: [pendingAccount(0, A), pendingPartner(1, P)] };
        expect(getExpectedAccountReceiverId(chain)).toBe(A);
        expect(getExpectedLocationReceiver(chain)).toBeNull();
        expect(getExpectedPartnerReceiverId(chain)).toBeNull();
    });

    it('getExpectedLocationReceiver returns {account_id, location_id} when next pending hop is location', () => {
        const chain = { hops: [pendingLocation(0, A, L), pendingAccount(1, B)] };
        expect(getExpectedLocationReceiver(chain)).toEqual({ account_id: A, location_id: L });
        expect(getExpectedAccountReceiverId(chain)).toBeNull();
        expect(getExpectedPartnerReceiverId(chain)).toBeNull();
    });

    it('getExpectedPartnerReceiverId returns partner_id when next pending hop is partner', () => {
        const chain = { hops: [pendingPartner(0, P), pendingAccount(1, A)] };
        expect(getExpectedPartnerReceiverId(chain)).toBe(P);
        expect(getExpectedAccountReceiverId(chain)).toBeNull();
        expect(getExpectedLocationReceiver(chain)).toBeNull();
    });

    it('all expected-receiver getters return null when no non-cancelled pending hop exists', () => {
        const chain = { hops: [completedAccount(0, A), cancelledAccount(1, B)] };
        expect(getExpectedAccountReceiverId(chain)).toBeNull();
        expect(getExpectedLocationReceiver(chain)).toBeNull();
        expect(getExpectedPartnerReceiverId(chain)).toBeNull();
    });
});

describe('shipments.route_plan.rules — hasAccountRouteStanding', () => {
    it('grants standing for non-cancelled account hops', () => {
        const chain = { hops: [pendingAccount(0, A), pendingAccount(1, B)] };
        expect(hasAccountRouteStanding(chain, A)).toBe(true);
        expect(hasAccountRouteStanding(chain, B)).toBe(true);
    });

    it('does NOT grant standing from a location hop whose account_id matches', () => {
        const chain = { hops: [pendingLocation(0, A, L)] };
        expect(hasAccountRouteStanding(chain, A)).toBe(false);
    });

    it('does NOT grant standing from a partner hop', () => {
        const chain = { hops: [pendingPartner(0, P)] };
        expect(hasAccountRouteStanding(chain, P)).toBe(false);
    });

    it('does NOT grant standing for cancelled account hops', () => {
        const chain = { hops: [cancelledAccount(0, A)] };
        expect(hasAccountRouteStanding(chain, A)).toBe(false);
    });

    it('grants standing for completed account hops (history)', () => {
        const chain = { hops: [completedAccount(0, A)] };
        expect(hasAccountRouteStanding(chain, A)).toBe(true);
    });

    it('returns false when accountId is missing', () => {
        const chain = { hops: [pendingAccount(0, A)] };
        expect(hasAccountRouteStanding(chain, null)).toBe(false);
        expect(hasAccountRouteStanding(chain, undefined)).toBe(false);
    });
});

describe('shipments.route_plan.rules — advanceTransferToAccount', () => {
    it('activates the receiver and completes the sender on paired transfer', () => {
        const before = {
            hops: [activeAccount(0, A, new Date('2026-05-12T00:00:00Z')), pendingAccount(1, B)],
        };
        const { hops } = advanceTransferToAccount(before, { fromAccountId: A, toAccountId: B });
        expect(hops[0].status).toBe('completed');
        expect(hops[1].status).toBe('active');
    });

    it('does not skip an earlier pending location hop to activate a later account hop', () => {
        // First pending overall is the location hop at index 1; the
        // action must no-op until the location step is processed.
        const before = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingLocation(1, B, L),
                pendingAccount(2, B),
            ],
        };
        const { hops } = advanceTransferToAccount(before, { fromAccountId: A, toAccountId: B });
        expect(hops[0].status).toBe('active'); // active sender NOT completed
        expect(hops[1].status).toBe('pending');
        expect(hops[2].status).toBe('pending');
    });

    it('does not skip an earlier pending partner hop to activate a later account hop', () => {
        const before = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingPartner(1, P),
                pendingAccount(2, B),
            ],
        };
        const { hops } = advanceTransferToAccount(before, { fromAccountId: A, toAccountId: B });
        expect(hops[0].status).toBe('active');
        expect(hops[1].status).toBe('pending');
        expect(hops[2].status).toBe('pending');
    });

    it('does not skip an earlier pending account hop for a different account', () => {
        // First pending is account B at index 1; called with toAccountId C
        // must no-op rather than skip past B.
        const before = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingAccount(1, B),
                pendingAccount(2, C),
            ],
        };
        const { hops } = advanceTransferToAccount(before, { fromAccountId: A, toAccountId: C });
        expect(hops[0].status).toBe('active');
        expect(hops[1].status).toBe('pending');
        expect(hops[2].status).toBe('pending');
    });

    it('is idempotent when the receiver is already active', () => {
        const before = {
            hops: [completedAccount(0, A), activeAccount(1, B, null)],
        };
        const { hops } = advanceTransferToAccount(before, { fromAccountId: A, toAccountId: B });
        expect(hops.map((h) => h.status)).toEqual(['completed', 'active']);
    });

    it('does not complete the sender when no pending receiver exists', () => {
        const before = { hops: [activeAccount(0, A, null)] };
        const { hops } = advanceTransferToAccount(before, { fromAccountId: A, toAccountId: B });
        expect(hops[0].status).toBe('active');
    });
});

describe('shipments.route_plan.rules — advanceReceiveFromAccount', () => {
    it('Path A: stamps received_at on the active account hop', () => {
        const before = { hops: [activeAccount(0, A, null)] };
        const { hops } = advanceReceiveFromAccount(before, {
            accountId: A,
            receivedAt: new Date('2026-05-12T00:00:00Z'),
        });
        expect(hops[0].status).toBe('active');
        expect(hops[0].received_at).toEqual(new Date('2026-05-12T00:00:00Z'));
    });

    it('Path A: idempotent when received_at already set', () => {
        const stamp = new Date('2026-05-12T00:00:00Z');
        const before = { hops: [activeAccount(0, A, stamp)] };
        const { hops } = advanceReceiveFromAccount(before, {
            accountId: A,
            receivedAt: new Date('2026-06-01T00:00:00Z'),
        });
        expect(hops[0].received_at).toEqual(stamp);
    });

    it('Path B: activates and stamps the first pending account hop when no active hop exists', () => {
        const before = { hops: [pendingAccount(0, A), pendingAccount(1, B)] };
        const { hops } = advanceReceiveFromAccount(before, {
            accountId: A,
            receivedAt: new Date('2026-05-12T00:00:00Z'),
        });
        expect(hops[0].status).toBe('active');
        expect(hops[0].received_at).toEqual(new Date('2026-05-12T00:00:00Z'));
        expect(hops[1].status).toBe('pending');
    });

    it('Path B: rejects when the matching account hop is not the first pending', () => {
        const before = { hops: [pendingAccount(0, A), pendingAccount(1, B)] };
        const { hops } = advanceReceiveFromAccount(before, {
            accountId: B,
            receivedAt: new Date('2026-05-12T00:00:00Z'),
        });
        // No change: A is still the first pending hop.
        expect(hops[0].status).toBe('pending');
        expect(hops[1].status).toBe('pending');
    });

    it('Path B: does not activate when another active hop exists in the chain', () => {
        const before = {
            hops: [activeAccount(0, A, null), pendingAccount(1, B)],
        };
        const { hops } = advanceReceiveFromAccount(before, {
            accountId: B,
            receivedAt: new Date('2026-05-12T00:00:00Z'),
        });
        expect(hops[0].status).toBe('active');
        expect(hops[1].status).toBe('pending');
    });

    it('Path B: does not activate when first pending is a non-account hop', () => {
        const before = {
            hops: [pendingLocation(0, A, L), pendingAccount(1, B)],
        };
        const { hops } = advanceReceiveFromAccount(before, {
            accountId: B,
            receivedAt: new Date('2026-05-12T00:00:00Z'),
        });
        expect(hops[0].status).toBe('pending');
        expect(hops[1].status).toBe('pending');
    });
});

describe('shipments.route_plan.rules — advanceReportHandover', () => {
    it('account → location: completes account hop, activates next location hop', () => {
        const before = {
            hops: [activeAccount(0, A, null), pendingLocation(1, A, L)],
        };
        const { hops, advanced } = advanceReportHandover(before);
        expect(advanced).toBe(true);
        expect(hops[0].status).toBe('completed');
        expect(hops[0].received_at).toBeNull();
        expect(hops[1].status).toBe('active');
    });

    it('location → partner: completes location hop, activates next partner hop', () => {
        const before = {
            hops: [
                completedAccount(0, A),
                { index: 1, type: 'location', account_id: A, location_id: L, status: 'active', received_at: null },
                pendingPartner(2, P),
            ],
        };
        const { hops, advanced } = advanceReportHandover(before);
        expect(advanced).toBe(true);
        expect(hops[1].status).toBe('completed');
        expect(hops[1].received_at).toBeNull();
        expect(hops[2].status).toBe('active');
    });

    it('terminal partner with nothing downstream: advanced=false, no state change', () => {
        const before = {
            hops: [
                completedAccount(0, A),
                { index: 1, type: 'partner', partner_id: P, status: 'active', received_at: null },
            ],
        };
        const { hops, advanced } = advanceReportHandover(before);
        expect(advanced).toBe(false);
        expect(hops[1].status).toBe('active');
    });

    it('no active-unresolved hop: advanced=false', () => {
        const before = { hops: [pendingAccount(0, A)] };
        const { advanced } = advanceReportHandover(before);
        expect(advanced).toBe(false);
    });
});

describe('shipments.route_plan.rules — advanceTransferToLocation', () => {
    it('activates the matching pending location hop and completes the active account hop', () => {
        const before = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingLocation(1, A, L),
            ],
        };
        const { hops } = advanceTransferToLocation(before, { locationId: L });
        expect(hops[0].status).toBe('completed');
        expect(hops[1].status).toBe('active');
    });

    it('is idempotent when the matching location hop is already active', () => {
        const before = {
            hops: [
                completedAccount(0, A),
                { index: 1, type: 'location', account_id: A, location_id: L, status: 'active', received_at: null },
            ],
        };
        const { hops } = advanceTransferToLocation(before, { locationId: L });
        expect(hops[1].status).toBe('active');
    });

    it('does not activate a partner hop even if its index matches', () => {
        const before = {
            hops: [
                activeAccount(0, A, null),
                pendingPartner(1, P),
            ],
        };
        const { hops } = advanceTransferToLocation(before, { locationId: L });
        expect(hops[0].status).toBe('active');
        expect(hops[1].status).toBe('pending');
    });

    it('does not skip an earlier pending location hop to activate a later one', () => {
        const before = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingLocation(1, A, L),
                pendingLocation(2, B, L2),
            ],
        };
        const { hops } = advanceTransferToLocation(before, { locationId: L2 });
        // First pending overall is L at index 1; the call must no-op.
        expect(hops[0].status).toBe('active');
        expect(hops[1].status).toBe('pending');
        expect(hops[2].status).toBe('pending');
    });

    it('does not skip an earlier pending account hop to activate a later location hop', () => {
        const before = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingAccount(1, B),
                pendingLocation(2, B, L),
            ],
        };
        const { hops } = advanceTransferToLocation(before, { locationId: L });
        expect(hops[0].status).toBe('active');
        expect(hops[1].status).toBe('pending');
        expect(hops[2].status).toBe('pending');
    });
});

describe('shipments.route_plan.rules — advanceTransferToPartner', () => {
    it('activates the matching pending partner hop and completes the active hop', () => {
        const before = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingPartner(1, P),
            ],
        };
        const { hops } = advanceTransferToPartner(before, { partnerId: P });
        expect(hops[0].status).toBe('completed');
        expect(hops[1].status).toBe('active');
    });

    it('does not activate an account or location hop', () => {
        const before = {
            hops: [activeAccount(0, A, null), pendingAccount(1, B)],
        };
        const { hops } = advanceTransferToPartner(before, { partnerId: P });
        expect(hops[0].status).toBe('active');
        expect(hops[1].status).toBe('pending');
    });

    it('does not skip an earlier pending partner hop to activate a later one', () => {
        const before = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingPartner(1, P),
                pendingPartner(2, P2),
            ],
        };
        const { hops } = advanceTransferToPartner(before, { partnerId: P2 });
        expect(hops[0].status).toBe('active');
        expect(hops[1].status).toBe('pending');
        expect(hops[2].status).toBe('pending');
    });

    it('does not skip an earlier pending account hop to activate a partner hop', () => {
        const before = {
            hops: [
                activeAccount(0, A, new Date('2026-05-12T00:00:00Z')),
                pendingAccount(1, B),
                pendingPartner(2, P),
            ],
        };
        const { hops } = advanceTransferToPartner(before, { partnerId: P });
        expect(hops[0].status).toBe('active');
        expect(hops[1].status).toBe('pending');
        expect(hops[2].status).toBe('pending');
    });
});

describe('shipments.route_plan.rules — advanceOriginReclaim', () => {
    it('completes an active+received_at account hop for the previous controller', () => {
        const before = {
            hops: [activeAccount(0, A, new Date('2026-05-12T00:00:00Z'))],
        };
        const { hops, mutated } = advanceOriginReclaim(before, { previousControllerAccountId: A });
        expect(mutated).toBe(true);
        expect(hops[0].status).toBe('completed');
        expect(hops[0].received_at).toEqual(new Date('2026-05-12T00:00:00Z'));
    });

    it('ignores an active+received_at LOCATION hop matching the previous controller account_id', () => {
        const before = {
            hops: [
                {
                    index: 0,
                    type: 'location',
                    account_id: A,
                    location_id: L,
                    status: 'active',
                    received_at: new Date('2026-05-12T00:00:00Z'),
                },
            ],
        };
        const { hops, mutated } = advanceOriginReclaim(before, { previousControllerAccountId: A });
        expect(mutated).toBe(false);
        expect(hops[0].status).toBe('active');
    });

    it('ignores partner hops entirely', () => {
        const before = {
            hops: [
                {
                    index: 0,
                    type: 'partner',
                    partner_id: P,
                    status: 'active',
                    received_at: new Date('2026-05-12T00:00:00Z'),
                },
            ],
        };
        const { hops, mutated } = advanceOriginReclaim(before, { previousControllerAccountId: A });
        expect(mutated).toBe(false);
        expect(hops[0].status).toBe('active');
    });

    it('ignores an active account hop without received_at', () => {
        const before = { hops: [activeAccount(0, A, null)] };
        const { mutated } = advanceOriginReclaim(before, { previousControllerAccountId: A });
        expect(mutated).toBe(false);
    });

    it('is a no-op when previousControllerAccountId is missing', () => {
        const before = { hops: [activeAccount(0, A, new Date('2026-05-12T00:00:00Z'))] };
        const { mutated } = advanceOriginReclaim(before, {});
        expect(mutated).toBe(false);
    });
});
