// The shop's style sheets must have matching { } (2026-12-05: a stray "}" in style.css made every browser drop the
// next block — the (max-width: 1100px) layout for 5-column product grids and the footer was silently gone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function braceProblem(css: string): string | null {
  let depth = 0, line = 1;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '\n') line++;
    else if (c === '/' && css[i + 1] === '*') { const end = css.indexOf('*/', i + 2); if (end < 0) return `comment never closed (line ${line})`; line += css.slice(i, end).split('\n').length - 1; i = end + 1; }
    else if (c === '"' || c === "'") { const end = css.indexOf(c, i + 1); if (end < 0) return `text never closed (line ${line})`; i = end; }
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth < 0) return `a "}" with no "{" (line ${line})`; }
  }
  return depth ? `${depth} "{" never closed` : null;
}

for (const f of ['public/css/style.css', 'public/css/admin.css']) {
  test(`${f}: every { has its }`, () => assert.equal(braceProblem(fs.readFileSync(f, 'utf8')), null));
}
test('the checker catches a stray }', () => assert.match(String(braceProblem('a { b: c; }\n}\n@media x { d {} }')), /line 2/));
