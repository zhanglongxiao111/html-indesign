const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const { convertIdmlToPreviewHtml } = require('../../src/reverse-pipeline/idml-preview');
const { assertSafePreviewOutput } = require('../../src/writers/html/idml-preview-writer');
const { fontWeightFor } = require('../../src/adapters/idml/reader/text');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CLI_SCRIPT = path.join(REPO_ROOT, 'scripts', 'cli.js');
const DIRECT_SCRIPT = path.join(REPO_ROOT, 'scripts', 'idml-to-html.js');

function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const raw = Buffer.isBuffer(file.data) ? file.data : Buffer.from(String(file.data), 'utf8');
    const method = file.method === 0 ? 0 : 8;
    const body = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const name = Buffer.from(file.name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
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

function rectPath(x0, y0, x1, y1) {
  return [
    '<Properties><PathGeometry><GeometryPathType PathOpen="false"><PathPointArray>',
    `<PathPointType Anchor="${x0} ${y0}" LeftDirection="${x0} ${y0}" RightDirection="${x0} ${y0}"/>`,
    `<PathPointType Anchor="${x0} ${y1}" LeftDirection="${x0} ${y1}" RightDirection="${x0} ${y1}"/>`,
    `<PathPointType Anchor="${x1} ${y1}" LeftDirection="${x1} ${y1}" RightDirection="${x1} ${y1}"/>`,
    `<PathPointType Anchor="${x1} ${y0}" LeftDirection="${x1} ${y0}" RightDirection="${x1} ${y0}"/>`,
    '</PathPointArray></GeometryPathType></PathGeometry></Properties>',
  ].join('');
}

function makeRichSyntheticIdml({
  includeWarnings = false,
  brokenSecondSpread = false,
  xssPayload = false,
} = {}) {
  const headlineText = xssPayload
    ? '建筑方案 &lt;script&gt;alert(1)&lt;/script&gt; one = 2 onload=x'
    : '建筑方案汇报 · 总体规划 one = 2';
  const uncUri = 'file://fileserver.internal/nonexistent-drive/项目A/render%2001.jpg';
  const fontsXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Fonts xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <FontFamily Self="di1" Name="微软雅黑"><Font Self="di1f1" FontFamily="微软雅黑" FontStyleName="Regular"/></FontFamily>',
    includeWarnings
      ? '  <FontFamily Self="di2" Name="CustomBrandFont"><Font Self="di2f1" FontFamily="CustomBrandFont" FontStyleName="Regular"/></FontFamily>'
      : '',
    '</idPkg:Fonts>',
  ].join('\n');

  const graphicXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Graphic xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Color Self="Color/Black" Model="Process" Space="RGB" ColorValue="0 0 0"/>',
    '  <Color Self="Color/Brand" Model="Process" Space="RGB" ColorValue="20 50 74"/>',
    '</idPkg:Graphic>',
  ].join('\n');

  const stylesXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Styles xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <RootParagraphStyleGroup Self="rps">',
    '    <ParagraphStyle Self="ParagraphStyle/Body" Name="Body" PointSize="18" FillColor="Color/Brand">',
    '      <Properties><AppliedFont type="string">微软雅黑</AppliedFont></Properties>',
    '    </ParagraphStyle>',
    '  </RootParagraphStyleGroup>',
    '  <RootCharacterStyleGroup Self="rcs">',
    '    <CharacterStyle Self="CharacterStyle/$ID/[No character style]" Name="$ID/[No character style]"/>',
    '  </RootCharacterStyleGroup>',
    '  <RootObjectStyleGroup Self="ros">',
    '    <ObjectStyle Self="ObjectStyle/$ID/[None]" Name="$ID/[None]"/>',
    '  </RootObjectStyleGroup>',
    '</idPkg:Styles>',
  ].join('\n');

  // 母版：页内页脚 u100、可被覆盖标题 u101、粘贴板外便签 u102（应被过滤）
  const masterSpreadXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:MasterSpread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <MasterSpread Self="ub6" Name="A-母版" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="ub7" Name="A" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '    <TextFrame Self="u100" ParentStory="um1" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(40, 560, 300, 585)}`,
    '    </TextFrame>',
    '    <TextFrame Self="u101" ParentStory="um2" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(40, 20, 300, 50)}`,
    '    </TextFrame>',
    '    <TextFrame Self="u102" ParentStory="um3" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(900, 20, 1100, 80)}`,
    '    </TextFrame>',
    '  </MasterSpread>',
    '</idPkg:MasterSpread>',
  ].join('\n');

  // 第 1 跨页（含第 1 页与第 2 页对页）：
  // - 第 1 页：应用母版 ub6 且覆盖 u101 -> u201；含编组 u210（内含文本框 u211 与裁切图框 u212）；含表格 u220
  // - 第 2 页：若 includeWarnings，含未映射字体、缺失字体、DropShadow 特效、串接续框
  const spread1Xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Spread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Spread Self="us1" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="up1" Name="I" AppliedMaster="ub6" OverrideList="u101 u201" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '    <Page Self="up2" Name="II" AppliedMaster="ub6" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 800 0"/>',
    '    <TextFrame Self="u201" ParentStory="us_title" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(40, 20, 500, 70)}`,
    '    </TextFrame>',
    '    <Group Self="u210" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    '      <Rectangle Self="u212" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `        ${rectPath(40, 100, 440, 300)}`,
    // 图片原始外框宽 800、高 400，平移到 ( -100, 50 ) 相对 (40, 100) 的图框：
    // contentBounds = x: -60, y: 50, w: 600, h: 300 => leftPct = (-60-40)/400 = -25%, topPct = (50-100)/200 = -25%, widthPct = 150%, heightPct = 150%
    '        <Image Self="u213" ImageTypeName="$ID/JPEG" ItemTransform="1 0 0 1 -60 50">',
    '          <Properties><GraphicBounds Left="0" Top="0" Right="600" Bottom="300"/></Properties>',
    `          <Link Self="u214" LinkResourceURI="${uncUri}" StoredState="Normal"/>`,
    '        </Image>',
    '      </Rectangle>',
    '      <TextFrame Self="u211" ParentStory="us_caption" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `        ${rectPath(40, 310, 440, 350)}`,
    '      </TextFrame>',
    '    </Group>',
    '    <TextFrame Self="u220" ParentStory="us_table" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(460, 100, 760, 260)}`,
    '    </TextFrame>',
    // 第 2 页内容（x 位于 800..1600）
    `    <TextFrame Self="u230" ParentStory="us_p2"${includeWarnings ? ' NextTextFrame="u231"' : ''} ItemLayer="ul1" ItemTransform="1 0 0 1 800 0">`,
    `      ${rectPath(40, 40, 400, 120)}`,
    includeWarnings
      ? '      <TransparencySetting><DropShadowSetting Mode="Drop"/></TransparencySetting>'
      : '',
    '    </TextFrame>',
    includeWarnings
      ? [
        '    <TextFrame Self="u231" ParentStory="us_p2" PreviousTextFrame="u230" ItemLayer="ul1" ItemTransform="1 0 0 1 800 0">',
        `      ${rectPath(40, 150, 400, 230)}`,
        '    </TextFrame>',
      ].join('\n')
      : '',
    '  </Spread>',
    '</idPkg:Spread>',
  ].join('\n');

  const spread2Xml = brokenSecondSpread
    ? '<idPkg:Spread><Spread Self="us2"><Page Self="up3" Broken'
    : [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<idPkg:Spread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
      '  <Spread Self="us2" ItemTransform="1 0 0 1 0 0">',
      '    <Page Self="up3" Name="3" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
      '  </Spread>',
      '</idPkg:Spread>',
    ].join('\n');

  const story = (self, content, extraAttrs = '', fontOverride = null) => [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    `  <Story Self="${self}">`,
    '    <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body">',
    `      <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/$ID/[No character style]"${extraAttrs}>`,
    fontOverride ? `        <Properties><AppliedFont type="string">${fontOverride}</AppliedFont></Properties>` : '',
    `        <Content>${content}</Content>`,
    '      </CharacterStyleRange>',
    '    </ParagraphStyleRange>',
    '  </Story>',
    '</idPkg:Story>',
  ].join('\n');

  const tableStoryXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Story Self="us_table">',
    '    <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body">',
    '      <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/$ID/[No character style]">',
    '        <Table Self="ut1" BodyRowCount="1" ColumnCount="2" HeaderRowCount="0" FooterRowCount="0">',
    '          <Row Self="ut1r0" SingleRowHeight="32"/>',
    '          <Column Self="ut1c0" SingleColumnWidth="140"/>',
    '          <Column Self="ut1c1" SingleColumnWidth="140"/>',
    '          <Cell Self="ut1_0_0" Name="0:0" RowSpan="1" ColumnSpan="1"><ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body"><CharacterStyleRange><Content>指标</Content></CharacterStyleRange></ParagraphStyleRange></Cell>',
    '          <Cell Self="ut1_1_0" Name="1:0" RowSpan="1" ColumnSpan="1"><ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body"><CharacterStyleRange><Content>12000㎡</Content></CharacterStyleRange></ParagraphStyleRange></Cell>',
    '        </Table>',
    '      </CharacterStyleRange>',
    '    </ParagraphStyleRange>',
    '  </Story>',
    '</idPkg:Story>',
  ].join('\n');

  const preferencesXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Preferences xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <TextFramePreference TextColumnCount="1"/>',
    '</idPkg:Preferences>',
  ].join('\n');

  const designmapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging" Self="d" Name="demo.indd">',
    '  <Layer Self="ul1" Name="图层 1" Visible="true" Printable="true"/>',
    '  <idPkg:Fonts src="Resources/Fonts.xml"/>',
    '  <idPkg:Graphic src="Resources/Graphic.xml"/>',
    '  <idPkg:Styles src="Resources/Styles.xml"/>',
    '  <idPkg:Preferences src="Resources/Preferences.xml"/>',
    '  <idPkg:MasterSpread src="MasterSpreads/MasterSpread_ub6.xml"/>',
    '  <idPkg:Spread src="Spreads/Spread_us1.xml"/>',
    '  <idPkg:Spread src="Spreads/Spread_us2.xml"/>',
    '  <idPkg:Story src="Stories/Story_um1.xml"/>',
    '  <idPkg:Story src="Stories/Story_um2.xml"/>',
    '  <idPkg:Story src="Stories/Story_um3.xml"/>',
    '  <idPkg:Story src="Stories/Story_us_title.xml"/>',
    '  <idPkg:Story src="Stories/Story_us_caption.xml"/>',
    '  <idPkg:Story src="Stories/Story_us_table.xml"/>',
    '  <idPkg:Story src="Stories/Story_us_p2.xml"/>',
    '</Document>',
  ].join('\n');

  return buildZip([
    { name: 'mimetype', data: 'application/vnd.adobe.indesign-idml-package', method: 0 },
    { name: 'designmap.xml', data: designmapXml },
    { name: 'Resources/Fonts.xml', data: fontsXml },
    { name: 'Resources/Graphic.xml', data: graphicXml },
    { name: 'Resources/Styles.xml', data: stylesXml },
    { name: 'Resources/Preferences.xml', data: preferencesXml },
    { name: 'MasterSpreads/MasterSpread_ub6.xml', data: masterSpreadXml },
    { name: 'Spreads/Spread_us1.xml', data: spread1Xml },
    { name: 'Spreads/Spread_us2.xml', data: spread2Xml },
    { name: 'Stories/Story_um1.xml', data: story('um1', 'SA Architects · 页脚') },
    { name: 'Stories/Story_um2.xml', data: story('um2', '母版默认标题（被第1页覆盖）') },
    { name: 'Stories/Story_um3.xml', data: story('um3', '母版粘贴板备注（不应渲染）') },
    { name: 'Stories/Story_us_title.xml', data: story('us_title', headlineText) },
    { name: 'Stories/Story_us_caption.xml', data: story('us_caption', '组内图片说明') },
    { name: 'Stories/Story_us_table.xml', data: tableStoryXml },
    {
      name: 'Stories/Story_us_p2.xml',
      data: includeWarnings
        ? story('us_p2', '第二页串接文字', '', 'CustomBrandFont')
        : story('us_p2', '第二页正文'),
    },
  ]);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'html-indesign-idml-preview-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('convertIdmlToPreviewHtml renders spreads, masters, overrides, flattened groups, tables, relative crop and verbatim LinkResourceURI', () => {
  withTempDir((tmp) => {
    const outDir = path.join(tmp, 'out');
    const result = convertIdmlToPreviewHtml({
      inputBuffer: makeRichSyntheticIdml(),
      outDir,
      converterVersion: '0.2.17',
    });

    assert.equal(result.ok, true);
    assert.equal(result.status, 'ok');
    assert.equal(result.exitCode, 0);
    assert.equal(result.counts.pages, 3);
    assert.equal(result.counts.spreads, 2);
    assert.equal(result.counts.assetSlots, 1);

    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.converterVersion, '0.2.17');
    assert.equal(manifest.status, 'ok');
    assert.deepEqual(manifest.spreads.map((s) => s.pageNos), [[1, 2], [3]]);
    assert.deepEqual(manifest.pages.map((p) => ({ pageNo: p.pageNo, pageLabel: p.pageLabel })), [
      { pageNo: 1, pageLabel: 'I' },
      { pageNo: 2, pageLabel: 'II' },
      { pageNo: 3, pageLabel: '3' },
    ]);

    // 验证分辨率无关的相对裁切比例与原样 UNC 链接（无外链文件访问）
    const slot = manifest.assetSlots[0];
    assert.equal(slot.slotId, 'p1-s1');
    assert.equal(slot.pageNo, 1);
    assert.equal(slot.linkResourceUri, 'file://fileserver.internal/nonexistent-drive/项目A/render%2001.jpg');
    assert.equal(slot.fileName, 'render 01.jpg');
    assert.deepEqual(slot.placementPct, { leftPct: -25, topPct: -25, widthPct: 150, heightPct: 150 });
    assert.deepEqual(slot.crop, { leftPct: 16.6667, topPct: 16.6667, widthPct: 66.6667, heightPct: 66.6667 });

    const page1 = fs.readFileSync(path.join(outDir, 'pages', '1.html'), 'utf8');
    // 母版页脚 u100 出现且带 data-source="master"
    assert.match(page1, /data-source="master"/);
    assert.match(page1, /SA Architects · 页脚/);
    // 被 OverrideList 覆盖的母版标题 u101 不应出现；页面覆盖副本 u201 应出现
    assert.doesNotMatch(page1, /母版默认标题（被第1页覆盖）/);
    assert.match(page1, /建筑方案汇报 · 总体规划 one = 2/);
    // 母版粘贴板外对象 u102 不应出现
    assert.doesNotMatch(page1, /母版粘贴板备注/);
    // Group 展平后的文字与图框占位都应出现，且 img src 留空
    assert.match(page1, /组内图片说明/);
    assert.match(page1, /<img class="id-asset-slot-img" src="" /);
    assert.match(page1, /left:-25%;top:-25%;width:150%;height:150%/);
    // 原生表格出现
    assert.match(page1, /<table /);
    assert.match(page1, /12000㎡/);

    // 第 2 页未覆盖母版标题 u101，应从母版继承呈现
    const page2 = fs.readFileSync(path.join(outDir, 'pages', '2.html'), 'utf8');
    assert.match(page2, /母版默认标题（被第1页覆盖）/);
  });
});

test('partial failure (broken XML spread + unsupported effect + unmapped font + threaded continuation) exits 2 and writes healthy pages', () => {
  withTempDir((tmp) => {
    const idmlPath = path.join(tmp, 'partial.idml');
    const outDir = path.join(tmp, 'out');
    fs.writeFileSync(idmlPath, makeRichSyntheticIdml({ includeWarnings: true, brokenSecondSpread: true }));

    const proc = spawnSync(process.execPath, [CLI_SCRIPT, 'idml-to-html', '--input', idmlPath, '--out', outDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(proc.status, 2);
    const payload = JSON.parse(proc.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.status, 'partial');
    assert.equal(payload.exitCode, 2);
    assert.equal(payload.counts.pages, 2);

    const warningCodes = payload.warnings.map((w) => w.code);
    assert.ok(warningCodes.includes('IDML_PART_XML_INVALID'), `missing IDML_PART_XML_INVALID in ${warningCodes}`);
    assert.ok(warningCodes.includes('IDML_EFFECT_UNSUPPORTED'), `missing IDML_EFFECT_UNSUPPORTED in ${warningCodes}`);
    assert.ok(warningCodes.includes('IDML_FONT_UNMAPPED'), `missing IDML_FONT_UNMAPPED in ${warningCodes}`);
    assert.ok(warningCodes.includes('IDML_THREADED_TEXT_APPROXIMATED'), `missing IDML_THREADED_TEXT_APPROXIMATED in ${warningCodes}`);

    // 串接续框 u231 的文本必须被去重（第 2 页中「第二页串接文字」只能出现 1 次）
    const page2 = fs.readFileSync(path.join(outDir, 'pages', '2.html'), 'utf8');
    const matches = page2.match(/第二页串接文字/g) || [];
    assert.equal(matches.length, 1);
  });
});

test('fatal errors exit 1 with structured JSON on stdout', () => {
  withTempDir((tmp) => {
    const notZip = path.join(tmp, 'broken.idml');
    fs.writeFileSync(notZip, 'this is not a zip file');
    const outDir = path.join(tmp, 'out');

    const badZip = spawnSync(process.execPath, [DIRECT_SCRIPT, '--input', notZip, '--out', outDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(badZip.status, 1);
    const badZipJson = JSON.parse(badZip.stdout);
    assert.equal(badZipJson.ok, false);
    assert.equal(badZipJson.status, 'error');
    assert.equal(badZipJson.error.code, 'ZIP_NOT_FOUND');

    const missing = spawnSync(process.execPath, [DIRECT_SCRIPT, '--input', path.join(tmp, 'missing.idml'), '--out', outDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(missing.status, 1);
    assert.equal(JSON.parse(missing.stdout).error.code, 'IDML_INPUT_NOT_FOUND');

    const unknownCmd = spawnSync(process.execPath, [CLI_SCRIPT, 'unknown-subcmd'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(unknownCmd.status, 1);
    assert.equal(JSON.parse(unknownCmd.stdout).error.code, 'UNKNOWN_COMMAND');
  });
});

test('output is byte-for-byte deterministic across repeated runs and contains no wall-clock fields in manifest', () => {
  withTempDir((tmp) => {
    const idmlPath = path.join(tmp, 'det.idml');
    fs.writeFileSync(idmlPath, makeRichSyntheticIdml({ includeWarnings: true }));
    const outA = path.join(tmp, 'run-a');
    const outB = path.join(tmp, 'run-b');

    const a = convertIdmlToPreviewHtml({ inputPath: idmlPath, outDir: outA, converterVersion: '0.2.17' });
    const b = convertIdmlToPreviewHtml({ inputPath: idmlPath, outDir: outB, converterVersion: '0.2.17' });
    assert.equal(a.inputSha256, b.inputSha256);

    for (const rel of ['manifest.json', 'styles.css', 'pages/1.html', 'pages/2.html', 'pages/3.html']) {
      assert.equal(sha256File(path.join(outA, rel)), sha256File(path.join(outB, rel)), `mismatch on ${rel}`);
    }
    const manifestText = fs.readFileSync(path.join(outA, 'manifest.json'), 'utf8');
    assert.doesNotMatch(manifestText, /durationMs|exportedAt|timestamp/);
    assert.equal(manifestText.includes(outA), false);
  });
});

test('security gate escapes XSS payloads in text and blocks unsafe HTML/CSS output', () => {
  withTempDir((tmp) => {
    const outDir = path.join(tmp, 'xss');
    const res = convertIdmlToPreviewHtml({
      inputBuffer: makeRichSyntheticIdml({ xssPayload: true }),
      outDir,
      converterVersion: '0.2.17',
    });
    assert.equal(res.ok, true);
    const page1 = fs.readFileSync(path.join(outDir, 'pages', '1.html'), 'utf8');
    assert.doesNotMatch(page1, /<script/i);
    assert.match(page1, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  });

  assert.throws(
    () => assertSafePreviewOutput('', [{ pageNo: 1, html: '<section><script>alert(1)</script></section>' }]),
    (err) => err && err.code === 'IDML_PREVIEW_UNSAFE_OUTPUT',
  );
  assert.throws(
    () => assertSafePreviewOutput('', [{ pageNo: 1, html: '<section><p onclick="alert(1)">hi</p></section>' }]),
    (err) => err && err.code === 'IDML_PREVIEW_UNSAFE_OUTPUT',
  );
  assert.throws(
    () => assertSafePreviewOutput('', [{ pageNo: 1, html: '<section><img src="https://evil.example/x.png"></section>' }]),
    (err) => err && err.code === 'IDML_PREVIEW_UNSAFE_OUTPUT',
  );
  assert.throws(
    () => assertSafePreviewOutput('body { background: url(https://evil.example/a.png); }', [{ pageNo: 1, html: '<section></section>' }]),
    (err) => err && err.code === 'IDML_PREVIEW_UNSAFE_OUTPUT',
  );
});

test('idml-to-html CLI loads zero node_modules at runtime (Docker zero-browser guarantee)', () => {
  withTempDir((tmp) => {
    const idmlPath = path.join(tmp, 'zero.idml');
    const outDir = path.join(tmp, 'out');
    fs.writeFileSync(idmlPath, makeRichSyntheticIdml());
    const probe = [
      "const { runIdmlToHtmlCli } = require('./scripts/idml-to-html');",
      `const code = runIdmlToHtmlCli(['--input', ${JSON.stringify(idmlPath)}, '--out', ${JSON.stringify(outDir)}]);`,
      "const thirdParty = Object.keys(require.cache).filter((k) => k.includes('node_modules'));",
      "process.stderr.write(JSON.stringify({ code, thirdParty }));",
    ].join('\n');
    const proc = spawnSync(process.execPath, ['-e', probe], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(proc.status, 0, proc.stderr);
    const report = JSON.parse(proc.stderr);
    assert.equal(report.code, 0);
    assert.deepEqual(report.thirdParty, []);
  });
});

test('fontWeightFor matches Semibold/SemiBold/Demi variants before general Bold', () => {
  assert.equal(fontWeightFor('Semibold'), '600');
  assert.equal(fontWeightFor('SemiBold Italic'), '600');
  assert.equal(fontWeightFor('Semi Bold'), '600');
  assert.equal(fontWeightFor('DemiBold'), '600');
  assert.equal(fontWeightFor('Bold'), '700');
  assert.equal(fontWeightFor('Bold Italic'), '700');
  assert.equal(fontWeightFor('Black'), '900');
});

test('facing-page opening single right-hand page selects right master page and group compositing propagates with warning', () => {
  const designmapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging" Self="d" Name="facing.indd">',
    '  <Layer Self="ul1" Name="图层 1" Visible="true" Printable="true"/>',
    '  <idPkg:Fonts src="Resources/Fonts.xml"/>',
    '  <idPkg:Graphic src="Resources/Graphic.xml"/>',
    '  <idPkg:Styles src="Resources/Styles.xml"/>',
    '  <idPkg:Preferences src="Resources/Preferences.xml"/>',
    '  <idPkg:MasterSpread src="MasterSpreads/MasterSpread_ub6.xml"/>',
    '  <idPkg:Spread src="Spreads/Spread_us1.xml"/>',
    '  <idPkg:Story src="Stories/Story_ml.xml"/>',
    '  <idPkg:Story src="Stories/Story_mr.xml"/>',
    '  <idPkg:Story src="Stories/Story_g1.xml"/>',
    '</Document>',
  ].join('\n');

  const preferencesXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Preferences xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <DocumentPreference FacingPages="true"/>',
    '  <TextFramePreference TextColumnCount="1"/>',
    '</idPkg:Preferences>',
  ].join('\n');

  const fontsXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Fonts xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <FontFamily Self="di1" Name="微软雅黑"><Font Self="di1f1" FontFamily="微软雅黑" FontStyleName="Regular"/></FontFamily>',
    '</idPkg:Fonts>',
  ].join('\n');

  const graphicXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Graphic xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Color Self="Color/Black" Model="Process" Space="RGB" ColorValue="0 0 0"/>',
    '  <Color Self="Color/Brand" Model="Process" Space="RGB" ColorValue="20 50 74"/>',
    '</idPkg:Graphic>',
  ].join('\n');

  const stylesXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Styles xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <RootParagraphStyleGroup Self="rps">',
    '    <ParagraphStyle Self="ParagraphStyle/Body" Name="Body" PointSize="14" FillColor="Color/Black">',
    '      <Properties><AppliedFont type="string">微软雅黑</AppliedFont></Properties>',
    '    </ParagraphStyle>',
    '  </RootParagraphStyleGroup>',
    '  <RootCharacterStyleGroup Self="rcs"/>',
    '  <RootObjectStyleGroup Self="ros"/>',
    '</idPkg:Styles>',
  ].join('\n');

  // 两页对开母版：左页 [-600..0] 写「左页母版」，右页 [0..600] 写「右页母版」
  const masterSpreadXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:MasterSpread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <MasterSpread Self="ub6" Name="A-对开母版" BindingLocation="1" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="ub7" Name="A" GeometricBounds="0 0 800 600" ItemTransform="1 0 0 1 -600 0"/>',
    '    <Page Self="ub8" Name="A" GeometricBounds="0 0 800 600" ItemTransform="1 0 0 1 0 0"/>',
    '    <TextFrame Self="u100" ParentStory="ml" ItemLayer="ul1" ItemTransform="1 0 0 1 -600 0">',
    `      ${rectPath(20, 20, 200, 50)}`,
    '    </TextFrame>',
    '    <TextFrame Self="u101" ParentStory="mr" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(20, 20, 200, 50)}`,
    '    </TextFrame>',
    '  </MasterSpread>',
    '</idPkg:MasterSpread>',
  ].join('\n');

  // 开篇第 1 跨页仅有 1 个右页（BindingLocation="0", 位于 x=[0..600]），含一个 opacity=20 + Multiply 的双子项编组
  const spread1Xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Spread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Spread Self="us1" BindingLocation="0" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="up1" Name="1" AppliedMaster="ub6" GeometricBounds="0 0 800 600" ItemTransform="1 0 0 1 0 0"/>',
    '    <Group Self="u200" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    '      <TransparencySetting><BlendingSetting Opacity="20" BlendMode="Multiply"/></TransparencySetting>',
    '      <Rectangle Self="u201" FillColor="Color/Brand" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `        ${rectPath(40, 100, 240, 220)}`,
    '      </Rectangle>',
    '      <TextFrame Self="u202" ParentStory="g1" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `        ${rectPath(40, 240, 240, 290)}`,
    '      </TextFrame>',
    '    </Group>',
    '  </Spread>',
    '</idPkg:Spread>',
  ].join('\n');

  const mkStory = (self, txt) => [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    `  <Story Self="${self}"><ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body"><CharacterStyleRange><Content>${txt}</Content></CharacterStyleRange></ParagraphStyleRange></Story>`,
    '</idPkg:Story>',
  ].join('\n');

  const zip = buildZip([
    { name: 'mimetype', data: 'application/vnd.adobe.indesign-idml-package', method: 0 },
    { name: 'designmap.xml', data: designmapXml },
    { name: 'Resources/Fonts.xml', data: fontsXml },
    { name: 'Resources/Graphic.xml', data: graphicXml },
    { name: 'Resources/Styles.xml', data: stylesXml },
    { name: 'Resources/Preferences.xml', data: preferencesXml },
    { name: 'MasterSpreads/MasterSpread_ub6.xml', data: masterSpreadXml },
    { name: 'Spreads/Spread_us1.xml', data: spread1Xml },
    { name: 'Stories/Story_ml.xml', data: mkStory('ml', '左页母版页眉') },
    { name: 'Stories/Story_mr.xml', data: mkStory('mr', '右页母版页眉') },
    { name: 'Stories/Story_g1.xml', data: mkStory('g1', '编组内文字') },
  ]);

  withTempDir((tmp) => {
    const outDir = path.join(tmp, 'facing-out');
    const res = convertIdmlToPreviewHtml({ inputBuffer: zip, outDir, converterVersion: '0.2.17' });
    assert.equal(res.status, 'partial');
    assert.equal(res.exitCode, 2);
    assert.ok(
      res.warnings.some((w) => w.code === 'IDML_GROUP_COMPOSITING_APPROXIMATED'),
      `expected IDML_GROUP_COMPOSITING_APPROXIMATED in ${JSON.stringify(res.warnings)}`,
    );

    const page1 = fs.readFileSync(path.join(outDir, 'pages', '1.html'), 'utf8');
    // 首页单右页必须命中右页母版，不能出现左页母版
    assert.match(page1, /右页母版页眉/);
    assert.doesNotMatch(page1, /左页母版页眉/);
    // 编组下推后的两个子项（矢量矩形 + 文本框）必须都带 opacity:0.2 与 mix-blend-mode:multiply
    const opacityMatches = page1.match(/opacity:0\.2\b/g) || [];
    const blendMatches = page1.match(/mix-blend-mode:multiply\b/g) || [];
    assert.equal(opacityMatches.length, 2, `expected 2 children with opacity:0.2, got ${opacityMatches.length}\n${page1}`);
    assert.equal(blendMatches.length, 2, `expected 2 children with mix-blend-mode:multiply, got ${blendMatches.length}\n${page1}`);
  });
});

test('CSS injection via untrusted AppliedFont (including CSS hex escapes like u\\72l) is sanitized and blocked by safety gate', () => {
  const evilFont = 'Arial";background-image:u\\72l(https://example.invalid/leak);font-family:"Arial';
  const designmapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging" Self="d" Name="evil-font.indd">',
    '  <Layer Self="ul1" Name="图层 1" Visible="true" Printable="true"/>',
    '  <idPkg:Fonts src="Resources/Fonts.xml"/>',
    '  <idPkg:Graphic src="Resources/Graphic.xml"/>',
    '  <idPkg:Styles src="Resources/Styles.xml"/>',
    '  <idPkg:Preferences src="Resources/Preferences.xml"/>',
    '  <idPkg:Spread src="Spreads/Spread_us1.xml"/>',
    '  <idPkg:Story src="Stories/Story_s1.xml"/>',
    '</Document>',
  ].join('\n');
  const stylesXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Styles xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <RootParagraphStyleGroup Self="rps">',
    '    <ParagraphStyle Self="ParagraphStyle/Evil" Name="Evil" PointSize="14">',
    `      <Properties><AppliedFont type="string">${evilFont.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}</AppliedFont></Properties>`,
    '    </ParagraphStyle>',
    '  </RootParagraphStyleGroup>',
    '  <RootCharacterStyleGroup Self="rcs"/>',
    '  <RootObjectStyleGroup Self="ros"/>',
    '</idPkg:Styles>',
  ].join('\n');
  const spreadXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Spread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Spread Self="us1" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="up1" Name="1" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '    <TextFrame Self="u201" ParentStory="s1" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(20, 20, 400, 100)}`,
    '    </TextFrame>',
    '  </Spread>',
    '</idPkg:Spread>',
  ].join('\n');
  const storyXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Story Self="s1"><ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Evil"><CharacterStyleRange><Content>Safe Text</Content></CharacterStyleRange></ParagraphStyleRange></Story>',
    '</idPkg:Story>',
  ].join('\n');
  const zip = buildZip([
    { name: 'mimetype', data: 'application/vnd.adobe.indesign-idml-package', method: 0 },
    { name: 'designmap.xml', data: designmapXml },
    { name: 'Resources/Fonts.xml', data: '<?xml version="1.0"?><idPkg:Fonts xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"/>' },
    { name: 'Resources/Graphic.xml', data: '<?xml version="1.0"?><idPkg:Graphic xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"/>' },
    { name: 'Resources/Styles.xml', data: stylesXml },
    { name: 'Resources/Preferences.xml', data: '<?xml version="1.0"?><idPkg:Preferences xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><TextFramePreference TextColumnCount="1"/></idPkg:Preferences>' },
    { name: 'Spreads/Spread_us1.xml', data: spreadXml },
    { name: 'Stories/Story_s1.xml', data: storyXml },
  ]);

  withTempDir((tmp) => {
    const outDir = path.join(tmp, 'evil-font-out');
    const res = convertIdmlToPreviewHtml({ inputBuffer: zip, outDir, converterVersion: '0.2.17' });
    assert.equal(res.ok, true);
    const stylesCss = fs.readFileSync(path.join(outDir, 'styles.css'), 'utf8');
    const page1 = fs.readFileSync(path.join(outDir, 'pages', '1.html'), 'utf8');
    assert.doesNotMatch(stylesCss, /background-image|example\.invalid/i);
    assert.doesNotMatch(page1, /background-image|example\.invalid/i);
  });

  // 安全门禁本身必须解码 CSS 转义（u\72l(）与 HTML 字符实体（&#x75;rl(）并拦截
  assert.throws(
    () => assertSafePreviewOutput('.a { background-image: u\\72l(https://evil.example/x); }', [{ pageNo: 1, html: '<section></section>' }]),
    (err) => err && err.code === 'IDML_PREVIEW_UNSAFE_OUTPUT',
  );
  assert.throws(
    () => assertSafePreviewOutput('', [{ pageNo: 1, html: '<section><p style="background:&#x75;\\72l(https://evil.example/x)">x</p></section>' }]),
    (err) => err && err.code === 'IDML_PREVIEW_UNSAFE_OUTPUT',
  );
});

test('mixed text + table in one TextFrame preserves text before/after table and emits warning, and cross-spread Group distributes children to each page', () => {
  const designmapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging" Self="d" Name="cross-and-mixed.indd">',
    '  <Layer Self="ul1" Name="图层 1" Visible="true" Printable="true"/>',
    '  <idPkg:Fonts src="Resources/Fonts.xml"/>',
    '  <idPkg:Graphic src="Resources/Graphic.xml"/>',
    '  <idPkg:Styles src="Resources/Styles.xml"/>',
    '  <idPkg:Preferences src="Resources/Preferences.xml"/>',
    '  <idPkg:Spread src="Spreads/Spread_us1.xml"/>',
    '  <idPkg:Story src="Stories/Story_left.xml"/>',
    '  <idPkg:Story src="Stories/Story_right.xml"/>',
    '  <idPkg:Story src="Stories/Story_mixed.xml"/>',
    '</Document>',
  ].join('\n');
  const spreadXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Spread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Spread Self="us1" BindingLocation="1" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="up1" Name="1" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '    <Page Self="up2" Name="2" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 800 0"/>',
    // 跨中缝编组：子项 u201 落在第 1 页 (x=650..750)，子项 u202 落在第 2 页 (x=850..950)，大跨页框 u203 横跨中缝 (x=700..900)
    '    <Group Self="u200" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    '      <TextFrame Self="u201" ParentStory="left" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `        ${rectPath(650, 40, 750, 90)}`,
    '      </TextFrame>',
    '      <TextFrame Self="u202" ParentStory="right" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `        ${rectPath(850, 40, 950, 90)}`,
    '      </TextFrame>',
    '    </Group>',
    '    <TextFrame Self="u204" ParentStory="mixed" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(40, 120, 400, 360)}`,
    '    </TextFrame>',
    '  </Spread>',
    '</idPkg:Spread>',
  ].join('\n');
  const mixedStoryXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Story Self="mixed">',
    '    <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body">',
    '      <CharacterStyleRange><Content>BEFORE-TABLE</Content><Br/></CharacterStyleRange>',
    '      <CharacterStyleRange>',
    '        <Table Self="ut1" BodyRowCount="1" ColumnCount="1" HeaderRowCount="0" FooterRowCount="0">',
    '          <Row Self="ut1r0" SingleRowHeight="24"/><Column Self="ut1c0" SingleColumnWidth="120"/>',
    '          <Cell Self="ut1_0_0" Name="0:0" RowSpan="1" ColumnSpan="1"><ParagraphStyleRange><CharacterStyleRange><Content>CELL-VAL</Content></CharacterStyleRange></ParagraphStyleRange></Cell>',
    '        </Table>',
    '      </CharacterStyleRange>',
    '      <CharacterStyleRange><Br/><Content>AFTER-TABLE</Content></CharacterStyleRange>',
    '    </ParagraphStyleRange>',
    '  </Story>',
    '</idPkg:Story>',
  ].join('\n');
  const mkStory = (self, txt) => `<?xml version="1.0"?><idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><Story Self="${self}"><ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body"><CharacterStyleRange><Content>${txt}</Content></CharacterStyleRange></ParagraphStyleRange></Story></idPkg:Story>`;
  const zip = buildZip([
    { name: 'mimetype', data: 'application/vnd.adobe.indesign-idml-package', method: 0 },
    { name: 'designmap.xml', data: designmapXml },
    { name: 'Resources/Fonts.xml', data: '<?xml version="1.0"?><idPkg:Fonts xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><FontFamily Self="di1" Name="微软雅黑"><Font Self="di1f1" FontFamily="微软雅黑" FontStyleName="Regular"/></FontFamily></idPkg:Fonts>' },
    { name: 'Resources/Graphic.xml', data: '<?xml version="1.0"?><idPkg:Graphic xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"/>' },
    { name: 'Resources/Styles.xml', data: '<?xml version="1.0"?><idPkg:Styles xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><RootParagraphStyleGroup Self="rps"><ParagraphStyle Self="ParagraphStyle/Body" Name="Body" PointSize="14"><Properties><AppliedFont type="string">微软雅黑</AppliedFont></Properties></ParagraphStyle></RootParagraphStyleGroup><RootCharacterStyleGroup Self="rcs"/><RootObjectStyleGroup Self="ros"/></idPkg:Styles>' },
    { name: 'Resources/Preferences.xml', data: '<?xml version="1.0"?><idPkg:Preferences xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><DocumentPreference FacingPages="true"/><TextFramePreference TextColumnCount="1"/></idPkg:Preferences>' },
    { name: 'Spreads/Spread_us1.xml', data: spreadXml },
    { name: 'Stories/Story_left.xml', data: mkStory('left', 'LEFT-GROUP-CHILD') },
    { name: 'Stories/Story_right.xml', data: mkStory('right', 'RIGHT-GROUP-CHILD') },
    { name: 'Stories/Story_mixed.xml', data: mixedStoryXml },
  ]);

  withTempDir((tmp) => {
    const outDir = path.join(tmp, 'cross-out');
    const res = convertIdmlToPreviewHtml({ inputBuffer: zip, outDir, converterVersion: '0.2.17' });
    assert.equal(res.status, 'partial');
    assert.ok(res.warnings.some((w) => w.code === 'IDML_TABLE_MIXED_TEXT_APPROXIMATED'));

    const page1 = fs.readFileSync(path.join(outDir, 'pages', '1.html'), 'utf8');
    const page2 = fs.readFileSync(path.join(outDir, 'pages', '2.html'), 'utf8');
    // 跨页编组：左子项在第 1 页、右子项在第 2 页（且局部坐标为 left:50px，不再滞留第 1 页）
    assert.match(page1, /LEFT-GROUP-CHILD/);
    assert.doesNotMatch(page1, /RIGHT-GROUP-CHILD/);
    assert.match(page2, /RIGHT-GROUP-CHILD/);
    assert.match(page2, /left:50px/);
    assert.doesNotMatch(page2, /LEFT-GROUP-CHILD/);
    // 同框混排正文 + 表格：表前正文、表格、表后正文按顺序完整保留
    const iBefore = page1.indexOf('BEFORE-TABLE');
    const iCell = page1.indexOf('CELL-VAL');
    const iAfter = page1.indexOf('AFTER-TABLE');
    assert.ok(iBefore >= 0 && iCell > iBefore && iAfter > iCell, `unexpected order in page1: ${page1}`);
  });
});

test('cross-spread background stays behind right-page foreground using unified spread z-order, and multi-table Story emits explicit warning', () => {
  const designmapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging" Self="d" Name="zorder-multitable.indd">',
    '  <Layer Self="ul1" Name="图层 1" Visible="true" Printable="true"/>',
    '  <idPkg:Fonts src="Resources/Fonts.xml"/>',
    '  <idPkg:Graphic src="Resources/Graphic.xml"/>',
    '  <idPkg:Styles src="Resources/Styles.xml"/>',
    '  <idPkg:Preferences src="Resources/Preferences.xml"/>',
    '  <idPkg:Spread src="Spreads/Spread_us1.xml"/>',
    '  <idPkg:Story src="Stories/Story_fg.xml"/>',
    '  <idPkg:Story src="Stories/Story_two_tables.xml"/>',
    '</Document>',
  ].join('\n');
  // IDML Spread 子元素按底 → 顶排列：u300（底层跨中缝背景，面积偏左页）在先，u301（顶层右页前景）在后
  const spreadXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Spread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Spread Self="us1" BindingLocation="1" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="up1" Name="1" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '    <Page Self="up2" Name="2" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 800 0"/>',
    '    <Rectangle Self="u300" FillColor="Color/Brand" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(100, 50, 1000, 300)}`,
    '    </Rectangle>',
    '    <TextFrame Self="u301" ParentStory="fg" ItemLayer="ul1" ItemTransform="1 0 0 1 800 0">',
    `      ${rectPath(40, 80, 300, 160)}`,
    '    </TextFrame>',
    '    <TextFrame Self="u302" ParentStory="two_tables" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(40, 350, 400, 520)}`,
    '    </TextFrame>',
    '  </Spread>',
    '</idPkg:Spread>',
  ].join('\n');
  const twoTablesStory = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Story Self="two_tables">',
    '    <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body">',
    '      <CharacterStyleRange><Table Self="ut1" BodyRowCount="1" ColumnCount="1"><Row Self="r1" SingleRowHeight="20"/><Column Self="c1" SingleColumnWidth="100"/><Cell Self="ut1_0_0" Name="0:0"><ParagraphStyleRange><CharacterStyleRange><Content>T1</Content></CharacterStyleRange></ParagraphStyleRange></Cell></Table></CharacterStyleRange>',
    '      <CharacterStyleRange><Table Self="ut2" BodyRowCount="1" ColumnCount="1"><Row Self="r2" SingleRowHeight="20"/><Column Self="c2" SingleColumnWidth="100"/><Cell Self="ut2_0_0" Name="0:0"><ParagraphStyleRange><CharacterStyleRange><Content>T2</Content></CharacterStyleRange></ParagraphStyleRange></Cell></Table></CharacterStyleRange>',
    '    </ParagraphStyleRange>',
    '  </Story>',
    '</idPkg:Story>',
  ].join('\n');
  const fgStory = '<?xml version="1.0"?><idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><Story Self="fg"><ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body"><CharacterStyleRange><Content>RIGHT-FG</Content></CharacterStyleRange></ParagraphStyleRange></Story></idPkg:Story>';
  const zip = buildZip([
    { name: 'mimetype', data: 'application/vnd.adobe.indesign-idml-package', method: 0 },
    { name: 'designmap.xml', data: designmapXml },
    { name: 'Resources/Fonts.xml', data: '<?xml version="1.0"?><idPkg:Fonts xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><FontFamily Self="di1" Name="微软雅黑"><Font Self="di1f1" FontFamily="微软雅黑" FontStyleName="Regular"/></FontFamily></idPkg:Fonts>' },
    { name: 'Resources/Graphic.xml', data: '<?xml version="1.0"?><idPkg:Graphic xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><Color Self="Color/Brand" Model="Process" Space="RGB" ColorValue="20 50 74"/></idPkg:Graphic>' },
    { name: 'Resources/Styles.xml', data: '<?xml version="1.0"?><idPkg:Styles xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><RootParagraphStyleGroup Self="rps"><ParagraphStyle Self="ParagraphStyle/Body" Name="Body" PointSize="14"><Properties><AppliedFont type="string">微软雅黑</AppliedFont></Properties></ParagraphStyle></RootParagraphStyleGroup><RootCharacterStyleGroup Self="rcs"/><RootObjectStyleGroup Self="ros"/></idPkg:Styles>' },
    { name: 'Resources/Preferences.xml', data: '<?xml version="1.0"?><idPkg:Preferences xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><DocumentPreference FacingPages="true"/><TextFramePreference TextColumnCount="1"/></idPkg:Preferences>' },
    { name: 'Spreads/Spread_us1.xml', data: spreadXml },
    { name: 'Stories/Story_fg.xml', data: fgStory },
    { name: 'Stories/Story_two_tables.xml', data: twoTablesStory },
  ]);

  withTempDir((tmp) => {
    const outDir = path.join(tmp, 'zorder-out');
    const res = convertIdmlToPreviewHtml({ inputBuffer: zip, outDir, converterVersion: '0.2.17' });
    assert.equal(res.status, 'partial');
    assert.equal(res.exitCode, 2);
    assert.ok(
      res.warnings.some((w) => w.code === 'IDML_MULTIPLE_TABLES_IN_STORY_OMITTED'),
      `expected IDML_MULTIPLE_TABLES_IN_STORY_OMITTED in ${JSON.stringify(res.warnings)}`,
    );

    const page2 = fs.readFileSync(path.join(outDir, 'pages', '2.html'), 'utf8');
    const bgMatch = page2.match(/data-item-id="768"[^>]*z-index:(\d+)/); // 0x300 = 768
    const fgMatch = page2.match(/data-item-id="769"[^>]*z-index:(\d+)/); // 0x301 = 769
    assert.ok(bgMatch && fgMatch, `missing bg/fg on page2:\n${page2}`);
    assert.ok(Number(bgMatch[1]) < Number(fgMatch[1]), `cross-spread bg z-index (${bgMatch[1]}) must be < right-page fg z-index (${fgMatch[1]})`);
  });
});

test('child master OverrideList suppresses hidden ancestor master items and rotated TextFrame emits explicit warning', () => {
  const designmapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging" Self="d" Name="master-chain-rot.indd">',
    '  <Layer Self="ul1" Name="图层 1" Visible="true" Printable="true"/>',
    '  <idPkg:Fonts src="Resources/Fonts.xml"/>',
    '  <idPkg:Graphic src="Resources/Graphic.xml"/>',
    '  <idPkg:Styles src="Resources/Styles.xml"/>',
    '  <idPkg:Preferences src="Resources/Preferences.xml"/>',
    '  <idPkg:MasterSpread src="MasterSpreads/MasterSpread_ma.xml"/>',
    '  <idPkg:MasterSpread src="MasterSpreads/MasterSpread_mb.xml"/>',
    '  <idPkg:Spread src="Spreads/Spread_us1.xml"/>',
    '  <idPkg:Story src="Stories/Story_a_foot.xml"/>',
    '  <idPkg:Story src="Stories/Story_a_keep.xml"/>',
    '  <idPkg:Story src="Stories/Story_rot.xml"/>',
    '</Document>',
  ].join('\n');
  const masterA = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:MasterSpread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <MasterSpread Self="ma" Name="A-祖先母版" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="ma1" Name="A" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '    <TextFrame Self="u100" ParentStory="a_foot" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(20, 550, 300, 580)}`,
    '    </TextFrame>',
    '    <TextFrame Self="u101" ParentStory="a_keep" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(20, 20, 300, 50)}`,
    '    </TextFrame>',
    '  </MasterSpread>',
    '</idPkg:MasterSpread>',
  ].join('\n');
  // B-子母版继承 A-祖先母版，并通过 OverrideList="u100 n" 隐藏祖先页脚 u100
  const masterB = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:MasterSpread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <MasterSpread Self="mb" Name="B-子母版" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="mb1" Name="B" AppliedMaster="ma" OverrideList="u100 n" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '  </MasterSpread>',
    '</idPkg:MasterSpread>',
  ].join('\n');
  const spread1 = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Spread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Spread Self="us1" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="up1" Name="1" AppliedMaster="mb" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '    <TextFrame Self="u200" ParentStory="rot" ItemLayer="ul1" ItemTransform="0 1 -1 0 500 0">',
    `      ${rectPath(0, 0, 400, 40)}`,
    '    </TextFrame>',
    '  </Spread>',
    '</idPkg:Spread>',
  ].join('\n');
  const mkStory = (self, txt) => `<?xml version="1.0"?><idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><Story Self="${self}"><ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body"><CharacterStyleRange><Content>${txt}</Content></CharacterStyleRange></ParagraphStyleRange></Story></idPkg:Story>`;
  const zip = buildZip([
    { name: 'mimetype', data: 'application/vnd.adobe.indesign-idml-package', method: 0 },
    { name: 'designmap.xml', data: designmapXml },
    { name: 'Resources/Fonts.xml', data: '<?xml version="1.0"?><idPkg:Fonts xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><FontFamily Self="di1" Name="微软雅黑"><Font Self="di1f1" FontFamily="微软雅黑" FontStyleName="Regular"/></FontFamily></idPkg:Fonts>' },
    { name: 'Resources/Graphic.xml', data: '<?xml version="1.0"?><idPkg:Graphic xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"/>' },
    { name: 'Resources/Styles.xml', data: '<?xml version="1.0"?><idPkg:Styles xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><RootParagraphStyleGroup Self="rps"><ParagraphStyle Self="ParagraphStyle/Body" Name="Body" PointSize="14"><Properties><AppliedFont type="string">微软雅黑</AppliedFont></Properties></ParagraphStyle></RootParagraphStyleGroup><RootCharacterStyleGroup Self="rcs"/><RootObjectStyleGroup Self="ros"/></idPkg:Styles>' },
    { name: 'Resources/Preferences.xml', data: '<?xml version="1.0"?><idPkg:Preferences xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><TextFramePreference TextColumnCount="1"/></idPkg:Preferences>' },
    { name: 'MasterSpreads/MasterSpread_ma.xml', data: masterA },
    { name: 'MasterSpreads/MasterSpread_mb.xml', data: masterB },
    { name: 'Spreads/Spread_us1.xml', data: spread1 },
    { name: 'Stories/Story_a_foot.xml', data: mkStory('a_foot', 'ANCESTOR-HIDDEN-FOOTER') },
    { name: 'Stories/Story_a_keep.xml', data: mkStory('a_keep', 'ANCESTOR-KEPT-HEADER') },
    { name: 'Stories/Story_rot.xml', data: mkStory('rot', 'ROTATED-SIDE-LABEL') },
  ]);

  withTempDir((tmp) => {
    const outDir = path.join(tmp, 'mc-rot');
    const res = convertIdmlToPreviewHtml({ inputBuffer: zip, outDir, converterVersion: '0.2.17' });
    assert.equal(res.status, 'partial');
    assert.equal(res.exitCode, 2);
    assert.ok(
      res.warnings.some((w) => w.code === 'IDML_ROTATED_TEXT_APPROXIMATED'),
      `expected IDML_ROTATED_TEXT_APPROXIMATED in ${JSON.stringify(res.warnings)}`,
    );
    const page1 = fs.readFileSync(path.join(outDir, 'pages', '1.html'), 'utf8');
    assert.doesNotMatch(page1, /ANCESTOR-HIDDEN-FOOTER/);
    assert.match(page1, /ANCESTOR-KEPT-HEADER/);
    assert.match(page1, /ROTATED-SIDE-LABEL/);
  });
});

test('TextVariableInstance uses ResultText or emits warning, and Regular run after Bold Italic resets weight and style', () => {
  const designmapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging" Self="d" Name="var-and-reset.indd">',
    '  <Layer Self="ul1" Name="图层 1" Visible="true" Printable="true"/>',
    '  <idPkg:Fonts src="Resources/Fonts.xml"/>',
    '  <idPkg:Graphic src="Resources/Graphic.xml"/>',
    '  <idPkg:Styles src="Resources/Styles.xml"/>',
    '  <idPkg:Preferences src="Resources/Preferences.xml"/>',
    '  <idPkg:Spread src="Spreads/Spread_us1.xml"/>',
    '  <idPkg:Story src="Stories/Story_s1.xml"/>',
    '  <idPkg:Story src="Stories/Story_s2.xml"/>',
    '</Document>',
  ].join('\n');
  const spread1 = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Spread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Spread Self="us1" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="up1" Name="1" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '    <TextFrame Self="u200" ParentStory="s1" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(20, 20, 400, 80)}`,
    '    </TextFrame>',
    '    <TextFrame Self="u201" ParentStory="s2" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(20, 120, 400, 200)}`,
    '    </TextFrame>',
    '  </Spread>',
    '</idPkg:Spread>',
  ].join('\n');
  // s1: 一个有 ResultText 的文本变量 + 一个无 ResultText 的文本变量（应触发告警且不残存 \u0018）
  const story1 = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Story Self="s1">',
    '    <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body">',
    '      <CharacterStyleRange><Content>日期：</Content><TextVariableInstance Self="tv1" Name="Date" ResultText="2026年11月"/><Content> / </Content><TextVariableInstance Self="tv2" Name="EmptyVar"/></CharacterStyleRange>',
    '    </ParagraphStyleRange>',
    '  </Story>',
    '</idPkg:Story>',
  ].join('\n');
  // s2: 首段 Bold Italic、次段 Regular，验证次段显式重置 font-weight:400 与 font-style:normal
  const story2 = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Story Self="s2">',
    '    <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body">',
    '      <CharacterStyleRange FontStyle="Bold Italic"><Content>强调前缀</Content></CharacterStyleRange>',
    '      <CharacterStyleRange FontStyle="Regular"><Content>普通正文</Content></CharacterStyleRange>',
    '    </ParagraphStyleRange>',
    '  </Story>',
    '</idPkg:Story>',
  ].join('\n');
  const zip = buildZip([
    { name: 'mimetype', data: 'application/vnd.adobe.indesign-idml-package', method: 0 },
    { name: 'designmap.xml', data: designmapXml },
    { name: 'Resources/Fonts.xml', data: '<?xml version="1.0"?><idPkg:Fonts xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><FontFamily Self="di1" Name="微软雅黑"><Font Self="di1f1" FontFamily="微软雅黑" FontStyleName="Regular"/></FontFamily></idPkg:Fonts>' },
    { name: 'Resources/Graphic.xml', data: '<?xml version="1.0"?><idPkg:Graphic xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"/>' },
    { name: 'Resources/Styles.xml', data: '<?xml version="1.0"?><idPkg:Styles xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><RootParagraphStyleGroup Self="rps"><ParagraphStyle Self="ParagraphStyle/Body" Name="Body" PointSize="14"><Properties><AppliedFont type="string">微软雅黑</AppliedFont></Properties></ParagraphStyle></RootParagraphStyleGroup><RootCharacterStyleGroup Self="rcs"/><RootObjectStyleGroup Self="ros"/></idPkg:Styles>' },
    { name: 'Resources/Preferences.xml', data: '<?xml version="1.0"?><idPkg:Preferences xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><TextFramePreference TextColumnCount="1"/></idPkg:Preferences>' },
    { name: 'Spreads/Spread_us1.xml', data: spread1 },
    { name: 'Stories/Story_s1.xml', data: story1 },
    { name: 'Stories/Story_s2.xml', data: story2 },
  ]);

  withTempDir((tmp) => {
    const outDir = path.join(tmp, 'var-reset');
    const res = convertIdmlToPreviewHtml({ inputBuffer: zip, outDir, converterVersion: '0.2.17' });
    assert.equal(res.status, 'partial');
    assert.ok(
      res.warnings.some((w) => w.code === 'IDML_TEXT_VARIABLE_UNSUPPORTED'),
      `expected IDML_TEXT_VARIABLE_UNSUPPORTED in ${JSON.stringify(res.warnings)}`,
    );
    const page1 = fs.readFileSync(path.join(outDir, 'pages', '1.html'), 'utf8');
    assert.match(page1, /2026年11月/);
    assert.equal(page1.includes('\u0018'), false);
    const regularSpan = page1.match(/<span[^>]*>普通正文<\/span>/);
    assert.ok(regularSpan, `missing regular span in:\n${page1}`);
    assert.match(regularSpan[0], /font-weight:400/);
    assert.match(regularSpan[0], /font-style:normal/);
  });
});

test('column-flex vertical alignment wraps inline runs in .id-text-flow, bullet list with runs renders .list-item, and mixed paragraph layouts emit warning', () => {
  const designmapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging" Self="d" Name="flow-list-multi.indd">',
    '  <Layer Self="ul1" Name="图层 1" Visible="true" Printable="true"/>',
    '  <idPkg:Fonts src="Resources/Fonts.xml"/>',
    '  <idPkg:Graphic src="Resources/Graphic.xml"/>',
    '  <idPkg:Styles src="Resources/Styles.xml"/>',
    '  <idPkg:Preferences src="Resources/Preferences.xml"/>',
    '  <idPkg:Spread src="Spreads/Spread_us1.xml"/>',
    '  <idPkg:Story src="Stories/Story_vcenter.xml"/>',
    '  <idPkg:Story src="Stories/Story_bullet.xml"/>',
    '  <idPkg:Story src="Stories/Story_multipara.xml"/>',
    '</Document>',
  ].join('\n');
  const stylesXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Styles xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <RootParagraphStyleGroup Self="rps">',
    '    <ParagraphStyle Self="ParagraphStyle/Body" Name="Body" PointSize="14">',
    '      <Properties><AppliedFont type="string">微软雅黑</AppliedFont></Properties>',
    '    </ParagraphStyle>',
    '    <ParagraphStyle Self="ParagraphStyle/Bullets" Name="Bullets" PointSize="14" BulletsAndNumberingListType="BulletList">',
    '      <Properties><AppliedFont type="string">微软雅黑</AppliedFont></Properties>',
    '    </ParagraphStyle>',
    '  </RootParagraphStyleGroup>',
    '  <RootCharacterStyleGroup Self="rcs"/>',
    '  <RootObjectStyleGroup Self="ros"/>',
    '</idPkg:Styles>',
  ].join('\n');
  const spread1 = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Spread xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging">',
    '  <Spread Self="us1" ItemTransform="1 0 0 1 0 0">',
    '    <Page Self="up1" Name="1" GeometricBounds="0 0 600 800" ItemTransform="1 0 0 1 0 0"/>',
    '    <TextFrame Self="u200" ParentStory="vcenter" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    '      <TextFramePreference VerticalJustification="CenterAlign"/>',
    `      ${rectPath(20, 20, 400, 100)}`,
    '    </TextFrame>',
    '    <TextFrame Self="u201" ParentStory="bullet" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(20, 120, 400, 220)}`,
    '    </TextFrame>',
    '    <TextFrame Self="u202" ParentStory="multipara" ItemLayer="ul1" ItemTransform="1 0 0 1 0 0">',
    `      ${rectPath(20, 240, 400, 360)}`,
    '    </TextFrame>',
    '  </Spread>',
    '</idPkg:Spread>',
  ].join('\n');
  const storyVcenter = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><Story Self="vcenter">',
    '  <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body">',
    '    <CharacterStyleRange FontStyle="Regular"><Content>ONE </Content></CharacterStyleRange>',
    '    <CharacterStyleRange FontStyle="Bold"><Content>TWO</Content></CharacterStyleRange>',
    '  </ParagraphStyleRange>',
    '</Story></idPkg:Story>',
  ].join('\n');
  const storyBullet = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><Story Self="bullet">',
    '  <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Bullets">',
    '    <CharacterStyleRange FontStyle="Bold"><Content>要点一</Content><Br/></CharacterStyleRange>',
    '    <CharacterStyleRange FontStyle="Regular"><Content>要点二</Content></CharacterStyleRange>',
    '  </ParagraphStyleRange>',
    '</Story></idPkg:Story>',
  ].join('\n');
  const storyMultipara = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<idPkg:Story xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><Story Self="multipara">',
    '  <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body" Justification="LeftAlign"><CharacterStyleRange><Content>首段左对齐</Content><Br/></CharacterStyleRange></ParagraphStyleRange>',
    '  <ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body" Justification="RightAlign" SpaceBefore="25" LeftIndent="40"><CharacterStyleRange><Content>次段右对齐缩进</Content></CharacterStyleRange></ParagraphStyleRange>',
    '</Story></idPkg:Story>',
  ].join('\n');
  const zip = buildZip([
    { name: 'mimetype', data: 'application/vnd.adobe.indesign-idml-package', method: 0 },
    { name: 'designmap.xml', data: designmapXml },
    { name: 'Resources/Fonts.xml', data: '<?xml version="1.0"?><idPkg:Fonts xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><FontFamily Self="di1" Name="微软雅黑"><Font Self="di1f1" FontFamily="微软雅黑" FontStyleName="Regular"/></FontFamily></idPkg:Fonts>' },
    { name: 'Resources/Graphic.xml', data: '<?xml version="1.0"?><idPkg:Graphic xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"/>' },
    { name: 'Resources/Styles.xml', data: stylesXml },
    { name: 'Resources/Preferences.xml', data: '<?xml version="1.0"?><idPkg:Preferences xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"><TextFramePreference TextColumnCount="1"/></idPkg:Preferences>' },
    { name: 'Spreads/Spread_us1.xml', data: spread1 },
    { name: 'Stories/Story_vcenter.xml', data: storyVcenter },
    { name: 'Stories/Story_bullet.xml', data: storyBullet },
    { name: 'Stories/Story_multipara.xml', data: storyMultipara },
  ]);

  withTempDir((tmp) => {
    const outDir = path.join(tmp, 'flow-list-multi');
    const res = convertIdmlToPreviewHtml({ inputBuffer: zip, outDir, converterVersion: '0.2.17' });
    assert.equal(res.status, 'partial');
    assert.ok(
      res.warnings.some((w) => w.code === 'IDML_MULTI_PARAGRAPH_STYLE_APPROXIMATED'),
      `expected IDML_MULTI_PARAGRAPH_STYLE_APPROXIMATED in ${JSON.stringify(res.warnings)}`,
    );
    const page1 = fs.readFileSync(path.join(outDir, 'pages', '1.html'), 'utf8');
    // 垂直居中框内 runs 必须包裹在单个 .id-text-flow 中，避免 flex-direction:column 强制拆行
    assert.match(page1, /<span class="id-text-flow"><span[^>]*>ONE <\/span><span[^>]*>TWO<\/span><\/span>/);
    // 含字符 runs 的项目符号列表必须保留 .list-item.has-bullet
    const bullets = page1.match(/<span class="list-item has-bullet">/g) || [];
    assert.equal(bullets.length, 2, `expected 2 bullet list-items in:\n${page1}`);
    assert.match(page1, /要点一/);
    assert.match(page1, /要点二/);
  });
});
