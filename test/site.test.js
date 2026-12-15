'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { build, html, rss, bringsV10 } = require('../index/site')
const { plain, lostQuotes, compare, issueBody } = require('../index/guide-watch')
const { anchor, indexUrl } = require('../src/anchor')
const { checkDeps } = require('../src/check')

const pkg = (name, verdict, extra = {}) => ({ name, version: '1.0.0', weekly: 10, kind: 'peer', range: '^8', verdict, ...extra })
const idx = (packages) => ({ generated: '2026-12-15T16:25:43.992Z', target: '10.9.0', packages })

test('anchors: scoped and unscoped names stay apart, and are unique in the real index', () => {
  assert.notStrictEqual(anchor('@acme/x'), anchor('acme-x'))
  assert.strictEqual(indexUrl('@videojs/http-streaming'), 'https://jesusborobia3.github.io/videojs10-check/#videojs/http-streaming')
  const all = require('../data/index.json').packages.map((p) => anchor(p.name))
  assert.strictEqual(new Set(all).size, all.length)
})

test('html: escaped, sorted by downloads, with the advice from the guide', () => {
  const page = html(idx([
    pkg('small', 'v10', { kind: null, range: null }),
    pkg('videojs-ima', 'blocks-v10', { weekly: 5000 }),
    pkg('videojs-record', 'gets-v10', { kind: 'dependency', range: '>=7"<b>' })
  ]), [{ date: '2026-12-22T00:00:00Z', name: 'small', from: 'blocks-v10', to: 'v10', version: '2.0.0' }], null)
  assert.ok(page.indexOf('id="videojs-ima"') < page.indexOf('id="small"'))
  assert.ok(!page.includes('<b>\'') && page.includes('&gt;=7&quot;&lt;b&gt;'))
  assert.match(page, /No equivalent/)
  assert.match(page, /installs v10 by itself/)
  assert.match(page, /Recent changes/)
  assert.strictEqual((page.match(/<tr id=/g) || []).length, 3)
})

test('bringsV10: only a direct dependency installs v10 by itself', () => {
  assert.strictEqual(bringsV10(pkg('a', 'gets-v10', { kind: 'dependency' })), true)
  assert.strictEqual(bringsV10(pkg('a', 'gets-v10')), false)
  assert.strictEqual(bringsV10(pkg('a', 'blocks-v10', { kind: 'dependency' })), false)
})

test('rss: item with the link to the row and a valid date', () => {
  const x = rss([{ date: '2026-12-22T06:41:00Z', name: '@a/b', from: 'blocks-v10', to: 'v10', version: '2.0.0', prevVersion: '1.0.0' }], idx([]))
  assert.match(x, /<title>@a\/b: Stays on v8 → Uses v10 \(1\.0\.0 → 2\.0\.0\)<\/title><link>https:\/\/jesusborobia3\.github\.io\/videojs10-check\/#a\/b<\/link>/)
  assert.match(x, /<pubDate>Tue, 22 Dec 2026 06:41:00 GMT<\/pubDate>/)
})

test('build: writes the site from the real data', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vjs10-site-'))
  const r = build(path.join(__dirname, '..', 'data'), out)
  assert.ok(r.packages > 400)
  for (const f of ['index.html', 'feed.xml', 'index.json', 'events.json', '.nojekyll']) assert.ok(fs.existsSync(path.join(out, f)), f)
  const page = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
  assert.ok(page.includes('id="videojs-contrib-ads"'))
  assert.ok(!/undefined|\[object|NaN/.test(page.replace(/<script>[\s\S]*<\/script>/, '')))
  fs.rmSync(out, { recursive: true })
})

test('CLI findings link to the row in the index', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vjs10-link-'))
  const w = (f, o) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), JSON.stringify(o)) }
  w('package.json', { dependencies: { 'videojs-record': '^4' } })
  w('node_modules/videojs-record/package.json', { name: 'videojs-record', version: '4.8.0', dependencies: { 'video.js': '>=7.0.5' } })
  w('node_modules/video.js/package.json', { name: 'video.js', version: '10.9.0' })
  const f = checkDeps(root).findings.find((x) => x.code === 'PLUGIN_GETS_V10_SHIM')
  assert.match(f.message, /Index: https:\/\/jesusborobia3\.github\.io\/videojs10-check\/#videojs-record$/)
  fs.rmSync(root, { recursive: true })
})

test('guide watcher: Markdown does not hide a quote, a rewrite does', () => {
  const md = '# G\n- **No ads support.** v8’s IMA has no [v10](https://x.y) `equivalent`.\n| YouTube | a tech | @videojs/youtube-video |\n'
  assert.strictEqual(plain('**A** [b](c) | `d`'), 'a b d')
  assert.deepStrictEqual(lostQuotes(md, { ima: { quote: "No ads support. v8's IMA has no v10 equivalent." }, yt: { quote: 'YouTube | a tech' } }), [])
  const r = compare({ sha256: 'old', packages: ['@videojs/gone'] }, md, { pl: { quote: 'No playlist support.' } })
  assert.deepStrictEqual([r.changed, r.added, r.removed, r.lost], [true, ['@videojs/youtube-video'], ['@videojs/gone'], [{ quote: 'No playlist support.', names: ['pl'] }]])
  assert.match(issueBody(r, { sha256: 'old' }), /"No playlist support\." \(pl\)/)
  assert.strictEqual(compare({ sha256: r.sha256, packages: [] }, md).changed, false)
})
