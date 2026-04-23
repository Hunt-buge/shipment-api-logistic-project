const mockScreenshot = jest.fn();
const mockPageElement = { screenshot: mockScreenshot };
const mockSetContent = jest.fn();
const mockEvaluateHandle = jest.fn();
const mockSetViewport = jest.fn();
const mockPdf = jest.fn();
const mockSelect = jest.fn();
const mockClose = jest.fn();
const mockNewPage = jest.fn();
const mockLaunch = jest.fn();

jest.mock('puppeteer', () => ({
    launch: mockLaunch,
}));

const { renderShipmentLabel } = require('../src/modules/shipments/label/renderers/renderShipmentLabel');

describe('renderShipmentLabel', () => {
    beforeEach(() => {
        jest.clearAllMocks();

        mockSetContent.mockResolvedValue(undefined);
        mockEvaluateHandle.mockResolvedValue(undefined);
        mockSetViewport.mockResolvedValue(undefined);
        mockPdf.mockResolvedValue(Buffer.from('pdf-buffer'));
        mockScreenshot.mockResolvedValue(Buffer.from('preview-buffer'));
        mockSelect.mockResolvedValue(mockPageElement);
        mockClose.mockResolvedValue(undefined);
        mockNewPage.mockResolvedValue({
            setContent: mockSetContent,
            evaluateHandle: mockEvaluateHandle,
            setViewport: mockSetViewport,
            pdf: mockPdf,
            $: mockSelect,
            close: mockClose,
        });
        mockLaunch.mockResolvedValue({
            connected: true,
            newPage: mockNewPage,
        });
    });

    it('renders pdf and first-page preview in one page session', async () => {
        const result = await renderShipmentLabel('<html><body><div class="label-wrapper">Label</div></body></html>');

        expect(mockLaunch).toHaveBeenCalledTimes(1);
        expect(mockNewPage).toHaveBeenCalledTimes(1);
        expect(mockPdf).toHaveBeenCalledTimes(1);
        expect(mockSelect).toHaveBeenCalledWith('.label-wrapper');
        expect(mockScreenshot).toHaveBeenCalledWith({
            type: 'png',
            omitBackground: false,
        });
        expect(result).toEqual({
            pdfBuffer: Buffer.from('pdf-buffer'),
            previewBuffer: Buffer.from('preview-buffer'),
        });
    });

    it('keeps pdf generation successful when preview capture fails', async () => {
        mockScreenshot.mockRejectedValueOnce(new Error('preview_failed'));

        const result = await renderShipmentLabel('<html><body><div class="label-wrapper">Label</div></body></html>');

        expect(result.pdfBuffer).toEqual(Buffer.from('pdf-buffer'));
        expect(result.previewBuffer).toBeNull();
    });
});