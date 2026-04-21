const bwipjs = require('bwip-js');

function addSvgClass(svg, className) {
    return svg.replace('<svg ', `<svg class="${className}" style="display:block;width:100%;height:100%;" `);
}

function generateQrCodeSvg(value) {
    try {
        const svg = bwipjs.toSVG({
            bcid: 'qrcode',
            text: String(value),
            scaleX: 3,
            scaleY: 3,
            paddingwidth: 0,
            paddingheight: 0,
        });

        return addSvgClass(svg, 'qr-code-svg');
    } catch (error) {
        throw new Error('shipment_label_qrcode_failed');
    }
}

module.exports = {
    generateQrCodeSvg,
};