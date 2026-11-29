const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { diffSnapshots } = require('../../src/adapters/idml/audit/snapshot-diff');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const AUDIT_SCRIPT = path.join(REPO_ROOT, 'scripts', 'audit-idml-snapshot-diff.js');

function snapshot(overrides = {}) {
  return {
    metadata: { exportedAt: 'now', sourceDocument: 'a.idml' },
    pages: [{
      id: '1',
      index: 0,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      items: [
        { id: '201', type: 'TextFrame', bounds: { x: 10, y: 20, width: 100, height: 50 }, textStyle: { fillColor: '#ffffff', pointSize: 24 } },
        { id: '202', type: 'Rectangle', bounds: { x: 0, y: 0, width: 5, height: 5 }, placedAsset: { name: 'a.jpg', preview: 'p1.png' } },
      ],
    }],
    styles: { paragraphStyles: [{ name: '[基本段落]', css: 'a' }] },
    ...overrides,
  };
}

test('identical snapshots pass and ignore metadata and previews', () => {
  const expected = snapshot();
  const actual = snapshot({ metadata: { exportedAt: 'later' } });
  actual.pages[0].items[1].placedAsset.preview = null;
  const report = diffSnapshots(expected, actual);
  assert.equal(report.ok, true);
  assert.equal(report.summary.rate, 1);
  assert.ok(!Object.keys(report.byField).some((field) => field.startsWith('metadata')));
});

test('numbers within tolerance match, outside tolerance fail with samples', () => {
  const actual = snapshot();
  actual.pages[0].items[0].bounds.x = 10.005;
  actual.pages[0].items[0].bounds.y = 21;
  const report = diffSnapshots(snapshot(), actual);
  assert.equal(report.ok, false);
  assert.equal(report.byField['pages[].items[].bounds.x'].rate, 1);
  const y = report.byField['pages[].items[].bounds.y'];
  assert.equal(y.matched, 1);
  assert.equal(y.compared, 2);
  assert.deepEqual(y.samples[0], { path: 'pages["1"].items["201"].bounds.y', expected: 20, actual: 21 });
});

test('items pair by id regardless of order and report missing and extra', () => {
  const actual = snapshot();
  actual.pages[0].items.reverse();
  actual.pages[0].items[0].id = '999';
  const report = diffSnapshots(snapshot(), actual);
  assert.deepEqual(report.missing, ['pages["1"].items["202"]']);
  assert.deepEqual(report.extra, ['pages["1"].items["999"]']);
});

test('color tolerance compares hex channels', () => {
  const actual = snapshot();
  actual.pages[0].items[0].textStyle.fillColor = '#fdfefe';
  assert.equal(diffSnapshots(snapshot(), actual).ok, false);
  assert.equal(diffSnapshots(snapshot(), actual, { colorChannelTolerance: 2 }).ok, true);
});

test('styles pair by name', () => {
  const actual = snapshot();
  actual.styles.paragraphStyles[0].css = 'b';
  const report = diffSnapshots(snapshot(), actual);
  assert.equal(report.byField['styles.paragraphStyles[].css'].matched, 0);
});

test('numbers inside strings compare with tolerance', () => {
  const expected = snapshot();
  expected.styles.paragraphStyles[0].css = 'border:0.28346456692913pt solid #000000';
  const actual = snapshot();
  actual.styles.paragraphStyles[0].css = 'border:0.2834645669291339pt solid #000000';
  assert.equal(diffSnapshots(expected, actual).ok, true);
});

test('fonts missing on the golden machine are tolerated and counted', () => {
  const expected = snapshot();
  Object.assign(expected.pages[0].items[0].textStyle, { fontFamily: null, css: 'font-size:24px; color:#ffffff' });
  const actual = snapshot();
  Object.assign(actual.pages[0].items[0].textStyle, {
    fontFamily: 'Source Han Serif SC',
    css: 'font-family:"Source Han Serif SC", Arial, sans-serif; font-weight:700; font-size:24px; color:#ffffff',
  });
  const report = diffSnapshots(expected, actual);
  assert.equal(report.ok, true);
  assert.equal(report.summary.toleratedMissingFonts, 2);
  assert.equal(diffSnapshots(expected, actual, { missingFontTolerance: false }).ok, false);
});

test('audit-idml-snapshot-diff invalid-input 必须 fail', () => {
  assert.throws(() => diffSnapshots(null, {}), (error) => error && error.code === 'INVALID_INPUT');
  assert.throws(() => diffSnapshots({}, 'invalid'), (error) => error && error.code === 'INVALID_INPUT');
  const missingArgs = spawnSync(process.execPath, [AUDIT_SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.notEqual(missingArgs.status, 0);
  const badPath = spawnSync(
    process.execPath,
    [AUDIT_SCRIPT, '--expected', 'nonexistent-expected.json', '--actual', 'nonexistent-actual.json'],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.notEqual(badPath.status, 0);
});
