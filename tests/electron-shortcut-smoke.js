const { app, shell, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

if (process.platform !== 'win32' || !process.env.FRACTAL_TEST_USER_DATA) {
    throw new Error('Run on Windows with FRACTAL_TEST_USER_DATA set to an isolated test directory');
}
app.setPath('userData', process.env.FRACTAL_TEST_USER_DATA);

app.whenReady().then(async () => {
    let exitCode = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-shortcut-smoke-'));
    const source = path.join(root, 'source.txt');
    const sourceFolder = path.join(root, 'source-folder');
    const destination = path.join(root, 'destination');
    const existing = path.join(destination, 'source.txt - ショートカット.lnk');
    const created = [];
    try {
        fs.writeFileSync(source, 'source');
        fs.mkdirSync(sourceFolder);
        fs.mkdirSync(destination);
        fs.writeFileSync(existing, 'keep');
        const handlers = {};
        const electron = {
            shell,
            app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
            ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
        };
        const repoRoot = path.resolve(__dirname, '..');
        vm.runInNewContext(fs.readFileSync(path.join(repoRoot, 'main.js'), 'utf8'), {
            require: name => name === 'electron' ? electron : require(name),
            __dirname: repoRoot, process, console, Buffer, TextDecoder, setTimeout, clearTimeout
        });
        const create = srcPath => handlers['fs:createShortcut'](null, { srcPath, destDir: destination });
        const results = await Promise.all([create(source), create(source)]);
        created.push(...results.filter(result => result.success).map(result => result.shortcutPath));
        for (const result of results) {
            assert.equal(result.success, true, result.error);
            assert.equal(shell.readShortcutLink(result.shortcutPath).target.toLowerCase(), source.toLowerCase());
        }
        assert.notEqual(results[0].shortcutPath, results[1].shortcutPath);
        assert.equal(fs.readFileSync(existing, 'utf8'), 'keep');
        const folderResult = await create(sourceFolder);
        if (folderResult.success) created.push(folderResult.shortcutPath);
        assert.equal(folderResult.success, true, folderResult.error);
        assert.equal(shell.readShortcutLink(folderResult.shortcutPath).target.toLowerCase(), sourceFolder.toLowerCase());
        assert.equal((await create(path.join(root, 'missing'))).success, false);

        ipcMain.handle('store:getConfig', () => ({ success: true, config: { savedRoots: [] } }));
        ipcMain.handle('fs:createShortcut', handlers['fs:createShortcut']);
        ipcMain.handle('fs:resolveShortcut', handlers['fs:resolveShortcut']);
        ipcMain.handle('fs:resolveTarget', handlers['fs:resolveTarget']);
        ipcMain.handle('fs:readDir', handlers['fs:readDir']);
        const win = new BrowserWindow({
            show: false, width: 1200, height: 900,
            webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false }
        });
        await win.loadFile(path.join(repoRoot, 'index.html'));
        const clipboard = await win.webContents.executeJavaScript(`(() => {
            const sourceNode = { id: 'source', name: 'source.txt', type: 'file', ext: 'txt',
                nativePath: ${JSON.stringify(source)}, children: [], content: 'source', contentLoaded: true,
                x: 60, y: 200, width: 400, height: 225, depth: 1, parent: state.rootNode };
            const destNode = { id: 'destination', name: 'destination', type: 'folder', ext: '',
                nativePath: ${JSON.stringify(destination)}, children: [], rawChildren: [], scanned: true,
                x: 600, y: 200, width: 400, height: 225, depth: 1, parent: state.rootNode };
            state.rootNode.children = [sourceNode, destNode];
            state.transform = { x: 0, y: 0, scale: 1 };
            renderScene();
            canvas.dispatchEvent(new MouseEvent('contextmenu', { clientX: 100, clientY: 240, bubbles: true }));
            const button = document.getElementById('ctx-btn-shortcut');
            if (button.disabled) throw new Error('Shortcut menu disabled');
            button.click();
            return { action: state.clipboard.action, path: state.clipboard.node.nativePath };
        })()`);
        assert.equal(clipboard.action, 'shortcut');
        assert.equal(clipboard.path, source);
        const uiShortcut = path.join(destination, 'source.txt - ショートカット (4).lnk');
        created.push(uiShortcut);
        assert.equal(fs.existsSync(uiShortcut), false);
        const uiResult = await win.webContents.executeJavaScript(`(async () => {
            canvas.dispatchEvent(new MouseEvent('contextmenu', { clientX: 650, clientY: 240, bubbles: true }));
            const paste = document.getElementById('ctx-btn-paste');
            if (paste.disabled) throw new Error('Paste menu disabled');
            paste.click();
            for (let i = 0; i < 100; i++) {
                if (state.selectedContextNode.rawChildren.some(child => child.nativePath === ${JSON.stringify(uiShortcut)})) {
                    return { status: document.getElementById('status-toast').textContent, action: state.clipboard.action };
                }
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            throw new Error('Pasted shortcut did not appear');
        })()`);
        assert.match(uiResult.status, /ショートカットを作成しました/);
        assert.equal(uiResult.action, 'shortcut');
        assert.equal(shell.readShortcutLink(uiShortcut).target.toLowerCase(), source.toLowerCase());
        const fromBytes = await handlers['fs:resolveShortcut'](null, { data: fs.readFileSync(folderResult.shortcutPath) });
        assert.equal(fromBytes.success, true, fromBytes.error);
        assert.equal(fromBytes.target.toLowerCase(), sourceFolder.toLowerCase());
        const missingLink = path.join(root, 'missing-target.lnk');
        assert.equal(shell.writeShortcutLink(missingLink, { target: path.join(root, 'missing', 'file.txt') }), true);
        created.push(missingLink);
        const missingTarget = await handlers['fs:resolveShortcut'](null, { shortcutPath: missingLink });
        assert.equal(missingTarget.success, true, missingTarget.error);
        const fallback = await handlers['fs:resolveTarget'](null, missingTarget.target);
        assert.equal(fallback.success, true, fallback.error);
        assert.equal(fallback.path.toLowerCase(), root.toLowerCase());
        assert.equal(fallback.exact, false);
        const navigation = await win.webContents.executeJavaScript(`(async () => {
            const sourceNode = state.rootNode.children.find(node => node.nativePath === ${JSON.stringify(source)});
            const destination = state.rootNode.children.find(node => node.nativePath === ${JSON.stringify(destination)});
            const link = destination.rawChildren.find(node => node.nativePath === ${JSON.stringify(uiShortcut)});
            link.parent = state.rootNode;
            state.rootNode.children = [link, sourceNode];
            state.selectedNode = null;
            state.transform = { x: 0, y: 0, scale: 1 };
            layoutNodeHierarchy(state.rootNode, 0, 0, 1600, 900, 0);
            canvas.dispatchEvent(new MouseEvent('dblclick', {
                button: 0, clientX: link.x + link.width / 2, clientY: link.y + link.height / 2, bubbles: true
            }));
            for (let i = 0; i < 100; i++) {
                if (state.selectedNode === sourceNode) return { path: state.selectedNode.nativePath, scale: state.transform.scale };
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            throw new Error('Shortcut double-click did not navigate: ' + document.getElementById('status-toast').textContent);
        })()`);
        assert.equal(navigation.path, source);
        assert.notEqual(navigation.scale, 1);
        win.destroy();
        console.log('Windows shortcuts created, resolved and navigated; existing file preserved.');
    } catch (error) {
        console.error(error);
        exitCode = 1;
    } finally {
        try {
            for (const name of created) if (fs.existsSync(name)) fs.unlinkSync(name);
            if (fs.existsSync(existing)) fs.unlinkSync(existing);
            if (fs.existsSync(source)) fs.unlinkSync(source);
            if (fs.existsSync(sourceFolder)) fs.rmdirSync(sourceFolder);
            if (fs.existsSync(destination)) fs.rmdirSync(destination);
            fs.rmdirSync(root);
        } catch (error) {
            console.error('Test cleanup failed:', error);
            exitCode = 1;
        }
        app.exit(exitCode);
    }
});
