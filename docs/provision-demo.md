# Provisioning a Demo Account & Buyer Link from Markdown

`npm run ops:provision-demo` creates a brand-new passwordless Clerk account, uploads a contract from Markdown, attaches buyer guidance and an automatic default rep instruction, creates a contract, posts rep comments on the buyer-visible contract, and returns the live buyer link.

This document is written for **AI agents** (and operators) preparing input bundles and running the CLI.

---

## Bundle Folder Format

Create a folder containing 2–3 Markdown files (`buyer-guidance.md` is optional; `comments.md` is optional and defaults to a preset welcome comment from Julien Newman):

```text
<bundle-dir>/
├── account.md          # Required
├── contract.md         # Required
└── buyer-guidance.md   # Optional
```

Do **not** create a `rep-instructions.md` file or `comments.md` unless you specifically want to override the preset comment. The CLI automatically:
- Sets the rep name to **Julien Newman**.
- Sets the contract title to **Demo**.
- Attaches a fixed default rep instruction to the contract's `# Title` heading.
- Posts a preset welcome comment from the rep on the buyer-visible contract ("We found N places…", where N is computed from the number of buyer guidance entries).

### 1. `account.md` (Required)

YAML frontmatter with one required field (`repName` defaults to `Julien Newman`, `contractTitle` defaults to `Demo`):

```markdown
---
companyName: Clay Labs
---
```

Constraints:
- `companyName`: non-empty, max 120 characters, with at least one letter or digit.
- `repName` (optional, defaults to `Julien Newman`): max 32 characters.
- `contractTitle` (optional, defaults to `Demo`): max 200 characters.
- Do **not** set `repEmail`: the CLI generates it as `<companyname>@dinu.co` (lowercase letters and digits only, e.g. `Clay Labs` → `claylabs@dinu.co`). If that address already exists in Clerk or Convex, it tries `claylabs2@dinu.co`, `claylabs3@dinu.co`, … and prints the one it used.

### 2. `contract.md` (Required)

Plain Markdown representing the contract template (you can also fetch one directly from a URL with `npm run ops:fetch-contract -- <https-url> <bundle-dir>/contract.md` and trim any leftover page chrome):
- Must begin with a level-1 heading (`# Contract Title`) — this becomes the `title` block and anchors the automatic rep instruction.
- Use `## ...` or `### ...` for section headings.
- Separate paragraphs with blank lines.
- Markdown pipe tables (`| Col A | Col B |` + separator row) are converted into table blocks.
- Inline Markdown (`**bold**`, `*italic*`, `` `code` ``, `[label](url)`) is stripped automatically to plain text; you do not need to strip it manually.

### 3. `buyer-guidance.md` (Optional)

Each buyer guidance item is a `###` (or `##`) section containing:
1. A blockquote (`> ...`) with the **verbatim text** from `contract.md` to highlight.
2. The plain-text buyer explanation below the blockquote.

```markdown
# Buyer guidance

### 1. §2.2 — Sensitive data
> The Services are not intended for High Risk Activities, or for the uploading, requesting or otherwise processing of Sensitive Personal Data.

We need to maintain the sensitive data restrictions because Clay isn't built or designed to process this type of information.

### 2. §2.2(e) — Competing products
> (e) resell, redistribute, or otherwise make Clay Technology or Marketplace Data available to any third party as a standalone data product, or use the Services, Marketplace Data, or Outputs to develop, train, or improve any data product, dataset, or service that competes with the Services.

We need to protect against Clay's technology and Marketplace Data being used to build competing data businesses.
```

### 4. `comments.md` (Optional)

Same section structure as `buyer-guidance.md` — each section creates a rep-authored comment thread anchored to the quoted passage on the buyer-visible contract:

```markdown
# Rep comments

### Opening note on AI features
> Inputs, including the prompts, settings, and configurations Customer uses to direct Agent Actions, are Customer's instructions to Clay.

Happy to walk through how Agent Actions and permissions work in your workspace on our call!
```

---

## Rules for Adapting Raw Buyer Guidance Notes

When the user hands you raw legal/buyer notes (for example, sections headed `### 1. §§7.2 and 8.1(b) — Data provenance` or `### 2. DPA §3.2 — Independent controllers`), adapt them into `buyer-guidance.md` following these rules:

1. **Always use verbatim quotes from `contract.md`.**
   - Pick a full clause or sentence from `contract.md` so the quote is unambiguous.
   - Smart vs. straight quotes (`“` vs. `"`, `’` vs. `'`) and extra whitespace are normalized automatically during matching.
   - If a short quote genuinely appears multiple times in `contract.md`, either lengthen the quote or add `Occurrence: N` (1-indexed) on the line immediately after the blockquote.

2. **Never overlap two `buyer-guidance.md` quotes (and never quote the `# Title` line).**
   - Playbook triggers cannot overlap.
   - If two raw notes refer to the same section (e.g., `§2.2 — Sensitive data` and `§2.2(e) — Competing products`), anchor each to its own distinct clause or sentence inside that section.
   - *(Rep comments in `comments.md` are independent of playbook triggers and may overlap buyer guidance spans.)*

3. **Handle multi-section references (`§§7.2 and 8.1(b)`).**
   - A single buyer guidance item has one contiguous text range.
   - Split a multi-section note into separate `###` entries (one anchored in `§7.2`, one in `§8.1(b)`) using the same explanation text—or, if one section is clearly primary, anchor to the primary clause.

4. **Skip out-of-document references.**
   - If a raw note references a separate document not included in `contract.md` (for example, `DPA §3.2` when only the Terms of Service is in `contract.md`), omit it from `buyer-guidance.md` and report to the user which notes were skipped and why.

---

## Running the CLI

### Step 1: Dry run (always run first)

```bash
npm run ops:provision-demo -- <bundle-dir> --dry-run
```

This parses all `.md` files, resolves every quote, checks for overlaps, and runs the app's canonical `validatePlaybook()` audit locally with **zero network calls**. If any quote is missing, ambiguous, or overlapping, fix it in the `.md` file and re-run `--dry-run` until it prints `DRY RUN OK`.

### Step 2: Provision live (dev or prod)

For development/local:

```bash
npm run ops:provision-demo -- <bundle-dir>
```

For production (requires explicit `--prod`):

```bash
npm run ops:provision-demo -- <bundle-dir> --prod
```

Optional override for the buyer link origin:

```bash
npm run ops:provision-demo -- <bundle-dir> --prod --origin https://app.example.com
```

### Required Environment Variables (for live runs)

Loaded from the shell environment or `.env.local` (for dev/local) / `.env.prod.local` (for `--prod`, gitignored):

For `--prod`, `.env.prod.local` only needs 4 variables (`CONVEX_DEPLOYMENT` and `PUBLIC_CONVEX_URL` are derived automatically from `CONVEX_DEPLOY_KEY`, and validated if also supplied):
- `CONVEX_DEPLOY_KEY` — production Convex deploy key (`prod:<name>|...`)
- `CLERK_SECRET_KEY` — production Clerk Backend API secret key (`sk_live_*`)
- `CLERK_JWT_ISSUER_DOMAIN` — production Clerk JWT issuer URL matching Convex `auth.config.ts`
- `APP_URL` (or `--origin <url>`) — public web app origin used to format the buyer link

For dev/local (`.env.local`), supply `CONVEX_DEPLOY_KEY` (or `CONVEX_DEPLOYMENT` + `PUBLIC_CONVEX_URL` + `CONVEX_SELF_HOSTED_ADMIN_KEY` for `local:*`), `CLERK_SECRET_KEY` (`sk_test_*`), `CLERK_JWT_ISSUER_DOMAIN`, and `APP_URL`.

If Convex provisioning fails after the Clerk user is created, the CLI automatically deletes the newly created Clerk user so no orphaned account is left behind.
