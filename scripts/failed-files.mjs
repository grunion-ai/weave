export default async function* failedFiles(source) {
  const failed = new Map();
  for await (const event of source) {
    const { file, name, todo, skip } = event.data ?? {};
    if (event.type !== 'test:fail' || !file || todo || skip) continue;
    const cases = failed.get(file) ?? new Set();
    if (name && name !== file) cases.add(String(name).replace(/\s+/g, ' ').trim());
    failed.set(file, cases);
  }
  yield [...failed].map(([file, cases]) => [file, ...cases].join('\t')).join('\n');
}
