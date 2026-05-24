function formatTrackingForLabel(trackingId) {
    if (!trackingId) {
        return '-';
    }

    return String(trackingId).replace(/(\d{4})(?=\d)/g, '$1 ').trim();
}

// Display-only Syrian-phone formatter for the printed shipment label.
// Mirrors the portal/mobile `formatPhoneNumberDisplay` contract verbatim so
// the same persisted phone renders identically on portal, mobile, and the
// label artifact. Persisted/stored values, request payloads, and search
// inputs must NEVER call this — display only.
//
// Contract:
//   - +9639XXXXXXXX  -> 09XX XXX XXX
//   - 9639XXXXXXXX   -> 09XX XXX XXX
//   - 09XXXXXXXX     -> 09XX XXX XXX
//   - 9XXXXXXXX      -> 09XX XXX XXX
//   - unknown shapes (00963…, +1 … etc.) -> returned unchanged
//   - falsy input    -> '-' (label fallback owned here)
function formatPhoneForLabel(phone) {
    if (!phone) {
        return '-';
    }

    const digits = String(phone).replace(/\D/g, '');

    if (digits.startsWith('9639') && digits.length === 12) {
        const local = `0${digits.slice(3)}`;
        return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
    }

    if (digits.startsWith('09') && digits.length === 10) {
        return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
    }

    if (digits.length === 9 && digits.startsWith('9')) {
        const local = `0${digits}`;
        return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
    }

    return String(phone);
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
//     collection_location: { id, name, name_ar, destination_id, address_line, contact_name, phone_number, latitude, longitude } | null,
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
        collection_location_id: shipment.collection_location_id
            ? String(shipment.collection_location_id)
            : null,
        // Intentionally re-projecting to the label-template-facing shape:
        // address/contact/coordinate fields exist on routingRefs but labels
        // don't consume them yet.
        collection_location: refs.collection_location
            ? {
                id: refs.collection_location.id,
                name: refs.collection_location.name ?? null,
                name_ar: refs.collection_location.name_ar ?? null,
                destination_id: refs.collection_location.destination_id ?? null,
            }
            : null,
        // Partner ref resolved server-side from the typed partner hop on
        // `route_chain.hops[]`. The hop itself carries the raw partner_id
        // and is emitted under `route_chain.hops[]` below.
        partner: refs.partner
            ? { id: refs.partner.id, name: refs.partner.name ?? null }
            : null,
        route_chain: {
            hops: hops.map((hop) => buildLabelRouteChainHop(hop, accounts)),
        },
    };
}

// Per-type label hop emitter. Matches the public/detail formatter
// contract: account hops carry account_id (+ optional resolved account
// sub-block); location hops carry account_id + location_id; partner
// hops carry partner_id only.
function buildLabelRouteChainHop(hop, accounts) {
    const out = { index: hop.index, type: hop.type };
    if (hop.type === 'account') {
        const accountId = hop && hop.account_id ? String(hop.account_id) : null;
        const resolved = accountId && accounts.has(accountId)
            ? accounts.get(accountId)
            : null;
        out.account_id = accountId;
        out.account = resolved ? { id: resolved.id, name: resolved.name ?? null } : null;
    } else if (hop.type === 'location') {
        out.account_id = hop.account_id ? String(hop.account_id) : null;
        out.location_id = hop.location_id ? String(hop.location_id) : null;
    } else if (hop.type === 'partner') {
        out.partner_id = hop.partner_id ? String(hop.partner_id) : null;
    }
    out.status = hop.status;
    return out;
}

// Origin-variant decision for the sender block.
// Code-backed only: derived from `account.account_type` of the shipment's
// origin account (loaded once in `generateLabels`). Display-side strings
// such as `sender.company_name` are NEVER used to infer customer origin.
// Default = `logistics_origin` when `originAccount` is missing or has a
// non-customer account_type.
function resolveOriginVariant(originAccount) {
    if (originAccount && String(originAccount.account_type) === 'customer') {
        return 'customer_origin';
    }
    return 'logistics_origin';
}

// Partner/hop line text for the partner line block.
// Priority: first `route_chain.hops[]` account name when route_chain
// exists and the first hop account can be resolved; otherwise the
// server-resolved partner name from the typed partner hop. For private
// fleet / collection-location-only paths with no route hops, returns ''.
// Callers should gate the `partner` optional block on
// `Boolean(partnerLineText)`.
function resolvePartnerLineText(shipment, routingRefs) {
    if (!routingRefs) {
        return '';
    }
    const accounts = routingRefs.route_chain_accounts instanceof Map
        ? routingRefs.route_chain_accounts
        : new Map();
    const hops = shipment.route_chain && Array.isArray(shipment.route_chain.hops)
        ? shipment.route_chain.hops
        : [];
    if (hops.length > 0) {
        const firstHop = hops[0];
        const accountId = firstHop && firstHop.account_id ? String(firstHop.account_id) : null;
        const resolved = accountId ? accounts.get(accountId) : null;
        if (resolved && resolved.name) {
            return String(resolved.name);
        }
    }
    if (routingRefs.partner && routingRefs.partner.name) {
        return String(routingRefs.partner.name);
    }
    return '';
}

// Package-count display rule.
//   total === 1   → '1' (single-package shipments drop the page/total form).
//   total > 1     → '<index> / <total>' (page/total form).
function resolvePackageCountDisplay(packageIndex, packageCount) {
    if (Number(packageCount) === 1) {
        return '1';
    }
    return `${packageIndex} / ${packageCount}`;
}

function buildShipmentLabelTemplateData({ shipment, shipmentPackage, resolvedNames, routingRefs, originAccount }) {
    const codAmountValue = shipment.is_cod ? Number(shipment.cod_amount || 0) : 0;
    const codAmountText = shipment.is_cod ? `${codAmountValue} USD` : '0 USD';
    const handoverMethodText = formatHandoverMethodForLabel(shipment.handover_method);
    const packageCountDisplay = resolvePackageCountDisplay(
        shipmentPackage.package_index,
        shipment.package_count
    );

    // Origin-variant + partner-line decisions are made once here so
    // the HTML builder remains a dumb renderer (optional blocks +
    // token replacement). The data layer is the single owner of which
    // optional blocks are visible per shipment.
    const originVariant = resolveOriginVariant(originAccount);
    const partnerLineText = resolvePartnerLineText(shipment, routingRefs);
    const senderCompanyName = shipment.sender?.company_name || '-';
    const senderContactName = shipment.sender?.name || '-';
    const recipientCompanyName = shipment.recipient?.company_name || '';

    return {
        // The flat / nested fields below feed the existing
        // `buildShipmentLabelHtml` token map. Conditional product
        // tokens (`sender_company_name`, `recipient_company_name`,
        // `partner_line_text`) sit alongside them; their corresponding
        // `<!-- optional:NAME -->` regions in the HTML template are
        // toggled by the per-block visibility map below.
        shipment_id: String(shipment._id),
        shipment_tracking_id: shipment.tracking_id,
        shipment_tracking_display: formatTrackingForLabel(shipment.tracking_id),
        shipment_date_text: `DATE: ${formatDateForLabel(shipment.created_at)}`,
        handover_method_text: handoverMethodText,
        destination_badge_text: (resolvedNames.to_city_name || '').toUpperCase() || '-',
        package_index: shipmentPackage.package_index,
        package_tracking_id: shipmentPackage.package_tracking_id,
        package_count_display: packageCountDisplay,
        sender: {
            name: senderContactName,
            phone: formatPhoneForLabel(shipment.sender?.phone),
            // Customer sender block uses the company name as the
            // primary line and the `name` field as the contact line
            // beneath origin city. Logistics sender block keeps the
            // single-line `name` + `phone` layout and does not read
            // `company_name`.
            company_name: senderCompanyName,
        },
        recipient: {
            name: shipment.recipient?.name || '-',
            phone: formatPhoneForLabel(shipment.recipient?.phone),
            city: resolvedNames.to_city_name || '-',
            area: shipment.area || '-',
            address_details: shipment.address || '-',
            // When non-empty, the recipient company block surfaces
            // this as the primary recipient line and the `name` +
            // `phone` lines sit beneath it.
            company_name: recipientCompanyName,
        },
        route: {
            from_city_name: resolvedNames.from_city_name || '-',
            to_city_name: resolvedNames.to_city_name || '-',
        },
        delivery: {
            type: shipment.delivery_type,
            method_text: shipment.delivery_type === 'collection_location' ? 'استلام بالفرع' : 'توصيل',
            cod_amount_text: codAmountText,
        },
        // Semantic data blocks consumed by the HTML token map and the
        // optional-block visibility map below.
        package: {
            index: shipmentPackage.package_index,
            tracking_id: shipmentPackage.package_tracking_id,
            total: shipment.package_count,
            count_display: packageCountDisplay,
        },
        cod: {
            is_cod: Boolean(shipment.is_cod),
            amount: codAmountValue,
            amount_text: codAmountText,
        },
        handover: {
            method: shipment.handover_method || null,
            method_text: handoverMethodText,
        },
        // Origin-variant data — surfaced for inspection/testing only.
        // The HTML builder does not read this directly; sender block
        // visibility is carried through `blocks.sender_logistics` /
        // `blocks.sender_customer`.
        origin: {
            variant: originVariant,
            account_type: originAccount && originAccount.account_type
                ? String(originAccount.account_type)
                : null,
        },
        // Partner line block. `line_text` is what the partner
        // optional region renders; `visible` toggles the block.
        partner: {
            line_text: partnerLineText,
            visible: Boolean(partnerLineText),
        },
        // Per-block visibility map. Names match the
        // `<!-- optional:NAME -->` markers in `shipment-label.html`.
        // This is the single source of truth for which optional
        // regions render on the printed label; the HTML builder is a
        // dumb consumer of these flags.
        blocks: {
            // Sender block pair (mutually exclusive by construction;
            // never both visible at once).
            sender_logistics: { visible: originVariant === 'logistics_origin' },
            sender_customer: { visible: originVariant === 'customer_origin' },
            // Recipient block pair (mutually exclusive by
            // construction; never both visible at once). The
            // `recipient_company` block surfaces the company name as
            // the primary recipient line with the human name beneath
            // it; the `recipient_person` block keeps the legacy
            // name-first layout for shipments without a company.
            recipient_company: { visible: Boolean(recipientCompanyName) },
            recipient_person: { visible: !recipientCompanyName },
            // Partner / hop line block (visible only when the route
            // resolves to a partner shape).
            partner: { visible: Boolean(partnerLineText) },
            // Optional COD block (visible only when the shipment is
            // actually cash-on-delivery; the leading divider lives
            // inside the optional region so it disappears with the
            // block).
            cod: { visible: Boolean(shipment.is_cod) },
            // Handover footer line — kept visible (text is handled by
            // `formatHandoverMethodForLabel`).
            handover: { visible: true },
        },
        // Routing refs available for downstream label-layout work and
        // consumed by debugging/testing; the HTML template does not
        // reference these tokens directly.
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
