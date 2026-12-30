# Contributing

Thanks for helping. Issues and pull requests are welcome, including ones written with a coding agent, as long as a person stands behind them.

## Issues

File bugs as issues, including a way to get a change past the check. Say what you ran, what you expected and what happened.

For a new utility or pattern, open an issue before writing it, so we can agree on the shape first. A new pattern also needs a working version in [trellis-sample](https://github.com/grove-hq/trellis-sample).

## Pull requests

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
```

All three must pass. The tests run on the TypeScript source, which needs Node 22.18 or later. CI also runs them on the oldest supported ESLint (9).

Keep a pull request to one change, add a test for what it fixes or adds, and say what changed and why in the description. If it changes behaviour a doc describes, update the doc in the same pull request.

## License

By contributing, you agree that your contribution is licensed under [Apache-2.0](LICENSE), the same as the rest of the project.
