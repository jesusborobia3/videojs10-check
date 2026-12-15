#!/usr/bin/env node
'use strict'
// Verdict changes between two index runs, newest first, in data/events.json (for the RSS).
// Usage: node index/events.js <old index.json> <new index.json> [--out data/events.json]
const fs = require('fs')
const path = require('path')

function changes (oldIdx, newIdx) {
  if (!oldIdx || !Array.isArray(oldIdx.packages) || !oldIdx.packages.length) return []
  const before = new Map(oldIdx.packages.map((p) => [p.name, p]))
  const date = newIdx.generated
  const out = []
  for (const p of newIdx.packages) {
    const o = before.get(p.name)
    if (!o) {
      // npm search is not stable week to week: a new row is only news if it already runs on v10.
      if (p.verdict === 'v10') out.push({ date, name: p.name, from: null, to: p.verdict, version: p.version })
    } else if (o.verdict !== p.verdict) {
      out.push({ date, name: p.name, from: o.verdict, to: p.verdict, version: p.version, prevVersion: o.version })
    }
  }
  return out
}

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }

if (require.main === module) {
  const [oldF, newF] = process.argv.slice(2)
  const i = process.argv.indexOf('--out')
  const out = i > 0 ? process.argv[i + 1] : path.join(__dirname, '..', 'data', 'events.json')
  const items = changes(readJSON(oldF, null), JSON.parse(fs.readFileSync(newF, 'utf8')))
  fs.writeFileSync(out, JSON.stringify([...items, ...readJSON(out, [])].slice(0, 300), null, 1) + '\n')
  console.log(`${items.length} change(s)`)
}
module.exports = { changes }
