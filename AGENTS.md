# Plugin development

- Run `npm ci --ignore-scripts` and `npm run check` at the repository root. Format with `npm run format`.
- Keep typed lint, boundary validation and both complexity limits (10) intact. Do not add lint suppressions.
- Each workspace must pass `check:plugin` and `test` from its own directory. Declare its runtime or peer dependencies there; publish no sibling source imports.
- Check the packed plugin outside the repository. Keep its package and manifest versions in sync. Installing into a live server requires explicit approval.
