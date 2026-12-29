'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')
const { run, checkDeps, scanText, treeFromLock, resolveFrom, allows, pluginAdvice } = require('../src/check')

function project (files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vjs10-'))
  for (const [rel, content] of Object.entries(files)) {
    const f = path.join(dir, rel)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  }
  return dir
}
const pkg = (name, version, extra = {}) => ({ name, version, ...extra })
const codes = (fs_) => fs_.map((x) => `${x.code}:${x.package || x.file}`).sort()

test('semver: matches npm semver on every video.js range seen in npm', () => {
  const cases = require('./semver-cases.json')
  let checked = 0
  for (const [range, v, expected] of cases) {
    const got = allows(range, v)
    if (got === null) { assert.strictEqual(expected, false, range); continue }
    assert.strictEqual(got, expected, `${range} vs ${v}`)
    checked++
  }
  assert.ok(checked > 500)
})

test('videojs-record pulls the v10 shim (real case from npm, 2026-12-15)', () => {
  const dir = project({
    'package.json': { dependencies: { 'videojs-record': '^4.8.0' } },
    'node_modules/video.js/package.json': pkg('video.js', '10.9.0'),
    'node_modules/videojs-record/package.json': pkg('videojs-record', '4.8.0', { dependencies: { 'video.js': '>=7.0.5', 'videojs-wavesurfer': '>=3.10.0' } }),
    'node_modules/videojs-wavesurfer/package.json': pkg('videojs-wavesurfer', '3.10.0', { dependencies: { 'video.js': '>=7.0.5' } })
  })
  const { findings, source } = checkDeps(dir)
  assert.strictEqual(source, 'node_modules')
  assert.deepStrictEqual(codes(findings), ['PLUGIN_GETS_V10_SHIM:videojs-record', 'PLUGIN_GETS_V10_SHIM:videojs-wavesurfer'])
  const rec = findings.find((x) => x.package === 'videojs-record')
  assert.strictEqual(rec.level, 'error')
  assert.strictEqual(rec.line, 3)
  assert.match(rec.message, /range ">=7.0.5" let npm pick v10/)
})

test('second copy of v8 under a plugin while the app has v10', () => {
  const dir = project({
    'package.json': { dependencies: { 'video.js': '^10.9.0', 'videojs-hls-quality-selector': '^2.0.0' } },
    'node_modules/video.js/package.json': pkg('video.js', '10.9.0'),
    'node_modules/videojs-hls-quality-selector/package.json': pkg('videojs-hls-quality-selector', '2.0.0', { dependencies: { 'video.js': '^8' } }),
    'node_modules/videojs-hls-quality-selector/node_modules/video.js/package.json': pkg('video.js', '8.23.4')
  })
  const f = checkDeps(dir).findings
  assert.deepStrictEqual(codes(f), ['PLUGIN_SECOND_COPY:videojs-hls-quality-selector', 'V10_INSTALLED:video.js'])
  assert.match(f.find((x) => x.code === 'PLUGIN_SECOND_COPY').message, /rebuild it as a component/)
})

test('peer range excluding v10, with the guide verdict for ads', () => {
  const dir = project({
    'package.json': { dependencies: { 'video.js': '10.9.0', 'videojs-contrib-ads': '7.5.2' } },
    'node_modules/video.js/package.json': pkg('video.js', '10.9.0'),
    'node_modules/videojs-contrib-ads/package.json': pkg('videojs-contrib-ads', '7.5.2', { peerDependencies: { 'video.js': '^8.11.6' } })
  })
  const f = checkDeps(dir).findings.find((x) => x.package === 'videojs-contrib-ads')
  assert.strictEqual(f.code, 'PEER_EXCLUDES_V10')
  assert.strictEqual(f.advice.verdict, 'none')
  assert.match(f.message, /no equivalent/)
})

test('project still on v8: only warns about ranges that accept v10', () => {
  const dir = project({
    'package.json': { dependencies: { 'video.js': '^8.23.4', 'videojs-record': '4.8.0', 'videojs-youtube': '3.0.1' } },
    'node_modules/video.js/package.json': pkg('video.js', '8.23.4'),
    'node_modules/videojs-record/package.json': pkg('videojs-record', '4.8.0', { dependencies: { 'video.js': '>=7.0.5' } }),
    'node_modules/videojs-youtube/package.json': pkg('videojs-youtube', '3.0.1', { dependencies: { 'video.js': '5.x || 6.x || 7.x || 8.x' } })
  })
  const f = checkDeps(dir).findings
  const rec = f.find((x) => x.package === 'videojs-record')
  assert.strictEqual(rec.code, 'PLUGIN_RANGE_ALLOWS_10')
  assert.strictEqual(rec.level, 'warning')
  const yt = f.find((x) => x.package === 'videojs-youtube')
  assert.strictEqual(yt.code, 'PLUGIN_BLOCKS_V10')
  assert.strictEqual(yt.level, 'notice')
  assert.match(yt.message, /@videojs\/youtube-video/)
})

test('own range that accepts v10 without anything installed', () => {
  const dir = project({ 'package.json': { dependencies: { 'video.js': '*' } } })
  const f = checkDeps(dir).findings
  assert.deepStrictEqual(codes(f), ['RANGE_ALLOWS_10:video.js'])
})

test('package-lock.json v3 when node_modules is missing', () => {
  const lock = { lockfileVersion: 3, packages: {
    '': { dependencies: { 'videojs-markers': '^1.0.1' } },
    'node_modules/video.js': { version: '10.9.0' },
    'node_modules/videojs-markers': { version: '1.0.1', peerDependencies: { 'video.js': '>=4' } }
  } }
  const dir = project({ 'package.json': { dependencies: { 'videojs-markers': '^1.0.1' } }, 'package-lock.json': lock })
  const r = checkDeps(dir)
  assert.strictEqual(r.source, 'package-lock.json')
  assert.deepStrictEqual(codes(r.findings), ['PLUGIN_GETS_V10_SHIM:videojs-markers'])
})

test('CLI: Yarn Classic resolves each plugin by its video.js selector without an install', (t) => {
  const dir = project({
    'package.json': { dependencies: { 'video.js': '^8', '@demo/plugin': '^1', 'other-plugin': '2' } },
    'yarn.lock': `# yarn lockfile v1

"@demo/plugin@^1":
  version "1.0.0"
  dependencies:
    video.js ">=7.0.5"

other-plugin@2:
  version "2.0.0"
  dependencies:
    video.js "^8"

video.js@10, "video.js@>=7.0.5":
  version "10.9.0"

video.js@^8:
  version "8.23.4"
`
  })
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [
    path.join(__dirname, '..', 'bin', 'videojs10-check.js'), '--root', dir, '--format', 'json'
  ], { encoding: 'utf8' })
  assert.strictEqual(result.status, 1, result.stderr)
  const { treeSource, findings } = JSON.parse(result.stdout)
  assert.strictEqual(treeSource, 'yarn.lock')
  assert.deepStrictEqual(findings.map(f => [f.code, f.package, f.resolved]), [
    ['PLUGIN_GETS_V10_SHIM', '@demo/plugin', '10.9.0'],
    ['PLUGIN_BLOCKS_V10', 'other-plugin', '8.23.4']
  ])
})

test('CLI: pnpm v9 resolves scoped plugin snapshots independently of the root', (t) => {
  const dir = project({
    'package.json': { devDependencies: { 'video.js': '^8', '@demo/plugin': '^1', 'other-plugin': '2' } },
    'pnpm-lock.yaml': `lockfileVersion: '9.0'

importers:
  .:
    devDependencies:
      video.js:
        specifier: ^8
        version: 8.23.4

packages:
  '@demo/plugin@1.0.0':
    peerDependencies:
      video.js: '>=7'

snapshots:
  '@demo/plugin@1.0.0(video.js@10.9.0)':
    dependencies:
      video.js: 10.9.0
  other-plugin@2.0.0:
    optionalDependencies:
      video.js: 8.23.4
  video.js@8.23.4: {}
  video.js@10.9.0: {}
`
  })
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [
    path.join(__dirname, '..', 'bin', 'videojs10-check.js'), '--root', dir, '--format', 'json'
  ], { encoding: 'utf8' })
  assert.strictEqual(result.status, 1, result.stderr)
  const { treeSource, findings } = JSON.parse(result.stdout)
  assert.strictEqual(treeSource, 'pnpm-lock.yaml')
  assert.deepStrictEqual(findings.map(f => [f.code, f.package, f.resolved, f.range]), [
    ['PLUGIN_GETS_V10_SHIM', '@demo/plugin', '10.9.0', null],
    ['PLUGIN_BLOCKS_V10', 'other-plugin', '8.23.4', null]
  ])
})

test('pnpm skips older formats and shared workspace snapshots, and respects installed packages', (t) => {
  const lock = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      video.js:
        specifier: ^10
        version: 10.9.0
snapshots:
  video.js@10.9.0: {}
`
  for (const [text, expected] of [
    [lock, 'pnpm-lock.yaml'],
    [lock.replace('9.0', '6.0'), null],
    [lock.replace('snapshots:', '  packages/demo: {}\nsnapshots:'), null]
  ]) {
    const dir = project({ 'pnpm-lock.yaml': text })
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    assert.strictEqual(checkDeps(dir).source, expected)
  }
  const dir = project({
    'pnpm-lock.yaml': lock,
    'node_modules/video.js/package.json': pkg('video.js', '8.23.4')
  })
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.strictEqual(checkDeps(dir).source, 'node_modules')
})

test('Yarn Classic is a fallback after node_modules and package-lock.json; Berry is ignored', (t) => {
  const yarn = { 'package.json': { dependencies: { 'video.js': '^10' } }, 'yarn.lock': '# yarn lockfile v1\nvideo.js@^10:\n  version "10.9.0"\n' }
  const npm = { 'package-lock.json': { packages: { 'node_modules/video.js': { version: '8.0.0' } } } }
  const installed = { 'node_modules/video.js/package.json': pkg('video.js', '8.1.0') }
  for (const [files, expected] of [
    [{ ...yarn, ...npm, ...installed }, 'node_modules'],
    [{ ...yarn, ...npm }, 'package-lock.json'],
    [yarn, 'yarn.lock'],
    [{ 'yarn.lock': '__metadata:\n  version: 8\n"video.js@npm:^10":\n  version: 10.9.0\n' }, null]
  ]) {
    const dir = project(files)
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    assert.strictEqual(checkDeps(dir).source, expected)
  }
})

test('resolveFrom follows Node lookup through nested node_modules', () => {
  const tree = treeFromLock({ packages: {
    'node_modules/video.js': { version: '10.9.0' },
    'node_modules/a': { version: '1.0.0' },
    'node_modules/a/node_modules/video.js': { version: '8.0.0' },
    'node_modules/a/node_modules/b': { version: '1.0.0' },
    'node_modules/c': { version: '1.0.0' }
  } })
  assert.strictEqual(resolveFrom(tree, 'node_modules/a/node_modules/b', 'video.js'), 'node_modules/a/node_modules/video.js')
  assert.strictEqual(resolveFrom(tree, 'node_modules/c', 'video.js'), 'node_modules/video.js')
  assert.strictEqual(resolveFrom(tree, 'node_modules/c', 'nothing'), null)
})

test('pnpm layout (.pnpm store with symlinks) is read', () => {
  const dir = project({
    'package.json': { dependencies: { 'videojs-record': '4.8.0' } },
    'node_modules/.pnpm/videojs-record@4.8.0/node_modules/videojs-record/package.json': pkg('videojs-record', '4.8.0', { dependencies: { 'video.js': '>=7.0.5' } }),
    'node_modules/.pnpm/videojs-record@4.8.0/node_modules/video.js/package.json': pkg('video.js', '10.9.0'),
    'node_modules/.pnpm/video.js@10.9.0/node_modules/video.js/package.json': pkg('video.js', '10.9.0')
  })
  fs.symlinkSync(path.join(dir, 'node_modules/.pnpm/videojs-record@4.8.0/node_modules/videojs-record'), path.join(dir, 'node_modules/videojs-record'))
  const f = checkDeps(dir).findings
  assert.ok(f.some((x) => x.code === 'PLUGIN_GETS_V10_SHIM' && x.package === 'videojs-record'), JSON.stringify(f))
})

test('source scan: the five legacy codes, markup and stylesheet', () => {
  const src = [
    "import videojs from 'video.js'",
    "import 'video.js/dist/video-js.css'",
    "const player = videojs('my-video', { controls: true })",
    "videojs.registerPlugin('x', function () {})",
    "videojs.registerComponent('MyButton', MyButton)",
    "const p = videojs.getPlayer('my-video')",
    'videojs.options.autoplay = true',
    '<video id="v" class="video-js vjs-default-skin" data-setup="{}"></video>',
    "videojs('skip') // videojs10-check-disable-line"
  ].join('\n')
  const f = scanText(src, 'a.js')
  assert.deepStrictEqual(f.map((x) => `${x.line}:${x.code}`), [
    '2:V8_STYLESHEET', '3:VJS8_LEGACY_INIT', '4:VJS8_LEGACY_PLUGIN', '5:VJS8_LEGACY_COMPONENT',
    '6:VJS8_LEGACY_GET_PLAYER', '7:VJS8_LEGACY_OPTIONS', '8:VJS8_LEGACY_INIT', '8:VJS8_LEGACY_INIT'
  ])
  assert.match(f[1].message, /videojs\.org\/docs\/reference\/api\/vjs8-legacy-init/)
})

test('source scan ignores files that never mention Video.js and v10 markup', () => {
  assert.deepStrictEqual(scanText('const x = foo("bar")\n.registerPlugin(1)', 'b.js'), [])
  const v10 = "import '@videojs/html/video/player'\n<video-player><video-skin><video src=\"a.mp4\"></video></video-skin></video-player>"
  assert.deepStrictEqual(scanText(v10, 'c.html'), [])
})

test('pluginAdvice: guide entries and default', () => {
  assert.strictEqual(pluginAdvice('videojs-ima').verdict, 'none')
  assert.strictEqual(pluginAdvice('videojs-contrib-dash').verdict, 'media')
  assert.strictEqual(pluginAdvice('@silvermine/videojs-airplay').verdict, 'builtin')
  assert.strictEqual(pluginAdvice('videojs-anything').verdict, 'rebuild')
})

const cli = (dir, format) => execFileSync(process.execPath, [
  path.join(__dirname, '..', 'bin', 'videojs10-check.js'), '--root', dir, '--format', format
], { encoding: 'utf8' })

for (const [lock, expected] of [
  ['package-lock.json', { overrides: { 'videojs-record': { 'video.js': '^8' }, 'videojs-wavesurfer': { 'video.js': '^8' } } }],
  ['yarn.lock', { resolutions: { 'video.js': '^8' } }]
]) {
  test(`CLI: one copyable override for two risky plugins with ${lock}`, (t) => {
    const dir = project({
      [lock]: '{}',
      'package.json': { dependencies: { 'video.js': '^8.23.4' } },
      'node_modules/video.js/package.json': pkg('video.js', '8.23.4'),
      'node_modules/videojs-record/package.json': pkg('videojs-record', '4.8.0', { dependencies: { 'video.js': '>=7' } }),
      'node_modules/videojs-wavesurfer/package.json': pkg('videojs-wavesurfer', '3.10.0', { dependencies: { 'video.js': '*' } })
    })
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    for (const format of ['text', 'markdown']) {
      const out = cli(dir, format)
      const blocks = out.match(/^\{[\s\S]*?^\}/gm) || []
      assert.strictEqual(blocks.length, 1)
      assert.deepStrictEqual(JSON.parse(blocks[0]), expected)
      assert.ok(out.lastIndexOf('PLUGIN_RANGE_ALLOWS_10') < out.indexOf(blocks[0]))
      if (format === 'markdown') assert.ok(out.includes('```json\n' + blocks[0] + '\n```'))
    }
    for (const format of ['json', 'github', 'sarif']) assert.doesNotMatch(cli(dir, format), /"video\.js": "\^8"/)
  })
}

test('CLI: pnpm override goes to pnpm-workspace.yaml (pnpm 11+ ignores package.json)', (t) => {
  const dir = project({
    'pnpm-lock.yaml': '{}',
    'package.json': { dependencies: { 'videojs-record': '^4.8.0' } },
    'node_modules/video.js/package.json': pkg('video.js', '8.23.4'),
    'node_modules/videojs-record/package.json': pkg('videojs-record', '4.8.0', { dependencies: { 'video.js': '>=7' } })
  })
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.match(cli(dir, 'text'), /root pnpm-workspace\.yaml:\n\noverrides:\n  video\.js: \^8\n$/)
  assert.match(cli(dir, 'markdown'), /```yaml\noverrides:\n  video\.js: \^8\n```\n$/)
})

test('CLI: no override for an app range warning without a plugin warning', (t) => {
  const dir = project({ 'package.json': { dependencies: { 'video.js': '*' } } })
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const format of ['text', 'markdown']) assert.doesNotMatch(cli(dir, format), /^\{/m)
})

test('CLI: exit codes and formats', () => {
  const dir = project({
    'package.json': { dependencies: { 'videojs-record': '4.8.0' } },
    'node_modules/video.js/package.json': pkg('video.js', '10.9.0'),
    'node_modules/videojs-record/package.json': pkg('videojs-record', '4.8.0', { dependencies: { 'video.js': '>=7.0.5' } }),
    'src/app.js': "import videojs from 'video.js'\nvideojs('v')\n"
  })
  const bin = path.join(__dirname, '..', 'bin', 'videojs10-check.js')
  let code = 0
  let out = ''
  try { out = execFileSync(process.execPath, [bin, '--root', dir, '--format', 'github'], { encoding: 'utf8' }) } catch (e) { code = e.status; out = e.stdout }
  assert.strictEqual(code, 1)
  assert.match(out, /::error file=package.json,line=3,title=videojs10-check PLUGIN_GETS_V10_SHIM::/)
  assert.match(out, /::error file=src\/app.js,line=2,title=videojs10-check VJS8_LEGACY_INIT::/)
  try { out = execFileSync(process.execPath, [bin, '--root', dir, '--format', 'markdown'], { encoding: 'utf8' }) } catch (e) { out = e.stdout }
  assert.match(out, /\| error \| `package.json:3` \| PLUGIN_GETS_V10_SHIM \|/)
  const clean = project({ 'package.json': { dependencies: { '@videojs/html': '^10.9.0' } } })
  assert.strictEqual(execFileSync(process.execPath, [bin, '--root', clean], { encoding: 'utf8' }).includes('0 errors'), true)
  const j = JSON.parse((() => { try { return execFileSync(process.execPath, [bin, '--root', dir, '--format', 'json'], { encoding: 'utf8' }) } catch (e) { return e.stdout } })())
  assert.strictEqual(j.findings.length, 2)
})

test('run() sorts errors first', () => {
  const dir = project({ 'package.json': { dependencies: { 'video.js': '*' } }, 'x.js': "import 'video.js'\nvideojs('a')\n" })
  const r = run(dir)
  assert.deepStrictEqual(r.findings.map((x) => x.level), ['error', 'warning'])
})

test('plugin methods on a player instance', () => {
  const src = [
    "import videojs from 'video.js'",
    'player.ima({ adTagUrl })',
    'this.player_.ads()',
    "videojs('v').eme()",
    'playerRef.current?.qualityLevels()',
    'player.qualityMenu()',
    'playerRef.current?.mobileUi()',
    'audio.qualityMenu()',
    'player.mobileUiSettings()',
    'audio.playlist()',
    'player.play()',
    'player.imageCapture()'
  ].join('\n')
  const f = scanText(src, 'a.js').filter((x) => x.code === 'V8_PLUGIN_CALL')
  assert.deepStrictEqual(f.map((x) => `${x.line}:${x.package}`), [
    '2:videojs-ima',
    '3:videojs-contrib-ads',
    '4:videojs-contrib-eme',
    '5:videojs-contrib-quality-levels',
    '6:videojs-contrib-quality-menu',
    '7:videojs-mobile-ui'
  ])
  assert.match(f[0].message, /no equivalent/)
})

test('CLI: SARIF output', () => {
  const dir = project({ 'package.json': {}, 'src/my app.js': "import videojs from 'video.js'\nvideojs('v')\nplayer.ima()\n" })
  let out
  try { out = execFileSync(process.execPath, [path.join(__dirname, '..', 'bin', 'videojs10-check.js'), '--root', dir, '--format', 'sarif'], { encoding: 'utf8' }) } catch (e) { out = e.stdout }
  const s = JSON.parse(out)
  assert.strictEqual(s.version, '2.1.0')
  assert.deepStrictEqual(s.runs[0].results.map((r) => `${r.ruleId}:${r.level}`), ['VJS8_LEGACY_INIT:error', 'V8_PLUGIN_CALL:warning'])
  assert.strictEqual(s.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, 'src/my%20app.js')
})

test('CLI: ignore exact package findings and compute exit status from the rest', (t) => {
  const dir = project({
    'package.json': { dependencies: { 'video.js': '^10' } },
    'node_modules/video.js/package.json': pkg('video.js', '10.0.0'),
    'node_modules/videojs-record/package.json': pkg('videojs-record', '1.0.0', { dependencies: { 'video.js': '*' } }),
    'node_modules/videojs-wavesurfer/package.json': pkg('videojs-wavesurfer', '1.0.0', { dependencies: { 'video.js': '*' } })
  })
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const invoke = (...flags) => spawnSync(process.execPath, [
    path.join(__dirname, '..', 'bin', 'videojs10-check.js'), '--root', dir, '--format', 'json', ...flags
  ], { encoding: 'utf8' })
  const partial = invoke('--ignore', 'videojs-record', '--ignore', 'videojs-wave')
  assert.strictEqual(partial.status, 1, partial.stderr)
  const findings = JSON.parse(partial.stdout).findings
  assert.ok(findings.some(f => f.package === 'videojs-wavesurfer'))
  assert.ok(findings.some(f => f.package === 'video.js'))
  assert.ok(findings.every(f => f.package !== 'videojs-record'))
  const complete = invoke('--ignore=videojs-record', '--ignore', 'videojs-wavesurfer')
  assert.strictEqual(complete.status, 0, complete.stderr)
  assert.ok(JSON.parse(complete.stdout).findings.some(f => f.package === 'video.js'))

  const missing = invoke('--ignore', '--strict')
  assert.strictEqual(missing.status, 2)
  assert.match(missing.stderr, /--ignore requires a package name/)
})
