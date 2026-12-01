# Place search over static files on GitHub Pages

Status: design reviewed 2026-11-30 (approve with changes; incorporated below).
Phase 0 measurements gate the file format. Once the owner accepts it, this
design replaces the query service in
[Outdoor place search](outdoor-place-search.md#requests-rollout-and-privacy).
That plan's request and privacy section must then be rewritten to point here,
so the two documents never conflict. Sizes come from its
[serverless delivery measurements](outdoor-place-search.md#serverless-delivery-measured-2026-11-30).

## Goal

The standalone map searches about 2.2 million GeoNames outdoor places
worldwide:

- no server process and no API key;
- no per-query cost, and no billing exposure for the owner;
- the extension package stays close to its current size.

## Hosting facts (verified 2026-11-30)

**GitHub Pages responses.**

- Responses send `Access-Control-Allow-Origin: *`, including 404s. They send no
  `Access-Control-Expose-Headers`, so `Retry-After` cannot be read
  cross-origin.
- Whether a Pages 429 carries the CORS header at all is unverified. The client
  must treat an opaque network failure as a possible 429.
- Successful responses carry a fixed `Cache-Control: max-age=600`, which the
  owner cannot change. Text types are gzipped on the wire.
- A pre-gzipped `.bin.gz` is expected to arrive without `Content-Encoding`;
  verify in phase 0. The client then decodes it with
  `DecompressionStream('gzip')`, which both browsers' minimum versions support.

**Limits.**

- A 1 GB published site, a soft 100 GB/month of bandwidth and a 10-minute
  deploy timeout, with 429 on rate limiting
  ([Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)).
- Serving public data is allowed. GitHub's Acceptable Use Policy lets it
  throttle file hosting or suspend the account for excessive bandwidth.
- The Pages artifact must be a tar under 10 GB, with 1 GB recommended and no
  symlinks
  ([upload-pages-artifact](https://github.com/actions/upload-pages-artifact)).
- No file-count limit is documented.

**Release assets.** Each asset must be under 2 GiB, with up to 1,000 per
release and no total size or bandwidth cap
([releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)).
Release downloads send no CORS header.

**Optional mirror: Cloudflare Pages on `*.pages.dev`.** A free account with no
card. It allows 20,000 files and 25 MiB per file, and a `_headers` file can set
`immutable` and expose headers
([limits](https://developers.cloudflare.com/pages/platform/limits/)).

## Overview

```text
GeoNames + Wikidata ──(monthly Action, data repo in a separate free GitHub org)──► builder
   builder ──► Release places-<version>.tar  (archive, rollback, offline packs)
   deploy  ──► GitHub Pages: manifest.json + manifest.sig + v/<version>/…   (search files)
               [optional mirror: Cloudflare Pages, same bytes]
extension ── Search online ──► manifest (+sig) → dir → bucket   (verified, ranked locally)
          ── Download place data ──► Release pack (optional host permission)
```

## Repository and hosting

**The data repository.**

- A new public repository, such as `better-peakbagger-places`, in a separate
  free GitHub organization. An Acceptable Use Policy bandwidth action on that
  organization then cannot affect `wilmtang`, which hosts the extension and
  the Firefox gecko ID domain.
- It holds the builder, the normalization spec and its golden vectors, the
  coverage policy, the workflows and the attribution README.
- No data lives in Git history.
- The builder moves out of `map-server/serving/`, so one owner owns one
  artifact. `map-server` keeps its tile work.

**Releases are the archive.** Each build publishes:

- the search files;
- the offline packs (each under 2 GiB);
- the checksums;
- the unsigned manifest.

**Pages serves search files only:**

- the current version;
- the previous version, for clients still holding an older manifest;
- `manifest.json` and `manifest.sig`.

Packs are not on Pages. A few thousand pack downloads would otherwise use up
the soft 100 GB bandwidth limit.

**Mirror.** If enabled, the mirror deploys the same bytes. The signature makes
an untrusted mirror safe.

## Build pipeline

1. **Fetch.** Download the dated GeoNames files and record their SHA-256
   hashes. Export the Wikidata crosswalk.
2. **Normalize.** Use the shared spec described below. Builder and client run
   the same golden vectors, so they cannot drift.
3. **Write the outputs:**
   - **Name buckets** with Merkle proofs, the directory, and the generic-word
     list;
   - **Spatial files** for name-free area search (phase 4);
   - **Offline packs** per region and tier.
4. **Gate.** Coverage minimums, required IDs and the curated acceptance
   queries must pass. The queries run through a **shared decoder contract**:
   the TypeScript decoder itself, run with Node in CI, so the gate tests the
   code that ships.
5. **Publish** a Release with the unsigned manifest.
6. **Sign.** The owner signs offline:
   `bpb-places sign manifest.json --key <path>` writes `manifest.sig`.
7. **Deploy.** Upload `manifest.sig` to the Release, run the deploy workflow,
   and Pages serves the signed pair.

A **rollback** is a new manifest with a higher `serial` that points at an
older version. It needs a signature like any other publish.

## Normalization spec (one source of truth)

Phase 0 checks found that today's Python and TypeScript normalizers already
differ:

- Devanagari and Thai vowel signs split one word in two;
- ß becomes `ss` on one side only;
- astral Han characters slice differently in UTF-16;
- Persian ی/ي and ک/ك are not folded on either side.

The shared spec fixes all of these:

- **Folding:**
  - NFKD, then lowercase, then `ß→ss`;
  - Arabic-script letters folded (ي→ی, ك→ک, ة→ه, alef variants→ا);
  - combining marks removed only when the base character is Latin, Greek or
    Cyrillic. Marks in other scripts are part of the letter.
- **Words:** split on whitespace and punctuation (`\p{P}`, `\p{S}`, `\p{Z}`),
  never on marks.
- **Abbreviations:** `mt`→`mount`, plus the other abbreviations
  `place-search-model.ts` uses.
- **Keys:** the first three **code points** of a word, or the whole word if it
  is shorter. Keys sort by **UTF-8 bytes** everywhere.
- **Golden vectors:** 200 or more cases across all scripts in the acceptance
  corpus. They are checked in to both repositories and run by both test
  suites.

## Search keys and buckets

**Index keys** (build side):

- Every word of every searchable name and alias produces a key, unless the
  word is generic. Two-code-point words (`si`, `k2`, `黄山`) produce
  exact-word keys.
- **Unspaced scripts** (Han, Kana, Thai): each name also keys at every
  code-point position. Unspaced names have no word boundaries, so this is how
  a later run of characters can be found. Phase 0 measures how much that
  duplication costs.
- **Generic words** are frequency-derived per build, such as "lake", "creek",
  "rio", "san" and "کوه". The list ships in the versioned directory. A name
  made only of generic words keys by its first word.

**Buckets.**

- Adjacent keys merge into buckets of at most 32 KB gzipped.
- A key over the cap splits recursively on further characters (such as
  `san` → `sant` → `santa`, …).
- Each split key also gets a **head bucket** holding:
  - its exact and short names;
  - the top-ranked rows by feature importance (summit elevation, lake area
    where known, then source order).

  The head bucket is flagged `truncated`.

**Directory** (`dir.bin.gz`, one per version):

- the generic-word list;
- each bucket's first key and byte size;
- split markers.

Phase 0 measures it. The target is under 30 KB, which it can meet because it
holds no hashes.

**Bucket file** (`b/<n>.bin.gz`), columnar, per row:

- the searchable name;
- the canonical display name inline (aliases need it);
- type;
- coordinates (24-bit fixed point);
- summit elevation;
- the GeoNames ID and any validated Peakbagger ID;
- the **near** label;
- **per-bucket locality strings**: country name and code, admin1 with its US
  postal code, and admin2. These are deduplicated within the bucket, which
  removes the global 163 KB+ locality table from the cold path.

Each bucket ends with its **Merkle proof**: about 13 sibling hashes, roughly
420 bytes.

## Integrity

**Signature.**

- `manifest.sig` is a detached Ed25519 signature over the **exact bytes** of
  `manifest.json`, so no canonicalization is involved.
- The extension pins **two public keys**, a primary and an offline backup, and
  the manifest names its signer with `keyId`.
- Ed25519 in WebCrypto first shipped in Chrome 137, but the extension's
  minimum is Chrome 128. The extension therefore bundles an audited verifier
  (`@noble/ed25519`, small and dependency-free). The owner can instead raise
  `minimum_chrome_version` to 137 and use WebCrypto.

**Manifest fields:**

- `format`, `version`, `serial` (monotonic);
- `notAfter`, about 12 months out;
- `merkleRoot`;
- the bucket and directory paths;
- the directory's SHA-256;
- `retired`;
- attribution.

**Anti-replay.** The extension stores the highest accepted `serial` in
`storage.local` and rejects lower ones. A rollback is a new serial.

**Verification failures.**

- A signature, hash or proof mismatch, or an expired `notAfter`, makes the
  dataset **unavailable**: online search is off for the page and the backoff
  applies. Bundled search continues.
- A missed signing cannot silently break search sooner than about 12 months.

**Defense in depth.** Decoders bound every count, length, coordinate and the
decompressed size. They use a bounded **binary** reader, which the repo needs
alongside `readBoundedResponseText`. Names render only as text.

**Why sign at all.** Signing protects installed versions if the `github.io`
origin changes hands: an account rename, deletion or takeover. A simpler
alternative needs no crypto: pin the data root in each extension build, so
data refreshes follow releases, and let the unsigned manifest only switch
search *off*. The owner can choose that instead.

## Extension client

**Configuration.** One or two base origins (primary, optional mirror) and the
pinned keys are build-time constants. They replace `validSearchEndpoint`'s
fixed `/v1/place-search` path with a base-origin validator. Empty origins mean
online search is off.

**Activation and prefetch.**

- **Search online** is still the only activation.
- The click immediately fetches `manifest.json` + `manifest.sig`, then the
  directory, in parallel with the first bucket where the key is already
  known.
- The manifest is fetched once per activation, not on a timer, so no periodic
  request reveals that a map tab is open.

**Choosing a key** for the current query:

1. Normalize the query and split it into words.
2. Ignore the word under the cursor if it is a prefix of a generic word
   (`lak`, `cre`) and another usable word exists.
3. Candidates are:
   - complete words of two or more code points, as exact-word keys;
   - words of three or more code points, as prefix keys.

   If the query is generic-only, key by its first word, matching the build.
4. Pick the candidate whose bucket is **smallest**, using the directory's
   sizes.
5. If no candidate exists, show **Keep typing to search online places** and
   offer **Search this area** where it applies. This amends the outdoor
   plan's three-character rule: online autocomplete starts when a usable key
   exists. Enter can look up a complete one- or two-character name with an
   exact-word key.

**Fetching and ranking.**

- Fetch the bucket and verify its proof.
- Decode, then filter locally by every typed word, a locality qualifier
  (country name or code, US postal code, admin names), type, and frozen area
  bounds.
- Rank with `rankPlaces` and merge with bundled summits by Peakbagger ID,
  keeping the frozen active option.
- More than 12 matching rows, or a `truncated` head bucket, sets
  **More matches found**.

**Request profile.**

- Steady state: no requests while typing within one key, about one per new
  distinctive word.
- Cold start: manifest → directory → bucket. Phase 0 measures this against the
  600 ms p95 target.

**Caching and privacy.**

- Decoded buckets live only in page memory, bounded at 32 entries and 4 MB,
  alongside the browser's ten-minute HTTP cache. Both clear on **Turn off**
  and when the page closes, matching the current privacy contract.
- Requests use `credentials: 'omit'` and `referrerPolicy: 'no-referrer'`, and
  drop today's `cache: 'no-store'`.

**Failures and backoff.**

- These all count as failures:
  - 429, 5xx and network or CORS errors;
  - a 404 manifest;
  - verification failures.
- Each one advances the shared `storage.session` backoff across map tabs
  (`createPlaceSearchQuota`): 60 s, then 5 min, then 30 min, reset by a
  success. `Retry-After` is never read.
- A 404 manifest means unavailable, never retired.
- `retired: true` or an unknown `format` turns online search off for the
  page. Pages cannot send 410, so the manifest flag replaces it.
- With a mirror configured, a failure on the primary tries the mirror once
  before backing off.

**Limits.**

- Size: 2 KB for the manifest and its signature; 30 KB compressed for the
  directory; 40 KB compressed per bucket; 512 KB decompressed for any file.
- Time: a 3-second total deadline per lookup.
- Concurrency: at most two requests in flight.

**Code changes.**

- `requestPlaces` changes from POST to a GET of files.
- `isCatalogDate` gives way to a version format `YYYY-MM-DD.N`.
- `schedule()` waits for key availability instead of a whole-query
  three-character threshold.
- The 120 s, 24-entry cache becomes the bucket cache.
- The consent string in `PlaceSearch.svelte` changes.
- The `PRIVACY.md` sections are rewritten.

**Offline packs.**

- **Download place data** lists regions, tiers and sizes from the manifest.
  Packs are gzip, so about 12% larger than the Brotli measurements; about
  38 MB worldwide.
- Downloading requests an optional host permission for the data repository's
  Release URLs (`github.com/<org>/<repo>/releases/download/*` and its asset
  redirect host), then fetches and verifies against the signed manifest.
- Packs are stored in IndexedDB, with `navigator.storage.persist()` requested.
  `unlimitedStorage` is not needed.
- Once installed, search reads packs first and contacts no host for those
  regions.
- A newer serial offers an update; nothing updates silently. **Remove place
  data** deletes the packs.

## Privacy and store disclosures

**Consent copy:** "Looks up places on GitHub. GitHub sees your IP address and
the start of words you type."

**GitHub receives:**

- the IP address;
- the extension origin. Firefox's per-install `moz-extension://<uuid>` lets
  GitHub link one installation's requests over time. The owner cannot disable
  GitHub's logging, so the old plan's "no Origin logging at the edge" promise
  no longer holds, and `PRIVACY.md` must say so and cite GitHub's privacy
  statement;
- the bucket path. It reveals a key range, and more for short names, unspaced
  names, split keys and multi-word queries; for those, the whole query can
  effectively be visible.

GitHub never receives map bounds, cookies or a referrer.

**Store declarations.**

- **Firefox:** add `searchTerms` to `data_collection_permissions` as an
  optional permission requested at **Search online**. Today the manifest
  declares only `locationInfo`, and the manifest test pins that.
- **Chrome Web Store:** update the data disclosures.
- The outdoor plan's public-activation gates still apply: owner sign-off,
  privacy and store text, cost and quota confirmation.

**Permissions.** No CSP change and no required host permission. Search relies
on CORS; packs use only an optional permission.

## Abuse, availability and bandwidth

**Bandwidth.**

- One user costs about 0.3–0.5 MB per dataset version: the directory plus
  buckets across sessions. The soft 100 GB/month therefore covers about
  200–350 thousand monthly users, not millions.
- Packs are off Pages, so they cannot exhaust it.

**Attacks.**

- Anyone can still download search files to burn bandwidth. GitHub may then
  throttle or suspend the site.
- The client then backs off, and bundled search keeps working.
- The separate organization limits the blast radius.
- The optional Cloudflare Pages mirror, enabled from launch, keeps search
  available, and signing makes the mirror untrusted-safe.
- A custom domain is not required.

## Phases

0. **Measure before freezing the format.**
   - Build real buckets with every column: gzip, display names, near labels,
     Peakbagger IDs, per-bucket localities, and unspaced-script keys.
   - Record:
     - the bucket count and size distribution;
     - the oversized-key list;
     - the directory size;
     - the proof size;
     - total storage per version.
   - Deploy synthetic files to a throwaway Pages site. From several regions,
     in Chrome and Firefox, time the cold chain and the steady state against
     the 50 ms local and 600 ms online p95 targets.
   - Count requests per query over the acceptance corpus.
   - Probe Pages 429 behavior and CORS.
   - Capture the real Origin header in both browsers.
   - Check Firefox private-window storage.
1. **Normalization spec** with golden vectors in both repositories; adapt
   `place-search-model.ts`.
2. **Builder and repository.** Buckets, proofs, the directory and packs; the
   gate through the TypeScript decoder; the data repository with its Release
   and deploy workflows and offline signing.
3. **Client.**
   - Verification (bundled Ed25519, Merkle proofs, serial).
   - Keys, the bucket cache, backoff and the mirror.
   - An HTTPS fixture serving the same files; it replaces the loopback
     service in `verify-standalone-map`.
   - The copy, `PRIVACY.md`, the Firefox data-collection permission and store
     disclosures.
4. **Spatial files** for name-free **Search this area** and type-plus-locality
   searches ("Lakes, WA"). Until then those queries show guidance to add a
   name.
5. **Offline packs:** UI, optional permission and storage.
6. **Trigram typo files**, for the acceptance list's first-character
   misspellings.

## Verification

**Unit tests:**

- the golden vectors (both repositories);
- key choice: generic prefixes, generic-only queries, two-code-point exact
  keys, unspaced scripts, smallest bucket;
- split keys and head buckets;
- directory search with UTF-8 byte order;
- decoder bounds and adversarial input;
- signature, key ID, serial replay, `notAfter`, proof mismatch;
- the backoff sequence;
- `retired` versus a 404.

**Builder tests:**

- deterministic output;
- gate failures;
- acceptance queries through the TypeScript decoder.

**Browser checks** (hidden, HTTPS fixture, Chrome and Firefox):

- nothing is requested before consent; then the exact files;
- coordinates and links make no request;
- a 429 with and without CORS, a 404 manifest, a bad signature, an expired
  manifest and a split key all keep local results;
- turning online search off clears the cache and stops requests;
- the offline pack install, then an offline search;
- the captured Origin header matches the privacy text.

## Owner decisions

- The data organization and repository names, and moving the builder out of
  `map-server`.
- Signing: offline Ed25519 with a bundled verifier, raising Chrome's minimum
  to 137 instead, or the simpler build-pinned data root.
- Accepting the privacy boundary: GitHub sees IP addresses and the start of
  typed words, and Firefox installations are linkable by origin.
- Enabling the free Cloudflare Pages mirror at launch.
- Accepting reduced capability until phases 4 and 6: no name-free area
  search and no typo tolerance online.
