// Logistics workspace read-model owner.
//
// Concerns:
//  1. Standing parity + fail-closed: proven through the REAL repository
//     (`buildListQuery`) behind a mocked ShipmentsModel.
//  2. V1 derived read model: bucket classification, queue state,
//     attention, display-safe redacted rows, backend EN/AR labels.
//  3. Authoritative task descriptors from the REAL
//     `resolveShipmentNextAction` cascade (no mock), production-safe
//     counts, and completed window/cap hardening.
//
// The next-action resolver is intentionally NOT mocked: the workspace
// must surface exactly what the existing cascade returns. Fixture shapes
// mirror those proven in tests/shipments.detail-view.next-action.integration.test.js.

jest.mock('../src/modules/shipments/shipments.model', () => ({
  find: jest.fn(),
  countDocuments: jest.fn(),
}));

const ShipmentsModel = require('../src/modules/shipments/shipments.model');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const {
  getLogisticsWorkspace,
} = require('../src/modules/shipments/workspace/shipments.workspace.logistics');
const { mapReadableMessage } = require('../src/utils/responseMessages');
const { messageKeys } = require('../src/config/messageKeys');

const ACTIVE = 'acct_active';
const OTHER = 'acct_other';
const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT = new Date(Date.now() - 1 * DAY_MS);
const STALE = new Date(Date.now() - 60 * DAY_MS);

function buildContext(overrides = {}) {
  return {
    account: { _id: ACTIVE, account_type: 'logistics', is_active: true },
    user: { user_id: 'user_1' },
    activeMembership: { role: 'admin' },
    userRoles: [],
    locale: 'en',
    ...overrides,
  };
}

const EMPTY_ENVELOPE = {
  buckets: { incoming: [], at_facility: [], on_route: [], last_mile: [], completed: [] },
  bucket_options: [
    {
      key: 'incoming',
      label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketIncoming, 'en'),
    },
    {
      key: 'at_facility',
      label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketAtFacility, 'en'),
    },
    {
      key: 'on_route',
      label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketOnRoute, 'en'),
    },
    {
      key: 'last_mile',
      label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketLastMile, 'en'),
    },
    {
      key: 'completed',
      label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketCompleted, 'en'),
    },
  ],
  counts: { incoming: 0, at_facility: 0, on_route: 0, last_mile: 0, completed: 0 },
};

// --- Minimal Mongo query interpreter (same operators buildListQuery
// uses). Mirrors tests/shipments.list-scoping-results.test.js.
function getNested(doc, path) {
  return path.split('.').reduce((cur, key) => (cur != null ? cur[key] : undefined), doc);
}
function matchSubdoc(subdoc, criteria) {
  return Object.entries(criteria).every(([key, value]) => matchValue(subdoc[key], value));
}
function matchValue(actual, expected) {
  if (expected !== null && typeof expected === 'object') {
    if ('$in' in expected) return expected.$in.includes(actual);
    if ('$ne' in expected) return actual !== expected.$ne;
    if ('$elemMatch' in expected) {
      return Array.isArray(actual) && actual.some((el) => matchSubdoc(el, expected.$elemMatch));
    }
  }
  if (expected === null || actual === null || actual === undefined) {
    return actual === expected;
  }
  return String(actual) === String(expected);
}
function matchDoc(doc, query) {
  return Object.entries(query).every(([key, value]) => {
    if (key === '$or') return value.some((sub) => matchDoc(doc, sub));
    if (key === '$and') return value.every((sub) => matchDoc(doc, sub));
    const actual = key.includes('.') ? getNested(doc, key) : doc[key];
    return matchValue(actual, value);
  });
}
function installFixtures(fixtures) {
  ShipmentsModel.find.mockImplementation((query) => {
    const matched = fixtures.filter((doc) => matchDoc(doc, query));
    const chain = {
      sort() {
        return chain;
      },
      skip() {
        return chain;
      },
      limit() {
        return chain;
      },
      populate() {
        return chain;
      },
      lean() {
        return Promise.resolve(matched);
      },
    };
    return chain;
  });
  ShipmentsModel.countDocuments.mockImplementation((query) =>
    Promise.resolve(fixtures.filter((doc) => matchDoc(doc, query)).length),
  );
}
function makeShipment(overrides) {
  return {
    _id: overrides._id,
    tracking_id: `${overrides._id}-trk`,
    package_count: 1,
    origin_account_id: overrides.origin_account_id || OTHER,
    current_account_id: overrides.current_account_id || OTHER,
    route_chain: overrides.route_chain || { hops: [] },
    current_holder: overrides.current_holder || {
      holder_type: 'account',
      account_id: { _id: OTHER, name: 'Other Co' },
    },
    from_city_id: overrides.from_city_id,
    to_city_id: overrides.to_city_id,
    sender: overrides.sender,
    recipient: overrides.recipient,
    current_status: overrides.current_status,
    delivery_type: overrides.delivery_type,
    collection_location_id: overrides.collection_location_id ?? null,
    partner_id: overrides.partner_id ?? null,
    created_at: overrides.created_at || new Date('2026-01-01T00:00:00Z'),
    last_event_at: overrides.last_event_at || null,
    ...overrides,
  };
}

function allRows(result) {
  return [
    ...result.buckets.incoming,
    ...result.buckets.at_facility,
    ...result.buckets.on_route,
    ...result.buckets.last_mile,
    ...result.buckets.completed,
  ];
}

// Proven resolver shapes (mirror the next-action integration suite),
// with ACTIVE substituted as the active workspace account.
function receiptPendingLastMileShipment(id) {
  return makeShipment({
    _id: id,
    current_status: 'ready_for_collection',
    delivery_type: 'collection_location',
    origin_account_id: OTHER,
    current_account_id: ACTIVE,
    current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
    route_chain: {
      hops: [
        { index: 0, type: 'account', account_id: ACTIVE, status: 'active', received_at: null },
      ],
    },
    sender: { name: 'S' },
    recipient: { name: 'R' },
    last_event_at: RECENT,
  });
}
function confirmedReadyForCollectionShipment(id) {
  return makeShipment({
    _id: id,
    current_status: 'ready_for_collection',
    delivery_type: 'collection_location',
    origin_account_id: ACTIVE,
    current_account_id: ACTIVE,
    current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
    route_chain: {
      hops: [
        { index: 0, type: 'account', account_id: ACTIVE, status: 'active', received_at: RECENT },
      ],
    },
    collection_location_id: 'loc_pickup',
    last_event_at: RECENT,
  });
}
function atFacilityReportDeliveredShipment(id) {
  return makeShipment({
    _id: id,
    current_status: 'in_transit',
    delivery_type: 'to_address',
    origin_account_id: OTHER,
    current_account_id: ACTIVE,
    current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
    route_chain: {
      hops: [
        { index: 0, type: 'account', account_id: ACTIVE, status: 'active', received_at: RECENT },
      ],
    },
    collection_location_id: null,
    last_event_at: RECENT,
  });
}
function terminalDeliveredShipment(id, lastEventAt = RECENT) {
  return makeShipment({
    _id: id,
    current_status: 'delivered',
    delivery_type: 'to_address',
    origin_account_id: ACTIVE,
    current_account_id: ACTIVE,
    current_holder: { holder_type: 'recipient' },
    route_chain: {
      hops: [
        { index: 0, type: 'account', account_id: ACTIVE, status: 'completed', received_at: STALE },
      ],
    },
    last_event_at: lastEventAt,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('getLogisticsWorkspace — fail closed', () => {
  it('throws not_eligible when active account is missing', async () => {
    await expect(getLogisticsWorkspace(buildContext({ account: null }))).rejects.toThrow(
      'shipment_logistics_workspace_not_eligible',
    );
  });
  it('throws not_eligible when account has no _id', async () => {
    await expect(getLogisticsWorkspace(buildContext({ account: {} }))).rejects.toThrow(
      'shipment_logistics_workspace_not_eligible',
    );
  });
  it('throws not_eligible when user is missing', async () => {
    await expect(getLogisticsWorkspace(buildContext({ user: null }))).rejects.toThrow(
      'shipment_logistics_workspace_not_eligible',
    );
  });
  it('throws not_eligible for a non-logistics (customer) account', async () => {
    await expect(
      getLogisticsWorkspace(
        buildContext({ account: { _id: ACTIVE, account_type: 'customer', is_active: true } }),
      ),
    ).rejects.toThrow('shipment_logistics_workspace_not_eligible');
  });
  it('throws not_eligible for an operator account', async () => {
    await expect(
      getLogisticsWorkspace(
        buildContext({ account: { _id: ACTIVE, account_type: 'operator', is_active: true } }),
      ),
    ).rejects.toThrow('shipment_logistics_workspace_not_eligible');
  });
  it('throws not_eligible for an inactive logistics account', async () => {
    await expect(
      getLogisticsWorkspace(
        buildContext({ account: { _id: ACTIVE, account_type: 'logistics', is_active: false } }),
      ),
    ).rejects.toThrow('shipment_logistics_workspace_not_eligible');
  });
  it('throws role_invalid for a driver role', async () => {
    await expect(
      getLogisticsWorkspace(buildContext({ activeMembership: { role: 'driver' } })),
    ).rejects.toThrow('shipment_logistics_workspace_role_invalid');
  });
  it('throws role_invalid when membership/role is absent', async () => {
    await expect(getLogisticsWorkspace(buildContext({ activeMembership: null }))).rejects.toThrow(
      'shipment_logistics_workspace_role_invalid',
    );
  });
  it('does not touch the repository when failing closed', async () => {
    const spy = jest.spyOn(shipmentsRepository, 'listShipments');
    await expect(getLogisticsWorkspace(buildContext({ account: null }))).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('getLogisticsWorkspace — stable empty envelope', () => {
  beforeEach(() => installFixtures([]));
  it('empty candidate set still returns five empty buckets and zero counts (admin)', async () => {
    expect(
      await getLogisticsWorkspace(buildContext({ activeMembership: { role: 'admin' } })),
    ).toEqual(EMPTY_ENVELOPE);
  });
  it('returns the same stable envelope for operations', async () => {
    expect(
      await getLogisticsWorkspace(buildContext({ activeMembership: { role: 'operations' } })),
    ).toEqual(EMPTY_ENVELOPE);
  });
});

describe('getLogisticsWorkspace — standing-scoped candidate load', () => {
  it('loads the FULL scoped set via the uncapped helper, not the capped list page', async () => {
    const full = jest
      .spyOn(shipmentsRepository, 'listAllShipmentsForVisibilityScope')
      .mockResolvedValue([]);
    const paged = jest.spyOn(shipmentsRepository, 'listShipments');
    await getLogisticsWorkspace(buildContext());
    // Standing input is only the active account; no cap/limit/skip.
    expect(full).toHaveBeenCalledTimes(1);
    expect(full.mock.calls[0][0]).toEqual({ visibility_account_id: ACTIVE });
    // The 200-row paginated list path is NOT used for the read model.
    expect(paged).not.toHaveBeenCalled();
    full.mockRestore();
    paged.mockRestore();
  });

  it('the uncapped helper reuses buildListQuery standing: origin / current / non-cancelled hop in; cancelled-only and holder-only out', async () => {
    installFixtures([
      makeShipment({ _id: 'ORIGIN', origin_account_id: ACTIVE, current_account_id: OTHER }),
      makeShipment({ _id: 'CURRENT', origin_account_id: OTHER, current_account_id: ACTIVE }),
      makeShipment({
        _id: 'PENDING_HOP',
        origin_account_id: OTHER,
        current_account_id: OTHER,
        route_chain: {
          hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }],
        },
      }),
      makeShipment({
        _id: 'CANCELLED_HOP_ONLY',
        origin_account_id: OTHER,
        current_account_id: OTHER,
        route_chain: {
          hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'cancelled' }],
        },
      }),
      makeShipment({
        _id: 'HOLDER_ONLY',
        origin_account_id: OTHER,
        current_account_id: OTHER,
        route_chain: { hops: [] },
        current_holder: { holder_type: 'account', account_id: ACTIVE },
      }),
    ]);
    await getLogisticsWorkspace(buildContext());
    // The exact uncapped helper the workspace calls runs the canonical
    // buildListQuery standing: only origin / current / non-cancelled
    // account-hop shipments are in scope; cancelled-only and
    // holder-only never gain standing.
    const items = await shipmentsRepository.listAllShipmentsForVisibilityScope({
      visibility_account_id: ACTIVE,
    });
    expect(items.map((s) => s._id).sort()).toEqual(['CURRENT', 'ORIGIN', 'PENDING_HOP']);
  });

  it('search/filter cannot widen account scope: the workspace passes only the active account', async () => {
    const full = jest
      .spyOn(shipmentsRepository, 'listAllShipmentsForVisibilityScope')
      .mockResolvedValue([]);
    await getLogisticsWorkspace(
      buildContext({ q: 'OTHER', visibility_account_id: OTHER, current_account_id: OTHER }),
    );
    expect(full.mock.calls[0][0]).toEqual({ visibility_account_id: ACTIVE });
    full.mockRestore();
  });
});

describe('getLogisticsWorkspace — bucket classification (mutually exclusive)', () => {
  it('delivered (recent) -> completed (state completed)', async () => {
    installFixtures([terminalDeliveredShipment('D')]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.completed.map((r) => r.id)).toEqual(['D']);
    expect(result.buckets.completed[0].queue_state.key).toBe('completed');
    expect(result.counts).toEqual({
      incoming: 0,
      at_facility: 0,
      on_route: 0,
      last_mile: 0,
      completed: 1,
    });
  });

  it('out_for_delivery + driver holder -> last_mile, not on_route', async () => {
    installFixtures([
      makeShipment({
        _id: 'OFD',
        current_account_id: ACTIVE,
        current_status: 'out_for_delivery',
        delivery_type: 'to_address',
        current_holder: {
          holder_type: 'driver',
          user_id: { _id: 'u9', first_name: 'Sam', last_name: 'Khan' },
        },
      }),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.last_mile.map((r) => r.id)).toEqual(['OFD']);
    expect(result.buckets.on_route).toEqual([]);
    expect(result.buckets.last_mile[0].queue_state.key).toBe('out_for_delivery');
    expect(result.buckets.last_mile[0].display.driver).toEqual({ label: 'Sam Khan' });
  });

  it('ready_for_collection collection-location -> last_mile (state ready_for_collection)', async () => {
    installFixtures([confirmedReadyForCollectionShipment('RFP')]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.last_mile.map((r) => r.id)).toEqual(['RFP']);
    expect(result.buckets.last_mile[0].queue_state.key).toBe('ready_for_collection');
  });

  it('current controller + location holder + pre-last-mile -> at_facility', async () => {
    installFixtures([
      makeShipment({
        _id: 'AF',
        current_account_id: ACTIVE,
        current_status: 'in_transit',
        current_holder: {
          holder_type: 'location',
          location_id: { _id: 'loc1', name: 'Damascus WH' },
        },
      }),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.at_facility.map((r) => r.id)).toEqual(['AF']);
    expect(result.buckets.at_facility[0].queue_state.key).toBe('at_facility');
    expect(result.buckets.at_facility[0].display.current_holder).toEqual({
      kind_key: 'location',
      label: 'Damascus WH',
    });
  });

  it('current controller + driver holder + pre-last-mile -> on_route', async () => {
    installFixtures([
      makeShipment({
        _id: 'OR',
        current_account_id: ACTIVE,
        current_status: 'in_transit',
        current_holder: {
          holder_type: 'driver',
          user_id: { _id: 'u1', first_name: 'Lina', last_name: 'A' },
        },
      }),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.on_route.map((r) => r.id)).toEqual(['OR']);
    expect(result.buckets.on_route[0].queue_state.key).toBe('on_route');
  });

  it('origin / current / future-hop candidates each land in exactly one bucket', async () => {
    installFixtures([
      makeShipment({
        _id: 'ORIG',
        origin_account_id: ACTIVE,
        current_account_id: ACTIVE,
        current_status: 'in_transit',
        current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
      }),
      makeShipment({
        _id: 'FUT',
        origin_account_id: OTHER,
        current_account_id: OTHER,
        current_status: 'in_transit',
        route_chain: {
          hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }],
        },
      }),
      terminalDeliveredShipment('DONE'),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    const ids = allRows(result)
      .map((r) => r.id)
      .sort();
    expect(ids).toEqual(['DONE', 'FUT', 'ORIG']);
    expect(result.buckets.at_facility.map((r) => r.id)).toEqual(['ORIG']);
    expect(result.buckets.incoming.map((r) => r.id)).toEqual(['FUT']);
    expect(result.buckets.completed.map((r) => r.id)).toEqual(['DONE']);
  });

  it('residual visibility row with no operational relationship is not surfaced', async () => {
    installFixtures([
      makeShipment({
        _id: 'RESIDUAL',
        origin_account_id: ACTIVE,
        current_account_id: OTHER,
        current_status: 'in_transit',
        route_chain: { hops: [] },
      }),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(allRows(result)).toEqual([]);
  });
});

describe('getLogisticsWorkspace — incoming queue states', () => {
  it('expected next account receiver -> incoming ready_to_receive', async () => {
    installFixtures([
      makeShipment({
        _id: 'RTR',
        current_status: 'in_transit',
        route_chain: {
          hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }],
        },
      }),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.incoming.map((r) => r.id)).toEqual(['RTR']);
    expect(result.buckets.incoming[0].queue_state.key).toBe('ready_to_receive');
  });
  it('earlier unresolved participant before this account -> incoming waiting_upstream', async () => {
    installFixtures([
      makeShipment({
        _id: 'WU',
        current_status: 'in_transit',
        route_chain: {
          hops: [
            { index: 0, type: 'location', location_id: 'loc0', status: 'pending' },
            { index: 1, type: 'account', account_id: ACTIVE, status: 'pending' },
          ],
        },
      }),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.incoming[0].queue_state.key).toBe('waiting_upstream');
  });
  it('unfinished active hop, already received, no earlier unresolved -> incoming on_the_way', async () => {
    installFixtures([
      makeShipment({
        _id: 'OTW',
        current_status: 'in_transit',
        route_chain: {
          hops: [
            {
              index: 0,
              type: 'account',
              account_id: ACTIVE,
              status: 'active',
              received_at: RECENT,
            },
          ],
        },
      }),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.incoming[0].queue_state.key).toBe('on_the_way');
  });
});

describe('getLogisticsWorkspace — authoritative task integration (real resolver)', () => {
  it('receipt-pending last-mile row keeps last_mile + receipt_pending and task receive_from_account', async () => {
    installFixtures([receiptPendingLastMileShipment('RFA')]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.last_mile.map((r) => r.id)).toEqual(['RFA']);
    expect(result.buckets.incoming).toEqual([]);
    const row = result.buckets.last_mile[0];
    expect(row.queue_state.key).toBe('ready_for_collection');
    expect(row.attention.key).toBe('receipt_pending');
    expect(row.task.key).toBe('receive_from_account');
    expect(row.task.endpoint).toBe('/shipments/RFA/actions/receive-from-account');
    expect(row.task.method).toBe('POST');
    expect(row.task.enabled).toBe(true);
    expect(row.task.disabled_reason).toBeNull();
  });

  it('confirmed ready-for-collection row stays last_mile with task confirm_collection', async () => {
    installFixtures([confirmedReadyForCollectionShipment('CC')]);
    const result = await getLogisticsWorkspace(buildContext());
    const row = result.buckets.last_mile[0];
    expect(row.id).toBe('CC');
    expect(row.attention).toBeNull();
    expect(row.task.key).toBe('confirm_collection');
  });

  it('at_facility account-held row surfaces an existing resolver task (report_delivered) for admin', async () => {
    installFixtures([atFacilityReportDeliveredShipment('AF')]);
    const result = await getLogisticsWorkspace(buildContext());
    const row = result.buckets.at_facility[0];
    expect(row.id).toBe('AF');
    expect(row.task.key).toBe('report_delivered');
  });

  it('admin/operations dispatch respects the accepted-custody rule (active hop received_at=null -> receive, not dispatch)', async () => {
    installFixtures([
      makeShipment({
        _id: 'NODISPATCH',
        current_status: 'in_transit',
        delivery_type: 'to_address',
        current_account_id: ACTIVE,
        current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
        route_chain: {
          hops: [
            { index: 0, type: 'account', account_id: ACTIVE, status: 'active', received_at: null },
          ],
        },
        collection_location_id: null,
      }),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    const row = result.buckets.at_facility[0];
    // The resolver owns the accepted-custody rule; the workspace must
    // not bypass it. Unreceived active hop -> receive_from_account.
    expect(row.task.key).toBe('receive_from_account');
  });

  it('terminal delivered row has task: null', async () => {
    installFixtures([terminalDeliveredShipment('DONE')]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.completed[0].task).toBeNull();
  });

  it('operations role also receives a resolver task descriptor', async () => {
    installFixtures([receiptPendingLastMileShipment('OPS')]);
    const result = await getLogisticsWorkspace(
      buildContext({ activeMembership: { role: 'operations' } }),
    );
    expect(result.buckets.last_mile[0].task.key).toBe('receive_from_account');
  });

  it('task labels are backend-resolved and locale-aware (EN vs AR), preserved from the resolver', async () => {
    installFixtures([receiptPendingLastMileShipment('LBL')]);
    const en = await getLogisticsWorkspace(buildContext({ locale: 'en' }));
    const ar = await getLogisticsWorkspace(buildContext({ locale: 'ar' }));
    const enTask = en.buckets.last_mile[0].task;
    const arTask = ar.buckets.last_mile[0].task;
    expect(enTask.label).toBe(mapReadableMessage(messageKeys.shipmentAction.confirmReceipt, 'en'));
    expect(arTask.label).toBe(mapReadableMessage(messageKeys.shipmentAction.confirmReceipt, 'ar'));
    expect(arTask.label).not.toBe(enTask.label);
    // key is locale-invariant; only the label localizes.
    expect(arTask.key).toBe('receive_from_account');
  });
});

// `take_custody` and `origin_last_mile_handoff` are scanner-only
// descriptors built solely in shipments.service.lifecycle.scanner.js.
// The logistics workspace task comes from the REAL
// `resolveShipmentNextAction` cascade (not mocked, not the scanner
// resolver), so neither scanner-only key may ever appear as a
// logistics workspace `task`.
describe('getLogisticsWorkspace — scanner-only actions never become a logistics task', () => {
  const SCANNER_ONLY_KEYS = ['take_custody', 'origin_last_mile_handoff'];

  // A driver-held OFD row controlled by ACTIVE: the scanner path would
  // offer `take_custody` to a different driver. The logistics
  // workspace surfaces this row (last_mile) with whatever the real
  // next-action cascade yields — which must not be the scanner-only key.
  function takeCustodyScannerShapedShipment(id) {
    return makeShipment({
      _id: id,
      current_account_id: ACTIVE,
      current_status: 'out_for_delivery',
      delivery_type: 'to_address',
      current_holder: {
        holder_type: 'driver',
        user_id: { _id: 'drvB', first_name: 'Drv', last_name: 'B' },
      },
    });
  }

  it('no surfaced logistics row emits a scanner-only task key (real resolver, multiple buckets)', async () => {
    installFixtures([
      takeCustodyScannerShapedShipment('TOD'),
      receiptPendingLastMileShipment('RFA'),
      confirmedReadyForCollectionShipment('CC'),
      atFacilityReportDeliveredShipment('AF'),
      terminalDeliveredShipment('DONE', RECENT),
    ]);

    const result = await getLogisticsWorkspace(buildContext());
    const rows = allRows(result);

    // Non-vacuous: the cross-section actually surfaced rows and the
    // real cascade produced concrete (non-null) task descriptors.
    expect(rows.length).toBeGreaterThanOrEqual(4);
    const tasks = rows.map((row) => row.task);
    expect(tasks.some((task) => task && typeof task.key === 'string')).toBe(true);

    for (const task of tasks) {
      if (task) {
        expect(SCANNER_ONLY_KEYS).not.toContain(task.key);
      }
    }
    const serializedTasks = JSON.stringify(tasks);
    expect(serializedTasks).not.toContain('take_custody');
    expect(serializedTasks).not.toContain('origin_last_mile_handoff');
  });

  it('the take_custody-shaped OFD row surfaces in last_mile with a non-scanner task or null', async () => {
    installFixtures([takeCustodyScannerShapedShipment('TOD')]);

    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.last_mile.map((r) => r.id)).toEqual(['TOD']);

    const { task } = result.buckets.last_mile[0];
    if (task) {
      expect(SCANNER_ONLY_KEYS).not.toContain(task.key);
    }
    expect(JSON.stringify(result.buckets.last_mile[0])).not.toContain('take_custody');
    expect(JSON.stringify(result.buckets.last_mile[0])).not.toContain('origin_last_mile_handoff');
  });
});

describe('getLogisticsWorkspace — completed window / cap / counts', () => {
  it('stale terminal row outside the window is excluded from completed and from the count', async () => {
    installFixtures([
      terminalDeliveredShipment('RECENT_DONE', RECENT),
      terminalDeliveredShipment('STALE_DONE', STALE),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.completed.map((r) => r.id)).toEqual(['RECENT_DONE']);
    expect(result.counts.completed).toBe(1);
  });

  it('completed rows are capped for display but counts reflect the in-window total before the cap', async () => {
    const fixtures = [];
    for (let i = 0; i < 55; i += 1) {
      fixtures.push(terminalDeliveredShipment(`C${i}`, new Date(Date.now() - (i + 1) * 60 * 1000)));
    }
    installFixtures(fixtures);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.completed.length).toBe(50);
    expect(result.counts.completed).toBe(55);
  });

  it('completed rows are sorted by recency descending', async () => {
    installFixtures([
      terminalDeliveredShipment('OLDER', new Date(Date.now() - 5 * DAY_MS)),
      terminalDeliveredShipment('NEWER', new Date(Date.now() - 1 * DAY_MS)),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.completed.map((r) => r.id)).toEqual(['NEWER', 'OLDER']);
  });

  it('more than 200 scoped candidates: counts and rows include shipments beyond the old 200-row cap', async () => {
    const fixtures = [];
    for (let i = 0; i < 230; i += 1) {
      fixtures.push(
        makeShipment({
          _id: `AF${i}`,
          current_account_id: ACTIVE,
          current_status: 'in_transit',
          current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
        }),
      );
    }
    installFixtures(fixtures);
    const result = await getLogisticsWorkspace(buildContext());
    // Non-completed buckets are not display-capped; every scoped row
    // is classified and counted, not just the first 200.
    expect(result.counts.at_facility).toBe(230);
    expect(result.buckets.at_facility.length).toBe(230);
    expect(result.buckets.at_facility.some((r) => r.id === 'AF225')).toBe(true);
  });

  it('a recent completed row beyond the old first-200 boundary is still counted and displayed', async () => {
    const fixtures = [];
    // 205 non-completed scoped rows occupy the old first-200 page.
    for (let i = 0; i < 205; i += 1) {
      fixtures.push(
        makeShipment({
          _id: `INC${i}`,
          current_status: 'in_transit',
          route_chain: {
            hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }],
          },
        }),
      );
    }
    // A recent delivered shipment positioned AFTER the old 200 cut.
    fixtures.push(terminalDeliveredShipment('LATE_DONE', RECENT));
    installFixtures(fixtures);

    const result = await getLogisticsWorkspace(buildContext());
    expect(result.counts.incoming).toBe(205);
    expect(result.counts.completed).toBe(1);
    expect(result.buckets.completed.map((r) => r.id)).toEqual(['LATE_DONE']);
  });

  it('active bucket counts equal classified scoped rows', async () => {
    installFixtures([
      makeShipment({
        _id: 'AF1',
        current_account_id: ACTIVE,
        current_status: 'in_transit',
        current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
      }),
      makeShipment({
        _id: 'AF2',
        current_account_id: ACTIVE,
        current_status: 'in_transit',
        current_holder: { holder_type: 'location', location_id: { _id: 'l', name: 'WH' } },
      }),
      makeShipment({
        _id: 'INC1',
        current_status: 'in_transit',
        route_chain: {
          hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }],
        },
      }),
      terminalDeliveredShipment('CMP1', RECENT),
    ]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.counts).toEqual({
      incoming: 1,
      at_facility: 2,
      on_route: 0,
      last_mile: 0,
      completed: 1,
    });
  });
});

describe('getLogisticsWorkspace — row shape & redaction after task integration', () => {
  it('emits exactly the contract shape; task is the resolver descriptor or null', async () => {
    installFixtures([receiptPendingLastMileShipment('SHAPE')]);
    const result = await getLogisticsWorkspace(buildContext());
    const row = result.buckets.last_mile[0];

    expect(Object.keys(row).sort()).toEqual(
      [
        'attention',
        'bucket',
        'display',
        'id',
        'package_count',
        'queue_state',
        'task',
        'timestamps',
        'tracking_id',
      ].sort(),
    );
    expect(Object.keys(row.display).sort()).toEqual(
      ['current_holder', 'customer', 'destination_city', 'driver', 'next_target', 'route'].sort(),
    );
    expect(Object.keys(row.timestamps).sort()).toEqual(
      ['created_at', 'last_event_at', 'queue_since'].sort(),
    );
    // Task descriptor carries only contract keys; no raw ids.
    expect(Object.keys(row.task).sort()).toEqual(
      ['disabled_reason', 'enabled', 'endpoint', 'key', 'label', 'method', 'requires'].sort(),
    );
    expect(Array.isArray(row.task.requires)).toBe(true);
    expect(row.display.next_target).toBeNull();
  });

  it('serialized rows do not leak raw projection / route-chain / id internals after task integration', async () => {
    installFixtures([atFacilityReportDeliveredShipment('RED')]);
    const result = await getLogisticsWorkspace(buildContext());
    const row = result.buckets.at_facility[0];

    for (const forbidden of [
      'origin_account_id',
      'current_account_id',
      'current_holder',
      'route_chain',
      'sender',
      'recipient',
      'events',
    ]) {
      expect(row).not.toHaveProperty(forbidden);
    }
    expect(Object.keys(row.display.current_holder).sort()).toEqual(['kind_key', 'label']);
    for (const rawId of ['account_id', 'user_id', 'location_id', 'partner_id']) {
      expect(row.display.current_holder).not.toHaveProperty(rawId);
    }
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain(OTHER);
    expect(serialized).not.toContain(ACTIVE);
    expect(serialized).not.toContain('route_chain');
    expect(serialized).not.toContain('origin_account_id');
    // task.endpoint references only the shipment id, never account/user ids.
    expect(row.task.endpoint).toBe('/shipments/RED/actions/report-delivered');
  });
});

describe('getLogisticsWorkspace — Translation Ownership (backend EN/AR labels)', () => {
  function labelFixtures() {
    return [
      terminalDeliveredShipment('C1', RECENT),
      receiptPendingLastMileShipment('L1'),
      makeShipment({
        _id: 'A1',
        current_account_id: ACTIVE,
        current_status: 'in_transit',
        current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
      }),
    ];
  }
  it('empty buckets still emit ordered backend bucket DisplayValues', async () => {
    installFixtures([]);
    const result = await getLogisticsWorkspace(buildContext({ locale: 'en' }));
    expect(result.bucket_options).toEqual([
      {
        key: 'incoming',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketIncoming, 'en'),
      },
      {
        key: 'at_facility',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketAtFacility, 'en'),
      },
      {
        key: 'on_route',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketOnRoute, 'en'),
      },
      {
        key: 'last_mile',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketLastMile, 'en'),
      },
      {
        key: 'completed',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketCompleted, 'en'),
      },
    ]);
    expect(result.buckets).toEqual(EMPTY_ENVELOPE.buckets);
    expect(result.counts).toEqual(EMPTY_ENVELOPE.counts);
  });
  it('bucket DisplayValues localize through the backend dictionary for Arabic', async () => {
    installFixtures([]);
    const result = await getLogisticsWorkspace(buildContext({ locale: 'ar' }));
    expect(result.bucket_options).toEqual([
      {
        key: 'incoming',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketIncoming, 'ar'),
      },
      {
        key: 'at_facility',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketAtFacility, 'ar'),
      },
      {
        key: 'on_route',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketOnRoute, 'ar'),
      },
      {
        key: 'last_mile',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketLastMile, 'ar'),
      },
      {
        key: 'completed',
        label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketCompleted, 'ar'),
      },
    ]);
    expect(result.bucket_options[0].label).not.toBe(
      mapReadableMessage(messageKeys.shipmentWorkspace.bucketIncoming, 'en'),
    );
  });
  it('English bucket/state/attention labels resolve through the backend dictionary', async () => {
    installFixtures(labelFixtures());
    const result = await getLogisticsWorkspace(buildContext({ locale: 'en' }));
    const completed = result.buckets.completed[0];
    expect(completed.bucket).toEqual({
      key: 'completed',
      label: mapReadableMessage(messageKeys.shipmentWorkspace.bucketCompleted, 'en'),
    });
    const lm = result.buckets.last_mile[0];
    expect(lm.queue_state.label).toBe(
      mapReadableMessage(messageKeys.shipmentWorkspace.stateReadyForCollection, 'en'),
    );
    expect(lm.attention.label).toBe(
      mapReadableMessage(messageKeys.shipmentWorkspace.attentionReceiptPending, 'en'),
    );
  });
  it('Arabic bucket/state/attention labels resolve through the backend dictionary and differ from English', async () => {
    installFixtures(labelFixtures());
    const result = await getLogisticsWorkspace(buildContext({ locale: 'ar' }));
    const lm = result.buckets.last_mile[0];
    expect(lm.queue_state.label).toBe(
      mapReadableMessage(messageKeys.shipmentWorkspace.stateReadyForCollection, 'ar'),
    );
    expect(lm.attention.label).toBe(
      mapReadableMessage(messageKeys.shipmentWorkspace.attentionReceiptPending, 'ar'),
    );
    expect(lm.attention.label).not.toBe(
      mapReadableMessage(messageKeys.shipmentWorkspace.attentionReceiptPending, 'en'),
    );
    expect(lm.bucket.key).toBe('last_mile');
  });
  it('city labels follow locale from data, not a catalogue', async () => {
    installFixtures([
      makeShipment({
        _id: 'CITY',
        current_account_id: ACTIVE,
        current_status: 'in_transit',
        current_holder: { holder_type: 'account', account_id: { _id: ACTIVE, name: 'Us' } },
        from_city_id: { _id: 'cF', name: 'Homs', name_ar: 'حمص' },
        to_city_id: { _id: 'cT', name: 'Latakia', name_ar: 'اللاذقية' },
      }),
    ]);
    const en = await getLogisticsWorkspace(buildContext({ locale: 'en' }));
    const ar = await getLogisticsWorkspace(buildContext({ locale: 'ar' }));
    expect(en.buckets.at_facility[0].display.route.to_city).toEqual({ id: 'cT', label: 'Latakia' });
    expect(ar.buckets.at_facility[0].display.route.to_city).toEqual({
      id: 'cT',
      label: 'اللاذقية',
    });
  });
});

// receive_from_account must not be claimed before pickup. A pending
// receiver row still surfaces in Incoming when scoped, but its task is
// only receive_from_account once the shipment is in_transit; in
// `created` the canonical resolver yields no receive task.
describe('getLogisticsWorkspace — receive_from_account requires pickup (in_transit), not created', () => {
  function pendingReceiverIncoming(id, currentStatus) {
    return makeShipment({
      _id: id,
      current_status: currentStatus,
      route_chain: { hops: [{ index: 0, type: 'account', account_id: ACTIVE, status: 'pending' }] },
    });
  }

  it('created incoming pending-receiver row appears in Incoming but task is not receive_from_account', async () => {
    installFixtures([pendingReceiverIncoming('CRT', 'created')]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.incoming.map((r) => r.id)).toEqual(['CRT']);
    const row = result.buckets.incoming[0];
    expect(row.task?.key).not.toBe('receive_from_account');
    expect(row.task).toBeNull();
  });

  it('in_transit incoming pending-receiver row emits task receive_from_account', async () => {
    installFixtures([pendingReceiverIncoming('INT', 'in_transit')]);
    const result = await getLogisticsWorkspace(buildContext());
    expect(result.buckets.incoming.map((r) => r.id)).toEqual(['INT']);
    expect(result.buckets.incoming[0].task.key).toBe('receive_from_account');
  });
});
