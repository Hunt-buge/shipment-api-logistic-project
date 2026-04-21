const fs = require('fs/promises');
const path = require('path');

const TEMPLATE_PATH = path.join(__dirname, '..', 'templates', 'shipment-label.html');
const CSS_PATH = path.join(__dirname, '..', 'templates', 'shipment-label.css');
const DELIVERY_TO_ADDRESS_ICON_PATH = path.join(__dirname, '..', 'assets', 'delivery.svg');

async function buildShipmentLabelHtml({ templateData, barcodeSvg, qrSvg }) {
    const [templateHtml, templateCss, deliveryToAddressIconSvg] = await Promise.all([
        fs.readFile(TEMPLATE_PATH, 'utf8'),
        fs.readFile(CSS_PATH, 'utf8'),
        fs.readFile(DELIVERY_TO_ADDRESS_ICON_PATH, 'utf8'),
    ]);

    let html = templateHtml;

    // Inline CSS (Puppeteer won't resolve relative file paths for <link>)
    html = html.replace(
        '<link rel="stylesheet" href="./shipment-label.css" />',
        `<style>${templateCss}</style>`
    );

    // Substitute text values
    html = html
        .replace(/>DEIR EL ZUIR<\/span>/, `>${templateData.destination_badge_text}</span>`)
        .replace(/>1722 1749 7848<\/span>/, `>${templateData.shipment_tracking_display}</span>`)
        .replace(/>DATE: 01-12-2026<\/span>/, `>${templateData.shipment_date_text}</span>`)
        // Sender
        .replace(/>فارس الشواف<\/span>(\s*<span class="person-phone")/, `>${templateData.sender.name}</span>$1`)
        .replace(/(<div class="sender-section"[\s\S]*?>فارس الشواف<\/span>\s*<span class="person-phone">)093 888 8797/, `$1${templateData.sender.phone}`)
        // Recipient name + phone
        .replace(/>أحمد بشير<\/span>/, `>${templateData.recipient.name}</span>`.replace('</span></span>', '</span>'))
        // Route cities
        .replace(/>دير الزور<\/span>(\s*<div class="route-arrow")/, `>${templateData.route.to_city_name}</span>$1`)
        .replace(/>حماه<\/span>(\s*<\/div>\s*<img class="qr-code")/, `>${templateData.route.from_city_name}</span>$1`)
        // Delivery method
        .replace(/>استلام من الفرف<\/span>/, `>${templateData.delivery.method_text}</span>`)
        // Package count
        .replace(/>1 \/ 2<\/span>(\s*<\/div>\s*<\/div>\s*<div class="small-vertical-divider")/, `>${templateData.package_count_display}</span>$1`)
        // COD
        .replace(/>12 USD<\/span>(\s*<\/div>\s*<svg)/, `>${templateData.delivery.cod_amount_text}</span>$1`);

    // Substitute recipient details separately (phone, city, area, address)
    html = substituteSenderPhone(html, templateData.sender.phone);
    html = substituteRecipient(html, templateData);

    // Replace barcode <img> with SVG
    html = html.replace(
        /<img class="barcode-image"\s[^>]*\/>/,
        `<div class="barcode-slot">${barcodeSvg}</div>`
    );

    if (qrSvg) {
        html = html.replace(
            /<img class="qr-code"\s[^>]*\/>/,
            `<div class="qr-code">${qrSvg}</div>`
        );
    } else if (templateData.media && templateData.media.qr_src) {
        html = html.replace(
            /(<img class="qr-code"\s+src=")[^"]*(")/,
            `$1${templateData.media.qr_src}$2`
        );
    }

    // Swap delivery icon for to_address (truck) vs branch_pickup (shop icon stays in template)
    if (templateData.delivery.type === 'to_address') {
        html = html.replace(
            /(<div class="delivery-badge">[\s\S]*?<span class="delivery-badge-text">[^<]*<\/span>\s*)<svg width="16" height="16" viewBox="0 0 16 16"[\s\S]*?<\/svg>/,
            `$1${deliveryToAddressIconSvg.trim()}`
        );
    }

    const routeSizeClass = resolveRouteSizeClass(templateData.route);
    html = html.replace(
        /<div class="city-to-city">/,
        `<div class="city-to-city ${routeSizeClass}">`
    );

    return html;
}

function resolveRouteSizeClass(route) {
    const toCity = String(route?.to_city_name || '').trim();
    const fromCity = String(route?.from_city_name || '').trim();
    const longest = Math.max(toCity.length, fromCity.length);

    if (longest <= 6) {
        return 'route-size-1';
    }
    if (longest <= 8) {
        return 'route-size-2';
    }
    if (longest <= 11) {
        return 'route-size-3';
    }
    if (longest <= 15) {
        return 'route-size-4';
    }
    return 'route-size-5';
}

function substituteSenderPhone(html, senderPhone) {
    // The sender section has person-phone after person-name
    return html.replace(
        /(<div class="sender-section"[\s\S]*?<span class="person-phone">)[^<]*/,
        `$1${senderPhone}`
    );
}

function substituteRecipient(html, templateData) {
    let result = html;

    // Recipient phone (first person-phone occurrence in recipient-section)
    result = result.replace(
        /(<div class="recipient-section"[\s\S]*?<span class="person-phone">)[^<]*/,
        `$1${templateData.recipient.phone}`
    );

    // Recipient city
    result = result.replace(
        /(<span class="city-text">)[^<]*/,
        `$1${templateData.recipient.city}`
    );

    // Recipient area
    result = result.replace(
        /(<span class="area-text">)[^<]*/,
        `$1${templateData.recipient.area}`
    );

    // Recipient address details
    result = result.replace(
        /(<span class="address-details-text">)[^<]*/,
        `$1${templateData.recipient.address_details}`
    );

    return result;
}

module.exports = {
    buildShipmentLabelHtml,
};

