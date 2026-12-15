#!/usr/bin/env node
'use strict'
// Weekly watcher of the official migration guide (its Markdown version).
// Reports when the text changes, which quotes of data/plugins.json are no longer in it,
// and which @videojs/* packages appeared or disappeared.
// Usage: node index/guide-watch.js [--save] [--body issue.md]
// Prints one JSON line. A network error is reported, not fatal.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { guide: GUIDE, plugins: PLUGINS } = require('../data/plugins.json')

const SOURCE = GUIDE + '.md'
const SAVED = path.join(__dirname, '..', 'data', 'guide.json')
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex')

// Markdown to bare words, so that bold, code, links and table padding do not matter.
function plain (s) {
  return String(s)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[*`\\|]/g, ' ')
    .replace(/\s+/g, ' ').replace(/ ([.,;:])/g, '$1')
    .trim().toLowerCase()
}

function lostQuotes (md, plugins = PLUGINS) {
  const text = plain(md)
  const by = new Map()
  for (const [name, p] of Object.entries(plugins)) {
    if (text.includes(plain(p.quote))) continue
    by.set(p.quote, [...(by.get(p.quote) || []), name])
  }
  return [...by].map(([quote, names]) => ({ quote, names }))
}

const packagesIn = (md) => [...new Set(md.match(/@videojs\/[a-z0-9]+(?:-[a-z0-9]+)*/g) || [])].sort()

function compare (saved, md, plugins = PLUGINS) {
  const sha = sha256(md)
  const packages = packagesIn(md)
  const before = (saved && saved.packages) || []
  return {
    changed: !saved || saved.sha256 !== sha,
    sha256: sha,
    packages,
    lost: lostQuotes(md, plugins),
    added: packages.filter((x) => !before.includes(x)),
    removed: before.filter((x) => !packages.includes(x))
  }
}

function issueBody (r, saved) {
  const l = [`The Video.js 10 migration guide changed: sha256 \`${((saved && saved.sha256) || '?').slice(0, 12)}\` → \`${r.sha256.slice(0, 12)}\`.`, '', `Source: ${SOURCE}`, '']
  if (r.lost.length) l.push('**Quotes in `data/plugins.json` that are no longer in the guide** (check the replacement of these plugins):', '', ...r.lost.map((q) => `- "${q.quote}" (${q.names.join(', ')})`), '')
  if (r.added.length) l.push(`Packages now mentioned: ${r.added.join(', ')}`, '')
  if (r.removed.length) l.push(`Packages no longer mentioned: ${r.removed.join(', ')}`, '')
  if (!r.lost.length && !r.added.length && !r.removed.length) l.push('Every quote is still there and the packages are the same. Worth a read for new sections.', '')
  l.push('To close: update `data/plugins.json` if needed, then run `node index/guide-watch.js --save`.')
  return l.join('\n') + '\n'
}

async function main (argv) {
  const saved = (() => { try { return JSON.parse(fs.readFileSync(SAVED, 'utf8')) } catch { return null } })()
  let md
  try {
    const res = await fetch(SOURCE, { signal: AbortSignal.timeout(60000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    md = await res.text()
    if (!md.startsWith('#')) throw new Error('not Markdown')
  } catch (e) {
    console.log(JSON.stringify({ changed: false, error: e.message }))
    return
  }
  const r = compare(saved, md)
  if (argv.includes('--save')) fs.writeFileSync(SAVED, JSON.stringify({ source: SOURCE, checked: new Date().toISOString().slice(0, 10), sha256: r.sha256, packages: r.packages }, null, 1) + '\n')
  const i = argv.indexOf('--body')
  if (i >= 0 && r.changed) fs.writeFileSync(argv[i + 1], issueBody(r, saved))
  console.log(JSON.stringify({ changed: r.changed, sha256: r.sha256, lost: r.lost, added: r.added, removed: r.removed }))
}

if (require.main === module) main(process.argv.slice(2))
module.exports = { plain, lostQuotes, packagesIn, compare, issueBody }
