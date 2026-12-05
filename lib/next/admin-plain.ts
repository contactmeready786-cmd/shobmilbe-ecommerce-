// 🖥️ The admin as professional software (owner, 2026-12-04): headings, tabs, buttons and form labels carry no emoji —
// the menu, tabs and buttons use one set of plain line icons, and colour is kept for meaning (a status, a warning).
// Emoji stay where they are data (a product's or category's own emoji, inside tables, the owner's own text marked
// translate="no" / data-no-i18n). A label that is ONLY an emoji (an icon button) is left as it is, so nothing goes blank.
import { Fragment, cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';

type Props = Record<string, unknown> & { children?: ReactNode; className?: string };

/** emoji, their variation selectors / joiners / skin tones, and keycap marks */
const EMOJI = /(?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:️|‍|[\u{1F3FB}-\u{1F3FF}]|⃣|\p{Extended_Pictographic})*️?/gu;
const HAS_WORD = /[\p{L}\p{N}]/u;
/** where an emoji is decoration, not information */
const CHROME_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'button', 'summary', 'legend', 'th']);
const CHROME_CLASS = /(?:^|\s)(?:btn|tab|home-tab|vx-item|chip|nav-chip|set-title|kpi-label|field-label|label|link-btn)(?:\s|$)/;
const SKIP_TAGS = new Set(['script', 'style', 'textarea', 'code', 'pre', 'template', 'select']);

/** "🗑️ Delete" → "Delete"; "Delete 🗑️" → "Delete"; a string that is only emoji stays */
export function stripEmoji(s: string): string {
  EMOJI.lastIndex = 0;
  if (!EMOJI.test(s)) return s;
  EMOJI.lastIndex = 0;
  let out = s.replace(EMOJI, '').replace(/[ \t]{2,}/g, ' ');
  if (!HAS_WORD.test(out)) return s;
  if (/^\s*(?:\p{Extended_Pictographic}|\p{Regional_Indicator})/u.test(s)) out = out.replace(/^[ \t]+/, '');
  if (/(?:\p{Extended_Pictographic}|\uFE0F)\s*$/u.test(s)) out = out.replace(/[ \t]+$/, '');
  return out;
}

const isClass = (f: unknown) => typeof f === 'function' && !!(f as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent;

/** the text this element shows itself (its string children), to decide whether stripping leaves words */
function ownText(children: ReactNode): string {
  const list = Array.isArray(children) ? children.flat(Infinity as 1) : [children];
  return list.map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : isValidElement(c) && typeof c.type === 'string' && ['b', 'span', 'small', 'strong'].includes(c.type) ? ownText((c.props as Props).children) : '')).join('');
}

function walk(node: ReactNode, depth: number, chrome: boolean): ReactNode {
  if (depth > 400) return node;
  if (typeof node === 'string') return chrome ? stripEmoji(node) : node;
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((x) => walk(x as ReactNode, depth + 1, chrome));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<Props>;
  const props = el.props || {};
  const type = el.type as unknown;
  if (typeof type === 'function' && !isClass(type)) {
    let drawn: unknown;
    try { drawn = (type as (p: Props) => unknown)(props); } catch { return node; }
    if (drawn && typeof (drawn as Promise<unknown>).then === 'function') return node;
    const out = walk(drawn as ReactNode, depth + 1, chrome);
    return el.key !== null && el.key !== undefined ? createElement(Fragment, { key: el.key }, out) : out;
  }
  if (typeof type !== 'string') {
    return 'children' in props ? cloneElement(el, undefined, walk(props.children, depth + 1, chrome)) : node;
  }
  const tag = type.toLowerCase();
  if (SKIP_TAGS.has(tag) || props.translate === 'no' || 'data-no-i18n' in props || props.dangerouslySetInnerHTML) return node;
  if (!('children' in props)) return node;
  // a decorative emoji box inside a heading / button / tab ("<span aria-hidden>🔄</span> Refresh") goes away
  if (chrome && props['aria-hidden'] && props['aria-hidden'] !== 'false') {
    const t = ownText(props.children);
    EMOJI.lastIndex = 0;
    if (t && !HAS_WORD.test(t.replace(EMOJI, ''))) return null;
  }
  let here = chrome || CHROME_TAGS.has(tag) || (typeof props.className === 'string' && CHROME_CLASS.test(props.className));
  // an icon-only button keeps its emoji (there is nothing else to read)
  if (here && !chrome) { const t = ownText(props.children); if (!HAS_WORD.test(t.replace(EMOJI, ''))) here = false; }
  let kids = props.children;
  // in a label that has words, a lone emoji piece ("🎨", " ", "3 options") goes too
  if (here && Array.isArray(kids)) {
    kids = kids.map((c) => { if (typeof c !== 'string') return c; EMOJI.lastIndex = 0; const rest = c.replace(EMOJI, ''); return rest.trim() === '' && rest.length < c.length ? '' : c; });
  }
  return cloneElement(el, undefined, walk(kids, depth + 1, here));
}

/** the whole admin page with plain (emoji-free) headings, tabs, buttons and labels. Never throws. */
export function adminPlain(node: ReactNode): ReactNode {
  try { return walk(node, 0, false); } catch { return node; }
}
