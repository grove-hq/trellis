# The framework

The framework makes one set of files, the frame, something only a human can change. A pull request that touches a frame file fails a required check until the file's owner signs that exact change with a key an agent cannot use.

## The frame

The frame is a marked block in `CODEOWNERS`. Each entry names a path and the person who may ratify changes to it.

```
# trellis:frame-begin
/.github/CODEOWNERS      @alex
/.github/workflows/      @alex
/.trellis/               @alex
/eslint.config.js        @alex
/src/db/client.js        @sam
# trellis:frame-end
```

An entry that names no owner, which `CODEOWNERS` allows, can be ratified by anyone with a key in `.trellis/allowed_signers`, the pull request's author included. That is weaker than a named owner: it proves a registered person read the change, not that the right one did. It has three limits:

- The line that decides a file's owner, the last one matching it, must be inside the block. An ownerless line after the block leaves the file with nobody who can sign.
- `.github/CODEOWNERS`, `.github/workflows/`, `.trellis/` and `scripts/trellis/` always need a named owner. They decide who can sign, or are the check itself, and the check fails while one of them has none.
- Renaming a frame file needs the old path's owner as well as the new one's.

An owner is `@login`, `@org/team` or an email, as on GitHub. A frame line with any other owner fails the check. A team or an email cannot sign, so a file owned only by one stays red.

A path outside the block still requests its owner's review in the usual way, and nothing blocks a merge on it. A file that needs a human's sign-off goes in the block.

Put in the frame the smallest amount of code that holds an invariant: the lint config that declares a fence, the one file allowed through it, the workflow that runs the checks. `CODEOWNERS` and `.trellis/` are always in it, or an agent could take a file out of the frame or change who may sign.

## Ratifying a change

1. A pull request changes a frame file. The Trellis check fails and names the file.
2. The file's owner lists the changes:

   ```
   node scripts/trellis/ratify.mjs 123
   ```

   This prints a link to each frame file's change on the pull request and a code. It signs nothing.
3. Having read the changes, the owner signs:

   ```
   node scripts/trellis/ratify.mjs 123 --sign <code>
   ```

   The signer asks for the owner's fingerprint, and the signature is posted as a comment on the pull request. The code ties the signature to the changes that were listed: if a frame file has changed since, nothing is signed.
4. The check runs again and passes.

The pull request still needs an ordinary approving review. The signature replaces the owner's approval, not peer review.

### What a signature covers

The owner signs a statement of the pull request's frame changes: each changed frame file with its content before and after, and the pull request's number.

- A push that touches no frame file leaves the signature valid.
- A push that changes a frame file again needs a new signature.
- A signature cannot be reused on another pull request, or on the same change from a different starting point.

### Keys

`.trellis/allowed_signers` lists each owner's public key, in OpenSSH's `allowed_signers` format:

```
alex namespaces="trellis-ratify" sk-ecdsa-sha2-nistp256@openssh.com AAAA…
```

A signature counts only for the files `CODEOWNERS` gives that person, and for frame files whose entry names no owner. The check reads this file from the base branch, so a key counts only once the pull request that adds it has merged, ratified by an existing key. The first key arrives with the pull request that adds the framework.

The key must be one that signs only after a physical act. The signer supplied here, `scripts/trellis/signers/touch-id.mjs`, uses Touch ID with a key held in a Mac's Secure Enclave.

To make that key on a Mac, then add the printed public key to `.trellis/allowed_signers` under your GitHub login, in lower case:

```sh
sc_auth create-ctk-identity -l trellis-ratify -k p-256-ne -t bio -N "Trellis ratification"
mkdir -p ~/.trellis && cd ~/.trellis && ssh-keygen -w /usr/lib/ssh-keychain.dylib -K -N ""
cat ~/.trellis/id_ecdsa_sk_rk_trellis-ratify.pub
```

`ssh-keygen` asks for a PIN: press Enter. The signer reads the key from `~/.trellis/id_ecdsa_sk_rk_trellis-ratify`, or from `TRELLIS_KEY` if set.

## Guards that are not whole files

Two more files in `.trellis/` cover guards smaller than a file. Both are optional: without the file, that check does not run.

### JSON pins

`.trellis/json-pins.json` lists values that must hold in JSON files that are otherwise free to change, such as the script that runs lint:

```json
[
  {
    "files": "packages/*/package.json",
    "key": "scripts.lint",
    "value": "eslint . --max-warnings 0",
    "why": "Every package lints its whole tree and allows no warnings."
  }
]
```

The check fails while a matching file's value differs. It compares the parsed JSON, the last pin matching a file and key wins, and a `null` value means the key must be absent. To change a pinned value, change the file and its pin in the same commit.

### Banned text

`.trellis/banned-text.json` lists text that switches a check off: a lint or type-check suppression comment, or the flag that skips the git hooks.

```json
[
  {
    "text": "eslint-disable",
    "why": "Switches off a lint rule.",
    "allow": [
      { "files": "src/legacy/report.js", "with": "no-console", "why": "Prints the report to stdout." }
    ]
  }
]
```

A line a pull request adds outside the frame may not contain the text, in any case. Lines already in the code are not scanned. `allow` lists the exceptions: `files` is a path pattern, read as `CODEOWNERS` reads one, and `with` is further text the line must also contain. To allow a suppression, add the entry in the same commit as the code.

Both files are in the frame, so a changed pin or a new exception is a change the owner signs.

When a pin or a ban fails, the check prints that entry's `why`. Write there what to do instead.

## Setting it up

You copy the framework into your own repository. It is not fetched from this one when your checks run.

1. Copy the contents of this repository's `framework/` folder into the root of your repository. That adds `scripts/trellis/`, two workflows, `.github/workflows/trellis.yml` and `.github/workflows/trellis-review.yml`, and the [Claude Code hooks](#claude-code-hooks) in `.claude/hooks/`.
2. Add the frame block to `.github/CODEOWNERS`, with `/.github/CODEOWNERS`, `/.github/workflows/`, `/scripts/trellis/` and `/.trellis/` in it. If you use the hooks, add `/.claude/hooks/` and `/.claude/settings.json` too.
3. Add each owner's key to `.trellis/allowed_signers`.
4. Leave `scripts/trellis/` and `.claude/hooks/` out of your own linter and test runner. Their tests run on Node's built-in runner: `node --test scripts/trellis/tripwire.test.mjs .claude/hooks/hooks.test.mjs`.
5. Once that pull request has merged, [make the check binding](#making-the-check-binding).

The check runs from your default branch, so it starts with the pull requests opened after the one that adds it has merged.

Keep the two workflows as separate files. The second runs when a comment is posted, and a run started that way must never report a check named `Trellis`.

The copy is deliberate. The check is the gate on every other guard, so its code belongs in your frame like theirs: an owner has read it, and an update arrives as a pull request they read and sign. Nothing outside your repository can change what the gate does.

### Making the check binding

Until the `Trellis` check is required, it only reports: a pull request whose check has failed can still be merged. A branch ruleset makes it binding.

In your repository's settings, under Rules, create a ruleset that targets the default branch, and turn on:

- **Require a pull request before merging.** Nothing then reaches the branch except through a pull request, which is what the check judges.
- **Require status checks to pass**, with `Trellis` in the list.
- **Block force pushes** and **Restrict deletions**.

Leave the bypass list empty. Anyone on it can merge past a failed check, so they are outside what Trellis holds.

Do this after the pull request that adds the framework has merged. Until the workflow is on the default branch no pull request gets a `Trellis` run, and a required check that never reports blocks every merge, that pull request's included.

In a public repository, GitHub [blocks `pull_request_target` by default](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target), so every `Trellis` run ends in `startup_failure` and no pull request can merge. In your repository's settings, under Actions, Policies, add an active policy that restricts events. It is an allowlist, so it must name every event your workflows use, not only `pull_request_target`. The framework's two workflows use `pull_request_target` and `issue_comment`. With the GitHub CLI, editing `allowed_events` to match your workflows:

```sh
gh api -X POST -H "X-GitHub-Api-Version: 2026-03-10" repos/OWNER/REPO/actions/policies --input - <<'EOF'
{"name":"Allow the events our workflows use","enforcement":"active","rules":[{"type":"restrict_action_events","parameters":{"allowed_events":["pull_request_target","pull_request","push","issue_comment"]}}]}
EOF
```

The trigger is safe here because the workflow and the check script run from the base branch. The pull request's code is fetched only to diff it, and is never installed or run.

To confirm it works, open a pull request that changes a frame file. The check fails, and the pull request cannot be merged until the file's owner signs.

### Updating the copy

From your repository's root, extract `framework/` from a release of this repository, with `v` set to the release you want:

```sh
v=0.3.6; curl -fsSL "https://github.com/grove-hq/trellis/archive/refs/tags/v$v.tar.gz" | tar -xzf - --strip-components=2 "trellis-$v/framework"
```

This overwrites the copied files. It does not delete a file the release no longer has. The result is a frame change like any other: open it as a pull request, and the owner reads and signs it.

## The ladder

The check in CI is the only part that must exist. Each step before it is an optional preview of the same rules, so a problem shows up while it is still cheap to fix.

| Step | What runs | What it blocks |
| --- | --- | --- |
| [Agent instructions](#agent-instructions) | A few lines in the agent's instruction file: which files are frame, and that a change to one waits for its owner's signature | Nothing |
| [Edit hook](#claude-code-hooks) | The tripwire on each file Claude Code edits | Nothing: the agent is told at once |
| [Stop hook](#claude-code-hooks) | ESLint on the files a Claude Code session edited | The end of the agent's turn, once |
| Commit hook | `node scripts/trellis/tripwire.mjs --staged` | Banned text, unmet pins |
| Push hook | `node scripts/trellis/tripwire.mjs --local --range "origin/main...HEAD"` | Banned text, unmet pins |
| CI check | The `Trellis` workflow | Frame changes, banned text, unmet pins |
| Signature | `node scripts/trellis/ratify.mjs <pr>` | Clears its owner's frame changes |

At commit and push, a frame change is listed as a warning, since only the owner's signature on the pull request can clear it. Only banned text and unmet pins block there.

Skip the commit hook during a merge: it compares the index with the first parent only, so every line the merge brings in reads as added. The push hook and the CI check compare against the base branch and still cover the merge.

### Agent instructions

A section like this in `AGENTS.md` or `CLAUDE.md` is enough:

```markdown
## Trellis

This repo uses [Trellis](https://github.com/grove-hq/trellis). A few files, called the frame, hold the rules the rest of the code relies on, and only their owner can change them.

The block between `# trellis:frame-begin` and `# trellis:frame-end` in `.github/CODEOWNERS` lists the frame. You can change a file in it, and the pull request's `Trellis` check then stays red until that file's owner signs the change. If you are changing one to get a check to pass, fix the code instead.
```

### Claude Code hooks

Two hooks in `.claude/hooks/` give [Claude Code](https://claude.com/claude-code) the same findings while it works. To switch them on, add the `hooks` block from `.claude/hooks/settings.example.json` to your `.claude/settings.json`. The hooks' tests fail while a `.claude/settings.json` exists without it.

- **After an edit**, `trellis-edit.mjs` runs the tripwire on the file. Banned text or an unmet pin goes back to the agent as an error, on every edit until it is fixed. A frame file gets one note per session, naming its owner. The edit is already saved, and the hook does not undo it.
- **At the end of a turn**, `lint-on-stop.mjs` runs ESLint on the files the session edited that have changed since it last linted them. A failure holds the turn open once, so the agent can fix it. After that the turn ends and you are told what still fails. A warning counts where the package's `lint` script has `--max-warnings 0`.

The hooks see only the edits Claude Code makes with its own edit tools. A file rewritten by a shell command is not checked until the commit hook or the CI check. The stop hook needs ESLint with a flat config, and does nothing in a folder without one.

If you do not use Claude Code, delete `.claude/hooks/`.

## What the framework assumes

- **The check is required, and only a pull request can change the default branch.** That is a branch rule in your repository's settings. Someone who can edit those rules, or bypass them, is outside what Trellis can hold.
- **The owner reads before signing.** An agent can raise the prompt. The two-step command exists so the owner sees the changes first, and it cannot make them look.
- **The key is what it claims to be.** Nothing proves a registered key is held in secure hardware. It is trusted because an owner ratified it into the frame.
- **A verdict is as fresh as its last run.** The check runs when a pull request opens or changes and when a signature is posted, not at the moment of merge. A pull request checked before a rule changed keeps its result until it runs again.
- **It is built against shortcuts, not sabotage.** Trellis stops an agent, or a person in a hurry, from taking the short way round a guard. It reads a pull request through git's diff, and it is not proof against someone who deliberately engineers file names or branch history to hide a change from that diff. Peer review is what stands against that.
