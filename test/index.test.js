'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { isCandidate, declared, apiFromText, verdict, summarize } = require('../index/build')
const { changes } = require('../index/events')

test('candidates: official v10 packages out, v8 plugins from the guide in', () => {
  assert.strictEqual(isCandidate('video.js'), false)
  assert.strictEqual(isCandidate('@videojs/react'), false)
  assert.strictEqual(isCandidate('@videojs/http-streaming'), true)
  assert.strictEqual(isCandidate('videojs-record'), true)
})

test('declared: dependency wins over peer, optional peers are told apart', () => {
  assert.deepStrictEqual(declared({ dependencies: { 'video.js': '^8' }, peerDependencies: { 'video.js': '*' } }), { kind: 'dependency', range: '^8' })
  assert.deepStrictEqual(declared({ peerDependencies: { 'video.js': '>=7' }, peerDependenciesMeta: { 'video.js': { optional: true } } }), { kind: 'optional peer', range: '>=7' })
  assert.deepStrictEqual(declared({}), { kind: null, range: null })
})

test('apiFromText: v8 calls (also minified), v10 imports and bundled copies', () => {
  assert.strictEqual(apiFromText('import videojs from "video.js"; videojs.registerPlugin("x", f)').v8, true)
  assert.strictEqual(apiFromText('var a=require("video.js");(0,a.registerPlugin)("x",f)').v8, true)
  assert.strictEqual(apiFromText('customElements.registerPlugin("x")').v8, false)
  assert.strictEqual(apiFromText('import { createPlayer } from "@videojs/react"').v10, true)
  assert.strictEqual(apiFromText('import { createPlayer } from "@videojs/html/video/player"').v10, true)
  assert.strictEqual(apiFromText('import vhs from "@videojs/http-streaming"').v10, false)
  assert.strictEqual(apiFromText('throw new TypeError("The element or ID supplied is not valid. (videojs)")').bundled, true)
})

test('verdict', () => {
  const v8 = { v8: true, v10: false }
  const none = { v8: false, v10: false }
  const d = (kind, range) => ({ kind, range })
  assert.strictEqual(verdict(d('dependency', '>=7.0.5'), v8, '10.9.0'), 'gets-v10')
  assert.strictEqual(verdict(d('peer', '>=7'), none, '10.9.0'), 'unclear')
  assert.strictEqual(verdict(d('peer', '^8'), null, '10.9.0'), 'blocks-v10')
  assert.strictEqual(verdict(d('dependency', 'github:hola/video.js'), v8, '10.9.0'), 'unclear')
  assert.strictEqual(verdict(d(null, null), v8, '10.9.0'), 'undeclared')
  assert.strictEqual(verdict(d(null, null), { ...v8, bundled: true }, '10.9.0'), 'bundled')
  assert.strictEqual(verdict(d(null, null), none, '10.9.0'), null)
  assert.strictEqual(verdict(d('peer', '^8'), { v8: true, v10: true }, '10.9.0'), 'v10')
})

test('events: only verdict changes and new v10 packages', () => {
  const p = (name, verdict, version = '1.0.0') => ({ name, verdict, version })
  const old = { packages: [p('a', 'blocks-v10'), p('b', 'gets-v10')] }
  const now = { generated: 'T', packages: [p('a', 'v10', '2.0.0'), p('b', 'gets-v10', '1.0.1'), p('c', 'blocks-v10'), p('d', 'v10')] }
  assert.deepStrictEqual(changes(old, now).map((x) => `${x.name}:${x.from}>${x.to}`), ['a:blocks-v10>v10', 'd:null>v10'])
  assert.deepStrictEqual(changes(null, now), [])
})

test('data/index.json has the expected shape and no e-mails', () => {
  const idx = require('../data/index.json')
  const known = new Set(['gets-v10', 'blocks-v10', 'undeclared', 'bundled', 'v10', 'unclear'])
  assert.ok(idx.packages.length > 400, String(idx.packages.length))
  for (const r of idx.packages) {
    assert.ok(known.has(r.verdict), r.name)
    assert.ok(Number.isInteger(r.weekly), r.name)
  }
  assert.deepStrictEqual(idx.summary, summarize(idx.packages))
  assert.doesNotMatch(JSON.stringify(idx), /[\w.]+@[\w-]+\.(com|net|org|io)\b/)
})
