// IDML 表格：Story 里第一个 <Table>，口径对齐 _indesign_scripts/lib/hi_reverse_tables.jsxinc。
// 行高取 IDML 记录的 SingleRowHeight；InDesign 自动撑高的行在 IDML 里已是排版后的值。

const { childElements } = require('../package/xml-parser');
const { localizedStyleName } = require('./styles');
const { numberOrNull } = require('./text');

function findFirstTable(element) {
  for (const child of childElements(element)) {
    if (child.name === 'Table') return child;
    const nested = findFirstTable(child);
    if (nested) return nested;
  }
  return null;
}

function tableData(storyElement, context, owner) {
  const table = findFirstTable(storyElement);
  if (!table) return null;
  const rows = childElements(table, 'Row');
  const columns = childElements(table, 'Column');
  const headerRows = Number(table.attrs.HeaderRowCount || 0);
  const cellsByRow = new Map();
  for (const cell of childElements(table, 'Cell')) {
    const [column, row] = String(cell.attrs.Name || '0:0').split(':').map(Number);
    if (!cellsByRow.has(row)) cellsByRow.set(row, []);
    cellsByRow.get(row).push({ column, cell });
  }
  return {
    tableStyle: styleName(context, 'table', table.attrs.AppliedTableStyle),
    rowCount: rows.length,
    columnCount: columns.length,
    columnWidths: columns.map((column) => numberOrNull(column.attrs.SingleColumnWidth)),
    rowHeights: rows.map((row) => numberOrNull(row.attrs.SingleRowHeight)),
    rows: rows.map((row, rowIndex) => {
      const cells = (cellsByRow.get(rowIndex) || []).sort((a, b) => a.column - b.column);
      return {
        index: rowIndex,
        cells: cells.map(({ cell }, cellIndex) => tableCell(cell, rowIndex, cellIndex, headerRows, context, owner)),
      };
    }),
  };
}

function tableCell(cell, rowIndex, cellIndex, headerRows, context, owner) {
  const { text, colors } = context;
  const read = (key) => cellProp(cell, context, key);
  const segments = text.containerSegments(cell);
  const first = segments[0] || null;
  const textStyle = first
    ? text.plainTextStyle(first, owner)
    : { pointSize: null, leading: null, fillColor: null, tracking: null, justification: null };
  const paragraphStyle = first ? text.paragraphStyleNameOf(first) : '';
  return {
    index: cellIndex,
    text: cleanCellText(segments.map((segment) => segment.text).join('')),
    header: rowIndex < headerRows || likelyHeader(paragraphStyle, rowIndex),
    rowSpan: spanNumber(cell.attrs.RowSpan),
    colSpan: spanNumber(cell.attrs.ColumnSpan),
    cellStyle: styleName(context, 'cell', cell.attrs.AppliedCellStyle),
    paragraphStyle,
    fillColor: colors.resolve(read('FillColor'), read('FillTint'), owner),
    fillOpacity: null,
    textColor: textStyle.fillColor,
    pointSize: textStyle.pointSize,
    leading: textStyle.leading,
    textAlign: textStyle.justification,
    textStyle,
    padding: {
      top: numberOrNull(read('TopInset')),
      right: numberOrNull(read('RightInset')),
      bottom: numberOrNull(read('BottomInset')),
      left: numberOrNull(read('LeftInset')),
    },
    paddingUnit: 'pt',
    borders: {
      top: border(read, 'TopEdge', colors, owner),
      right: border(read, 'RightEdge', colors, owner),
      bottom: border(read, 'BottomEdge', colors, owner),
      left: border(read, 'LeftEdge', colors, owner),
    },
    runs: text.buildRuns(segments, owner, (value) => cleanCellText(value)),
  };
}

function cellProp(cell, context, key) {
  const props = context.props(cell);
  if (Object.prototype.hasOwnProperty.call(props, key)) return props[key];
  return context.styles.resolve('cell', props.AppliedCellStyle, key);
}

function border(read, edge, colors, owner) {
  return {
    color: colors.resolve(read(`${edge}StrokeColor`), read(`${edge}StrokeTint`), owner),
    borderWeight: numberOrNull(read(`${edge}StrokeWeight`)),
  };
}

function styleName(context, kind, ref) {
  if (!ref) return '';
  const style = context.styles.lookup(kind, ref);
  return localizedStyleName(style ? style.element.attrs.Name : String(ref).replace(/^[A-Za-z]+Style\//, ''));
}

function likelyHeader(paragraphStyle, rowIndex) {
  if (Number(rowIndex) !== 0) return false;
  const name = String(paragraphStyle || '').toLowerCase();
  return name.includes('header') || name.includes('heading') || name.includes('\u8868\u5934');
}

function spanNumber(value) {
  const n = Number(value || 1);
  return n > 1 ? n : 1;
}

function cleanCellText(value) {
  return String(value || '')
    .replace(/\u0016/g, '')
    .replace(/[\u0003-\u0007]/g, '')
    .replace(/\r\n|\r/g, '\n')
    .replace(/\n+$/g, '');
}

module.exports = {
  tableData,
};
