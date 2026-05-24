const packageTypesService = require('./package_types.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

// Serializes the canonical package-type wire shape. Includes the canonical
// key and the singular/plural display names that shipment-detail consumers
// rely on for count-aware cargo copy (e.g. "1 Box" / "3 Boxes").
function serializePackageType(pt) {
    return {
        id: pt._id,
        key: pt.key ?? null,
        name: pt.name,
        name_ar: pt.name_ar,
        name_plural: pt.name_plural ?? null,
        name_plural_ar: pt.name_plural_ar ?? null,
        is_active: pt.is_active,
    };
}

function mapPackageTypeDuplicateError(error) {
    if (error.message === 'package_type_already_exists') {
        return {
            message_key: messageKeys.validation.packageTypeAlreadyExists,
            message: mapReadableMessage(messageKeys.validation.packageTypeAlreadyExists),
        };
    }
    if (error.message === 'package_type_key_already_exists') {
        return {
            message_key: messageKeys.validation.packageTypeKeyAlreadyExists,
            message: mapReadableMessage(messageKeys.validation.packageTypeKeyAlreadyExists),
        };
    }
    return null;
}

async function createPackageType(req, res) {
    try {
        const { key, name, name_ar, name_plural, name_plural_ar } = req.body;

        const pt = await packageTypesService.createPackageType({
            key,
            name,
            name_ar,
            name_plural,
            name_plural_ar,
        });

        return res.status(201).json({
            message_key: messageKeys.success.packageTypeCreated,
            message: mapReadableMessage(messageKeys.success.packageTypeCreated),
            data: serializePackageType(pt),
        });
    } catch (error) {
        const duplicate = mapPackageTypeDuplicateError(error);
        if (duplicate) {
            return res.status(400).json(duplicate);
        }
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function listPackageTypes(req, res) {
    try {
        const includeInactive = req.query.include_inactive === 'true';
        const list = await packageTypesService.listPackageTypes({
            is_active: includeInactive ? undefined : true,
        });

        return res.status(200).json({
            message_key: messageKeys.success.packageTypesFetched,
            message: mapReadableMessage(messageKeys.success.packageTypesFetched),
            data: list.map(serializePackageType),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function getPackageTypeById(req, res) {
    try {
        const { id } = req.params;

        const pt = await packageTypesService.getPackageTypeById(id);

        if (!pt) {
            return res.status(404).json({
                message: 'package_type_not_found',
            });
        }

        return res.status(200).json({
            message_key: messageKeys.success.packageTypeFetched,
            message: mapReadableMessage(messageKeys.success.packageTypeFetched),
            data: serializePackageType(pt),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function updatePackageType(req, res) {
    try {
        const { id } = req.params;

        const updated = await packageTypesService.updatePackageType(id, req.body);

        return res.status(200).json({
            message_key: messageKeys.success.packageTypeUpdated,
            message: mapReadableMessage(messageKeys.success.packageTypeUpdated),
            data: serializePackageType(updated),
        });
    } catch (error) {
        const duplicate = mapPackageTypeDuplicateError(error);
        if (duplicate) {
            return res.status(400).json(duplicate);
        }
        return res.status(400).json({
            message: error.message,
        });
    }
}

async function deactivatePackageType(req, res) {
    try {
        const { id } = req.params;

        await packageTypesService.deactivatePackageType(id);

        return res.status(200).json({
            message_key: messageKeys.success.packageTypeDeactivated,
            message: mapReadableMessage(messageKeys.success.packageTypeDeactivated),
        });
    } catch (error) {
        return res.status(400).json({
            message: error.message,
        });
    }
}

module.exports = {
    createPackageType,
    listPackageTypes,
    getPackageTypeById,
    updatePackageType,
    deactivatePackageType,
};
