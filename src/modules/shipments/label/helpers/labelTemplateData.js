function formatTrackingForLabel(trackingId) {
    if (!trackingId) {
        return '-';
    }

    return String(trackingId).replace(/(\d{4})(?=\d)/g, '$1 ').trim();
}

function formatDateForLabel(dateValue) {
    if (!dateValue) {
        return '-';
    }

    const date = new Date(dateValue);
    if (Number.isNaN(date.getTime())) {
        return '-';
    }

    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const year = date.getFullYear();
    return `${day}-${month}-${year}`;
}

function formatHandoverMethodForLabel(handoverMethod) {
    const handoverMethodMap = {
        request_pickup: 'طلب مندوب',
        drop_off: 'إيداع في الفرع',
    };

    return handoverMethodMap[String(handoverMethod || '')] || '';
}

// Build the `routing` block for label template data. Mirrors the
// detail-view `context.routing` shape (raw IDs preserved alongside
// optional resolved refs). The label HTML template currently does not
// reference any of these tokens — this block exists so future label
// layout work has the data available without another pipeline change.
//
// `routingRefs` is the same shape returned by
// `loadShipmentRoutingRefs(shipment)` in shipments.service.js:
//   {
//     pickup_location: { id, name, name_ar, destination_id } | null,
//     partner: { id, name } | null,
//     route_chain_accounts: Map<account_id_string, { id, name } | null>,
//   }
// When `routingRefs` is missing, all resolved refs default to null and
// the route_chain hops still surface raw account_ids.
function buildLabelRoutingBlock(shipment, routingRefs) {
    const refs = routingRefs || {};
    const accounts = refs.route_chain_accounts instanceof Map
        ? refs.route_chain_accounts
        : new Map();

    const hops = shipment.route_chain && Array.isArray(shipment.route_chain.hops)
        ? shipment.route_chain.hops
        : [];

    return {
        pickup_location_id: shipment.pickup_location_id
            ? String(shipment.pickup_location_id)
            : null,
        pickup_location: refs.pickup_location
            ? {
                id: refs.pickup_location.id,
                name: refs.pickup_location.name ?? null,
                name_ar: refs.pickup_location.name_ar ?? null,
                destination_id: refs.pickup_location.destination_id ?? null,
            }
            : null,
        partner_id: shipment.partner_id ? String(shipment.partner_id) : null,
        partner: refs.partner
            ? { id: refs.partner.id, name: refs.partner.name ?? null }
            : null,
        route_chain: {
            hops: hops.map((hop) => {
                const accountId = hop && hop.account_id ? String(hop.account_id) : null;
                const resolved = accountId && accounts.has(accountId)
                    ? accounts.get(accountId)
                    : null;
                return {
                    index: hop.index,
                    account_id: accountId,
                    account: resolved
                        ? { id: resolved.id, name: resolved.name ?? null }
                        : null,
                    status: hop.status,
                };
            }),
        },
    };
}

function buildShipmentLabelTemplateData({ shipment, shipmentPackage, resolvedNames, routingRefs }) {
    const codAmountValue = shipment.is_cod ? Number(shipment.cod_amount || 0) : 0;

    return {
        shipment_id: String(shipment._id),
        shipment_tracking_id: shipment.tracking_id,
        shipment_tracking_display: formatTrackingForLabel(shipment.tracking_id),
        shipment_date_text: `DATE: ${formatDateForLabel(shipment.created_at)}`,
        handover_method_text: formatHandoverMethodForLabel(shipment.handover_method),
        destination_badge_text: (resolvedNames.to_city_name || '').toUpperCase() || '-',
        package_index: shipmentPackage.package_index,
        package_tracking_id: shipmentPackage.package_tracking_id,
        package_count_display: `${shipmentPackage.package_index} / ${shipment.package_count}`,
        sender: {
            name: shipment.sender?.name || '-',
            phone: shipment.sender?.phone || '-',
        },
        recipient: {
            name: shipment.recipient?.name || '-',
            phone: shipment.recipient?.phone || '-',
            city: resolvedNames.to_city_name || '-',
            area: shipment.area || '-',
            address_details: shipment.address || '-',
        },
        route: {
            from_city_name: resolvedNames.from_city_name || '-',
            to_city_name: resolvedNames.to_city_name || '-',
        },
        delivery: {
            type: shipment.delivery_type,
            method_text: shipment.delivery_type === 'pickup_location' ? 'استلام بالفرع' : 'توصيل',
            cod_amount_text: shipment.is_cod ? `${codAmountValue} USD` : '0 USD',
        },
        // Routing refs available for downstream label-layout work. The
        // current `shipment-label.html` template does not reference any
        // of these tokens, so the printed label output is unchanged.
        routing: buildLabelRoutingBlock(shipment, routingRefs),
        media: {
            qr_src: process.env.SHIPMENT_LABEL_QR_FALLBACK || '',
        },
        footer: {
            slogan_text: process.env.SHIPMENT_LABEL_FOOTER_TEXT || 'Ship safely, delivered quickly',
        },
    };
}

module.exports = {
    buildShipmentLabelTemplateData,
};
