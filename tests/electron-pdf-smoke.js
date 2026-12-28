const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

if (!process.env.FRACTAL_TEST_USER_DATA) {
    throw new Error('Set FRACTAL_TEST_USER_DATA to an isolated test directory');
}
app.setPath('userData', process.env.FRACTAL_TEST_USER_DATA);
app.commandLine.appendSwitch('disable-gpu');
ipcMain.handle('store:getConfig', () => ({ success: true, config: { savedRoots: [] } }));

function makePdf() {
    const stream = 'BT /F1 20 Tf 20 80 Td (Page) Tj ET';
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>',
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((object, index) => {
        offsets.push(pdf.length);
        pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
    pdf += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
    pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Buffer.from(pdf);
}
ipcMain.handle('fs:readPdf', () => ({ success: true, data: makePdf() }));

app.whenReady().then(async () => {
    const win = new BrowserWindow({
        show: false,
        webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false }
    });
    try {
        await win.loadFile(path.join(__dirname, '..', 'index.html'));
        const result = await win.webContents.executeJavaScript(`(async () => {
            const node = { id: 'pdf', name: 'test.pdf', type: 'file', ext: 'pdf',
                nativePath: 'C:\\\\test.pdf', children: [], x: 350, y: 160, width: 600,
                height: 337.5, depth: 1, parent: state.rootNode };
            state.rootNode.children = [node];
            state.transform = { x: 0, y: 0, scale: 1 };
            await triggerLazyPdfLoad(node);
            if (!node.pdfPageCanvas) throw new Error(node.pdfError || 'PDF page not rendered');
            const rect = getPdfControls(350, 160 + 337.5 * 0.18, 600, 337.5 * 0.82).next;
            const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
            canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: x, clientY: y, bubbles: true }));
            window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: x, clientY: y, bubbles: true }));
            for (let i = 0; i < 100 && node.cachedPageNum !== 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
            return { pdfjs: typeof window.pdfjsLib, pages: node.totalPages,
                page: node.currentPage, cached: node.cachedPageNum, error: node.pdfError || null };
        })()`);
        console.log(JSON.stringify(result));
        if (result.pdfjs !== 'object' || result.pages !== 2 || result.page !== 2 || result.cached !== 2) process.exitCode = 1;
    } catch (error) {
        console.error(error);
        process.exitCode = 1;
    } finally {
        app.quit();
    }
});
