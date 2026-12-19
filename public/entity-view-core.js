(() => {
  const VALUES = '@values';
  const FILES = '@files';
  const DECK = '@deck';

  const named = (given = [VALUES]) => (given.includes(FILES) ? given : given.flatMap((k) => (k === VALUES ? [k, FILES] : [k])))
    .flatMap((k) => (k === FILES ? [k, DECK] : [k]));

  const blockOrder = (given, drawn) => [...new Set([...named(given ?? undefined), ...drawn])].filter((k) => drawn.includes(k));

  const blocksAfter = (key, given, drawn) => {
    const order = [...named(given ?? undefined), ...drawn];
    return order.slice(order.indexOf(key) + 1).filter((k) => drawn.includes(k));
  };

  const arrived = (waiting, read, name) => !waiting || (!!read && name in read);

  const sectionFoldKey = (scope, key) => `weave-doc-collapsed:${scope}:${key}`;
  const headingFoldsKey = (entityId, field) => `weave-doc-folds:${entityId}:${field}`;

  const foldedBlocks = (levels, keys, folded, foldRange) => new Set(levels.flatMap((level, i) =>
    (level == null || !folded.has(keys[i]) ? [] : foldRange(levels, i))));

  const toggled = (folded, key) => {
    const next = new Set(folded);
    if (!next.delete(key)) next.add(key);
    return next;
  };

  globalThis.weaveEntityView = {
    VALUES, FILES, DECK, blockOrder, blocksAfter, arrived, sectionFoldKey, headingFoldsKey, foldedBlocks, toggled,
  };
})();
