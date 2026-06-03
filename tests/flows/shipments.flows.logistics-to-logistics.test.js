// Practical logistics-to-logistics lifecycle flows.
//
// These flows start at createShipment with a logistics origin account,
// then move through the real lifecycle action handlers for account
// handoff, receipt, driver pickup, delivery run, delivery, and collection.

const {
    IDS,
    shipmentsService,
    adminContext,
    driverContext,
    logisticsMembership,
    baseLogisticsCreatePayload,
    eventTypes,
    latestShipment,
    setupFlowHarness,
} = require('./support/shipmentsFlowHarness');
const { buildShipmentTimeline } = require('../../src/modules/shipments/shipments.service.timeline');

function timelineForShipment(harness, shipmentId) {
    const ship = harness.db.shipments.get(String(shipmentId));
    const events = (harness.db.events.get(String(shipmentId)) || []).map((event) => ({ ...event }));
    const accountNames = new Map(
        [...harness.accounts.values()].map((acct) => [
            String(acct._id),
            { id: String(acct._id), name: acct.name },
        ])
    );
    return buildShipmentTimeline({ shipment: ship, events, accountNames }, 'en');
}

const DRIVER_NAMES = Object.freeze({
    [IDS.carrierADriver]: 'Carrier A Driver',
    [IDS.carrierBDriver]: 'Carrier B Driver',
});

// Mirrors the read-side scoping in shipments.service.read.js: a driver
// name is only known to a viewer when the driver event was reported by
// that viewer's own account. Other accounts' drivers never enter the map,
// so they cannot leak into authorized context.
function timelineForViewer(harness, shipmentId, viewer) {
    const ship = harness.db.shipments.get(String(shipmentId));
    const events = (harness.db.events.get(String(shipmentId)) || []).map((event) => ({ ...event }));
    const accountNames = new Map(
        [...harness.accounts.values()].map((acct) => [
            String(acct._id),
            { id: String(acct._id), name: acct.name },
        ])
    );
    const driverNames = new Map();
    for (const ev of events) {
        if (String(ev.reported_by_account_id || '') !== String(viewer.accountId)) continue;
        for (const holder of [ev.to_holder, ev.from_holder]) {
            if (holder && holder.holder_type === 'driver' && holder.user_id) {
                const name = DRIVER_NAMES[String(holder.user_id)];
                if (name) driverNames.set(String(holder.user_id), name);
            }
        }
    }
    return buildShipmentTimeline({
        shipment: ship, events, accountNames, driverNames, viewer,
    }, 'en');
}

async function createLogisticsShipment(harness, overrides = {}) {
    const carrierA = harness.accounts.get(IDS.carrierA);
    return shipmentsService.createShipment(
        baseLogisticsCreatePayload(overrides),
        {
            created_by: IDS.carrierAAdmin,
            account: carrierA,
            membership: logisticsMembership(IDS.carrierA),
        }
    );
}

async function carrierATransfersToCarrierB({ shipmentId, carrierA }) {
    await shipmentsService.performPickupAction(
        shipmentId,
        {},
        driverContext(carrierA, IDS.carrierADriver)
    );
    await shipmentsService.performTransferToAccountAction(
        shipmentId,
        {},
        driverContext(carrierA, IDS.carrierADriver)
    );
}

async function carrierBDriverStartsLastMile({ harness, shipmentId, carrierB }) {
    harness.setLiveRun(IDS.carrierB, IDS.carrierBDriver);
    await shipmentsService.performDispatchToDriverAction(
        shipmentId,
        {},
        driverContext(carrierB, IDS.carrierBDriver)
    );
}

describe('shipments practical flows - logistics to logistics', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    // Flow:
    // logistics A creates to-address shipment
    // logistics A driver pickup
    // logistics A driver handover to logistics B
    // logistics B admin confirms receipt
    // logistics B driver picks up
    // active run -> out_for_delivery
    // confirm delivery
    it('to-address with receipt: logistics A driver hands over to B, B confirms receipt, and B driver delivers', async () => {
        const harness = setupFlowHarness();
        const carrierA = harness.accounts.get(IDS.carrierA);
        const carrierB = harness.accounts.get(IDS.carrierB);

        const created = await createLogisticsShipment(harness, { delivery_type: 'to_address' });
        const shipmentId = created.shipment._id;

        await carrierATransfersToCarrierB({ shipmentId, carrierA });
        await shipmentsService.performReceiveFromAccountAction(
            shipmentId,
            {},
            adminContext(carrierB, IDS.carrierBAdmin)
        );
        await carrierBDriverStartsLastMile({ harness, shipmentId, carrierB });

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
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierB, status: 'active' }),
        ]);
        expect(finalShipment.route_chain.hops[0].received_at).toBeInstanceOf(Date);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred',
            'transferred',
            'transferred',
            'out_for_delivery',
            'delivered',
        ]);

        // Carrier B is the only account route hop (logistics-A origin is
        // not a route_chain account hop), so the destination participant is
        // named on `handed_to_shipping_partner` and there is no separate
        // `arrived_at_destination_city`.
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
        expect(byKey.handed_to_shipping_partner.actor_label).toBe('Carrier B');
        expect(timeline.some((entry) => entry.context !== undefined)).toBe(false);
        const serialized = JSON.stringify(timeline);
        expect(serialized).not.toMatch(/user_id|driver|admin/i);
        expect(serialized).not.toMatch(/account_id|reported_by_account_id|route_chain/);

        // Authorized: Carrier B confirmed its own receipt and ran the
        // final mile with its own driver.
        const asB = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierB, accountType: 'logistics', visibility: 'context',
        });
        const bByKey = Object.fromEntries(asB.map((entry) => [entry.key, entry]));
        expect(bByKey.handed_to_shipping_partner.context.receipt_status.key).toBe('confirmed');
        expect(bByKey.out_for_delivery.context.driver_name).toBe('Carrier B Driver');
        expect(bByKey.delivered.context.driver_name).toBe('Carrier B Driver');
    });

    // Flow:
    // logistics A creates to-address shipment
    // logistics A driver pickup
    // logistics A driver handover to logistics B
    // logistics B admin does not confirm receipt
    // logistics B driver picks up directly
    // active run -> out_for_delivery
    // confirm delivery
    it('to-address lazy receipt: logistics B driver picks up without admin receipt and delivers', async () => {
        const harness = setupFlowHarness();
        const carrierA = harness.accounts.get(IDS.carrierA);
        const carrierB = harness.accounts.get(IDS.carrierB);

        const created = await createLogisticsShipment(harness, { delivery_type: 'to_address' });
        const shipmentId = created.shipment._id;

        await carrierATransfersToCarrierB({ shipmentId, carrierA });

        const prePickupAtCarrierB = latestShipment(harness.db, shipmentId);
        expect(prePickupAtCarrierB).toEqual(expect.objectContaining({
            current_status: 'in_transit',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({
                holder_type: 'account',
                account_id: IDS.carrierB,
            }),
        }));
        expect(prePickupAtCarrierB.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierB, status: 'active', received_at: null }),
        ]);

        await carrierBDriverStartsLastMile({ harness, shipmentId, carrierB });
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
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierB, status: 'active', received_at: null }),
        ]);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred',
            'transferred',
            'out_for_delivery',
            'delivered',
        ]);

        // Same public backbone as the explicit-receipt variant — the lazy
        // receipt gap is never exposed publicly.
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
        expect(timeline.some((entry) => entry.context !== undefined)).toBe(false);
        const serialized = JSON.stringify(timeline);
        expect(serialized).not.toMatch(/user_id|driver|admin/i);
        expect(serialized).not.toMatch(/account_id|reported_by_account_id|route_chain/);

        // Authorized: Carrier B never confirmed receipt but continued the
        // shipment via its own driver action — its own handoff entry shows
        // inferred receipt from driver action, only to the Carrier B viewer.
        const asB = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierB, accountType: 'logistics', visibility: 'context',
        });
        const bByKey = Object.fromEntries(asB.map((entry) => [entry.key, entry]));
        expect(bByKey.handed_to_shipping_partner.context.receipt_status.key).toBe('inferred');
        expect(bByKey.handed_to_shipping_partner.context.inferred_from.key).toBe('driver_action');
        expect(bByKey.out_for_delivery.context.driver_name).toBe('Carrier B Driver');
        expect(bByKey.delivered.context.driver_name).toBe('Carrier B Driver');
    });

    // Flow:
    // logistics A creates collection-location shipment
    // logistics A driver pickup
    // logistics A driver handover to logistics B collection account
    // logistics B admin confirms receipt
    // confirm collection
    it('collection-location with receipt: logistics B confirms receipt and collection', async () => {
        const harness = setupFlowHarness();
        const carrierA = harness.accounts.get(IDS.carrierA);
        const carrierB = harness.accounts.get(IDS.carrierB);

        const created = await createLogisticsShipment(harness, {
            delivery_type: 'collection_location',
            collection_location_id: IDS.carrierBCollectionLocation,
        });
        const shipmentId = created.shipment._id;

        await carrierATransfersToCarrierB({ shipmentId, carrierA });
        expect(latestShipment(harness.db, shipmentId)).toEqual(expect.objectContaining({
            current_status: 'ready_for_collection',
            current_account_id: IDS.carrierB,
        }));

        await shipmentsService.performReceiveFromAccountAction(
            shipmentId,
            {},
            adminContext(carrierB, IDS.carrierBAdmin)
        );
        await shipmentsService.performConfirmCollectionAction(
            shipmentId,
            {},
            adminContext(carrierB, IDS.carrierBAdmin)
        );

        const finalShipment = latestShipment(harness.db, shipmentId);
        expect(finalShipment).toEqual(expect.objectContaining({
            current_status: 'delivered',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({ holder_type: 'recipient' }),
        }));
        expect(finalShipment.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierB, status: 'active' }),
        ]);
        expect(finalShipment.route_chain.hops[0].received_at).toBeInstanceOf(Date);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred',
            'transferred',
            'delivered',
        ]);

        // collection_location terminal `collected` is current; earlier story
        // entries are `completed`. Carrier B is the destination-side
        // logistics participant.
        const timeline = timelineForShipment(harness, shipmentId);
        expect(timeline.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'handed_to_shipping_partner',
            'heading_to_destination_city',
            'ready_for_collection',
            'collected',
        ]);
        expect(timeline[timeline.length - 1].status).toBe('current');
        expect(timeline[timeline.length - 1].key).toBe('collected');
        const handed = timeline.find((entry) => entry.key === 'handed_to_shipping_partner');
        expect(handed.actor_label).toBe('Carrier B');
        // Public collection story carries no context / driver / id leaks.
        expect(timeline.some((entry) => entry.context !== undefined)).toBe(false);
        const serialized = JSON.stringify(timeline);
        expect(serialized).not.toMatch(/user_id|driver|admin/i);
        expect(serialized).not.toMatch(/account_id|reported_by_account_id|route_chain/);

        // Authorized: Carrier B confirmed its own receipt. Collection is
        // admin-confirmed (no driver holder), so `collected` carries no
        // driver_name — only the receipt context appears.
        const asB = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierB, accountType: 'logistics', visibility: 'context',
        });
        const bByKey = Object.fromEntries(asB.map((entry) => [entry.key, entry]));
        expect(bByKey.handed_to_shipping_partner.context.receipt_status.key).toBe('confirmed');
        expect(bByKey.collected.context).toBeUndefined();
        expect(JSON.stringify(asB)).not.toMatch(/account_id|user_id|route_chain/);
    });

    // Flow:
    // logistics A creates collection-location shipment
    // logistics A driver pickup
    // logistics A driver handover to logistics B collection account
    // logistics B admin does not confirm receipt
    // confirm collection
    it('collection-location lazy receipt: logistics B confirms collection without admin receipt', async () => {
        const harness = setupFlowHarness();
        const carrierA = harness.accounts.get(IDS.carrierA);
        const carrierB = harness.accounts.get(IDS.carrierB);

        const created = await createLogisticsShipment(harness, {
            delivery_type: 'collection_location',
            collection_location_id: IDS.carrierBCollectionLocation,
        });
        const shipmentId = created.shipment._id;

        await carrierATransfersToCarrierB({ shipmentId, carrierA });

        const readyForCollection = latestShipment(harness.db, shipmentId);
        expect(readyForCollection).toEqual(expect.objectContaining({
            current_status: 'ready_for_collection',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({
                holder_type: 'account',
                account_id: IDS.carrierB,
            }),
        }));
        expect(readyForCollection.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierB, status: 'active', received_at: null }),
        ]);

        await shipmentsService.performConfirmCollectionAction(
            shipmentId,
            {},
            adminContext(carrierB, IDS.carrierBAdmin)
        );

        const finalShipment = latestShipment(harness.db, shipmentId);
        expect(finalShipment).toEqual(expect.objectContaining({
            current_status: 'delivered',
            current_account_id: IDS.carrierB,
            current_holder: expect.objectContaining({ holder_type: 'recipient' }),
        }));
        expect(finalShipment.route_chain.hops).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: IDS.carrierB, status: 'active', received_at: null }),
        ]);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred',
            'delivered',
        ]);

        // Collection-location public story uses the collection terminal
        // wording; Carrier B is the only account route hop.
        const timeline = timelineForShipment(harness, shipmentId);
        expect(timeline.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'handed_to_shipping_partner',
            'heading_to_destination_city',
            'ready_for_collection',
            'collected',
        ]);
        expect(timeline[timeline.length - 1].status).toBe('current');
        expect(timeline[timeline.length - 1].key).toBe('collected');
        expect(timeline.some((entry) => entry.context !== undefined)).toBe(false);
        const serialized = JSON.stringify(timeline);
        expect(serialized).not.toMatch(/user_id|driver|admin/i);
        expect(serialized).not.toMatch(/account_id|reported_by_account_id|route_chain/);

        // Authorized: Carrier B never confirmed receipt and continued via
        // an admin-only collection (no driver action), so there is neither
        // a confirmed nor an inferred receipt — no context is emitted.
        const asB = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierB, accountType: 'logistics', visibility: 'context',
        });
        const bByKey = Object.fromEntries(asB.map((entry) => [entry.key, entry]));
        expect(bByKey.handed_to_shipping_partner.context).toBeUndefined();
        expect(asB.some((entry) => entry.context !== undefined)).toBe(false);
    });

    // Flow:
    // logistics A creates to-address shipment through regular partner
    // logistics A driver pickup
    // logistics A driver handover to regular partner
    // logistics A reports partner delivery outcome
    it('to-address regular partner: logistics A hands over to non-linked partner and reports delivery', async () => {
        const harness = setupFlowHarness();
        const carrierA = harness.accounts.get(IDS.carrierA);

        const created = await createLogisticsShipment(harness, {
            delivery_type: 'to_address',
            service_route_id: IDS.logisticsToRegularPartnerRoute,
        });
        const shipmentId = created.shipment._id;

        await shipmentsService.performPickupAction(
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
            expect.objectContaining({ index: 0, type: 'partner', partner_id: IDS.regularPartner, status: 'active' }),
        ]);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred',
            'delivered',
        ]);

        // Regular partner is the only route hop: no account carrier, so
        // the to-address backbone has no handoff/arrival entries.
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

        // Authorized: no account route hop → no receipt context. Carrier
        // A's own driver performed the pickup, so the only context is the
        // own pickup driver name; the partner handled the destination leg
        // so terminal entries carry no driver context.
        const asA = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierA, accountType: 'logistics', visibility: 'context',
        });
        const aByKey = Object.fromEntries(asA.map((entry) => [entry.key, entry]));
        expect(aByKey.picked_up.context).toEqual({ driver_name: 'Carrier A Driver' });
        expect(aByKey.delivered.context).toBeUndefined();
        expect(asA.some((entry) => entry.key === 'handed_to_shipping_partner')).toBe(false);
        expect(JSON.stringify(asA)).not.toMatch(/account_id|user_id|route_chain/);
    });

    // Flow:
    // logistics A creates collection-location shipment through regular partner
    // logistics A driver pickup
    // logistics A driver handover to regular partner
    // logistics A reports partner collection outcome
    it('collection-location regular partner: logistics A hands over to non-linked partner and reports collection', async () => {
        const harness = setupFlowHarness();
        const carrierA = harness.accounts.get(IDS.carrierA);

        const created = await createLogisticsShipment(harness, {
            delivery_type: 'collection_location',
            service_route_id: IDS.logisticsToRegularPartnerRoute,
            collection_partner_id: IDS.regularPartner,
        });
        const shipmentId = created.shipment._id;

        await shipmentsService.performPickupAction(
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
            current_status: 'ready_for_collection',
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
            expect.objectContaining({ index: 0, type: 'partner', partner_id: IDS.regularPartner, status: 'active' }),
        ]);
        expect(eventTypes(harness.db, shipmentId)).toEqual([
            'created',
            'picked_up',
            'transferred',
            'delivered',
        ]);

        // Regular partner is the only route hop (off-platform, type
        // `partner`): no account carrier in the chain, so no handoff or
        // arrival entries. Collection-location terminal wording is used.
        const timeline = timelineForShipment(harness, shipmentId);
        expect(timeline.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'ready_for_collection',
            'collected',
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

        // Authorized: no account route hop means no receipt context.
        // Carrier A's own driver performed the pickup, so the only context
        // the Carrier A viewer sees is its own pickup driver name; the
        // partner handled the destination leg so terminal entries carry
        // no driver context.
        const asA = timelineForViewer(harness, shipmentId, {
            accountId: IDS.carrierA, accountType: 'logistics', visibility: 'context',
        });
        const aByKey = Object.fromEntries(asA.map((entry) => [entry.key, entry]));
        expect(aByKey.picked_up.context).toEqual({ driver_name: 'Carrier A Driver' });
        expect(aByKey.collected.context).toBeUndefined();
        expect(asA.some((entry) => entry.key === 'handed_to_shipping_partner')).toBe(false);
        expect(JSON.stringify(asA)).not.toMatch(/account_id|user_id|route_chain/);
    });
});
