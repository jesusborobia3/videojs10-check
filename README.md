# videojs10-check

`npm install video.js` now gives you Video.js 10, and the `video.js` package in 10.x has no player: it only holds shims that throw `VJS8_LEGACY_*` errors. Video.js 10 also has no plugin system, no ads and no playlist. The [official migration guide](https://videojs.org/docs/framework/html/guides/migrate-from-video-js-8) says to "audit each plugin and plan its replacement". This tool does the audit.

It reads your installed tree (`node_modules` from npm, yarn or pnpm, or `package-lock.json`) and your source, and reports:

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

Each plugin finding says what replaces it, **only from the official guide** (`data/plugins.json` quotes the line): a media component (`@videojs/hlsjs-video`, `@videojs/dash-video`, `@videojs/youtube-video`…), something built into the skins (AirPlay, Cast, hotkeys), nothing (ads, IMA, playlist) or "rebuild it as a component". Video.js 8 gets security fixes until 2028-10-01, so staying on v8 is a valid answer.

## Use

```sh
npx github:jesusborobia3/videojs10-check            # in your project, after npm install
npx github:jesusborobia3/videojs10-check --migrating   # list every plugin that blocks v10
npx github:jesusborobia3/videojs10-check src --format markdown
```

Exit code 1 when there are errors (`--strict`: warnings too). Formats: `text`, `json`, `github`, `markdown`. Silence a line with `// videojs10-check-disable-line` or `// videojs10-check-disable-next-line`.

### GitHub Action

```yaml
- uses: actions/checkout@v4
- run: npm ci
- uses: jesusborobia3/videojs10-check@v0
  with:
    migrating: true
```

## Limits

- Calls on a player instance (`player.ima()`, `player.qualityLevels()`) are not detected yet.
- It does not read `yarn.lock` or `pnpm-lock.yaml` without `node_modules`.
- No network, no dependencies, Node 18+.

## License

MIT
