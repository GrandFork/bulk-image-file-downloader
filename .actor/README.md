# Bulk Image & File Downloader — ZIP, SKU & Catalog Audit

**Turn a list of public links into a ZIP of original files.** If you also have a product list, find missing photos and documents by SKU, send each supplier a short correction sheet and rebuild the delivery from the fixes.

| Your task | Choose | Bring |
|---|---|---|
| Save images, PDFs or other files in bulk | **Standard** | Direct links, a CSV, JSON rows or an Apify dataset |
| Decide which products are ready to list | **Catalog** | Supplier rows, a separate master product list and required files per product |
| Finish a previous delivery | **Retry** in Standard or **Repair** in Catalog | Your earlier result ID and the relevant retry or correction data |

## Try five files

Leave **Try five bundled files** on, leave the source fields empty and choose Standard or Catalog. The sample uses bundled files and needs no supplier credentials.

| What the sample shows | Standard | Catalog |
|---|---:|---:|
| Working links | 5 of 5 | 5 of 5 |
| Different files in the ZIP | 5 | 5 |
| Required positions satisfied | — | **5/9 (55.56%)** |
| Products ready | — | **1 of 3** |
| Simulated total for this run | $0.010 | $0.013 |

A101 has both photos and a PDF. B202 needs a manual. South never submitted C303, so all three of its files are missing. North has 5 of 6 required files and South has 0 of 3. The independent master makes that last omission visible.

**Using your own data?** Turn the sample off first. Only supply direct public HTTP or HTTPS file links you have permission to download. Product pages, logins, cookies, private hosts and links containing credentials or access tokens are unsuitable.

## Download a list

1. Choose **Standard** and **full**. Supply exactly one source. Paste one link per line in **File URLs**, paste a CSV with headers, enter an array of JSON objects or select your **Feed dataset**.
2. Tables use `url` by default. For nested data, set **URL fields** to `[{"path":"images[].url"},{"path":"documents[].url"}]`. One array expansion is allowed per path. Map a source identifier through `mapping.id` if you want your own row key in the manifest.
3. Start the run. Under **Output**, select **Summary** or **ZIP parts**. Open **Manifest** to trace each request to its file or read the reason it failed.

The same settings work as JSON input. Replace the reserved sample addresses with your own public file links.

```json
{
  "mode": "standard",
  "urls": "https://catalog.example/a-main.jpg\nhttps://catalog.example/a.pdf"
}
```

The downloader requests a repeated URL once per batch, apart from retries and redirects. It compares the original bytes by SHA-256 even when URLs differ. Identical files share one ZIP path. Each input reference stays in the manifest.

## Check a catalog

Use **Catalog** and **full**. Give the catalog a stable, unique `catalogId` for later comparisons and repairs. Keep the same `scope` for the same population, such as one region and season. Use a separate catalog ID for an unrelated collection.

1. Supply **Master CSV**, **Master rows** or **Master dataset**. Include every expected product, even those absent from the delivery. The matching fields are `supplier`, `sku` and an optional `variant`. Provide IDs as strings so `"0042"` stays intact. Values are trimmed and case-sensitive. Leave the variant blank for a base product. A single **Default supplier** can fill omissions.
2. Supply the **feed** separately. A convenient CSV header is `supplier,sku,variant,role,position,url`. Position numbers begin at 1 for each role. You can also assign roles to individual URL fields. Use **Feed mapping** and **Master mapping** for different column names. Choose a role column or role-specific fields.
3. Choose **Required files**. The **Main, gallery and manual** preset expects one main image, a different gallery image and a PDF. Other options cover single roles, both photos or all five roles including a PDF spec sheet and warranty.
4. To define your own requirements, leave the preset empty and use `rules`. A category override replaces the complete rule for that role, while other roles keep their common requirements. Change `ruleVersion` when you change your requirements.

This example requires a main image at least 600 pixels wide and one PDF. The second manual is optional. Replace the sample URLs before use.

```json
{
  "mode": "catalog",
  "catalogId": "tools-west",
  "scope": "tools",
  "ruleVersion": "1",
  "masterRows": [
    {"supplier":"North","sku":"0042"},
    {"supplier":"North","sku":"0043"}
  ],
  "rows": [
    {
      "supplier":"North",
      "sku":"0042",
      "cover":"https://catalog.example/0042.jpg",
      "documents":[{"url":"https://catalog.example/0042.pdf"}]
    }
  ],
  "fields": [
    {"path":"cover","role":"main"},
    {"path":"documents[].url","role":"manual"}
  ],
  "rules": [
    {"role":"main","required":1,"types":["image/jpeg","image/png"],"minWidth":600},
    {"role":"manual","required":1,"optional":1,"types":["application/pdf"]}
  ],
  "naming":{"folders":true,"template":"{sku}_{role}_{position}"}
}
```

A rule can set `minHeight` too. Give main and gallery rules the same `distinctGroup`, such as `"photos"`, to disallow identical files within that product. A manual can still serve several products. Position order follows the input when no explicit position is supplied. Empty array entries preserve gaps.

**Naming.** Default names work without a template. Set `folders` to organize by supplier, SKU and variant. Available fields include `{supplier}`, `{sku}`, `{variant}`, `{role}`, `{position}`, `{rowId}` and `{index}`. The Actor adds the detected extension, cleans unsafe characters and resolves collisions. Use the manifest for the final path.

## Read your results

**Coverage** is the number of usable required positions divided by all eligible required positions. Each position counts once. Optional files are excluded. Coverage is unavailable when there are no required positions.

| Product status | What it means |
|---|---|
| `ready` | All required positions passed without a blocking conflict. |
| `incomplete` | The supplier submitted the product, but at least one requirement failed or was missing. |
| `absent_from_feed` | The master lists the product and a complete feed contains no row for it. |
| `needs_review` | Resolve conflicting claims or a failed replacement. A retained good file can still count toward coverage. |
| `pending` | Processing stopped before the decision was complete. |
| `unscored` | No required position applies. |

Duplicate master keys are excluded from scoring and make affected totals provisional. If different URLs claim one position, the Actor holds the conflict for review. Unexpected products and undeclared extra positions appear as findings without a file request. A failed optional file alone cannot block readiness.

A `complete` run can still find missing files. Treat `partial` as unfinished work. If a run is `held`, check the saved result before repeating it.

| Find this output | Use it to |
|---|---|
| `summary.json`, `files.json` and `downloads.json` | Check the result ID, counts, run status, part sizes, checksums and storage warnings. |
| `repair-estimate.json` and `events.json` | Check the rebuild estimate before replacement downloads and the simulated events after delivery. |
| `part-0001.zip` and later parts | Download each standalone part. Keep its own manifest if you need to check that part separately. |
| Dataset and `manifest.csv` | Trace source row, field, array index, product, status, reason, file type, size, dimensions, checksum, duplicate, part and path where applicable. Catalog also lists missing expected positions. |
| `errors.csv`, `retry.json` and `enriched.json` | Review failures, prepare a retry and join paths back to your input. |
| `products.csv`, `suppliers.csv` and `missing.csv` | Identify blocked SKUs, compare coverage and inspect open issues. |
| `corrections-…csv` | Share only the matching supplier’s unresolved rows. The summary maps sheets to suppliers. |
| `review.html` | Filter locally by supplier, SKU, role or status. Small image previews appear when available. Documents remain file links. |
| `history.json` | Save a private record for comparison, repair and recovery. |

To use the review offline, place the HTML file, original ZIP parts and full `manifest.csv` in a new folder. Extract the delivery files from each part into that folder, preserving subfolders. Keep each part’s `manifest.csv` separate so it cannot overwrite the full manifest. Open `review.html` in a browser. Use the CSVs if your device restricts local links.

## Fix only what is missing

For a Catalog API repair, fill the blank `url` values in `retry.json` for the positions you want to update. Leave the other positions blank. For large correction sets keep each request within 1,000 edits, use distinct repair IDs and retain the source ID. For Standard retry, select the prior history store. Local runs can use the same output directory instead.

**Standard retry.** Keep your first ZIP. Use `retry.json` to identify unresolved rows, choose `retry` with the prior `sourceSnapshotId` and select its **History store**. A retry delivers newly successful files separately, retaining original row references.

**Catalog stores on Apify.** For a repair, select the original run’s key-value store and any later stores containing retained files in **Catalog stores**. Apify grants read-only access for this run. The owner’s `retry.json` includes the relevant `catalogStoreIds` when the Actor can confirm restricted access to that output. Keep this file private. If the list is absent, select those stores in Console. You can find each store under the original run’s Storage tab.

**Catalog repair.**

1. Save the original `resultId` from the summary and check the [estimated rebuild fee](#simulated-pricing) in the latest catalog summary. Give each supplier only its matching correction CSV. The Actor sends nothing automatically.
2. Ask the supplier to edit **only** `replacementUrl`. Keep headers and position IDs intact. A blank replacement leaves that issue open. Import identifier columns as text in spreadsheet software.
3. Select `repair` with the same `catalogId`, the original result ID as `sourceSnapshotId` and a new `repairId`. Enter the supplier name in **Correction supplier** and paste that sheet into **Feed CSV**. Use a distinct repair ID for each return. For JSON corrections supply the supplier, SKU, variant, role, one-based position and replacement URL in `url`.
4. Check the new summary and download the rebuilt package. New files inherit the previous folder and naming settings. For an older snapshot without naming settings, supply them on the first repair. Unchanged, available files can be reused. A failed replacement can leave the last valid file usable while the issue stays open. Missing patch rows never delete older files.

To replay a completed repair, resubmit the same repair ID and edits. Include the completed repair’s own store as well as its source stores in **Catalog stores**. The Actor verifies the saved outcome without downloading the files again. Changed edits need a new ID. To recheck unchanged URLs, use a new repair ID and specify their position IDs from the `slotId` column of the owner manifest in `refresh`. If a return is stale, use the latest correction sheet. A new full audit checks submitted URLs again, including URLs whose content may have changed.

**Compare deliveries.** Select the prior full audit’s store and the latest corrected store, if any, in **Catalog stores**. Open `comparison.csv` after a compatible full audit. The rows can show new and removed products, changed files, persistent gaps, new gaps and resolved issues. Filter the `basis` column by `previous_full` for supplier performance or `corrected` for regressions since repairs. A position can appear under both, so use the summary for totals. For example, a manual missing from both full feeds can also be a regression if it was fixed between them. A changed scope, changed rules or incomplete evidence can prevent comparisons.

## Supported files and limits

| Formats | What is checked |
|---|---|
| JPG, JPEG, PNG, WebP, GIF, BMP, TIFF, TIF, AVIF | Signature, dimensions and bounded image validation. Use single-frame, single-page files up to 25 megapixels. BMP supports uncompressed 24-bit or 32-bit RGB. |
| PDF | Header, cross-reference structure and end markers. No rendering or text extraction. |
| DOCX, XLSX, PPTX, DOC, XLS, PPT | Expected container and directory markers. Encrypted or ambiguous containers can fail. Macros are never executed. |
| CSV, TXT, JSON | UTF-8, CSV structure and JSON syntax as applicable. Use multi-column CSV and a `.txt` suffix for plain text. Ambiguous text may be rejected. |
| ZIP | Single-volume classic ZIP directory and entry boundaries, up to 4,096 entries. Stored or deflated entries only. No encryption or extraction of supplied archives. |

Checks are structural. A valid file can still contain unsafe content. Follow your normal security procedures before opening downloads. Original bytes are preserved.

| Limit | Maximum |
|---|---:|
| Entire inline input | 8.9 MB |
| Feed / master | 25,000 / 5,000 rows, up to 12 MB per normalized source |
| Submitted links before deduplication / catalog positions | 1,000 / 25,000 |
| Each original / all attempted source bytes | 25 MB / 500 MB |
| Each ZIP / all ZIPs including manifests and overhead | 100 MB / 500 MB |
| Concurrent requests / per host | 8 / 2 |
| Redirects / retries | 5 / 2 |
| Connection / attempt / transfer deadline | 10 s / 60 s / 600 s |

MB means 1,000,000 bytes. These are ceilings. Failed transfers consume capacity and ZIP overhead can leave fewer files than expected. Use the **Resource limits** field to lower limits, for example `{"concurrency":4,"perHost":1}`. Keep related products together when splitting batches and use distinct catalog IDs for independent subsets.

## Simulated pricing

**This build simulates Actor fees.** Apify may still charge for compute, storage and data transfer, including on demo runs and replays. Use `maxSimulatedUsd` to cap the simulated total in dollars. This setting cannot limit Apify platform costs.

| Event | Simulated rate |
|---|---|
| Unique file delivered | $0.002 for the first 2 MB of each file, plus $0.002 for each additional started 2 MB. A 5 MB file costs $0.006. |
| Full catalog audit | $0.001 per eligible product with a final assessment, including a confirmed absence. Pending, excluded and unscored products are free. |
| Catalog archive rebuild | $0.01 per started 10 MB of existing files retained in a changed archive after a successful repair or recovery. |

There is no start, dataset row or initial ZIP fee. Failed, skipped, duplicate and reused files incur no file fee. A repair adds no audit fee. A rebuild is free if it fails or leaves the set of available originals unchanged, even if a new URL points to an existing file. Replaying a completed repair adds no Actor fees.

**Before a repair**, open the latest catalog’s `summary.json`. Under `nextRepairEstimate`, `existingBytes` shows the size of the existing originals and `maxMicroUsd` gives the upper bound for rebuilding those files. Newly delivered files are priced separately. The Actor writes an updated `repair-estimate.json` before downloading replacements.

**After delivery**, check `rebuildBytes`, `rebuildMicroUsd` and the total `microUsd` in the new summary. Divide microdollars by 1,000,000 for USD. The Actor sums the original sizes of distinct retained files across all ZIP parts and rounds up once. ZIP overhead, new files and expired originals downloaded again during recovery do not count toward the rebuild.

| Example repair | New files | Rebuild | Simulated total |
|---|---:|---:|---:|
| Fill all four sample gaps in one repair with four distinct files of up to 2 MB each | $0.008 | $0.010 | **$0.018** |
| Retain 400 MB of originals and add one new 1 MB file | $0.002 | $0.400 | **$0.402** |

## Privacy and retention

Feed datasets, master datasets and selected history stores use read-only access. Choose resources in your own account. The Actor writes its delivery to the run dataset and key-value store. Catalog operations require restricted access on the named resources. If the access policy differs, the operation stops. Catalog operations also use a named key-value store for receipts and a request queue to coordinate updates. Review storage access in Apify Console, especially before sharing. Treat inputs, ZIPs, reports, history and access links as private.

Run files follow your Apify plan’s retention policy. Save your ZIPs, reports and history early. Named catalog records persist until deleted and may incur storage costs. To remove a catalog, stop its runs, verify the matching `gf-` named store and `-lock` queue in Storage, then remove both and any run data you no longer need. Deleting the records prevents verified replay and may require a fresh full audit.

If files expire, check the recovery estimate before retrieving anything again. Supply the matching `history.json` through **Saved history** or select its **History store** when needed. Start a separate `recover` request with the original catalog and result IDs. Leave `recoveryApproval` empty on this first request. Review the affected positions and estimate in `recovery.json`. To accept, send the same request with the value of `recovery.digest` in `recoveryApproval`. Changed recovery details require a fresh estimate.

The built-in Catalog sample has a separate catalog ID, `grandfork-bundled-sample`. Keep your own catalog ID for live data.

## Common fixes

| Finding | Next step |
|---|---|
| Missing path or ambiguous mapping | Check capitalization and headers. Map each field once. Use `images[].url` for an array of objects. |
| `html_response`, `refused`, `expired` or `credential` | Ask for a direct public file URL without sign-in, tokens or a landing page. |
| `wrong_type`, `too_small` or `duplicate_photo` | Request the specified format, dimensions or a genuinely different photo. |
| `pending` or an incomplete feed | Check limits and source stability. Let dataset writes finish before trying again. |
| Catalog is busy | Wait for the earlier operation to finish, then check its result ID and status. |

© 2026 GrandFork. All rights reserved.
