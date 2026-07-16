'use strict';

const fs = require('node:fs');
const QRCode = require('qrcode-terminal/vendor/QRCode');
const QRErrorCorrectLevel = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');

function makeCrcTable() {
  const table = new Uint32Array(256);

  for (let index = 0; index < 256; index += 1) {
    let value = index;

    for (let bit = 0; bit < 8; bit += 1) {
      value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    }

    table[index] = value >>> 0;
  }

  return table;
}

const CRC_TABLE = makeCrcTable();

function crc32(buffer) {
  let value = 0xffffffff;

  for (const byte of buffer) {
    value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  }

  return (value ^ 0xffffffff) >>> 0;
}

function pngChunk(type, content) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(content.length);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, content])));
  return Buffer.concat([length, typeBuffer, content, checksum]);
}

function writeLoginQrPng(value, outputPath) {
  const code = new QRCode(-1, QRErrorCorrectLevel.L);
  code.addData(value);
  code.make();

  const quietZone = 4;
  const scale = 16;
  const moduleCount = code.getModuleCount();
  const modulesWithQuietZone = moduleCount + quietZone * 2;
  const width = modulesWithQuietZone * scale;
  const height = width;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  let offset = 0;

  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0;
    offset += 1;
    const row = Math.floor(y / scale) - quietZone;

    for (let x = 0; x < width; x += 1) {
      const column = Math.floor(x / scale) - quietZone;
      const black =
        row >= 0 && row < moduleCount && column >= 0 && column < moduleCount && code.modules[row][column];
      const color = black ? 0 : 255;
      raw[offset] = color;
      raw[offset + 1] = color;
      raw[offset + 2] = color;
      raw[offset + 3] = 255;
      offset += 4;
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const image = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', require('node:zlib').deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  fs.writeFileSync(outputPath, image);
}

module.exports = {
  writeLoginQrPng,
};
