# Design system

Every application wants a consistent look and feel, and most have design standards behind it, such as a color scheme, spacing and accessibility. You can ask a coding agent to follow those standards, and human and automated code reviews can look for where it did not, but you are rolling the dice and hoping that the agent gets it right or that a reviewer catches it when it does not.

Trellis enforces the standards deterministically. The look and feel is specified in a few files, checks guarantee that the code matches them, and Trellis makes sure those checks are the ones that run, so a coding agent cannot work around them.

The [sample app](https://github.com/grove-hq/trellis-sample) shows an implementation, built with Next.js, Tailwind v4 and shadcn/ui. This page explains how it works, in three parts. The same three steps work for other design systems:

1. Define the app's look and feel in a few files
2. Enforce it, by checking that code follows those files
3. Ensure the checks cannot be worked around

After that, it is a good idea to have agents try to get code past the checks that does not follow your design system, and to close whatever they find (red teaming).

## Defining your app's look and feel

### Background: how Tailwind and shadcn/ui work

**Tailwind styles with classes in the markup.** It provides classes, and each class sets one thing on the element it is on:

```tsx
<p className="bg-primary text-primary-foreground rounded-md p-4">Saved</p>
```

**These classes come from the theme, which the application provides.** The theme is the set of values Tailwind builds its classes from. An app declares it in its stylesheet. In the sample that stylesheet is [`src/styles/tokens.css`](https://github.com/grove-hq/trellis-sample/blob/main/src/styles/tokens.css), and this page calls it the token file. That is our name for it, not Tailwind's: a shadcn/ui project usually calls the same file `globals.css`. It has two parts:

```css
/* The tokens: each value, by name. */
:root {
  --radius: 0.625rem;
  --primary: oklch(0.79 0.16 75);
  --primary-foreground: oklch(0.22 0.03 60);
}

/* The theme: which classes exist, and the token each one reads. */
@theme inline {
  --color-*: initial; /* switches off Tailwind's own colors */
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --radius-md: calc(var(--radius) - 2px);
}
```

In the example above, `bg-primary` exists because the theme has `--color-primary`, `text-primary-foreground` because it has `--color-primary-foreground`, and `rounded-md` because it has `--radius-md`. `p-4` comes from Tailwind's spacing scale, which the sample keeps.

**shadcn/ui supplies the components.** It is not a dependency. Adding a component copies its source into your repo, and from then on the file is yours. The sample's are in [`src/components/ui`](https://github.com/grove-hq/trellis-sample/tree/main/src/components/ui), such as the button, card and dialog. Each one is styled with Tailwind classes that name tokens, never fixed colors. The default button is `bg-primary text-primary-foreground`, so it takes whatever `--primary` is in the token file. App code then writes:

```tsx
<Button>Save</Button>
```

Use a shadcn/ui component where one exists, and Tailwind classes directly for what sits around the components: layout, spacing and text. Both end up as Tailwind classes, so both are checked the same way.

| Piece | What it does |
| --- | --- |
| Tailwind | Turns classes in the markup into CSS, from the theme |
| Token file | Says what the theme's colors and radii are |
| shadcn/ui | Supplies the components, already written against those tokens |

Change one value in the token file and every button, dialog and input changes with it. That is why a token file can define the look, and why enforcing it comes down to two things: every class resolves to a token, and nothing else produces CSS.

In the sample app, three things define the look and feel, and everything else must follow them:

- **The token file, [`src/styles/tokens.css`](https://github.com/grove-hq/trellis-sample/blob/main/src/styles/tokens.css).** This is the theme: the app's colors and radii, on Tailwind's spacing and type scales, with Tailwind's default palette switched off. A class such as `bg-primary` exists because this file defines it.
- **The exceptions list, [`src/styles/token-exceptions.json`](https://github.com/grove-hq/trellis-sample/blob/main/src/styles/token-exceptions.json).** This names the few values that no token gives, each with the reason it is allowed.
- **The components, [`src/components/ui`](https://github.com/grove-hq/trellis-sample/tree/main/src/components/ui).** These fix how the tokens are put together, such as a button's height, padding and states. App code uses them and does not style its own.

These are all that design has to sign. All three are in the frame, in [`.github/CODEOWNERS`](https://github.com/grove-hq/trellis-sample/blob/main/.github/CODEOWNERS), so a change to any of them needs a signature, and so does a new component. In the sample, the design lead and an engineer co-own them, and either signature clears a change.

## The look and feel is followed

With the look and feel defined, lint checks that code uses its tokens. The rules are in [`eslint.config.mjs`](https://github.com/grove-hq/trellis-sample/blob/main/eslint.config.mjs).

- **No default palette.** Tailwind v4's palette is switched off with `--color-*: initial` in the token file. This is what makes "colors come from tokens" true: with the palette on, `bg-red-500` still generates CSS. Lint also fails on an import of Tailwind's palette from code.
- **A maintained linter checks the classes.** For Tailwind v4 and shadcn/ui, use [`@shadcn/lint`](https://github.com/shadcn-ui/lint). It finds the token file through [`components.json`](https://github.com/grove-hq/trellis-sample/blob/main/components.json), and it fails on:
  - a raw color, such as `bg-red-500`
  - an arbitrary value, such as `p-[13px]`
  - a class Tailwind cannot generate, such as `rounded-huge`
  - a class it cannot read, such as `` `bg-${color}` ``
- **Exceptions are named.** The official shadcn/ui components hold a few arbitrary values. Each one is an entry in the exceptions list, with its class and the reason it is allowed. Lint fails on an entry with no reason, and on one that no code uses.
- **Components are used.** Lint fails on a raw `<button>`, `<input>`, `<textarea>`, `<select>` or `<dialog>` outside `src/components/ui`, so app code cannot style its own. A hidden input is allowed, since it has no look.

An entry from the sample:

```json
{
  "class": "ring-[3px]",
  "why": "The focus ring width of the official shadcn Button, Input and Textarea, kept as generated."
}
```

## Nothing else styles the app

The checks above see Tailwind classes. A style that arrives any other way skips them. So the last step is to make sure the only thing that produces CSS for the app is Tailwind, configured by the token file, with the shadcn/ui components on top. Each rule below closes one other route. These rules are your own, and in the sample they are also in [`eslint.config.mjs`](https://github.com/grove-hq/trellis-sample/blob/main/eslint.config.mjs). They are about what goes into the build, so they are few and rarely change.

- **One stylesheet.** This prevents a second stylesheet with colors and sizes of its own. Lint fails on any stylesheet other than the token file, on an import of one from code or from a package, and on a `<link>` to one.
- **No styling in markup.** This prevents styles that skip the classes. Lint fails on a `<style>` element, an inline style that sets a property, and markup written as a string, such as `dangerouslySetInnerHTML` or `srcDoc`.
- **Nothing else generating CSS.** A build plugin can emit CSS of its own, so the build config is in the frame. Frame each config by every name its tool reads (`postcss.config.*`, not `postcss.config.mjs`), so a sibling file cannot take over. The sample's [`postcss.config.mjs`](https://github.com/grove-hq/trellis-sample/blob/main/postcss.config.mjs) is framed this way. CSS that a library generates from JavaScript is not prevented yet; see below.
- **The framework's own pages.** A built-in page, such as Next's 404 page, shows colors that are not tokens. Replace each one with a page of your own, as the sample does in [`src/app/not-found.tsx`](https://github.com/grove-hq/trellis-sample/blob/main/src/app/not-found.tsx).
- **The checks cannot be switched off.** The lint config and `components.json` are in the frame too, so changing a rule, or pointing the linter at another theme, needs a signature. Inline lint-disable comments are turned off.

## What this does not cover

Lint catches what is written the ordinary way. It cannot see a value assembled at runtime.

The look and feel is followed:

- A value on the scale that is not a token, such as `p-13` or `shadow-2xl`.
- A raw value passed through a CSS variable, or as a number to an icon prop such as `size={37}`.
- A class joined from parts or read from data.
- Whether the right token was chosen. That is review.
- A hand-built version of a component that has no element of its own, such as a card made from a `div`.

Nothing else styles the app:

- CSS a library generates from JavaScript, such as `next/font` or a CSS-in-JS package.
- HTML React does not render: a route handler that returns a page, or an `.html` file in `public/`.
- Styling set at runtime, such as `element.style` or an element made with `createElement`.
- Image and SVG files.
- A change to a dependency, which is not in the frame.

Two gaps in the linter are reported upstream: an arbitrary width variant such as `max-[913px]:` ([shadcn-ui/lint#189](https://github.com/shadcn-ui/lint/issues/189), fix proposed in [#191](https://github.com/shadcn-ui/lint/pull/191)), and a raw color on a component's prop ([shadcn-ui/lint#190](https://github.com/shadcn-ui/lint/issues/190)).
