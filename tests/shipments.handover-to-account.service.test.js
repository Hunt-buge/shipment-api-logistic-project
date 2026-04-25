jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentCustodyTransfer: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));

jest.mock('../src/modules/accounts/accounts.service', () => ({
    getAccountById: jest.fn(),
}));

jest.mock('../src/modules/shipments/shipment_transfer_logs.repository', () => ({
    createTransferLog: jest.fn(),
    getNextSequenceNo: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const accountsService = require('../src/modules/accounts/accounts.service');
const shipmentTransferLogsRepository = require('../src/modules/shipments/shipment_transfer_logs.repository');

describe('shipments.service handoverToAccount Phase 7', () => {
    const shipmentId = '507f1f77bcf86cd799439030';
    const locationId = '507f1f77bcf86cd799439040';
    const holderAccountId = '507f1f77bcf86cd799439099';
    const receiverAccountId = '507f1f77bcf86cd799439088';
    const ownerAccountId = '507f1f77bcf86cd799439077';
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

    describe('handoverToAccount', () => {
        it('rejects when shipment is not found', async () => {
            shipmentsRepository.findById.mockResolvedValue(null);

            await expect(
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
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
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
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
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_handover_to_account_not_in_transit');
        });

        it('rejects when live holder is not location', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: holderAccountId,
                    user_id: '507f1f77bcf86cd799439055',
                },
            });

            await expect(
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_handover_to_account_holder_not_location');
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
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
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
                current_holder: { holder_type: 'location', account_id: holderAccountId, location_id: locationId },
            });

            await expect(
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: null,
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_handover_to_account_confirmation_method_required');
        });

        it('rejects when confirmation_method is manual_override but override_reason is missing', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { holder_type: 'location', account_id: holderAccountId, location_id: locationId },
            });

            await expect(
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'manual_override',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_handover_to_account_override_reason_required');
        });

        it('rejects when receiving account is not found', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { holder_type: 'location', account_id: holderAccountId, location_id: locationId },
            });
            accountsService.getAccountById.mockResolvedValue(null);

            await expect(
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_handover_to_account_receiver_not_found');
        });

        it('rejects when receiving account is inactive', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { holder_type: 'location', account_id: holderAccountId, location_id: locationId },
            });
            accountsService.getAccountById.mockResolvedValue({
                _id: receiverAccountId,
                is_active: false,
            });

            await expect(
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_handover_to_account_receiver_inactive');
        });

        it('rejects when receiving account equals live holder account', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { holder_type: 'location', account_id: holderAccountId, location_id: locationId },
                owner_account_id: ownerAccountId,
                operator_account_id: null,
                fulfillment_account_id: holderAccountId,
            });
            accountsService.getAccountById.mockResolvedValue({
                _id: holderAccountId,
                is_active: true,
            });

            await expect(
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: holderAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_handover_to_account_receiver_same_as_holder');
        });

        it('rejects when receiving account is not shipment-linked', async () => {
            const unlinkedAccountId = '507f1f77bcf86cd799439066';

            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { holder_type: 'location', account_id: holderAccountId, location_id: locationId },
                owner_account_id: ownerAccountId,
                operator_account_id: null,
                fulfillment_account_id: holderAccountId,
            });
            accountsService.getAccountById.mockResolvedValue({
                _id: unlinkedAccountId,
                is_active: true,
            });

            await expect(
                shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: unlinkedAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                })
            ).rejects.toThrow('shipment_handover_to_account_receiver_not_linked');
        });

        describe('success cases', () => {
            function buildShipmentInput(overrides = {}) {
                return {
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: locationHolder,
                    owner_account_id: receiverAccountId,
                    operator_account_id: null,
                    fulfillment_account_id: holderAccountId,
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
                        holder_type: 'account',
                        account_id: receiverAccountId,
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
                accountsService.getAccountById.mockResolvedValue({
                    _id: receiverAccountId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue(updatedShipment);
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue(packages);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(sequenceNo);
            }

            it('keeps current_status = in_transit after handover', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_status).toBe('in_transit');
            });

            it('fully replaces current_holder with account holder', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_holder.holder_type).toBe('account');
                expect(result.shipment.current_holder.account_id).toBe(receiverAccountId);
                expect(result.shipment.current_holder.location_id).toBeNull();
                expect(result.shipment.current_holder.user_id).toBeNull();

                expect(shipmentsRepository.updateShipmentCustodyTransfer).toHaveBeenCalledWith(
                    shipmentId,
                    expect.objectContaining({
                        current_status: 'in_transit',
                        current_holder: expect.objectContaining({
                            holder_type: 'account',
                            account_id: receiverAccountId,
                            location_id: null,
                            user_id: null,
                        }),
                        last_transfer_at: expect.any(Date),
                    })
                );
            });

            it('updates last_transfer_at', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.last_transfer_at).toEqual(expect.any(Date));
            });

            it('leaves active_assignment unchanged when null', async () => {
                const shipmentInput = buildShipmentInput({ active_assignment: null });
                const updatedShipment = buildUpdatedShipment({ active_assignment: null });
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.active_assignment).toBeNull();
            });

            it('leaves active_assignment unchanged when non-null', async () => {
                const nonNullAssignment = {
                    _id: '507f1f77bcf86cd799439100',
                    driver_user_id: '507f1f77bcf86cd799439055',
                    assignment_type: 'linehaul',
                };
                const shipmentInput = buildShipmentInput({ active_assignment: nonNullAssignment });
                const updatedShipment = buildUpdatedShipment({ active_assignment: nonNullAssignment });
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.active_assignment).toEqual(nonNullAssignment);
            });

            it('leaves status_reason_code unchanged', async () => {
                const shipmentInput = buildShipmentInput({ status_reason_code: 'in_delivery' });
                const updatedShipment = buildUpdatedShipment({ status_reason_code: 'in_delivery' });
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.status_reason_code).toBe('in_delivery');
            });

            it('writes exactly one transfer log with correct fields', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment, sequenceNo: 3 });

                await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'otp',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);

                const logCall = shipmentTransferLogsRepository.createTransferLog.mock.calls[0][0];
                expect(logCall).toMatchObject({
                    shipment_id: shipmentId,
                    sequence_no: 3,
                    action: 'handover_to_account',
                    from_holder: locationHolder,
                    to_holder: expect.objectContaining({
                        holder_type: 'account',
                        account_id: receiverAccountId,
                        location_id: null,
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

            it('writes transfer log with override_reason when manual_override', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment, sequenceNo: 1 });

                const overrideReason = 'system_reconciliation';

                await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'manual_override',
                    override_reason: overrideReason,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledTimes(1);
                expect(shipmentTransferLogsRepository.createTransferLog).toHaveBeenCalledWith(
                    expect.objectContaining({
                        confirmation_method: 'manual_override',
                        override_reason: overrideReason,
                    })
                );
            });

            it('accepts receiver matching owner_account_id', async () => {
                const shipmentInput = buildShipmentInput({
                    owner_account_id: receiverAccountId,
                    fulfillment_account_id: holderAccountId,
                });
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_holder.holder_type).toBe('account');
                expect(result.shipment.current_holder.account_id).toBe(receiverAccountId);
            });

            it('accepts receiver matching operator_account_id', async () => {
                const shipmentInput = buildShipmentInput({
                    owner_account_id: ownerAccountId,
                    operator_account_id: receiverAccountId,
                    fulfillment_account_id: holderAccountId,
                });
                const updatedShipment = buildUpdatedShipment();
                setupMocks({ shipmentInput, updatedShipment });

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_holder.holder_type).toBe('account');
            });

            it('accepts receiver matching fulfillment_account_id', async () => {
                const fulfillmentReceiverId = '507f1f77bcf86cd799439044';
                const shipmentInput = buildShipmentInput({
                    owner_account_id: ownerAccountId,
                    operator_account_id: null,
                    fulfillment_account_id: fulfillmentReceiverId,
                });
                const updatedShipment = {
                    ...buildUpdatedShipment(),
                    current_holder: expect.objectContaining({
                        holder_type: 'account',
                        account_id: fulfillmentReceiverId,
                    }),
                };

                shipmentsRepository.findById.mockResolvedValue(shipmentInput);
                accountsService.getAccountById.mockResolvedValue({
                    _id: fulfillmentReceiverId,
                    is_active: true,
                });
                shipmentsRepository.updateShipmentCustodyTransfer.mockResolvedValue({
                    _id: shipmentId,
                    current_status: 'in_transit',
                    current_holder: {
                        holder_type: 'account',
                        account_id: fulfillmentReceiverId,
                        location_id: null,
                        user_id: null,
                        acquired_at: new Date(),
                    },
                    last_transfer_at: new Date(),
                    active_assignment: null,
                });
                shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);
                shipmentTransferLogsRepository.getNextSequenceNo.mockResolvedValue(1);

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: fulfillmentReceiverId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: { _id: holderAccountId },
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.shipment.current_holder.holder_type).toBe('account');
                expect(result.shipment.current_holder.account_id).toBe(fulfillmentReceiverId);
            });

            it('returns packages from the updated shipment', async () => {
                const shipmentInput = buildShipmentInput();
                const updatedShipment = buildUpdatedShipment();
                const packages = [
                    { package_tracking_id: 'PKG001', package_index: 1 },
                    { package_tracking_id: 'PKG002', package_index: 2 },
                ];
                setupMocks({ shipmentInput, updatedShipment, packages });

                const result = await shipmentsService.handoverToAccount(shipmentId, {
                    to_account_id: receiverAccountId,
                    confirmation_method: 'scan',
                    override_reason: null,
                    account: activeAccount,
                    initiated_by_user_id: initiatedByUserId,
                });

                expect(result.packages).toHaveLength(2);
                expect(result.packages[0].package_tracking_id).toBe('PKG001');
                expect(result.packages[1].package_tracking_id).toBe('PKG002');
            });
        });
    });
});
