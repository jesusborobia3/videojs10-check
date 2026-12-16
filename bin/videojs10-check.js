#!/usr/bin/env node
'use strict'
const fs = require('fs')
const path = require('path')
const { run } = require('../src/check')
const pkg = require('../package.json')
const { guide: GUIDE } = require('../data/plugins.json')

const HELP = `videojs10-check [paths...] [options]

Finds what breaks when a project meets Video.js 10: plugins that load the
empty v10 "video.js" package, second copies of v8, peer ranges that exclude
v10, plugins with no v10 equivalent, and Video.js 8 calls in your code.

Options:
  --root <dir>        project root with package.json (default: .)
  --migrating         also list every plugin that blocks a move to v10
  --format <f>        text (default), json, github, markdown, sarif
  --ignore <package>  omit findings for this exact package name (repeatable)
  --strict            exit 1 on warnings too
  -h, --help          this help
`

function parse (argv) {
  const o = { paths: [], ignore: [], format: 'text', root: '.', strict: false, migrating: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-h' || a === '--help') o.help = true
    else if (a === '--strict') o.strict = true
    else if (a === '--migrating') o.migrating = true
    else if (a === '--ignore' || a.startsWith('--ignore=')) {
      const name = a === '--ignore' ? argv[i + 1] : a.slice(9)
      if (!name || name.startsWith('-')) o.error = '--ignore requires a package name'
      else {
        o.ignore.push(name)
        if (a === '--ignore') i++
      }
    } else if (a === '--format') o.format = argv[++i]
    else if (a.startsWith('--format=')) o.format = a.slice(9)
    else if (a === '--root') o.root = argv[++i]
    else if (a.startsWith('--root=')) o.root = a.slice(7)
    else if (a.startsWith('-')) { o.bad = a } else o.paths.push(a)
  }
  return o
}

const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
const escProp = (s) => esc(s).replace(/:/g, '%3A').replace(/,/g, '%2C')
const md = (s) => String(s).replace(/\|/g, '\\|')

function sarif (findings) {
  const level = { error: 'error', warning: 'warning', notice: 'note' }
  const rules = new Map()
  for (const f of findings) if (!rules.has(f.code)) rules.set(f.code, { id: f.code, helpUri: GUIDE })
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'videojs10-check', version: pkg.version, informationUri: 'https://github.com/jesusborobia3/videojs10-check', rules: [...rules.values()] } },
      results: findings.map((f) => ({
        ruleId: f.code,
        level: level[f.level],
        message: { text: f.message },
        locations: [{ physicalLocation: { artifactLocation: { uri: f.file.split('/').map(encodeURIComponent).join('/') }, region: { startLine: f.line } } }]
      }))
    }]
  }
}

function printOverride (root, findings, format) {
  const risky = findings.filter((x) => x.code === 'PLUGIN_RANGE_ALLOWS_10')
  if (!risky.length) return

  // pnpm 11 and later ignore the "pnpm" field of package.json; pnpm 10 reads both places.
  const pnpm = fs.existsSync(path.join(root, 'pnpm-lock.yaml'))
  const pin = { 'video.js': '^8' }
  let snippet
  if (pnpm) snippet = 'overrides:\n  video.js: ^8'
  else if (fs.existsSync(path.join(root, 'yarn.lock'))) snippet = JSON.stringify({ resolutions: pin }, null, 2)
  // npm rejects a global override that differs from a direct dependency's spec.
  else snippet = JSON.stringify({ overrides: Object.fromEntries(risky.map((x) => [x.package, pin])) }, null, 2)

  process.stdout.write(`\nTo stay on Video.js 8, merge this into your root ${pnpm ? 'pnpm-workspace.yaml' : 'package.json'}:\n\n`)
  process.stdout.write(format === 'markdown' ? '```' + (pnpm ? 'yaml' : 'json') + '\n' + snippet + '\n```\n' : snippet + '\n')
}

function main () {
  const o = parse(process.argv.slice(2))
  if (o.help) { process.stdout.write(HELP); return 0 }
  if (o.error) { process.stderr.write(o.error + '\n'); return 2 }
  if (o.bad) { process.stderr.write(`unknown option ${o.bad}\n\n` + HELP); return 2 }
  if (!['text', 'json', 'github', 'markdown', 'sarif'].includes(o.format)) { process.stderr.write(`unknown format ${o.format}\n`); return 2 }
  const root = path.resolve(o.root)
  const res = run(root, { paths: o.paths, migrating: o.migrating, ignore: o.ignore })
  const f = res.findings
  const n = (l) => f.filter((x) => x.level === l).length
  if (o.format === 'json') {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n')
  } else if (o.format === 'sarif') {
    process.stdout.write(JSON.stringify(sarif(f), null, 2) + '\n')
  } else if (o.format === 'github') {
    for (const x of f) process.stdout.write(`::${x.level} file=${escProp(x.file)},line=${x.line},title=${escProp('videojs10-check ' + x.code)}::${esc(x.message)}\n`)
    process.stdout.write(`videojs10-check: ${n('error')} errors, ${n('warning')} warnings, ${n('notice')} notices\n`)
  } else if (o.format === 'markdown') {
    process.stdout.write('### videojs10-check\n\n')
    if (!f.length) process.stdout.write('Nothing found that breaks with Video.js 10.\n')
    else {
      process.stdout.write('| Level | Where | Code | What |\n|---|---|---|---|\n')
      for (const x of f) process.stdout.write(`| ${x.level} | \`${md(x.file)}:${x.line}\` | ${x.code} | ${md(x.message)} |\n`)
    }
    process.stdout.write(`\n${n('error')} errors, ${n('warning')} warnings, ${n('notice')} notices.\n`)
  } else {
    for (const x of f) process.stdout.write(`${x.file}:${x.line}  ${x.level.padEnd(7)} ${x.code}  ${x.message}\n`)
    const src = res.treeSource ? `${res.packages} installed packages from ${res.treeSource}` : 'no node_modules or package-lock.json found'
    process.stdout.write(`\n${n('error')} errors, ${n('warning')} warnings, ${n('notice')} notices (${src}; ${res.files} source files)\n`)
  }
  if (o.format === 'text' || o.format === 'markdown') printOverride(root, f, o.format)
  if (n('error') || (o.strict && n('warning'))) return 1
  return 0
}

process.exitCode = main()
