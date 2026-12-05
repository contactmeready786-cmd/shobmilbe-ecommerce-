// 🖥️ (owner, 2026-12-04) The admin looks like software: no emoji in headings, tabs and buttons; data keeps its emoji.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { adminPlain, stripEmoji } from '../lib/next/admin-plain';

test('emoji leave labels, an emoji-only label stays', () => {
  assert.equal(stripEmoji('🗑️ Delete'), 'Delete');
  assert.equal(stripEmoji('🗑️'), '🗑️');
  assert.equal(stripEmoji('Save'), 'Save');
});
test('headings and buttons lose emoji, table cells and owner text keep them', () => {
  const page = h('div', null,
    h('h1', null, '📖 User manual'),
    h('button', { className: 'btn' }, '💾 Save'),
    h('button', { 'aria-label': 'Delete' }, '🗑️'),
    h('table', null, h('tbody', null, h('tr', null, h('td', null, '📦 Box')))),
    h('h2', { translate: 'no' }, '🎁 Gift kit'));
  const html = renderToStaticMarkup(adminPlain(page) as never);
  assert.match(html, /<h1>User manual<\/h1>/);
  assert.match(html, />Save</);
  assert.match(html, />🗑️</);
  assert.match(html, /📦 Box/);
  assert.match(html, /🎁 Gift kit/);
});
test('a decorative emoji box inside a button goes away', () => {
  const html = renderToStaticMarkup(adminPlain(h('button', { className: 'btn' }, h('span', { 'aria-hidden': 'true' }, '🔄'), ' Refresh')) as never);
  assert.equal(html, '<button class="btn"> Refresh</button>');
});
test('a button inside a table cell loses its emoji, the cell text keeps it', () => {
  const html = renderToStaticMarkup(adminPlain(h('table', null, h('tbody', null, h('tr', null, h('td', null, '📦 Box ', h('a', { className: 'btn btn-sm' }, '✏️ Edit')))))) as never);
  assert.match(html, /📦 Box /);
  assert.match(html, /<a class="btn btn-sm">Edit<\/a>/);
});
test('a lone emoji piece beside words goes', () => {
  const html = renderToStaticMarkup(adminPlain(h('a', { className: 'btn' }, '🎨', ' ', '3 options')) as never);
  assert.equal(html, '<a class="btn"> 3 options</a>');
});
