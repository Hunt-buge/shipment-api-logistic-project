const fs = require('fs/promises');
const path = require('path');

const TEMPLATE_PATH = path.join(__dirname, '..', 'templates', 'shipment-label.html');
const CSS_PATH = path.join(__dirname, '..', 'templates', 'shipment-label.css');
const DELIVERY_TO_ADDRESS_ICON_PATH = path.join(__dirname, '..', 'assets', 'delivery.svg');
const FONTS_DIR = path.join(__dirname, '..', 'fonts');

let _templateCache = null;

async function ensureTemplateCache() {
    if (_templateCache) return;
    const [templateHtml, templateCss, deliveryToAddressIconSvg] = await Promise.all([
        fs.readFile(TEMPLATE_PATH, 'utf8'),
        fs.readFile(CSS_PATH, 'utf8'),
        fs.readFile(DELIVERY_TO_ADDRESS_ICON_PATH, 'utf8'),
    ]);
    const templateCssWithEmbeddedFonts = await embedFontDataUrls(templateCss);
    const templateWithCss = templateHtml
        .replace(
            '<link rel="stylesheet" href="./shipment-label.css" />',
            `<style>${templateCssWithEmbeddedFonts}</style>`
        );
    _templateCache = { templateHtml: templateWithCss, templateCss: templateCssWithEmbeddedFonts, deliveryToAddressIconSvg };
}

async function embedFontDataUrls(css) {
    const fontMatches = [...css.matchAll(/url\('\.\.\/fonts\/([^']+\.ttf)'\)/g)];
    const fontDataUrls = new Map();

    await Promise.all(fontMatches.map(async ([, fontFileName]) => {
        if (fontDataUrls.has(fontFileName)) return;
        const fontPath = path.join(FONTS_DIR, fontFileName);
        const fontBytes = await fs.readFile(fontPath);
        fontDataUrls.set(
            fontFileName,
            `url('data:font/truetype;charset=utf-8;base64,${fontBytes.toString('base64')}')`
        );
    }));

    return css.replace(
        /url\('\.\.\/fonts\/([^']+\.ttf)'\)/g,
        (_, fontFileName) => fontDataUrls.get(fontFileName)
    );
}

async function buildShipmentLabelHtml({ templateData, barcodeSvg, qrSvg }) {
    await ensureTemplateCache();
    const { templateHtml, deliveryToAddressIconSvg } = _templateCache;

    let html = templateHtml;

    html = replaceTokens(html, {
        destination_badge_text: templateData.destination_badge_text,
        tracking_id: templateData.shipment_tracking_display,
        shipment_date_text: templateData.shipment_date_text,
        handover_method_text: templateData.handover_method_text,
        sender_name: templateData.sender.name,
        sender_phone: templateData.sender.phone,
        recipient_name: templateData.recipient.name,
        recipient_phone: templateData.recipient.phone,
        to_city_name: templateData.route.to_city_name,
        from_city_name: templateData.route.from_city_name,
        delivery_method_text: templateData.delivery.method_text,
        package_count_display: templateData.package_count_display,
        cod_amount_text: templateData.delivery.cod_amount_text,
        recipient_city: templateData.recipient.city,
        recipient_area: templateData.recipient.area,
        recipient_address_details: templateData.recipient.address_details,
        qr_src: templateData.media?.qr_src || '',
        barcode_src: templateData.media?.barcode_src || '',
    });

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

function replaceTokens(html, tokenMap) {
    let output = html;
    for (const [token, value] of Object.entries(tokenMap)) {
        output = output.split(`{{${token}}}`).join(String(value ?? ''));
    }
    return output;
}

module.exports = {
    buildShipmentLabelHtml,
};
