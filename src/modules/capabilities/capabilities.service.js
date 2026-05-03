const CAPABILITY_KEYS = [
    'shipments.create',
    'shipments.view',
    'shipments.scan',
    'shipments.track',
    'account.manage',
    'account.members.manage',
    'contacts.manage',
];

// Capability matrix: account_type -> role -> { capability: true }.
// Anything omitted resolves to false.
//
// 'shipments.view' gates the portal Shipments List page (read-only). It is
// granted to admin/operations on customer and logistics accounts. Drivers
// never receive it (their workflow is the scanner, not the list view).
// Operator accounts never receive it — operator workspace is not the
// product surface for the customer/logistics shipments list.
//
// 'contacts.manage' continues to be denied for operator accounts and for
// driver roles regardless of account type.
const CAPABILITY_MATRIX = {
    logistics: {
        admin: {
            'shipments.create': true,
            'shipments.view': true,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
            'contacts.manage': true,
        },
        operations: {
            'shipments.create': true,
            'shipments.view': true,
            'shipments.scan': true,
            'shipments.track': true,
            'contacts.manage': true,
        },
        driver: {
            'shipments.scan': true,
            'shipments.track': true,
        },
    },
    customer: {
        admin: {
            'shipments.create': true,
            'shipments.view': true,
            'shipments.scan': true,
            'shipments.track': true,
            'account.manage': true,
            'account.members.manage': true,
            'contacts.manage': true,
        },
        operations: {
            'shipments.create': true,
            'shipments.view': true,
            'shipments.scan': true,
            'shipments.track': true,
            'contacts.manage': true,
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
