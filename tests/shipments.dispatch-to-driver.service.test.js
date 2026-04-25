jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentCustodyTransfer: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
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
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');
const shipmentTransferLogsRepository = require('../src/modules/shipments/shipment_transfer_logs.repository');

describe('shipments.service dispatchToDriver Phase 8', () => {
    const shipmentId = '507f1f77bcf86cd799439030';
    const locationId = '507f1f77bcf86cd799439040';
    const holderAccountId = '507f1f77bcf86cd799439099';
    const driverUserId = '507f1f77bcf86cd799439055';
    const initiatedByUserId = '507f1f77bcf86cd799439011';
    const activeAccount = { _id: holderAccountId };

    const locationHolder = {
        holder_type: 'location',
        account_id: holderAccountId,
        location_id: locationId,
        user_id: null,
        acquired_at: new Date('2026-01-01T00:00:00.000Z'),
    };

    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('dispatchToDriver', () => {
        it('rejects when shipment is not found', async () => {
            shipmentsRepository.findById.mockResolvedValue(null);

            await expect(
                shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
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
                shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_lifecycle_field_missing');
        });

        it('rejects when status is not in_transit', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'created',
                current_holder: { holder_type: 'location', account_id: holderAccountId },
            });

            await expect(
                shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_dispatch_to_driver_not_in_in_transit_status');
        });

        it('rejects when live holder is not location', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: holderAccountId,
                    user_id: driverUserId,
                },
            });

            await expect(
                shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_dispatch_to_driver_holder_not_location');
        });

        it('rejects when active account does not match live holder account', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'location',
                    account_id: '507f1f77bcf86cd799439001',
                    location_id: locationId,
                },
            });

            await expect(
                shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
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
                current_holder: locationHolder,
            });

            await expect(
                shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_dispatch_to_driver_confirmation_method_required');
        });

        it('rejects when manual_override but override_reason missing', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: locationHolder,
            });

            await expect(
                shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'manual_override',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_dispatch_to_driver_override_reason_required');
        });

        it('rejects when target driver is not found in controlling account', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: locationHolder,
            });
            userRolesRepository.findUserRole.mockResolvedValue(null);

            await expect(
                shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_dispatch_to_driver_driver_not_found');
        });

        it('rejects when target driver membership is inactive', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: locationHolder,
            });
            userRolesRepository.findUserRole.mockResolvedValue({
                user_id: driverUserId,
                account_id: holderAccountId,
                role: 'driver',
                is_active: false,
            });

            await expect(
                shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_dispatch_to_driver_driver_not_found');
        });

        describe('success cases', () => {
            function buildShipmentInput(overrides = {}) {
                return {
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: locationHolder,
                    active_assignment: null,
                    status_reason_code: null,
                    ...overrides,
                };
            }

            function buildUpdatedShipment(overrides = {}) {
                return {
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'driver',
                        account_id: holderAccountId,
                        location_id: null,
                        user_id: driverUserId,
                        acquired_at: expect.any(Date),
                    },
                    last_transfer_at: expect.any(Date),
                    active_assignment: null,
                    status_reason_code: null,
                    ...overrides,
                };
            }

            function setupMocks({ shipmentInput, updatedShipment, packages = [], sequenceNo = 1, driverActive = true }) {
                shipmentsRepository.findById.mockResolvedValue(shipmentInput);
                userRolesRepository.findUserRole.mockResolvedValue({
                    user_id: driverUserId,
                    account_id: holderAccountId,
                    role: 'driver',
                    is_active: driverActive,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue(updatedShipment);
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue(packages);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(sequenceNo);
            }

            it('keeps current_status = in_transit after dispatch', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_status).toBe('in_transit');
            });

            it('fully replaces current_holder with driver holder', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_holder.holder_type).toBe('driver');
                expect(result.shipment.current_holder.account_id).toBe(holderAccountId);
                expect(result.shipment.current_holder.user_id).toBe(driverUserId);
                expect(result.shipment.current_holder.location_id).toBeNull();

                expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                    shipmentId,
                    expect.objectContaining({
                        current_status: 'in_transit',
                        current_holder: expect.objectContaining({
                            holder_type: 'driver',
                            account_id: holderAccountId,
                            location_id: null,
                            user_id: driverUserId,
                        }),
                        last_transfer_at: expect.any(Date),
                    })
                );
            });

            it('updates last_transfer_at', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.last_transfer_at).toEqual(expect.any(Date));
            });

            it('does NOT touch active_assignment when null (driver-pull)', async () => {
                const shipmentInput = buildShipmentInput({ active_assignment: null });
                const updatedShipment = buildUpdatedShipment({ active_assignment: null });
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.active_assignment).toBeNull();

                const updateCall = shipmentsRepository.updateShipmentCustodyTransfer.mock.calls[0][1];
                expect(updateCall).not.toHaveProperty('active_assignment');
            });

            it('does NOT touch active_assignment when assigned to a DIFFERENT driver (driver-pull)', async () => {
                const otherDriverAssignment = {
                    _id: '507f1f77bcf86cd799439100',
                    driver_user_id: '507f1f77bcf86cd799439066',
                    assignment_type: 'linehaul',
                };
                const shipmentInput = buildShipmentInput({ active_assignment: otherDriverAssignment });
                const updatedShipment = buildUpdatedShipment({ active_assignment: otherDriverAssignment });
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.active_assignment).toEqual(otherDriverAssignment);

                const updateCall = shipmentsRepository.updateShipmentCustodyTransfer.mock.calls[0][1];
                expect(updateCall).not.toHaveProperty('active_assignment');
            });

            it('writes exactly one transfer log with correct fields', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment, sequenceNo: 4 });

                await shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'otp',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);

                const logCall = shipmentTransferLogsRepository.createTransferLog.mock.calls[0][0];
                expect(logCall).toMatchObject({
                    shipment_id: shipmentId,
                    sequence_no: 4,
                    action: 'dispatch_to_driver',
                    from_holder: locationHolder,
                    to_holder: expect.objectContaining({
                        holder_type: 'driver',
                        account_id: holderAccountId,
                        location_id: null,
                        user_id: driverUserId,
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

            it('writes transfer log with override_reason when manual_override', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                const overrideReason = 'system_reconciliation';

                await shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'manual_override',
                    override_reason: overrideReason,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        confirmation_method: 'manual_override',
                        override_reason: overrideReason,
                    })
                );
            });

            it('looks up driver in the controlling account', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                await shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(userRolesRepository.findUserRole).toHaveBeenCalledWith({
                    user_id: driverUserId,
                    account_id: holderAccountId,
                    role: 'driver',
                });
            });

            it('returns packages from the updated shipment', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                const packages = [
                    { package_tracking_id: 'PKG001', package_index: 1 },
                    { package_tracking_id: 'PKG002', package_index: 2 },
                ];
                setupMocks({ shipmentInput, updatedShipment, packages });

                const result = await shipmentsService.dispatchToDriver(shipmentId, {
                    to_user_id: driverUserId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.packages).toHaveLength(2);
                expect(result.packages[0].package_tracking_id).toBe('PKG001');
            });
        });
    });
});
