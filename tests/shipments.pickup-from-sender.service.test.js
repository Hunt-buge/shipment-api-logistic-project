jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentCustodyTransfer: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));

jest.mock('../src/modules/locations/locations.service', () => ({
    getLocationById: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
}));

jest.mock('../src/modules/shipments/shipment_transfer_logs.repository', () => ({
    createTransferLog: jest.fn(),
    getNextSequenceNo: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const locationsService = require('../src/modules/locations/locations.service');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');
const shipmentTransferLogsRepository = require('../src/modules/shipments/shipment_transfer_logs.repository');

describe('shipments.service pickupFromSender Phase 5', () => {
    const shipmentId = '507f1f77bcf86cd799439030';
    const locationId = '507f1f77bcf86cd799439040';
    const driverId = '507f1f77bcf86cd799439055';
    const accountId = '507f1f77bcf86cd799439099';
    const initiatedByUserId = '507f1f77bcf86cd799439011';
    const activeAccount = { _id: accountId };
    const now = new Date();

    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('pickupFromSender', () => {
        it('rejects when shipment is not found', async () => {
            shipmentsRepository.findById.mockResolvedValue(null);

            await expect(
                shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_not_found');
        });

        it('rejects when lifecycle fields are missing', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: null,
                current_holder: null,
            });

            await expect(
                shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_lifecycle_field_missing');
        });

        it('rejects when shipment status is not created', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { account_id: accountId },
            });

            await expect(
                shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_pickup_from_sender_not_in_created_status');
        });

        it('rejects when the controlling account does not match the active account', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'created',
                current_holder: { account_id: '507f1f77bcf86cd799439001' },
            });

            await expect(
                shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_holder_account_mismatch');
        });

        describe('location branch', () => {
            it('rejects when location is not found', async () => {
                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: { account_id: accountId },
                });
                locationsService.getLocationById.mockResolvedValue(null);

                await expect(
                    shipmentsService.pickupFromSender(shipmentId, {
                        to_holder_type: 'location',
                        to_location_id: locationId,
                        to_user_id: null,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: activeAccount,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_pickup_from_sender_location_not_found');
            });

            it('rejects when location is inactive', async () => {
                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: { account_id: accountId },
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: false,
                });

                await expect(
                    shipmentsService.pickupFromSender(shipmentId, {
                        to_holder_type: 'location',
                        to_location_id: locationId,
                        to_user_id: null,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: activeAccount,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_pickup_from_sender_location_inactive');
            });

            it('rejects when location account does not match', async () => {
                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: { account_id: accountId },
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: '507f1f77bcf86cd799439002',
                    is_active: true,
                });

                await expect(
                    shipmentsService.pickupFromSender(shipmentId, {
                        to_holder_type: 'location',
                        to_location_id: locationId,
                        to_user_id: null,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: activeAccount,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_pickup_from_sender_location_account_mismatch');
            });

            it('successfully transfers custody to location with scan confirmation', async () => {
                const originalHolder = {
                    holder_type: 'account',
                    account_id: accountId,
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                };
                const updatedShipment = {
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'location',
                        account_id: accountId,
                        location_id: locationId,
                        user_id: null,
                        acquired_at: expect.any(Date),
                    },
                    last_transfer_at: expect.any(Date),
                };

                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: originalHolder,
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue(updatedShipment);
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([
                    { package_tracking_id: 'PKG001', package_index: 1 },
                ]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);

                const result = await shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment._id).toBe(shipmentId);
                expect(result.shipment.current_status).toBe('in_transit');
                expect(result.shipment.current_holder.holder_type).toBe('location');
                expect(result.shipment.current_holder.location_id).toBe(locationId);
                expect(result.packages).toHaveLength(1);

                expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                    shipmentId,
                    expect.objectContaining({
                        current_status: 'in_transit',
                        current_holder: expect.objectContaining({
                            holder_type: 'location',
                            account_id: accountId,
                            location_id: locationId,
                            user_id: null,
                        }),
                        last_transfer_at: expect.any(Date),
                    })
                );

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        shipment_id: shipmentId,
                        action: 'pickup_from_sender',
                        from_holder: originalHolder,
                        to_holder: expect.objectContaining({
                            holder_type: 'location',
                            account_id: accountId,
                            location_id: locationId,
                        }),
                        status_before: 'created',
                        status_after: 'in_transit',
                        initiated_by_user_id: initiatedByUserId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        sequence_no: 1,
                    })
                );
            });

            it('successfully transfers custody to location with manual_override confirmation', async () => {
                const originalHolder = {
                    holder_type: 'account',
                    account_id: accountId,
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                };

                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: originalHolder,
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'location',
                        account_id: accountId,
                        location_id: locationId,
                        user_id: null,
                        acquired_at: expect.any(Date),
                    },
                    last_transfer_at: expect.any(Date),
                });
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);

                await shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'manual_override',
                    override_reason: 'System maintenance required',
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        confirmation_method: 'manual_override',
                        override_reason: 'System maintenance required',
                    })
                );
            });
        });

        describe('driver branch', () => {
            it('rejects when driver is not found', async () => {
                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: { account_id: accountId },
                });
                userRolesRepository.findUserRole.mockResolvedValue(null);

                await expect(
                    shipmentsService.pickupFromSender(shipmentId, {
                        to_holder_type: 'driver',
                        to_location_id: null,
                        to_user_id: driverId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: activeAccount,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_pickup_from_sender_driver_not_found');

                expect(userRolesRepository.findUserRole).toHaveBeenCalledWith({
                    user_id: driverId,
                    account_id: accountId,
                    role: 'driver',
                });
            });

            it('successfully transfers custody to driver with otp confirmation', async () => {
                const originalHolder = {
                    holder_type: 'account',
                    account_id: accountId,
                    location_id: null,
                    user_id: null,
                    acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                };
                const updatedShipment = {
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'driver',
                        account_id: accountId,
                        location_id: null,
                        user_id: driverId,
                        acquired_at: expect.any(Date),
                    },
                    last_transfer_at: expect.any(Date),
                };

                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: originalHolder,
                });
                userRolesRepository.findUserRole.mockResolvedValue({
                    _id: '507f1f77bcf86cd799439066',
                    user_id: driverId,
                    account_id: accountId,
                    role: 'driver',
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue(updatedShipment);
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([
                    { package_tracking_id: 'PKG001', package_index: 1 },
                    { package_tracking_id: 'PKG002', package_index: 2 },
                ]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);

                const result = await shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: driverId,
                    confirmation_method: 'otp',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment._id).toBe(shipmentId);
                expect(result.shipment.current_status).toBe('in_transit');
                expect(result.shipment.current_holder.holder_type).toBe('driver');
                expect(result.shipment.current_holder.user_id).toBe(driverId);
                expect(result.packages).toHaveLength(2);

                expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                    shipmentId,
                    expect.objectContaining({
                        current_status: 'in_transit',
                        current_holder: expect.objectContaining({
                            holder_type: 'driver',
                            account_id: accountId,
                            user_id: driverId,
                            location_id: null,
                        }),
                        last_transfer_at: expect.any(Date),
                    })
                );

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        shipment_id: shipmentId,
                        action: 'pickup_from_sender',
                        from_holder: originalHolder,
                        to_holder: expect.objectContaining({
                            holder_type: 'driver',
                            account_id: accountId,
                            user_id: driverId,
                        }),
                        status_before: 'created',
                        status_after: 'in_transit',
                        confirmation_method: 'otp',
                    })
                );
            });

            it('successfully transfers custody to driver with signature confirmation', async () => {
                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: {
                        holder_type: 'account',
                        account_id: accountId,
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                });
                userRolesRepository.findUserRole.mockResolvedValue({
                    _id: '507f1f77bcf86cd799439066',
                    user_id: driverId,
                    account_id: accountId,
                    role: 'driver',
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'driver',
                        account_id: accountId,
                        location_id: null,
                        user_id: driverId,
                        acquired_at: expect.any(Date),
                    },
                    last_transfer_at: expect.any(Date),
                });
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);

                await shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: driverId,
                    confirmation_method: 'signature',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        confirmation_method: 'signature',
                    })
                );
            });

            it('rejects when driver membership is inactive', async () => {
                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: { account_id: accountId },
                });
                userRolesRepository.findUserRole.mockResolvedValue({
                    _id: '507f1f77bcf86cd799439066',
                    user_id: driverId,
                    account_id: accountId,
                    role: 'driver',
                    is_active: false,
                });

                await expect(
                    shipmentsService.pickupFromSender(shipmentId, {
                        to_holder_type: 'driver',
                        to_location_id: null,
                        to_user_id: driverId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: activeAccount,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_pickup_from_sender_driver_not_found');
            });
        });

        describe('confirmation method validation', () => {
            it('rejects when confirmation_method is missing', async () => {
                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: { account_id: accountId },
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: true,
                });

                await expect(
                    shipmentsService.pickupFromSender(shipmentId, {
                        to_holder_type: 'location',
                        to_location_id: locationId,
                        to_user_id: null,
                        confirmation_method: undefined,
                        override_reason: null,
                        account: activeAccount,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_pickup_from_sender_confirmation_method_required');
            });

            it('rejects when confirmation_method is manual_override without override_reason', async () => {
                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: { account_id: accountId },
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: true,
                });

                await expect(
                    shipmentsService.pickupFromSender(shipmentId, {
                        to_holder_type: 'location',
                        to_location_id: locationId,
                        to_user_id: null,
                        confirmation_method: 'manual_override',
                        override_reason: undefined,
                        account: activeAccount,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_pickup_from_sender_override_reason_required');
            });
        });

        describe('transfer log creation', () => {
            it('creates exactly one transfer log on success', async () => {
                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: {
                        holder_type: 'account',
                        account_id: accountId,
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'location',
                        account_id: accountId,
                        location_id: locationId,
                        user_id: null,
                        acquired_at: expect.any(Date),
                    },
                    last_transfer_at: expect.any(Date),
                });
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);

                await shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);
            });
        });

        describe('immutable fields after pickup', () => {
            it('does not modify active_assignment during pickup', async () => {
                const originalAssignment = {
                    driver_user_id: '507f1f77bcf86cd799439088',
                    account_id: accountId,
                    assignment_type: 'delivery',
                    assigned_by: '507f1f77bcf86cd799439022',
                };

                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: { account_id: accountId },
                    active_assignment: originalAssignment,
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'location',
                        account_id: accountId,
                        location_id: locationId,
                        user_id: null,
                        acquired_at: expect.any(Date),
                    },
                    active_assignment: originalAssignment,
                    last_transfer_at: expect.any(Date),
                });
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);

                const result = await shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'location',
                    to_location_id: locationId,
                    to_user_id: null,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.active_assignment).toEqual(originalAssignment);
                // Verify repository was NOT sent active_assignment in the update
                expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                    shipmentId,
                    expect.objectContaining({
                        current_status: 'in_transit',
                        current_holder: expect.any(Object),
                        last_transfer_at: expect.any(Date),
                    })
                );
                // Ensure active_assignment is not included in the update call
                const updateCall = shipmentsRepository.updateShipmentCustodyTransfer.mock.calls[0][1];
                expect(updateCall).not.toHaveProperty('active_assignment');
            });
        });

        describe('holder account mismatch scenarios', () => {
            it('rejects on location account mismatch (current_holder.account_id differs)', async () => {
                const differentAccountId = '507f1f77bcf86cd799439098';

                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'created',
                    current_holder: { account_id: differentAccountId },
                });

                await expect(
                    shipmentsService.pickupFromSender(shipmentId, {
                        to_holder_type: 'location',
                        to_location_id: locationId,
                        to_user_id: null,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: activeAccount,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_holder_account_mismatch');
            });
        });
    });

    describe('network request_pickup fulfillment exception', () => {
        const ownerAccountId = '507f1f77bcf86cd799439001';
        const fulfillmentAccountId = accountId; // active fulfillment-side account
        const driverUserId = driverId;

        const baseRequestPickupShipment = {
            _id: shipmentId,
            fulfillment_type: 'network',
            handover_method: 'request_pickup',
            current_status: 'created',
            owner_account_id: ownerAccountId,
            fulfillment_account_id: fulfillmentAccountId,
            current_holder: {
                holder_type: 'account',
                account_id: ownerAccountId,
                location_id: null,
                user_id: null,
            },
        };

        it('allows the active fulfillment account to pick up customer network request_pickup shipment to a driver', async () => {
            shipmentsRepository.findById.mockResolvedValue(baseRequestPickupShipment);
            userRolesRepository.findUserRole.mockResolvedValue({
                _id: 'role-1',
                user_id: driverUserId,
                account_id: fulfillmentAccountId,
                role: 'driver',
                is_active: true,
            });
            shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: fulfillmentAccountId,
                    location_id: null,
                    user_id: driverUserId,
                    acquired_at: new Date(),
                },
            });
            shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
            shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);

            const result = await shipmentsService.pickupFromSender(shipmentId, {
                to_holder_type: 'driver',
                to_location_id: null,
                to_user_id: driverUserId,
                confirmation_method: 'scan',
                override_reason: null,
                account: { _id: fulfillmentAccountId },
                initiated_by_user_id: initiatedByUserId,
            });

            expect(result.shipment.current_status).toBe('in_transit');
            expect(result.shipment.current_holder.holder_type).toBe('driver');
            expect(result.shipment.current_holder.account_id).toBe(fulfillmentAccountId);
            expect(result.shipment.current_holder.user_id).toBe(driverUserId);

            expect(userRolesRepository.findUserRole).toHaveBeenCalledWith(
                expect.objectContaining({
                    user_id: driverUserId,
                    account_id: fulfillmentAccountId,
                    role: 'driver',
                })
            );
            expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    current_status: 'in_transit',
                    current_holder: expect.objectContaining({
                        holder_type: 'driver',
                        account_id: fulfillmentAccountId,
                        user_id: driverUserId,
                    }),
                })
            );
        });

        it('rejects when the target driver does not belong to the active fulfillment account', async () => {
            shipmentsRepository.findById.mockResolvedValue(baseRequestPickupShipment);
            userRolesRepository.findUserRole.mockResolvedValue(null);

            await expect(
                shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: { _id: fulfillmentAccountId },
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_pickup_from_sender_driver_not_found');
        });

        it('rejects when an unrelated account attempts to use the request_pickup exception', async () => {
            shipmentsRepository.findById.mockResolvedValue(baseRequestPickupShipment);

            await expect(
                shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: { _id: '507f1f77bcf86cd799439999' },
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_holder_account_mismatch');
        });

        it('rejects private shipment when active account is not the holder (no exception applies)', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                ...baseRequestPickupShipment,
                fulfillment_type: 'private',
                fulfillment_account_id: ownerAccountId,
            });

            await expect(
                shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: { _id: fulfillmentAccountId },
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_holder_account_mismatch');
        });

        it('rejects network drop_off shipment because the request_pickup exception only applies to request_pickup', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                ...baseRequestPickupShipment,
                handover_method: 'drop_off',
            });

            await expect(
                shipmentsService.pickupFromSender(shipmentId, {
                    to_holder_type: 'driver',
                    to_location_id: null,
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: { _id: fulfillmentAccountId },
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_holder_account_mismatch');
        });
    });
});
