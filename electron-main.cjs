const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

// 🗄️ SQLite local store (fast read mirror for the renderer)
const { initSqlite } = require('./electron-sqlite.cjs');
initSqlite();

console.log("ELECTRON BOOTING...");

function createWindow() {
    console.log("Creating Browser Window...");
    const win = new BrowserWindow({
        width: 1300,
        height: 900,
        show: true,
        title: "ACCPRO ELITE",
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            plugins: true // Chromium's built-in PDF viewer — renders the invoice preview offline
        }
    });

    // 🚀 SOFT UPDATE SYSTEM: Check for external 'accpro_update' folder next to the .exe
    const exeDir = path.dirname(app.getPath('exe'));
    const updatePath = path.join(exeDir, 'accpro_update', 'index.html');
    const builtInPath = path.join(__dirname, 'dist', 'index.html');

    if (fs.existsSync(updatePath)) {
        console.log("🔥 LOADING UPDATE FROM:", updatePath);
        win.loadFile(updatePath).catch(err => {
            dialog.showErrorBox("Update Load Error", "Failed to load update: " + err.message);
            win.loadFile(builtInPath); // Fallback
        });
    } else if (fs.existsSync(builtInPath)) {
        win.loadFile(builtInPath);
    } else {
        const rootIndex = path.join(__dirname, 'index.html');
        if (fs.existsSync(rootIndex)) {
            win.loadFile(rootIndex);
        } else {
            dialog.showErrorBox("Missing Files", "Application files not found.");
        }
    }

    win.webContents.on('did-fail-load', (e, code, desc) => {
        console.error("Content failed to load:", code, desc);
    });

    // 🐞 Forward renderer console messages to the main terminal (debug aid)
    win.webContents.on('console-message', (event, levelOrDetails, messageOrUndefined) => {
        try {
            let lvl = levelOrDetails;
            let msg = messageOrUndefined;
            if (levelOrDetails && typeof levelOrDetails === 'object') {
                lvl = levelOrDetails.level;
                msg = levelOrDetails.message;
            }
            const prefix = `[RENDERER:${lvl}]`;
            // Only forward sync / sqlite / error-relevant logs to avoid spam
            if (msg && !(
                msg.includes('[SYNC]') ||
                msg.includes('[SQLITE]') ||
                msg.includes('[sqlite]') ||
                msg.includes('[LIVE]') ||
                msg.includes('[rxfs]') ||
                msg.includes('ERROR') ||
                msg.includes('error') ||
                msg.includes('Failed')
            )) return;
            console.log(prefix, msg);
        } catch (e) { /* ignore */ }
    });

    // ⛔ Block Alt+ArrowLeft/Right (browser back/forward) and forward as page-nav for report pagination
    win.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.alt && (input.key === 'ArrowLeft' || input.key === 'ArrowRight')) {
            event.preventDefault();
            win.webContents.send('accpro:page-nav', { dir: input.key === 'ArrowLeft' ? -1 : 1 });
        }
    });
}

// 📂 IPC HANDLERS
ipcMain.handle('get-system-info', () => {
    const interfaces = os.networkInterfaces();
    const addresses = [];
    for (const k in interfaces) {
        for (const k2 in interfaces[k]) {
            const address = interfaces[k][k2];
            if (address.family === 'IPv4' && !address.internal) {
                addresses.push(address.address);
            }
        }
    }
    return {
        hostname: os.hostname(),
        platform: os.platform(),
        ip: addresses[0] || '127.0.0.1'
    };
});

ipcMain.handle('get-data-path', () => app.getPath('userData'));

ipcMain.handle('select-folder', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
        properties: ['openDirectory', 'createDirectory']
    });
    return canceled ? null : filePaths[0];
});

ipcMain.handle('restart-app', () => {
    app.relaunch();
    app.exit();
});

app.whenReady().then(() => {
    console.log("App Ready!");
    try {
        const configPath = path.join(app.getPath('appData'), 'accpro-config.json');
        if (fs.existsSync(configPath)) {
            const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
            if (config.userDataPath) app.setPath('userData', config.userDataPath);
        }
    } catch (e) {
        console.error("Config Path Error:", e);
    }

    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
}).catch(err => {
    dialog.showErrorBox("Fatal Startup Error", String(err));
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});
