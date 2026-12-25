const PAINT = ['color', 'opacity', 'font-family', 'outline-offset', '--tblr-primary-lt', '--tblr-disabled-bg', 'background-color', 'border-top-color', 'border-top-width', 'border-top-left-radius', 'box-shadow', 'font-size', 'font-weight', 'line-height', 'padding-left', 'padding-top', 'display', 'width', 'height'];

const spy = ({ paint }) => {
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    const root = attach.call(this, init);
    if (this.id === 'wv-exits') globalThis.exitRoot = root;
    return root;
  };
  globalThis.exits = (kind) => [...(globalThis.exitRoot?.querySelectorAll(kind) ?? [])];
  globalThis.exitsReady = () => { const links = exits('link'); return links.length > 0 && links.every((l) => l.sheet); };
  globalThis.look = (node) => [node, ...node.querySelectorAll('*')].map((n) => {
    const style = getComputedStyle(n);
    const at = n.getBoundingClientRect();
    return `${n.localName}.${(n.getAttribute('class') ?? '').replace(/ ?wv-exit$/, '')} ${Math.round(at.left)},${Math.round(at.top)} ${paint.map((p) => style.getPropertyValue(p)).join('|')}`;
  });
  globalThis.motion = (node) => node.getAnimations().map((a) => {
    const { duration, fill } = a.effect.getTiming();
    const last = a.effect.getKeyframes().at(-1);
    return { duration, fill, easing: a.effect.getKeyframes()[0].easing, opacity: last.opacity ?? null, translate: last.translate ?? null, scale: last.scale ?? null };
  });
  globalThis.finishMotion = (node) => { for (const a of node.getAnimations({ subtree: true })) a.finish(); };
};

export const spyExits = (page) => page.addInitScript(spy, { paint: PAINT });
