// Practical customer-to-delivery lifecycle flows.
//
// These tests intentionally start at createShipment and then drive the
// same service-level lifecycle actions a real request would hit. The
// harness is in-memory, but the routing, eligibility, event projection,
// and action orchestration code is production code.

const mongoose = require('mongoose');

jest.mock('../../src/modules/shipments/shipments.repository', () => ({
    existsByTrackingId: jest.fn(),
    createShipment: jest.fn(),
    findById: jest.fn(),
    updateShipmentProjection: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
    updateShipmentCurrentAccountId: jest.fn(),
    updateShipmentAssignment: jest.fn(),
}));

jest.mock('../../src/modules/shipment_packages/shipment_packages.repository', () => ({
    createMany: jest.fn(),
    findByShipmentId: jest.fn(),
}));

jest.mock('../../src/modules/shipments/events/shipments.events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
    findRecentDriverCompletedShipmentIds: jest.fn(),
}));

jest.mock('../../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
}));

jest.mock('../../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../../src/modules/package_types/package_types.service', () => ({
    getPackageTypeById: jest.fn(),
}));

jest.mock('../../src/modules/locations/locations.repository', () => ({
    findActiveByAccountId: jest.fn(),
    findById: jest.fn(),
}));

jest.mock('../../src/modules/contacts/contacts.service', () => ({
    resolveShipmentContact: jest.fn(),
    resolveShipmentContactWithQuickFill: jest.fn(),
    refreshContactAddressMemory: jest.fn(),
}));

jest.mock('../../src/modules/service_routes/service_routes.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../../src/modules/partners/partners.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
    findUserRolesByUserId: jest.fn(),
    findUserRolesByAccountId: jest.fn(),
    findUserRoleById: jest.fn(),
}));

jest.mock('../../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    findActiveByDriverAccount: jest.fn(),
    createRun: jest.fn(),
    endRunIfNotEnded: jest.fn(),
}));

const shipmentsService = require('../../src/modules/shipments/shipments.service');
const { buildShipmentTimeline } = require('../../src/modules/shipments/shipments.service.timeline');
const {
    resolveShipmentNextAction,
} = require('../../src/modules/shipments/lifecycle/shipments.service.lifecycle.next_action');
const { mapReadableMessage } = require('../../src/utils/responseMessages');
const messageKeys = require('../../src/config/messageKeys.shared.json');
const shipmentsRepository = require('../../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../../src/modules/shipment_packages/shipment_packages.repository');
const shipmentEventsRepository = require('../../src/modules/shipments/events/shipments.events.repository');
const accountsService = require('../../src/modules/accounts/accounts.service');
const destinationsRepository = require('../../src/modules/destinations/destinations.repository');
const packageTypesService = require('../../src/modules/package_types/package_types.service');
const locationsRepository = require('../../src/modules/locations/locations.repository');
const contactsService = require('../../src/modules/contacts/contacts.service');
const serviceRoutesRepository = require('../../src/modules/service_routes/service_routes.repository');
const partnersRepository = require('../../src/modules/partners/partners.repository');
const userRolesRepository = require('../../src/modules/user_roles/user_roles.repository');
const deliveryRunsRepository = require('../../src/modules/delivery_runs/delivery_runs.repository');

const IDS = Object.freeze({
    customerAccount: '507f1f77bcf86cd799439101',
    carrierA: '507f1f77bcf86cd799439201',
    carrierB: '507f1f77bcf86cd799439202',
    customerAdmin: '507f1f77bcf86cd799439301',
    customerDriver: '507f1f77bcf86cd799439302',
    carrierAAdmin: '507f1f77bcf86cd799439401',
    carrierADriver: '507f1f77bcf86cd799439402',
    carrierBAdmin: '507f1f77bcf86cd799439501',
    carrierBDriver: '507f1f77bcf86cd799439502',
    cityFrom: '507f1f77bcf86cd799439601',
    cityTo: '507f1f77bcf86cd799439602',
    customerOriginLocation: '507f1f77bcf86cd799439701',
    carrierAOriginLocation: '507f1f77bcf86cd799439702',
    packageType: '507f1f77bcf86cd799439801',
    regularPartner: '507f1f77bcf86cd799439901',
    regularPartnerRoute: '507f1f77bcf86cd799439902',
    linkedPartnerRoute: '507f1f77bcf86cd799439903',
});

function clone(value) {
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(clone);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
    }
    return value;
}

function id(value) {
    return String(value);
}

function account(_id, account_type, name) {
    return { _id, account_type, name, is_active: true };
}

function driverRole(userId, accountId) {
    return {
        user_id: userId,
        account_id: accountId,
        role: 'driver',
        is_active: true,
        is_deleted: false,
    };
}

function adminContext(accountDoc, userId) {
    return {
        account: accountDoc,
        user: { user_id: userId },
        userRoles: [],
        activeMembership: { role: 'admin' },
        initiated_by_user_id: userId,
    };
}

function driverContext(accountDoc, userId) {
    return {
        account: accountDoc,
        user: { user_id: userId },
        userRoles: [driverRole(userId, accountDoc._id)],
        activeMembership: { role: 'driver' },
        initiated_by_user_id: userId,
    };
}

function liveRun(accountId, driverUserId) {
    return {
        _id: `run-${accountId}-${driverUserId}`,
        account_id: accountId,
        driver_user_id: driverUserId,
        started_at: new Date(),
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
        ended_at: null,
    };
}

function baseCreatePayload(overrides = {}) {
    return {
        recipient: {
            name: 'Recipient Person',
            phone: '+963955501990',
            company_name: 'Recipient Co',
        },
        to_city_id: IDS.cityTo,
        delivery_type: 'to_address',
        area: 'North District',
        address: '15 Delivery Street',
        package_type_id: IDS.packageType,
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        unit_price: 10,
        total_amount: 10,
        reference_number: 'FLOW-REF',
        ...overrides,
    };
}

function eventTypes(db, shipmentId) {
    return (db.events.get(id(shipmentId)) || []).map((event) => event.event_type);
}

function latestShipment(db, shipmentId) {
    return clone(db.shipments.get(id(shipmentId)));
}

// Backend-owned action labels resolved through the same message-key
// dictionary the resolver uses. Tests assert against the dictionary
// value, never a hardcoded copy or a client-side transform of the key
// (Translation Ownership Laws 2, 4, 5).
const DISPATCH_TO_DRIVER_LABEL = mapReadableMessage(
    messageKeys.shipmentAction.dispatchToDriver, 'en'
);
const DRIVER_PICKUP_FOR_DROPOFF_LABEL = mapReadableMessage(
    messageKeys.shipmentAction.driverPickupForDropoff, 'en'
);

// Resolves the production detail/workspace next-action descriptor for
// `actorContext` against the latest in-memory shipment from the flow
// harness. This is the same owning resolver
// (`resolveShipmentNextAction`) the detail and workspace action
// surfaces call — no test-only decision logic.
function nextActionFor(harness, shipmentId, actorContext) {
    return resolveShipmentNextAction({
        shipment: latestShipment(harness.db, shipmentId),
        account: actorContext.account,
        user: actorContext.user,
        userRoles: actorContext.userRoles,
        activeMembership: actorContext.activeMembership,
        locale: 'en',
    });
}

function timelineForShipment(harness, shipmentId) {
    const ship = latestShipment(harness.db, shipmentId);
    const events = clone(harness.db.events.get(id(shipmentId)) || []);
    const accountNames = new Map(
        [...harness.accounts.values()].map((acct) => [
            id(acct._id),
            { id: id(acct._id), name: acct.name },
        ])
    );
    return buildShipmentTimeline({ shipment: ship, events, accountNames }, 'en');
}

const DRIVER_NAMES = Object.freeze({
    [IDS.customerDriver]: 'Customer Driver',
    [IDS.carrierADriver]: 'Carrier A Driver',
    [IDS.carrierBDriver]: 'Carrier B Driver',
});

// Mirrors the read-side scoping in shipments.service.read.js: a driver
// name is only known to a viewer when the driver event was reported by
// that viewer's own account. Other accounts' driver names are never put
// in the map, so they cannot leak into context.
function timelineForViewer(harness, shipmentId, viewer) {
    const ship = latestShipment(harness.db, shipmentId);
    const events = clone(harness.db.events.get(id(shipmentId)) || []);
    const accountNames = new Map(
        [...harness.accounts.values()].map((acct) => [
            id(acct._id),
            { id: id(acct._id), name: acct.name },
        ])
    );
    const driverNames = new Map();
    for (const ev of events) {
        if (id(ev.reported_by_account_id || '') !== id(viewer.accountId)) continue;
        for (const holder of [ev.to_holder, ev.from_holder]) {
            if (holder && holder.holder_type === 'driver' && holder.user_id) {
                const name = DRIVER_NAMES[id(holder.user_id)];
                if (name) driverNames.set(id(holder.user_id), name);
            }
        }
    }
    return buildShipmentTimeline({
        shipment: ship, events, accountNames, driverNames, viewer,
    }, 'en');
}

function setupFlowHarness() {
    const accounts = new Map([
        [IDS.customerAccount, account(IDS.customerAccount, 'customer', 'Customer Co')],
        [IDS.carrierA, account(IDS.carrierA, 'logistics', 'Carrier A')],
        [IDS.carrierB, account(IDS.carrierB, 'logistics', 'Carrier B')],
    ]);
    const cities = new Map([
        [IDS.cityFrom, { _id: IDS.cityFrom, type: 'city', is_active: true, name: 'Origin City' }],
        [IDS.cityTo, { _id: IDS.cityTo, type: 'city', is_active: true, name: 'Destination City' }],
    ]);
    const locations = new Map([
        [IDS.customerOriginLocation, {
            _id: IDS.customerOriginLocation,
            account_id: IDS.customerAccount,
            destination_id: IDS.cityFrom,
            is_active: true,
            contact_name: 'Customer Dock',
            phone_number: '+963955501010',
            name: 'Customer Origin',
        }],
        [IDS.carrierAOriginLocation, {
            _id: IDS.carrierAOriginLocation,
            account_id: IDS.carrierA,
            destination_id: IDS.cityFrom,
            is_active: true,
            contact_name: 'Carrier A Dock',
            phone_number: '+963955502010',
            name: 'Carrier A Origin',
        }],
    ]);
    const routes = new Map([
        [IDS.regularPartnerRoute, {
            _id: IDS.regularPartnerRoute,
            is_active: true,
            origin_location_id: IDS.carrierAOriginLocation,
            hops: [
                { index: 0, type: 'partner', partner_id: IDS.regularPartner },
            ],
        }],
        [IDS.linkedPartnerRoute, {
            _id: IDS.linkedPartnerRoute,
            is_active: true,
            origin_location_id: IDS.carrierAOriginLocation,
            hops: [
                { index: 0, type: 'account', account_id: IDS.carrierB },
            ],
        }],
    ]);
    const db = {
        nextShipmentNo: 1,
        nextContactNo: 1,
        shipments: new Map(),
        packages: new Map(),
        events: new Map(),
        liveRuns: new Map(),
    };

    const session = {
        withTransaction: jest.fn(async (callback) => callback()),
        endSession: jest.fn(),
    };
    jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

    shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
    shipmentsRepository.createShipment.mockImplementation(async (data) => {
        const shipment = {
            _id: `507f1f77bcf86cd79943${String(db.nextShipmentNo).padStart(4, '0')}`,
            ...clone(data),
        };
        db.nextShipmentNo += 1;
        db.shipments.set(id(shipment._id), clone(shipment));
        return clone(shipment);
    });
    shipmentsRepository.findById.mockImplementation(async (shipmentId) => {
        const shipment = db.shipments.get(id(shipmentId));
        return shipment ? clone(shipment) : null;
    });
    shipmentsRepository.updateShipmentProjection.mockImplementation(async (shipmentId, projection) => {
        const key = id(shipmentId);
        const shipment = db.shipments.get(key);
        if (!shipment) return null;
        const updated = { ...shipment, ...clone(projection) };
        db.shipments.set(key, updated);
        return clone(updated);
    });
    shipmentsRepository.updateShipmentRouteChain.mockImplementation(async (shipmentId, hops) => {
        const key = id(shipmentId);
        const shipment = db.shipments.get(key);
        if (!shipment) return null;
        const updated = { ...shipment, route_chain: { hops: clone(hops) } };
        db.shipments.set(key, updated);
        return clone(updated);
    });
    shipmentsRepository.updateShipmentCurrentAccountId.mockImplementation(async (shipmentId, accountId) => {
        const key = id(shipmentId);
        const shipment = db.shipments.get(key);
        if (!shipment) return null;
        const updated = { ...shipment, current_account_id: accountId };
        db.shipments.set(key, updated);
        return clone(updated);
    });

    shipmentPackagesRepository.createMany.mockImplementation(async (rows) => {
        for (const row of rows) {
            const existing = db.packages.get(id(row.shipment_id)) || [];
            existing.push(clone(row));
            db.packages.set(id(row.shipment_id), existing);
        }
        return clone(rows);
    });
    shipmentPackagesRepository.findByShipmentId.mockImplementation(async (shipmentId) => {
        return clone(db.packages.get(id(shipmentId)) || []);
    });

    shipmentEventsRepository.getNextSequenceNo.mockImplementation(async (shipmentId) => {
        return (db.events.get(id(shipmentId)) || []).length + 1;
    });
    shipmentEventsRepository.createShipmentEvent.mockImplementation(async (event) => {
        const key = id(event.shipment_id);
        const row = {
            _id: `event-${key}-${event.sequence_no}`,
            created_at: new Date(),
            ...clone(event),
        };
        const existing = db.events.get(key) || [];
        existing.push(row);
        db.events.set(key, existing);
        return clone(row);
    });
    shipmentEventsRepository.findByShipmentId.mockImplementation(async (shipmentId) => {
        return clone(db.events.get(id(shipmentId)) || []);
    });
    shipmentEventsRepository.findRecentDriverCompletedShipmentIds.mockResolvedValue([]);

    accountsService.getAccountById.mockImplementation(async (accountId) => clone(accounts.get(id(accountId)) || null));
    destinationsRepository.findById.mockImplementation(async (cityId) => clone(cities.get(id(cityId)) || null));
    packageTypesService.getPackageTypeById.mockImplementation(async (packageTypeId) => {
        if (id(packageTypeId) !== IDS.packageType) return null;
        return { _id: IDS.packageType, name: 'Box', is_active: true };
    });
    locationsRepository.findActiveByAccountId.mockImplementation(async (accountId) => {
        return [...locations.values()]
            .filter((location) => id(location.account_id) === id(accountId) && location.is_active === true)
            .map(clone);
    });
    locationsRepository.findById.mockImplementation(async (locationId) => clone(locations.get(id(locationId)) || null));
    contactsService.resolveShipmentContact.mockImplementation(async ({ name, phone_number }) => ({
        contact_id: `507f1f77bcf86cd79944${String(db.nextContactNo++).padStart(4, '0')}`,
        name,
        phone_number,
    }));
    contactsService.resolveShipmentContactWithQuickFill.mockImplementation(async ({ name, phone_number }) => ({
        contact_id: `507f1f77bcf86cd79944${String(db.nextContactNo++).padStart(4, '0')}`,
        name,
        phone_number,
    }));
    serviceRoutesRepository.findById.mockImplementation(async (routeId) => clone(routes.get(id(routeId)) || null));
    partnersRepository.findById.mockImplementation(async (partnerId) => {
        if (id(partnerId) !== IDS.regularPartner) return null;
        return {
            _id: IDS.regularPartner,
            account_id: IDS.carrierA,
            linked_account_id: null,
            is_active: true,
            is_deleted: false,
            name: 'Regular Partner',
        };
    });
    userRolesRepository.findUserRole.mockImplementation(async ({ user_id, account_id, role }) => {
        if (role !== 'driver') return null;
        return driverRole(user_id, account_id);
    });
    deliveryRunsRepository.findCurrentRunByDriverAccount.mockImplementation(async ({ account_id, driver_user_id }) => {
        return clone(db.liveRuns.get(`${account_id}:${driver_user_id}`) || null);
    });

    return {
        db,
        accounts,
        setLiveRun(accountId, driverUserId) {
            db.liveRuns.set(`${accountId}:${driverUserId}`, liveRun(accountId, driverUserId));
        },
    };
}

describe('shipments practical flows - customer to delivery', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('customer private fleet to address: create -> pickup -> out_for_delivery -> confirm_delivery', async () => {
        const harness = setupFlowHarness();
        const customer = harness.accounts.get(IDS.customerAccount);
        harness.setLiveRun(IDS.customerAccount, IDS.customerDriver);

        const created = await shipmentsService.createShipment(
            baseCreatePayload({ fulfillment_type: 'private' }),
            {
                created_by: IDS.customerAdmin,
                account: customer,
                membership: { role: 'admin' },
            }
        );
        const shipmentId = created.shipment._id;

        await shipmentsService.performPickupAction(
            shipmentId,
            {},
            driverContext(customer, IDS.customerDriver)
        );
        expect(latestShipment(harness.db, shipmentId)).toEqual(expect.objectContaining({
            current_status: 'out_for_delivery',
            current_account_id: IDS.customerAccount,
            current_holder: expect.objectContaining({
                holder_type: 'driver',
                user_id: IDS.customerDriver,
            }),
        }));

        await shipmentsService.performConfirmDeliveryAction(
            shipmentId,
            {},
            driverContext(customer, IDS.customerDriver)
        );

        expect(latestShipment(harness.db, shipmentId)).toEqual(expect.objectContaining({
            current_status: 'delivered',
            current_account_id: IDS.customerAccount,
            current_holder: expect.objectContaining({ holder_type: 'recipient' }),
        }));
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'out_for_delivery',
            'delivered',
        ]);

        // Private fleet has no carrier route hops: the public story is the
        // four-step backbone with no partner handoff and no arrival entry.
        const timeline = timelineForShipment(harness, shipmentId);
        expect(timeline.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'out_for_delivery',
            'delivered',
        ]);
        expect(timeline.map((entry) => entry.status)).toEqual([
            'completed',
            'completed',
            'completed',
            'current',
        ]);
        expect(timeline.some((entry) => entry.actor_label !== undefined)).toBe(false);
        expect(timeline.some((entry) => entry.context !== undefined)).toBe(false);
        const serialized = JSON.stringify(timeline);
        expect(serialized).not.toMatch(/user_id|driver|admin/i);
        expect(serialized).not.toMatch(/account_id|reported_by_account_id|route_chain/);
    });

    it('customer carrier shipment with regular partner: create -> carrier pickup -> receipt -> partner handoff -> report delivery', async () => {
        const harness = setupFlowHarness();
        const customer = harness.accounts.get(IDS.customerAccount);
        const carrierA = harness.accounts.get(IDS.carrierA);

        const created = await shipmentsService.createShipment(
            baseCreatePayload({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                service_route_id: IDS.regularPartnerRoute,
            }),
            {
                created_by: IDS.customerAdmin,
                account: customer,
                membership: { role: 'admin' },
            }
        );
        const shipmentId = created.shipment._id;

        await shipmentsService.performPickupAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );
        await shipmentsService.performTransferToAccountAction(
            shipmentId,
            {},
            adminContext(customer, IDS.customerAdmin)
        );
        await shipmentsService.performReceiveFromAccountAction(
            shipmentId,
            {},
            adminContext(carrierA, IDS.carrierAAdmin)
        );
        await shipmentsService.performDispatchToDriverAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );
        await shipmentsService.performTransferToPartnerAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );

        expect(latestShipment(harness.db, shipmentId)).toEqual(expect.objectContaining({
            current_status: 'in_transit',
            current_account_id: IDS.carrierA,
            current_holder: expect.objectContaining({
                holder_type: 'partner',
                partner_id: IDS.regularPartner,
            }),
        }));

        await shipmentsService.performReportDeliveredAction(
            shipmentId,
            {},
            adminContext(carrierA, IDS.carrierAAdmin)
        );

        const finalShipment = latestShipment(harness.db, shipmentId);
        expect(finalShipment).toEqual(expect.objectContaining({
            current_status: 'delivered',
            current_account_id: IDS.carrierA,
            current_holder: expect.objectContaining({ holder_type: 'recipient' }),
        }));
        expect(finalShipment.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierA, status: 'completed' }),
            expect.objectContaining({ index: 1, type: 'partner', partner_id: IDS.regularPartner, status: 'active' }),
        ]);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred',
            'transferred',
            'transferred',
            'transferred',
            'delivered',
        ]);

        // Carrier A is the only account route hop; the off-platform regular
        // partner is the destination leg, so there is a handoff entry
        // (actor Carrier A) but no `arrived_at_destination_city` and no
        // logistics destination participant name.
        const timeline = timelineForShipment(harness, shipmentId);
        expect(timeline.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'handed_to_shipping_partner',
            'heading_to_destination_city',
            'out_for_delivery',
            'delivered',
        ]);
        expect(timeline.map((entry) => entry.status)).toEqual([
            'completed',
            'completed',
            'completed',
            'completed',
            'completed',
            'current',
        ]);
        const byKey = Object.fromEntries(timeline.map((entry) => [entry.key, entry]));
        expect(byKey.handed_to_shipping_partner.actor_label).toBe('Carrier A');
        expect(byKey.arrived_at_destination_city).toBeUndefined();
        // Public story has no context / driver / id leaks.
        expect(timeline.some((entry) => entry.context !== undefined)).toBe(false);
        const serialized = JSON.stringify(timeline);
        expect(serialized).not.toMatch(/user_id|driver|admin/i);
        expect(serialized).not.toMatch(/account_id|reported_by_account_id|route_chain/);

        // Authorized: Carrier A confirmed its own receipt; the regular
        // partner handled last mile so there is no own-driver context.
        const asA = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierA, accountType: 'logistics', visibility: 'context',
        });
        const aByKey = Object.fromEntries(asA.map((entry) => [entry.key, entry]));
        expect(aByKey.handed_to_shipping_partner.context.receipt_status.key).toBe('confirmed');
        expect(aByKey.delivered.context).toBeUndefined();
        expect(JSON.stringify(asA)).not.toMatch(/account_id|user_id|route_chain/);
    });

    it('customer carrier shipment with linked partner account: create -> carrier A -> carrier B -> last-mile delivery', async () => {
        const harness = setupFlowHarness();
        const customer = harness.accounts.get(IDS.customerAccount);
        const carrierA = harness.accounts.get(IDS.carrierA);
        const carrierB = harness.accounts.get(IDS.carrierB);
        harness.setLiveRun(IDS.carrierB, IDS.carrierBDriver);

        const created = await shipmentsService.createShipment(
            baseCreatePayload({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                service_route_id: IDS.linkedPartnerRoute,
            }),
            {
                created_by: IDS.customerAdmin,
                account: customer,
                membership: { role: 'admin' },
            }
        );
        const shipmentId = created.shipment._id;

        await shipmentsService.performPickupAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );
        await shipmentsService.performTransferToAccountAction(
            shipmentId,
            {},
            adminContext(customer, IDS.customerAdmin)
        );
        await shipmentsService.performReceiveFromAccountAction(
            shipmentId,
            {},
            adminContext(carrierA, IDS.carrierAAdmin)
        );
        await shipmentsService.performDispatchToDriverAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );
        await shipmentsService.performTransferToAccountAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );
        await shipmentsService.performReceiveFromAccountAction(
            shipmentId,
            {},
            adminContext(carrierB, IDS.carrierBAdmin)
        );
        await shipmentsService.performDispatchToDriverAction(
            shipmentId,
            {},
            driverContext(carrierB, IDS.carrierBDriver)
        );

        expect(latestShipment(harness.db, shipmentId)).toEqual(expect.objectContaining({
            current_status: 'out_for_delivery',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({
                holder_type: 'driver',
                user_id: IDS.carrierBDriver,
            }),
        }));

        await shipmentsService.performConfirmDeliveryAction(
            shipmentId,
            {},
            driverContext(carrierB, IDS.carrierBDriver)
        );

        const finalShipment = latestShipment(harness.db, shipmentId);
        expect(finalShipment).toEqual(expect.objectContaining({
            current_status: 'delivered',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({ holder_type: 'recipient' }),
        }));
        expect(finalShipment.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierA, status: 'completed' }),
            expect.objectContaining({ index: 1, type: 'account', account_id: IDS.carrierB, status: 'active' }),
        ]);
        expect(finalShipment.route_chain.hops[1].received_at).toBeInstanceOf(Date);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred',
            'transferred',
            'transferred',
            'transferred',
            'transferred',
            'transferred',
            'out_for_delivery',
            'delivered',
        ]);

        const timeline = timelineForShipment(harness, shipmentId);
        expect(timeline.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'handed_to_shipping_partner',
            'heading_to_destination_city',
            'arrived_at_destination_city',
            'out_for_delivery',
            'delivered',
        ]);
        expect(timeline.map((entry) => entry.status)).toEqual([
            'completed',
            'completed',
            'completed',
            'completed',
            'completed',
            'completed',
            'current',
        ]);
        const byKey = Object.fromEntries(timeline.map((entry) => [entry.key, entry]));
        expect(byKey.handed_to_shipping_partner.actor_label).toBe('Carrier A');
        expect(byKey.arrived_at_destination_city.actor_label).toBe('Carrier B');
        // Public story has no `context`, no driver names, no IDs.
        const serialized = JSON.stringify(timeline);
        expect(serialized).not.toMatch(/user_id|driver|admin/i);
        expect(serialized).not.toMatch(/account_id|route_chain/);

        // Authorized context: Carrier B viewing its own context-visible
        // response sees its own final-mile driver + confirmed receipt.
        const asB = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierB, accountType: 'logistics', visibility: 'context',
        });
        const bByKey = Object.fromEntries(asB.map((entry) => [entry.key, entry]));
        expect(bByKey.arrived_at_destination_city.context.receipt_status.key).toBe('confirmed');
        expect(bByKey.out_for_delivery.context.driver_name).toBe('Carrier B Driver');
        expect(bByKey.delivered.context.driver_name).toBe('Carrier B Driver');

        // Carrier A sees its own confirmed receipt but never Carrier B's
        // driver name or another account's context.
        const asA = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierA, accountType: 'logistics', visibility: 'context',
        });
        const aByKey = Object.fromEntries(asA.map((entry) => [entry.key, entry]));
        expect(aByKey.handed_to_shipping_partner.context.receipt_status.key).toBe('confirmed');
        expect(aByKey.out_for_delivery.context).toBeUndefined();
        expect(aByKey.delivered.context).toBeUndefined();
        const asASerialized = JSON.stringify(asA);
        expect(asASerialized).not.toMatch(/Carrier B Driver/);
        expect(asASerialized).not.toMatch(/account_id|user_id|route_chain/);
    });

    // Flow:
    // customer driver pickup
    // customer driver handover to logistics A
    // logistics A admin confirms receipt
    // logistics A driver picks up
    // logistics A driver hands over to logistics B
    // logistics B admin confirms receipt
    // logistics B driver picks up
    // active run -> out_for_delivery
    // confirm delivery
    it('customer carrier shipment with linked partner account: customer driver hands over to A, A confirms receipt, A driver hands over to B, and B delivers', async () => {
        const harness = setupFlowHarness();
        const customer = harness.accounts.get(IDS.customerAccount);
        const carrierA = harness.accounts.get(IDS.carrierA);
        const carrierB = harness.accounts.get(IDS.carrierB);
        harness.setLiveRun(IDS.carrierB, IDS.carrierBDriver);

        const created = await shipmentsService.createShipment(
            baseCreatePayload({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                service_route_id: IDS.linkedPartnerRoute,
            }),
            {
                created_by: IDS.customerAdmin,
                account: customer,
                membership: { role: 'admin' },
            }
        );
        const shipmentId = created.shipment._id;

        await shipmentsService.performPickupAction(
            shipmentId,
            {},
            driverContext(customer, IDS.customerDriver)
        );
        await shipmentsService.performTransferToAccountAction(
            shipmentId,
            {},
            driverContext(customer, IDS.customerDriver)
        );

        // Checkpoint 1: customer driver has handed over to logistics A;
        // A admin has NOT yet confirmed receipt (route hop 0 received_at
        // is still null). A admin's next action is to confirm receipt.
        const aAdminBeforeReceipt = nextActionFor(
            harness, shipmentId, adminContext(carrierA, IDS.carrierAAdmin)
        );
        expect(aAdminBeforeReceipt.key).toBe('receive_from_account');

        // Lazy-admin / no-receipt driver pickup is allowed: the A driver
        // can already pick up custody (no-reliance path). Because
        // logistics B is downstream, this is a dropoff pickup, so the
        // backend-owned label is the dropoff label, not the final-mile
        // delivery label.
        const aDriverBeforeReceipt = nextActionFor(
            harness, shipmentId, driverContext(carrierA, IDS.carrierADriver)
        );
        expect(aDriverBeforeReceipt.key).toBe('dispatch_to_driver');
        expect(aDriverBeforeReceipt.label).toBe(DRIVER_PICKUP_FOR_DROPOFF_LABEL);

        await shipmentsService.performReceiveFromAccountAction(
            shipmentId,
            {},
            adminContext(carrierA, IDS.carrierAAdmin)
        );

        const prePickupAtCarrierA = latestShipment(harness.db, shipmentId);
        expect(prePickupAtCarrierA).toEqual(expect.objectContaining({
            current_status: 'in_transit',
            current_account_id: IDS.carrierA,
            current_holder: expect.objectContaining({
                holder_type: 'account',
                account_id: IDS.carrierA,
            }),
        }));
        expect(prePickupAtCarrierA.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierA, status: 'active' }),
            expect.objectContaining({ index: 1, type: 'account', account_id: IDS.carrierB, status: 'pending' }),
        ]);
        expect(prePickupAtCarrierA.route_chain.hops[0].received_at).toBeInstanceOf(Date);

        // Checkpoint 2: logistics A admin has just confirmed receipt
        // (route hop 0 received_at is now stamped) and logistics B is
        // still a pending downstream hop. The canonical lifecycle
        // contract is that A admin/ops must now DISPATCH the parcel to
        // an A driver to carry it onward toward B — not "Report
        // Handover" (transfer_to_account) account-to-account, and not
        // close it out as delivered.
        const aAdminAfterReceipt = nextActionFor(
            harness, shipmentId, adminContext(carrierA, IDS.carrierAAdmin)
        );
        expect(aAdminAfterReceipt.key).toBe('dispatch_to_driver');
        expect(aAdminAfterReceipt.key).not.toBe('transfer_to_account');
        expect(aAdminAfterReceipt.key).not.toBe('report_delivered');
        expect(aAdminAfterReceipt.label).toBe(DISPATCH_TO_DRIVER_LABEL);
        expect(aAdminAfterReceipt.requires).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'driver_user_id', required: true }),
        ]));

        // The A driver next action is unchanged by the admin receipt:
        // still a dispatch-to-driver pickup, still the backend-owned
        // dropoff label because logistics B is downstream.
        const aDriverAfterReceipt = nextActionFor(
            harness, shipmentId, driverContext(carrierA, IDS.carrierADriver)
        );
        expect(aDriverAfterReceipt.key).toBe('dispatch_to_driver');
        expect(aDriverAfterReceipt.label).toBe(DRIVER_PICKUP_FOR_DROPOFF_LABEL);

        await shipmentsService.performDispatchToDriverAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );
        await shipmentsService.performTransferToAccountAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );
        await shipmentsService.performReceiveFromAccountAction(
            shipmentId,
            {},
            adminContext(carrierB, IDS.carrierBAdmin)
        );
        await shipmentsService.performDispatchToDriverAction(
            shipmentId,
            {},
            driverContext(carrierB, IDS.carrierBDriver)
        );

        expect(latestShipment(harness.db, shipmentId)).toEqual(expect.objectContaining({
            current_status: 'out_for_delivery',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({
                holder_type: 'driver',
                user_id: IDS.carrierBDriver,
            }),
        }));

        await shipmentsService.performConfirmDeliveryAction(
            shipmentId,
            {},
            driverContext(carrierB, IDS.carrierBDriver)
        );

        const finalShipment = latestShipment(harness.db, shipmentId);
        expect(finalShipment).toEqual(expect.objectContaining({
            current_status: 'delivered',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({ holder_type: 'recipient' }),
        }));
        expect(finalShipment.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierA, status: 'completed' }),
            expect.objectContaining({ index: 1, type: 'account', account_id: IDS.carrierB, status: 'active' }),
        ]);
        expect(finalShipment.route_chain.hops[0].received_at).toBeInstanceOf(Date);
        expect(finalShipment.route_chain.hops[1].received_at).toBeInstanceOf(Date);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred',
            'transferred',
            'transferred',
            'transferred',
            'transferred',
            'transferred',
            'out_for_delivery',
            'delivered',
        ]);

        // Explicit receipts at both carriers: full public backbone.
        const timeline = timelineForShipment(harness, shipmentId);
        expect(timeline.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'handed_to_shipping_partner',
            'heading_to_destination_city',
            'arrived_at_destination_city',
            'out_for_delivery',
            'delivered',
        ]);
        expect(timeline.map((entry) => entry.status)).toEqual([
            'completed',
            'completed',
            'completed',
            'completed',
            'completed',
            'completed',
            'current',
        ]);
        const byKey = Object.fromEntries(timeline.map((entry) => [entry.key, entry]));
        expect(byKey.handed_to_shipping_partner.actor_label).toBe('Carrier A');
        expect(byKey.arrived_at_destination_city.actor_label).toBe('Carrier B');
        expect(timeline.some((entry) => entry.context !== undefined)).toBe(false);
        const serialized = JSON.stringify(timeline);
        expect(serialized).not.toMatch(/user_id|driver|admin/i);
        expect(serialized).not.toMatch(/account_id|reported_by_account_id|route_chain/);

        // Authorized: each carrier sees its OWN confirmed receipt and its
        // own final-mile driver; neither inherits the other's context.
        const asB = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierB, accountType: 'logistics', visibility: 'context',
        });
        const bByKey = Object.fromEntries(asB.map((entry) => [entry.key, entry]));
        expect(bByKey.arrived_at_destination_city.context.receipt_status.key).toBe('confirmed');
        expect(bByKey.out_for_delivery.context.driver_name).toBe('Carrier B Driver');
        expect(bByKey.delivered.context.driver_name).toBe('Carrier B Driver');
        expect(bByKey.handed_to_shipping_partner.context).toBeUndefined();

        const asA = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierA, accountType: 'logistics', visibility: 'context',
        });
        const aByKey = Object.fromEntries(asA.map((entry) => [entry.key, entry]));
        expect(aByKey.handed_to_shipping_partner.context.receipt_status.key).toBe('confirmed');
        expect(aByKey.out_for_delivery.context).toBeUndefined();
        expect(aByKey.delivered.context).toBeUndefined();
        expect(JSON.stringify(asA)).not.toMatch(/Carrier B Driver/);
    });

    it('customer carrier shipment with linked partner account: customer driver hands over to A, A driver hands over to B, and B delivers', async () => {
        const harness = setupFlowHarness();
        const customer = harness.accounts.get(IDS.customerAccount);
        const carrierA = harness.accounts.get(IDS.carrierA);
        const carrierB = harness.accounts.get(IDS.carrierB);
        harness.setLiveRun(IDS.carrierB, IDS.carrierBDriver);

        const created = await shipmentsService.createShipment(
            baseCreatePayload({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                service_route_id: IDS.linkedPartnerRoute,
            }),
            {
                created_by: IDS.customerAdmin,
                account: customer,
                membership: { role: 'admin' },
            }
        );
        const shipmentId = created.shipment._id;

        await shipmentsService.performPickupAction(
            shipmentId,
            {},
            driverContext(customer, IDS.customerDriver)
        );
        await shipmentsService.performTransferToAccountAction(
            shipmentId,
            {},
            driverContext(customer, IDS.customerDriver)
        );

        const prePickupAtCarrierA = latestShipment(harness.db, shipmentId);
        expect(prePickupAtCarrierA).toEqual(expect.objectContaining({
            current_status: 'in_transit',
            current_account_id: IDS.carrierA,
            current_holder: expect.objectContaining({
                holder_type: 'account',
                account_id: IDS.carrierA,
            }),
        }));
        expect(prePickupAtCarrierA.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierA, status: 'active', received_at: null }),
            expect.objectContaining({ index: 1, type: 'account', account_id: IDS.carrierB, status: 'pending' }),
        ]);

        // Lazy-admin variant: A admin never confirmed receipt (route
        // hop 0 received_at is null). A admin's next action is to
        // confirm receipt, while the A driver can already continue the
        // shipment via the no-reliance dispatch path without waiting for
        // that admin receipt.
        const lazyAAdminBeforePickup = nextActionFor(
            harness, shipmentId, adminContext(carrierA, IDS.carrierAAdmin)
        );
        expect(lazyAAdminBeforePickup.key).toBe('receive_from_account');
        const lazyADriverBeforePickup = nextActionFor(
            harness, shipmentId, driverContext(carrierA, IDS.carrierADriver)
        );
        expect(lazyADriverBeforePickup.key).toBe('dispatch_to_driver');

        await shipmentsService.performDispatchToDriverAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );
        await shipmentsService.performTransferToAccountAction(
            shipmentId,
            {},
            driverContext(carrierA, IDS.carrierADriver)
        );
        await shipmentsService.performReceiveFromAccountAction(
            shipmentId,
            {},
            adminContext(carrierB, IDS.carrierBAdmin)
        );
        await shipmentsService.performDispatchToDriverAction(
            shipmentId,
            {},
            driverContext(carrierB, IDS.carrierBDriver)
        );

        expect(latestShipment(harness.db, shipmentId)).toEqual(expect.objectContaining({
            current_status: 'out_for_delivery',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({
                holder_type: 'driver',
                user_id: IDS.carrierBDriver,
            }),
        }));

        await shipmentsService.performConfirmDeliveryAction(
            shipmentId,
            {},
            driverContext(carrierB, IDS.carrierBDriver)
        );

        const finalShipment = latestShipment(harness.db, shipmentId);
        expect(finalShipment).toEqual(expect.objectContaining({
            current_status: 'delivered',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({ holder_type: 'recipient' }),
        }));
        expect(finalShipment.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierA, status: 'completed', received_at: null }),
            expect.objectContaining({ index: 1, type: 'account', account_id: IDS.carrierB, status: 'active' }),
        ]);
        expect(finalShipment.route_chain.hops[1].received_at).toBeInstanceOf(Date);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred', // customer driver → A account (transfer_to_account)
            'transferred', // A account → A driver (dispatch_to_driver)
            'transferred', // A driver → B account (transfer_to_account, no-reliance from unreceived A hop)
            'transferred', // B account receives (receive_from_account stamps received_at on B)
            'transferred', // B account → B driver (dispatch_to_driver)
            'out_for_delivery', // live-run fanout from B driver self-dispatch
            'delivered',
        ]);

        // Lazy-admin variant: A admin never confirmed receipt (route hop 0 has
        // received_at: null). Public story must still emit the clean
        // shipping-partner handoff because downstream events (A driver
        // dispatch + transfer to B) prove the shipment continued.
        const timeline = timelineForShipment(harness, shipmentId);
        expect(timeline.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'handed_to_shipping_partner',
            'heading_to_destination_city',
            'arrived_at_destination_city',
            'out_for_delivery',
            'delivered',
        ]);
        expect(timeline.map((entry) => entry.status)).toEqual([
            'completed',
            'completed',
            'completed',
            'completed',
            'completed',
            'completed',
            'current',
        ]);
        const byKey = Object.fromEntries(timeline.map((entry) => [entry.key, entry]));
        expect(byKey.handed_to_shipping_partner.actor_label).toBe('Carrier A');
        expect(byKey.arrived_at_destination_city.actor_label).toBe('Carrier B');
        // Public story exposes no inferred-receipt context.
        expect(timeline.some((entry) => entry.context !== undefined)).toBe(false);

        // Authorized context: Carrier A never confirmed receipt but
        // continued the shipment via its own driver action — its own
        // entry shows inferred receipt to the Carrier A viewer only.
        const asA = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierA, accountType: 'logistics', visibility: 'context',
        });
        const aByKey = Object.fromEntries(asA.map((entry) => [entry.key, entry]));
        expect(aByKey.handed_to_shipping_partner.context.receipt_status.key).toBe('inferred');
        expect(aByKey.handed_to_shipping_partner.context.inferred_from.key).toBe('driver_action');
        expect(JSON.stringify(asA)).not.toMatch(/Carrier B Driver|account_id|user_id|route_chain/);

        // Carrier B sees confirmed receipt + its own final-mile driver,
        // and does not inherit Carrier A's inferred-receipt context.
        const asB = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierB, accountType: 'logistics', visibility: 'context',
        });
        const bByKey = Object.fromEntries(asB.map((entry) => [entry.key, entry]));
        expect(bByKey.handed_to_shipping_partner.context).toBeUndefined();
        expect(bByKey.arrived_at_destination_city.context.receipt_status.key).toBe('confirmed');
        expect(bByKey.delivered.context.driver_name).toBe('Carrier B Driver');
    });
});
