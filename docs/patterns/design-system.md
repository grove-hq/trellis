# Design system

One design system styles the app, and code stays within its tokens.

## What the design system is, and who maintains it

In a Tailwind and shadcn/ui app, the design system is two things:

- **The token file.** This is the theme: the app's colors and radii, on Tailwind's spacing and type scales, with Tailwind's default palette switched off.
- **The components built on it.** These are the shadcn/ui components, such as the button, card and dialog.

Design maintains the design system by signing changes to two files: the token file and a short list of named exceptions. The components are part of the design system but are not in the frame. The tokens are the signed definition. The components are built from them, and lint checks them like any other code.

An agent reaches for `bg-red-500` or a one-off pixel value because it makes the screen look right. Each diff is plausible, and the consistency erodes one diff at a time. The pattern fails in four ways:

- Styles arrive by a second route: another stylesheet, a `<style>` element, an inline style, or a build plugin that writes CSS.
- A class holds a raw color or an arbitrary value.
- An exception is added to get past lint, with no reason.
- The token file is edited quietly, so "follow the design system" follows whatever it now says.

These files go in the frame:

| File | Who signs | Why it needs a signature |
| --- | --- | --- |
| Token file | Design or engineering | It is the design system. A new token or a changed value changes the look of the whole app. |
| Exceptions list | Design or engineering | Each entry lets a value through that no token gives. |
| `components.json` | Engineering | The linter finds the token file through it. Pointed elsewhere, lint checks against another theme. |
| Lint config | Engineering | It holds every rule on this page. |
| Build config | Engineering | A PostCSS, Next or Babel plugin can write CSS of its own. |

## Only the design system styles the app

The only thing that produces CSS for the app is Tailwind, configured by the token file, with the shadcn/ui components on top. Nothing else writes CSS. Each rule below closes one other route. These rules are your own. They are about what goes into the build, so they are few and rarely change.

- **One stylesheet.** This prevents a second stylesheet with colors and sizes of its own. Lint fails on any stylesheet other than the token file, on an import of one from code or from a package, and on a `<link>` to one.
- **No styling in markup.** This prevents styles that skip the classes, and so skip every check on them. Lint fails on a `<style>` element, an inline style that sets a property, and markup written as a string, such as `dangerouslySetInnerHTML`.
- **Nothing else generating CSS.** The general rule is that no CSS is generated except by Tailwind from the token file. A build plugin that emits CSS is prevented by putting the build config in the frame. Frame each config by every name its tool reads (`postcss.config.*`, not `postcss.config.mjs`), so a sibling file cannot take over. CSS that a library generates from JavaScript is not prevented yet; see below.
- **And finally, the framework's own pages.** This prevents a built-in page, such as Next's 404 page, from showing colors that are not tokens. Replace each one with a page of your own.

## The design system is followed

Once the token file is the only source of styles, check that code uses its tokens.

- **No default palette.** Switch Tailwind v4's palette off with `--color-*: initial` in the theme. This is what makes "colors come from tokens" true: with the palette on, `bg-red-500` still generates CSS. Fail lint on an import of Tailwind's palette from code.
- **A maintained linter checks the classes.** For Tailwind v4 and shadcn/ui, use [`@shadcn/lint`](https://github.com/shadcn-ui/lint). It fails on:
  - a raw color, such as `bg-red-500`
  - an arbitrary value, such as `p-[13px]`
  - a class Tailwind cannot generate, such as `rounded-huge`
  - a class it cannot read, such as `` `bg-${color}` ``
- **Exceptions are named.** Keep them in one list, each with its class and the reason it is allowed. The official shadcn/ui components hold a few arbitrary values, and this list is where they go. An entry from the sample:

  ```json
  {
    "class": "ring-[3px]",
    "why": "The focus ring width of the official shadcn Button, Input and Textarea, kept as generated."
  }
  ```

  Lint fails on an entry with no reason, and on one that no code uses.

## In the sample

The [sample app](https://github.com/grove-hq/trellis-sample) does this with Next.js, Tailwind v4 and shadcn/ui:

| Problem | Prevention | In the sample |
| --- | --- | --- |
| A second stylesheet | Lint fails on any stylesheet but the token file, and on importing or linking one | [`eslint.config.mjs`](https://github.com/grove-hq/trellis-sample/blob/main/eslint.config.mjs) |
| Styling in markup | Lint fails on `<style>`, inline styles, `dangerouslySetInnerHTML` and `srcDoc` | [`eslint.config.mjs`](https://github.com/grove-hq/trellis-sample/blob/main/eslint.config.mjs) |
| A build plugin that writes CSS | The build config is in the frame, by every name | [`postcss.config.mjs`](https://github.com/grove-hq/trellis-sample/blob/main/postcss.config.mjs), framed in [`.github/CODEOWNERS`](https://github.com/grove-hq/trellis-sample/blob/main/.github/CODEOWNERS) |
| Next's built-in 404 page | The app ships its own | [`src/app/not-found.tsx`](https://github.com/grove-hq/trellis-sample/blob/main/src/app/not-found.tsx) |
| Tailwind's palette | Switched off in the theme | [`src/styles/tokens.css`](https://github.com/grove-hq/trellis-sample/blob/main/src/styles/tokens.css) |
| Raw colors, arbitrary values, unknown or unreadable classes | `@shadcn/lint`, which finds the tokens through `components.json` | [`eslint.config.mjs`](https://github.com/grove-hq/trellis-sample/blob/main/eslint.config.mjs), [`components.json`](https://github.com/grove-hq/trellis-sample/blob/main/components.json) |
| An exception with no reason, or no use | Lint fails on it | [`src/styles/token-exceptions.json`](https://github.com/grove-hq/trellis-sample/blob/main/src/styles/token-exceptions.json) |
| The definition changed quietly | The design lead and an engineer co-own the token file and its exceptions; either signature clears a change | [`.github/CODEOWNERS`](https://github.com/grove-hq/trellis-sample/blob/main/.github/CODEOWNERS) |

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

Two gaps in the linter are reported upstream: an arbitrary width variant such as `max-[913px]:` ([shadcn-ui/lint#189](https://github.com/shadcn-ui/lint/issues/189), fix proposed in [#191](https://github.com/shadcn-ui/lint/pull/191)), and a raw color on a component's prop ([shadcn-ui/lint#190](https://github.com/shadcn-ui/lint/issues/190)).
