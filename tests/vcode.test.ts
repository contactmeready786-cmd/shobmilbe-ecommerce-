// 🔎 Site-verification codes: whatever form the owner pastes, the page's <meta> carries only the bare code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vcode } from '../lib/util';

test('verification code: bare, DNS form, or whole meta tag → bare code', () => {
  assert.equal(vcode('sFFKvFkz_abc'), 'sFFKvFkz_abc');
  assert.equal(vcode('google-site-verification=sFFKvFkz_abc'), 'sFFKvFkz_abc');
  assert.equal(vcode(' facebook-domain-verification=abc123 '), 'abc123');
  assert.equal(vcode('<meta name="google-site-verification" content="XyZ-1" />'), 'XyZ-1');
  assert.equal(vcode('<meta name="google-site-verification" content="google-site-verification=XyZ-1" />'), 'XyZ-1');
  assert.equal(vcode(''), '');
  assert.equal(vcode(undefined), '');
});
