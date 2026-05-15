// Logistics workspace read model. Backend-owned, read-only derived view
// for a logistics account's operational shipments. This module owns the
// workspace envelope and the standing-scoped candidate load; it does not
// mutate lifecycle, events, or route_chain, and it never persists queue
// state.
//
// The candidate set is loaded through the canonical list standing query
// (`shipmentsRepository.listShipments`) so workspace visibility is
// identical to `GET /shipments`: origin account, current controlling
// account, or a non-cancelled account route_chain hop.
// `current_holder.account_id` is intentionally NOT a visibility source —
// holding custody is not standing. Client input cannot widen this scope:
// the caller's active account id is the only visibility input.

const shipmentsRepository = require('../shipments.repository');

const LOGISTICS_WORKSPACE_ROLES = new Set(['admin', 'operations']);

// The workspace envelope: five stage buckets and their counts. Buckets
// are stage groupings; row classification and counting are not part of
// this surface.
function buildEmptyWorkspaceEnvelope() {
    return {
        buckets: {
            incoming: [],
            at_facility: [],
            on_route: [],
            last_mile: [],
            completed: [],
        },
        counts: {
            incoming: 0,
            at_facility: 0,
            on_route: 0,
            last_mile: 0,
            completed: 0,
        },
    };
}

// Standing-scoped candidate load. Reuses the canonical list query so the
// workspace sees the same shipments as the account's shipment list and
// search/filter can only narrow within scope, never replace it. The
// active account id is the only visibility input.
async function loadStandingScopedCandidates(accountIdStr) {
    const { items } = await shipmentsRepository.listShipments({
        filters: { visibility_account_id: accountIdStr },
    });
    return items;
}

async function getLogisticsWorkspace(context = {}) {
    const account = context.account;
    const user = context.user;
    const activeMembership = context.activeMembership;

    // Fail closed. The route middleware gates this, but the service must
    // be safe if called directly: no active account or user means no
    // standing input, so there is nothing this account may see.
    if (!account || !account._id) {
        throw new Error('shipment_logistics_workspace_not_eligible');
    }
    if (!user || !user.user_id) {
        throw new Error('shipment_logistics_workspace_not_eligible');
    }

    // The logistics workspace is logistics-account scoped. An inactive
    // account or any non-logistics account type has no access here.
    if (account.account_type !== 'logistics' || account.is_active !== true) {
        throw new Error('shipment_logistics_workspace_not_eligible');
    }

    const role = activeMembership?.role;
    if (!LOGISTICS_WORKSPACE_ROLES.has(role)) {
        throw new Error('shipment_logistics_workspace_role_invalid');
    }

    const accountIdStr = String(account._id);

    await loadStandingScopedCandidates(accountIdStr);

    return buildEmptyWorkspaceEnvelope();
}

module.exports = {
    getLogisticsWorkspace,
};
