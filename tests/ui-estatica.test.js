// U11/S2: el panel no usa scripts en línea, trae CSP estricta, todos sus archivos existen y el service worker los conoce.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { boot } from './helpers.js';

let t;
before(async () => { t = await boot(); });
after(() => t.close());
const pub = (p) => new URL('../public/' + p, import.meta.url);

test('index.html: sin scripts ni manejadores en línea; todos los .js existen', () => {
  const html = readFileSync(pub('index.html'), 'utf8');
  const tags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.ok(tags.length >= 15);
  for (const [, attrs, body] of tags) { assert.match(attrs, /\bsrc="\/js\/[a-z-]+\.js"/); assert.equal(body.trim(), '', 'script en línea'); assert.ok(existsSync(pub(attrs.match(/src="\/([^"]+)"/)[1]))); }
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html), 'manejador on*= en línea');
  assert.match(html, /rel="manifest"/); assert.match(html, /rel="icon"/); assert.match(html, /name="theme-color"/);
});

test('el panel responde con CSP estricta y sin sniffing', async () => {
  const r = await fetch(t.base + '/'); const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'(;|$)/); assert.ok(!/script-src[^;]*unsafe-inline/.test(csp)); assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /object-src 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('el service worker precarga solo archivos que existen', () => {
  const sw = readFileSync(pub('sw.js'), 'utf8'), names = [...sw.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).filter((n) => existsSync(pub('js/' + n + '.js')));
  assert.ok(names.length >= 18, 'lista de módulos en sw.js');
  for (const f of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'styles.css']) assert.ok(existsSync(pub(f)), f);
});

test('menú: toda pestaña pertenece a un grupo (no se pierde ninguna opción) y ningún grupo menciona ids que no existen', () => {
  const core = readFileSync(pub('js/core.js'), 'utf8'), nav = readFileSync(pub('js/nav.js'), 'utf8');
  const tabs = [...core.match(/const TABS=\[(.*)\];/)[1].matchAll(/\['([a-z]+)','[^']*',\[/g)].map((m) => m[1]);
  const line = nav.match(/const GROUPS=\[(.*)\];/)[1], inGroups = [...line.matchAll(/,\[((?:'[a-z]+',?)+)\]\]/g)].flatMap((m) => [...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]));
  assert.ok(tabs.length >= 23, 'pestañas: ' + tabs.length); assert.equal(new Set(inGroups).size, inGroups.length, 'una opción en dos grupos');
  for (const id of tabs) assert.ok(inGroups.includes(id), `la pestaña "${id}" no está en ningún grupo del menú`);
  for (const id of inGroups) assert.ok(tabs.includes(id), `el grupo menciona "${id}", que no existe`);
});
