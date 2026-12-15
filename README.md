# Bulk Image & File Downloader — ZIP, SKU & Catalog Audit

**GrandFork** · Apify Actor · TypeScript · Node.js 24

Download original files in bulk, organize them by SKU and check each supplier’s delivery against your product catalog. When a supplier sends corrections, reuse the verified originals and rebuild the complete package.

[Actor guide](.actor/README.md) · [Input schema](.actor/input_schema.json) · [Output schema](.actor/output_schema.json) · [Sample data](examples/) · [Rights](LICENSE)

## Five working links. Four missing files.

A supplier sends five links and every download succeeds. The catalog calls for three products, each with a main image, a gallery image and a manual. The [product list](examples/master.csv) reveals what the [supplier feed](examples/feed.csv) leaves out.

| Supplier | SKU | Main image | Gallery image | Manual | Ready |
|---|---|---|---|---|---|
| North | A101 | ✓ | ✓ | ✓ | Yes |
| North | B202 | ✓ | ✓ | Missing | No |
| South | C303 | Missing | Missing | Missing | No |

**Catalog coverage is 5 of 9.** North needs to provide one manual. South needs to supply all three files for an omitted product. The Actor prepares a separate correction sheet for each supplier. You choose when to share it.

The [four corrections](examples/repair.csv) bring the delivery to **9 of 9**. Five files carry forward, four are downloaded and all three SKUs are ready. Replaying the same completed correction returns the saved result.

## Choose a workflow

| Workflow | Input | Result |
|---|---|---|
| [Standard](examples/standard.json) | Public file links, CSV, JSON or an Apify dataset | Original files, ZIP parts, manifest and retry input |
| [Catalog](examples/catalog.json) | An independent product list, supplier feed and rules by file role | SKU readiness, supplier scorecards, missing positions and a filterable report |
| [Compare](.actor/README.md#read-your-results) | A compatible earlier snapshot and a new complete delivery | Added or removed products, changed files, new gaps and resolved issues |
| [Repair](examples/repair.json) | A prior snapshot ID and corrected positions | A combined package of verified originals and accepted replacements |
| [Recover](examples/history.json) | Catalog ID, prior result and history store | An estimate of the work needed to retrieve expired files |

### What stays traceable

- Each submitted reference has a manifest row, even when two links resolve to the same bytes.
- SHA-256 identifies exact duplicates. Identical photo files cannot fill positions that require distinct images.
- ZIP parts include a manifest. The full CSV records the file path, ZIP part, verification result and reason for a problem.
- The [North](examples/corrections/North.csv) and [South](examples/corrections/South.csv) examples show the supplier-specific format. The Actor does not send messages.

## Simulated pricing

| What you receive | Price |
| --- | --- |
| New, distinct original | $0.002 for each started 2 MB per file |
| Full catalog audit | $0.001 per eligible product with a final assessment |
| Changed repair or recovery ZIP | $0.01 for each started 10 MB of retained originals, rounded once across all parts |

There is no start or initial archive fee. The catalog summary shows the maximum rebuild fee for the next repair. Fixing the four sample gaps costs $0.008 for new files plus $0.010 for the rebuild. Replaying the same completed repair is free. See [how the estimates work](.actor/README.md#simulated-pricing).

## Source and use

The [Actor guide](.actor/README.md) explains input mapping, file types, limits, retries and recovery. The sample files use synthetic data. Use only public files you have permission to download. Keep real inputs, reports, storage links and account credentials out of GitHub.

This repository contains the source for GrandFork’s private Apify Actor. Commercial event charges are simulated in this version. Apify platform usage may still incur costs.

© 2026 GrandFork. All rights reserved. This software is proprietary. See the [proprietary notice](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
