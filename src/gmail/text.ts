/** Turn rendered email HTML into text with one line per visual line. */

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE',
  'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE',
  'SECTION', 'TABLE', 'TR', 'UL',
]);

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD']);

export interface TextOptions {
  /** Elements matching this selector are left out (quoted replies, etc.). */
  exclude?: string;
}

export function elementToText(root: Element, opts: TextOptions = {}): string {
  const out: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      out.push((node.textContent ?? '').replace(/[ \t\r\n ]+/g, ' '));
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (SKIP_TAGS.has(el.tagName)) return;
    if (opts.exclude && el !== root && el.matches(opts.exclude)) return;
    if (el.tagName === 'BR') {
      out.push('\n');
      return;
    }
    const block = BLOCK_TAGS.has(el.tagName);
    if (block) out.push('\n');
    if (el.tagName === 'A') {
      const href = el.getAttribute('href') ?? '';
      const text = el.textContent ?? '';
      // Keep link targets that the visible text hides ("LinkedIn" -> URL).
      el.childNodes.forEach(walk);
      if (/^https?:/i.test(href) && !text.includes(href.replace(/^https?:\/\//i, '').replace(/\/$/, ''))) {
        out.push(` <${href}>`);
      }
      return;
    }
    el.childNodes.forEach(walk);
    if (el.tagName === 'TD' || el.tagName === 'TH') out.push(' ');
    if (block) out.push('\n');
  };
  walk(root);
  return out
    .join('')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
