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

jest.mock('../src/modules/shipments/shipment_transfer_logs.repository', () => ({
    createTransferLog: jest.fn(),
    getNextSequenceNo: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const locationsService = require('../src/modules/locations/locations.service');
const shipmentTransferLogsRepository = require('../src/modules/shipments/shipment_transfer_logs.repository');

describe('shipments.service receiveAtLocation Phase 6', () => {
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

    describe('receiveAtLocation', () => {
        it('rejects when shipment is not found', async () => {
            shipmentsRepository.findById.mockResolvedValue(null);

            await expect(
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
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
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_lifecycle_field_missing');
        });

        it('rejects when shipment status is not in_transit', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'created',
                current_holder: {
                    holder_type: 'account',
                    account_id: accountId,
                },
            });

            await expect(
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_receive_at_location_not_in_transit');
        });

        it('rejects when current holder is not a driver', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'location',
                    account_id: accountId,
                    location_id: locationId,
                },
            });

            await expect(
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_receive_at_location_holder_not_driver');
        });

        it('rejects when the controlling account does not match the active account', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: '507f1f77bcf86cd799439001',
                    user_id: driverId,
                },
            });

            await expect(
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_holder_account_mismatch');
        });

        it('rejects when confirmation_method is missing', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: accountId,
                    user_id: driverId,
                },
            });

            await expect(
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_receive_at_location_confirmation_method_required');
        });

        it('rejects when confirmation_method is manual_override but override_reason is missing', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: accountId,
                    user_id: driverId,
                },
            });

            await expect(
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'manual_override',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_receive_at_location_override_reason_required');
        });

        it('rejects when location is not found', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: accountId,
                    user_id: driverId,
                },
            });
            locationsService.getLocationById.mockResolvedValue(null);

            await expect(
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_receive_at_location_location_not_found');
        });

        it('rejects when location is inactive', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: accountId,
                    user_id: driverId,
                },
            });
            locationsService.getLocationById.mockResolvedValue({
                _id: locationId,
                account_id: accountId,
                is_active: false,
            });

            await expect(
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_receive_at_location_location_inactive');
        });

        it('rejects when location account does not match', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: accountId,
                    user_id: driverId,
                },
            });
            locationsService.getLocationById.mockResolvedValue({
                _id: locationId,
                account_id: '507f1f77bcf86cd799439002',
                is_active: true,
            });

            await expect(
                shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_receive_at_location_location_account_mismatch');
        });

        describe('success cases', () => {
            it('successfully receives shipment at location with scan confirmation', async () => {
                const driverHolder = {
                    holder_type: 'driver',
                    account_id: accountId,
                    location_id: null,
                    user_id: driverId,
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
                    active_assignment: null,
                };

                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: driverHolder,
                    active_assignment: null,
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

                const result = await shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment._id).toBe(shipmentId);
                expect(result.shipment.current_status).toBe('in_transit');
                expect(result.shipment.current_holder.holder_type).toBe('location');
                expect(result.shipment.current_holder.location_id).toBe(locationId);
                expect(result.shipment.active_assignment).toBeNull();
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

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);
                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        shipment_id: shipmentId,
                        action: 'receive_at_location',
                        from_holder: driverHolder,
                        to_holder: expect.objectContaining({
                            holder_type: 'location',
                            account_id: accountId,
                            location_id: locationId,
                        }),
                        status_before: 'in_transit',
                        status_after: 'in_transit',
                        initiated_by_user_id: initiatedByUserId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        sequence_no: 1,
                    })
                );
            });

            it('successfully receives shipment at location with manual_override confirmation', async () => {
                const driverHolder = {
                    holder_type: 'driver',
                    account_id: accountId,
                    location_id: null,
                    user_id: driverId,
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
                    active_assignment: null,
                };

                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: driverHolder,
                    active_assignment: null,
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
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(2);

                const overrideReason = 'driver_unable_to_proceed';

                const result = await shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'manual_override',
                    override_reason: overrideReason,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_holder.holder_type).toBe('location');
                expect(result.packages).toHaveLength(1);

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);
                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        confirmation_method: 'manual_override',
                        override_reason: overrideReason,
                        sequence_no: 2,
                    })
                );
            });

            it('preserves non-null active_assignment and status_reason_code when receiving at location', async () => {
                const nonNullAssignment = {
                    _id: '507f1f77bcf86cd799439100',
                    driver_user_id: driverId,
                    assignment_type: 'direct',
                };

                const driverHolder = {
                    holder_type: 'driver',
                    account_id: accountId,
                    location_id: null,
                    user_id: driverId,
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
                    active_assignment: nonNullAssignment,
                    status_reason_code: 'in_delivery',
                };

                shipmentsRepository.findById.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: driverHolder,
                    active_assignment: nonNullAssignment,
                    status_reason_code: 'in_delivery',
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue(updatedShipment);
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(3);

                const result = await shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.active_assignment).toEqual(nonNullAssignment);
                expect(result.shipment.status_reason_code).toBe('in_delivery');
                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);
            });

            it('creates transfer log with correct fields', async () => {
                const driverHolder = {
                    holder_type: 'driver',
                    account_id: accountId,
                    location_id: null,
                    user_id: driverId,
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
                    current_status: 'in_transit',
                    current_holder: driverHolder,
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue(updatedShipment);
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(5);

                await shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'otp',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                const logCall = shipmentTransferLogsRepository.createTransferLog.mock.calls[0][0];

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);
                expect(logCall).toMatchObject({
                    shipment_id: shipmentId,
                    sequence_no: 5,
                    action: 'receive_at_location',
                    from_holder: driverHolder,
                    to_holder: expect.objectContaining({
                        holder_type: 'location',
                        account_id: accountId,
                        location_id: locationId,
                        user_id: null,
                    }),
                    status_before: 'in_transit',
                    status_after: 'in_transit',
                    initiated_by_user_id: initiatedByUserId,
                    confirmation_method: 'otp',
                    override_reason: null,
                    occurred_at: expect.any(Date),
                    confirmed_at: expect.any(Date),
                });
            });

            it('handles multiple packages in transfer log', async () => {
                const driverHolder = {
                    holder_type: 'driver',
                    account_id: accountId,
                    location_id: null,
                    user_id: driverId,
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
                    current_status: 'in_transit',
                    current_holder: driverHolder,
                });
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: accountId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue(updatedShipment);
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([
                    { package_tracking_id: 'PKG001', package_index: 1 },
                    { package_tracking_id: 'PKG002', package_index: 2 },
                    { package_tracking_id: 'PKG003', package_index: 3 },
                ]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);

                const result = await shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.packages).toHaveLength(3);
                expect(result.packages[0].package_tracking_id).toBe('PKG001');
                expect(result.packages[1].package_tracking_id).toBe('PKG002');
                expect(result.packages[2].package_tracking_id).toBe('PKG003');
                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);
            });
        });

        describe('network request_pickup claim exception', () => {
            const ACTIVE_ID = '507f1f77bcf86cd799439aaa';
            const OTHER_ACCOUNT_ID = '507f1f77bcf86cd799439bbb';
            const OPERATOR_ACCOUNT = { _id: ACTIVE_ID, account_type: 'operator' };
            const LOGISTICS_ACCOUNT = { _id: ACTIVE_ID, account_type: 'logistics' };
            const CUSTOMER_ACCOUNT = { _id: ACTIVE_ID, account_type: 'customer' };

            function buildClaimableShipment(overrides = {}) {
                return {
                    _id: shipmentId,
                    fulfillment_type: 'network',
                    handover_method: 'request_pickup',
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'driver',
                        account_id: OTHER_ACCOUNT_ID,
                        location_id: null,
                        user_id: driverId,
                        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
                    },
                    owner_account_id: OTHER_ACCOUNT_ID,
                    fulfillment_account_id: '507f1f77bcf86cd799439ccc',
                    operator_account_id: '507f1f77bcf86cd799439ddd',
                    active_assignment: null,
                    ...overrides,
                };
            }

            function mockClaimSuccess(activeAccountId) {
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: activeAccountId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockImplementation(
                    async (_id, update) => ({ _id: shipmentId, active_assignment: null, ...update })
                );
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([
                    { package_tracking_id: 'PKG001', package_index: 1 },
                ]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);
            }

            it('allows logistics account to receive a network request_pickup shipment not previously linked', async () => {
                shipmentsRepository.findById.mockResolvedValue(buildClaimableShipment());
                mockClaimSuccess(ACTIVE_ID);

                const result = await shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: LOGISTICS_ACCOUNT,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_status).toBe('in_transit');
                expect(result.shipment.current_holder).toEqual(
                    expect.objectContaining({
                        holder_type: 'location',
                        account_id: ACTIVE_ID,
                        location_id: locationId,
                        user_id: null,
                    })
                );
            });

            it('allows operator account to receive a network request_pickup shipment not previously linked', async () => {
                shipmentsRepository.findById.mockResolvedValue(buildClaimableShipment());
                mockClaimSuccess(ACTIVE_ID);

                const result = await shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: OPERATOR_ACCOUNT,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_holder.account_id).toBe(ACTIVE_ID);
            });

            it('updates current_holder with active receiving account, requested location, and null user_id', async () => {
                shipmentsRepository.findById.mockResolvedValue(buildClaimableShipment());
                mockClaimSuccess(ACTIVE_ID);

                await shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: LOGISTICS_ACCOUNT,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                    shipmentId,
                    expect.objectContaining({
                        current_status: 'in_transit',
                        current_holder: expect.objectContaining({
                            holder_type: 'location',
                            account_id: ACTIVE_ID,
                            location_id: locationId,
                            user_id: null,
                        }),
                        last_transfer_at: expect.any(Date),
                    })
                );
            });

            it('writes exactly one receive_at_location transfer log with from=driver, to=new location, and timestamps', async () => {
                const claimable = buildClaimableShipment();
                shipmentsRepository.findById.mockResolvedValue(claimable);
                mockClaimSuccess(ACTIVE_ID);

                await shipmentsService.receiveAtLocation(shipmentId, {
                    to_location_id: locationId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: LOGISTICS_ACCOUNT,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);
                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        shipment_id: shipmentId,
                        action: 'receive_at_location',
                        from_holder: claimable.current_holder,
                        to_holder: expect.objectContaining({
                            holder_type: 'location',
                            account_id: ACTIVE_ID,
                            location_id: locationId,
                        }),
                        status_before: 'in_transit',
                        status_after: 'in_transit',
                        initiated_by_user_id: initiatedByUserId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        occurred_at: expect.any(Date),
                        confirmed_at: expect.any(Date),
                    })
                );
            });

            it.each(['created', 'delivered', 'returned', 'cancelled'])(
                'still blocks claim when current_status is %s',
                async (status) => {
                    shipmentsRepository.findById.mockResolvedValue(
                        buildClaimableShipment({ current_status: status })
                    );

                    await expect(
                        shipmentsService.receiveAtLocation(shipmentId, {
                            to_location_id: locationId,
                            confirmation_method: 'scan',
                            override_reason: null,
                            account: LOGISTICS_ACCOUNT,
                            initiated_by_user_id: initiatedByUserId,
                        })
                    ).rejects.toThrow('shipment_receive_at_location_not_in_transit');
                }
            );

            it('still blocks claim when current_holder is not driver', async () => {
                shipmentsRepository.findById.mockResolvedValue(
                    buildClaimableShipment({
                        current_holder: {
                            holder_type: 'account',
                            account_id: OTHER_ACCOUNT_ID,
                            location_id: null,
                            user_id: null,
                        },
                    })
                );

                await expect(
                    shipmentsService.receiveAtLocation(shipmentId, {
                        to_location_id: locationId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: LOGISTICS_ACCOUNT,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_receive_at_location_holder_not_driver');
            });

            it('does not allow customer account to use the claim exception', async () => {
                shipmentsRepository.findById.mockResolvedValue(buildClaimableShipment());

                await expect(
                    shipmentsService.receiveAtLocation(shipmentId, {
                        to_location_id: locationId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: CUSTOMER_ACCOUNT,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_holder_account_mismatch');
            });

            it('does not allow claim exception on non-network shipments', async () => {
                shipmentsRepository.findById.mockResolvedValue(
                    buildClaimableShipment({ fulfillment_type: 'private' })
                );

                await expect(
                    shipmentsService.receiveAtLocation(shipmentId, {
                        to_location_id: locationId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: LOGISTICS_ACCOUNT,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_holder_account_mismatch');
            });

            it('does not allow claim exception on network drop_off shipments', async () => {
                shipmentsRepository.findById.mockResolvedValue(
                    buildClaimableShipment({ handover_method: 'drop_off' })
                );

                await expect(
                    shipmentsService.receiveAtLocation(shipmentId, {
                        to_location_id: locationId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: LOGISTICS_ACCOUNT,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_holder_account_mismatch');
            });

            it('still requires the location to belong to the active receiving account', async () => {
                shipmentsRepository.findById.mockResolvedValue(buildClaimableShipment());
                locationsService.getLocationById.mockResolvedValue({
                    _id: locationId,
                    account_id: '507f1f77bcf86cd799439eee',
                    is_active: true,
                });

                await expect(
                    shipmentsService.receiveAtLocation(shipmentId, {
                        to_location_id: locationId,
                        confirmation_method: 'scan',
                        override_reason: null,
                        account: LOGISTICS_ACCOUNT,
                        initiated_by_user_id: initiatedByUserId,
                    })
                ).rejects.toThrow('shipment_receive_at_location_location_account_mismatch');
            });
        });
    });
});
