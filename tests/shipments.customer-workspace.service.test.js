// Customer workspace read-model owner.
//
// Concerns:
//  1. Fail-closed gating: missing account/user, non-customer/inactive
//     account, and non-admin/ops roles are rejected before any data read.
//  2. Faceted buckets/counts: status-group classification (including
//     `ready_for_collection` under `in_transit`), counts via
//     `countShipments` honoring mode + q, and page_info derivation.
//  3. Locked row contract: mode/status DisplayValues, recipient
//     company-first, city refs, the 6-row current_holder mapping (line 1 =
//     resolved current_account_id name with own-account fallback and null
//     fail-neutral), and the VERBATIM resolver task.
//
// Standing parity + classification run through the REAL repository
// (`buildListQuery` / `listShipments` / `countShipments`) behind a mocked
// ShipmentsModel; `accountsRepository.findByIds` is spied so the batched
// name resolution is exercised. The next-action resolver is NOT mocked:
// the workspace must surface exactly what the cascade returns.

jest.mock('../src/modules/shipments/shipments.model', () => ({
  find: jest.fn(),
  countDocuments: jest.fn(),
}));

const ShipmentsModel = require('../src/modules/shipments/shipments.model');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const accountsRepository = require('../src/modules/accounts/accounts.repository');
const {
  getCustomerWorkspace,
} = require('../src/modules/shipments/workspace/shipments.workspace.customer');
const {
  resolveShipmentNextAction,
} = require('../src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action');
const { mapReadableMessage } = require('../src/utils/responseMessages');
const { messageKeys } = require('../src/config/messageKeys');

const CUSTOMER = 'acct_customer';
const CARRIER = 'acct_carrier';
const OTHER = 'acct_other';

function buildContext(overrides = {}) {
  return {
    account: { _id: CUSTOMER, account_type: 'customer', is_active: true, name: 'Acme Retail' },
    user: { user_id: 'user_1' },
    activeMembership: { role: 'admin' },
    userRoles: [],
    locale: 'en',
    ...overrides,
  };
}

// --- Minimal Mongo query interpreter (same operators buildListQuery
// uses), extended with RegExp matching for the search clause and
// sort/skip/limit for pagination. Mirrors the logistics workspace suite.
function getNested(doc, path) {
  return path.split('.').reduce((cur, key) => (cur != null ? cur[key] : undefined), doc);
}
function matchSubdoc(subdoc, criteria) {
  return Object.entries(criteria).every(([key, value]) => matchValue(subdoc[key], value));
}
function matchValue(actual, expected) {
  if (expected instanceof RegExp) {
    return actual != null && expected.test(String(actual));
  }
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
function sortByCreatedDesc(docs) {
  return [...docs].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}
function installFixtures(fixtures) {
  ShipmentsModel.find.mockImplementation((query) => {
    let matched = sortByCreatedDesc(fixtures.filter((doc) => matchDoc(doc, query)));
    let skipN = 0;
    let limitN = Infinity;
    const chain = {
      sort() {
        return chain;
      },
      skip(n) {
        skipN = n || 0;
        return chain;
      },
      limit(n) {
        limitN = typeof n === 'number' ? n : Infinity;
        return chain;
      },
      populate() {
        return chain;
      },
      lean() {
        return Promise.resolve(matched.slice(skipN, skipN + limitN));
      },
    };
    return chain;
  });
  ShipmentsModel.countDocuments.mockImplementation((query) =>
    Promise.resolve(fixtures.filter((doc) => matchDoc(doc, query)).length),
  );
}

// Account name resolver spy: returns docs for any requested id present in
// the directory, absent otherwise (so the workspace fallback is exercised).
const ACCOUNT_DIRECTORY = {
  [CUSTOMER]: 'Acme Retail',
  [CARRIER]: 'DHL Express',
};
function installAccountDirectory(directory = ACCOUNT_DIRECTORY) {
  jest
    .spyOn(accountsRepository, 'findByIds')
    .mockImplementation(async (ids) =>
      (ids || [])
        .filter((id) => directory[id] !== undefined)
        .map((id) => ({ _id: id, name: directory[id] })),
    );
}

let seq = 0;
function makeShipment(overrides) {
  seq += 1;
  return {
    _id: overrides._id,
    tracking_id: `${overrides._id}-trk`,
    reference_number: overrides.reference_number ?? null,
    package_count: overrides.package_count ?? 1,
    fulfillment_type: overrides.fulfillment_type || 'private',
    origin_account_id: overrides.origin_account_id || CUSTOMER,
    current_account_id:
      overrides.current_account_id !== undefined ? overrides.current_account_id : CUSTOMER,
    route_chain: overrides.route_chain || { hops: [] },
    current_holder: overrides.current_holder || {
      holder_type: 'account',
      account_id: CUSTOMER,
    },
    from_city_id: overrides.from_city_id,
    to_city_id: overrides.to_city_id,
    sender: overrides.sender || { name: 'Sender Co', phone: '100' },
    recipient: overrides.recipient || { name: 'Rita Recipient', phone: '200' },
    current_status: overrides.current_status,
    delivery_type: overrides.delivery_type || 'to_address',
    collection_location_id: overrides.collection_location_id ?? null,
    handover_method: overrides.handover_method,
    last_event_at: overrides.last_event_at || null,
    created_at:
      overrides.created_at || new Date(`2026-01-01T00:00:${String(seq % 60).padStart(2, '0')}Z`),
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  installAccountDirectory();
});

describe('getCustomerWorkspace — fail closed (customer gating)', () => {
  it('throws not_eligible when active account is missing', async () => {
    await expect(getCustomerWorkspace(buildContext({ account: null }))).rejects.toThrow(
      'shipment_customer_workspace_not_eligible',
    );
  });
  it('throws not_eligible when account has no _id', async () => {
    await expect(getCustomerWorkspace(buildContext({ account: {} }))).rejects.toThrow(
      'shipment_customer_workspace_not_eligible',
    );
  });
  it('throws not_eligible when user is missing', async () => {
    await expect(getCustomerWorkspace(buildContext({ user: null }))).rejects.toThrow(
      'shipment_customer_workspace_not_eligible',
    );
  });
  it('throws not_eligible for a non-customer (logistics) account', async () => {
    await expect(
      getCustomerWorkspace(
        buildContext({ account: { _id: CUSTOMER, account_type: 'logistics', is_active: true } }),
      ),
    ).rejects.toThrow('shipment_customer_workspace_not_eligible');
  });
  it('throws not_eligible for an operator account', async () => {
    await expect(
      getCustomerWorkspace(
        buildContext({ account: { _id: CUSTOMER, account_type: 'operator', is_active: true } }),
      ),
    ).rejects.toThrow('shipment_customer_workspace_not_eligible');
  });
  it('throws not_eligible for an inactive customer account', async () => {
    await expect(
      getCustomerWorkspace(
        buildContext({ account: { _id: CUSTOMER, account_type: 'customer', is_active: false } }),
      ),
    ).rejects.toThrow('shipment_customer_workspace_not_eligible');
  });
  it('throws role_invalid for a driver role', async () => {
    await expect(
      getCustomerWorkspace(buildContext({ activeMembership: { role: 'driver' } })),
    ).rejects.toThrow('shipment_customer_workspace_role_invalid');
  });
  it('throws role_invalid when membership/role is absent', async () => {
    await expect(getCustomerWorkspace(buildContext({ activeMembership: null }))).rejects.toThrow(
      'shipment_customer_workspace_role_invalid',
    );
  });
  it('does not touch the repository when failing closed', async () => {
    const countSpy = jest.spyOn(shipmentsRepository, 'countShipments');
    const listSpy = jest.spyOn(shipmentsRepository, 'listShipments');
    await expect(getCustomerWorkspace(buildContext({ account: null }))).rejects.toThrow();
    expect(countSpy).not.toHaveBeenCalled();
    expect(listSpy).not.toHaveBeenCalled();
  });
});

describe('getCustomerWorkspace — empty envelope + bucket_options', () => {
  it('returns four bucket_options (status DisplayValues), zero counts, empty rows', async () => {
    installFixtures([]);
    const result = await getCustomerWorkspace(buildContext());
    expect(result.bucket_options).toEqual([
      { key: 'shipment.status.awaiting_pickup', label: 'Awaiting Pickup' },
      { key: 'shipment.status.in_transit', label: 'In Transit' },
      { key: 'shipment.status.out_for_delivery', label: 'Out for Delivery' },
      { key: 'shipment.status.delivered', label: 'Delivered' },
    ]);
    expect(result.counts).toEqual({
      awaiting_pickup: 0,
      in_transit: 0,
      out_for_delivery: 0,
      delivered: 0,
    });
    expect(result.rows).toEqual([]);
    expect(result.page_info).toEqual({
      page: 1,
      limit: 20,
      total: 0,
      has_next: false,
      has_prev: false,
    });
  });
});

describe('getCustomerWorkspace — bucket classification & faceted counts', () => {
  function statusShipment(id, status, extra = {}) {
    return makeShipment({
      _id: id,
      current_status: status,
      current_account_id: CUSTOMER,
      ...extra,
    });
  }

  it('classifies each status into its bucket; ready_for_collection lands under in_transit', async () => {
    installFixtures([
      statusShipment('AP', 'awaiting_pickup'),
      statusShipment('IT', 'in_transit'),
      statusShipment('RFC', 'ready_for_collection', {
        delivery_type: 'collection_location',
        collection_location_id: 'loc1',
      }),
      statusShipment('OFD', 'out_for_delivery'),
      statusShipment('DEL', 'delivered'),
    ]);
    const result = await getCustomerWorkspace(buildContext());
    expect(result.counts).toEqual({
      awaiting_pickup: 1,
      in_transit: 2, // in_transit + ready_for_collection
      out_for_delivery: 1,
      delivered: 1,
    });
  });

  it('counts honor the mode filter (private vs network)', async () => {
    installFixtures([
      statusShipment('P1', 'in_transit', { fulfillment_type: 'private' }),
      statusShipment('P2', 'in_transit', { fulfillment_type: 'private' }),
      statusShipment('N1', 'in_transit', {
        fulfillment_type: 'network',
        current_account_id: CARRIER,
      }),
    ]);
    const all = await getCustomerWorkspace(buildContext({ mode: 'all' }));
    expect(all.counts.in_transit).toBe(3);
    const priv = await getCustomerWorkspace(buildContext({ mode: 'private' }));
    expect(priv.counts.in_transit).toBe(2);
    const net = await getCustomerWorkspace(buildContext({ mode: 'network' }));
    expect(net.counts.in_transit).toBe(1);
  });

  it('counts honor the q search filter', async () => {
    installFixtures([
      statusShipment('S1', 'in_transit', { recipient: { name: 'Findme Corp', phone: '1' } }),
      statusShipment('S2', 'in_transit', { recipient: { name: 'Other', phone: '2' } }),
    ]);
    const result = await getCustomerWorkspace(buildContext({ q: 'Findme' }));
    expect(result.counts.in_transit).toBe(1);
  });

  it('counts come from countShipments (no document fetch) per bucket', async () => {
    const countSpy = jest.spyOn(shipmentsRepository, 'countShipments');
    installFixtures([statusShipment('IT', 'in_transit')]);
    await getCustomerWorkspace(buildContext());
    expect(countSpy).toHaveBeenCalledTimes(4);
  });
});

describe('getCustomerWorkspace — active bucket selection & pagination', () => {
  function pageFixtures(n, status = 'in_transit') {
    const out = [];
    for (let i = 0; i < n; i += 1) {
      out.push(
        makeShipment({
          _id: `R${String(i).padStart(2, '0')}`,
          current_status: status,
          current_account_id: CUSTOMER,
          created_at: new Date(`2026-02-01T00:00:${String(i).padStart(2, '0')}Z`),
        }),
      );
    }
    return out;
  }

  it('defaults the active bucket to the first non-empty in canonical order', async () => {
    installFixtures([
      makeShipment({ _id: 'D', current_status: 'delivered', current_account_id: CUSTOMER }),
    ]);
    const result = await getCustomerWorkspace(buildContext());
    // awaiting_pickup/in_transit/out_for_delivery empty -> delivered is active.
    expect(result.rows.map((r) => r.id)).toEqual(['D']);
    expect(result.page_info.total).toBe(1);
  });

  it('honors an explicit bucket param even when empty', async () => {
    installFixtures([
      makeShipment({ _id: 'D', current_status: 'delivered', current_account_id: CUSTOMER }),
    ]);
    const result = await getCustomerWorkspace(buildContext({ bucket: 'awaiting_pickup' }));
    expect(result.rows).toEqual([]);
    expect(result.page_info.total).toBe(0);
  });

  it('paginates the active bucket: page/limit/skip + has_next/has_prev', async () => {
    installFixtures(pageFixtures(25));
    const p1 = await getCustomerWorkspace(
      buildContext({ bucket: 'in_transit', page: 1, limit: 10 }),
    );
    expect(p1.rows.length).toBe(10);
    expect(p1.page_info).toEqual({
      page: 1,
      limit: 10,
      total: 25,
      has_next: true,
      has_prev: false,
    });
    const p3 = await getCustomerWorkspace(
      buildContext({ bucket: 'in_transit', page: 3, limit: 10 }),
    );
    expect(p3.rows.length).toBe(5);
    expect(p3.page_info).toEqual({
      page: 3,
      limit: 10,
      total: 25,
      has_next: false,
      has_prev: true,
    });
  });
});

describe('getCustomerWorkspace — current_holder mapping (all 6 holder types)', () => {
  function holderShipment(id, holder, extra = {}) {
    return makeShipment({
      _id: id,
      current_status: 'in_transit',
      current_account_id:
        extra.current_account_id !== undefined ? extra.current_account_id : CARRIER,
      current_holder: holder,
      ...extra,
    });
  }
  async function rowFor(fixture) {
    installFixtures([fixture]);
    const result = await getCustomerWorkspace(buildContext({ bucket: 'in_transit' }));
    return result.rows[0];
  }

  it('account holder: line 1 = resolved current_account_id name; no type/detail line', async () => {
    const row = await rowFor(
      holderShipment(
        'ACC',
        { holder_type: 'account', account_id: CARRIER },
        { current_account_id: CARRIER },
      ),
    );
    expect(row.current_holder).toEqual({
      account: { label: 'DHL Express' },
      type: null,
      detail_name: null,
    });
  });

  it('driver holder: type = Driver DisplayValue, detail = full name', async () => {
    const row = await rowFor(
      holderShipment('DRV', {
        holder_type: 'driver',
        user_id: { _id: 'u1', first_name: 'Sam', last_name: 'Khan' },
      }),
    );
    expect(row.current_holder.account).toEqual({ label: 'DHL Express' });
    expect(row.current_holder.type).toEqual({ key: 'holder.driver', label: 'Driver' });
    expect(row.current_holder.detail_name).toEqual({ label: 'Sam Khan' });
  });

  it('location holder: type = At facility (new key), detail = location name', async () => {
    const row = await rowFor(
      holderShipment('LOC', {
        holder_type: 'location',
        location_id: { _id: 'l1', name: 'Damascus WH', name_ar: 'مستودع' },
      }),
    );
    expect(row.current_holder.type).toEqual({ key: 'holder.at_facility', label: 'At facility' });
    expect(row.current_holder.detail_name).toEqual({ label: 'Damascus WH' });
  });

  it('partner holder: line 1 = carrier (current_account_id), type = Partner, detail = partner.name', async () => {
    const row = await rowFor(
      holderShipment('PRT', {
        holder_type: 'partner',
        partner_id: { _id: 'p1', name: 'Aramex' },
      }),
    );
    expect(row.current_holder.account).toEqual({ label: 'DHL Express' });
    expect(row.current_holder.type).toEqual({ key: 'holder.partner', label: 'Partner' });
    expect(row.current_holder.detail_name).toEqual({ label: 'Aramex' });
  });

  it('sender holder: line 1 = current_account_id name; line 2 = null', async () => {
    const row = await rowFor(holderShipment('SND', { holder_type: 'sender' }));
    expect(row.current_holder).toEqual({
      account: { label: 'DHL Express' },
      type: null,
      detail_name: null,
    });
  });

  it('recipient holder: line 1 = current_account_id name; line 2 = null', async () => {
    const row = await rowFor(holderShipment('RCP', { holder_type: 'recipient' }));
    expect(row.current_holder).toEqual({
      account: { label: 'DHL Express' },
      type: null,
      detail_name: null,
    });
  });

  it('own-account fallback: unresolved current_account_id falls back to the customer own name', async () => {
    // current_account_id points at an id absent from the directory.
    const row = await rowFor(
      holderShipment(
        'FB',
        { holder_type: 'driver', user_id: { first_name: 'A', last_name: 'B' } },
        {
          current_account_id: OTHER,
        },
      ),
    );
    expect(row.current_holder.account).toEqual({ label: 'Acme Retail' });
  });

  it('null fail-neutral: current_account_id null AND no own account name -> account null', async () => {
    installFixtures([
      holderShipment(
        'NN',
        { holder_type: 'driver', user_id: { first_name: 'A', last_name: 'B' } },
        {
          current_account_id: null,
        },
      ),
    ]);
    const result = await getCustomerWorkspace(
      buildContext({
        bucket: 'in_transit',
        account: { _id: CUSTOMER, account_type: 'customer', is_active: true },
      }),
    );
    expect(result.rows[0].current_holder.account).toBeNull();
  });
});

describe('getCustomerWorkspace — recipient, mode, route, scalar fields', () => {
  it('recipient is company-first with name; company is a free label with no id', async () => {
    installFixtures([
      makeShipment({
        _id: 'CO',
        current_status: 'in_transit',
        current_account_id: CUSTOMER,
        recipient: { name: 'Rita R', phone: '9', company_name: 'BigCo LLC' },
      }),
    ]);
    const result = await getCustomerWorkspace(buildContext({ bucket: 'in_transit' }));
    expect(result.rows[0].recipient).toEqual({
      company: { label: 'BigCo LLC' },
      name: { label: 'Rita R' },
    });
  });

  it('recipient name-only when no company_name', async () => {
    installFixtures([
      makeShipment({
        _id: 'NM',
        current_status: 'in_transit',
        current_account_id: CUSTOMER,
        recipient: { name: 'Solo Person', phone: '9' },
      }),
    ]);
    const result = await getCustomerWorkspace(buildContext({ bucket: 'in_transit' }));
    expect(result.rows[0].recipient).toEqual({ company: null, name: { label: 'Solo Person' } });
  });

  it('emits the locked row scalar fields and route city refs', async () => {
    installFixtures([
      makeShipment({
        _id: 'ROW',
        current_status: 'in_transit',
        current_account_id: CUSTOMER,
        reference_number: 'PO-9000',
        package_count: 3,
        from_city_id: { _id: 'cF', name: 'Homs', name_ar: 'حمص' },
        to_city_id: { _id: 'cT', name: 'Latakia', name_ar: 'اللاذقية' },
        last_event_at: new Date('2026-03-01T00:00:00Z'),
      }),
    ]);
    const result = await getCustomerWorkspace(buildContext({ bucket: 'in_transit' }));
    const row = result.rows[0];
    expect(row.id).toBe('ROW');
    expect(row.tracking_id).toBe('ROW-trk');
    expect(row.reference_number).toBe('PO-9000');
    expect(row.package_count).toBe(3);
    expect(row.route.from_city).toEqual({ id: 'cF', label: 'Homs' });
    expect(row.route.to_city).toEqual({ id: 'cT', label: 'Latakia' });
    expect(row.last_event_at).toEqual(new Date('2026-03-01T00:00:00Z'));
    expect(Object.keys(row).sort()).toEqual(
      [
        'current_holder',
        'id',
        'last_event_at',
        'mode',
        'package_count',
        'recipient',
        'reference_number',
        'route',
        'status',
        'task',
        'tracking_id',
      ].sort(),
    );
  });

  it('mode DisplayValue uses the new keys (Private Fleet / Carrier), EN and AR', async () => {
    installFixtures([
      makeShipment({
        _id: 'PV',
        current_status: 'in_transit',
        current_account_id: CUSTOMER,
        fulfillment_type: 'private',
      }),
    ]);
    const en = await getCustomerWorkspace(buildContext({ bucket: 'in_transit', locale: 'en' }));
    expect(en.rows[0].mode).toEqual({ key: 'private', label: 'Private Fleet' });

    installFixtures([
      makeShipment({
        _id: 'NW',
        current_status: 'in_transit',
        current_account_id: CARRIER,
        fulfillment_type: 'network',
      }),
    ]);
    const enN = await getCustomerWorkspace(buildContext({ bucket: 'in_transit', locale: 'en' }));
    expect(enN.rows[0].mode).toEqual({ key: 'network', label: 'Carrier' });
    const arN = await getCustomerWorkspace(buildContext({ bucket: 'in_transit', locale: 'ar' }));
    expect(arN.rows[0].mode).toEqual({
      key: 'network',
      label: mapReadableMessage(messageKeys.shipmentCustomerWorkspace.modeCarrier, 'ar'),
    });
    expect(arN.rows[0].mode.label).not.toBe('Carrier');
  });

  it('status DisplayValue + city labels localize for Arabic', async () => {
    installFixtures([
      makeShipment({
        _id: 'AR',
        current_status: 'in_transit',
        current_account_id: CUSTOMER,
        to_city_id: { _id: 'cT', name: 'Latakia', name_ar: 'اللاذقية' },
      }),
    ]);
    const ar = await getCustomerWorkspace(buildContext({ bucket: 'in_transit', locale: 'ar' }));
    expect(ar.rows[0].status.label).toBe(
      mapReadableMessage(messageKeys.shipmentView.statusInTransit, 'ar'),
    );
    expect(ar.rows[0].route.to_city).toEqual({ id: 'cT', label: 'اللاذقية' });
  });
});

describe('getCustomerWorkspace — task is the resolver descriptor VERBATIM', () => {
  function expectedTask(shipment, ctx) {
    return resolveShipmentNextAction({
      shipment,
      account: ctx.account,
      user: ctx.user,
      userRoles: ctx.userRoles,
      activeMembership: ctx.activeMembership,
      locale: ctx.locale,
    });
  }

  it('private awaiting_pickup (customer holds as account) -> pickup, emitted verbatim', async () => {
    const shipment = makeShipment({
      _id: 'PU',
      current_status: 'awaiting_pickup',
      fulfillment_type: 'private',
      origin_account_id: CUSTOMER,
      current_account_id: CUSTOMER,
      current_holder: { holder_type: 'account', account_id: CUSTOMER },
    });
    installFixtures([shipment]);
    const ctx = buildContext({ bucket: 'awaiting_pickup' });
    const result = await getCustomerWorkspace(ctx);
    const row = result.rows[0];
    expect(row.task.key).toBe('pickup');
    expect(row.task).toEqual(expectedTask(shipment, ctx));
  });

  it('private out_for_delivery to_address (customer admin controls) -> resolver close-out (report_delivered), verbatim', async () => {
    const shipment = makeShipment({
      _id: 'CD',
      current_status: 'out_for_delivery',
      delivery_type: 'to_address',
      fulfillment_type: 'private',
      origin_account_id: CUSTOMER,
      current_account_id: CUSTOMER,
      current_holder: {
        holder_type: 'driver',
        user_id: { _id: 'd1', first_name: 'Dee', last_name: 'River' },
      },
      route_chain: { hops: [] },
    });
    installFixtures([shipment]);
    const ctx = buildContext({ bucket: 'out_for_delivery' });
    const result = await getCustomerWorkspace(ctx);
    const row = result.rows[0];
    // The admin/ops cascade ranks the current-controller close-out
    // (report_delivered Path C) above the driver-facing confirm_delivery.
    // The workspace emits whatever the resolver returns, verbatim.
    expect(row.task.key).toBe('report_delivered');
    expect(row.task).toEqual(expectedTask(shipment, ctx));
  });

  it('network shipment handed to a partner carrier (customer not controller) -> task null/verbatim, never placeholder vocab', async () => {
    const shipment = makeShipment({
      _id: 'HX',
      current_status: 'in_transit',
      fulfillment_type: 'network',
      origin_account_id: CUSTOMER,
      current_account_id: CARRIER,
      current_holder: { holder_type: 'partner', partner_id: { _id: 'p1', name: 'Aramex' } },
      route_chain: { hops: [{ index: 0, type: 'partner', partner_id: 'p1', status: 'active' }] },
    });
    installFixtures([shipment]);
    const ctx = buildContext({ bucket: 'in_transit' });
    const result = await getCustomerWorkspace(ctx);
    const row = result.rows[0];
    // Whatever the cascade yields is emitted verbatim (no suppression,
    // no relabeling); the mockup placeholders never appear.
    expect(row.task).toEqual(expectedTask(shipment, ctx) || null);
    const serialized = JSON.stringify(row.task);
    expect(serialized).not.toContain('assign_driver');
    expect(serialized).not.toContain('hand_to_carrier');
  });
});

// Every backend-emitted SHA-112 message key must resolve to readable EN
// AND AR copy (locked resolution #9 — EN+AR parity). A malformed
// `?bucket=` / `?mode=` surfaces the validator's `withMessage` key through
// `mapReadableMessage`; if the key is unregistered it leaks the raw dotted
// string with no Arabic. These guard against that regression.
describe('getCustomerWorkspace — message keys have EN/AR parity', () => {
  const KEYS = [
    messageKeys.success.shipmentsCustomerWorkspaceFetched,
    messageKeys.validation.shipmentCustomerWorkspaceNotEligible,
    messageKeys.validation.shipmentCustomerWorkspaceRoleInvalid,
    messageKeys.validation.shipmentCustomerWorkspaceBucketInvalid,
    messageKeys.validation.shipmentCustomerWorkspaceModeInvalid,
    messageKeys.shipmentCustomerWorkspace.modePrivateFleet,
    messageKeys.shipmentCustomerWorkspace.modeCarrier,
    messageKeys.shipmentCustomerWorkspace.holderAtFacility,
  ];

  it.each(KEYS)('resolves %s to non-raw EN and a distinct AR label', (key) => {
    const en = mapReadableMessage(key, 'en');
    const ar = mapReadableMessage(key, 'ar');
    expect(en).not.toBe(key); // EN copy registered (not the raw key)
    expect(ar).not.toBe(key); // AR copy registered (not the raw key)
    expect(ar).not.toBe(en); // AR differs from EN (real translation)
  });

  it('the invalid-bucket / invalid-mode validator keys (what a bad query surfaces) are localized, not raw', () => {
    const bucketKey = messageKeys.validation.shipmentCustomerWorkspaceBucketInvalid;
    const modeKey = messageKeys.validation.shipmentCustomerWorkspaceModeInvalid;
    expect(mapReadableMessage(bucketKey, 'en')).toBe('Invalid workspace bucket');
    expect(mapReadableMessage(modeKey, 'en')).toBe('Invalid mode');
    expect(mapReadableMessage(bucketKey, 'ar')).not.toBe('Invalid workspace bucket');
    expect(mapReadableMessage(modeKey, 'ar')).not.toBe('Invalid mode');
  });
});
