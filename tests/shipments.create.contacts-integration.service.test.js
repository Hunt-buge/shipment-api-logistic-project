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

jest.mock('../src/modules/contacts/contacts.repository', () => ({
    createContact: jest.fn(),
    findById: jest.fn(),
    findByAccountAndPhone: jest.fn(),
    findByAccountAndExternalId: jest.fn(),
    findActiveByAccount: jest.fn(),
    updateById: jest.fn(),
    findUnlinkedByPhone: jest.fn(),
    linkUnlinkedContactsByPhone: jest.fn(),
}));

jest.mock('../src/modules/users/users.repository', () => ({
    findByPhoneNumber: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/shipment_events.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const accountsService = require('../src/modules/accounts/accounts.service');
const destinationsRepository = require('../src/modules/destinations/destinations.repository');
const packageTypesService = require('../src/modules/package_types/package_types.service');
const locationsService = require('../src/modules/locations/locations.service');
const contactsRepository = require('../src/modules/contacts/contacts.repository');
const usersRepository = require('../src/modules/users/users.repository');

const ACTIVE_ACCOUNT_ID = '507f1f77bcf86cd799439012';
const CREATED_BY = '507f1f77bcf86cd799439011';
const FROM_CITY_ID = '507f1f77bcf86cd799439020';
const TO_CITY_ID = '507f1f77bcf86cd799439021';
const PACKAGE_TYPE_ID = '507f1f77bcf86cd799439022';
const SENDER_CONTACT_ID = '507f1f77bcf86cd799439040';
const RECIPIENT_CONTACT_ID = '507f1f77bcf86cd799439041';
const OTHER_CONTACT_ID = '507f1f77bcf86cd799439042';
const SHIPMENT_ID = '507f1f77bcf86cd799439030';

const SENDER_NORMALIZED = '+963931234567';
const RECIPIENT_NORMALIZED = '+963937654321';

// V3 person-snapshot helper. Pre-v3 tests passed top-level
// sender_contact_id / sender_external_id / recipient_contact_id /
// recipient_external_id overrides; in v3 these belong nested under
// sender / recipient. This helper folds those legacy overrides into the
// nested shape so the existing test bodies keep reading naturally without
// reintroducing the legacy top-level fields into the actual payload.
function buildPayload(overrides = {}) {
    const {
        sender: senderOverride,
        recipient: recipientOverride,
        sender_contact_id,
        sender_external_id,
        recipient_contact_id,
        recipient_external_id,
        ...rest
    } = overrides;

    const sender = {
        name: 'Sender Name',
        phone: '0931234567',
        ...(senderOverride || {}),
    };
    if (sender_contact_id !== undefined) sender.contact_id = sender_contact_id;
    if (sender_external_id !== undefined) sender.external_id = sender_external_id;

    const recipient = {
        name: 'Recipient Name',
        phone: '0937654321',
        ...(recipientOverride || {}),
    };
    if (recipient_contact_id !== undefined) recipient.contact_id = recipient_contact_id;
    if (recipient_external_id !== undefined) recipient.external_id = recipient_external_id;

    return {
        sender,
        recipient,
        from_city_id: FROM_CITY_ID,
        to_city_id: TO_CITY_ID,
        delivery_type: 'to_address',
        handover_method: 'drop_off',
        fulfillment_type: 'private',
        origin_account_id: ACTIVE_ACCOUNT_ID,
        package_type_id: PACKAGE_TYPE_ID,
        package_count: 1,
        is_cod: false,
        cod_amount: 0,
        ...rest,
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
        membership: { role: 'admin' },
        ...overrides,
    };
}

describe('shipments.service.createShipment contact integration', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => {}),
        };

        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.existsByTrackingId.mockResolvedValue(false);
        shipmentsRepository.createShipment.mockImplementation(async (data) => ({
            _id: SHIPMENT_ID,
            ...data,
        }));
        shipmentEventsRepository.createShipmentEvent.mockResolvedValue({ _id: 'log-1' });
        shipmentPackagesRepository.createMany.mockResolvedValue([
            { _id: 'pkg-1', package_index: 1, package_tracking_id: '123456789012-01' },
        ]);
        accountsService.getAccountById.mockResolvedValue({
            _id: ACTIVE_ACCOUNT_ID,
            account_type: 'customer',
            is_active: true,
        });
        destinationsRepository.findById.mockImplementation(async (id) => ({
            _id: id,
            type: 'city',
            is_active: true,
        }));
        packageTypesService.getPackageTypeById.mockResolvedValue({ _id: PACKAGE_TYPE_ID, is_active: true });
        locationsService.getLocationById.mockResolvedValue(null);

        contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
        contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
        contactsRepository.findById.mockResolvedValue(null);
        contactsRepository.createContact.mockImplementation(async (data) => ({
            _id: data.phone_number === SENDER_NORMALIZED ? SENDER_CONTACT_ID : RECIPIENT_CONTACT_ID,
            ...data,
        }));
        contactsRepository.updateById.mockImplementation(async (id, update) => ({
            _id: id,
            ...((update && update.$set) || update),
        }));
        usersRepository.findByPhoneNumber.mockResolvedValue(null);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('creates new sender and recipient contacts when none exist and writes contact ids on the shipment', async () => {
        await shipmentsService.createShipment(buildPayload(), buildContext());

        expect(contactsRepository.createContact).toHaveBeenCalledTimes(2);

        const createdPhones = contactsRepository.createContact.mock.calls.map(
            ([data]) => data.phone_number
        );
        expect(createdPhones).toEqual(
            expect.arrayContaining([SENDER_NORMALIZED, RECIPIENT_NORMALIZED])
        );

        // Single phone field — never write a normalized_phone_number.
        for (const [data] of contactsRepository.createContact.mock.calls) {
            expect(data.normalized_phone_number).toBeUndefined();
        }

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.contact_id).toBe(SENDER_CONTACT_ID);
        expect(persisted.recipient.contact_id).toBe(RECIPIENT_CONTACT_ID);
        expect(persisted.sender).toEqual(
            expect.objectContaining({
                name: 'Sender Name',
                phone: SENDER_NORMALIZED,
            })
        );
        expect(persisted.recipient).toEqual(
            expect.objectContaining({
                name: 'Recipient Name',
                phone: RECIPIENT_NORMALIZED,
            })
        );
    });

    it('reuses an active sender contact and updates its name when submitted name differs', async () => {
        contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
            if (phone_number === SENDER_NORMALIZED) {
                return {
                    _id: SENDER_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: SENDER_NORMALIZED,
                    name: 'Old Sender Name',
                    is_deleted: false,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(buildPayload(), buildContext());

        const senderUpdate = contactsRepository.updateById.mock.calls.find(([id]) => String(id) === SENDER_CONTACT_ID);
        expect(senderUpdate).toBeTruthy();
        expect(senderUpdate[1]).toEqual({ name: 'Sender Name' });

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.contact_id).toBe(SENDER_CONTACT_ID);
        expect(persisted.sender.name).toBe('Sender Name');
    });

    it('restores a soft-deleted sender contact and writes the restored id', async () => {
        contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
            if (phone_number === SENDER_NORMALIZED) {
                return {
                    _id: SENDER_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: SENDER_NORMALIZED,
                    name: 'Old',
                    is_deleted: true,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(buildPayload(), buildContext());

        const senderUpdate = contactsRepository.updateById.mock.calls.find(([id]) => String(id) === SENDER_CONTACT_ID);
        expect(senderUpdate).toBeTruthy();
        expect(senderUpdate[1]).toEqual(
            expect.objectContaining({
                $set: expect.objectContaining({
                    is_deleted: false,
                    phone_number: SENDER_NORMALIZED,
                    name: 'Sender Name',
                }),
            })
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.contact_id).toBe(SENDER_CONTACT_ID);
    });

    it('preserves submitted snapshot phone (normalized) and submitted name independent of contact-row name updates', async () => {
        contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
            if (phone_number === RECIPIENT_NORMALIZED) {
                return {
                    _id: RECIPIENT_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: RECIPIENT_NORMALIZED,
                    name: 'Old Recipient',
                    is_deleted: false,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(buildPayload(), buildContext());

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.recipient).toEqual(
            expect.objectContaining({
                name: 'Recipient Name',
                phone: RECIPIENT_NORMALIZED,
            })
        );
        expect(persisted.recipient.contact_id).toBe(RECIPIENT_CONTACT_ID);
    });

    it('accepts explicit sender_contact_id when submitted phone matches contact phone', async () => {
        contactsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === SENDER_CONTACT_ID) {
                return {
                    _id: SENDER_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: SENDER_NORMALIZED,
                    name: 'Sender Name',
                    is_deleted: false,
                };
            }
            return null;
        });

        await shipmentsService.createShipment(
            buildPayload({ sender_contact_id: SENDER_CONTACT_ID }),
            buildContext()
        );

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.sender.contact_id).toBe(SENDER_CONTACT_ID);
    });

    it('rejects when explicit sender_contact_id phone does not match submitted sender phone', async () => {
        contactsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === SENDER_CONTACT_ID) {
                return {
                    _id: SENDER_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: '+963999999999',
                    name: 'Sender Name',
                    is_deleted: false,
                };
            }
            return null;
        });

        await expect(
            shipmentsService.createShipment(
                buildPayload({ sender_contact_id: SENDER_CONTACT_ID }),
                buildContext()
            )
        ).rejects.toThrow('shipment_sender_contact_phone_mismatch');

        expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
    });

    it('rejects when explicit recipient_contact_id belongs to another account', async () => {
        contactsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === RECIPIENT_CONTACT_ID) {
                return {
                    _id: RECIPIENT_CONTACT_ID,
                    account_id: 'OTHER_ACCOUNT',
                    phone_number: RECIPIENT_NORMALIZED,
                    name: 'Recipient Name',
                    is_deleted: false,
                };
            }
            return null;
        });

        await expect(
            shipmentsService.createShipment(
                buildPayload({ recipient_contact_id: RECIPIENT_CONTACT_ID }),
                buildContext()
            )
        ).rejects.toThrow('shipment_recipient_contact_not_found');
    });

    it('rejects when explicit recipient_contact_id is soft-deleted', async () => {
        contactsRepository.findById.mockImplementation(async (id) => {
            if (String(id) === RECIPIENT_CONTACT_ID) {
                return {
                    _id: RECIPIENT_CONTACT_ID,
                    account_id: ACTIVE_ACCOUNT_ID,
                    phone_number: RECIPIENT_NORMALIZED,
                    name: 'Recipient Name',
                    is_deleted: true,
                };
            }
            return null;
        });

        await expect(
            shipmentsService.createShipment(
                buildPayload({ recipient_contact_id: RECIPIENT_CONTACT_ID }),
                buildContext()
            )
        ).rejects.toThrow('shipment_recipient_contact_not_found');
    });

    it('runs contact resolution inside the same transaction as shipment insert (passes session)', async () => {
        await shipmentsService.createShipment(buildPayload(), buildContext());

        expect(contactsRepository.createContact.mock.calls.length).toBeGreaterThan(0);
        for (const [, options] of contactsRepository.createContact.mock.calls) {
            expect(options).toEqual(expect.objectContaining({ session }));
        }
    });

    it('preserves existing current_holder lifecycle behavior (still defaults to account holder)', async () => {
        await shipmentsService.createShipment(buildPayload(), buildContext());

        const persisted = shipmentsRepository.createShipment.mock.calls[0][0];
        expect(persisted.current_status).toBe('created');
        expect(persisted.current_holder).toEqual(
            expect.objectContaining({
                holder_type: 'account',
                account_id: ACTIVE_ACCOUNT_ID,
            })
        );
        expect(shipmentEventsRepository.createShipmentEvent).toHaveBeenCalledTimes(1);
    });

    describe('sender_external_id / recipient_external_id', () => {
        it('writes external_id onto a newly-created sender contact when sender_external_id is supplied', async () => {
            await shipmentsService.createShipment(
                buildPayload({ sender_external_id: 'ext-sender' }),
                buildContext()
            );

            const senderCreate = contactsRepository.createContact.mock.calls.find(
                ([data]) => data.phone_number === SENDER_NORMALIZED
            );
            expect(senderCreate).toBeTruthy();
            expect(senderCreate[0]).toEqual(
                expect.objectContaining({ external_id: 'ext-sender' }),
            );
        });

        it('does NOT auto-backfill external_id onto a reused active sender contact (fails with shipment_sender_external_id_not_on_contact)', async () => {
            contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
                if (phone_number === SENDER_NORMALIZED) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        is_deleted: false,
                        name: 'Sender Name',
                        // no stored external_id
                    };
                }
                return null;
            });

            await expect(
                shipmentsService.createShipment(
                    buildPayload({ sender_external_id: 'ext-sender' }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_sender_external_id_not_on_contact');

            // Confirm we did not silently write external_id onto the reused contact.
            const writes = contactsRepository.updateById.mock.calls;
            const sneakyExtWrite = writes.find(([id, update]) => {
                if (String(id) !== SENDER_CONTACT_ID) return false;
                const set = (update && update.$set) || update || {};
                return Object.prototype.hasOwnProperty.call(set, 'external_id');
            });
            expect(sneakyExtWrite).toBeUndefined();
        });

        it('unsets stale external_id when restoring a soft-deleted sender contact and no sender_external_id was submitted', async () => {
            contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
                if (phone_number === SENDER_NORMALIZED) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        external_id: 'ext-STALE',
                        is_deleted: true,
                        name: 'Old Sender',
                    };
                }
                return null;
            });

            await shipmentsService.createShipment(buildPayload(), buildContext());

            const senderRestore = contactsRepository.updateById.mock.calls.find(
                ([id]) => String(id) === SENDER_CONTACT_ID
            );
            expect(senderRestore).toBeTruthy();
            expect(senderRestore[1]).toEqual(
                expect.objectContaining({
                    $set: expect.objectContaining({
                        is_deleted: false,
                        phone_number: SENDER_NORMALIZED,
                    }),
                    $unset: expect.objectContaining({ external_id: '' }),
                })
            );
        });

        it('rejects shipment create when sender_external_id and sender phone resolve to different contacts', async () => {
            contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
                if (phone_number === SENDER_NORMALIZED) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        is_deleted: false,
                    };
                }
                return null;
            });
            contactsRepository.findByAccountAndExternalId.mockImplementation(async ({ external_id }) => {
                if (external_id === 'ext-sender') {
                    return {
                        _id: OTHER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: '+963990000000',
                        external_id: 'ext-sender',
                        is_deleted: false,
                    };
                }
                return null;
            });

            await expect(
                shipmentsService.createShipment(
                    buildPayload({ sender_external_id: 'ext-sender' }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_sender_external_id_phone_conflict');
            expect(shipmentsRepository.createShipment).not.toHaveBeenCalled();
        });

        it('rejects shipment create when explicit sender_contact_id has a different stored external_id than submitted sender_external_id', async () => {
            contactsRepository.findById.mockImplementation(async (id) => {
                if (String(id) === SENDER_CONTACT_ID) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        external_id: 'ext-OLD',
                        is_deleted: false,
                        name: 'Sender Name',
                    };
                }
                return null;
            });

            await expect(
                shipmentsService.createShipment(
                    buildPayload({
                        sender_contact_id: SENDER_CONTACT_ID,
                        sender_external_id: 'ext-NEW',
                    }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_sender_external_id_mismatch');
        });
    });

    describe('shipment-side error mapping for contact errors', () => {
        it('maps a duplicate external_id (per-account uniqueness) to shipment_sender_external_id_taken — distinct from external_id_phone_conflict', async () => {
            // Phone resolves to nothing, but external_id is already taken in
            // the account — by-phone create then triggers the partial unique
            // index on (account_id, external_id).
            contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
            contactsRepository.findByAccountAndExternalId.mockResolvedValue(null);
            contactsRepository.createContact.mockImplementationOnce(async () => {
                throw Object.assign(new Error('dup'), {
                    code: 11000,
                    keyPattern: { account_id: 1, external_id: 1 },
                });
            });

            await expect(
                shipmentsService.createShipment(
                    buildPayload({ sender_external_id: 'ext-taken' }),
                    buildContext()
                )
            ).rejects.toThrow('shipment_sender_external_id_taken');
        });

        it('maps a write race on (account_id, phone_number) inside the contact step to shipment_sender_contact_persistence_conflict (no in-tx reread)', async () => {
            contactsRepository.findByAccountAndPhone.mockResolvedValue(null);
            contactsRepository.createContact.mockImplementationOnce(async () => {
                throw Object.assign(new Error('dup'), {
                    code: 11000,
                    keyPattern: { account_id: 1, phone_number: 1 },
                });
            });

            await expect(
                shipmentsService.createShipment(buildPayload(), buildContext())
            ).rejects.toThrow('shipment_sender_contact_persistence_conflict');

            // The contacts service must NOT re-query phone after the E11000
            // (would be illegal on the aborted transaction).
            const phoneCalls = contactsRepository.findByAccountAndPhone.mock.calls.length;
            expect(phoneCalls).toBe(1);
        });

        it('maps shipment_sender_external_id_phone_conflict and shipment_sender_external_id_taken to DIFFERENT keys', async () => {
            // Sanity: the SHIPMENT_CONTACT_ERROR_MAP must not collapse these
            // two conditions into the same shipment-side error.
            contactsRepository.findByAccountAndPhone.mockImplementation(async ({ phone_number }) => {
                if (phone_number === SENDER_NORMALIZED) {
                    return {
                        _id: SENDER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: SENDER_NORMALIZED,
                        is_deleted: false,
                    };
                }
                return null;
            });
            contactsRepository.findByAccountAndExternalId.mockImplementation(async ({ external_id }) => {
                if (external_id === 'ext-other') {
                    return {
                        _id: OTHER_CONTACT_ID,
                        account_id: ACTIVE_ACCOUNT_ID,
                        phone_number: '+963990000000',
                        external_id: 'ext-other',
                        is_deleted: false,
                    };
                }
                return null;
            });

            const promiseConflict = shipmentsService.createShipment(
                buildPayload({ sender_external_id: 'ext-other' }),
                buildContext()
            );
            await expect(promiseConflict).rejects.toThrow('shipment_sender_external_id_phone_conflict');
            await expect(promiseConflict).rejects.not.toThrow('shipment_sender_external_id_taken');
        });
    });

    describe('duplicate-key retry behavior', () => {
        it('retries the create transaction when the shipment write fails with a tracking_id duplicate-key error', async () => {
            const trackingDup = Object.assign(new Error('dup'), {
                code: 11000,
                keyPattern: { tracking_id: 1 },
                keyValue: { tracking_id: '123' },
            });

            // First two attempts: tracking_id collision; third attempt succeeds.
            shipmentsRepository.createShipment
                .mockRejectedValueOnce(trackingDup)
                .mockRejectedValueOnce(trackingDup)
                .mockImplementationOnce(async (data) => ({ _id: SHIPMENT_ID, ...data }));

            const result = await shipmentsService.createShipment(buildPayload(), buildContext());
            expect(result.shipment).toBeTruthy();
            expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(3);
        });

        it('does NOT retry when the duplicate-key error is for a non-tracking_id index, and translates the escaped E11000 to a stable shipment_contact_persistence_conflict (NOT shipment_operation_failed)', async () => {
            const escapedDup = Object.assign(new Error('escaped'), {
                code: 11000,
                // Some unique index we did not anticipate (i.e. not tracking_id
                // and not translated by the contacts service).
                keyPattern: { some_other_field: 1 },
                keyValue: { some_other_field: 'x' },
            });

            shipmentsRepository.createShipment.mockRejectedValue(escapedDup);

            await expect(
                shipmentsService.createShipment(buildPayload(), buildContext())
            ).rejects.toThrow('shipment_contact_persistence_conflict');

            // Single attempt: NOT retried as a tracking-generation failure.
            expect(shipmentsRepository.createShipment).toHaveBeenCalledTimes(1);
        });
    });
});
