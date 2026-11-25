const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderSnapshot, validateAuthoringRules } = require('../../src/adapters/html');
const { compileInstructions } = require('../../src/indesign-pipeline');

const htmlPath = path.resolve(__dirname, '../fixtures/fixed-html/natural-text-div-deck.html');

test('normal leaf div text is captured as native text without author-only protocol markup', async () => {
  const snapshot = await renderSnapshot({ htmlPath });
  const sourceItem = snapshot.pages[0].items.find((item) => item.id === 'axis-label');

  assert.ok(sourceItem, 'a normal leaf div with visible text must not disappear from the snapshot');
  assert.equal(sourceItem.role, 'text');
  assert.equal(sourceItem.text, '46 KM · 区域公路强联系轴');
  assert.equal(sourceItem.sourceNode.tagName, 'div');

  const instructions = compileInstructions(snapshot, { unitMode: 'presentation', targetSize: 'same' });
  const instruction = instructions.pages[0].items.find((item) => item.id === 'axis-label');
  assert.ok(instruction);
  assert.equal(instruction.type, 'TEXT');
  assert.equal(instruction.text, '46 KM · 区域公路强联系轴');
});

test('authoring validation blocks visible text that the translation layer cannot assign safely', async () => {
  const snapshot = await renderSnapshot({ htmlPath });
  const result = validateAuthoringRules(snapshot);

  assert.equal(result.valid, false);
  assert.ok(result.errors.some((entry) => (
    entry.code === 'HTML_TEXT_NOT_CONVERTIBLE'
      && entry.itemId === 'ambiguous-copy'
  )));
});

test('painted containers with child elements compile to background shapes behind child text without data-id-object (#36)', async () => {
  const gridDeckPath = path.resolve(__dirname, '../fixtures/authoring-lint/grid-alignment-package/deck.html');
  const snapshot = await renderSnapshot({ htmlPath: gridDeckPath });
  const lint = validateAuthoringRules(snapshot, { strict: true });
  assert.equal(lint.valid, true, JSON.stringify(lint.errors));

  const instructions = compileInstructions(snapshot, { unitMode: 'presentation', targetSize: 'same' });
  assert.deepEqual(instructions.report.messages.filter((msg) => msg.level === 'error'), []);

  const page2 = instructions.pages[1];
  const fillFor = (item) => (
    (item.styleOverride && item.styleOverride.fillColor)
    || (item.visualStyle && item.visualStyle.fillColor)
    || (item.objectStyle && instructions.styles.objectStyles[item.objectStyle] && instructions.styles.objectStyles[item.objectStyle].fillColor)
    || null
  );

  for (const selector of ['div.grid-item.zone-map', 'div.zone.zone-private', 'div.zone.zone-core', 'div.building-list.dark-panel']) {
    const shape = page2.items.find((item) => item.type === 'SHAPE' && item.sourceSelector === selector);
    assert.ok(shape, `expected SHAPE for painted container ${selector}`);
    assert.ok(fillFor(shape), `expected visible fillColor on ${selector}`);
  }

  const zoneCore = page2.items.find((item) => item.type === 'SHAPE' && item.sourceSelector === 'div.zone.zone-core');
  const zoneCoreTitle = page2.items.find((item) => item.type === 'TEXT' && item.text === '高端餐饮建筑');
  assert.ok(zoneCore && zoneCoreTitle);
  assert.equal(fillFor(zoneCore), '颜色-23-24-22');
  assert.ok(zoneCore.zIndex < zoneCoreTitle.zIndex, 'dark container background must paint behind its white child text');
});

test('painted container holding an img aligns its implicit layer below the image and flags unsupported painted container tags (#36)', async () => {
  const outDir = path.resolve(__dirname, '../workspace/painted-container-36');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const svgAsset = path.resolve(__dirname, '../fixtures/e2e/smoke-assets/svg/masterplan.svg').replace(/\\/g, '/');
  const deckPath = path.join(outDir, 'deck.html');
  fs.writeFileSync(deckPath, `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  body { margin: 0; }
  .page {
    width: 800px;
    height: 450px;
    padding: 40px;
    display: grid;
    grid-template-columns: repeat(12, minmax(0, 1fr));
    grid-template-rows: repeat(8, minmax(0, 1fr));
    gap: 12px;
    background: #ffffff;
  }
  .photo-card {
    grid-column: 1 / span 6;
    grid-row: 1 / span 6;
    padding: 16px;
    background: #171816;
    color: #ffffff;
  }
  .photo-card img { width: 100%; height: 180px; display: block; object-fit: cover; }
  .photo-card p { margin: 8px 0 0; font-size: 14px; }
  fieldset.unlisted-box {
    grid-column: 7 / span 6;
    grid-row: 1 / span 6;
    margin: 0;
    padding: 16px;
    border: 2px solid #c6352b;
    background: #222222;
    color: #ffffff;
  }
</style>
</head>
<body>
  <section class="page" data-page="p1" data-id-margin="40px" data-id-grid="12x8" data-id-column-gutter="12px" data-id-row-gutter="12px">
    <div id="photo-card" class="grid-item photo-card">
      <img id="card-photo" src="file:///${svgAsset}" alt="plan">
      <p id="card-caption">深色卡片说明</p>
    </div>
    <fieldset id="unlisted-painted" class="grid-item unlisted-box">
      <p id="unlisted-text">未在默认块标签清单内的带底色元素</p>
    </fieldset>
  </section>
</body>
</html>`, 'utf8');

  const snapshot = await renderSnapshot({ htmlPath: deckPath });
  const instructions = compileInstructions(snapshot, { unitMode: 'presentation', targetSize: 'same' });
  const layerErrors = instructions.report.messages.filter((msg) => msg.code === 'NESTED_LAYER_PAINT_ORDER_UNSUPPORTED');
  assert.deepEqual(layerErrors, []);

  const card = instructions.pages[0].items.find((item) => item.id === 'photo-card');
  const photo = instructions.pages[0].items.find((item) => item.id === 'card-photo');
  const caption = instructions.pages[0].items.find((item) => item.id === 'card-caption');
  assert.ok(card && photo && caption);
  assert.equal(card.type, 'SHAPE');
  assert.equal(card.layer, photo.layer, 'implicit painted container should align to its graphic child layer to stay behind it');
  assert.ok(card.zIndex < photo.zIndex);
  assert.ok(card.zIndex < caption.zIndex);

  const lint = validateAuthoringRules(snapshot, { strict: true });
  assert.equal(lint.valid, false);
  const paintError = lint.errors.find((entry) => entry.code === 'HTML_CONTAINER_PAINT_UNCAPTURED');
  assert.ok(paintError, JSON.stringify(lint.errors));
  assert.equal(paintError.itemId, 'unlisted-painted');
  assert.match(paintError.suggestedFix, /data-id-role="container"/);
});
