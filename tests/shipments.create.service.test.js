const mongoose = require('mongoose');

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    existsByTrackingId: jest.fn(),
    createShipment: jest.fn(),
}));

jest.mock('../src/modules/shipments/shipment_events.repository', () => ({
    createShipmentEvent: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    createMany: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
    getOperatorAccount: jest.fn(),
}));

jest.mock('../src/modules/shipments/networkFulfillmentProviderResolver', () => ({
    resolveNetworkFulfillmentProvider: jest.fn(),
}));

jest.mock('../src/modules/destinations/destinations.repository', () => ({
    findById: jest.fn(),
}));

jest.mock('../src/modules/package_types/package_types.service', () => ({
    getPackageTypeById: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.service', () => ({
    getLocationById: jest.fn(),
}));

jest.mock('../src/modules/contacts/contacts.service', () => ({
    resolveShipmentContact: jest.fn(),
    linkVerifiedUserToContactsByPhone: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/shipment_events.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const accountsService = require('../src/modules/accounts/accounts.service');
const { resolveNetworkFulfillmentProvider } = require('../src/modules/shipments/networkFulfillmentProviderResolver');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const packageTypesService = require('../src/modules/package_types/package_types.service');
const locationsService = require('../src/modules/locations/locations.service');
const contactsService = require('../src/modules/contacts/contacts.service');

const ACTIVE_ACCOUNT_ID = '507f1f77bcf86cd799439012';
const CREATED_BY = '507f1f77bcf86cd799439011';
const NETWORK_FULFILLMENT_ACCOUNT_ID = '507f1f77bcf86cd799439099';
const OPERATOR_ACCOUNT_ID = '507f1f77bcf86cd799439088';
const PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID = '507f1f77bcf86cd799439098';
const SENDER_ACCOUNT_ID = '507f1f77bcf86cd799439077';
const SENDER_LOCATION_ID = '507f1f77bcf86cd799439066';
const FROM_CITY_ID = '507f1f77bcf86cd799439020';
const TO_CITY_ID = '507f1f77bcf86cd799439021';
const PACKAGE_TYPE_ID = '507f1f77bcf86cd799439022';

function buildBasePayload(overrides = {}) {
    return {
        sender: {
            name: 'Sender',
            phone: '0931234567',
        },
        recipient: {
            name: 'Recipient',
            phone: '0937654321',
        },
        from_city_id: FROM_CITY_ID,
        to_city_id: TO_CITY_ID,
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        fulfillment_type: 'private',
        origin_account_id: ACTIVE_ACCOUNT_ID,
        package_type_id: PACKAGE_TYPE_ID,
        package_count: 2,
        is_cod: false,
        cod_amount: 0,
        ...overrides,
    };
}

function buildContext(overrides = {}) {
    return {
        created_by: CREATED_BY,
        account: {
            _id: ACTIVE_ACCOUNT_ID,
            account_type: 'customer',
            is_active: true,
        },
        membership: {
            _id: '507f1f77bcf86cd799439013',
            role: 'admin',
            default_ship_from_city_id: null,
        },
        ...overrides,
    };
}

describe('shipments.service.createShipment Phase 2 create refactor', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => { }),
        };

        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockImplementation(async (data) => ({
            _id: '507f1f77bcf86cd799439030',
            ...data,
        }));
        shipmentEventsRepository.createShipmentEvent.mockResolvedValue({
            _id: '507f1f77bcf86cd799439040',
        });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: '507f1f77bcf86cd799439031', package_index: 1, package_tracking_id: '123456789012-01' },
            { _id: '507f1f77bcf86cd799439032', package_index: 2, package_tracking_id: '123456789012-02' },
        ]);
        resolveNetworkFulfillmentProvider.mockResolvedValue({
            current_account_id: OPERATOR_ACCOUNT_ID,
            planned_account_id: PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID,
            resolution_reason: 'operator_preferred_logistics_partner',
        });

        accountsService.getAccountById.mockImplementation(async (id) => {
            const accountId = String(id);

            if (accountId === ACTIVE_ACCOUNT_ID) {
                return { _id: ACTIVE_ACCOUNT_ID, account_type: 'customer', is_active: true };
            }

            if (accountId === NETWORK_FULFILLMENT_ACCOUNT_ID) {
                return { _id: NETWORK_FULFILLMENT_ACCOUNT_ID, account_type: 'logistics', is_active: true };
            }

            if (accountId === PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID) {
                return { _id: PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID, account_type: 'logistics', is_active: true };
            }

            if (accountId === OPERATOR_ACCOUNT_ID) {
                return { _id: OPERATOR_ACCOUNT_ID, account_type: 'operator', is_active: true };
            }

            if (accountId === SENDER_ACCOUNT_ID) {
                return { _id: SENDER_ACCOUNT_ID, account_type: 'customer', is_active: true };
            }

            return null;
        });

        accountsService.getOperatorAccount.mockResolvedValue({
            _id: OPERATOR_ACCOUNT_ID,
            account_type: 'operator',
            is_active: true,
        });

        destinationsRepository.findById.mockImplementation(async (id) => ({ _id: id, type: 'city', is_active: true }));
        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
        locationsService.getLocationById.mockImplementation(async (id) => {
            if (String(id) !== SENDER_LOCATION_ID) {
                return null;
            }

            return {
                _id: SENDER_LOCATION_ID,
                account_id: SENDER_ACCOUNT_ID,
                destination_id: FROM_CITY_ID,
                is_active: true,
            };
        });

        contactsService.resolveShipmentContact.mockImplementation(async ({ contact_id }) => ({
            contact_id: contact_id || '507f1f77bcf86cd799439060',
        }));
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('creates a private shipment when origin matches the active customer account', async () => {
        const result = await shipmentsService.createShipment(buildBasePayload(), buildContext());
        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        const shipmentEvent = shipmentEventsRepository.createShipmentEvent.mock.calls[0][0];

        expect(result.shipment).toBeTruthy();
        expect(persistedShipment).toEqual(
            expect.objectContaining({
                origin_account_id: ACTIVE_ACCOUNT_ID,
                // V3: customer private fulfillment does not create
                // planned-account standing by default. planned is null
                // unless the operator routing/provider resolution
                // explicitly sets it later.
                planned_account_id: null,
                fulfillment_type: 'private',
                from_city_id: FROM_CITY_ID,
                to_city_id: TO_CITY_ID,
                current_status: 'created',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                current_holder: expect.objectContaining({
                    holder_type: 'account',
                    account_id: ACTIVE_ACCOUNT_ID,
                    location_id: null,
                    user_id: null,
                }),
                active_assignment: null,
                status_reason_code: null,
                last_event_at: null,
                current_account_id: null,
                pickup_location_id: null,
            })
        );
        expect(persistedShipment.current_holder.holder_type).not.toBe('driver');
        expect(shipmentEventsRepository.createShipmentEvent).toHaveBeenCalledTimes(1);
        // Phase 1 v3 event contract: event_type/confirmation_state are
        // required, action/status_before/status_after/occurred_at are gone.
        expect(shipmentEvent).toEqual(
            expect.objectContaining({
                shipment_id: result.shipment._id,
                sequence_no: 1,
                event_type: 'created',
                from_holder: null,
                to_holder: persistedShipment.current_holder,
                confirmation_state: 'confirmed',
                initiated_by_user_id: CREATED_BY,
            })
        );
        expect(shipmentEvent.action).toBeUndefined();
        expect(shipmentEvent.status_before).toBeUndefined();
        expect(shipmentEvent.status_after).toBeUndefined();
        expect(shipmentEvent.occurred_at).toBeUndefined();
        expect(shipmentEvent.confirmation_method).toBeUndefined();
    });

    it('rejects private create when client supplies planned_account_id', async () => {
        await expect(
            shipmentsService.createShipment(
                buildBasePayload({
                    planned_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                }),
                buildContext()
            )
        ).rejects.toThrow('shipment_customer_planned_account_not_allowed');
    });

    it('rejects private create even when client supplies planned_account_id matching owner', async () => {
        await expect(
            shipmentsService.createShipment(
                buildBasePayload({
                    planned_account_id: ACTIVE_ACCOUNT_ID,
                }),
                buildContext()
            )
        ).rejects.toThrow('shipment_customer_planned_account_not_allowed');
    });

    it('persists null planned_account_id for private shipments when omitted (origin alone gives standing)', async () => {
        await shipmentsService.createShipment(buildBasePayload(), buildContext());
        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];

        expect(persistedShipment.fulfillment_type).toBe('private');
        expect(persistedShipment.origin_account_id).toBe(ACTIVE_ACCOUNT_ID);
        expect(persistedShipment.planned_account_id).toBeNull();
    });

    it('fails create when origin_account_id does not match the active customer account', async () => {
        await expect(
            shipmentsService.createShipment(
                buildBasePayload({
                    origin_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                    planned_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                }),
                buildContext()
            )
        ).rejects.toThrow('shipment_origin_account_context_mismatch');
    });

    it('creates a network shipment with owner, fulfillment, and optional operator account ids', async () => {
        await shipmentsService.createShipment(
            buildBasePayload({
                fulfillment_type: 'network',
                planned_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                current_account_id: OPERATOR_ACCOUNT_ID,
            }),
            buildContext()
        );

        expect(shipmentsRepository.createShipment).toHaveBeenCalledWith(
            expect.objectContaining({
                fulfillment_type: 'network',
                origin_account_id: ACTIVE_ACCOUNT_ID,
                planned_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                current_account_id: OPERATOR_ACCOUNT_ID,
                current_status: 'created',
                active_assignment: null,
            }),
            expect.any(Object)
        );
    });

    it('fails network create when origin_account_id does not match the active customer account', async () => {
        await expect(
            shipmentsService.createShipment(
                buildBasePayload({
                    fulfillment_type: 'network',
                    origin_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                    planned_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                }),
                buildContext()
            )
        ).rejects.toThrow('shipment_origin_account_context_mismatch');
    });

    it('requires pickup_location_id only when delivery_type is pickup_location', async () => {
        await expect(
            shipmentsService.createShipment(
                buildBasePayload({
                    delivery_type: 'pickup_location',
                    handover_method: 'request_pickup',
                    pickup_location_id: undefined,
                }),
                buildContext()
            )
        ).rejects.toThrow('shipment_pickup_location_required');

        await expect(shipmentsService.createShipment(buildBasePayload(), buildContext())).resolves.toEqual(
            expect.objectContaining({
                shipment: expect.any(Object),
            })
        );
    });

    it('does not validate pickup_location ownership or city matching in Phase 2', async () => {
        await shipmentsService.createShipment(
            buildBasePayload({
                delivery_type: 'pickup_location',
                handover_method: 'request_pickup',
                pickup_location_id: '507f1f77bcf86cd799439023',
                fulfillment_type: 'network',
                planned_account_id: undefined,
            }),
            buildContext()
        );

        expect(locationsService.getLocationById).not.toHaveBeenCalled();
    });

    it('initializes current_holder to the origin account (sender is a person snapshot — never carries account/location)', async () => {
        await shipmentsService.createShipment(
            buildBasePayload({
                sender: {
                    name: 'Sender',
                    phone: '0931234567',
                },
            }),
            buildContext()
        );

        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.current_holder).toEqual(
            expect.objectContaining({
                holder_type: 'account',
                account_id: ACTIVE_ACCOUNT_ID,
                location_id: null,
                user_id: null,
            })
        );
        expect(persistedShipment.current_holder.holder_type).not.toBe('driver');
        // Sender is always a v3 person snapshot — it must not carry account/location.
        expect(persistedShipment.sender.account_id).toBeUndefined();
        expect(persistedShipment.sender.location_id).toBeUndefined();
    });

    it('keeps server-controlled lifecycle fields deterministic at creation', async () => {
        await shipmentsService.createShipment(
            buildBasePayload({
                current_status: 'delivered',
                current_holder: {
                    holder_type: 'driver',
                    account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                    user_id: '507f1f77bcf86cd799439098',
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                },
                active_assignment: {
                    driver_user_id: '507f1f77bcf86cd799439098',
                    account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                    assignment_type: 'delivery',
                    assigned_by: CREATED_BY,
                    assigned_at: new Date('2026-01-01T00:00:00.000Z'),
                },
                status_reason_code: 'manually-set',
                last_event_at: new Date('2026-01-01T00:00:00.000Z'),
            }),
            buildContext()
        );

        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.current_status).toBe('created');
        expect(persistedShipment.current_holder).toEqual(
            expect.objectContaining({
                holder_type: 'account',
                account_id: ACTIVE_ACCOUNT_ID,
            })
        );
        expect(persistedShipment.active_assignment).toBeNull();
        expect(persistedShipment.status_reason_code).toBeNull();
        expect(persistedShipment.last_event_at).toBeNull();
    });

    it('does not read legacy create field names when new contract fields are present', async () => {
        await shipmentsService.createShipment(
            buildBasePayload({
                delivery_type: 'pickup_location',
                handover_method: 'request_pickup',
                pickup_location_id: '507f1f77bcf86cd799439023',
                logistics_account_id: '507f1f77bcf86cd799439055',
                branch_location_id: '507f1f77bcf86cd799439056',
                status: 'picked_up',
            }),
            buildContext()
        );

        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.planned_account_id).toBeNull();
        expect(persistedShipment.pickup_location_id).toBe('507f1f77bcf86cd799439023');
        expect(persistedShipment.current_status).toBe('created');
        expect(Object.prototype.hasOwnProperty.call(persistedShipment, 'logistics_account_id')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(persistedShipment, 'branch_location_id')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(persistedShipment, 'status')).toBe(false);
    });

    describe('customer network request_pickup fulfillment defaulting', () => {
        it('matches the manual lifecycle payload (no origin_account_id, no planned_account_id) and resolves fulfillment from operator settings', async () => {
            const payload = buildBasePayload({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
            });
            delete payload.origin_account_id;
            delete payload.planned_account_id;

            const result = await shipmentsService.createShipment(payload, buildContext());

            expect(result.shipment).toBeTruthy();
            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.origin_account_id).toBe(ACTIVE_ACCOUNT_ID);
            expect(persistedShipment.planned_account_id).toBe(PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID);
            expect(persistedShipment.current_account_id).toBe(OPERATOR_ACCOUNT_ID);
        });

        it('creates a network request_pickup shipment without customer-supplied planned_account_id', async () => {
            const result = await shipmentsService.createShipment(
                buildBasePayload({
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    planned_account_id: undefined,
                }),
                buildContext()
            );

            expect(result.shipment).toBeTruthy();
            expect(accountsService.getOperatorAccount).toHaveBeenCalled();
            expect(resolveNetworkFulfillmentProvider).toHaveBeenCalledWith(
                expect.objectContaining({
                    operatorAccount: expect.objectContaining({ _id: OPERATOR_ACCOUNT_ID }),
                    from_city_id: FROM_CITY_ID,
                    to_city_id: TO_CITY_ID,
                    delivery_type: 'to_address',
                    handover_method: 'request_pickup',
                    fulfillment_type: 'network',
                })
            );

            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.origin_account_id).toBe(ACTIVE_ACCOUNT_ID);
            expect(persistedShipment.fulfillment_type).toBe('network');
            expect(persistedShipment.handover_method).toBe('request_pickup');
            expect(persistedShipment.planned_account_id).toBe(PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID);
            expect(persistedShipment.current_account_id).toBe(OPERATOR_ACCOUNT_ID);
            expect(persistedShipment.current_status).toBe('created');
            expect(persistedShipment.current_holder).toEqual(
                expect.objectContaining({
                    holder_type: 'account',
                    account_id: ACTIVE_ACCOUNT_ID,
                })
            );
        });

        it('ignores arbitrary logistics planned_account_id supplied by customer for network request_pickup and uses operator settings', async () => {
            const result = await shipmentsService.createShipment(
                buildBasePayload({
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    planned_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                }),
                buildContext()
            );

            expect(result.shipment).toBeTruthy();
            expect(accountsService.getOperatorAccount).toHaveBeenCalled();

            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.planned_account_id).toBe(PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID);
            expect(persistedShipment.current_account_id).toBe(OPERATOR_ACCOUNT_ID);
            expect(persistedShipment.planned_account_id).not.toBe(NETWORK_FULFILLMENT_ACCOUNT_ID);
        });

        it('ignores customer-supplied planned_account_id even when it equals the operator account id', async () => {
            await shipmentsService.createShipment(
                buildBasePayload({
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    planned_account_id: OPERATOR_ACCOUNT_ID,
                }),
                buildContext()
            );

            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.planned_account_id).toBe(PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID);
            expect(persistedShipment.current_account_id).toBe(OPERATOR_ACCOUNT_ID);
            expect(persistedShipment.planned_account_id).not.toBe(OPERATOR_ACCOUNT_ID);
        });

        it('ignores malformed (non-Mongo) planned_account_id strings supplied by customer for network request_pickup', async () => {
            await shipmentsService.createShipment(
                buildBasePayload({
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    planned_account_id: 'not-a-mongo-id',
                }),
                buildContext()
            );

            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.planned_account_id).toBe(PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID);
            expect(persistedShipment.current_account_id).toBe(OPERATOR_ACCOUNT_ID);
        });

        it('ignores non-string planned_account_id values supplied by customer for network request_pickup', async () => {
            await shipmentsService.createShipment(
                buildBasePayload({
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    planned_account_id: 12345,
                }),
                buildContext()
            );

            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.planned_account_id).toBe(PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID);
            expect(persistedShipment.current_account_id).toBe(OPERATOR_ACCOUNT_ID);
        });

        it('uses an internal sanitized payload without mutating the caller payload', async () => {
            const payload = buildBasePayload({
                fulfillment_type: 'network',
                handover_method: 'request_pickup',
                planned_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
            });

            await shipmentsService.createShipment(payload, buildContext());

            expect(payload.planned_account_id).toBe(NETWORK_FULFILLMENT_ACCOUNT_ID);

            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.planned_account_id).toBe(PREFERRED_LOGISTICS_PARTNER_ACCOUNT_ID);
            expect(persistedShipment.planned_account_id).not.toBe(NETWORK_FULFILLMENT_ACCOUNT_ID);
        });

        it('rejects when no active operator account is configured', async () => {
            accountsService.getOperatorAccount.mockResolvedValueOnce(null);

            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({
                        fulfillment_type: 'network',
                        handover_method: 'request_pickup',
                        planned_account_id: undefined,
                    }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_operator_account_not_configured');
        });

        it('rejects when the configured operator account is inactive', async () => {
            accountsService.getOperatorAccount.mockResolvedValueOnce({
                _id: OPERATOR_ACCOUNT_ID,
                account_type: 'operator',
                is_active: false,
            });

            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({
                        fulfillment_type: 'network',
                        handover_method: 'request_pickup',
                    }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_operator_account_not_configured');
        });

        it('rejects when active operator settings are missing', async () => {
            resolveNetworkFulfillmentProvider.mockRejectedValueOnce(new Error('operator_settings_not_configured'));

            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({
                        fulfillment_type: 'network',
                        handover_method: 'request_pickup',
                    }),
                    buildContext()
                )
            ).rejects.toThrow('operator_settings_not_configured');
        });

        it('rejects when operator settings are inactive', async () => {
            resolveNetworkFulfillmentProvider.mockRejectedValueOnce(new Error('operator_settings_inactive'));

            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({
                        fulfillment_type: 'network',
                        handover_method: 'request_pickup',
                    }),
                    buildContext()
                )
            ).rejects.toThrow('operator_settings_inactive');
        });

        it('rejects when the configured preferred partner is not logistics', async () => {
            resolveNetworkFulfillmentProvider.mockRejectedValueOnce(
                new Error('operator_settings_preferred_logistics_partner_invalid')
            );

            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({
                        fulfillment_type: 'network',
                        handover_method: 'request_pickup',
                    }),
                    buildContext()
                )
            ).rejects.toThrow('operator_settings_preferred_logistics_partner_invalid');
        });

        it('rejects when the configured preferred partner is inactive', async () => {
            resolveNetworkFulfillmentProvider.mockRejectedValueOnce(
                new Error('operator_settings_preferred_logistics_partner_inactive')
            );

            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({
                        fulfillment_type: 'network',
                        handover_method: 'request_pickup',
                    }),
                    buildContext()
                )
            ).rejects.toThrow('operator_settings_preferred_logistics_partner_inactive');
        });

        it('preserves private shipment behavior (still rejects customer-supplied planned_account_id)', async () => {
            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({
                        planned_account_id: OPERATOR_ACCOUNT_ID,
                    }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_customer_planned_account_not_allowed');
        });

        it('preserves customer network drop_off behavior (planned_account_id still required and used)', async () => {
            await shipmentsService.createShipment(
                buildBasePayload({
                    fulfillment_type: 'network',
                    handover_method: 'drop_off',
                    planned_account_id: NETWORK_FULFILLMENT_ACCOUNT_ID,
                }),
                buildContext()
            );

            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.planned_account_id).toBe(NETWORK_FULFILLMENT_ACCOUNT_ID);
            expect(persistedShipment.current_account_id).toBeNull();
            expect(accountsService.getOperatorAccount).not.toHaveBeenCalled();
        });

        it('preserves customer network drop_off requirement that planned_account_id be supplied', async () => {
            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({
                        fulfillment_type: 'network',
                        handover_method: 'drop_off',
                        planned_account_id: undefined,
                    }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_planned_account_required');
        });

        it('preserves private shipment behavior (planned_account_id is null when not supplied)', async () => {
            const result = await shipmentsService.createShipment(
                buildBasePayload(),
                buildContext()
            );

            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(result.shipment).toBeTruthy();
            expect(persistedShipment.fulfillment_type).toBe('private');
            expect(persistedShipment.origin_account_id).toBe(ACTIVE_ACCOUNT_ID);
            // V3: planned-account standing is not auto-granted to the
            // private creator. origin_account_id alone gives Phase 2A
            // standing.
            expect(persistedShipment.planned_account_id).toBeNull();
            expect(accountsService.getOperatorAccount).not.toHaveBeenCalled();
        });
    });
});

const LOGISTICS_ACCOUNT_ID = '507f1f77bcf86cd799439055';
const CUSTOMER_OWNER_ACCOUNT_ID = '507f1f77bcf86cd799439056';

function buildLogisticsContext(overrides = {}) {
    return {
        created_by: CREATED_BY,
        account: {
            _id: LOGISTICS_ACCOUNT_ID,
            account_type: 'logistics',
            is_active: true,
        },
        ...overrides,
    };
}

function buildLogisticsPayload(overrides = {}) {
    // V3 contract: handover_method is customer-facing intake behavior.
    // Logistics-created shipments do NOT send it. Tests that need to
    // exercise "logistics-supplied handover gets normalized to null"
    // override `handover_method` explicitly.
    return {
        sender: {
            name: 'Sender',
            phone: '0931234567',
        },
        recipient: {
            name: 'Recipient',
            phone: '0937654321',
        },
        from_city_id: FROM_CITY_ID,
        to_city_id: TO_CITY_ID,
        delivery_type: 'to_address',
        package_type_id: PACKAGE_TYPE_ID,
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        ...overrides,
    };
}

describe('shipments.service.createShipment logistics context', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => { }),
        };

        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockImplementation(async (data) => ({
            _id: '507f1f77bcf86cd799439030',
            ...data,
        }));
        shipmentEventsRepository.createShipmentEvent.mockResolvedValue({
            _id: '507f1f77bcf86cd799439040',
        });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: '507f1f77bcf86cd799439031', package_index: 1, package_tracking_id: '123456789012-01' },
        ]);

        accountsService.getAccountById.mockImplementation(async (id) => {
            const accountId = String(id);

            if (accountId === LOGISTICS_ACCOUNT_ID) {
                return { _id: LOGISTICS_ACCOUNT_ID, account_type: 'logistics', is_active: true };
            }

            if (accountId === CUSTOMER_OWNER_ACCOUNT_ID) {
                return { _id: CUSTOMER_OWNER_ACCOUNT_ID, account_type: 'customer', is_active: true };
            }

            return null;
        });

        destinationsRepository.findById.mockImplementation(async (id) => ({ _id: id, type: 'city', is_active: true }));
        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
        locationsService.getLocationById.mockResolvedValue(null);

        contactsService.resolveShipmentContact.mockImplementation(async ({ contact_id }) => ({
            contact_id: contact_id || '507f1f77bcf86cd799439061',
        }));
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('creates a network shipment for a logistics account when ownership/fulfillment fields are omitted (planned defaults to null)', async () => {
        const result = await shipmentsService.createShipment(
            buildLogisticsPayload(),
            buildLogisticsContext()
        );

        expect(result.shipment).toBeTruthy();

        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.origin_account_id).toBe(LOGISTICS_ACCOUNT_ID);
        // V3: omitted planned_account_id persists as null. The creating
        // logistics account has Phase 2A standing through
        // origin_account_id; planned standing is reserved for an
        // explicit planning decision (e.g. routing to a partner).
        expect(persistedShipment.planned_account_id).toBeNull();
        expect(persistedShipment.fulfillment_type).toBe('network');
        expect(persistedShipment.current_status).toBe('created');
        expect(persistedShipment.active_assignment).toBeNull();
        expect(persistedShipment.status_reason_code).toBeNull();
        expect(persistedShipment.last_event_at).toBeNull();
    });

    it('rejects when logistics account uses fulfillment_type private', async () => {
        await expect(
            shipmentsService.createShipment(
                buildLogisticsPayload({ fulfillment_type: 'private' }),
                buildLogisticsContext()
            )
        ).rejects.toThrow('shipment_logistics_fulfillment_type_must_be_network');
    });

    it('accepts an explicit DIFFERENT logistics planned_account_id (no equality with active logistics account required)', async () => {
        // V3 semantics: planned_account_id is an explicit planning/routing
        // decision. A logistics creator can plan fulfillment with a
        // partner logistics account other than themselves. As long as the
        // supplied id resolves to an active logistics account, it is
        // accepted.
        const PARTNER_LOGISTICS_ACCOUNT_ID = '507f1f77bcf86cd799439066';
        accountsService.getAccountById.mockImplementation(async (id) => {
            const accountId = String(id);
            if (accountId === LOGISTICS_ACCOUNT_ID) {
                return { _id: LOGISTICS_ACCOUNT_ID, account_type: 'logistics', is_active: true };
            }
            if (accountId === PARTNER_LOGISTICS_ACCOUNT_ID) {
                return { _id: PARTNER_LOGISTICS_ACCOUNT_ID, account_type: 'logistics', is_active: true };
            }
            return null;
        });

        const result = await shipmentsService.createShipment(
            buildLogisticsPayload({ planned_account_id: PARTNER_LOGISTICS_ACCOUNT_ID }),
            buildLogisticsContext()
        );

        expect(result.shipment).toBeTruthy();
        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.origin_account_id).toBe(LOGISTICS_ACCOUNT_ID);
        expect(persistedShipment.planned_account_id).toBe(PARTNER_LOGISTICS_ACCOUNT_ID);
    });

    it('rejects an explicit planned_account_id that resolves to a non-logistics account (e.g. customer)', async () => {
        await expect(
            shipmentsService.createShipment(
                buildLogisticsPayload({ planned_account_id: CUSTOMER_OWNER_ACCOUNT_ID }),
                buildLogisticsContext()
            )
        ).rejects.toThrow('shipment_planned_account_not_logistics');
    });

    it('rejects an explicit planned_account_id that does not resolve to any account', async () => {
        await expect(
            shipmentsService.createShipment(
                buildLogisticsPayload({ planned_account_id: '507f1f77bcf86cd799439ffff' }),
                buildLogisticsContext()
            )
        ).rejects.toThrow('shipment_planned_account_not_found');
    });

    it('rejects an explicit logistics planned_account_id that is inactive', async () => {
        const INACTIVE_LOGISTICS_ID = '507f1f77bcf86cd799439077';
        accountsService.getAccountById.mockImplementation(async (id) => {
            const accountId = String(id);
            if (accountId === LOGISTICS_ACCOUNT_ID) {
                return { _id: LOGISTICS_ACCOUNT_ID, account_type: 'logistics', is_active: true };
            }
            if (accountId === INACTIVE_LOGISTICS_ID) {
                return { _id: INACTIVE_LOGISTICS_ID, account_type: 'logistics', is_active: false };
            }
            return null;
        });

        await expect(
            shipmentsService.createShipment(
                buildLogisticsPayload({ planned_account_id: INACTIVE_LOGISTICS_ID }),
                buildLogisticsContext()
            )
        ).rejects.toThrow('shipment_planned_account_inactive');
    });

    it('rejects when origin_account_id does not match active logistics account', async () => {
        await expect(
            shipmentsService.createShipment(
                buildLogisticsPayload({ origin_account_id: CUSTOMER_OWNER_ACCOUNT_ID }),
                buildLogisticsContext()
            )
        ).rejects.toThrow('shipment_logistics_origin_account_mismatch');
    });

    it('accepts client-supplied ownership/fulfillment fields that match the active logistics account (planned = same is allowed too)', async () => {
        const result = await shipmentsService.createShipment(
            buildLogisticsPayload({
                fulfillment_type: 'network',
                origin_account_id: LOGISTICS_ACCOUNT_ID,
                planned_account_id: LOGISTICS_ACCOUNT_ID,
            }),
            buildLogisticsContext()
        );

        expect(result.shipment).toBeTruthy();

        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.origin_account_id).toBe(LOGISTICS_ACCOUNT_ID);
        // Equality with active logistics account is allowed but no
        // longer required by resolveCreateShipmentContext. The supplied
        // id is accepted as an explicit planning decision after passing
        // exists/active/logistics validation.
        expect(persistedShipment.planned_account_id).toBe(LOGISTICS_ACCOUNT_ID);
        expect(persistedShipment.fulfillment_type).toBe('network');
    });

    it('persists sender as a v3 person snapshot only (no account/location references) in logistics context', async () => {
        const result = await shipmentsService.createShipment(
            buildLogisticsPayload({
                sender: {
                    name: 'External Walkin Sender',
                    phone: '0931234567',
                },
            }),
            buildLogisticsContext()
        );

        expect(result.shipment).toBeTruthy();

        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.sender.name).toBe('External Walkin Sender');
        expect(persistedShipment.sender.phone).toBeTruthy();
        // v3 sender is a person snapshot — no operational references.
        expect(persistedShipment.sender.account_id).toBeUndefined();
        expect(persistedShipment.sender.location_id).toBeUndefined();
        expect(persistedShipment.sender.partner_id).toBeUndefined();
    });

    // V3 contract: handover_method is customer-facing intake behavior.
    // Logistics-created shipments are not handed into the network — the
    // logistics account already creates/owns/operates the shipment — so
    // handover_method must persist as null. Whether the client sends it
    // or omits it, the persisted value is null.
    describe('handover_method (logistics)', () => {
        it('persists handover_method as null when payload omits it', async () => {
            const result = await shipmentsService.createShipment(
                buildLogisticsPayload(),
                buildLogisticsContext(),
            );

            expect(result.shipment).toBeTruthy();
            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.handover_method).toBeNull();
            expect(persistedShipment.delivery_type).toBe('to_address');
        });

        it.each([['drop_off'], ['request_pickup']])(
            'normalizes a logistics-supplied handover_method=%s to null at persist time',
            async (suppliedHandover) => {
                const result = await shipmentsService.createShipment(
                    buildLogisticsPayload({ handover_method: suppliedHandover }),
                    buildLogisticsContext(),
                );

                expect(result.shipment).toBeTruthy();
                const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
                expect(persistedShipment.handover_method).toBeNull();
                expect(persistedShipment.handover_method).not.toBe(suppliedHandover);
            },
        );

        // Reviewer hardening: a garbage / out-of-enum handover_method
        // sent by a logistics account must NOT be treated as
        // intake/lifecycle state. Logistics handover validation is
        // intentionally skipped (the field is normalized to null), so
        // the service must accept and discard whatever was sent rather
        // than throw. This is the inverse of the customer enum guard.
        it('accepts and discards an invalid logistics-supplied handover_method (e.g. "banana") — persists null, no branch', async () => {
            const result = await shipmentsService.createShipment(
                buildLogisticsPayload({ handover_method: 'banana' }),
                buildLogisticsContext(),
            );

            expect(result.shipment).toBeTruthy();
            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.handover_method).toBeNull();
            expect(accountsService.getOperatorAccount).not.toHaveBeenCalled();
            expect(resolveNetworkFulfillmentProvider).not.toHaveBeenCalled();
        });

        it('does not branch logistics-create on handover_method (request_pickup does NOT trigger operator routing)', async () => {
            await shipmentsService.createShipment(
                buildLogisticsPayload({ handover_method: 'request_pickup' }),
                buildLogisticsContext(),
            );

            expect(accountsService.getOperatorAccount).not.toHaveBeenCalled();
            expect(resolveNetworkFulfillmentProvider).not.toHaveBeenCalled();
        });
    });

    describe('delivery_type required (logistics)', () => {
        it('rejects logistics create when delivery_type is missing', async () => {
            const payload = buildLogisticsPayload();
            delete payload.delivery_type;

            await expect(
                shipmentsService.createShipment(payload, buildLogisticsContext()),
            ).rejects.toThrow('shipment_delivery_type_required');
        });

        // Reviewer hardening: out-of-enum delivery_type must be rejected
        // BEFORE the repository create call so direct service callers
        // (internal flows / tests) cannot rely on Mongoose enum
        // enforcement at write time.
        it.each([['walk_in'], ['banana'], ['']])(
            'rejects logistics create when delivery_type is invalid (%s) — before repository create',
            async (invalidDeliveryType) => {
                await expect(
                    shipmentsService.createShipment(
                        buildLogisticsPayload({ delivery_type: invalidDeliveryType }),
                        buildLogisticsContext(),
                    ),
                ).rejects.toThrow('shipment_delivery_type_required');

                expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
            },
        );
    });

    describe('planned_account_id explicit null (logistics)', () => {
        // Reviewer coverage: explicit `planned_account_id: null` on a
        // logistics create must persist null exactly the same way
        // omitted does. Locks the service contract independently of
        // the route validator's null acceptance.
        it('persists null when planned_account_id is explicitly null', async () => {
            const result = await shipmentsService.createShipment(
                buildLogisticsPayload({ planned_account_id: null }),
                buildLogisticsContext(),
            );

            expect(result.shipment).toBeTruthy();
            const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
            expect(persistedShipment.planned_account_id).toBeNull();
        });
    });
});

// Customer-side regressions for the new V3 delivery_type / handover_method
// contract live in this separate describe so they can reuse the original
// customer mock harness. The customer harness sets account_type = 'customer'
// in buildContext() above.
describe('shipments.service.createShipment delivery_type + handover_method (customer)', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => { }),
        };
        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockImplementation(async (data) => ({
            _id: '507f1f77bcf86cd799439030',
            ...data,
        }));
        shipmentEventsRepository.createShipmentEvent.mockResolvedValue({
            _id: '507f1f77bcf86cd799439040',
        });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: '507f1f77bcf86cd799439031', package_index: 1, package_tracking_id: '123456789012-01' },
        ]);

        accountsService.getAccountById.mockImplementation(async (id) => {
            if (String(id) === ACTIVE_ACCOUNT_ID) {
                return { _id: ACTIVE_ACCOUNT_ID, account_type: 'customer', is_active: true };
            }
            return null;
        });
        destinationsRepository.findById.mockImplementation(async (id) => ({ _id: id, type: 'city', is_active: true }));
        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
        locationsService.getLocationById.mockResolvedValue(null);
        contactsService.resolveShipmentContact.mockImplementation(async ({ contact_id }) => ({
            contact_id: contact_id || '507f1f77bcf86cd799439060',
        }));
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('rejects customer create when handover_method is missing (V3: customer-only required field)', async () => {
        const payload = buildBasePayload();
        delete payload.handover_method;

        await expect(
            shipmentsService.createShipment(payload, buildContext()),
        ).rejects.toThrow('shipment_handover_method_required');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects customer create when delivery_type is missing', async () => {
        const payload = buildBasePayload();
        delete payload.delivery_type;

        await expect(
            shipmentsService.createShipment(payload, buildContext()),
        ).rejects.toThrow('shipment_delivery_type_required');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    // Reviewer hardening: out-of-enum delivery_type must be rejected at
    // the service layer before repository create. Both missing and
    // invalid collapse to the same wire key (validation.delivery_type_invalid)
    // via the controller error map.
    it.each([['walk_in'], ['banana'], ['']])(
        'rejects customer create when delivery_type is invalid (%s) — before repository create',
        async (invalidDeliveryType) => {
            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({ delivery_type: invalidDeliveryType }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_delivery_type_required');

            expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
        },
    );

    // Reviewer hardening: out-of-enum handover_method on a customer
    // create must be rejected at the service layer. Maps to the
    // existing shipmentHandoverMethodInvalid wire key via the controller.
    it.each([['walk_in'], ['banana']])(
        'rejects customer create when handover_method is invalid (%s) — before repository create',
        async (invalidHandover) => {
            await expect(
                shipmentsService.createShipment(
                    buildBasePayload({ handover_method: invalidHandover }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_handover_method_required');

            expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
        },
    );

    it('persists customer-supplied handover_method (e.g. drop_off) verbatim — only logistics is normalized to null', async () => {
        await shipmentsService.createShipment(
            buildBasePayload({ handover_method: 'drop_off' }),
            buildContext(),
        );

        const persistedShipment = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persistedShipment.handover_method).toBe('drop_off');
    });
});
