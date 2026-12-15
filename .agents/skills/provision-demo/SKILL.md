---
name: provision-demo
description: Provision a brand-new demo account, fetch a contract from a URL or local `.md`, adapt buyer guidance, and return a live buyer link using `npm run ops:provision-demo`. Use when the user asks to create a demo account, upload a contract from a URL or `.md`, generate a buyer link, or set up a prospect/demo contract.
---

# Provision Demo Account & Buyer Link

Handle the entire workflow for the user so they only have to give a contract URL (or `.md`) + buyer guidance `.md` and answer a couple of quick questions.

For the exact bundle file formats and CLI flags, see `docs/provision-demo.md`.

## Step 1: Acquire the contract and read the buyer guidance

Create a working folder `/tmp/provision-demo-<slug>/`.

- **If the user gave a contract URL** (e.g. `https://www.clay.com/legal/terms-of-service`):
  1. Fetch it into the bundle:
     ```bash
     npm run ops:fetch-contract -- <url> /tmp/provision-demo-<slug>/contract.md
     ```
  2. Read `/tmp/provision-demo-<slug>/contract.md` and clean out any leftover webpage chrome (breadcrumbs, "Last updated" nav bars, cookie banners, sidebar TOCs, footer links) so it starts cleanly with `# <Contract Title>` and contains only the contract text.
  3. If fetching fails due to client-side JS rendering or an anti-bot/CAPTCHA challenge, tell the user right away and ask them to save/copy the contract text instead (never bypass a CAPTCHA).
- **If the user gave a local contract `.md`**: read it directly from disk and copy it to `/tmp/provision-demo-<slug>/contract.md` (ensure it starts with `# <Contract Title>`).
- **If the user gave a buyer guidance `.md`**: read it from disk.

Read the contract and buyer guidance before asking questions so you can infer defaults.

## Step 2: Ask only for what is missing

From the contract, infer `companyName` (e.g. the vendor in the contract).

In one concise message, confirm your inferred `companyName` and ask only for what you still need:
1. **Rep email** (must be a new email not already in Clerk/Convex).
2. **Target environment**: `prod` (`--prod`, reads `.env.prod.local`) or `dev` (reads `.env.local`).

Do **not** ask for rep name (always `Julien Newman`), contract title (always `Demo`), rep instructions (auto-attached), or a rep comment (a preset rep comment is posted automatically).

If any buyer guidance notes reference external documents not present in the contract (e.g. DPA sections when only a ToS was provided), mention right away that you will skip those unless they want to provide the missing document or URL.

## Step 3: Write `account.md` and adapt `buyer-guidance.md`

Inside `/tmp/provision-demo-<slug>/`:
- **`account.md`** — YAML frontmatter with `companyName` and `repEmail` (`repName` defaults to `Julien Newman` and `contractTitle` defaults to `Demo`).
- **`contract.md`** — the cleaned contract Markdown from Step 1 (inline bold/italic is stripped automatically by the CLI).
- **`buyer-guidance.md`** — adapt each raw note into a `### <Label>` section with:
  - A `> verbatim quote` copied from `contract.md` (choose a full sentence or clause so it is unique).
  - The explanation body below it.
  - **Never overlap two quotes** (if two notes hit the same section, anchor each to a distinct clause/sentence). Never quote the `# Title` line (the CLI auto-attaches the default rep instruction there).
  - **Multi-section notes** (e.g. `§§7.2 and 8.1(b)`): split into separate `###` entries—one per section—using the same explanation text.
  - **Out-of-document notes** (e.g. `DPA §3.2` when only ToS is provided): omit and list them in your final summary.

Do **not** create `rep-instructions.md` or `comments.md` — the CLI handles both the default rep instruction and the preset rep comment automatically. The preset comment's "We found N places" count is computed by the CLI from the number of `###` entries in `buyer-guidance.md`; never hand-edit it.

## Step 4: Dry-run and self-fix

Run:
```bash
npm run ops:provision-demo -- /tmp/provision-demo-<slug> --dry-run
```

If any quote is not found, ambiguous, overlapping, or fails playbook/comment validation, fix the `.md` file in `/tmp/provision-demo-<slug>/` yourself and re-run `--dry-run` until it prints `DRY RUN OK`.

## Step 5: Provision live and return the buyer link

- For dev:
  ```bash
  npm run ops:provision-demo -- /tmp/provision-demo-<slug>
  ```
- For prod (requires `.env.prod.local` or prod env vars in the shell):
  ```bash
  npm run ops:provision-demo -- /tmp/provision-demo-<slug> --prod
  ```

If live provisioning fails because `.env.prod.local` (or required env vars) is missing, tell the user exactly which variables to add to `.env.prod.local`.

When it succeeds, return:
1. The clickable **Buyer Link**.
2. The rep email, company ID, and contract ID.
3. A brief note of any raw buyer guidance items that were skipped (e.g. out-of-document DPA references) or split across multiple sections.
