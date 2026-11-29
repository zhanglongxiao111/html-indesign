// 极简 ZIP 读取（只读、无依赖）：IDML 是标准 OCF ZIP 包。
// 只支持「存储」(0) 与「deflate」(8) 两种压缩方式，足够覆盖 InDesign 与 indd-utils 产物。

const zlib = require('node:zlib');

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('readZipEntries requires a Buffer');
  const eocd = findEndOfCentralDirectory(buffer);
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw zipError('ZIP_CENTRAL_DIRECTORY_INVALID', `Invalid central directory entry at ${offset}`);
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    if (offset + 46 + nameLength + extraLength + commentLength > buffer.length) {
      throw zipError('ZIP_CENTRAL_DIRECTORY_INVALID', `Truncated central directory entry at ${offset}`);
    }
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.set(name, { name, method, compressedSize, uncompressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntry(buffer, entry) {
  const offset = entry.localOffset;
  if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== LOCAL_SIGNATURE) {
    throw zipError('ZIP_LOCAL_HEADER_INVALID', `Invalid local header for ${entry.name}`);
  }
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const start = offset + 30 + nameLength + extraLength;
  if (start + entry.compressedSize > buffer.length) {
    throw zipError('ZIP_ENTRY_TRUNCATED', `Truncated entry data for ${entry.name}`);
  }
  const data = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) return zlib.inflateRawSync(data);
  throw zipError('ZIP_METHOD_UNSUPPORTED', `Unsupported compression method ${entry.method} for ${entry.name}`);
}

function findEndOfCentralDirectory(buffer) {
  const min = Math.max(0, buffer.length - 0xffff - 22);
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  throw zipError('ZIP_NOT_FOUND', 'Not a ZIP archive (end of central directory missing)');
}

function zipError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

module.exports = {
  readZipEntries,
  readZipEntry,
};
