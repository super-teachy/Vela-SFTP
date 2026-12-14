const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

let backendProcess;
let mainWindow;
let bluetoothChooserOpen = false;
let backendLaunchError;
let closingForBackend = false;
let desktopServerPort;

function getLanAddress() {
  const addresses = Object.values(os.networkInterfaces())
    .flatMap((interfaces) => interfaces || [])
    .filter((entry) => entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.'));
  const privateAddress = addresses.find((entry) => {
    const [first, second] = entry.address.split('.').map(Number);
    return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
  });
  return privateAddress?.address || addresses[0]?.address || '127.0.0.1';
}

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not find a local port for Vela SFTP.'));
        return;
      }

      const port = address.port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function isBackendReady(port) {
  return new Promise((resolve) => {
    const request = http.get(
      { hostname: '127.0.0.1', port, path: '/api/health', timeout: 1000 },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      }
    );
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

async function waitForBackend(port) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (backendLaunchError) throw backendLaunchError;
    if (backendProcess.exitCode !== null) {
      throw new Error(`The Vela service stopped unexpectedly (exit ${backendProcess.exitCode}).`);
    }
    if (await isBackendReady(port)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('The Vela service did not start in time.');
}

function installBluetoothChooser(window) {
  window.webContents.on('select-bluetooth-device', (event, devices, callback) => {
    event.preventDefault();
    if (bluetoothChooserOpen || devices.length === 0) return;

    bluetoothChooserOpen = true;
    const choices = devices.slice(0, 8);
    const buttons = choices.map((device, index) => {
      const name = device.deviceName?.trim() || `Bluetooth device ${index + 1}`;
      return name.slice(0, 60);
    });
    buttons.push('Cancel');

    dialog
      .showMessageBox(window, {
        type: 'question',
        title: 'Choose a nearby Bluetooth device',
        message: 'Select the Vela device you want to connect to.',
        buttons,
        cancelId: buttons.length - 1,
        defaultId: 0,
      })
      .then(({ response }) => {
        if (response < choices.length) callback(choices[response].deviceId);
        else callback('');
      })
      .finally(() => {
        bluetoothChooserOpen = false;
      });
  });
}

async function startDesktopApp() {
  const port = await findAvailablePort();
  desktopServerPort = port;
  const appPath = app.getAppPath();
  const serverPath = path.join(appPath, 'desktop-dist', 'server.mjs');

  backendProcess = spawn(process.execPath, [serverPath], {
    cwd: process.resourcesPath,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(port),
      VELA_WEB_DIST_DIR: path.join(appPath, 'dist'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  backendProcess.on('error', (error) => {
    backendLaunchError = error;
  });
  backendProcess.stdout.on('data', (data) => console.log(data.toString().trim()));
  backendProcess.stderr.on('data', (data) => console.error(data.toString().trim()));

  await waitForBackend(port);

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 900,
    minHeight: 650,
    title: 'Vela SFTP',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  installBluetoothChooser(mainWindow);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  const localOrigin = `http://localhost:${port}/`;
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(localOrigin)) return;
    event.preventDefault();
    if (url.startsWith('https://')) void shell.openExternal(url);
  });
  await mainWindow.loadURL(localOrigin);
}

app.whenReady().then(() => {
  ipcMain.handle('desktop:get-network-url', () => `http://${getLanAddress()}:${desktopServerPort}/`);

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl = details.requestingUrl || webContents.getURL();
    let isLocalApp = false;
    try {
      const hostname = new URL(requestingUrl).hostname;
      isLocalApp = hostname === '127.0.0.1' || hostname === 'localhost';
    } catch {
      isLocalApp = false;
    }
    const allowedPermission =
      permission === 'bluetooth' ||
      (permission === 'media' && details.mediaTypes?.includes('video'));
    callback(isLocalApp && allowedPermission);
  });

  return startDesktopApp().catch(async (error) => {
    console.error('Could not start Vela SFTP:', error);
    await dialog.showMessageBox({
      type: 'error',
      title: 'Vela SFTP could not start',
      message: error.message,
      buttons: ['OK'],
    });
    app.quit();
  });
});

app.on('before-quit', (event) => {
  if (!backendProcess?.pid || backendProcess.exitCode !== null || closingForBackend) return;
  event.preventDefault();
  closingForBackend = true;
  backendProcess.once('exit', () => app.quit());
  backendProcess.kill();
});

app.on('window-all-closed', () => {
  app.quit();
});
