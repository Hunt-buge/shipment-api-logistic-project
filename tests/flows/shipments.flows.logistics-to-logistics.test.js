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
            current_status: 'ready_for_pickup',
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
            current_status: 'ready_for_pickup',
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
    });
});
