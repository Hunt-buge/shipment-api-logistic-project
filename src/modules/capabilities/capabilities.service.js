const CAPABILITY_KEYS = [
    'shipments.create',
    'shipments.scan',
    'shipments.track',
    'account.manage',
    'account.members.manage',
];

const CAPABILITY_MATRIX = {
    logistics: {
        admin: {
            'shipments.create': true,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
        },
        operations: {
            'shipments.create': true,
            'shipments.scan': true,
            'shipments.track': true,
        },
        driver: {
            'shipments.scan': true,
            'shipments.track': true,
        },
    },
    customer: {
        admin: {
            'shipments.create': true,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
        },
        operations: {
            'shipments.create': true,
            'shipments.scan': true,
            'shipments.track': true,
        },
        driver: {
            'shipments.scan': true,
            'shipments.track': true,
        },
    },
    operator: {
        admin: {
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
        },
        operations: {
            'shipments.scan': true,
            'shipments.track': true,
        },
        driver: {
            'shipments.scan': true,
            'shipments.track': true,
        },
    },
};

function getAllDeniedCapabilities() {
    return CAPABILITY_KEYS.reduce((accumulator, key) => {
        accumulator[key] = false;
        return accumulator;
    }, {});
}

function resolveCapabilities({ account, membership }) {
    const deniedCapabilities = getAllDeniedCapabilities();

    if (!account || !membership) {
        return deniedCapabilities;
    }

    const accountType = account.account_type;
    const role = membership.role;

    const roleCapabilities = CAPABILITY_MATRIX[accountType]?.[role];

    if (!roleCapabilities) {
        return deniedCapabilities;
    }

    return {
        ...deniedCapabilities,
        ...roleCapabilities,
    };
}

module.exports = {
    resolveCapabilities,
};
