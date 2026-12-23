export const widthQueries = (source) => [...source.matchAll(/@(media|container)([^{;]*)\{|matchMedia\('([^']*)'\)/g)].flatMap(([, kind, query, js]) => {
  const on = kind === 'container' ? query.trim().split(/[\s(]/)[0] : 'window';
  return [...(query ?? js).matchAll(/\((min|max)-width:\s*([\d.]+px)\)/g)].map(([, edge, px]) => `${on} ${edge}-width: ${px}`);
});
