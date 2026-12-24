# Enormous Brain Audio — Releases

Public distribution for Enormous Brain Audio instruments and effects (**Amp Playground**, **Organism**, and **Vocal Playground**).

- [Desktop plug-in installers and checksums](https://github.com/enormousbrain/audio-releases/releases) (existing releases remain untouched).
- [Enormous Brain website](https://enormousbrain.com/).
- `web/<product>/`: published, browser-deliverable files only. Development, native code, private research, and credentials stay in the private source repositories. Browser JavaScript is necessarily visible to its users.

## Web release layout

```text
web/
  index.html
  vocal-playground/    # first release
  amp-playground/      # Ladder Drive 0.1.3 browser runtime
  organism/            # future release
```

Each shipped product has a `release.json` provenance manifest. Vercel runs `node scripts/prepare-web.mjs` and serves `dist/`. The first Vocal Playground release rehydrates the exact already-public demo WAV from an immutable Git revision, checks its length and SHA-256, and fails the build on any mismatch. Subsequent publish jobs may include the WAV directly. No private repository access is needed during deployment.

For local verification: Node.js 22+; run `node scripts/prepare-web.mjs` then `python3 -m http.server 8768 --directory dist`.

Do not publish signing files, private DSP/native project files, environment files, unpublished recordings, or development trees. A reviewed browser release must contain only the approved runtime payload and attribution.

Amp Playground 0.1.3 is served at `/amp-playground/`. Its release manifest hashes the approved browser runtime, the already-public guitar demo and licensed third-party runtime files. Native sources, local installers, private media and signing materials are excluded.
