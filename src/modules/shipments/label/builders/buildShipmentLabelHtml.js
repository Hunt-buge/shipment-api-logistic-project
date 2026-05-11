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

    // Strip / keep optional blocks BEFORE token replacement so tokens
    // inside a hidden block are never substituted (and never appear in
    // the rendered HTML). The renderer is intentionally dumb: it does
    // not know which blocks exist or what they mean. Visibility is
    // decided entirely by `templateData.blocks` produced by
    // `buildShipmentLabelTemplateData` in the data layer.
    html = renderOptionalBlocks(html, templateData && templateData.blocks);

    html = replaceTokens(html, {
        destination_badge_text: templateData.destination_badge_text,
        tracking_id: templateData.shipment_tracking_display,
        shipment_date_text: templateData.shipment_date_text,
        handover_method_text: templateData.handover_method_text,
        sender_name: templateData.sender.name,
        sender_phone: templateData.sender.phone,
        // Tokens for the customer sender block, the recipient company
        // block, and the partner line. When their optional regions are
        // hidden by `templateData.blocks`, the renderer drops the
        // surrounding markup first and these tokens are never
        // substituted; when visible, the data layer guarantees a value
        // is present.
        sender_company_name: (templateData.sender && templateData.sender.company_name) || '',
        recipient_company_name: (templateData.recipient && templateData.recipient.company_name) || '',
        partner_line_text: (templateData.partner && templateData.partner.line_text) || '',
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

// Optional-block renderer.
//
// The template can wrap any region in
//   <!-- optional:NAME --> ... <!-- /optional:NAME -->
// markers. Behavior is deliberately minimal so this builder does not
// know any product block names or visibility policies:
//
//   * `blocks[NAME].visible === false` → the entire block (markers +
//     inner content) is removed. Tokens inside the block are therefore
//     never substituted and never appear in the rendered HTML.
//   * Any other state (visible undefined / true, or `blocks` undefined,
//     or `blocks[NAME]` undefined) → the markers themselves are
//     stripped but the inner content is kept verbatim. Default =
//     visible.
//
// All product visibility decisions (which conditional block is shown
// for which shipment) live in `labelTemplateData.js`; this renderer
// only obeys the flags the data layer supplies.
function renderOptionalBlocks(html, blocks) {
    return html.replace(
        /<!--\s*optional:([\w-]+)\s*-->([\s\S]*?)<!--\s*\/optional:\1\s*-->/g,
        (_match, name, content) => {
            const block = blocks && blocks[name];
            if (block && block.visible === false) {
                return '';
            }
            return content;
        }
    );
}

module.exports = {
    buildShipmentLabelHtml,
    // Exported for focused unit tests of the optional-block contract.
    // Not part of the public label generation surface.
    renderOptionalBlocks,
};
