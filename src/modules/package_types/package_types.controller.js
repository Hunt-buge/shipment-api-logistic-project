const packageTypesService = require('./package_types.service');
const { messageKeys } = require('../../config/messageKeys');
const { mapReadableMessage } = require('../../utils/responseMessages');

async function createPackageType(req, res) {
    try {
        const { name, name_ar } = req.body;

        const pt = await packageTypesService.createPackageType({
            name,
            name_ar,
        });

        return res.status(201).json({
            message_key: messageKeys.success.packageTypeCreated,
            message: mapReadableMessage(messageKeys.success.packageTypeCreated),
            data: {
                id: pt._id,
                name: pt.name,
                name_ar: pt.name_ar,
                is_active: pt.is_active,
            },
        });
    } catch (error) {
        if (error.message === 'package_type_already_exists') {
            return res.status(400).json({
                message_key: messageKeys.validation.packageTypeAlreadyExists,
                message: mapReadableMessage(messageKeys.validation.packageTypeAlreadyExists),
            });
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
            data: list.map((pt) => ({
                id: pt._id,
                name: pt.name,
                name_ar: pt.name_ar,
                is_active: pt.is_active,
            })),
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
            data: {
                id: pt._id,
                name: pt.name,
                name_ar: pt.name_ar,
                is_active: pt.is_active,
            },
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
            data: {
                id: updated._id,
                name: updated.name,
                name_ar: updated.name_ar,
                is_active: updated.is_active,
            },
        });
    } catch (error) {
        if (error.message === 'package_type_already_exists') {
            return res.status(400).json({
                message_key: messageKeys.validation.packageTypeAlreadyExists,
                message: mapReadableMessage(messageKeys.validation.packageTypeAlreadyExists),
            });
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