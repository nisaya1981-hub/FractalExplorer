const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function createApp(storage = new Map(), options = {}) {
    let imageLoads = 0;
    const context2d = new Proxy({}, {
        get: (target, key) => target[key] || (() => {}),
        set: (target, key, value) => { target[key] = value; return true; }
    });
    const element = () => ({
        width: 1200, height: 800, getContext: () => context2d,
        style: {}, events: {},
        classList: {
            values: new Set(),
            add(...names) { names.forEach(name => this.values.add(name)); },
            remove(...names) { names.forEach(name => this.values.delete(name)); },
            contains(name) { return this.values.has(name); }
        },
        addEventListener(type, handler) { this.events[type] = handler; },
        setAttribute(name, value) { this[name] = value; },
        setPointerCapture() {}, removeAttribute(name) { delete this[name]; }, load() {}
    });
    const canvas = element();
    const elements = new Map([['viewport-canvas', canvas]]);
    const document = {
        querySelector() { return null; },
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, element());
            return elements.get(id);
        },
        createElement(tag) {
            if (tag !== 'video') return element();
            return {
                paused: true, readyState: 2, videoWidth: 320, videoHeight: 180,
                duration: 100, currentTime: 0, volume: 1,
                play() { this.paused = false; return Promise.resolve(); },
                pause() { this.paused = true; },
                removeAttribute() { this.src = ''; },
                load() { if (this.src && !options.holdVideoLoad) queueMicrotask(() => this.onloadeddata?.()); }
            };
        }
    };
    class Image {
        constructor() { this.naturalWidth = 800; this.naturalHeight = 400; }
        set src(value) {
            imageLoads++;
            if (options.loadImage) options.loadImage(this);
            else queueMicrotask(() => this.onload());
        }
    }
    const objectUrlBlobs = [];
    const alerts = [];
    const localStorage = {
        getItem: key => storage.has(key) ? storage.get(key) : null,
        setItem: (key, value) => storage.set(key, value)
    };
    const entries = {
        'nested/deeper/file.txt': { dir: false },
        'top.txt': { dir: false }
    };
    const sandbox = {
        document, Image, Blob, TextDecoder, localStorage, console, queueMicrotask,
        setTimeout: options.setTimeout || setTimeout, clearTimeout: options.clearTimeout || clearTimeout,
        alert: message => alerts.push(message),
        URL: { createObjectURL: blob => { objectUrlBlobs.push(blob); return 'blob:test'; }, revokeObjectURL() {} },
        requestAnimationFrame() {},
        window: {
            innerWidth: 1200, innerHeight: 800, events: {},
            addEventListener(type, handler) { this.events[type] = handler; }
        },
        JSZip: { loadAsync: async () => ({
            files: entries,
            file: name => entries[name] && { async: async () => new TextEncoder().encode(`content of ${name}`) }
        }) }
    };
    if (options.platform) sandbox.process = { platform: options.platform };
    sandbox.window.JSZip = sandbox.JSZip;
    vm.createContext(sandbox);
    const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
    const script = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
        .map(match => match[1]).find(content => content.includes('function renderScene'));
    vm.runInContext(script + '\nglobalThis.app = { state, createEmptyWorkspace, renderScene, layoutNodeHierarchy, setupInteractionEvents, videoControlsForNode, triggerLazyFolderScan, triggerLazyArchiveScan, triggerLazyFileContentLoad, triggerLazyPdfLoad, changePdfPage, getPdfControlAtPosition, getPdfControls, getMediaSource, getPreviewThreshold, findNodeAtPosition, jumpToEnteredPath, showStatus, showContextMenu, ctxCreateShortcut, ctxPasteItem, saveSettingsRules, loadSavedSettings, restoreSavedWorkspace, setTextEncoding, lruCacheList, document, window, setIpc: value => { ipcRenderer = value; }, setPdfLib: lib => { globalThis.pdfjsLib = window.pdfjsLib = lib; } };', sandbox);
    const app = sandbox.app;
    app.context2d = context2d;
    app.alerts = alerts;
    app.objectUrlBlobs = objectUrlBlobs;
    app.getImageLoads = () => imageLoads;
    app.state.rootNode = app.createEmptyWorkspace();
    app.state.transform = { x: 0, y: 0, scale: 1 };
    app.state.mouse = { x: -1, y: -1 };
    return app;
}

test('native target resolution returns an existing folder or file and reports access errors', async () => {
    const handlers = {};
    const path = require('node:path');
    const base = path.resolve('target-test');
    const file = path.join(base, 'file.txt');
    const denied = path.join(base, 'denied');
    const nativeFs = { promises: { stat: async name => {
        if (name === denied) throw Object.assign(new Error('access denied'), { code: 'EACCES' });
        if (name === base || name === path.parse(base).root) return { isDirectory: () => true, isFile: () => false };
        if (name === file) return { isDirectory: () => false, isFile: () => true };
        throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    } } };
    const electron = {
        app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), {
        require: name => name === 'electron' ? electron : name === 'fs' ? nativeFs : require(name),
        __dirname, process, console, Buffer, TextDecoder, setTimeout, clearTimeout
    });
    const resolve = input => handlers['fs:resolveTarget'](null, input);
    assert.equal((await resolve(base)).path, base);
    assert.equal((await resolve(file)).isFile, true);
    const fallback = await resolve(path.join(base, 'missing', 'child'));
    assert.equal(fallback.path, base);
    assert.equal(fallback.exact, false);
    assert.equal(fallback.ancestors.at(-1), base);
    assert.equal((await resolve(denied)).error, 'access denied');
    assert.equal((await resolve('relative')).success, false);
});

test('native target resolution works with the actual filesystem', async () => {
    const handlers = {};
    const path = require('node:path');
    const electron = {
        app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), {
        require: name => name === 'electron' ? electron : require(name),
        __dirname, process, console, Buffer, TextDecoder, setTimeout, clearTimeout
    });
    const resolve = input => handlers['fs:resolveTarget'](null, input);
    const base = path.resolve(__dirname, '..');
    assert.equal((await resolve(base)).path, base);
    assert.equal((await resolve(path.join(base, 'main.js'))).isFile, true);
    const fallback = await resolve(path.join(base, '__missing_target_9e4b5c__', 'child'));
    assert.equal(fallback.path, base);
    assert.equal(fallback.exact, false);
});

test('path navigation scans existing roots, falls back to ancestors and adds external folders', async () => {
    const app = createApp();
    const root = {
        id: 'root', name: 'Root', nativePath: 'D:\\Root', type: 'folder', ext: '',
        children: [], rawChildren: [], depth: 1, scanned: false, parent: app.state.rootNode
    };
    app.state.rootNode.children = [root];
    app.layoutNodeHierarchy(app.state.rootNode, 0, 0, 1600, 900, 0);
    let response = { success: true, path: 'D:\\Root\\A', ancestors: ['D:\\', 'D:\\Root', 'D:\\Root\\A'], isFile: false, exact: true };
    const reads = [];
    app.setIpc({ invoke: async (channel, value) => {
        if (channel === 'fs:resolveTarget') return response;
        if (channel === 'store:saveRoots') return { success: true };
        if (channel === 'fs:readDir') {
            reads.push(value);
            return { success: true, items: value === 'D:\\Root' ?
                [
                    { name: 'A', path: 'D:\\Root\\A', type: 'folder', ext: '' },
                    { name: 'link', path: 'D:\\Root\\link', type: 'file', ext: '', isOnlineOnly: true }
                ] : [] };
        }
        throw new Error(`Unexpected IPC: ${channel}`);
    } });
    const input = app.document.getElementById('path-input');
    input.value = 'D:\\Root\\A';
    await app.jumpToEnteredPath();
    assert.equal(app.state.selectedNode.nativePath, 'D:\\Root\\A');
    assert.equal(app.state.rootNode.children.length, 1);
    assert.equal(reads.filter(value => value === 'D:\\Root').length, 1);

    response = { ...response, exact: false };
    input.value = 'D:\\Root\\A\\missing';
    await app.jumpToEnteredPath();
    assert.equal(app.state.selectedNode.nativePath, 'D:\\Root\\A');
    assert.match(app.document.getElementById('status-toast').textContent, /存在するフォルダ/);

    response = { success: true, path: 'D:\\Other', ancestors: ['D:\\', 'D:\\Other'], isFile: false, exact: true };
    input.value = 'D:\\Other';
    await app.jumpToEnteredPath();
    assert.equal(app.state.selectedNode.nativePath, 'D:\\Other');
    assert.equal(app.state.rootNode.children.length, 2);

    response = { success: true, path: 'D:\\Root\\link', ancestors: ['D:\\', 'D:\\Root', 'D:\\Root\\link'], isFile: false, exact: true };
    input.value = 'D:\\Root\\link';
    await app.jumpToEnteredPath();
    assert.equal(app.state.selectedNode.nativePath, 'D:\\Root\\link');
    assert.equal(app.state.selectedNode.type, 'folder');
    assert.equal(app.state.rootNode.children.length, 3);
    await app.jumpToEnteredPath();
    assert.equal(app.state.rootNode.children.length, 3);
});

test('path navigation waits for a pending folder scan and finds a file', async () => {
    const app = createApp();
    const root = {
        id: 'root', name: 'Root', nativePath: 'D:\\Root', type: 'folder', ext: '',
        children: [], rawChildren: [], depth: 1, scanned: false, parent: app.state.rootNode
    };
    app.state.rootNode.children = [root];
    app.layoutNodeHierarchy(app.state.rootNode, 0, 0, 1600, 900, 0);
    let finishScan;
    let reads = 0;
    app.setIpc({ invoke: async channel => {
        if (channel === 'fs:resolveTarget') return {
            success: true, path: 'D:\\Root\\sample.bin',
            ancestors: ['D:\\', 'D:\\Root', 'D:\\Root\\sample.bin'], isFile: true, exact: true
        };
        if (channel === 'fs:readDir') {
            reads++;
            return new Promise(resolve => { finishScan = resolve; });
        }
        throw new Error(`Unexpected IPC: ${channel}`);
    } });
    const scanning = app.triggerLazyFolderScan(root);
    app.document.getElementById('path-input').value = 'D:\\Root\\sample.bin';
    const jumping = app.jumpToEnteredPath();
    await new Promise(resolve => setImmediate(resolve));
    finishScan({ success: true, items: [{ name: 'sample.bin', path: 'D:\\Root\\sample.bin', type: 'file', ext: 'bin' }] });
    await Promise.all([scanning, jumping]);
    assert.equal(reads, 1);
    assert.equal(app.state.selectedNode.nativePath, 'D:\\Root\\sample.bin');
});

test('path navigation reports scan errors and can retry', async () => {
    const app = createApp();
    const root = {
        id: 'root', name: 'Root', nativePath: 'D:\\Root', type: 'folder', ext: '',
        children: [], rawChildren: [], depth: 1, scanned: false, parent: app.state.rootNode
    };
    app.state.rootNode.children = [root];
    app.layoutNodeHierarchy(app.state.rootNode, 0, 0, 1600, 900, 0);
    let fail = true;
    app.setIpc({ invoke: async (channel, value) => {
        if (channel === 'fs:resolveTarget') return {
            success: true, path: 'D:\\Root\\A',
            ancestors: ['D:\\', 'D:\\Root', 'D:\\Root\\A'], isFile: false, exact: true
        };
        if (channel === 'fs:readDir') {
            if (value === 'D:\\Root' && fail) return { success: false, error: 'access denied' };
            return { success: true, items: value === 'D:\\Root' ?
                [{ name: 'A', path: 'D:\\Root\\A', type: 'folder', ext: '' }] : [] };
        }
        throw new Error(`Unexpected IPC: ${channel}`);
    } });
    const input = app.document.getElementById('path-input');
    input.value = 'D:\\Root\\A';
    await app.jumpToEnteredPath();
    assert.match(app.document.getElementById('status-toast').textContent, /access denied/);
    assert.equal(app.state.selectedNode, null);
    fail = false;
    await app.jumpToEnteredPath();
    assert.equal(app.state.selectedNode.nativePath, 'D:\\Root\\A');
});

function makeNode(app, ext, width = 400) {
    const node = {
        id: ext, name: `test.${ext}`, type: 'file', ext,
        nativePath: `C:\\test.${ext}`, children: [], rawChildren: [],
        x: 100, y: 100, width, height: width * 9 / 16,
        depth: 1, parent: app.state.rootNode
    };
    app.state.rootNode.children = [node];
    return node;
}

test('status toast replaces and dismisses the latest message', () => {
    let nextId = 0;
    const timers = new Map();
    const app = createApp(new Map(), {
        setTimeout: (callback, delay) => { const id = ++nextId; timers.set(id, { callback, delay }); return id; },
        clearTimeout: id => timers.delete(id)
    });
    const toast = app.document.getElementById('status-toast');
    toast.classList.add('hidden');
    app.showStatus('first');
    const firstTimer = nextId;
    app.showStatus('second');
    assert.equal(toast.textContent, 'second');
    assert.equal(toast.classList.contains('hidden'), false);
    assert.equal(timers.has(firstTimer), false);
    assert.equal(timers.get(nextId).delay, 4000);
    timers.get(nextId).callback();
    assert.equal(toast.classList.contains('hidden'), true);
});

test('shortcut double-click navigates, reports errors and ignores stale resolutions', async () => {
    const app = createApp();
    const shortcut = makeNode(app, 'lnk');
    shortcut.contentLoaded = true;
    const destination = {
        id: 'destination', name: 'Destination', nativePath: 'C:\\Destination', type: 'folder', ext: '',
        children: [], rawChildren: [], scanned: true, depth: 1, parent: app.state.rootNode
    };
    app.state.rootNode.children.push(destination);
    app.layoutNodeHierarchy(app.state.rootNode, 0, 0, 1600, 900, 0);
    app.setupInteractionEvents();
    const event = { button: 0, clientX: shortcut.x + shortcut.width / 2, clientY: shortcut.y + shortcut.height / 2 };
    const handler = app.document.getElementById('viewport-canvas').events.dblclick;
    let resolveLink;
    let mode = 'success';
    let shortcutCalls = 0;
    app.setIpc({ invoke: async (channel, value) => {
        if (channel === 'fs:resolveShortcut') {
            shortcutCalls++;
            assert.equal(value.shortcutPath, shortcut.nativePath);
            if (mode === 'pending') return new Promise(resolve => { resolveLink = resolve; });
            return mode === 'error' ? { success: false, error: 'invalid link' } :
                { success: true, target: destination.nativePath };
        }
        if (channel === 'fs:resolveTarget') return {
            success: true, ancestors: ['C:\\', destination.nativePath], isFile: false, exact: true
        };
        throw new Error(`Unexpected IPC: ${channel}`);
    } });

    await handler(event);
    assert.equal(app.state.selectedNode, destination);
    assert.notEqual(app.state.transform.scale, 1);
    app.state.transform = { x: 0, y: 0, scale: 1 };
    await handler({ ...event, button: 2 });
    await handler({ button: 0, clientX: destination.x + 10, clientY: destination.y + 10 });
    assert.equal(shortcutCalls, 1);

    mode = 'error';
    await handler(event);
    assert.match(app.document.getElementById('status-toast').textContent, /invalid link/);

    mode = 'pending';
    const pending = handler(event);
    app.document.getElementById('path-input').value = destination.nativePath;
    await app.jumpToEnteredPath();
    resolveLink({ success: true, target: 'C:\\obsolete' });
    await pending;
    assert.equal(app.state.selectedNode, destination);
    assert.equal(app.document.getElementById('path-input').value, destination.nativePath);
});

test('shortcut navigation reads ZIP entry contents before resolving the target', async () => {
    const app = createApp();
    const shortcut = makeNode(app, 'lnk');
    delete shortcut.nativePath;
    shortcut.inArchive = true;
    shortcut.archivePath = 'folder/link.lnk';
    shortcut.archiveNode = { zipObject: { file: () => ({ async: async () => new Uint8Array([1, 2, 3]) }) } };
    shortcut.contentLoaded = true;
    const destination = {
        id: 'destination', name: 'Destination', nativePath: 'C:\\Destination', type: 'folder', ext: '',
        children: [], rawChildren: [], scanned: true, depth: 1, parent: app.state.rootNode
    };
    app.state.rootNode.children.push(destination);
    app.layoutNodeHierarchy(app.state.rootNode, 0, 0, 1600, 900, 0);
    app.setupInteractionEvents();
    app.setIpc({ invoke: async (channel, value) => {
        if (channel === 'fs:resolveShortcut') {
            assert.deepEqual([...value.data], [1, 2, 3]);
            return { success: true, target: destination.nativePath };
        }
        if (channel === 'fs:resolveTarget') return {
            success: true, ancestors: ['C:\\', destination.nativePath], isFile: false, exact: true
        };
        throw new Error(`Unexpected IPC: ${channel}`);
    } });
    await app.document.getElementById('viewport-canvas').events.dblclick({
        button: 0, clientX: shortcut.x + shortcut.width / 2, clientY: shortcut.y + shortcut.height / 2
    });
    assert.equal(app.state.selectedNode, destination);
});

test('Windows shortcut resolver validates targets and removes temporary shortcut contents', async () => {
    const path = require('node:path');
    const handlers = {};
    const link = path.resolve('test.lnk');
    const target = path.resolve('target.txt');
    const files = new Map();
    const directories = new Set();
    let linkTarget = target;
    const fakeFs = { promises: {
        mkdtemp: async prefix => { const dir = prefix + 'test'; directories.add(dir); return dir; },
        writeFile: async (name, data) => files.set(name, Buffer.from(data)),
        unlink: async name => { if (!files.delete(name)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
        rmdir: async name => directories.delete(name)
    } };
    const electron = {
        shell: { readShortcutLink: name => {
            if (name !== link) assert.deepEqual(files.get(name), Buffer.from([1, 2, 3]));
            if (linkTarget === null) throw new Error('broken link');
            return { target: linkTarget };
        } },
        app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), {
        require: name => name === 'electron' ? electron : name === 'fs' ? fakeFs : require(name),
        __dirname, process: { ...process, platform: 'win32' }, console, Buffer, TextDecoder, setTimeout, clearTimeout
    });
    const resolve = request => handlers['fs:resolveShortcut'](null, request);
    assert.equal((await resolve({ shortcutPath: link })).target, target);
    assert.equal((await resolve({ data: new Uint8Array([1, 2, 3]) })).target, target);
    assert.equal(files.size, 0);
    assert.equal(directories.size, 0);
    assert.equal((await resolve({ shortcutPath: 'relative.lnk' })).success, false);
    linkTarget = '';
    assert.equal((await resolve({ shortcutPath: link })).success, false);
    linkTarget = null;
    assert.match((await resolve({ data: new Uint8Array([1, 2, 3]) })).error, /broken link/);
    assert.equal(files.size, 0);
    assert.equal(directories.size, 0);
});

test('ZIP entries are laid out recursively after selection', async () => {
    const app = createApp();
    const node = makeNode(app, 'zip', 600);
    delete node.nativePath;
    node.fileObj = { arrayBuffer: async () => new ArrayBuffer(0) };
    await app.triggerLazyArchiveScan(node);
    const folder = node.children.find(child => child.name === 'nested');
    const deeper = folder.children[0];
    assert.equal(deeper.children[0].name, 'file.txt');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(deeper.children[0].content, 'content of nested/deeper/file.txt');
    assert.ok(deeper.width > 0);
    assert.equal(node.scannedArchive, true);
});

test('native ZIP scanner accepts an empty archive', async () => {
    const handlers = {};
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    const file = {
        async read(buffer) { eocd.copy(buffer); return { bytesRead: eocd.length }; },
        async close() {}
    };
    const electron = {
        app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
    };
    const nativeFs = { promises: { stat: async () => ({ size: eocd.length }), open: async () => file } };
    const sandbox = {
        require: name => name === 'electron' ? electron : name === 'fs' ? nativeFs : require(name),
        __dirname, process, console, Buffer, TextDecoder, setTimeout, clearTimeout
    };
    const main = fs.readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
    vm.runInNewContext(main, sandbox);
    const result = await handlers['fs:readZipStructure'](null, 'empty.zip');
    assert.equal(result.success, true);
    assert.equal(result.entries.length, 0);
});

test('native text preview returns undecoded bytes', async () => {
    const handlers = {};
    const bytes = Buffer.from([0x82, 0xa0]);
    const nativeFs = { promises: { open: async () => ({
        async read(buffer) { bytes.copy(buffer); return { bytesRead: bytes.length }; },
        async close() {}
    }) } };
    const electron = {
        app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
    };
    const sandbox = {
        require: name => name === 'electron' ? electron : name === 'fs' ? nativeFs : require(name),
        __dirname, process, console, Buffer, TextDecoder, setTimeout, clearTimeout
    };
    const main = fs.readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
    vm.runInNewContext(main, sandbox);
    const result = await handlers['fs:readFilePreview'](null, { filePath: 'test.txt' });
    assert.equal(result.success, true);
    assert.deepEqual(result.data, bytes);
});

test('Windows shortcut creation preserves existing files and cleans up on errors', async () => {
    const path = require('node:path');
    const handlers = {};
    const root = path.resolve('shortcut-test');
    const source = path.join(root, 'report.txt');
    const dest = path.join(root, 'destination');
    const existing = path.join(dest, 'report.txt - ショートカット.lnk');
    const files = new Map([[source, 'source'], [existing, 'keep']]);
    const directories = new Set([dest]);
    let tempCount = 0;
    let failWrite = false;
    const fakeFs = {
        constants: { COPYFILE_EXCL: 1 },
        promises: {
            stat: async name => {
                if (!files.has(name) && !directories.has(name)) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
                return { isDirectory: () => directories.has(name) };
            },
            mkdtemp: async prefix => {
                const name = `${prefix}${++tempCount}`;
                directories.add(name);
                return name;
            },
            copyFile: async (from, to, flags) => {
                assert.equal(flags, 1);
                if (files.has(to)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
                files.set(to, files.get(from));
            },
            unlink: async name => {
                if (!files.delete(name)) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
            },
            rmdir: async name => { directories.delete(name); }
        }
    };
    const electron = {
        shell: { writeShortcutLink: (name, details) => {
            assert.equal(details.target, source);
            if (failWrite) return false;
            files.set(name, `shortcut to ${details.target}`);
            return true;
        } },
        app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), {
        require: name => name === 'electron' ? electron : name === 'fs' ? fakeFs : require(name),
        __dirname, process: { ...process, platform: 'win32' }, console, Buffer, TextDecoder, setTimeout, clearTimeout
    });
    const create = srcPath => handlers['fs:createShortcut'](null, { srcPath, destDir: dest });
    const first = await create(source);
    const second = await create(source);
    assert.equal(first.shortcutPath, path.join(dest, 'report.txt - ショートカット (2).lnk'));
    assert.equal(second.shortcutPath, path.join(dest, 'report.txt - ショートカット (3).lnk'));
    assert.equal(files.get(existing), 'keep');
    assert.equal(files.get(first.shortcutPath), `shortcut to ${source}`);
    failWrite = true;
    assert.equal((await create(source)).success, false);
    assert.equal((await create(path.join(root, 'missing'))).success, false);
    assert.equal((await handlers['fs:createShortcut'](null, null)).success, false);
    assert.equal((await handlers['fs:createShortcut'](null, { srcPath: source, destDir: source })).success, false);
    assert.deepEqual([...directories], [dest]);
});

test('shortcut is created only on paste into the selected destination', async () => {
    const app = createApp(new Map(), { platform: 'win32' });
    const source = { id: 'src', name: 'source.txt', type: 'file', ext: 'txt',
        nativePath: 'C:\\source.txt', children: [], content: '', contentLoaded: true, depth: 1, parent: app.state.rootNode };
    const destination = { id: 'dest', name: 'dest', type: 'folder', ext: '',
        nativePath: 'C:\\dest', children: [], rawChildren: [], scanned: true, depth: 1, parent: app.state.rootNode };
    const destinationFile = { id: 'child', name: 'inside.bin', type: 'file', ext: 'bin',
        nativePath: 'C:\\dest\\inside.bin', children: [], depth: 2, parent: destination };
    destination.rawChildren = [destinationFile];
    app.state.rootNode.children = [source, destination];
    app.layoutNodeHierarchy(app.state.rootNode, 0, 0, 1600, 900, 0);
    const calls = [];
    let fail = false;
    app.setIpc({ invoke: async (channel, params) => {
        calls.push({ channel, params });
        if (channel === 'fs:createShortcut') return fail ? { success: false, error: 'access denied' } :
            { success: true, shortcutPath: 'C:\\dest\\source.txt - ショートカット.lnk' };
        if (channel === 'fs:readDir') return { success: true, items: [] };
        throw new Error(`Unexpected IPC: ${channel}`);
    } });
    app.state.selectedContextNode = source;
    app.showContextMenu(0, 0, source);
    assert.equal(app.document.getElementById('ctx-btn-shortcut').disabled, false);
    app.ctxCreateShortcut();
    assert.equal(app.state.clipboard.action, 'shortcut');
    assert.equal(calls.length, 0);

    app.state.selectedNode = source;
    app.state.selectedContextNode = destinationFile;
    await app.ctxPasteItem();
    assert.equal(calls[0].channel, 'fs:createShortcut');
    assert.equal(calls[0].params.srcPath, source.nativePath);
    assert.equal(calls[0].params.destDir, destination.nativePath);
    assert.equal(calls[1].channel, 'fs:readDir');
    assert.equal(app.state.clipboard.action, 'shortcut');
    assert.match(app.document.getElementById('status-toast').textContent, /作成しました/);

    fail = true;
    app.state.selectedContextNode = destination;
    await app.ctxPasteItem();
    assert.match(app.alerts.at(-1), /access denied/);
    assert.equal(calls.filter(call => call.channel === 'fs:readDir').length, 1);
    app.showContextMenu(0, 0, { inArchive: true, type: 'file' });
    assert.equal(app.document.getElementById('ctx-btn-shortcut').disabled, true);
    assert.equal(app.document.getElementById('ctx-btn-paste').disabled, 'true');
});

test('the Electron window uses the supplied ICO asset', () => {
    const path = require('node:path');
    let options;
    class BrowserWindow {
        constructor(value) { options = value; }
        on() {}
        once() {}
        setMenuBarVisibility() {}
        loadFile() {}
    }
    const electron = {
        BrowserWindow,
        app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle() {} }
    };
    const root = path.resolve(__dirname, '..');
    vm.runInNewContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8') + '\ncreateWindow();', {
        require: name => name === 'electron' ? electron : name === 'fs' ? { existsSync: () => false } : require(name),
        __dirname: root, process, console, Buffer, TextDecoder, setTimeout, clearTimeout
    });
    assert.equal(options.icon, path.join(root, 'assets', 'icon.ico'));
    const icon = fs.readFileSync(options.icon);
    assert.equal(icon.readUInt16LE(0), 0);
    assert.equal(icon.readUInt16LE(2), 1);
    assert.ok(icon.readUInt16LE(4) > 0);
});

test('Electron settings persist together without overwriting existing config', async () => {
    const handlers = {};
    let saved = JSON.stringify({ savedRoots: ['C:\\test'], windowState: { width: 900 } });
    const nativeFs = {
        existsSync: () => true,
        readFileSync: () => saved,
        writeFileSync: (path, data) => { saved = data; }
    };
    const electron = {
        app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
    };
    const sandbox = {
        require: name => name === 'electron' ? electron : name === 'fs' ? nativeFs : require(name),
        __dirname, process, console, Buffer, TextDecoder, setTimeout, clearTimeout
    };
    const main = fs.readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
    vm.runInNewContext(main, sandbox);
    const settings = { ignoreRulesText: '*.tmp', lodThresholds: { level2: 321, level3: 765 }, layoutDirection: 'vertical', zoomAcceleration: 0.6 };
    assert.equal((await handlers['store:saveSettings'](null, settings)).success, true);
    const config = (await handlers['store:getConfig']()).config;
    assert.equal(config.lodThresholds.level2, 321);
    assert.equal(config.lodThresholds.level3, 765);
    assert.equal(config.ignoreRulesText, '*.tmp');
    assert.equal(config.savedRoots[0], 'C:\\test');
    assert.equal(config.windowState.width, 900);
    assert.equal(config.layoutDirection, 'vertical');
    assert.equal(config.zoomAcceleration, 0.6);
    assert.equal((await handlers['store:saveSettings'](null, { ...settings, zoomAcceleration: 2 })).success, false);
    assert.equal((await handlers['store:getConfig']()).config.zoomAcceleration, 0.6);
    assert.equal((await handlers['store:saveVideoVolume'](null, 0.25)).success, true);
    assert.equal((await handlers['store:getConfig']()).config.videoVolume, 0.25);
    assert.equal((await handlers['store:saveVideoVolume'](null, 0)).success, true);
    assert.equal((await handlers['store:getConfig']()).config.videoVolume, 0);
    assert.equal((await handlers['store:saveVideoVolume'](null, 1.1)).success, false);
    assert.equal(JSON.parse(saved).savedRoots[0], 'C:\\test');
    assert.equal((await handlers['store:saveSettings'](null, {
        ignoreRulesText: '', lodThresholds: { level2: 800, level3: 700 }
    })).success, false);
    assert.equal(JSON.parse(saved).lodThresholds.level2, 321);
});

test('portable settings use the executable directory and survive a restart', async () => {
    const path = require('node:path');
    const root = path.resolve(__dirname, '..');
    const portableDir = path.resolve('portable-app');
    const executableDir = path.resolve('extracted-app');
    const files = new Map();
    const nativeFs = {
        existsSync: name => files.has(name),
        readFileSync: name => files.get(name),
        writeFileSync: (name, data) => files.set(name, data)
    };
    const start = (isPackaged, portableDirectory) => {
        const handlers = {};
        const electron = {
            app: { isPackaged, whenReady: () => ({ then() {} }), on() {} },
            ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
        };
        const env = { ...process.env };
        delete env.PORTABLE_EXECUTABLE_DIR;
        if (portableDirectory) env.PORTABLE_EXECUTABLE_DIR = portableDirectory;
        vm.runInNewContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), {
            require: name => name === 'electron' ? electron : name === 'fs' ? nativeFs : require(name),
            __dirname: root, process: { ...process, env, execPath: path.join(executableDir, 'app.exe') },
            console, Buffer, TextDecoder, setTimeout, clearTimeout
        });
        return handlers;
    };
    const portable = start(true, portableDir);
    assert.equal((await portable['store:saveVideoVolume'](null, 0.35)).success, true);
    assert.equal(files.has(path.join(portableDir, 'config.json')), true);
    assert.equal((await start(true, portableDir)['store:getConfig']()).config.videoVolume, 0.35);

    await start(true)['store:saveVideoVolume'](null, 0.5);
    assert.equal(files.has(path.join(executableDir, 'config.json')), true);
    await start(false, portableDir)['store:saveVideoVolume'](null, 0.75);
    assert.equal(files.has(path.join(root, 'config.json')), true);
});

test('native ZIP entry reader decompresses a UTF-8 entry and reports missing entries', async () => {
    const handlers = {};
    const name = Buffer.from('nested/日本語.txt');
    const data = Buffer.from('ZIP preview text');
    const compressed = require('node:zlib').deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(central.length + name.length, 12);
    eocd.writeUInt32LE(local.length + name.length + compressed.length, 16);
    const zip = Buffer.concat([local, name, compressed, central, name, eocd]);
    const yauzl = require('yauzl');
    const electron = {
        app: { isPackaged: false, whenReady: () => ({ then() {} }), on() {} },
        ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }
    };
    const sandbox = {
        require: module => module === 'electron' ? electron : module === 'yauzl'
            ? { open: (path, options, callback) => yauzl.fromBuffer(zip, options, callback) }
            : require(module),
        __dirname, process, console: { error() {} }, Buffer, TextDecoder, setTimeout, clearTimeout
    };
    const main = fs.readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
    vm.runInNewContext(main, sandbox);
    const result = await handlers['fs:readZipEntry'](null, { zipPath: 'test.zip', entryPath: name.toString() });
    assert.equal(result.success, true);
    assert.equal(result.data.toString(), data.toString());
    const missing = await handlers['fs:readZipEntry'](null, { zipPath: 'test.zip', entryPath: 'missing.txt' });
    assert.equal(missing.success, false);
    assert.match(missing.error, /not found/);
});

test('images use a small thumbnail at LOD2 and the original at LOD3', async () => {
    const app = createApp();
    const node = makeNode(app, 'png');
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(node.imageThumbnail.width, 160);
    assert.equal(node.imageThumbnail.height, 80);
    assert.equal(node.imgObj, undefined);
    node.width = 600;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(node.imgObj.naturalWidth, 800);
    assert.equal(app.getPreviewThreshold({ parent: { children: Array(100) } }), 240);
});

test('image preview remains visible while switching between LOD2 and LOD3', async () => {
    const loading = [];
    const app = createApp(new Map(), { loadImage: image => loading.push(image) });
    const node = makeNode(app, 'png');
    const drawn = [];
    app.context2d.drawImage = image => drawn.push(image);
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    loading[0].onload();
    await new Promise(resolve => setImmediate(resolve));
    const thumbnail = node.imageThumbnail;
    assert.ok(thumbnail);

    node.width = 550;
    node.height = node.width * 9 / 16;
    drawn.length = 0;
    app.renderScene();
    assert.ok(drawn.includes(thumbnail));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loading.length, 2);
    drawn.length = 0;
    app.renderScene();
    assert.ok(drawn.includes(thumbnail));

    loading[1].onload();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(node.imgObj, loading[1]);
    drawn.length = 0;
    app.renderScene();
    assert.ok(drawn.includes(node.imgObj));

    delete node.imageThumbnail;
    node.width = 400;
    node.height = node.width * 9 / 16;
    drawn.length = 0;
    app.renderScene();
    assert.ok(drawn.includes(node.imgObj));
    await new Promise(resolve => setImmediate(resolve));
    loading[2].onload();
    await new Promise(resolve => setImmediate(resolve));
});

test('failed LOD3 image loading keeps the thumbnail and displays the error', async () => {
    const loading = [];
    const app = createApp(new Map(), { loadImage: image => loading.push(image) });
    const node = makeNode(app, 'png');
    const drawn = [];
    const labels = [];
    app.context2d.drawImage = image => drawn.push(image);
    app.context2d.fillText = text => labels.push(text);
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    loading[0].onload();
    await new Promise(resolve => setImmediate(resolve));
    const thumbnail = node.imageThumbnail;
    node.width = 550;
    node.height = node.width * 9 / 16;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    loading[1].onerror();
    drawn.length = 0;
    labels.length = 0;
    app.renderScene();
    assert.ok(drawn.includes(thumbnail));
    assert.ok(labels.some(label => label.includes('IMAGE LOAD ERROR')));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loading.length, 2);
});

test('visible thumbnails are not repeatedly evicted when more than 50 are shown', async () => {
    const app = createApp();
    const nodes = Array.from({ length: 65 }, (_, i) => ({
        id: `img${i}`, name: `img${i}.png`, type: 'file', ext: 'png',
        nativePath: `C:\\img${i}.png`, children: [], x: 100, y: 100, width: 300, height: 169,
        depth: 1, parent: app.state.rootNode
    }));
    app.state.rootNode.children = nodes;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.getImageLoads(), 65);
    assert.ok(nodes.every(node => node.imageThumbnail));
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.getImageLoads(), 65);
    app.state.transform.x = 5000;
    app.renderScene();
    assert.ok(app.lruCacheList.length <= 50);
});

test('preview loads prioritize selection, then viewport center and reprioritize pending work', async () => {
    const app = createApp();
    const positions = [[0, 0], [100, 50], [450, 300], [300, 200], [700, 300], [900, 600], [20, 600]];
    const nodes = positions.map(([x, y], i) => ({
        id: `text${i}`, name: `text${i}.txt`, type: 'file', ext: 'txt',
        nativePath: `C:\\text${i}.txt`, children: [], x, y, width: 300, height: 169,
        depth: 1, parent: app.state.rootNode
    }));
    app.state.rootNode.children = nodes;
    app.state.selectedNode = nodes[5];
    const started = [];
    const pending = new Map();
    app.setIpc({ invoke: async (channel, options) => {
        assert.equal(channel, 'fs:readFilePreview');
        started.push(options.filePath);
        return new Promise(resolve => pending.set(options.filePath, resolve));
    } });
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, [nodes[5].nativePath, nodes[2].nativePath, nodes[3].nativePath, nodes[4].nativePath]);
    app.state.selectedNode = nodes[6];
    app.renderScene();
    pending.get(nodes[5].nativePath)({ success: true, data: new Uint8Array([65]) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(started[4], nodes[6].nativePath);
    app.state.transform.x = 5000;
    app.renderScene();
    for (const resolve of pending.values()) resolve({ success: true, data: new Uint8Array([65]) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(started.length, 5);
});

test('image decoding holds preview slots until the image is ready', async () => {
    const images = [];
    const app = createApp(new Map(), { loadImage: image => images.push(image) });
    const nodes = Array.from({ length: 5 }, (_, i) => ({
        id: `img${i}`, name: `img${i}.png`, type: 'file', ext: 'png',
        nativePath: `C:\\img${i}.png`, children: [], x: i * 100, y: 200,
        width: 300, height: 169, depth: 1, parent: app.state.rootNode
    }));
    app.state.rootNode.children = nodes;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(images.length, 3);
    app.state.selectedNode = nodes.find(node => !node.isImageLoading);
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(images.length, 4);
    images[0].onload();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(images.length, 5);
    app.state.transform.x = 5000;
    app.renderScene();
    images.slice(1).forEach(image => image.onload());
    await new Promise(resolve => setImmediate(resolve));
});

test('discarding an offscreen video releases its pending preview slot', async () => {
    const app = createApp(new Map(), { holdVideoLoad: true });
    const videos = Array.from({ length: 4 }, (_, i) => ({
        id: `video${i}`, name: `video${i}.webm`, type: 'file', ext: 'webm',
        nativePath: `C:\\video${i}.webm`, children: [], x: 400, y: 200,
        width: 300, height: 169, depth: 1, parent: app.state.rootNode
    }));
    const text = {
        id: 'text', name: 'text.txt', type: 'file', ext: 'txt',
        nativePath: 'C:\\text.txt', children: [], x: 0, y: 0,
        width: 300, height: 169, depth: 1, parent: app.state.rootNode
    };
    app.state.rootNode.children = [...videos, text];
    let textStarted = false;
    app.setIpc({ invoke: async channel => {
        assert.equal(channel, 'fs:readFilePreview');
        textStarted = true;
        return { success: true, data: new Uint8Array([65]) };
    } });
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(textStarted, false);
    videos.forEach(video => { video.x = 5000; });
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(textStarted, true);
});

test('wheel acceleration grows on continuous zoom and resets on pause or direction change', () => {
    const app = createApp();
    app.setupInteractionEvents();
    const wheel = app.document.getElementById('viewport-canvas').events.wheel;
    const spin = (deltaY, timeStamp, ctrlKey = false) => {
        const old = app.state.transform.scale;
        wheel({ deltaY, timeStamp, ctrlKey, clientX: 400, clientY: 300, preventDefault() {} });
        return app.state.transform.scale / old;
    };
    assert.ok(Math.abs(spin(-1, 0) - 1.15) < 1e-10);
    assert.ok(Math.abs(spin(-1, 100) - 1.15) < 1e-10);
    app.state.zoomAcceleration = 0.5;
    assert.ok(Math.abs(spin(-1, 1000) - 1.15) < 1e-10);
    assert.ok(Math.abs(spin(-1, 1100) - Math.pow(1.15, 1.5)) < 1e-10);
    assert.ok(Math.abs(spin(-1, 1200) - Math.pow(1.15, 2)) < 1e-10);
    assert.ok(Math.abs(spin(1, 1250) - 0.85) < 1e-10);
    assert.ok(Math.abs(spin(1, 1800) - 0.85) < 1e-10);
    assert.equal(spin(1, 1850, true), 1);
    assert.ok(Math.abs(spin(1, 1900) - 0.85) < 1e-10);
    app.state.transform.scale = 1e-8;
    assert.equal(spin(1, 1950), 1);
});

test('text encoding switches immediately for files and ZIP entries at both LODs', async () => {
    const app = createApp();
    const bytes = new Uint8Array([0x82, 0xa0]);
    const file = makeNode(app, 'txt', 300);
    delete file.nativePath;
    file.fileObj = new Blob([bytes]);
    await app.triggerLazyFileContentLoad(file);
    assert.notEqual(file.content, 'あ');
    app.setTextEncoding('shift_jis');
    assert.equal(file.content, 'あ');
    file.width = 600;
    app.setTextEncoding('utf-8');
    assert.notEqual(file.content, 'あ');
    const zipFile = makeNode(app, 'txt', 600);
    delete zipFile.nativePath;
    Object.assign(zipFile, {
        inArchive: true, archivePath: 'file.txt',
        archiveNode: { zipObject: { file: () => ({ async: async () => bytes }) } }
    });
    await app.triggerLazyFileContentLoad(zipFile);
    app.setTextEncoding('shift_jis');
    assert.equal(zipFile.content, 'あ');
});

test('ZIP image, video and PDF use the same preview sources as regular files', async () => {
    const app = createApp();
    const archive = {
        zipObject: { file: () => ({ async: async () => new Uint8Array([37, 80, 68, 70]) }) }
    };
    for (const [ext, mime] of [['png', 'image/png'], ['webm', 'video/webm']]) {
        const node = makeNode(app, ext);
        delete node.nativePath;
        Object.assign(node, { inArchive: true, archiveNode: archive, archivePath: `file.${ext}` });
        const source = await app.getMediaSource(node);
        assert.equal(source.objectUrl, true);
        assert.equal(app.objectUrlBlobs.at(-1).type, mime);
    }
    let pdfData;
    app.setPdfLib({
        getDocument: options => {
            pdfData = options.data;
            return { promise: Promise.resolve({
                numPages: 1,
                getPage: async () => ({
                    getViewport: () => ({ width: 100, height: 100 }),
                    render: () => ({ promise: Promise.resolve() })
                })
            }) };
        }
    });
    const pdf = makeNode(app, 'pdf', 100);
    delete pdf.nativePath;
    Object.assign(pdf, { inArchive: true, archiveNode: archive, archivePath: 'file.pdf' });
    await app.triggerLazyPdfLoad(pdf);
    assert.equal(new Uint8Array(pdfData)[0], 37);
    assert.ok(pdf.pdfPageCanvas);
});

test('LOD settings validate, persist and control both transitions', async () => {
    const storage = new Map();
    const app = createApp(storage);
    const get = id => app.document.getElementById(id);
    get('settings-ignore-input').value = '*.tmp';
    get('settings-lod2-input').value = '300';
    get('settings-lod3-input').value = '700';
    get('settings-zoom-acceleration').value = '0.5';
    get('settings-layout-vertical').checked = true;
    await app.saveSettingsRules();
    app.state.lodThresholds = { level2: 1, level3: 2 };
    app.loadSavedSettings();
    assert.equal(app.state.lodThresholds.level2, 300);
    assert.equal(app.state.lodThresholds.level3, 700);
    assert.equal(app.state.layoutDirection, 'vertical');
    assert.equal(app.state.zoomAcceleration, 0.5);
    const restarted = createApp(storage);
    restarted.loadSavedSettings();
    assert.equal(restarted.state.zoomAcceleration, 0.5);
    const node = makeNode(app, 'png', 299);
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(node.imageThumbnail, undefined);
    node.width = 300;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(node.imageThumbnail);
    node.width = 699;
    app.renderScene();
    assert.equal(node.imgObj, undefined);
    node.width = 700;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(node.imgObj);
    get('settings-lod2-input').value = '800';
    await app.saveSettingsRules();
    assert.equal(app.state.lodThresholds.level2, 300);
    assert.match(get('settings-error').textContent, /LOD/);
    get('settings-lod2-input').value = '300';
    get('settings-zoom-acceleration').value = '1.1';
    await app.saveSettingsRules();
    assert.equal(app.state.zoomAcceleration, 0.5);
    assert.match(get('settings-error').textContent, /加速度/);
});

test('panel layout fills rows or columns according to the saved setting', () => {
    const app = createApp();
    const root = app.state.rootNode;
    root.children = Array.from({ length: 6 }, (_, i) => ({
        id: String(i), name: String(i), type: 'file', ext: '', children: [], parent: root
    }));
    app.layoutNodeHierarchy(root, 0, 0, 1600, 900, 0);
    assert.equal(root.children[0].y, root.children[1].y);
    assert.ok(root.children[1].x > root.children[0].x);
    app.state.layoutDirection = 'vertical';
    app.layoutNodeHierarchy(root, 0, 0, 1600, 900, 0);
    assert.equal(root.children[0].x, root.children[1].x);
    assert.ok(root.children[1].y > root.children[0].y);
});

test('panel gaps scale with child size and remain within the folder at high densities', () => {
    const app = createApp();
    for (const direction of ['horizontal', 'vertical']) {
        app.state.layoutDirection = direction;
        for (const width of [1600, 0.00001]) {
            const height = width * 9 / 16;
            const epsilon = width * 1e-9;
            for (const count of [1, 2, 100, 4000]) {
                const folder = { type: 'folder', children: Array.from({ length: count }, (_, i) => ({
                    id: String(i), name: String(i).padStart(4, '0'), type: 'file', ext: '', children: []
                })) };
                app.layoutNodeHierarchy(folder, 0, 0, width, height, 1);
                const first = folder.children[0];
                assert.ok(first.width > 0 && first.height > 0);
                assert.ok(Math.abs(first.width / first.height - 16 / 9) < 1e-10);
                for (const child of folder.children) {
                    assert.ok(child.x >= -epsilon && child.y >= height * 0.13 - epsilon);
                    assert.ok(child.x + child.width <= width + epsilon);
                    assert.ok(child.y + child.height <= height + epsilon);
                }
                const right = folder.children.find(child => child.y === first.y && child.x > first.x);
                const below = folder.children.find(child => child.x === first.x && child.y > first.y);
                for (const gap of [
                    ...(right ? [right.x - first.x - first.width] : []),
                    ...(below ? [below.y - first.y - first.height] : [])
                ]) {
                    assert.ok(gap >= -epsilon && gap <= first.height * 0.1 + epsilon);
                }
                if (count > 1) assert.ok(right || below);
            }
        }
    }
});

test('small panel borders do not add a fixed-size visual gap', () => {
    const app = createApp();
    const node = makeNode(app, 'bin', 40);
    const strokes = [];
    app.context2d.strokeRect = (...args) => strokes.push(args);
    app.renderScene();
    assert.ok(strokes[0][0] - node.x <= node.height * 0.04 + 1e-10);
    node.width = 400;
    node.height = 225;
    strokes.length = 0;
    app.renderScene();
    assert.equal(strokes[0][0] - node.x, 2);
});

test('PDF page controls clamp and render the latest page after rapid clicks', async () => {
    const app = createApp();
    const node = makeNode(app, 'pdf', 600);
    node.currentPage = 1;
    node.totalPages = 3;
    node.cachedPageNum = 1;
    node.pdfPageCanvas = { width: 100, height: 100 };
    const pending = [];
    node.pdfDoc = { getPage: async page => ({
        getViewport: () => ({ width: 100, height: 100 }),
        render: () => ({ promise: new Promise(resolve => pending.push({ page, resolve })) })
    }) };
    const controls = app.getPdfControls(node.x, node.y + node.height * 0.18, node.width, node.height * 0.82);
    assert.equal(app.getPdfControlAtPosition(node, controls.previous.x + 1, controls.previous.y + 1), -1);
    assert.equal(app.getPdfControlAtPosition(node, controls.next.x + 1, controls.next.y + 1), 1);
    app.changePdfPage(node, -1);
    assert.equal(node.currentPage, 1);
    app.changePdfPage(node, 1);
    await new Promise(resolve => setImmediate(resolve));
    app.changePdfPage(node, 1);
    assert.equal(node.currentPage, 3);
    pending.find(item => item.page === 2).resolve();
    await new Promise(resolve => setImmediate(resolve));
    pending.find(item => item.page === 3).resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(node.cachedPageNum, 3);
    app.changePdfPage(node, 1);
    assert.equal(node.currentPage, 3);
});

test('Electron restores saved LOD settings at startup', async () => {
    const app = createApp();
    app.setIpc({ invoke: async channel => {
        assert.equal(channel, 'store:getConfig');
        return { success: true, config: { lodThresholds: { level2: 333, level3: 777 }, layoutDirection: 'vertical', zoomAcceleration: 0.7, savedRoots: [] } };
    } });
    await app.restoreSavedWorkspace();
    assert.equal(app.state.lodThresholds.level2, 333);
    assert.equal(app.state.lodThresholds.level3, 777);
    assert.equal(app.state.layoutDirection, 'vertical');
    assert.equal(app.state.zoomAcceleration, 0.7);
});

test('clicks select an icon-only folder instead of its hidden children', () => {
    const app = createApp();
    const folder = makeNode(app, 'folder', 200);
    Object.assign(folder, { type: 'folder', ext: '', scanned: true });
    const child = { ...makeNode(app, 'txt', 100), parent: folder, depth: 2, x: 120, y: 120 };
    folder.children = [child];
    app.state.rootNode.children = [folder];
    assert.equal(app.findNodeAtPosition(app.state.rootNode, 130, 130), folder);
    folder.width = 300;
    assert.equal(app.findNodeAtPosition(app.state.rootNode, 130, 130), child);
});

test('LOD2 plays muted on hover and LOD3 selected playback keeps its behavior', async () => {
    const app = createApp();
    const node = makeNode(app, 'webm');
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(node.videoThumbnail);
    assert.equal(node.videoObj.paused, true);
    app.state.mouse = { x: 200, y: 200 };
    app.renderScene();
    assert.equal(node.videoObj.paused, false);
    assert.equal(node.videoObj.muted, true);
    assert.equal(node.videoObj.loop, true);
    assert.equal(app.videoControlsForNode(node), null);
    app.state.selectedNode = node;
    node.videoUserPaused = true;
    app.renderScene();
    assert.equal(node.videoObj.paused, false);
    assert.equal(node.videoObj.muted, true);
    app.state.mouse = { x: -1, y: -1 };
    app.renderScene();
    assert.equal(node.videoObj.paused, true);
    await new Promise(resolve => setImmediate(resolve));
    app.state.selectedNode = null;
    node.videoUserPaused = false;
    node.width = 600;
    node.height = 337.5;
    app.renderScene();
    assert.equal(node.videoObj.paused, true);
    app.state.mouse = { x: 200, y: 200 };
    app.renderScene();
    assert.equal(node.videoObj.paused, false);
    assert.equal(node.videoObj.muted, true);
    app.state.mouse = { x: -1, y: -1 };
    app.state.selectedNode = node;
    app.renderScene();
    assert.equal(node.videoObj.paused, false);
    assert.equal(node.videoObj.muted, false);
    app.state.selectedNode = null;
    app.renderScene();
    assert.equal(node.videoObj.paused, true);
    app.state.transform.x = 5000;
    app.renderScene();
    assert.equal(node.videoObj, null);
});

test('volume is shared across videos and restored after a new session', async () => {
    const storage = new Map();
    const app = createApp(storage);
    app.setupInteractionEvents();
    const node = makeNode(app, 'webm', 600);
    app.state.selectedNode = node;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    const canvas = app.document.getElementById('viewport-canvas');
    const volume = app.videoControlsForNode(node).volume;
    const x = volume.x + volume.width * 0.3;
    const y = volume.y + 5;
    canvas.events.mousedown({ button: 0, clientX: x, clientY: y, preventDefault() {} });
    app.window.events.mouseup({ clientX: x, clientY: y });
    assert.ok(Math.abs(app.state.videoVolume - 0.3) < 1e-10);
    const second = makeNode(app, 'mp4', 600);
    app.state.selectedNode = second;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(Math.abs(second.videoObj.volume - 0.3) < 1e-10);
    const restarted = createApp(storage);
    restarted.loadSavedSettings();
    assert.ok(Math.abs(restarted.state.videoVolume - 0.3) < 1e-10);
    storage.set('fractal_video_volume', '0');
    const muted = createApp(storage);
    muted.loadSavedSettings();
    assert.equal(muted.state.videoVolume, 0);
});

test('a late config response does not overwrite a new volume', async () => {
    const app = createApp();
    let resolveConfig;
    const config = new Promise(resolve => { resolveConfig = resolve; });
    const savedVolumes = [];
    app.setIpc({ invoke: async (channel, value) => {
        if (channel === 'store:getConfig') return config;
        if (channel === 'store:saveVideoVolume') {
            savedVolumes.push(value);
            return { success: true };
        }
        throw new Error(`Unexpected IPC: ${channel}`);
    } });
    const restoring = app.restoreSavedWorkspace();
    app.setupInteractionEvents();
    const node = makeNode(app, 'webm', 600);
    app.state.selectedNode = node;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    const volume = app.videoControlsForNode(node).volume;
    const x = volume.x + volume.width * 0.4;
    app.document.getElementById('viewport-canvas').events.mousedown({
        button: 0, clientX: x, clientY: volume.y + 5, preventDefault() {}
    });
    app.window.events.mouseup({ clientX: x, clientY: volume.y + 5 });
    resolveConfig({ success: true, config: { videoVolume: 0.8, savedRoots: [] } });
    await restoring;
    assert.ok(Math.abs(app.state.videoVolume - 0.4) < 1e-10);
    assert.ok(Math.abs(savedVolumes[0] - 0.4) < 1e-10);
});

test('sidebar resizes with pointer and keyboard within viewport bounds', () => {
    const app = createApp();
    app.setupInteractionEvents();
    const resizer = app.document.getElementById('sidebar-resizer');
    const sidebar = app.document.getElementById('left-sidebar');
    resizer.events.pointerdown({ button: 0, pointerId: 1, clientX: 320, preventDefault() {} });
    resizer.events.pointermove({ pointerId: 1, clientX: 500 });
    assert.equal(sidebar.style.width, '500px');
    resizer.events.pointermove({ pointerId: 1, clientX: 2000 });
    assert.equal(sidebar.style.width, '900px');
    resizer.events.pointerup({ pointerId: 1 });
    resizer.events.pointermove({ pointerId: 1, clientX: 200 });
    assert.equal(sidebar.style.width, '900px');
    resizer.events.keydown({ key: 'ArrowLeft', preventDefault() {} });
    assert.equal(sidebar.style.width, '890px');
    app.window.innerWidth = 800;
    app.window.events.resize();
    assert.equal(sidebar.style.width, '600px');
});

test('selected video controls pause, seek and adjust volume without panning', async () => {
    const app = createApp();
    app.setupInteractionEvents();
    const node = makeNode(app, 'webm', 600);
    app.state.selectedNode = node;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    const canvas = app.document.getElementById('viewport-canvas');
    const controls = app.videoControlsForNode(node);
    const down = (x, y) => canvas.events.mousedown({ button: 0, clientX: x, clientY: y, preventDefault() {} });
    const move = x => app.window.events.mousemove({ clientX: x, clientY: controls.seek.y + 5, target: canvas });
    const up = x => app.window.events.mouseup({ clientX: x, clientY: controls.seek.y + 5 });
    down(controls.play.x + 5, controls.play.y + 5);
    assert.equal(node.videoObj.paused, true);
    app.renderScene();
    assert.equal(node.videoObj.paused, true);
    assert.equal(app.state.hasActiveVideoPlaying, false);
    down(controls.seek.x + controls.seek.width / 2, controls.seek.y + 5);
    move(controls.seek.x + controls.seek.width);
    up(controls.seek.x + controls.seek.width);
    assert.equal(node.videoObj.currentTime, 100);
    down(controls.volume.x + controls.volume.width / 4, controls.volume.y + 5);
    up(controls.volume.x + controls.volume.width / 4);
    assert.equal(node.videoObj.volume, 0.25);
    assert.equal(app.state.transform.x, 0);
    node.videoObj.readyState = 1;
    down(controls.play.x + 5, controls.play.y + 5);
    assert.equal(node.videoUserPaused, false);
    node.videoObj.readyState = 2;
    node.videoObj.onseeked();
    assert.equal(node.videoObj.paused, false);
    app.state.transform.x = 5000;
    app.renderScene();
    assert.equal(node.videoObj, null);
    app.state.transform.x = 0;
    app.renderScene();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(node.videoObj.currentTime, 100);
    assert.equal(node.videoObj.volume, 0.25);
    node.videoObj.onended();
    assert.equal(node.videoUserPaused, true);
    app.state.selectedNode = null;
    assert.equal(app.videoControlsForNode(node), null);
});
