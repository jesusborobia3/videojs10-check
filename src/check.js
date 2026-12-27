'use strict'
// videojs10-check: what breaks when a project meets Video.js 10.
// No dependencies. Reads the installed tree (node_modules, any package manager)
// or an npm, Yarn Classic or pnpm lockfile, plus the project's own source for Video.js 8 calls.

const fs = require('fs')
const path = require('path')
const { satisfies } = require('./semver')
const PLUGINS = require('../data/plugins.json')
const { indexUrl } = require('./anchor')

const GUIDE = PLUGINS.guide
const ERR_DOCS = 'https://videojs.org/docs/reference/api/'

function allows (range, version) {
  if (typeof range !== 'string') return null
  try { return satisfies(version, range) } catch { return null }
}
const majorOf = (v) => { const m = /^(\d+)\./.exec(String(v || '')); return m ? +m[1] : null }
const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
const readText = (f) => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }

// ---------------------------------------------------------------- tree
// A tree is a Map from a POSIX path relative to the project root
// ('node_modules/a/node_modules/b') to { name, version, dependencies, peerDependencies }.

function treeFromLock (lock) {
  const tree = new Map()
  for (const [p, e] of Object.entries(lock.packages || {})) {
    if (!p || e.link) continue
    const name = e.name || p.slice(p.lastIndexOf('node_modules/') + 13)
    tree.set(p, { name, version: e.version, dependencies: e.dependencies || {}, peerDependencies: e.peerDependencies || {} })
  }
  return tree
}

function treeFromYarnLock (text, ownRange) {
  const tree = new Map()
  if (!/^# yarn lockfile v1$/m.test(text)) return tree
  const entries = new Map()
  let entry
  let deps = false
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    if (!line.startsWith(' ')) {
      entry = null
      deps = false
      if (!line.endsWith(':')) continue
      const selectors = line.slice(0, -1).split(/,\s+/).map(s => s.replace(/^"|"$/g, ''))
      const at = selectors[0].indexOf('@', 1) // skip the leading @ of a scoped name
      if (at < 1) continue
      entry = { name: selectors[0].slice(0, at), dependencies: {}, peerDependencies: {} }
      for (const selector of selectors) entries.set(selector, entry)
    } else if (entry && /^  \S/.test(line)) {
      const version = /^  version "?([^" ]+)/.exec(line)
      if (version) entry.version = version[1]
      deps = /^  (?:dependencies|optionalDependencies):$/.test(line)
    } else if (deps) {
      const dep = /^    "?video\.js"? (.+)$/.exec(line)
      if (dep) entry.dependencies['video.js'] = dep[1].replace(/^"|"$/g, '')
    }
  }

  // Yarn records selectors, not install paths. Put a different resolution
  // under the plugin so resolveFrom sees its copy instead of the app's.
  const root = ownRange && entries.get('video.js@' + ownRange)
  if (root && root.version) tree.set('node_modules/video.js', root)
  for (const e of new Set(entries.values())) {
    if (!e.version || e.name === 'video.js') continue
    const range = e.dependencies['video.js']
    const video = range && entries.get('video.js@' + range)
    if (range && (!video || !video.version)) continue
    let p = 'node_modules/' + e.name
    if (tree.has(p)) p += '@' + e.version
    tree.set(p, e)
    if (video && video !== root) tree.set(p + '/node_modules/video.js', video)
  }
  return tree
}

// pnpm lockfile v9 stores resolved versions, not the original dependency
// ranges. Keep each snapshot's resolution local without inventing a range.
function treeFromPnpmLock (text) {
  const tree = new Map()
  if (!/^lockfileVersion: ['"]?9\.0['"]?$/m.test(text)) return tree
  const video = version => ({ name: 'video.js', version, dependencies: {}, peerDependencies: {} })
  let section, entry, group, rootVideo
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    if (/^\S/.test(line)) {
      section = line
      entry = group = rootVideo = null
    } else if (/^  \S/.test(line)) {
      entry = line.trim().replace(/:$/, '').replace(/^['"]|['"]$/g, '')
      group = rootVideo = null
      // A workspace-wide snapshot list cannot be attributed to one app.
      if (section === 'importers:' && entry !== '.') return new Map()
    } else if (/^    \S/.test(line)) {
      group = line.trim()
      rootVideo = null
    } else if (section === 'importers:' && entry === '.' && /^(devDependencies|optionalDependencies|dependencies):$/.test(group)) {
      if (/^      \S/.test(line)) rootVideo = line.trim() === 'video.js:'
      const m = rootVideo && /^        version: ['"]?(\d+\.\d+\.\d+[\w.+-]*)/.exec(line)
      if (m) tree.set('node_modules/video.js', video(m[1]))
    } else if (section === 'snapshots:' && entry && /^(optionalDependencies|dependencies):$/.test(group)) {
      const dep = /^      video\.js: ['"]?(\d+\.\d+\.\d+[\w.+-]*)/.exec(line)
      if (!dep) continue
      const pkg = /^(.+?)@(\d+\.\d+\.\d+[\w.+-]*)(?:\(|$)/.exec(entry)
      if (!pkg || pkg[1] === 'video.js') continue
      const p = 'node_modules/' + entry
      tree.set(p, { name: pkg[1], version: pkg[2], dependencies: {}, peerDependencies: {} })
      tree.set(p + '/node_modules/video.js', video(dep[1]))
    }
  }
  return tree
}

function treeFromNodeModules (root) {
  const tree = new Map()
  const seen = new Set()
  const realRoot = fs.realpathSync(root)
  function visit (dir, depth) {
    if (depth > 12) return
    let real
    try { real = fs.realpathSync(dir) } catch { return }
    if (seen.has(real)) return
    seen.add(real)
    let entries
    try { entries = fs.readdirSync(dir) } catch { return }
    for (const ent of entries) {
      if (ent.startsWith('.') && ent !== '.pnpm') continue
      if (ent === '.pnpm') {
        for (const store of safeList(path.join(dir, ent))) visit(path.join(dir, ent, store, 'node_modules'), depth + 1)
        continue
      }
      const pkgs = ent.startsWith('@') ? safeList(path.join(dir, ent)).map((s) => path.join(ent, s)) : [ent]
      for (const rel of pkgs) {
        const pdir = path.join(dir, rel)
        let preal
        try { preal = fs.realpathSync(pdir) } catch { continue }
        const pj = readJSON(path.join(preal, 'package.json'))
        if (!pj || !pj.name) continue
        const key = path.relative(realRoot, path.join(real, rel)).split(path.sep).join('/')
        if (!tree.has(key)) tree.set(key, { name: pj.name, version: pj.version, dependencies: pj.dependencies || {}, peerDependencies: pj.peerDependencies || {} })
        visit(path.join(preal, 'node_modules'), depth + 1)
      }
    }
  }
  visit(path.join(root, 'node_modules'), 0)
  return tree
}
function safeList (d) { try { return fs.readdirSync(d) } catch { return [] } }

// Node's lookup: walk up from the package's folder through each node_modules.
function resolveFrom (tree, pkgPath, dep) {
  let base = pkgPath
  while (true) {
    const cand = (base ? base + '/' : '') + 'node_modules/' + dep
    if (tree.has(cand)) return cand
    if (!base) return null
    const i = base.lastIndexOf('/node_modules/')
    base = i === -1 ? (base.startsWith('node_modules/') ? '' : null) : base.slice(0, i)
    if (base === null) return null
  }
}

// ---------------------------------------------------------------- packages
const isVideojsCore = (name) => name === 'video.js'
const isV10Package = (name) => /^@videojs\/(html|react|core|cdn|cli|[a-z-]+-video|[a-z-]+-audio|google-cast)$/.test(name)

function pluginAdvice (name) {
  const e = PLUGINS.plugins[name]
  if (e) return { verdict: e.verdict, with: e.with, quote: e.quote }
  return { verdict: 'rebuild', with: null, quote: 'v10 has no videojs.registerPlugin, player.myPlugin(), or plugin lifecycle. Audit each plugin and plan its replacement.' }
}

const ADVICE_TEXT = {
  media: (a) => `In v10 use ${a.with}.`,
  builtin: (a) => `In v10 this is built in: ${a.with}.`,
  none: () => 'Video.js 10 has no equivalent. Stay on video.js@8 (security fixes until 2028-10-01) if you need it.',
  rebuild: () => 'No v10 equivalent is listed in the official guide: rebuild it as a component, or stay on video.js@8.'
}

function checkDeps (root, opts = {}) {
  const findings = []
  const pj = readJSON(path.join(root, 'package.json')) || {}
  let tree = null
  let source = null
  if (fs.existsSync(path.join(root, 'node_modules'))) { tree = treeFromNodeModules(root); source = 'node_modules' }
  if ((!tree || tree.size === 0) && fs.existsSync(path.join(root, 'package-lock.json'))) {
    const lock = readJSON(path.join(root, 'package-lock.json'))
    if (lock && lock.packages) { tree = treeFromLock(lock); source = 'package-lock.json' }
  }
  const own = { ...pj.dependencies, ...pj.devDependencies, ...pj.optionalDependencies, ...pj.peerDependencies }
  if ((!tree || tree.size === 0) && fs.existsSync(path.join(root, 'yarn.lock'))) {
    const yarn = treeFromYarnLock(readText(path.join(root, 'yarn.lock')), own['video.js'])
    if (yarn.size) { tree = yarn; source = 'yarn.lock' }
  }
  if ((!tree || tree.size === 0) && fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) {
    const pnpm = treeFromPnpmLock(readText(path.join(root, 'pnpm-lock.yaml')))
    if (pnpm.size) { tree = pnpm; source = 'pnpm-lock.yaml' }
  }
  const pjFile = 'package.json'
  const pjText = readText(path.join(root, pjFile))
  const lineOf = (name) => { const i = pjText.split('\n').findIndex((l) => l.includes(`"${name}"`)); return i === -1 ? 1 : i + 1 }

  const rootVjs = tree && tree.get('node_modules/video.js')
  const rootMajor = rootVjs ? majorOf(rootVjs.version) : null
  const ownRange = own['video.js']
  const usesV10 = Object.keys(own).some(isV10Package) || (rootMajor !== null && rootMajor >= 10)

  if (ownRange && !rootVjs && allows(ownRange, '10.9.0')) {
    findings.push({ level: 'warning', code: 'RANGE_ALLOWS_10', file: pjFile, line: lineOf('video.js'), package: 'video.js',
      message: `Your range "video.js": "${ownRange}" accepts Video.js 10, which has no player in the video.js package. Pin "^8" to stay on v8, or move to @videojs/html / @videojs/react.` })
  }
  if (rootVjs && rootMajor >= 10 && ownRange) {
    findings.push({ level: 'notice', code: 'V10_INSTALLED', file: pjFile, line: lineOf('video.js'), package: 'video.js',
      message: `video.js ${rootVjs.version} is installed: it only contains shims that throw VJS8_LEGACY_* errors. The v10 player lives in @videojs/html or @videojs/react.` })
  }
  if (!tree) return { findings, source: null, packages: 0 }

  for (const [p, e] of tree) {
    if (isVideojsCore(e.name) || isV10Package(e.name)) continue
    const depRange = e.dependencies['video.js']
    const peerRange = e.peerDependencies['video.js']
    const known = Object.prototype.hasOwnProperty.call(PLUGINS.plugins, e.name)
    // pnpm entries have a snapshot resolution but no declared range.
    if (!depRange && !peerRange && !known && source !== 'pnpm-lock.yaml') continue
    const range = depRange || peerRange
    const resolved = resolveFrom(tree, p, 'video.js')
    const rv = resolved ? tree.get(resolved).version : null
    const rMajor = majorOf(rv)
    const advice = pluginAdvice(e.name)
    const direct = Object.prototype.hasOwnProperty.call(own, e.name)
    const where = direct ? { file: pjFile, line: lineOf(e.name) } : { file: pjFile, line: 1 }
    const id = `${e.name}@${e.version}`
    const tail = ' ' + ADVICE_TEXT[advice.verdict](advice) + ` Index: ${indexUrl(e.name)}`
    const base = { package: e.name, version: e.version, range: range || null, kind: depRange ? 'dependency' : (peerRange ? 'peer' : null), resolved: rv, advice, path: p, ...where }

    if (!depRange && peerRange && rootMajor !== null && rootMajor >= 10 && allows(peerRange, rootVjs.version) === false) {
      findings.push({ ...base, level: 'error', code: 'PEER_EXCLUDES_V10',
        message: `${id} declares peer "video.js": "${peerRange}", which excludes ${rootVjs.version}; npm install fails with ERESOLVE unless forced, and the plugin cannot run on v10.` + tail })
      continue
    }
    if (rMajor !== null && rMajor >= 10) {
      const manager = source === 'yarn.lock' ? 'Yarn' : 'npm'
      findings.push({ ...base, level: 'error', code: 'PLUGIN_GETS_V10_SHIM',
        message: `${id} loads video.js ${rv}, which has no player: it will throw VJS8_LEGACY_* at startup.` + (range && allows(range, rv) ? ` Its ${base.kind} range "${range}" let ${manager} pick v10.` : '') + tail })
      continue
    }
    if (rMajor !== null && rMajor < 10 && rootMajor !== null && rootMajor >= 10 && resolved !== 'node_modules/video.js') {
      findings.push({ ...base, level: 'error', code: 'PLUGIN_SECOND_COPY',
        message: `${id} uses its own copy of video.js ${rv} (${resolved}), while the project has ${rootVjs.version}. It registers on a player your app never creates.` + tail })
      continue
    }
    if (rMajor !== null && rMajor < 10) {
      if (range && allows(range, '10.9.0') && depRange) {
        findings.push({ ...base, level: 'warning', code: 'PLUGIN_RANGE_ALLOWS_10',
          message: `${id} depends on "video.js": "${depRange}", which accepts v10. A fresh install or npm update can switch it to the empty v10 package. Pin video.js@8 with "overrides".` + tail })
      } else if (opts.migrating || usesV10 || direct) {
        findings.push({ ...base, level: advice.verdict === 'none' ? 'warning' : 'notice', code: 'PLUGIN_BLOCKS_V10',
          message: `${id} only works with Video.js ${rMajor}.` + tail })
      }
      continue
    }
    if (rv === null && (direct || known)) {
      findings.push({ ...base, level: 'notice', code: 'PLUGIN_NO_VIDEOJS', message: `${id} is installed but video.js is not resolvable from it.` + tail })
    }
  }
  return { findings, source, packages: tree.size }
}

// ---------------------------------------------------------------- source scan
const SRC_EXT = /\.(m?[jt]sx?|cjs|cts|vue|svelte|astro|html?|erb|php|twig|njk|hbs|ejs|liquid|jinja2?|cshtml|razor)$/i
const SKIP_DIR = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', 'coverage', 'vendor', '.cache'])

const RULES = [
  { code: 'VJS8_LEGACY_INIT', re: /\bvideojs\s*\(/, level: 'error', what: '`videojs()` setup call' },
  { code: 'VJS8_LEGACY_INIT', re: /\bdata-setup\s*=/, level: 'error', what: '`data-setup` markup (Video.js 10 does not scan the page)' },
  { code: 'VJS8_LEGACY_INIT', re: /class(Name)?\s*=\s*["'{`][^"'`]*\bvideo-js\b/, level: 'warning', what: '`class="video-js"` markup' },
  { code: 'VJS8_LEGACY_PLUGIN', re: /\bvideojs\s*\.\s*(registerPlugin|getPlugin|getPlugins|plugin)\s*\(/, level: 'error', what: 'v8 plugin registry' },
  { code: 'VJS8_LEGACY_COMPONENT', re: /\bvideojs\s*\.\s*(registerComponent|getComponent|extend)\s*\(/, level: 'error', what: 'v8 component tree' },
  { code: 'VJS8_LEGACY_GET_PLAYER', re: /\bvideojs\s*\.\s*(getPlayer|getPlayers|getAllPlayers|players)\b/, level: 'error', what: 'v8 player lookup' },
  { code: 'VJS8_LEGACY_OPTIONS', re: /\bvideojs\s*\.\s*options\b/, level: 'error', what: 'v8 global options' },
  { code: 'V8_STYLESHEET', re: /video\.js\/dist\/video-js(\.min)?\.css|vjs\.zencdn\.net\/[\d.]+\/video-js(\.min)?\.css/, level: 'warning', what: 'stylesheet (in v10 it resolves to an empty file)' }
]

// Methods that popular v8 plugins add to the player. They do not exist on a v10 player.
// Only reported on something that looks like a player (player.ima(), this.player_.ads(), videojs('v').eme()).
const INSTANCE_CALLS = {
  ima: 'videojs-ima',
  ads: 'videojs-contrib-ads',
  playlist: 'videojs-playlist',
  playlistUi: 'videojs-playlist-ui',
  eme: 'videojs-contrib-eme',
  qualityLevels: 'videojs-contrib-quality-levels',
  qualityMenu: 'videojs-contrib-quality-menu',
  mobileUi: 'videojs-mobile-ui',
  hlsQualitySelector: 'videojs-hls-quality-selector',
  httpSourceSelector: 'videojs-http-source-selector',
  hotkeys: 'videojs-hotkeys',
  chromecast: '@silvermine/videojs-chromecast',
  airPlay: '@silvermine/videojs-airplay',
  overlay: 'videojs-overlay',
  watermark: 'videojs-watermark',
  markers: 'videojs-markers',
  wavesurfer: 'videojs-wavesurfer',
  record: 'videojs-record',
  mux: 'videojs-mux'
}
const INSTANCE_RE = new RegExp(`(?:\\b(?:\\w*[pP]layer_?(?:Ref)?|vjs)(?:\\.(?:current|value))?|\\bvideojs\\s*\\([^()]*\\))\\s*[?!]?\\.\\s*(${Object.keys(INSTANCE_CALLS).join('|')})\\s*(?:\\?\\.)?\\(`, 'g')

function walk (dir, out, root) {
  for (const ent of safeList(dir)) {
    if (SKIP_DIR.has(ent)) continue
    const f = path.join(dir, ent)
    let st
    try { st = fs.lstatSync(f) } catch { continue }
    if (st.isSymbolicLink()) continue
    if (st.isDirectory()) walk(f, out, root)
    else if (SRC_EXT.test(ent) && st.size < 2_000_000) out.push(f)
  }
  return out
}

function scanText (text, file) {
  const findings = []
  const mentions = /video\.js|videojs/i.test(text)
  if (!mentions) return findings
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/videojs10-check-disable-line/.test(line) || (i > 0 && /videojs10-check-disable-next-line/.test(lines[i - 1]))) continue
    for (const r of RULES) {
      if (!r.re.test(line)) continue
      const isCode = r.code.startsWith('VJS8_')
      findings.push({ level: r.level, code: r.code, file, line: i + 1,
        message: `Video.js 8 ${r.what}.` + (isCode ? ` On v10 this throws ${r.code}: ${ERR_DOCS}${r.code.toLowerCase().replace(/_/g, '-')}` : ` See ${GUIDE}`) })
    }
    for (const m of line.matchAll(INSTANCE_RE)) {
      const name = INSTANCE_CALLS[m[1]]
      const advice = pluginAdvice(name)
      findings.push({ level: 'warning', code: 'V8_PLUGIN_CALL', file, line: i + 1, package: name, advice,
        message: `.${m[1]}() comes from the Video.js 8 plugin ${name}; a v10 player does not have it. ` + ADVICE_TEXT[advice.verdict](advice) })
    }
  }
  return findings
}

function scanSource (root, paths) {
  const files = []
  for (const p of paths) {
    const abs = path.resolve(root, p)
    let st
    try { st = fs.statSync(abs) } catch { continue }
    if (st.isDirectory()) walk(abs, files, root)
    else files.push(abs)
  }
  const findings = []
  for (const f of files) {
    let text
    try { text = fs.readFileSync(f, 'utf8') } catch { continue }
    for (const x of scanText(text, path.relative(root, f).split(path.sep).join('/'))) findings.push(x)
  }
  return { findings, files: files.length }
}

function run (root, opts = {}) {
  const deps = checkDeps(root, opts)
  const src = scanSource(root, opts.paths && opts.paths.length ? opts.paths : ['.'])
  const ignored = new Set(opts.ignore || [])
  const findings = [...deps.findings, ...src.findings].filter(f => !ignored.has(f.package))
  const order = { error: 0, warning: 1, notice: 2 }
  findings.sort((a, b) => order[a.level] - order[b.level] || a.file.localeCompare(b.file) || a.line - b.line)
  return { findings, treeSource: deps.source, packages: deps.packages, files: src.files }
}

module.exports = { run, checkDeps, scanText, scanSource, treeFromLock, treeFromYarnLock, treeFromPnpmLock, treeFromNodeModules, resolveFrom, allows, pluginAdvice, isV10Package, RULES, INSTANCE_CALLS }
