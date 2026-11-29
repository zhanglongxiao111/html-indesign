// IDML 适配器：不依赖 InDesign，把 .idml 读成与 JSX 反向快照同形的 reverse-snapshot，
// 再交给 src/adapters/indesign 的 reverseSnapshotToSemanticModel 走现有链路。
// 计划见 docs/superpowers/plans/2026-11-30-idml-to-html-plan.md。

const { openIdmlPackage } = require('./reader/idml-package');
const { buildSnapshot } = require('./reader/snapshot-builder');

function readIdmlSnapshot(input, options = {}) {
  const pkg = openIdmlPackage(input);
  return buildSnapshot(pkg, {
    ...options,
    sourceDocument: options.sourceDocument || (typeof input === 'string' ? input : ''),
  });
}

module.exports = {
  readIdmlSnapshot,
};
