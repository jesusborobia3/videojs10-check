#!/usr/bin/env node
'use strict'
// Weekly index of the npm packages that plug into Video.js 8: what happens to each
// one now that `npm install video.js` gives you the empty v10 package?
//
//   node index/build.js [--max 5000] [--out data/index.json]
//
// Only names, versions, ranges, weekly downloads and verdicts are stored. The npm
// search API also returns maintainer e-mails: they are dropped.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { allows, pluginAdvice, isV10Package } = require('../src/check')
const PLUGINS = require('../data/plugins.json')

const REGISTRY = 'https://registry.npmjs.org'
const QUERIES = ['keywords:videojs-plugin', 'keywords:videojs', 'keywords:video.js', 'videojs', 'video.js plugin']
const MAX_TARBALL = 25e6
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function get (url, kind = 'json', tries = 5) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'videojs10-check-index' }, signal: AbortSignal.timeout(60000) })
      if (res.ok) return kind === 'json' ? await res.json() : Buffer.from(await res.arrayBuffer())
      if (res.status === 404) return null
      await sleep(res.status === 429 ? 15000 * (i + 1) : 2000 * (i + 1))
    } catch { await sleep(2000 * (i + 1)) }
  }
  throw new Error('GET failed ' + url)
}

// The official packages and video.js itself are not plugins, except the v8 ones the guide talks about.
function isCandidate (name) {
  if (name === 'video.js' || name.startsWith('@types/')) return false
  if (name.startsWith('@videojs/')) return Object.prototype.hasOwnProperty.call(PLUGINS.plugins, name)
  return true
}

async function candidates () {
  const seen = new Map()
  for (const q of QUERIES) {
    for (let from = 0; from < 1000; from += 250) {
      const d = await get(`${REGISTRY}/-/v1/search?text=${encodeURIComponent(q)}&size=250&from=${from}`)
      const objs = (d && d.objects) || []
      for (const o of objs) {
        const p = o.package
        if (!isCandidate(p.name)) continue
        const tagged = /video-?js|\bvjs\b/i.test(p.name) || (p.keywords || []).some((k) => /^video\.?js/i.test(String(k)))
        const prev = seen.get(p.name)
        const weekly = (o.downloads && o.downloads.weekly) || 0
        if (!prev || weekly > prev.weekly) seen.set(p.name, { name: p.name, weekly, tagged })
      }
      if (objs.length < 250) break
      await sleep(1500)
    }
  }
  for (const name of Object.keys(PLUGINS.plugins)) if (!seen.has(name)) seen.set(name, { name, weekly: null, tagged: true })
  return [...seen.values()].sort((a, b) => (b.weekly || 0) - (a.weekly || 0) || a.name.localeCompare(b.name))
}

// How a package asks for video.js, from its published package.json.
function declared (meta) {
  const dep = meta.dependencies && meta.dependencies['video.js']
  const peer = meta.peerDependencies && meta.peerDependencies['video.js']
  const optional = !!(meta.peerDependenciesMeta && meta.peerDependenciesMeta['video.js'] && meta.peerDependenciesMeta['video.js'].optional)
  if (dep) return { kind: 'dependency', range: dep }
  if (peer) return { kind: optional ? 'optional peer' : 'peer', range: peer }
  return { kind: null, range: null }
}

const V8_API = /\.\s*(registerPlugin|registerComponent|registerTech|getPlugin|getComponent|getTech)\s*\)?\s*\(|\bvideojs\s*\.\s*(plugin|extend)\s*\(|\bvideojs\s*\(/
const V10_IMPORT = /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)['"](@videojs\/[a-z-]+)(?:\/[^'"]*)?['"]/g

// This error text lives in videojs() itself (v5 to v8): a file with it contains the player.
const CORE_MARK = 'The element or ID supplied is not valid'

function apiFromText (text) {
  const out = { v8: /video\.?js/i.test(text) && V8_API.test(text), v10: false, bundled: text.includes(CORE_MARK) }
  for (const m of text.matchAll(V10_IMPORT)) if (isV10Package(m[1])) out.v10 = true
  return out
}

function apiFromDir (dir) {
  const out = { v8: false, v10: false, bundled: false }
  const visit = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') visit(f) } else if (e.isFile() && /\.(m|c)?[jt]sx?$|\.vue$/.test(e.name) && !/\.d\.[mc]?ts$/.test(e.name) && fs.statSync(f).size < 8e6) {
        const a = apiFromText(fs.readFileSync(f, 'utf8'))
        out.v8 = out.v8 || a.v8
        out.v10 = out.v10 || a.v10
        out.bundled = out.bundled || a.bundled
      }
    }
  }
  visit(dir)
  return out
}

// gets-v10   npm installs the empty v10 package under it today and it throws
// blocks-v10 its range stops at v8 or earlier: ERESOLVE (peer) or a second copy of v8 (dependency)
// undeclared it uses the v8 API but declares no video.js range, so npm says nothing
// bundled    it declares nothing and ships its own copy of video.js inside, so npm cannot break it
// v10        its code imports the v10 packages
// unclear    its range accepts v10 and no v8 call was found in the published files
// null       not a Video.js package as far as we can tell
function verdict (decl, api, target) {
  if (api && api.v10) return 'v10'
  if (decl.range) {
    const ok = allows(decl.range, target)
    if (ok === null) return 'unclear'
    if (!ok) return 'blocks-v10'
    return api && api.v8 ? 'gets-v10' : 'unclear'
  }
  if (api && api.bundled) return 'bundled'
  return api && api.v8 ? 'undeclared' : null
}

// Some tarballs carry folders without write or search permission.
const unlock = (dir) => { try { execFileSync('chmod', ['-R', 'u+rwX', dir], { stdio: 'ignore' }) } catch {} }

async function scanTarball (meta, work) {
  if (!meta.dist || !meta.dist.tarball || (meta.dist.unpackedSize || 0) > MAX_TARBALL * 4) return null
  const tgz = await get(meta.dist.tarball, 'buffer')
  if (!tgz || tgz.length > MAX_TARBALL) return null
  const dir = fs.mkdtempSync(path.join(work, 'p-'))
  try {
    const file = path.join(dir, 'p.tgz')
    const out = path.join(dir, 'x')
    fs.mkdirSync(out)
    fs.writeFileSync(file, tgz)
    // Untrusted data: it is only unpacked and read as text, never run.
    execFileSync('tar', ['-xzf', file, '-C', out, '--no-same-owner', '--no-same-permissions', '--delay-directory-restore'], { stdio: 'ignore' })
    unlock(out)
    return apiFromDir(out)
  } finally { unlock(dir); fs.rmSync(dir, { recursive: true, force: true }) }
}

async function inspect (c, target, work) {
  const meta = await get(`${REGISTRY}/${c.name.replace('/', '%2F')}/latest`)
  if (!meta) return { skip: 'not found' }
  const decl = declared(meta)
  const deps = { ...meta.dependencies, ...meta.peerDependencies }
  const accepts = decl.range && allows(decl.range, target) !== false
  if (!decl.range && !c.tagged) return { skip: 'no video.js' }
  const needScan = !decl.range || accepts || Object.keys(deps).some(isV10Package)
  const api = needScan ? await scanTarball(meta, work) : null
  const v = verdict(decl, api, target)
  if (!v) return { skip: 'no v8 or v10 API found' }
  const advice = pluginAdvice(c.name)
  return { row: {
    name: c.name,
    version: meta.version,
    weekly: c.weekly || 0,
    ...decl,
    verdict: v,
    replace: advice.verdict,
    with: advice.with,
    deprecated: meta.deprecated ? true : undefined
  } }
}

function summarize (rows) {
  const s = { packages: rows.length, weekly: 0, byVerdict: {} }
  for (const r of rows) {
    s.weekly += r.weekly
    const v = s.byVerdict[r.verdict] || (s.byVerdict[r.verdict] = { count: 0, weekly: 0 })
    v.count++
    v.weekly += r.weekly
  }
  return s
}

async function main (argv) {
  const opt = (n, d) => { const i = argv.indexOf(n); return i === -1 ? d : argv[i + 1] }
  const max = Number(opt('--max', 5000))
  const outFile = opt('--out', path.join(__dirname, '..', 'data', 'index.json'))
  const tags = await get(`${REGISTRY}/-/package/video.js/dist-tags`)
  const target = tags.latest
  if (!/^1\d\./.test(target)) throw new Error('video.js latest is not v10+: ' + target)
  const list = (await candidates()).slice(0, max)
  console.error(`candidates: ${list.length}, video.js latest ${target}`)
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vjs10-index-'))
  const rows = []
  const skipped = {}
  let next = 0
  const worker = async () => {
    while (next < list.length) {
      const c = list[next++]
      let r
      try { r = await inspect(c, target, work) } catch (e) { r = { skip: 'error' }; console.error(c.name, e.message.slice(0, 120)) }
      if (r.skip) skipped[r.skip] = (skipped[r.skip] || 0) + 1
      else rows.push(r.row)
    }
  }
  await Promise.all([1, 2, 3, 4].map(worker))
  fs.rmSync(work, { recursive: true, force: true })
  if ((skipped.error || 0) > list.length / 20) throw new Error(`too many errors: ${skipped.error}`)
  rows.sort((a, b) => b.weekly - a.weekly || a.name.localeCompare(b.name))
  const out = { generated: new Date().toISOString(), target, summary: summarize(rows), skipped, packages: rows }
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1) + '\n')
  console.error(JSON.stringify(out.summary), JSON.stringify(skipped))
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1) })
module.exports = { isCandidate, declared, apiFromText, verdict, summarize }
