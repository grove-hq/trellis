# Design system

One design system styles the app, and code stays within its tokens.

## The architectural pattern

Define the design system in one place: a token file that holds the colors and radii the UI may use, on top of the framework's spacing and type scales, and a short list of named exceptions. Design owns both. Code styles the page only through the tokens, so a change to the look is a change to that file.

That gives two guarantees, held by different things:

- **Only the design system styles the app.** Nothing sets a color or a size on the page except through the token file. This is about what goes into the build.
- **The design system is followed.** Code uses the tokens: colors come from tokens, measurements stay on the scale, and an arbitrary value is refused.

An agent reaches for `bg-red-500` or a one-off pixel value because it makes the screen look right. Each diff is plausible, and the consistency erodes one diff at a time. The pattern fails in four ways:

- Styles arrive by a second route: another stylesheet, a `<style>` element, an inline style, or a build plugin that writes CSS.
- A class holds a raw color or an arbitrary value.
- An exception is added to get past lint, with no reason.
- The token file is edited quietly, so "follow the design system" follows whatever it now says.

## Enforcing it

The two guarantees are enforced separately, by different means.

### Only the design system styles the app

Close each route by which styling reaches the page, until the token file is the only one left. These rules are your own. They are about what goes into the build, not about how a class is written, so they are few and rarely change.

- **One stylesheet.** Lint fails on any stylesheet other than the token file, and on an import of one from code or from a package.
- **No styling in markup.** Lint fails on a `<style>` element, an inline style, a `<link>` to a stylesheet, and markup written as a string.
- **No default palette.** A framework's built-in colors are a second design system that is already installed. In Tailwind v4, switch them off with `--color-*: initial` in the theme, or `bg-red-500` still generates CSS. Fail lint on an import that brings them back.
- **No framework pages.** Replace the built-in pages that carry their own colors, such as a 404 page.
- **Build config in the frame.** A PostCSS, Next or Babel plugin can emit CSS without touching a stylesheet. Frame each config by every name its tool reads (`postcss.config.*`, not `postcss.config.mjs`), so a sibling file cannot take over.
- **Rules that cannot be switched off.** Put the lint config in the frame, at any depth (`eslint.config.*`). Set `linterOptions.noInlineConfig`, since an inline `/* eslint rule: "off" */` comment switches any rule off, and ban `eslint-disable` as text.

### The design system is followed

With one design system left, make its definition something only its owner can change, and check that code uses it.

- **Design owns the definition.** Put the token file in the frame, owned by design. A new token or a changed value is a signed change, so "follow the design system" cannot be met by editing the design system.
- **A maintained linter checks the code.** Use the linter built for your stack, not rules of your own. For Tailwind v4 and shadcn/ui that is [`@shadcn/lint`](https://github.com/shadcn-ui/lint): it fails on a raw color or an arbitrary value in a class, and on a class Tailwind cannot generate. It finds the tokens through `components.json`, so frame that file too, or it can be pointed at another theme.
- **Gaps go upstream.** When the linter misses a case, report it to the linter. A local patch is a rule you now maintain.
- **Exceptions are named and signed.** Keep them in one list in the frame, each with its class and the reason it is allowed. Fail lint on an entry with no reason and on one no code uses, so the list cannot grow quietly or go stale. The official shadcn components hold a few arbitrary values; they go on this list, and the components stay as generated.

The frame here is the token file, its exceptions, `components.json`, the lint config and the build config. Every component and page sits outside it.

## In the sample

The [sample app](https://github.com/grove-hq/trellis-sample) does this with Next.js, Tailwind v4 and shadcn/ui:

- [`src/styles/tokens.css`](https://github.com/grove-hq/trellis-sample/blob/main/src/styles/tokens.css) is the design system and the only stylesheet. It switches Tailwind's default palette off.
- [`src/styles/token-exceptions.json`](https://github.com/grove-hq/trellis-sample/blob/main/src/styles/token-exceptions.json) is the exceptions list. Each entry gives a reason.
- [`eslint.config.mjs`](https://github.com/grove-hq/trellis-sample/blob/main/eslint.config.mjs) holds the one-stylesheet rules, runs `@shadcn/lint`, and fails on an exception with no reason or no use.
- [`components.json`](https://github.com/grove-hq/trellis-sample/blob/main/components.json) tells the linter where the tokens are.
- [`src/app/not-found.tsx`](https://github.com/grove-hq/trellis-sample/blob/main/src/app/not-found.tsx) replaces Next's built-in 404 page.
- [`.github/CODEOWNERS`](https://github.com/grove-hq/trellis-sample/blob/main/.github/CODEOWNERS) has the design lead and an engineer co-own the token file and its exceptions. Either signature clears a change.

Two gaps in the linter are open upstream: an arbitrary width variant such as `max-[913px]:` ([shadcn-ui/lint#189](https://github.com/shadcn-ui/lint/issues/189), fix proposed in [#191](https://github.com/shadcn-ui/lint/pull/191)), and a raw color on a component's prop ([shadcn-ui/lint#190](https://github.com/shadcn-ui/lint/issues/190)).

## What this does not cover

Lint catches what is written the ordinary way. It cannot see a value assembled at runtime.

Only the design system styles the app:

- CSS a library generates from JavaScript, such as `next/font` or a CSS-in-JS package.
- HTML React does not render: a route handler that returns a page, or an `.html` file in `public/`.
- Styling set at runtime, such as `element.style` or an element made with `createElement`.
- Image and SVG files.
- A change to a dependency, which is not in the frame.

The design system is followed:

- A value on the scale that is not a token, such as `p-13` or `shadow-2xl`.
- A raw value passed through a CSS variable, or as a number to an icon prop such as `size={37}`.
- A class joined from parts or read from data.
- Whether the right token was chosen. That is review.
