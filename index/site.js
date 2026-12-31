#!/usr/bin/env node
'use strict'
// Builds the static site from data/index.json, data/events.json and data/guide.json:
//   index.html (table with filters and one #<package> anchor per row), feed.xml, index.json, events.json
// Usage: node index/site.js [dataDir] [outDir]
const fs = require('fs')
const path = require('path')
const { SITE, anchor } = require('../src/anchor')
const { pluginAdvice } = require('../src/check')
const { guide: GUIDE } = require('../data/plugins.json')

const REPO = 'https://github.com/jesusborobia3/videojs10-check'
const ORDER = ['gets-v10', 'blocks-v10', 'undeclared', 'bundled', 'v10', 'unclear']
const LABEL = { 'gets-v10': 'Gets the empty v10', 'blocks-v10': 'Stays on v8', undeclared: 'No range declared', bundled: 'Own copy inside', v10: 'Uses v10', unclear: 'Unclear' }
const HELP = {
  'gets-v10': 'its range accepts Video.js 10, but its code calls the v8 API, which the v10 package does not have',
  'blocks-v10': 'its range stops at v8 or earlier: npm refuses it (peer) or installs a second copy of v8 (dependency) next to v10',
  undeclared: 'it calls the v8 API and declares no video.js range, so npm never warns',
  bundled: 'it ships its own copy of video.js, so npm cannot break it',
  v10: 'its code imports the new @videojs/* packages',
  unclear: 'invalid or git range, or no v8 call found in the published files'
}
const REPLACE = { media: 'Media component', builtin: 'Built in', none: 'No equivalent', rebuild: 'Not in the guide' }

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const label = (v) => LABEL[v] || v
function fmt (n) {
  n = Number(n) || 0
  return n >= 1e6 ? (n / 1e6).toFixed(1) + ' M' : n >= 1e4 ? Math.round(n / 1e3) + ' k' : n >= 1e3 ? (n / 1e3).toFixed(1) + ' k' : String(n)
}

// A fresh install brings v10 without the app asking for it: the range is a direct dependency, not a peer.
const bringsV10 = (p) => p.verdict === 'gets-v10' && p.kind === 'dependency'

function replaceCell (p) {
  if (p.verdict === 'v10') return '<span class="muted">—</span>'
  const a = pluginAdvice(p.name)
  return `<span title="Guide: ${esc(a.quote)}"${a.verdict === 'rebuild' ? ' class="muted"' : ''}>${esc(REPLACE[a.verdict])}</span>${a.with ? `<br><small>${esc(a.with)}</small>` : ''}`
}

function row (p) {
  const id = anchor(p.name)
  const flags = []
  if (bringsV10(p)) flags.push('<span class="flag" title="video.js is a direct dependency with an open range: npm installs v10 under it by itself">installs v10 by itself</span>')
  if (p.deprecated) flags.push('<span class="muted">deprecated on npm</span>')
  return `<tr id="${esc(id)}" data-v="${esc(p.verdict)}" data-name="${esc(p.name.toLowerCase())}">
<td><a href="#${esc(id)}">#</a> <a href="https://www.npmjs.com/package/${esc(p.name)}">${esc(p.name)}</a> <small>${esc(p.version)}</small></td>
<td class="n">${esc(fmt(p.weekly))}</td>
<td><span class="st ${esc(p.verdict)}" title="${esc(HELP[p.verdict])}">${esc(label(p.verdict))}</span>${flags.length ? '<br>' + flags.join(' · ') : ''}</td>
<td>${p.range ? `<code>${esc(p.range)}</code><br><small>${esc(p.kind)}</small>` : '<span class="muted">—</span>'}</td>
<td>${replaceCell(p)}</td>
</tr>`
}

function html (idx, events, guide) {
  const pkgs = [...idx.packages].sort((a, b) => b.weekly - a.weekly || a.name.localeCompare(b.name))
  const by = (v) => pkgs.filter((p) => p.verdict === v)
  const sum = (l) => l.reduce((n, p) => n + (p.weekly || 0), 0)
  const gets = by('gets-v10')
  const blocks = by('blocks-v10')
  const buttons = ['all', ...ORDER].map((v) => `<button data-f="${v}">${v === 'all' ? 'All' : esc(LABEL[v])} (${v === 'all' ? pkgs.length : by(v).length})</button>`).join(' ')
  const recent = (events || []).slice(0, 10).map((e) => `<li>${esc(e.date.slice(0, 10))} <a href="#${esc(anchor(e.name))}">${esc(e.name)}</a> ${esc(e.version)}: ${esc(e.from ? label(e.from) : 'new')} → ${esc(label(e.to))}</li>`).join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Video.js 10 plugin index: which Video.js plugins on npm break</title>
<meta name="description" content="${pkgs.length} npm packages that plug into Video.js, with their video.js range, what happens to them with Video.js 10 and what the official guide offers instead.">
<link rel="alternate" type="application/rss+xml" title="Video.js 10 plugin index: changes" href="feed.xml">
<style>
body{font:15px/1.45 system-ui,sans-serif;max-width:1150px;margin:2em auto;padding:0 1em;color:#222}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:.4em;vertical-align:top;text-align:left}td.n{text-align:right;white-space:nowrap}
.st{padding:.1em .4em;border-radius:3px;white-space:nowrap;background:#eee}.gets-v10{background:#f7c6c6}.blocks-v10{background:#fbe3c0}.undeclared{background:#f5efc0}.bundled{background:#d6e6fb}.v10{background:#d9f2d9}
.flag{color:#b00;font-size:85%}.muted{color:#777}button{margin:.1em;cursor:pointer}button.on{font-weight:bold}tr:target{outline:2px solid #36c}input{padding:.3em}code{font-size:90%}
/* phones: one card per row instead of a table wider than the screen */
@media (max-width:700px){thead{display:none}table,tbody,tr,td{display:block}tr[hidden]{display:none}tr{border-bottom:1px solid #8886;padding:.6em 0}td,td.n,td.num{border:0;padding:.1em 0;text-align:left;overflow-wrap:anywhere}td:empty{display:none}td:nth-child(2):not(:empty)::before{content:"Weekly downloads: ";font-size:85%;opacity:.7}td:nth-child(4):not(:empty)::before{content:"video.js range: ";font-size:85%;opacity:.7}td:nth-child(5):not(:empty)::before{content:"In v10: ";font-size:85%;opacity:.7}}
</style></head><body>
<h1>Video.js 10 plugin index</h1>
<p>In Video.js 10 the <code>video.js</code> package has no player: it only holds shims that throw <code>VJS8_LEGACY_*</code> errors, and there is no plugin system
(<a href="${esc(GUIDE)}">migration guide</a>). This page lists ${pkgs.length} npm packages that plug into Video.js and what happens to each one.
Rebuilt every Tuesday; last run ${esc(idx.generated.slice(0, 10))}, against <code>video.js</code> ${esc(idx.target)}.</p>
<p><b>${gets.length}</b> packages (${esc(fmt(sum(gets)))} downloads a week) accept v10 in their range while their code calls the v8 API;
<b>${gets.filter(bringsV10).length}</b> of them have <code>video.js</code> as a direct dependency, so a fresh install brings the empty package by itself.
<b>${blocks.length}</b> (${esc(fmt(sum(blocks)))}) stay on v8 or earlier, and <b>${by('v10').length}</b> already use the v10 packages.
Video.js 8 gets security fixes until 2028-10-01, so staying on it is a valid choice: pin <code>"video.js": "^8"</code>.</p>
<p><small>Verdicts come from the declared range and a static read of the published files. Nothing is run. The "In v10" column only repeats the official guide; hover for the quote.
Check your own project: <code>npx github:jesusborobia3/videojs10-check</code> or the <a href="${REPO}#github-action">GitHub Action</a>.
Wrong row? <a href="${REPO}/issues">Open an issue</a>. · <a href="feed.xml">RSS of changes</a> · <a href="index.json">JSON</a>
${guide && guide.sha256 ? `<br>Replacements checked against the guide on ${esc(guide.checked)}; a weekly job opens an issue when the guide changes.` : ''}</small></p>
${recent ? `<h2>Recent changes</h2><ul>${recent}</ul>` : ''}
<p>${buttons} <input id="q" type="search" placeholder="Filter by name" aria-label="Filter by name"> <span id="n" class="muted" aria-live="polite"></span></p>
<table><thead><tr><th>Package</th><th>Weekly</th><th>With Video.js 10</th><th>video.js range</th><th>In v10</th></tr></thead>
<tbody>
${pkgs.map(row).join('\n')}
</tbody></table>
<script>
(function(){var f='all',q=document.getElementById('q'),n=document.getElementById('n'),rows=[].slice.call(document.querySelectorAll('tbody tr')),bs=[].slice.call(document.querySelectorAll('button[data-f]'));
function apply(){var t=q.value.trim().toLowerCase(),c=0;rows.forEach(function(r){var ok=(f==='all'||r.dataset.v===f)&&(!t||r.dataset.name.indexOf(t)>=0);r.hidden=!ok;if(ok)c++;});bs.forEach(function(b){b.className=b.dataset.f===f?'on':'';});n.textContent=c+' shown';}
function fromHash(){var h='';try{h=decodeURIComponent(location.hash.slice(1));}catch(e){}if(!h)return;if(document.getElementById(h)){f='all';q.value='';apply();document.getElementById(h).scrollIntoView();}else{n.textContent='"'+h+'" is not in the index';}}
bs.forEach(function(b){b.onclick=function(){f=b.dataset.f;apply();};});q.oninput=apply;window.addEventListener('hashchange',fromHash);apply();fromHash();})();
</script>
<script data-goatcounter="https://jesusbs14.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>
</body></html>
`
}

function rss (events, idx) {
  const items = (events || []).slice(0, 50).map((e) => {
    const what = e.from
      ? `${label(e.from)} → ${label(e.to)}${e.prevVersion && e.prevVersion !== e.version ? ` (${e.prevVersion} → ${e.version})` : ''}`
      : `new in the index (${label(e.to)})`
    return `<item><title>${esc(`${e.name}: ${what}`)}</title><link>${esc(SITE + '#' + anchor(e.name))}</link><guid isPermaLink="false">${esc(`${e.name}@${e.version}:${e.to}:${e.date}`)}</guid><pubDate>${new Date(e.date).toUTCString()}</pubDate></item>`
  }).join('\n')
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
<title>Video.js 10 plugin index: changes</title>
<link>${SITE}</link>
<description>Packages whose Video.js 10 verdict changed between weekly runs, and new packages built on v10. Last run ${esc(idx.generated.slice(0, 10))}.</description>
${items}
</channel></rss>
`
}

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }

function build (dataDir, outDir) {
  const idx = JSON.parse(fs.readFileSync(path.join(dataDir, 'index.json'), 'utf8'))
  const events = readJSON(path.join(dataDir, 'events.json'), [])
  const guide = readJSON(path.join(dataDir, 'guide.json'), null)
  fs.mkdirSync(outDir, { recursive: true })
  const write = (f, s) => fs.writeFileSync(path.join(outDir, f), s)
  write('index.html', html(idx, events, guide))
  write('feed.xml', rss(events, idx))
  write('index.json', JSON.stringify(idx))
  write('events.json', JSON.stringify(events))
  write('.nojekyll', '')
  return { packages: idx.packages.length, events: events.length }
}

if (require.main === module) {
  const root = path.join(__dirname, '..')
  const [dataDir = path.join(root, 'data'), outDir = path.join(root, 'site')] = process.argv.slice(2)
  console.log(build(dataDir, outDir))
}
module.exports = { build, html, rss, bringsV10, LABEL }
