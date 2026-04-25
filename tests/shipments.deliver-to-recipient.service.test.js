jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentCustodyTransfer: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));

jest.mock('../src/modules/shipments/shipment_transfer_logs.repository', () => ({
    createTransferLog: jest.fn(),
    getNextSequenceNo: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const shipmentTransferLogsRepository = require('../src/modules/shipments/shipment_transfer_logs.repository');

describe('shipments.service deliverToRecipient Phase 9', () => {
    const shipmentId = '507f1f77bcf86cd799439030';
    const holderAccountId = '507f1f77bcf86cd799439099';
    const driverUserId = '507f1f77bcf86cd799439055';
    const initiatedByUserId = '507f1f77bcf86cd799439011';
    const activeAccount = { _id: holderAccountId };

    const driverHolder = {
        holder_type: 'driver',
        account_id: holderAccountId,
        location_id: null,
        user_id: driverUserId,
        acquired_at: new Date('2026-01-01T01:00:00.000Z'),
    };

    function buildShipmentInput(overrides = {}) {
        return {
            _id: shipmentId,
            current_status: 'in_transit',
            current_holder: driverHolder,
            delivery_type: 'to_address',
            active_assignment: null,
            status_reason_code: null,
            ...overrides,
        };
    }

    function buildUpdatedShipment(overrides = {}) {
        return {
            _id: shipmentId,
            current_status: 'delivered',
            current_holder: {
                holder_type: 'recipient',
                account_id: null,
                location_id: null,
                user_id: null,
                acquired_at: expect.any(Date),
            },
            last_transfer_at: expect.any(Date),
            active_assignment: null,
            status_reason_code: null,
            ...overrides,
        };
    }

    function setupMocks({ shipmentInput, updatedShipment, packages = [], sequenceNo = 1 }) {
        shipmentsRepository.findById.mockResolvedValue(shipmentInput);
        shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue(updatedShipment);
        shipmentPackagesRepository.findByShipmentId.mockResolvedValue(packages);
        shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(sequenceNo);
    }

    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('deliverToRecipient', () => {
        it('rejects when shipment is not found', async () => {
            shipmentsRepository.findById.mockResolvedValue(null);

            await expect(
                shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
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
                shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_lifecycle_field_missing');
        });

        it('rejects when delivery_type is not to_address', async () => {
            shipmentsRepository.findById.mockResolvedValue(buildShipmentInput({ delivery_type: 'pickup_location' }));

            await expect(
                shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_deliver_to_recipient_delivery_type_not_to_address');
        });

        it('rejects when status is not in_transit', async () => {
            shipmentsRepository.findById.mockResolvedValue(buildShipmentInput({ current_status: 'created' }));

            await expect(
                shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_deliver_to_recipient_not_in_in_transit_status');
        });

        it('rejects when live holder is not driver', async () => {
            shipmentsRepository.findById.mockResolvedValue(
                buildShipmentInput({
                    current_holder: {
                        holder_type: 'location',
                        account_id: holderAccountId,
                        location_id: '507f1f77bcf86cd799439040',
                    },
                })
            );

            await expect(
                shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_deliver_to_recipient_holder_not_driver');
        });

        it('rejects when active account does not match holder account', async () => {
            shipmentsRepository.findById.mockResolvedValue(
                buildShipmentInput({
                    current_holder: { ...driverHolder, account_id: '507f1f77bcf86cd799439001' },
                })
            );

            await expect(
                shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_holder_account_mismatch');
        });

        it('rejects manual_override without override_reason', async () => {
            shipmentsRepository.findById.mockResolvedValue(buildShipmentInput());

            await expect(
                shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'manual_override',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_deliver_to_recipient_override_reason_required');
        });

        describe('success cases', () => {
            it('delivers when confirmation_method is omitted (low friction)', async () => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment() });

                const result = await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: undefined,
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_status).toBe('delivered');
                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({ confirmation_method: 'scan' })
                );
            });

            it('defaults omitted confirmation_method to scan in transfer log', async () => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment() });

                await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: undefined,
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                const logCall = shipmentTransferLogsRepository.createTransferLog.mock.calls[0][0];
                expect(logCall.confirmation_method).toBe('scan');
            });

            it.each(['scan', 'otp', 'signature'])('delivers with explicit confirmation_method=%s', async (method) => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment() });

                await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: method,
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({ confirmation_method: method })
                );
            });

            it('delivers with manual_override when override_reason is provided', async () => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment() });

                await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'manual_override',
                    proof_ref: null,
                    override_reason: 'system_reconciliation',
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        confirmation_method: 'manual_override',
                        override_reason: 'system_reconciliation',
                    })
                );
            });

            it('stores optional proof_ref in transfer log when provided', async () => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment() });

                await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: 'photo://abc123',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({ proof_ref: 'photo://abc123' })
                );
            });

            it('writes null proof_ref when not provided', async () => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment() });

                await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: undefined,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({ proof_ref: null })
                );
            });

            it('sets current_status = delivered', async () => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment() });

                const result = await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_status).toBe('delivered');
                expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                    shipmentId,
                    expect.objectContaining({ current_status: 'delivered' })
                );
            });

            it('sets current_holder.holder_type = recipient and clears location_id/user_id/account_id', async () => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment() });

                await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                    shipmentId,
                    expect.objectContaining({
                        current_holder: expect.objectContaining({
                            holder_type: 'recipient',
                            account_id: null,
                            location_id: null,
                            user_id: null,
                        }),
                    })
                );
            });

            it('writes exactly one transfer log with action = deliver_to_recipient', async () => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment(), sequenceNo: 5 });

                await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);
                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        shipment_id: shipmentId,
                        sequence_no: 5,
                        action: 'deliver_to_recipient',
                        from_holder: driverHolder,
                        to_holder: expect.objectContaining({ holder_type: 'recipient' }),
                        status_before: 'in_transit',
                        status_after: 'delivered',
                        initiated_by_user_id: initiatedByUserId,
                        occurred_at: expect.any(Date),
                        confirmed_at: expect.any(Date),
                    })
                );
            });

            it('updates last_transfer_at', async () => {
                setupMocks({ shipmentInput: buildShipmentInput(), updatedShipment: buildUpdatedShipment() });

                await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                    shipmentId,
                    expect.objectContaining({ last_transfer_at: expect.any(Date) })
                );
            });

            it('does NOT touch active_assignment', async () => {
                const activeAssignment = {
                    _id: '507f1f77bcf86cd799439100',
                    driver_user_id: driverUserId,
                    assignment_type: 'delivery',
                };
                setupMocks({
                    shipmentInput: buildShipmentInput({ active_assignment: activeAssignment }),
                    updatedShipment: buildUpdatedShipment({ active_assignment: activeAssignment }),
                });

                const result = await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.active_assignment).toEqual(activeAssignment);
                const updateCall = shipmentsRepository.updateShipmentCustodyTransfer.mock.calls[0][1];
                expect(updateCall).not.toHaveProperty('active_assignment');
            });

            it('returns packages from the updated shipment', async () => {
                setupMocks({
                    shipmentInput: buildShipmentInput(),
                    updatedShipment: buildUpdatedShipment(),
                    packages: [{ package_tracking_id: 'PKG001', package_index: 1 }],
                });

                const result = await shipmentsService.deliverToRecipient(shipmentId, {
                    confirmation_method: 'scan',
                    proof_ref: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.packages).toHaveLength(1);
                expect(result.packages[0].package_tracking_id).toBe('PKG001');
            });
        });
    });
});
