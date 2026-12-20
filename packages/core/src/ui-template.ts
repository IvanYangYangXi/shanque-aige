// Shared by the browser loader and Web exporter. Paths are relative to ui/views/<name>/.
export function uiTemplateDir(name: unknown): string {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(name)) throw Error('Invalid UI template name');
  return 'ui/views/' + name;
}

export function parseUiTemplate(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid view.json');
  const data = raw as Record<string, unknown>;
  function file(value: unknown, suffix: string) {
    if (
      typeof value !== 'string' ||
      !value.endsWith(suffix) ||
      !value.split('/').every((part) => /^[\w-][\w.-]*$/.test(part))
    )
      throw Error('Invalid UI template resource: ' + String(value));
    return value;
  }
  function files(key: string, suffix: string) {
    const list = data[key] === undefined ? [] : data[key];
    if (!Array.isArray(list)) throw Error('Invalid view.json field: ' + key);
    return list.map((item) => file(item, suffix));
  }
  const images: Record<string, string> = Object.create(null);
  if (data.images !== undefined) {
    if (!data.images || typeof data.images !== 'object' || Array.isArray(data.images))
      throw Error('Invalid template images');
    for (const [key, guid] of Object.entries(data.images)) {
      if (!key.startsWith('assets/') || typeof guid !== 'string' || !/^a_[0-9A-HJKMNP-TV-Z]{26}$/.test(guid))
        throw Error('Invalid template image: ' + key);
      images[file(key, '')] = guid;
    }
  }
  return {
    styles: files('styles', '.css'),
    markup: files('markup', '.html'),
    scripts: files('scripts', '.js'),
    images,
  };
}
