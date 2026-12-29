// Writes public/privacy.html and public/terms.html from docs/privacy-policy.md and docs/terms.md, so the documents
// have one source. Run it after editing either file: npm run pages
// It understands the little Markdown those files use: headings, paragraphs, lists, tables, bold and links.
// It leaves out the draft note at the top and every [Lawyer: ...] note. While [brackets] remain, the page says DRAFT.
import { readFileSync, writeFileSync } from 'node:fs';

const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
function inline(text) {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(https:\/\/baby-data-tracker\.com)(\/[a-z]+)/g, '<a href="$2">$1$2</a>')
    .replace(/\b([a-z]+@baby-data-tracker\.com)\b/g, '<a href="mailto:$1">$1</a>');
}

function toHtml(markdown) {
  const text = markdown.replace(/\[Lawyer:[^\]]*\]/gs, '');
  const lines = text.split('\n');
  const out = [];
  let para = [], list = null;
  const flushPara = () => { if (para.join(' ').trim()) out.push(`<p>${inline(para.join(' ').trim())}</p>`); para = []; };
  const flushList = () => {
    if (!list) return;
    const render = (items, tag) => `<${tag}>${items.map((i) => `<li>${inline(i.text.trim())}${i.sub.length ? render(i.sub, 'ul') : ''}${i.after ? `<p>${inline(i.after.trim())}</p>` : ''}</li>`).join('')}</${tag}>`;
    out.push(render(list.items, list.tag));
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('>')) continue; // the draft note
    if (/^#{1,3} /.test(line)) {
      flushPara(); flushList();
      const level = line.match(/^#+/)[0].length;
      out.push(`<h${level}>${inline(line.replace(/^#+ /, '').replace(' (DRAFT)', ''))}</h${level}>`);
    } else if (line.startsWith('|')) {
      flushPara(); flushList();
      const rows = [];
      while (lines[i]?.startsWith('|')) rows.push(lines[i++].split('|').slice(1, -1).map((c) => c.trim()));
      i--;
      const [head, , ...body] = rows;
      out.push(`<div class="scroll"><table><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table></div>`);
    } else if (/^\s*([-*]|\d+\.) /.test(line)) {
      flushPara();
      const sub = /^\s{2,}/.test(line);
      const tag = /^\s*\d+\./.test(line) ? 'ol' : 'ul';
      const item = { text: line.replace(/^\s*([-*]|\d+\.) /, ''), sub: [] };
      if (sub && list) list.items.at(-1).sub.push(item);
      else { if (!list) list = { tag, items: [] }; list.items.push(item); }
    } else if (!line.trim()) {
      flushPara();
      // A blank line inside a list item's nested list keeps the list open.
      if (list && !/^\s+([-*]|\d+\.) |^\s{2,}\S/.test(lines[i + 1] ?? '')) flushList();
    } else if (list && /^\s{2,}\S/.test(line)) {
      // After a blank line: a paragraph of the outer item, below its nested list. Otherwise the line continues the item.
      const last = list.items.at(-1);
      if (!lines[i - 1].trim() || last.after) last.after = (last.after ?? '') + ' ' + line.trim();
      else (last.sub.length ? last.sub.at(-1) : last).text += ' ' + line.trim();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara(); flushList();
  return out.join('\n');
}

function page(title, body, draft) {
  return `<!doctype html>
<html lang="en-AU">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${title} · Baby Data Tracker</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css">
</head>
<body class="setup">
  <main class="page">
    <p><a href="/">Back to the app</a></p>
${draft ? '    <p class="error">DRAFT: not yet reviewed. Parts in [brackets] are still being decided.</p>\n' : ''}${body}
    <footer class="about"><p><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/sources">Sources</a></p><p class="tagline">Made with love by sleep deprived parents</p></footer>
  </main>
</body>
</html>
`;
}

for (const [from, to, title] of [['docs/privacy-policy.md', 'public/privacy.html', 'Privacy policy'], ['docs/terms.md', 'public/terms.html', 'Terms of use']]) {
  const md = readFileSync(from, 'utf8');
  const draft = /\[(?!Lawyer)[^\]]+\]/.test(md.replace(/\[Lawyer:[^\]]*\]/gs, '').replace(/^>.*$/gm, ''));
  writeFileSync(to, page(title, toHtml(md), draft));
  console.log(`${to} written${draft ? ' (still a draft)' : ''}`);
}
