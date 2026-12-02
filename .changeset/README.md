# Changesets

Roomly's product version lives on the `roomly-web` package (changelog: `apps/web/CHANGELOG.md`).
`scripts/sync-version.mjs` copies it to `VERSION`, the root `package.json` and `apps/api/pyproject.toml`,
so one changeset covers web and API changes alike.

- `make changeset` — describe a change (patch/minor/major) in your PR
- `make release` — consume changesets, bump versions, update the changelog
- `make tag` — tag `vX.Y.Z`
