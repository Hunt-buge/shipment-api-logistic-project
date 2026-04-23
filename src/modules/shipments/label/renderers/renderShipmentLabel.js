const puppeteer = require('puppeteer');

let browserInstance = null;

async function getBrowser() {
    if (!browserInstance || !browserInstance.connected) {
        browserInstance = await puppeteer.launch({
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox'],
        });
    }
    return browserInstance;
}

function runWithTimeout(promise, timeoutMs, onTimeout) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(async () => {
            if (onTimeout) {
                try {
                    await onTimeout();
                } catch (_) {
                    // ignore cleanup errors
                }
            }
            reject(new Error('shipment_label_render_timeout'));
        }, timeoutMs);

        promise.then(
            (result) => {
                clearTimeout(timer);
                resolve(result);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });
}

async function renderShipmentLabel(html, { timeoutMs = 15000 } = {}) {
    const browser = await getBrowser();
    const page = await browser.newPage();

    try {
        const renderPromise = (async () => {
            await page.setContent(html, { waitUntil: 'domcontentloaded' });
            await page.evaluateHandle('document.fonts.ready');
            await page.setViewport({ width: 378, height: 567, deviceScaleFactor: 2 });

            const pdfBuffer = await page.pdf({
                width: '100mm',
                height: '150mm',
                printBackground: true,
            });

            let previewBuffer = null;

            try {
                const firstLabel = await page.$('.label-wrapper');

                if (firstLabel) {
                    previewBuffer = await firstLabel.screenshot({
                        type: 'png',
                        omitBackground: false,
                    });
                }
            } catch (error) {
                console.error('[LABEL_PREVIEW_RENDER_FAILED]', {
                    error: error.message,
                });
            }

            return {
                pdfBuffer,
                previewBuffer,
            };
        })();

        const renderedArtifacts = await runWithTimeout(renderPromise, timeoutMs, async () => {
            await page.close().catch(() => { });
        });

        return renderedArtifacts;
    } finally {
        await page.close().catch(() => { });
    }
}

module.exports = {
    renderShipmentLabel,
};
