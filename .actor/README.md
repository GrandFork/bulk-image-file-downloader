**All five links downloaded. Why is only one product ready to list?** A supplier can send two photos and forget the manual. Another can skip a product entirely. Download original images and files in ZIPs, check every SKU against your product list and give each supplier a sheet of the gaps they can fix.

![North supplied all three files for A101 and both photos for B202. South omitted C303. The catalog has five of nine required files.](https://raw.githubusercontent.com/GrandFork/bulk-image-file-downloader/main/docs/assets/catalog-coverage.png)

**[Download the sample ZIP](https://raw.githubusercontent.com/GrandFork/bulk-image-file-downloader/main/docs/assets/catalog-sample.zip)** · [View the product list](https://github.com/GrandFork/bulk-image-file-downloader/blob/main/examples/master.csv) · [See the supplier feed](https://github.com/GrandFork/bulk-image-file-downloader/blob/main/examples/feed.csv)

## Try five files

Extract the sample ZIP and open `review.html` to explore the results without starting a run. To try it on Apify, leave **Try five bundled files** on and the source fields empty. Pick a mode and start the run. The hosted sample uses the same [event rates](#pricing) as your own files.

| Sample result | Standard | Catalog |
| --- | ---: | ---: |
| Working links | 5 of 5 | 5 of 5 |
| Unique files in the ZIP | 5 | 5 |
| Required files present | — | **5/9 (55.56%)** |
| Products ready | — | **1 of 3** |
| Actor fees | **$0.010** | **$0.013** |

**In Catalog mode**, open **Output → Manifest** and choose **Catalog positions**. Look up B202 to find one missing PDF. Then look for South. C303 appears with three missing files because the master lists it even though the supplier feed has no row for it.

| What do you need? | Start here |
| --- | --- |
| A ZIP of images, PDFs or other files | [Download a list](#download-a-list) |
| A list of products you can publish | [Check a catalog](#check-a-catalog) |
| A supplier’s missing files | [Repair a catalog](#repair-a-catalog) |
| Changes since last week’s delivery | [Compare deliveries](#compare-deliveries) |

## Download a list

1. Turn off **Try five bundled files**. Choose **Standard** and `full`.
2. Supply one source. Paste a link per line in **File URLs**, paste **Feed CSV** with a header, enter JSON objects in **Feed rows** or select a **Feed dataset**.
3. Start the run. Open **Output → ZIP parts** for the files, **Summary** for counts and **Manifest** to trace each request to its file or failure reason.

Paste this into the JSON editor to download a sample photo and manual from GrandFork’s repository. The two files cost **$0.004** at the listed rates. Replace them with direct public HTTP or HTTPS file links you have permission to download. Product pages, private hosts and links requiring sign-in, cookies or access tokens are unsuitable.

```json
{
  "mode": "standard",
  "demo": false,
  "urls": "https://raw.githubusercontent.com/GrandFork/bulk-image-file-downloader/main/examples/files/a-main.jpg\nhttps://raw.githubusercontent.com/GrandFork/bulk-image-file-downloader/main/examples/files/a.pdf"
}
```

### Map your file links

| Your data | What to enter |
| --- | --- |
| CSV with a `url` column | Leave **URL fields** empty. |
| A column called `image_url` | Set **URL fields** to `[{"path":"image_url"}]`. |
| Two lists of objects inside each row | Use `[{"path":"images[].url"},{"path":"documents[].url"}]`. Each path can expand one array. |
| A source ID called `itemCode` | Set **Feed mapping** to `{"id":"itemCode"}`. Look for `userId` in the manifest. |

The Actor requests a repeated URL once within a batch, apart from retries and redirects. It compares the original bytes by SHA-256. Even when two URLs point to the same file, the ZIP stores one copy and the manifest keeps both references.

## Check a catalog

Select **Catalog** and `full`. Turn the bundled example off. Use a stable **Catalog ID** for a product collection and a consistent **Scope** for the group you compare, such as a region and season. Give unrelated collections separate IDs.

### 1. List every expected SKU

Choose **Master CSV**, **Master rows** or **Master dataset**. Include products a supplier might leave out. Match on `supplier`, `sku` and optional `variant`. Use strings to preserve leading zeros like `"0042"`. Matching trims spaces and respects case. Leave the variant blank for a base product. For a single supplier, **Default supplier** can fill missing names.

### 2. Add the supplier feed

Supply the feed separately. For one link per row, use the following columns. A position starts at 1 within each role.

```csv
supplier,sku,variant,role,position,url
North,0042,,main,1,https://catalog.example/0042.jpg
North,0042,,manual,1,https://catalog.example/0042.pdf
```

Replace the example addresses with your links. Use **Feed mapping** and **Master mapping** if the column names differ. For multiple links per row, assign a role to each URL field instead of mapping a role column.

### 3. Set the requirements

Under **Required files**, choose **Main, gallery and manual** for two distinct photos and a PDF. Other presets cover individual roles, both photos or all five roles with a PDF spec sheet and warranty.

For custom requirements, leave the preset empty. This example requires a main image at least 600 pixels wide and one PDF. A second manual is optional. The master includes `0043` so its absence is visible. Replace the sample URLs before running.

```json
{
  "mode": "catalog",
  "demo": false,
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

- **Photo requirements.** Set `minHeight` or `minWidth`. Use the same `distinctGroup` on main and gallery rules to require different files for that product. A manual can still serve several products.
- **Category overrides.** Replace the entire rule for a role within a category. Other roles keep their common requirements. Update `ruleVersion` when requirements change.
- **Position order.** Without explicit positions the Actor follows input order. Empty array entries preserve gaps.
- **File naming.** The example produces paths such as `North/0042/0042_main_1.jpg`. Enable `folders` to group by supplier, SKU and variant. Templates support `{supplier}`, `{sku}`, `{variant}`, `{role}`, `{position}`, `{rowId}` and `{index}`. The Actor supplies default names, appends the detected extension, cleans unsafe characters and resolves collisions. Check the manifest for the final path.

## Read your results

**A complete run can still find missing files.** Check `summary.json` first. A `partial` result means work remains. If the result is `held`, read the warning and check the saved result before retrying.

Open `suppliers.csv` to compare coverage. In the sample, North supplied **5 of 6** required files and South supplied **0 of 3**. Coverage counts usable required positions once each, divided by all eligible required positions. Optional files stay outside that calculation. Coverage is unavailable if there are no requirements.

| In `products.csv` | What to do |
| --- | --- |
| `ready` | All required positions passed without a blocking conflict. |
| `incomplete` | Request the missing or invalid files for a submitted product. |
| `absent_from_feed` | Ask for the entire product. It appears in the master and has no row in the complete feed. |
| `needs_review` | Resolve competing claims or a failed replacement. A retained valid file can still count toward coverage. |
| `pending` | Finish processing before relying on the product decision. |
| `unscored` | Check whether the product needs a required role. None applies. |

Duplicate master keys are excluded from scoring and make affected totals provisional. Different URLs claiming one position require review. Unexpected products and undeclared extra positions appear as findings without a download request. A failed optional file alone cannot block readiness.

### Find a file or report

Open the run’s **Storage → Key-value store** for the full set of records.

| File or view | Use it to |
| --- | --- |
| `summary.json`, `files.json`, `downloads.json` | Check the result ID, counts, status, part sizes, checksums and storage warnings. |
| `part-0001.zip` and later parts | Download each standalone ZIP with its own manifest. |
| Dataset and `manifest.csv` | Trace a source row, field, array index and SKU to a status, reason, file type, size, dimensions, checksum, duplicate, part and path where applicable. Catalog includes missing positions. |
| `errors.csv`, `retry.json`, `enriched.json` | Investigate failures, prepare a retry and join file paths back to your rows. |
| `products.csv`, `suppliers.csv`, `missing.csv` | Identify blocked products, compare suppliers and find open issues. |
| `corrections-….csv` | Send each supplier only its unresolved positions. The summary maps filenames to suppliers. |
| `comparison.csv`, `history.json` | Check what changed and save a private snapshot for later comparisons, repairs or recovery. |
| `repair-estimate.json`, `events.json` | Check the rebuild estimate and review the events recorded after delivery. |

**Review offline.** Save `review.html`, the full `manifest.csv` and all ZIP parts in a new folder. Extract the original files there, keeping the folder structure. Keep each part’s manifest separate so it cannot overwrite the full one. Open `review.html` to filter by supplier, SKU, role or status. Images have small previews where available. Documents appear as file links. Use the CSVs if your device restricts local links.

## Repair a catalog

![Five verified originals carry forward. Four new files bring the corrected delivery to nine of nine required files and three ready products.](https://raw.githubusercontent.com/GrandFork/bulk-image-file-downloader/main/docs/assets/catalog-repair.png)

In the sample, [North returns one manual](https://github.com/GrandFork/bulk-image-file-downloader/blob/main/examples/corrections/North.csv) and [South returns three files](https://github.com/GrandFork/bulk-image-file-downloader/blob/main/examples/corrections/South.csv). Use the sheets from your own run because position IDs belong to a specific snapshot.

1. **Check the estimate.** Save the original `resultId` and review the [maximum rebuild fee](#pricing) in the latest catalog summary.
2. **Collect corrections.** Give each supplier only its matching CSV. The Actor sends nothing automatically. Ask them to change only `replacementUrl`. Keep headers and position IDs intact. Import identifier columns as text. A blank replacement leaves the issue open.
3. **Choose the source.** Select `repair`, keep the same `catalogId`, enter the original result ID as `sourceSnapshotId` and choose a new `repairId`. Under **Catalog stores**, select the original run’s key-value store and later stores holding retained files.
4. **Submit the fixes.** For one sheet, enter **Correction supplier** and paste the CSV into **Feed CSV**. For one combined repair, fill the matching `url` fields in the original `retry.json` and submit it as JSON. Leave other URLs blank. Each correction identifies supplier, SKU, variant, role and one-based position.
5. **Verify the result.** Check the new summary and download the rebuilt ZIP parts. The Actor reuses available unchanged files. New files inherit the existing naming settings. Supply them on the first repair if an older snapshot has none. A failed replacement can leave the last good file usable while the issue stays open. Omitting a row never deletes an earlier file.

Keep requests within 1,000 edits. For separate returns, retain the source ID and give each request a distinct repair ID. Combining compatible returns can avoid paying for multiple rebuilds.

### Retry and replay

| Situation | Next step |
| --- | --- |
| Repeat a completed repair | Resubmit the same repair ID and edits. Include the completed repair’s store and its sources. The Actor verifies the saved result without fetching the files again. |
| An earlier repair paused at the fee limit | Review its summary. For a budget hold, include the staged run’s store, keep the same edits and repair ID, and raise the limit to cover the combined delivery. |
| A supplier updated a file at the same URL | Supply the row again with a new repair ID. Add its `slotId` from the manifest to `refresh`. |
| The return is stale | Use the latest correction sheet. A new full audit rechecks all submitted URLs. |
| Standard download failed | Keep the first ZIP. Check `retry.json`, choose `retry`, enter the previous result ID in `sourceSnapshotId` and select its **History store**. Newly successful files arrive separately with their original row references. |

Hosted catalog operations use read-only access to the prior stores you select. Find each under the corresponding run’s **Storage** tab. If restricted output access is confirmed, the private `retry.json` can include the relevant `catalogStoreIds`. Otherwise select the stores in Console.

## Compare deliveries

Run another full audit using the same catalog ID, scope and rules. Select the prior full audit’s store and the latest corrected store, if any, under **Catalog stores**. Open `comparison.csv` and filter the `basis` column.

| Compare against | What you can learn |
| --- | --- |
| `previous_full` | Which products were added or removed, which files changed, and which gaps are new, persistent or resolved. |
| `corrected` | Which files went missing again after a repair. |

For example, North may omit B202’s manual in two consecutive feeds even though you restored it between them. That one position can appear under both comparisons. Use the summary for totals. Changed scope, rules or incomplete evidence can prevent a comparison.

## Pricing

Apify charges by event. The first ZIP and the dataset rows have no separate fee. There is no start fee.

| Event | Rate |
| --- | --- |
| Unique file | $0.002 for the first 2 MB of each newly delivered distinct file. |
| Additional 2 MB | $0.002 for each additional started 2 MB of that file. A 5 MB file costs $0.006. |
| Product assessment | $0.001 per eligible product with a final decision on a full audit, including a confirmed absence. |
| Archive rebuild | $0.01 per started 10 MB of existing originals retained in a changed archive on a successful repair or recovery. |

Failed, skipped, duplicate and reused files incur no file fee. Pending, excluded and unscored products incur no assessment fee. Repairs have no assessment fee. A failed rebuild or one with an unchanged set of available originals has no rebuild fee. Replaying a completed repair adds no Actor fees.

| One combined repair | New files | Rebuild | Total |
| --- | ---: | ---: | ---: |
| Fill all four sample gaps with four distinct files of up to 2 MB each | $0.008 | $0.010 | **$0.018** |
| Retain 400 MB of originals and add one new 1 MB file | $0.002 | $0.400 | **$0.402** |

**Before a repair**, look for `nextRepairEstimate` in the latest `summary.json`. It lists `existingBytes` and the maximum rebuild fee in `maxMicroUsd`. Add the cost of new files separately. The Actor writes an updated `repair-estimate.json` before downloading replacements.

**After delivery**, check `rebuildBytes`, `rebuildMicroUsd` and the total `microUsd`. Divide microdollars by 1,000,000 for USD. The Actor adds up distinct retained originals across all ZIP parts and rounds up once. New files, expired originals fetched again during recovery and ZIP overhead stay out of the rebuild calculation.

Set `maxSimulatedUsd` to cap Actor fees in USD. This field applies to hosted event fees and local simulations. The lower of this ceiling and your Apify run limit applies. Separate platform or storage charges fall outside the input ceiling.

## Supported files and limits

| Formats | Checks |
| --- | --- |
| JPG, JPEG, PNG, WebP, GIF, BMP, TIFF, TIF, AVIF | Signature, dimensions and bounded image validation. Use single-frame, single-page files up to 25 megapixels. BMP supports uncompressed 24-bit or 32-bit RGB. |
| PDF | Header, cross-reference structure and end markers. No rendering or text extraction. |
| DOCX, XLSX, PPTX, DOC, XLS, PPT | Container and directory markers. Encrypted or ambiguous containers can fail. The Actor never runs macros. |
| CSV, TXT, JSON | UTF-8, CSV structure and JSON syntax as applicable. Use multi-column CSV and a `.txt` suffix for plain text. Ambiguous text may be rejected. |
| ZIP | Single-volume classic ZIP directory and entry boundaries, up to 4,096 entries. Stored or deflated entries only. No encryption or extraction of supplied archives. |

These are structural checks. The Actor preserves the original bytes. Follow your usual precautions before opening downloads.

| Limit | Maximum |
| --- | ---: |
| Entire inline input | 8.9 MB |
| Feed / master | 25,000 / 5,000 rows, up to 12 MB per normalized source |
| Submitted links before deduplication / catalog positions | 1,000 / 25,000 |
| Each original / all attempted source bytes | 25 MB / 500 MB |
| Each ZIP / all ZIPs including manifests and overhead | 100 MB / 500 MB |
| Concurrent requests / per host | 8 / 2 |
| Redirects / retries | 5 / 2 |
| Connection / attempt / transfer deadline | 10 s / 60 s / 600 s |

MB means 1,000,000 bytes. Failed transfers consume capacity and ZIP overhead can leave fewer files than expected. Use **Resource limits** to lower limits, for example `{"concurrency":4,"perHost":1}`. Keep related products together when splitting batches and use distinct catalog IDs for independent subsets.

## Recover expired files

1. Supply the matching `history.json` through **Saved history** or select its **History store** when needed.
2. Start a `recover` request using the original catalog and result IDs. Leave `recoveryApproval` empty.
3. Check the affected positions and estimated cost in `recovery.json`. To approve retrieval, repeat the request with `recovery.digest` in `recoveryApproval`. If details change, request a new estimate.

## Privacy and retention

Choose resources in your own account. Feed datasets, master datasets and selected history stores use read-only access. The Actor writes the delivery to the run dataset and key-value store. Catalog operations also use a named key-value store for receipts and a request queue to coordinate updates. The Actor stops if these named resources lack restricted access.

Keep reports, history, inputs, ZIPs and storage links private. Review access before sharing. Save your files before your plan’s retention period ends. Named catalog records persist until deleted and may incur storage costs. To remove a catalog, stop its runs, verify the matching `gf-` named store and `-lock` queue in Storage, then remove both and any run data you no longer need. Deletion prevents verified replay and may require a fresh audit.

The built-in Catalog sample uses `grandfork-bundled-sample`. Give your own catalog a different ID.

## Common fixes

| Finding | Next step |
| --- | --- |
| Missing path or ambiguous mapping | Check capitalization and headers. Map each field once. Use `images[].url` for an array of objects. |
| `html_response`, `refused`, `expired` or `credential` | Ask for a direct public URL without sign-in, tokens or a landing page. |
| `wrong_type`, `too_small` or `duplicate_photo` | Request the correct format, dimensions or a different photo. |
| `pending` or an incomplete feed | Check limits and source stability. Let dataset writes finish before trying again. |
| Catalog is busy | Wait for the earlier operation to finish, then check its result ID and status. |

[Download the sample ZIP](https://raw.githubusercontent.com/GrandFork/bulk-image-file-downloader/main/docs/assets/catalog-sample.zip) · [Browse example inputs](https://github.com/GrandFork/bulk-image-file-downloader/tree/main/examples)

© 2026 GrandFork. All rights reserved.
