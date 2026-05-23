const mongoose = require('mongoose');

jest.mock('../../../src/modules/shipments/shipments.repository', () => ({
    existsByTrackingId: jest.fn(),
    createShipment: jest.fn(),
    findById: jest.fn(),
    updateShipmentProjection: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
    updateShipmentCurrentAccountId: jest.fn(),
    updateShipmentAssignment: jest.fn(),
}));

jest.mock('../../../src/modules/shipment_packages/shipment_packages.repository', () => ({
    createMany: jest.fn(),
    findByShipmentId: jest.fn(),
}));

jest.mock('../../../src/modules/shipments/events/shipments.events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
    findRecentDriverCompletedShipmentIds: jest.fn(),
}));

jest.mock('../../../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
}));

jest.mock('../../../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../../../src/modules/package_types/package_types.service', () => ({
    getPackageTypeById: jest.fn(),
}));

jest.mock('../../../src/modules/locations/locations.repository', () => ({
    findActiveByAccountId: jest.fn(),
    findById: jest.fn(),
}));

jest.mock('../../../src/modules/contacts/contacts.service', () => ({
    resolveShipmentContact: jest.fn(),
    resolveShipmentContactWithQuickFill: jest.fn(),
    refreshContactAddressMemory: jest.fn(),
}));

jest.mock('../../../src/modules/service_routes/service_routes.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../../../src/modules/partners/partners.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../../../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
    findUserRolesByUserId: jest.fn(),
    findUserRolesByAccountId: jest.fn(),
    findUserRoleById: jest.fn(),
}));

jest.mock('../../../src/modules/delivery_runs/delivery_runs.repository', () => ({
    findCurrentRunByDriverAccount: jest.fn(),
    findActiveByDriverAccount: jest.fn(),
    createRun: jest.fn(),
    endRunIfNotEnded: jest.fn(),
}));

const shipmentsService = require('../../../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../../../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../../../src/modules/shipment_packages/shipment_packages.repository');
const shipmentEventsRepository = require('../../../src/modules/shipments/events/shipments.events.repository');
const accountsService = require('../../../src/modules/accounts/accounts.service');
const destinationsRepository = require('../../../src/modules/destinations/destinations.repository');
const packageTypesService = require('../../../src/modules/package_types/package_types.service');
const locationsRepository = require('../../../src/modules/locations/locations.repository');
const contactsService = require('../../../src/modules/contacts/contacts.service');
const serviceRoutesRepository = require('../../../src/modules/service_routes/service_routes.repository');
const partnersRepository = require('../../../src/modules/partners/partners.repository');
const userRolesRepository = require('../../../src/modules/user_roles/user_roles.repository');
const deliveryRunsRepository = require('../../../src/modules/delivery_runs/delivery_runs.repository');

const IDS = Object.freeze({
    carrierA: '507f1f77bcf86cd799439201',
    carrierB: '507f1f77bcf86cd799439202',
    carrierAAdmin: '507f1f77bcf86cd799439401',
    carrierADriver: '507f1f77bcf86cd799439402',
    carrierBAdmin: '507f1f77bcf86cd799439501',
    carrierBDriver: '507f1f77bcf86cd799439502',
    cityFrom: '507f1f77bcf86cd799439601',
    cityTo: '507f1f77bcf86cd799439602',
    carrierAOriginLocation: '507f1f77bcf86cd799439702',
    carrierBCollectionLocation: '507f1f77bcf86cd799439703',
    packageType: '507f1f77bcf86cd799439801',
    regularPartner: '507f1f77bcf86cd799439901',
    logisticsToBRoute: '507f1f77bcf86cd799439904',
    logisticsToRegularPartnerRoute: '507f1f77bcf86cd799439905',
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

function logisticsMembership(accountId) {
    if (String(accountId) !== IDS.carrierA) {
        return { role: 'admin' };
    }
    return {
        role: 'admin',
        default_location_id: IDS.carrierAOriginLocation,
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

function baseLogisticsCreatePayload(overrides = {}) {
    return {
        sender: {
            name: 'Origin Sender',
            phone: '+963955501111',
            company_name: 'Origin Co',
        },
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
        reference_number: 'FLOW-LOGISTICS-REF',
        fulfillment_type: 'network',
        service_route_id: IDS.logisticsToBRoute,
        ...overrides,
    };
}

function eventTypes(db, shipmentId) {
    return (db.events.get(id(shipmentId)) || []).map((event) => event.event_type);
}

function latestShipment(db, shipmentId) {
    return clone(db.shipments.get(id(shipmentId)));
}

function setupFlowHarness() {
    const accounts = new Map([
        [IDS.carrierA, account(IDS.carrierA, 'logistics', 'Carrier A')],
        [IDS.carrierB, account(IDS.carrierB, 'logistics', 'Carrier B')],
    ]);
    const cities = new Map([
        [IDS.cityFrom, { _id: IDS.cityFrom, type: 'city', is_active: true, name: 'Origin City' }],
        [IDS.cityTo, { _id: IDS.cityTo, type: 'city', is_active: true, name: 'Destination City' }],
    ]);
    const locations = new Map([
        [IDS.carrierAOriginLocation, {
            _id: IDS.carrierAOriginLocation,
            account_id: IDS.carrierA,
            destination_id: IDS.cityFrom,
            is_active: true,
            contact_name: 'Carrier A Dock',
            phone_number: '+963955502010',
            name: 'Carrier A Origin',
        }],
        [IDS.carrierBCollectionLocation, {
            _id: IDS.carrierBCollectionLocation,
            account_id: IDS.carrierB,
            destination_id: IDS.cityTo,
            is_active: true,
            contact_name: 'Carrier B Collection',
            phone_number: '+963955502020',
            name: 'Carrier B Collection',
        }],
    ]);
    const routes = new Map([
        [IDS.logisticsToBRoute, {
            _id: IDS.logisticsToBRoute,
            is_active: true,
            origin_location_id: IDS.carrierAOriginLocation,
            hops: [
                { index: 0, type: 'account', account_id: IDS.carrierB },
            ],
        }],
        [IDS.logisticsToRegularPartnerRoute, {
            _id: IDS.logisticsToRegularPartnerRoute,
            is_active: true,
            origin_location_id: IDS.carrierAOriginLocation,
            hops: [
                { index: 0, type: 'partner', partner_id: IDS.regularPartner },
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
            _id: `507f1f77bcf86cd79945${String(db.nextShipmentNo).padStart(4, '0')}`,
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
        contact_id: `507f1f77bcf86cd79946${String(db.nextContactNo++).padStart(4, '0')}`,
        name,
        phone_number,
    }));
    contactsService.resolveShipmentContactWithQuickFill.mockImplementation(async ({ name, phone_number }) => ({
        contact_id: `507f1f77bcf86cd79946${String(db.nextContactNo++).padStart(4, '0')}`,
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

module.exports = {
    IDS,
    shipmentsService,
    adminContext,
    driverContext,
    logisticsMembership,
    baseLogisticsCreatePayload,
    eventTypes,
    latestShipment,
    setupFlowHarness,
};
