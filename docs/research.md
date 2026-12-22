# Investigations, license comparisons and catalog refreshes

Start at `/research`. Each article is a dated edition. A lookup today can legitimately give a different answer.

## Reproduce the reporting

- `/research/anthropic` links to seven CSVs and the original source documents. Run
  `python3 scripts/research-data.py` from the repository root. It checks each CSV
  against the hashes in `public/research/claude-training-evidence.zip`, recreates
  the public files and builds `src/research/records.json`. Review any diff against
  the report pages. The counts measure disclosures, not the share of training data.
- `/research/license-changes` links to the exact GitHub commits, the two package
  archives for each of 26 comparisons and the dated catalog match. Follow the
  instructions in `public/research/antipaywall-license-evidence.zip` to check
  the original lists. Keep the dates and sample selection with the figures.

## Check a project today

- `/licenses/mitnc` reads [MITNC Pulse](https://github.com/nagisanzenin/mitnc-pulse).
  See the [upstream terms](https://github.com/nagisanzenin/mitnc-pulse/blob/main/LICENSE).
  The server filters incomplete records, forks, stale entries and duplicate names.
  Each entry links to a license at a specific commit. This index stays separate
  from the alternatives catalog and its CC0 exports. Each server instance caches
  results for 15 minutes. If a refresh fails the page labels the old snapshot or
  shows six dated examples until the next attempt.
- `/tools/license-check` calls `GET /api/license-check?q=...` for public names only.
  GitHub comparisons use a published release tag and the default branch, resolved
  to commits. npm comparisons use a selected stable version (default `latest`)
  and the preceding stable version in numerical order. The server verifies npm
  archive integrity and reads bounded files in memory. It never installs a package
  or runs its scripts. Compare file hashes, declared labels and the original text.
  Unknown wording or missing evidence needs a human review.
- Successful comparisons are cached for 15 minutes per instance. Six new lookups
  per minute per client and three concurrent lookups per instance protect the
  service. Anonymous GitHub requests can still reach an upstream limit.
  [Open Source Ready](https://github.com/antipaywall/open-source-ready)
  has an offline check for maintainers with local files.

## Check the daily sync

The GitHub workflow refreshes existing projects oldest first, then looks for new
ones and refreshes issue details as time permits. Each group of up to 100 projects
saves progress. An interruption leaves untouched rows at the front of the next
run. Isolated misses get one retry each, up to 25 per phase within the budget.
If at most 25 repositories and at most 1% of reads remain unavailable, the
workflow warns and records a partial run in `sync_log` (a finish time, null
`ok` and a note). Failed writes, widespread read failures and interrupted
metadata passes still fail the job. Partial runs preserve existing links.
An incomplete search also preserves the affected product links. Product
pages show the oldest check among the alternatives actually displayed.

Run `pnpm check`, `pnpm test` and `pnpm build`. The tests simulate interruption,
resumption, rate limits and partial responses without production database writes.
After a merge, inspect the next scheduled **Sync from GitHub** run for the rows
read, deferred and unavailable. Compare project timestamps with the previous run.
The export generation time alone cannot establish when a project was checked.
