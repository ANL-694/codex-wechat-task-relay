'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const viewerUrl = pathToFileURL(path.join(__dirname, 'live-qr-viewer.html')).href;
const viewerProcess = spawn(
  'rundll32.exe',
  ['url.dll,FileProtocolHandler', viewerUrl],
  { detached: true, stdio: 'ignore', windowsHide: true },
);

viewerProcess.unref();
console.log('已在默认浏览器打开实时二维码窗口。');
