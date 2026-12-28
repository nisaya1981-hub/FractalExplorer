const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

if (!process.env.FRACTAL_TEST_USER_DATA || !process.env.FRACTAL_TEST_VIDEO) {
    throw new Error('Set FRACTAL_TEST_USER_DATA and FRACTAL_TEST_VIDEO');
}
app.setPath('userData', process.env.FRACTAL_TEST_USER_DATA);
app.commandLine.appendSwitch('disable-gpu');
let savedVolume = 0.7;
ipcMain.handle('store:getConfig', () => ({ success: true, config: { savedRoots: [], videoVolume: savedVolume } }));
ipcMain.handle('store:saveVideoVolume', (event, volume) => {
    savedVolume = volume;
    return { success: true };
});

app.whenReady().then(async () => {
    let exitCode = 0;
    const win = new BrowserWindow({
        show: false,
        width: 1200,
        height: 900,
        webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false }
    });
    try {
        await win.loadFile(path.join(__dirname, '..', 'index.html'));
        const videoPath = JSON.stringify(process.env.FRACTAL_TEST_VIDEO);
        const result = await win.webContents.executeJavaScript(`(async () => {
            const node = { id: 'video', name: 'test.webm', type: 'file', ext: 'webm',
                nativePath: ${videoPath}, children: [], x: 350, y: 160, width: 400,
                height: 225, depth: 1, parent: state.rootNode };
            state.rootNode.children = [node];
            state.mouse = { x: -1, y: -1 };
            state.transform = { x: 0, y: 0, scale: 1 };
            renderScene();
            async function waitFor(predicate) {
                for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 50));
                if (!predicate()) throw new Error(JSON.stringify({
                    error: node.videoError, paused: node.videoObj && node.videoObj.paused,
                    ended: node.videoObj && node.videoObj.ended, userPaused: node.videoUserPaused,
                    pending: node.videoPlayPending, selected: state.selectedNode === node,
                    position: node.videoObj && node.videoObj.currentTime, transform: state.transform
                }));
            }
            await waitFor(() => state.videoVolume === 0.7 && node.videoObj && node.videoObj.readyState >= 2);
            const still = node.videoObj.paused;
            state.mouse = { x: 400, y: 200 };
            renderScene();
            await waitFor(() => !node.videoObj.paused);
            const lod2Preview = node.videoObj.muted && node.videoObj.loop;
            state.mouse = { x: -1, y: -1 };
            renderScene();
            const lod2Stopped = node.videoObj.paused;
            node.width = 600;
            node.height = 337.5;
            state.selectedNode = node;
            renderScene();
            await waitFor(() => !node.videoObj.paused && !node.videoObj.muted);
            const restoredVolume = node.videoObj.volume;
            const controls = videoControlsForNode(node);
            function click(rect, ratio) {
                const x = rect.x + rect.width * ratio, y = rect.y + rect.height / 2;
                canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: x, clientY: y, bubbles: true }));
                window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: x, clientY: y, bubbles: true }));
            }
            click(controls.play, 0.5);
            const paused = node.videoObj.paused;
            click(controls.seek, 0.4);
            await waitFor(() => Math.abs(node.videoObj.currentTime - node.videoObj.duration * 0.4) < 0.1);
            const seek = node.videoObj.currentTime / node.videoObj.duration;
            click(controls.volume, 0.25);
            const volume = node.videoObj.volume;
            const pan = state.transform.x;
            const beforeResume = { paused: node.videoUserPaused, drag: !!state.videoControlDrag };
            click(controls.play, 0.5);
            if (node.videoUserPaused) throw new Error('Resume click did not toggle: ' + JSON.stringify({
                beforeResume, control: videoControlAt(node, controls.play.x + controls.play.width / 2, controls.play.y + controls.play.height / 2),
                found: findNodeAtPosition(state.rootNode, controls.play.x + controls.play.width / 2, controls.play.y + controls.play.height / 2) === node,
                ready: node.videoObj.readyState
            }));
            await waitFor(() => !node.videoObj.paused);
            const resumed = !node.videoObj.paused;
            node.videoObj.currentTime = Math.max(0, node.videoObj.duration - 0.1);
            await waitFor(() => node.videoUserPaused && node.videoObj.ended);
            click(controls.play, 0.5);
            await waitFor(() => !node.videoObj.paused && node.videoObj.currentTime < node.videoObj.duration - 0.1);
            return { still, lod2Preview, lod2Stopped, restoredVolume, paused, seek, volume, pan, resumed, replayed: !node.videoObj.paused };
        })()`);
        await win.loadFile(path.join(__dirname, '..', 'index.html'));
        const reloadVolume = await win.webContents.executeJavaScript(`(async () => {
            for (let i = 0; i < 100 && state.videoVolume === 1; i++) await new Promise(resolve => setTimeout(resolve, 50));
            return state.videoVolume;
        })()`);
        result.reloadVolume = reloadVolume;
        console.log(JSON.stringify(result));
        if (!result.still || !result.lod2Preview || !result.lod2Stopped || result.restoredVolume !== 0.7 ||
            !result.paused || Math.abs(result.seek - 0.4) > 0.1 ||
            Math.abs(result.volume - 0.25) > 0.01 || Math.abs(result.reloadVolume - result.volume) > 0.001 ||
            result.pan !== 0 || !result.resumed || !result.replayed) exitCode = 1;
    } catch (error) {
        console.error(error);
        exitCode = 1;
    } finally {
        app.exit(exitCode);
    }
});
