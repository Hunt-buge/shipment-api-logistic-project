const mongoose = require('mongoose');
const shipmentsRepository = require('./shipments.repository');
const shipmentPackagesRepository = require('../shipment_packages/shipment_packages.repository');
const accountsService = require('../accounts/accounts.service');
const destinationsRepository = require('../destinations/destinations.repository');
const packageTypesService = require('../package_types/package_types.service');
const locationsService = require('../locations/locations.service');
const accountCoverageRepository = require('../account_coverage/account_coverage.repository');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');

const MAX_TRACKING_RETRIES = 12;
const MAX_CREATE_RETRIES = 5;

function computeChecksum(core11) {
    const sum = core11.split('').reduce((acc, digit) => acc + Number(digit), 0);
    return String((10 - (sum % 10)) % 10);
}

function generateTrackingCandidate() {
    const version = '1';
    const timestampPart = String(Date.now()).slice(-3).padStart(3, '0');
    const randomPart = String(Math.floor(Math.random() * 10000000)).padStart(7, '0');
    const core11 = `${version}${timestampPart}${randomPart}`;
    const checksum = computeChecksum(core11);
    return `${core11}${checksum}`;
}

async function generateUniqueTrackingId(session) {
    for (let i = 0; i < MAX_TRACKING_RETRIES; i += 1) {
        const candidate = generateTrackingCandidate();
        const exists = await shipmentsRepository.existsByTrackingId(candidate, { session });

        if (!exists) {
            return candidate;
        }
    }

    throw new Error('shipment_tracking_generation_failed');
}

function isDuplicateKeyError(error) {
    return Boolean(error && error.code === 11000);
}

function ensureValidPhone(phone, errorCode) {
    const normalized = normalizePhoneNumber(phone);

    if (!normalized || !isValidPhoneNumber(normalized)) {
        throw new Error(errorCode);
    }

    return normalized;
}

async function validateCity(cityId, prefix) {
    const city = await destinationsRepository.findById(cityId);

    if (!city) {
        throw new Error(`${prefix}_not_found`);
    }

    if (city.type !== 'city') {
        throw new Error(`${prefix}_not_city`);
    }

    if (!city.is_active) {
        throw new Error(`${prefix}_not_active`);
    }

    return city;
}

async function validateCoverage(logistics_account_id, from_city_id, to_city_id) {
    const fromCoverage = await accountCoverageRepository.findByAccountAndDestination(logistics_account_id, from_city_id);

    if (!fromCoverage || !fromCoverage.is_active || !fromCoverage.can_ship_from) {
        throw new Error('shipment_coverage_ship_from_not_allowed');
    }

    const toCoverage = await accountCoverageRepository.findByAccountAndDestination(logistics_account_id, to_city_id);

    if (!toCoverage || !toCoverage.is_active || !toCoverage.can_deliver_to) {
        throw new Error('shipment_coverage_deliver_to_not_allowed');
    }
}

async function createShipment(payload, { created_by }) {
    if (!mongoose.isValidObjectId(created_by)) {
        throw new Error('shipment_created_by_invalid');
    }

    const senderPhone = ensureValidPhone(payload.sender.phone, 'shipment_sender_phone_invalid');
    const recipientPhone = ensureValidPhone(payload.recipient.phone, 'shipment_recipient_phone_invalid');

    if (payload.is_cod === true && Number(payload.cod_amount) <= 0) {
        throw new Error('shipment_cod_amount_invalid');
    }

    if (payload.is_cod === false) {
        const codAmount = payload.cod_amount;
        if (!(codAmount === undefined || codAmount === null || Number(codAmount) === 0)) {
            throw new Error('shipment_cod_amount_invalid');
        }
    }

    const logisticsAccount = await accountsService.getAccountById(payload.logistics_account_id);

    if (!logisticsAccount) {
        throw new Error('shipment_logistics_account_not_found');
    }

    if (logisticsAccount.account_type !== 'logistics') {
        throw new Error('shipment_logistics_account_not_logistics');
    }

    await validateCity(payload.from_city_id, 'shipment_from_city');
    await validateCity(payload.to_city_id, 'shipment_to_city');

    await validateCoverage(payload.logistics_account_id, payload.from_city_id, payload.to_city_id);

    const packageType = await packageTypesService.getPackageTypeById(payload.package_type_id);

    if (!packageType) {
        throw new Error('shipment_package_type_not_found');
    }

    if (!packageType.is_active) {
        throw new Error('shipment_package_type_inactive');
    }

    if (payload.delivery_type === 'branch_pickup') {
        const branchLocation = await locationsService.getLocationById(payload.branch_location_id);

        if (!branchLocation) {
            throw new Error('shipment_branch_location_not_found');
        }

        if (String(branchLocation.account_id) !== String(payload.logistics_account_id)) {
            throw new Error('shipment_branch_location_account_mismatch');
        }

        if (!branchLocation.is_active) {
            throw new Error('shipment_branch_location_inactive');
        }

        if (String(branchLocation.destination_id) !== String(payload.to_city_id)) {
            throw new Error('shipment_branch_location_city_mismatch');
        }
    }

    if (payload.sender.account_id) {
        const senderAccount = await accountsService.getAccountById(payload.sender.account_id);

        if (!senderAccount) {
            throw new Error('shipment_sender_account_not_found');
        }
    }

    if (payload.sender.location_id) {
        if (!payload.sender.account_id) {
            throw new Error('shipment_sender_account_required_for_location');
        }

        const senderLocation = await locationsService.getLocationById(payload.sender.location_id);

        if (!senderLocation) {
            throw new Error('shipment_sender_location_not_found');
        }

        if (!senderLocation.is_active) {
            throw new Error('shipment_sender_location_inactive');
        }

        if (String(senderLocation.account_id) !== String(payload.sender.account_id)) {
            throw new Error('shipment_sender_location_account_mismatch');
        }
    }

    // MongoDB transactions require a replica set or sharded cluster deployment.
    const session = await mongoose.startSession();

    let shipment = null;
    let packages = [];

    try {
        let lastError = null;

        for (let attempt = 0; attempt < MAX_CREATE_RETRIES; attempt += 1) {
            try {
                await session.withTransaction(async () => {
                    const tracking_id = await generateUniqueTrackingId(session);

                    shipment = await shipmentsRepository.createShipment(
                        {
                            tracking_id,
                            sender: {
                                name: payload.sender.name.trim(),
                                phone: senderPhone,
                                account_id: payload.sender.account_id,
                                location_id: payload.sender.location_id,
                            },
                            recipient: {
                                name: payload.recipient.name.trim(),
                                phone: recipientPhone,
                            },
                            from_city_id: payload.from_city_id,
                            to_city_id: payload.to_city_id,
                            delivery_type: payload.delivery_type,
                            handover_method: payload.handover_method,
                            branch_location_id: payload.branch_location_id,
                            area: payload.area,
                            address: payload.address,
                            package_type_id: payload.package_type_id,
                            package_count: Number(payload.package_count),
                            is_cod: payload.is_cod,
                            cod_amount: payload.is_cod ? Number(payload.cod_amount) : 0,
                            unit_price: payload.unit_price,
                            total_amount: payload.total_amount,
                            logistics_account_id: payload.logistics_account_id,
                            reference_number: payload.reference_number,
                            status: 'created',
                            created_by,
                        },
                        { session }
                    );

                    const packageRows = Array.from({ length: Number(payload.package_count) }, (_, idx) => {
                        const package_index = idx + 1;
                        return {
                            shipment_id: shipment._id,
                            package_index,
                            package_tracking_id: `${shipment.tracking_id}-${String(package_index).padStart(2, '0')}`,
                        };
                    });

                    packages = await shipmentPackagesRepository.createMany(packageRows, { session });
                });

                lastError = null;
                break;
            } catch (error) {
                lastError = error;
                shipment = null;
                packages = [];

                if (isDuplicateKeyError(error)) {
                    continue;
                }

                throw error;
            }
        }

        if (lastError) {
            throw new Error('shipment_tracking_generation_failed');
        }
    } finally {
        await session.endSession();
    }

    if (!shipment) {
        throw new Error('shipment_operation_failed');
    }

    return { shipment, packages };
}

async function getShipmentById(id) {
    const shipment = await shipmentsRepository.findById(id);

    if (!shipment) {
        return null;
    }

    const packages = await shipmentPackagesRepository.findByShipmentId(shipment._id);

    return { shipment, packages };
}

async function getShipmentByTrackingId(tracking_id) {
    const shipment = await shipmentsRepository.findByTrackingId(tracking_id);

    if (!shipment) {
        return null;
    }

    const packages = await shipmentPackagesRepository.findByShipmentId(shipment._id);

    return { shipment, packages };
}

async function listShipments({ logistics_account_id, status, tracking_id, from_city_id, to_city_id, page, limit }) {
    const parsedPage = Number(page) > 0 ? Number(page) : 1;
    const parsedLimit = Number(limit) > 0 ? Number(limit) : 20;

    const { items, total } = await shipmentsRepository.listShipments({
        filters: {
            logistics_account_id,
            status,
            tracking_id,
            from_city_id,
            to_city_id,
        },
        limit: parsedLimit,
        skip: (parsedPage - 1) * parsedLimit,
    });

    return {
        items,
        pagination: {
            page: parsedPage,
            limit: parsedLimit,
            total,
            total_pages: Math.ceil(total / parsedLimit) || 1,
        },
    };
}

module.exports = {
    createShipment,
    getShipmentById,
    getShipmentByTrackingId,
    listShipments,
};
