#!/usr/bin/env node
// Trellis frame — changes here require human ratification and will fail the Trellis check.
//
// Tripwire: fails a change that (1) touches a frame file, (2) adds text that
// .trellis/banned-text.json bans, or (3) leaves a JSON pin in .trellis/json-pins.json
// unmet. Zero dependencies on purpose — CI runs this from a bare checkout,
// before any dependencies are installed.
//
// Four modes share one analyzer and one report. In the local modes a frame
// touch is listed but does not fail, since only the owner's signature on the
// PR can clear it:
//   tripwire.mjs --ci [<base-sha> <head-sha>]   diff base...head (args or BASE_SHA/HEAD_SHA env);
//                                               BASE_TIP_SHA is the base branch's tip, for the pins;
//                                               TRELLIS_SIGNATURES ratifies frame touches (see
//                                               ratifyFrameHits); --statement prints what an owner signs,
//                                               and --frame <ref> reads its frame from that commit
//   tripwire.mjs --local --range <git-range>    same analysis over a local range
//   tripwire.mjs --files <path...>              staged+unstaged additions of working-tree files
//   tripwire.mjs --staged                       additions staged in the index (pre-commit hook)

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const RATIFY_COMMAND = "node scripts/trellis/ratify.mjs <pr>";

export const MESSAGES = {
  frame: `Trellis control-plane file: guard definitions change only with human ratification. Why: an agent that can edit the guards can disable them. Sanctioned path: keep this change in its own PR — this file's code owner, or any registered signer if its CODEOWNERS line names no owner, clears this check by signing the change (${RATIFY_COMMAND}), for as long as the file's change stays as signed; changing it again needs a fresh signature (an allow entry in .trellis/banned-text.json does not clear a frame touch).`,
  unsignable: (reason) =>
    `Trellis frame file that nobody can sign: ${reason}. Why: a change to it needs a person's signature, and CODEOWNERS gives no one who may sign. Sanctioned path: give it a named owner on a line inside the frame block of .github/CODEOWNERS, in a PR of its own that CODEOWNERS' owner signs.`,
  weakening: (why) =>
    `This adds banned text (the file:line and the text are named at the start of this line). Why: ${sentence(why)} Sanctioned path: remove it and fix what it was covering for; if it is genuinely warranted, add an allow entry for it under that ban in .trellis/banned-text.json in the same commit, which that file's code owner signs.`,
  pin: (why) =>
    `A JSON pin no longer holds (the file and the value its key must have are named at the start of this line). Why: ${sentence(why)} Sanctioned path: restore the value; if the change is warranted, change its entry in .trellis/json-pins.json in the same commit, which that file's code owner signs.`,
};

// A rule's `why` is free text; it is closed with a full stop where it has none.
function sentence(text) {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

const FRAME_BEGIN = "# trellis:frame-begin";
const FRAME_END = "# trellis:frame-end";

// The frame is the CODEOWNERS patterns between the two markers. Anything but
// one begin followed by one end makes every owned path frame, so losing a
// marker cannot unframe a guard.
export function parseFrame(codeownersText) {
  return parseCodeowners(codeownersText)
    .filter((rule) => rule.frame)
    .map((rule) => rule.pattern);
}

// An owner is @login, @org/team or an email, as on GitHub; any other token makes the line invalid.
const OWNER = /^(?:@[a-z0-9][a-z0-9_-]*(?:\/[\w.-]+)?|[^@\s]+@[^@\s]+)$/i;

// CODEOWNERS rules in file order; GitHub applies the last one that matches.
// Owners are lower-cased without the `@`; a team or an email never equals a
// login, so its files can't be ratified here (fail closed). A `#` after
// whitespace starts an inline comment, as in GitHub's docs. `block` marks a
// rule inside well-formed frame markers; `frame`, a rule the frame takes.
export function parseCodeowners(text) {
  const lines = text.split("\n").map((line) => line.trim());
  const at = (marker) => lines.flatMap((line, i) => (line === marker ? [i] : []));
  const [begin, ...extraBegins] = at(FRAME_BEGIN);
  const [end, ...extraEnds] = at(FRAME_END);
  const wellFormed = begin < end && extraBegins.length === 0 && extraEnds.length === 0;
  return lines.flatMap((line, i) => {
    if (!line || line.startsWith("#")) return [];
    const [pattern, ...tokens] = line.replace(/\s+#.*$/, "").split(/\s+/);
    const block = wellFormed && i > begin && i < end;
    return [
      {
        pattern,
        owners: tokens.map((o) => o.replace(/^@/, "").toLowerCase()),
        valid: tokens.every((token) => OWNER.test(token)),
        block,
        frame: block || !wellFormed,
      },
    ];
  });
}

// The files that decide who can sign, or are the check itself: they always need a named owner.
const ROOTS = [".github/CODEOWNERS", ".github/workflows/", ".trellis/", "scripts/trellis/"];

function isRoot(file) {
  return ROOTS.some((root) => (root.endsWith("/") ? file.startsWith(root) : file === root));
}

function decidingRule(file, rules) {
  return rules.findLast((rule) => matchesManifest(file, [rule.pattern]));
}

// Who may ratify a frame file: { owners }, { anyone } for any registered
// signer, or { nobody } with the reason no one can.
export function whoSigns(file, rules) {
  const rule = decidingRule(file, rules);
  if (!rule) return { nobody: "no line in CODEOWNERS matches it" };
  const line = `\`${rule.pattern}\``;
  if (!rule.valid) return { nobody: `its CODEOWNERS line ${line} has an owner that is not @login, @org/team or an email` };
  if (rule.owners.length) return { owners: rule.owners };
  if (!rule.block) return { nobody: `the last CODEOWNERS line matching it, ${line}, names no owner and is not inside the frame block` };
  if (isRoot(file)) return { nobody: `it decides who can sign or is the check itself, so its CODEOWNERS line ${line} must name an owner` };
  return { anyone: true };
}

// Repo-relative path of the bans. No file, no bans.
export const BANNED_TEXT_PATH = ".trellis/banned-text.json";

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const filled = (value) => typeof value === "string" && value.trim() !== "";

// Parses the bans: a JSON array of { text, why, allow }. A line added outside
// the frame may not contain `text`, in any case, since some tools read their
// switch-off comments in any case. `allow` lists that ban's exceptions as
// { files, why, with }: `files` is a CODEOWNERS pattern, and `with`, when given, is
// further text the line must also contain, so one lint rule's directive can be
// allowed without allowing every other. An entry missing a field throws, so a
// typo cannot drop a ban.
export function parseBans(text) {
  const bans = text.trim() ? JSON.parse(text) : [];
  if (!Array.isArray(bans)) throw new Error(`${BANNED_TEXT_PATH}: expected an array of bans`);
  return bans.map((ban, i) => {
    const allow = ban?.allow ?? [];
    const whole =
      filled(ban?.text) &&
      filled(ban.why) &&
      Array.isArray(allow) &&
      allow.every((a) => filled(a?.files) && filled(a.why) && (a.with === undefined || filled(a.with)));
    if (!whole) {
      throw new Error(`${BANNED_TEXT_PATH}: ban ${i + 1} needs text and why, and each allow entry files and why`);
    }
    return {
      token: ban.text,
      why: ban.why,
      allow: allow.map((a) => ({ files: a.files, with: (a.with ?? "").split(/\s+/).filter(Boolean) })),
    };
  });
}

function isAllowed(filePath, lineText, ban) {
  return ban.allow.some(
    (a) => matchesManifest(filePath, [a.files]) && a.with.every((part) => lineText.includes(part)),
  );
}

// True when a repo-relative file path matches any of `patterns`, each read as
// GitHub reads a CODEOWNERS pattern.
export function matchesManifest(filePath, patterns) {
  return patterns.some((pattern) => codeownersRegExp(pattern)?.test(filePath));
}

const compiled = new Map();

function codeownersRegExp(pattern) {
  if (!compiled.has(pattern)) compiled.set(pattern, compileCodeowners(pattern));
  return compiled.get(pattern);
}

// gitignore's pattern rules, as CODEOWNERS uses them: null for a pattern that
// matches nothing. GitHub documents `!` and an escaped leading `#` as not
// working, and `[ ]` as no range, so brackets are literal.
function compileCodeowners(pattern) {
  if (pattern.startsWith("!") || pattern.startsWith("\\#")) return null;
  const dirOnly = pattern.endsWith("/");
  const body = dirOnly ? pattern.slice(0, -1) : pattern;
  // A slash at the start or in the middle anchors the pattern at the root.
  const anchored = body.includes("/");
  const segments = body.replace(/^\//, "").split("/");
  if (segments.join("") === "") return null;

  let re = anchored ? "^" : "^(?:.*/)?";
  for (const [i, segment] of segments.entries()) {
    const last = i === segments.length - 1;
    if (segment === "**") {
      re += last ? ".+" : "(?:.*/)?";
      continue;
    }
    const part = segmentRegExp(segment);
    if (part === null) return null;
    re += last ? part : `${part}/`;
  }
  // A match on a directory covers everything in it. GitHub's one exception:
  // `docs/*` matches the files in docs, not those nested deeper.
  const directChildren = anchored && segments.at(-1) === "*" && segments.at(-2) !== "**";
  if (dirOnly) re += "/.+";
  else if (!directChildren) re += "(?:/.+)?";
  return new RegExp(`${re}$`);
}

// One path segment: `*` and `?` stop at a slash, a backslash escapes the next
// character, and a trailing backslash makes the pattern invalid (null).
function segmentRegExp(segment) {
  let re = "";
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (ch === "\\") {
      i += 1;
      if (i === segment.length) return null;
      re += escapeRegExp(segment[i]);
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += escapeRegExp(ch);
  }
  return re;
}

// Parses `git diff --unified=0` output. Context lines (leading space) never
// appear with -U0 but are tolerated and skipped, so callers can feed wider
// diffs without false hits on unchanged code.
export function parseDiff(diffText) {
  const files = [];
  let cur = null;
  let inHunks = false;
  let newLine = 0;
  for (const line of diffText.split("\n")) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header) {
      cur = {
        oldPath: header[1],
        newPath: header[2],
        added: [],
        removed: [],
      };
      files.push(cur);
      inHunks = false;
      continue;
    }
    if (!cur) continue;
    if (!inHunks) {
      // Git ends these two headers with a tab when the path has a space.
      const path = line.replace(/\t$/, "").slice("--- a/".length);
      if (line.startsWith("--- ")) {
        cur.oldPath = line === "--- /dev/null" ? null : path;
        continue;
      }
      if (line.startsWith("+++ ")) {
        cur.newPath = line === "+++ /dev/null" ? null : path;
        continue;
      }
    }
    if (line.startsWith("@@")) {
      inHunks = true;
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      newLine = m ? Number(m[1]) : 0;
      continue;
    }
    if (!inHunks) continue;
    if (line.startsWith("+")) {
      cur.added.push({ line: newLine, text: line.slice(1) });
      newLine += 1;
    } else if (line.startsWith("-")) {
      cur.removed.push({ text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      newLine += 1;
    }
  }
  return files;
}

// `bans` (parsed by parseBans) is the banned text and each ban's exceptions.
// An allow entry never clears a frame touch.
export function analyzeDiff(diffText, manifestGlobs, bans = []) {
  const hits = [];
  for (const f of parseDiff(diffText)) {
    const displayPath = f.newPath ?? f.oldPath;
    if (!displayPath) continue;

    // Frame touch, on each path: a rename removes the old one, which its own
    // owner signs for, as `rawChanges` and the statement have it.
    const framePaths = [...new Set([f.oldPath, f.newPath])].filter((p) => p && matchesManifest(p, manifestGlobs));
    for (const file of framePaths) {
      hits.push({ file, line: null, kind: "frame", token: "frame path", message: MESSAGES.frame });
    }
    // A frame file quotes the bans in its own comments and tests, and every
    // edit to it needs its owner's signature, so its lines are not scanned.
    if (framePaths.includes(displayPath)) continue;

    // Banned text, on added lines only: existing code never blocks a PR.
    for (const { line, text } of f.added) {
      const lower = text.toLowerCase();
      for (const ban of bans) {
        if (!lower.includes(ban.token.toLowerCase()) || isAllowed(displayPath, text, ban)) continue;
        hits.push({ file: displayPath, line, kind: "ban", token: ban.token, message: MESSAGES.weakening(ban.why) });
      }
    }
  }
  return hits;
}

// Repo-relative path of the JSON pins. No file, no pin check.
export const JSON_PINS_PATH = ".trellis/json-pins.json";

// Parses the pins: a JSON array of { files, key, value, why }. `files` is a
// CODEOWNERS pattern, `key` a dot-separated path into each matching file's JSON, and
// `value` what that key must hold; null means the key must be absent. An entry
// missing a field throws, so a typo cannot drop a pin.
export function parseJsonPins(text) {
  const pins = text.trim() ? JSON.parse(text) : [];
  if (!Array.isArray(pins)) throw new Error(`${JSON_PINS_PATH}: expected an array of pins`);
  pins.forEach((pin, i) => {
    const named = ["files", "key", "why"].every((f) => typeof pin?.[f] === "string" && pin[f].trim());
    if (!named || !Object.hasOwn(pin, "value")) {
      throw new Error(`${JSON_PINS_PATH}: pin ${i + 1} needs files, key, value and why`);
    }
  });
  return pins;
}

// A hit for each pinned key whose value in one of `files` is not the pinned
// one. The last pin matching a file and key wins, as in CODEOWNERS, so an
// exception follows the rule it departs from. The value is read from the parsed
// JSON: what the tool sees, whatever the formatting. `read` returns a file's
// text, or null when it is gone.
export function jsonPinHits(pins, files, read) {
  const hits = [];
  for (const file of files) {
    const wanted = new Map();
    for (const pin of pins) {
      if (matchesManifest(file, [pin.files])) wanted.set(pin.key, pin);
    }
    if (wanted.size === 0) continue;
    const text = read(file);
    if (text == null) continue;
    let json;
    let parsed = true;
    try {
      json = JSON.parse(text);
    } catch {
      parsed = false;
    }
    for (const [key, { value, why }] of wanted) {
      const found = key.split(".").reduce((node, part) => node?.[part], json);
      const holds = value === null ? found === undefined : isDeepStrictEqual(found, value);
      if (!parsed || !holds) {
        hits.push({
          file,
          line: null,
          kind: "pin",
          token: `${key} must be ${value === null ? "absent" : JSON.stringify(value)}`,
          message: MESSAGES.pin(why),
        });
      }
    }
  }
  return hits;
}

// `unsigned` is the frame touches a local mode reports without failing.
export function buildReport(hits, ratified = [], unsigned = []) {
  const ratifiedLines = ratified.length
    ? [
        "",
        "Frame changes ratified by signature:",
        ...ratified.map(
          (r) => `- ${r.file} — signed by @${r.login}${r.anySigner ? ", as any registered signer: its CODEOWNERS line names no owner" : ""}`,
        ),
      ]
    : [];
  const unsignedLines = unsigned.length
    ? [
        "",
        `Frame changes — these commit and push, but the PR stays red until each file's owner signs it, or any registered signer for a file whose CODEOWNERS line names no owner (${RATIFY_COMMAND}):`,
        ...unsigned.map((h) => `- ${h.file}`),
      ]
    : [];
  if (hits.length === 0) {
    const clean = unsigned.length
      ? "Trellis tripwire: no ban or pin is broken."
      : ratified.length
        ? "Trellis tripwire: clean — every frame touch is ratified, and no ban or pin is broken."
        : "Trellis tripwire: clean — no frame touches, and no ban or pin is broken.";
    return [clean, ...unsignedLines, ...ratifiedLines].join("\n");
  }
  const lines = hits.map(
    (h) => `- ${h.file}${h.line == null ? "" : `:${h.line}`} — ${h.token} — ${h.message}`,
  );
  return [`Trellis tripwire: ${hits.length} hit(s).`, "", ...lines, ...unsignedLines, ...ratifiedLines].join("\n");
}

export const RATIFY_NAMESPACE = "trellis-ratify";

// What an owner signs: this PR's change to each frame file, by content (see
// rawChanges). `target` is `<owner>/<repo>#<pr>`, so a signature holds for one
// PR.
export function buildStatement(target, headChanges, frameFiles) {
  const lines = [...new Set(frameFiles)].sort().map((f) => `${headChanges.get(f)}\t${f}`);
  return [`${RATIFY_NAMESPACE} ${target}`, ...lines, ""].join("\n");
}

// The OpenSSH signatures in a PR comment, whatever surrounds or indents them.
export function extractSignatures(text) {
  const unindented = text.replace(/\r/g, "").replace(/^[ \t>]+/gm, "");
  return unindented.match(/-----BEGIN SSH SIGNATURE-----[\s\S]*?-----END SSH SIGNATURE-----/g) ?? [];
}

// OpenSSH's allowed_signers file, from this script's own checkout: in CI the
// trusted base branch, never the PR, so a PR cannot register a key and sign
// with it.
const ALLOWED_SIGNERS_URL = new URL("../../.trellis/allowed_signers", import.meta.url);

// Whether `signature` is `login`'s over `statement`, by a key in allowed_signers.
export function signedBy(login, statement, signature) {
  if (!/^[a-z0-9_-]+$/.test(login)) return false;
  const dir = mkdtempSync(join(tmpdir(), "trellis-signature-"));
  try {
    const file = join(dir, "signature");
    writeFileSync(file, `${signature}\n`);
    execFileSync(
      "ssh-keygen",
      ["-Y", "verify", "-f", fileURLToPath(ALLOWED_SIGNERS_URL), "-I", login, "-n", RATIFY_NAMESPACE, "-s", file],
      { input: statement, stdio: ["pipe", "ignore", "ignore"] },
    );
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The registered login whose key made `signature` over `statement`, or null.
// find-principals only names candidates; signedBy checks each one's login and
// verifies the signature, the namespace and that the key is registered to it.
export function registeredSigner(statement, signature) {
  const dir = mkdtempSync(join(tmpdir(), "trellis-signature-"));
  try {
    const file = join(dir, "signature");
    writeFileSync(file, `${signature}\n`);
    const found = execFileSync(
      "ssh-keygen",
      ["-Y", "find-principals", "-f", fileURLToPath(ALLOWED_SIGNERS_URL), "-s", file],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return found.split(/[\s,]+/).find((login) => signedBy(login, statement, signature)) ?? null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Clears a frame hit when someone `whoSigns` names is in `signers`, the
// registered logins who signed this PR's statement. A hit nobody can clear
// carries the reason. Other hits are untouched.
export function ratifyFrameHits(hits, headChanges, codeowners, signers = []) {
  const remaining = [];
  const ratified = [];
  for (const hit of hits) {
    if (hit.kind !== "frame") {
      remaining.push(hit);
      continue;
    }
    const who = whoSigns(hit.file, codeowners);
    // Without head's change to the file there is nothing a ratification covers.
    const change = headChanges.get(hit.file);
    const signer = change && (who.anyone ? signers[0] : who.owners?.find((owner) => signers.includes(owner)));
    if (signer) ratified.push({ file: hit.file, login: signer, anySigner: Boolean(who.anyone) });
    else if (who.nobody) remaining.push({ ...hit, unsignable: who.nobody, message: MESSAGES.unsignable(who.nobody) });
    else remaining.push(hit);
  }
  return { hits: remaining, ratified };
}

// GitHub workflow-command escaping. A property value (file/line/title) escapes
// the message-data set PLUS `:` and `,` (the property delimiters); message data
// escapes only `%`, CR, LF. See the Actions toolkit's command.ts.
function escapeData(s) {
  return String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
function escapeProperty(s) {
  return escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

// A frame annotation outlives the signature on an earlier run that is never
// re-run, so it is a notice whose text stays true once the owner has signed.
const FRAME_ANNOTATION =
  "Trellis frame file: merging a change to it needs its code owner's signature, or any registered signer's if its CODEOWNERS line names no owner.";

// Render each hit as a GitHub workflow command. Printed to a step's
// live stdout, Actions attaches it as an inline annotation on the file (and
// line, where we have one) in the PR's Files-changed diff and on the check —
// so the failure reason rides on the check natively, not only in the step log.
// Line-less hits (frame touches, file-level removals) annotate line 1: the
// whole file is the subject, and an annotation must name some line.
export function buildAnnotations(hits) {
  return hits.map((h) => {
    const props = [
      `file=${escapeProperty(h.file)}`,
      `line=${h.line ?? 1}`,
      `title=${escapeProperty(`Trellis: ${h.token}`)}`,
    ].join(",");
    if (h.kind === "frame" && !h.unsignable) return `::notice ${props}::${escapeData(FRAME_ANNOTATION)}`;
    return `::error ${props}::${escapeData(h.message)}`;
  });
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

// A rename is a removal and an addition, as in `rawChanges`, so the file is
// checked at its new path whatever git's rename detection is set to.
function repoDiff(args) {
  return git(["diff", "--unified=0", "--no-renames", ...args]);
}

// Each changed path's `oldMode newMode oldBlob newBlob status` for a range.
// Identity rather than diff text, so a symlink, a binary and a mode change all
// compare the same way.
function rawChanges(range) {
  const changes = new Map();
  for (const line of git(["diff", "--raw", "--no-renames", "--no-abbrev", range]).split("\n")) {
    const tab = line.indexOf("\t");
    if (line.startsWith(":") && tab !== -1) changes.set(line.slice(tab + 1), line.slice(1, tab));
  }
  return changes;
}

const CODEOWNERS_URL = new URL("../../.github/CODEOWNERS", import.meta.url);

// The rules in this checkout's CODEOWNERS, which in CI is the trusted base
// branch. `ref` reads another commit's instead: `ratify` runs in whatever
// branch is checked out and needs the frame the check will use. Throws, naming
// the lines, for a frame line with an owner GitHub does not accept, and for a
// root file there whose deciding line is in the frame block and names no owner.
function loadCodeowners(ref) {
  const text = ref ? git(["show", `${ref}:.github/CODEOWNERS`]) : readFileSync(CODEOWNERS_URL, "utf8");
  const rules = parseCodeowners(text);
  const invalid = rules.filter((rule) => rule.frame && !rule.valid).map((rule) => rule.pattern);
  if (invalid.length > 0) {
    throw new Error(`CODEOWNERS frame lines with an owner that is not @login, @org/team or an email: ${invalid.join(", ")}`);
  }
  const frame = parseFrame(text);
  const files = git(ref ? ["ls-tree", "-r", "--name-only", "-z", ref] : ["ls-files", "-z", "--full-name", "--", ":/"]);
  const unowned = new Set(
    files
      .split("\0")
      .filter((file) => file && isRoot(file) && matchesManifest(file, frame))
      .map((file) => decidingRule(file, rules))
      .filter((rule) => rule.block && rule.owners.length === 0)
      .map((rule) => rule.pattern),
  );
  if (unowned.size > 0) {
    throw new Error(`CODEOWNERS frame lines that give Trellis's own files no owner, which they always need: ${[...unowned].join(", ")}`);
  }
  return rules;
}

// What merging `head` into `base` would leave, as a tree: git's own merge,
// computed without a checkout and without running anything from either side.
// Pins are checked here and not on `head`, because a branch that forked before
// a pin existed does not carry it. Where the two sides' edits to a file
// conflict, the tree holds it with conflict markers, which no JSON parse
// survives. A conflicted PR cannot merge, and resolving it is a push that runs
// the check again.
function mergedTree(base, head) {
  const args = ["merge-tree", "--write-tree", "--no-messages", base, head];
  try {
    return git(args).split("\n")[0];
  } catch (e) {
    // Exit 1 is a conflict: the tree is still printed first.
    if (e.status === 1 && e.stdout) return e.stdout.split("\n")[0];
    throw e;
  }
}

// The state a change leaves behind: its tracked files and a reader for them.
// A tree or commit (`ref`), the index for --staged, otherwise the working tree
// plus `extra`, the untracked files --files was given. The pins are checked
// against it, and the pins and bans are read from it: a PR adds an exception
// with the code that needs it, and that edit to a frame file fails until its
// owner signs.
function headState({ ref, staged, extra = [] }) {
  const list = (args) => git(args).split("\0").filter(Boolean);
  if (ref) {
    return {
      files: list(["ls-tree", "-r", "--name-only", "-z", ref]),
      read: (file) => git(["show", `${ref}:${file}`]),
    };
  }
  const files = list(["ls-files", "-z", "--full-name", "--", ":/"]);
  if (staged) return { files, read: (file) => git(["show", `:${file}`]) };
  const top = git(["rev-parse", "--show-toplevel"]).trim();
  return {
    files: [...files, ...extra],
    read: (file) => {
      try {
        return readFileSync(join(top, file), "utf8");
      } catch (e) {
        if (e.code === "ENOENT") return null;
        throw e;
      }
    },
  };
}

function loadBans({ files, read }) {
  return parseBans(files.includes(BANNED_TEXT_PATH) ? (read(BANNED_TEXT_PATH) ?? "") : "");
}

function loadJsonPins({ files, read }) {
  return parseJsonPins(files.includes(JSON_PINS_PATH) ? (read(JSON_PINS_PATH) ?? "") : "");
}

// Untracked files have no diff against HEAD; synthesize an all-added one so
// the --files mode sees brand-new files too. Gitignored paths are skipped —
// they can't be committed, so they can't weaken anything.
function untrackedName(filePath) {
  return git(["ls-files", "--others", "--exclude-standard", "--full-name", "--", filePath]).trim();
}

function syntheticAddDiff(filePath, repoRel) {
  const lines = readFileSync(filePath, "utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return [
    `diff --git a/${repoRel} b/${repoRel}`,
    "--- /dev/null",
    `+++ b/${repoRel}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
    "",
  ].join("\n");
}

// --ci: TRELLIS_RATIFY_TARGET names the PR as `<owner>/<repo>#<pr>`, and
// TRELLIS_SIGNATURES is a JSON list of its comment bodies. CODEOWNERS is read
// from the working tree, which in CI is the trusted base.
function loadRatifyTarget() {
  const target = process.env.TRELLIS_RATIFY_TARGET ?? "";
  return /^[\w.-]+\/[\w.-]+#\d+$/.test(target) ? target : null;
}

function loadSignatures() {
  try {
    const bodies = JSON.parse(process.env.TRELLIS_SIGNATURES || "[]");
    return Array.isArray(bodies)
      ? bodies.filter((b) => typeof b === "string").flatMap(extractSignatures)
      : [];
  } catch {
    return [];
  }
}

function usage(message) {
  if (message) console.error(`tripwire: ${message}`);
  console.error(
    "usage: tripwire.mjs [--ci] [<base-sha> <head-sha>] | --local --range <git-range> | --files <path...> | --staged",
  );
  process.exit(2);
}

function main(argv) {
  // `--annotations` is an output format orthogonal to the mode flags: compute
  // hits exactly as the verdict run does, then emit GitHub annotations instead
  // of the human report. Strip it before mode parsing. It always exits 0 — it
  // is a presentation pass; the separate verdict run (without it) owns pass/fail.
  const annotate = argv.includes("--annotations");
  // `--statement` prints what an owner signs to ratify this PR's frame changes.
  const statementOnly = argv.includes("--statement");
  // `--frame <ref>` goes with --statement only: a verdict's frame is never a flag.
  const args = argv.slice(2).filter((a) => a !== "--annotations" && a !== "--statement");
  const frameAt = args.indexOf("--frame");
  const [, frameRef] = frameAt === -1 ? [] : args.splice(frameAt, 2);
  if (frameAt !== -1 && (!frameRef || !statementOnly)) usage("--frame <ref> goes with --statement");
  let diffText;
  let headChanges = new Map();
  let target = null;
  let source = {};
  let ci = false;
  if (args[0] === "--files") {
    const files = args.slice(1);
    if (files.length === 0) usage("--files needs at least one path");
    const tracked = [];
    const extra = [];
    let synthetic = "";
    for (const filePath of files) {
      if (git(["ls-files", "--", filePath]).trim()) {
        tracked.push(filePath);
        continue;
      }
      const repoRel = untrackedName(filePath);
      if (!repoRel) continue;
      synthetic += syntheticAddDiff(filePath, repoRel);
      extra.push(repoRel);
    }
    diffText = (tracked.length ? repoDiff(["HEAD", "--", ...tracked]) : "") + synthetic;
    source = { extra };
  } else if (args[0] === "--staged") {
    // Index vs HEAD — for an ordinary commit, exactly the changeset it will
    // contain. Unlike --files (working-tree diff), a partially-staged file's
    // unstaged edits can't cause a false block: only what is actually staged is
    // scanned. With nothing staged the diff is empty and only the JSON pins
    // are checked, against the index as it stands, so the pre-commit hook
    // needs no empty-file-list guard.
    //
    // Merge-blind by construction: during a merge, HEAD is only the FIRST
    // parent, so everything the second parent brings in reads as added. The
    // pre-commit hook therefore skips merges; the three-dot modes
    // (--local --range, --ci) are unaffected and still cover them.
    diffText = repoDiff(["--cached"]);
    source = { staged: true };
  } else if (args[0] === "--local") {
    const rangeIndex = args.indexOf("--range");
    const range = rangeIndex === -1 ? undefined : args[rangeIndex + 1];
    if (!range) usage("--local needs --range <git-range>");
    diffText = repoDiff([range]);
    // `A...B` is the pre-push form: judge what merging B into A would leave,
    // as CI does. `A..B` names B's own tree. A bare revision diffs against
    // the working tree, so that is what the pins are read from.
    const [, left, dots, right] = /^(.*?)(\.{2,3})(.*)$/.exec(range) ?? [];
    if (dots === "...") source = { ref: mergedTree(left || "HEAD", right || "HEAD") };
    else if (dots === "..") source = { ref: right || "HEAD" };
  } else {
    ci = true;
    const positional = args.filter((a) => a !== "--ci");
    const base = positional[0] ?? process.env.BASE_SHA;
    const head = positional[1] ?? process.env.HEAD_SHA;
    if (!base || !head) usage("ci mode needs <base-sha> <head-sha> args or BASE_SHA/HEAD_SHA env");
    diffText = repoDiff([`${base}...${head}`]);
    // `base` is the PR's fork point: right for its diff, but as old as the
    // branch. The pins are checked against the base branch as it is now.
    source = { ref: mergedTree(process.env.BASE_TIP_SHA || base, head) };
    target = loadRatifyTarget();
    headChanges = target ? rawChanges(`${base}...${head}`) : headChanges;
  }

  // The statement is the frame changes alone, so it needs neither bans nor pins.
  const state = statementOnly ? null : headState(source);
  const codeowners = loadCodeowners(frameRef);
  const frame = codeowners.filter((rule) => rule.frame).map((rule) => rule.pattern);
  const found = analyzeDiff(diffText, frame, state ? loadBans(state) : []);
  const frameFiles = found.filter((h) => h.kind === "frame").map((h) => h.file);
  const statement =
    target && frameFiles.length ? buildStatement(target, headChanges, frameFiles) : "";
  if (statementOnly) {
    process.stdout.write(statement);
    process.exit(0);
  }
  found.push(...jsonPinHits(loadJsonPins(state), state.files, state.read));
  const signatures = statement ? loadSignatures() : [];
  const who = frameFiles.map((f) => whoSigns(f, codeowners));
  const signers = new Set([
    ...[...new Set(who.flatMap((w) => w.owners ?? []))].filter((owner) =>
      signatures.some((signature) => signedBy(owner, statement, signature)),
    ),
    ...(who.some((w) => w.anyone)
      ? signatures.flatMap((signature) => registeredSigner(statement, signature) ?? [])
      : []),
  ]);
  const { hits, ratified } = ratifyFrameHits(found, headChanges, codeowners, [...signers]);
  if (annotate) {
    // A title or body edit leaves the diff as it was, so the frame notice an
    // earlier run attached still stands. Ban and pin errors are attached again:
    // they are judged against the base branch as it is now.
    const sameDiff = process.env.TRELLIS_EVENT_ACTION === "edited" && !process.env.TRELLIS_BASE_WAS;
    const shown = sameDiff ? hits.filter((h) => h.kind !== "frame") : hits;
    for (const line of buildAnnotations(shown)) console.log(line);
    process.exit(0);
  }
  // Locally nothing can clear a frame touch, so it is listed but does not fail.
  const unsigned = ci ? [] : hits.filter((h) => h.kind === "frame");
  const blocking = ci ? hits : hits.filter((h) => h.kind !== "frame");
  console.log(buildReport(blocking, ratified, unsigned));
  process.exit(blocking.length === 0 ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv);
}
