---
name: prepare-pr
description: Prepare a branch for review by committing scoped changes, rebasing on main (merging, in a stack), running builds, and creating or updating a pull request. Use when the user wants the branch ready for PR review. Also use for rewriting an existing PR description from its current diff and evidence.
---

# Prepare PR

This is a high-trust workflow. Surface any destructive or ambiguous step before proceeding.

## Detect and rewrite an existing PR

On invocation, resolve any supplied PR URL or query the current branch for an existing PR. If one exists, default to rewriting its description unless the user explicitly requests code/branch preparation; read the existing title/body, current diff, source ticket/discussion and available review/QA/check evidence; use the writing contract and [reference](references/writing-guide.md) to rewrite the requested narrative and refresh its companion page: the local one, or the published one when publishing is allowed (Rules, below). Preserve valid closing lines, relevant human context and honest tested-SHA/QA/publication limits, and say in the checks or limits line what has run (for example "CI, QA and review not yet run"); the request authorizes rewriting the requested prose. This mode runs only writing, visual/evidence verification and persisted-body readback: leave code, commits, branch history, labels and draft/ready state unchanged, and do not rerun application QA solely for an editorial rewrite. Report the description update separately from the PR's current readiness. Use the full workflow below when preparing code for review.

Every PR, however small, gets the diagram image and its own artifact (steps 6 and 9, and the companion-page rules below). Match the rest of the effort to the change: a docs-only or few-line PR gets a one-region diagram and a short companion page, skips steps 7 and 10, and keeps the body short.

Workflow:
1. Group current changes into logical commits, ideally by done-plan.
2. Create focused commits without staging unrelated work.
3. <!-- greenfield-shared:start -->Resolve the PR's base: its actual base when the PR exists, else the intended one (`main`, or the branch below in a stack). Fetch it and rebase onto it, unless the branch is in a stack (below), where you merge instead.<!-- greenfield-shared:end -->
4. Resolve obvious conflicts directly. Ask the user about semantic conflicts.
5. Run the relevant build steps and fix straightforward failures.
6. Create a visual PR diagram before opening/updating the PR, for every PR:
   - Draw it with the [excalidraw-pr-diagrams](../excalidraw-pr-diagrams/SKILL.md) skill: explicit `Before` and `After` paths in a `## Visual Overview` section, one region for a small PR.
   - Render it to PNG, upload it to the repository's `pr-assets` release and verify it, as that skill's Publishing on a PR says. When the renderer cannot run, a Mermaid diagram takes the image's place and the body says the image was not rendered.
7. Audit existing PR body/comment image references. Replace dead, expiring, temporary, or local-only URLs with verified durable assets. Update agent-owned marked sections in place, preserve author text outside them, and change only a broken URL when it sits in author-owned prose.
8. <!-- greenfield-shared:start -->Push the branch. Use `--force-with-lease` only when the rebase made it necessary, and never on a branch another PR is stacked on.<!-- greenfield-shared:end -->
9. Create or update the PR. Its body opens with a short summary built from the plans and current diff; right under the summary comes the visual overview bounded by `<!-- pr-visual-overview:start -->` / `<!-- pr-visual-overview:end -->`, embedding the verified image inline, then one line linking the PR's own artifact (below) with a `<!-- pr-artifact: <url> -->` marker, or saying it is kept locally; then links to the brief, plan and issue when they exist, and the rest of the body. Read the PR back and confirm it is non-draft when the requested outcome is a ready PR.
10. Run the [cold-read](../cold-read/SKILL.md) skill on the PR title and body and apply its improvements before reporting done. Human review has not been requested yet, so its creative freedom applies in full.
11. <!-- greenfield-shared:start -->Size the PR with `git diff origin/<base>...HEAD --numstat` against that same base, counting hand-written files and lines only (exclude lockfiles, generated and vendored files).<!-- greenfield-shared:end --> If it exceeds 10 files or 300 lines, end the report with one line offering a [refactor](../refactor/SKILL.md) pass (blind simple and deep analyses, merged once, applied only on the person's approval, and run before QA because it changes the head). Under that size say nothing. Offer, never run.

<!-- greenfield-shared:start -->
Stacked PRs (work split into packages that build on each other, merged without a rebase cascade):
- Create: branch each package off the one below it and open its PR against that branch, so the diff shows only its package. The description names its position, for example "Stack 2 of 5: base #1664".
- Detect a stack before any rebase, squash or force-push: `gh pr list --base <branch> --state open`. If any PR uses this branch as its base, don't rewrite it; merge instead. A branch with nothing stacked on it may still rebase before review: a lone PR onto `main`, the top PR of a stack onto its own base branch, never onto `main`.
- Update without rewriting: bring a fix upward with `git merge <lower-branch>` into each branch above it, in order. Bring main in only through the bottom branch: merge `origin/main` into it, then each branch above merges the one below. Never merge `main` straight into an upper branch.
- Merge: bottom-up with "Create a merge commit", never squash or rebase-merge while anything is stacked. When the repository deletes branches on merge, GitHub retargets the next PR to the default branch; otherwise retarget it by hand. Once the next PR is retargeted, and before merging it, confirm its new diff shows only its own commits and its required checks are green against the default branch; don't rebase or push it.
- When the repository forbids merge commits (required linear history, or squash-only), say so and recommend an alternative: merge the stack top-down into the bottom branch and land it as one PR, or use the repository's stacking tool. Never fall back to a silent rebase cascade.
- When branch rules require the head to be up to date before merging, the retargeted PR is behind by the merge just made. Say so, and with the person's go-ahead merge `origin/main` into that branch, now the bottom of the stack (a merge, not a rewrite), wait for its checks, then merge it; or land the stack top-down as one PR.
<!-- greenfield-shared:end -->

Rules:
- Before drafting, read [references/writing-guide.md](references/writing-guide.md) for the completed example and fidelity check, and build the companion page from its walkthrough template, published or local.
- Write for a zero-context junior SWE: lead with the source discussion/ticket's motivation and intended outcome, then introduce core concepts and explain the diff in dependency order; flag missing rationale rather than inventing it.
- Cover every changed area, why it changes, tradeoffs, validation and limitations; use ample concrete before/after examples and diagrams, whether or not a document destination is named.
- Every PR has one artifact of its own: the companion page, a rich version of the final PR body with section navigation, rendered diagrams and hyperlinks to code/evidence, visually verified. It holds the diagram image, QA media, reports made for the PR and, later, the post-mortem. The PR must remain understandable without opening it.
- Before you upload anything to a document destination, check that publishing is allowed: the person asked to keep or share this page (an earlier request, or a destination the person gave, counts), or the repository's instructions say to publish by default. Check on every push. A companion page that is already published is not permission to add new material to it.
- When publishing isn't allowed, keep the companion page in a local companion folder outside the repository's tracked files (for example under a git-ignored `tmp/`), open its `index.html` for the person with `runpane panels open --file <path> --source agent --yes`, and say in the PR body: "Material for this PR is kept locally by its author." Print no personal path. If a page was published earlier, leave it, its link and its marker as they are, and add that it was not refreshed.
- When publishing is allowed, the companion page is the repository-and-PR (or branch) page at that destination, or at the one your workspace instructions name. Discover it before creating anything (search the destination for the repository and PR number, and read the `<!-- pr-artifact: <url> -->` marker in the PR body), reuse it on every later push, and create it only when none exists: never a second one for the same PR. The pr-assets release still hosts the PR body's image; the companion page holds a copy with everything else.
- Under an orchestrator, record where the PR's artifact is in your status file's `pr_artifact`: its URL, or the local companion folder's absolute path. The status file is private, so the path belongs there and not in the PR body; the orchestrator writes the post-mortem into that same artifact.
- When that companion page exists, published or local, and the `session-trace` skill is installed, attach this session's trace to it and link it from the PR companion.
- Extend the linked intent brief with the final PR explanation, before/after behavior, and verified results; retain intent and decision history.
- When you publish, new pages go to the folder your workspace instructions name; explicit destinations win. Clarify ambiguity, name for the task/PR, verify organization/folder/audience, and return the location. Preserve local and tracker/evidence contracts.
- Never use blanket staging.
- Treat secrets and credentials as stop conditions.
- Keep build-fix commits separate when they are distinct from the feature work.
- If GitHub CLI or network access is unavailable, report exactly where the flow stopped.
