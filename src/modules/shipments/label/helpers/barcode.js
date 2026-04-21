const bwipjs = require('bwip-js');

function addSvgClass(svg, className) {
    return svg.replace('<svg ', `<svg class="${className}" style="display:block;height:calc(18mm - 12px);margin:0 auto;" `);
}

function generateCode128Svg(value) {
    try {
        const svg = bwipjs.toSVG({
            bcid: 'code128',
            text: String(value),
            scaleX: 4,
            scaleY: 2,
            height: 18,
            includetext: true,
            textyoffset: -2,
            paddingwidth: 0,
            paddingheight: 0,
        });

        return addSvgClass(svg, 'barcode-image');
    } catch (error) {
        throw new Error('shipment_label_barcode_failed');
    }
}

module.exports = {
    generateCode128Svg,
};
