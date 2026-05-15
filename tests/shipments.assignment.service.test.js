jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentAssignment: jest.fn(),
}));

jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));

jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
}));

jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn().mockResolvedValue([]),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentPackagesRepository = require('../src/modules/shipment_packages/shipment_packages.repository');
const userRolesRepository = require('../src/modules/user_roles/user_roles.repository');
const shipmentEventsRepository = require('../src/modules/shipments/events/shipments.events.repository');

describe('shipments.service assignment Phase 4', () => {
    const shipmentId = '507f1f77bcf86cd799439030';
    const driverId = '507f1f77bcf86cd799439055';
    const accountId = '507f1f77bcf86cd799439099';
    const assignedById = '507f1f77bcf86cd799439011';
    const activeAccount = { _id: accountId };

    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('assignShipment', () => {
        it('rejects when shipment is not found', async () => {
            shipmentsRepository.findById.mockResolvedValue(null);

            await expect(
                shipmentsService.assignShipment(shipmentId, {
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                    assigned_by: assignedById,
                    account: activeAccount,
                })
            ).rejects.toThrow('shipment_not_found');
        });

        it('rejects when lifecycle fields are missing', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: null,
                current_holder: { account_id: accountId },
            });

            await expect(
                shipmentsService.assignShipment(shipmentId, {
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                    assigned_by: assignedById,
                    account: activeAccount,
                })
            ).rejects.toThrow('shipment_lifecycle_field_missing');
        });

        it('rejects terminal shipments', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'delivered',
                current_holder: { account_id: accountId },
            });

            await expect(
                shipmentsService.assignShipment(shipmentId, {
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                    assigned_by: assignedById,
                    account: activeAccount,
                })
            ).rejects.toThrow('shipment_terminal_not_assignable');
        });

        it('rejects when the controlling account does not match the active account', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { account_id: '507f1f77bcf86cd799439001' },
            });

            await expect(
                shipmentsService.assignShipment(shipmentId, {
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                    assigned_by: assignedById,
                    account: activeAccount,
                })
            ).rejects.toThrow('shipment_holder_account_mismatch');
        });

        it('rejects when the driver is not valid for the controlling account', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { account_id: accountId },
            });
            userRolesRepository.findUserRole.mockResolvedValue(null);

            await expect(
                shipmentsService.assignShipment(shipmentId, {
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                    assigned_by: assignedById,
                    account: activeAccount,
                })
            ).rejects.toThrow('shipment_assignment_driver_invalid');

            expect(userRolesRepository.findUserRole).toHaveBeenCalledWith({
                user_id: driverId,
                account_id: accountId,
                role: 'driver',
            });
        });

        it('allows assignment with active driver', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { account_id: accountId, holder_type: 'location' },
            });
            userRolesRepository.findUserRole.mockResolvedValue({
                _id: '507f1f77bcf86cd799439066',
                user_id: driverId,
                account_id: accountId,
                role: 'driver',
                is_active: true,
            });
            shipmentsRepository.updateShipmentAssignment.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                active_assignment: {
                    driver_user_id: driverId,
                    account_id: accountId,
                    assignment_type: 'delivery',
                    assigned_by: assignedById,
                },
            });
            shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);

            const result = await shipmentsService.assignShipment(shipmentId, {
                driver_user_id: driverId,
                assignment_type: 'delivery',
                assigned_by: assignedById,
                account: activeAccount,
            });

            expect(result.shipment._id).toBe(shipmentId);
            expect(result.shipment.active_assignment.driver_user_id).toBe(driverId);
        });

        it('rejects reassignment when the current holder is a different driver', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'driver',
                    account_id: accountId,
                    user_id: '507f1f77bcf86cd799439088',
                },
            });
            userRolesRepository.findUserRole.mockResolvedValue({
                _id: '507f1f77bcf86cd799439066',
                user_id: driverId,
                account_id: accountId,
                role: 'driver',
                is_active: true,
            });

            await expect(
                shipmentsService.assignShipment(shipmentId, {
                    driver_user_id: driverId,
                    assignment_type: 'delivery',
                    assigned_by: assignedById,
                    account: activeAccount,
                })
            ).rejects.toThrow('shipment_driver_holder_mismatch');
        });

        it('replaces the full active_assignment and leaves lifecycle fields unchanged', async () => {
            const originalLastTransferAt = new Date('2026-01-01T00:00:00.000Z');

            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'location',
                    account_id: accountId,
                    location_id: '507f1f77bcf86cd799439024',
                },
                active_assignment: {
                    driver_user_id: '507f1f77bcf86cd799439077',
                    account_id: accountId,
                    assignment_type: 'pickup',
                    assigned_by: '507f1f77bcf86cd799439044',
                    assigned_at: new Date('2025-12-31T12:00:00.000Z'),
                },
                status_reason_code: 'handover_confirmed',
                last_event_at: originalLastTransferAt,
            });
            userRolesRepository.findUserRole.mockResolvedValue({
                _id: '507f1f77bcf86cd799439066',
                user_id: driverId,
                account_id: accountId,
                role: 'driver',
                is_active: true,
            });
            shipmentsRepository.updateShipmentAssignment.mockImplementation(async (_id, active_assignment) => ({
                _id,
                current_status: 'in_transit',
                current_holder: {
                    holder_type: 'location',
                    account_id: accountId,
                    location_id: '507f1f77bcf86cd799439024',
                },
                active_assignment,
                status_reason_code: 'handover_confirmed',
                last_event_at: originalLastTransferAt,
            }));
            shipmentPackagesRepository.findByShipmentId.mockResolvedValue([
                { package_tracking_id: '123456789012-01', package_index: 1 },
            ]);

            const result = await shipmentsService.assignShipment(shipmentId, {
                driver_user_id: driverId,
                assignment_type: 'delivery',
                assigned_by: assignedById,
                account: activeAccount,
            });

            expect(shipmentsRepository.updateShipmentAssignment).toHaveBeenCalledWith(
                shipmentId,
                expect.objectContaining({
                    driver_user_id: driverId,
                    account_id: accountId,
                    assignment_type: 'delivery',
                    assigned_by: assignedById,
                    assigned_at: expect.any(Date),
                })
            );
            expect(result.shipment.current_status).toBe('in_transit');
            expect(result.shipment.current_holder).toEqual({
                holder_type: 'location',
                account_id: accountId,
                location_id: '507f1f77bcf86cd799439024',
            });
            expect(result.shipment.status_reason_code).toBe('handover_confirmed');
            expect(result.shipment.last_event_at).toEqual(originalLastTransferAt);
            expect(result.packages).toEqual([
                { package_tracking_id: '123456789012-01', package_index: 1 },
            ]);

            // Verify shipment event is NOT created during assignment
            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
        });
    });

    describe('unassignShipment', () => {
        it('rejects when lifecycle fields are missing', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: null,
            });

            await expect(
                shipmentsService.unassignShipment(shipmentId, { account: activeAccount })
            ).rejects.toThrow('shipment_lifecycle_field_missing');
        });

        it('rejects when the controlling account does not match the active account', async () => {
            shipmentsRepository.findById.mockResolvedValue({
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { account_id: '507f1f77bcf86cd799439001' },
            });

            await expect(
                shipmentsService.unassignShipment(shipmentId, { account: activeAccount })
            ).rejects.toThrow('shipment_holder_account_mismatch');
        });

        it('clears active_assignment idempotently without changing lifecycle fields', async () => {
            const originalShipment = {
                _id: shipmentId,
                current_status: 'in_transit',
                current_holder: { account_id: accountId, holder_type: 'location' },
                active_assignment: null,
                status_reason_code: 'handover_confirmed',
                last_event_at: new Date('2026-01-01T00:00:00.000Z'),
            };

            shipmentsRepository.findById.mockResolvedValue(originalShipment);
            shipmentsRepository.updateShipmentAssignment.mockResolvedValue({
                ...originalShipment,
                active_assignment: null,
            });
            shipmentPackagesRepository.findByShipmentId.mockResolvedValue([]);

            const result = await shipmentsService.unassignShipment(shipmentId, { account: activeAccount });

            expect(shipmentsRepository.updateShipmentAssignment).toHaveBeenCalledWith(shipmentId, null);
            expect(result.shipment.active_assignment).toBeNull();
            expect(result.shipment.current_status).toBe(originalShipment.current_status);
            expect(result.shipment.current_holder).toEqual(originalShipment.current_holder);
            expect(result.shipment.status_reason_code).toBe(originalShipment.status_reason_code);
            expect(result.shipment.last_event_at).toEqual(originalShipment.last_event_at);

            // Verify shipment event is NOT created during unassignment
            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
        });
    });
});
