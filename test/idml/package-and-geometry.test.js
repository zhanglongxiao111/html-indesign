const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { parseXml, childElements, textContent } = require('../../src/adapters/idml/package/xml-parser');
const { readZipEntries, readZipEntry } = require('../../src/adapters/idml/package/zip-reader');
const { parseMatrix, multiply, invert, transformPoint } = require('../../src/adapters/idml/reader/geometry');
const { selfToId } = require('../../src/adapters/idml/reader/snapshot-builder');

test('xml parser reads elements, attributes, entities, CDATA and skips comments', () => {
  const root = parseXml('<?xml version="1.0"?><!-- c --><Root a="x &amp; y"><Item Self="u1"/>t&#x4e2d;<![CDATA[<raw>]]></Root>');
  assert.equal(root.name, 'Root');
  assert.equal(root.attrs.a, 'x & y');
  assert.equal(childElements(root, 'Item')[0].attrs.Self, 'u1');
  assert.equal(textContent(root), 't中<raw>');
});

test('xml parser reports broken parts with a code', () => {
  assert.throws(() => parseXml('<A><B></A>'), (error) => error.code === 'IDML_XML_PARSE_ERROR');
  assert.throws(() => parseXml('<A>'), (error) => error.code === 'IDML_XML_PARSE_ERROR');
});

test('zip reader reads stored and deflated entries', () => {
  const zip = buildZip([
    { name: 'a.txt', data: Buffer.from('stored'), method: 0 },
    { name: 'b.txt', data: Buffer.from('deflated deflated deflated'), method: 8 },
  ]);
  const entries = readZipEntries(zip);
  assert.deepEqual([...entries.keys()], ['a.txt', 'b.txt']);
  assert.equal(readZipEntry(zip, entries.get('a.txt')).toString(), 'stored');
  assert.equal(readZipEntry(zip, entries.get('b.txt')).toString(), 'deflated deflated deflated');
});

test('matrix helpers compose, invert and map points like IDML ItemTransform', () => {
  const page = parseMatrix('1 0 0 1 -960 -540');
  const item = parseMatrix('1 0 0 1 -955 -535');
  assert.deepEqual(transformPoint(multiply(invert(page), item), 0, 0), { x: 5, y: 5 });
  const rotated = parseMatrix('0 1 -1 0 10 0');
  const point = transformPoint(rotated, 1, 0);
  assert.ok(Math.abs(point.x - 10) < 1e-9 && Math.abs(point.y - 1) < 1e-9);
});

test('IDML Self ids map to InDesign numeric ids', () => {
  assert.equal(selfToId('u10d9'), '4313');
  assert.equal(selfToId('d'), 'd');
});

function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const body = file.method === 8 ? zlib.deflateRawSync(file.data) : file.data;
    const name = Buffer.from(file.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(file.method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(file.method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, eocd]);
}
