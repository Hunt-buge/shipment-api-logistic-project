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

function buildShipmentLabelTemplateData({ shipment, shipmentPackage, resolvedNames }) {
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
