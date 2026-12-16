# Contributing

The quickest contribution is a short reproducible test. Include a fictional scenario, an observable expectation, the shortest mismatching reply and whether it reproduces in a fresh conversation. Use the issue template. Avoid identifiable conversations.

For code changes, run the checks below. Include a regression fixture for changes that affect sending or judging. Keep artwork and brand usage within [the brand terms](BRAND.md).

## Build and test

Use Node.js 22+, npm and Python 3. The bundled extension can be loaded directly without building.

```sh
npm ci
npm run check
npm test
npm run package
```

[Architecture](ARCHITECTURE.md) · [Evaluation model](EVALUATION_MODEL.md) · [Release notes](RELEASE_NOTES.md) · [Security](SECURITY.md)
