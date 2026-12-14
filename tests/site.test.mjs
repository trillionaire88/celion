// Plain-node checks for the static site. Run with: node --test tests/site.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');

test('has share (Open Graph / Twitter) tags, canonical and favicon', () => {
  for (const needle of ['property="og:title"', 'property="og:description"', 'property="og:image"',
    'name="twitter:card"', 'rel="canonical"', 'rel="icon"']) {
    assert.ok(html.includes(needle), `missing ${needle}`);
  }
});

test('og:image points at an image that exists in the repo', () => {
  const m = html.match(/property="og:image" content="[^"]*\/(img\/[^"]+)"/);
  assert.ok(m, 'og:image not found');
  assert.ok(existsSync(join(root, m[1])), `${m[1]} is missing`);
});

test('content stays visible without JS, without IntersectionObserver and with reduced motion', () => {
  assert.match(html, /<noscript><style>\.reveal\{opacity:1;transform:none\}<\/style><\/noscript>/);
  assert.match(html, /\.no-io \.reveal\{opacity:1;transform:none\}/);
  assert.match(html, /@media \(prefers-reduced-motion:reduce\)/);
  assert.ok(html.includes("'IntersectionObserver' in window"));
});

test('mobile menu button exposes its state to screen readers', () => {
  assert.match(html, /id="navToggle"[^>]*aria-controls="navLinks"[^>]*aria-expanded="false"/);
  assert.ok(html.includes("toggle.setAttribute('aria-expanded'"));
});

test('keyboard focus is visible', () => {
  assert.match(html, /:focus-visible\{outline:/);
});

test('every image has alt text', () => {
  const imgs = html.match(/<img\b[^>]*>/g) || [];
  for (const tag of imgs) assert.match(tag, /\balt="[^"]+"/, tag);
});

test('robots.txt and 404 page exist', () => {
  assert.ok(existsSync(join(root, 'robots.txt')));
  assert.ok(existsSync(join(root, '404.html')));
});

test('inline script parses', () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(scripts.length > 0);
  for (const code of scripts) assert.doesNotThrow(() => new Function(code));
});
