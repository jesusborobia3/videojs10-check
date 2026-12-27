# videojs10-check

`npm install video.js` now gives you Video.js 10, and the `video.js` package in 10.x has no player: it only holds shims that throw `VJS8_LEGACY_*` errors. Video.js 10 also has no plugin system, no ads and no playlist. The [official migration guide](https://videojs.org/docs/framework/html/guides/migrate-from-video-js-8) says to "audit each plugin and plan its replacement". This tool does the audit.

It reads your installed tree (`node_modules` from npm, Yarn or pnpm) and your source. Without an install it checks `package-lock.json` first, then Yarn Classic's `yarn.lock` (v1), then `pnpm-lock.yaml` (lockfile version 9). It reports:

| Code | Level | What it means |
|---|---|---|
| `PLUGIN_GETS_V10_SHIM` | error | A plugin resolves `video.js` to 10.x and will throw at startup. Example: `videojs-record` declares `"video.js": ">=7.0.5"`, so a fresh install today pulls 10.9.0. |
| `PLUGIN_SECOND_COPY` | error | Your app has v10, but a plugin brought its own v8 copy and registers on a player you never create. |
| `PEER_EXCLUDES_V10` | error | Your app has v10 and the plugin's peer range excludes it. |
| `PLUGIN_RANGE_ALLOWS_10` | warning | You are on v8, but a plugin's dependency range accepts v10: the next clean install can break it. Pin with `overrides`. |
| `PLUGIN_BLOCKS_V10` | warning / notice | The plugin only works with v8. Warning when the guide says v10 has no equivalent (ads, IMA, playlist). |
| `RANGE_ALLOWS_10` | warning | Your own `video.js` range (`*`, `latest`, `>=7`…) accepts v10. |
| `VJS8_LEGACY_INIT`, `_PLUGIN`, `_COMPONENT`, `_GET_PLAYER`, `_OPTIONS` | error | A Video.js 8 call in your code that throws this exact code on v10, with the link to its docs page. Also `data-setup` and `class="video-js"` markup. |
| `V8_STYLESHEET` | warning | `video.js/dist/video-js.css`, which is an empty file in v10. |
| `V8_PLUGIN_CALL` | warning | A method that a v8 plugin adds to the player: `player.ima()`, `player.ads()`, `player.qualityLevels()`… |

Each plugin finding says what replaces it, **only from the official guide** (`data/plugins.json` quotes the line): a media component (`@videojs/hlsjs-video`, `@videojs/dash-video`, `@videojs/youtube-video`…), something built into the skins (AirPlay, Cast, hotkeys), nothing (ads, IMA, playlist) or "rebuild it as a component". Video.js 8 gets security fixes until 2028-10-01, so staying on v8 is a valid answer.

## Use

```sh
npx github:jesusborobia3/videojs10-check            # in your project, after npm install
npx github:jesusborobia3/videojs10-check --migrating   # list every plugin that blocks v10
npx github:jesusborobia3/videojs10-check src --format markdown
```

When a plugin's range can pull v10, the text and Markdown output end with the override to paste (npm, pnpm or yarn).

Exit code 1 when there are errors (`--strict`: warnings too). Formats: `text`, `json`, `github`, `markdown`, `sarif` (for GitHub code scanning). Silence a line with `// videojs10-check-disable-line` or `// videojs10-check-disable-next-line`.

### GitHub Action

```yaml
- uses: actions/checkout@v4
- run: npm ci
- uses: jesusborobia3/videojs10-check@v0
  with:
    migrating: true
```

Use `--ignore <package>` for a plugin you have already accounted for during
migration. Repeat the flag for multiple packages. Only findings whose package
name matches exactly are omitted from the report and exit status; findings
without a package still apply.

## Staying on Video.js 8

If you rely on ads or playlists, see the [known gaps in Video.js 10](https://videojs.org/docs/framework/html/guides/migrate-from-video-js-8#known-gaps). The [Video.js support policy](https://github.com/videojs/video.js/security#supported-versions) lists security fixes for v8 until October 1, 2028.

- Set `"video.js": "^8"` in your app's `package.json` to [stay on v8](https://videojs.org/docs/framework/html/guides/migrate-from-video-js-8#before-you-migrate). For plugins with a dependency range that accepts v10, use the overrides snippet printed by the CLI in text or Markdown format (Yarn uses `resolutions`). Reinstall, commit the updated lockfile, and verify the app and its plugins resolve v8.
- In the GitHub Action example above, omit `migrating: true` (the default is `false`). The Action still scans your source and can report direct plugins that block a v10 migration. It still fails on errors, and also on warnings if you enable `strict`.
- While you intentionally stay on v8, treat `PLUGIN_BLOCKS_V10`, `V8_STYLESHEET`, and `V8_PLUGIN_CALL` as migration notes when the dependency tree resolves v8. Investigate `RANGE_ALLOWS_10` and `PLUGIN_RANGE_ALLOWS_10`: a plugin's declared range may still trigger a warning after an override, so check the lockfile and resolved version before dismissing it. Legacy source calls can still report errors; omitting `migrating` doesn't disable those checks.

## Plugin index

**[Browse it on the web](https://jesusborobia3.github.io/videojs10-check/)**: filter by verdict, link to any package (`#videojs-record`) or follow the [RSS of changes](https://jesusborobia3.github.io/videojs10-check/feed.xml). The CLI links each plugin to its row. The data, [`data/index.json`](data/index.json), is rebuilt every Tuesday from npm: every package we find that plugs into Video.js, with its range, weekly downloads and verdict. First run (2026-12-15, `video.js` 10.9.0), 786 packages:

| Verdict | Packages | Weekly downloads | Meaning |
|---|---|---|---|
| `gets-v10` | 36 | 227,410 | Its range accepts v10, but its code calls the v8 API. 18 have `video.js` as a direct dependency, so a fresh install brings the empty package by itself. |
| `blocks-v10` | 516 | 3,226,062 | Its range stops at v8 or earlier: ERESOLVE (peer) or a second copy of v8 (dependency) in a v10 project. |
| `undeclared` | 129 | 33,092 | Uses the v8 API and declares no range, so npm never warns. |
| `bundled` | 75 | 232,970 | Ships its own copy of `video.js`; npm cannot break it. |
| `v10` | 20 | 3,863 | Imports the new `@videojs/*` packages. |
| `unclear` | 10 | 3,762 | Invalid or git range, or no v8 call found in the published files. |

The verdict comes from a static read of the published tarball. Nothing is executed. Found a wrong row? Open an issue.

The same job compares the migration guide with the quotes in `data/plugins.json` and opens an issue when the guide changes.

## Limits

- Plugin methods are only reported on names that look like a player (`player`, `this.player_`, `playerRef.current`, `videojs('id')`), and only for 17 known methods.
- Yarn Classic lockfiles record dependency ranges, not peer dependencies or install paths. The checker matches each plugin's `video.js` range to its locked version. For peer checks or Yarn Berry, install dependencies first.
- For pnpm, the checker reads the root importer and each snapshot's resolved `video.js` version. It does not infer the plugin's declared range from a pinned version. Install dependencies for shared lockfiles with multiple importers.
- No network, no dependencies, Node 18+.

## License

MIT
