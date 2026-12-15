[![GrandFork · Bulk Image & File Downloader. Save original files in ZIPs and check every SKU against your product catalog.](docs/assets/downloader.png)](.actor/README.md)

<p align="center">
  <a href="https://raw.githubusercontent.com/GrandFork/bulk-image-file-downloader/main/docs/assets/catalog-sample.zip"><img width="220" src="docs/assets/sample-button.png" alt="Download the sample ZIP"></a>
</p>

<p align="center">
  <a href=".actor/README.md"><strong>Apify guide</strong></a>
  &nbsp;·&nbsp; <a href="examples/catalog.json">Sample input</a>
  &nbsp;·&nbsp; <a href="#pricing">Pricing</a>
</p>

## All five links worked. Which four files are missing?

Your store requires a main photo, a gallery photo and a manual for every SKU. The bundled demo downloads all five files in the [supplier feed](examples/feed.csv). Compare the delivery with the [three products on the master list](examples/master.csv) and **only one is ready to list**.

[![A101 has two photos and a manual. B202 lacks a manual. South omitted C303 entirely. Five of nine required files are present.](docs/assets/catalog-coverage.png)](https://raw.githubusercontent.com/GrandFork/bulk-image-file-downloader/main/docs/assets/catalog-sample.zip)

**Explore the sample offline.** Extract the [sample ZIP](https://raw.githubusercontent.com/GrandFork/bulk-image-file-downloader/main/docs/assets/catalog-sample.zip) and open `review.html`. Search for SKU `B202` to see its missing manual. Choose **Clear filters**, then select **South**. The audit flags three missing files for a product that never appeared in the feed.

| Supplier | Coverage | Ask for | Example return |
| --- | ---: | --- | --- |
| North | **5/6** | B202 manual | [One correction](examples/corrections/North.csv) |
| South | **0/3** | C303 main photo, gallery photo and manual | [Three corrections](examples/corrections/South.csv) |

## Pick a starting point

Use **Standard** for a ZIP of original files. Choose **Catalog** to check whether each product has everything you need, organize files by SKU and track fixes across deliveries.

| Your task | Input | Open first |
| --- | --- | --- |
| [Download a list](.actor/README.md#download-a-list) | Direct links, CSV, JSON or an Apify dataset | `part-0001.zip` and `manifest.csv` |
| [Audit a catalog](.actor/README.md#check-a-catalog) | Supplier feed, independent master and file requirements | `products.csv` and `suppliers.csv` |
| [Repair a delivery](.actor/README.md#repair-a-catalog) | Previous result and the corrected positions | Rebuilt ZIP parts and `summary.json` |
| [Compare supplier deliveries](.actor/README.md#compare-deliveries) | A new full audit and compatible earlier results | `comparison.csv` |
| [Recover expired files](.actor/README.md#recover-expired-files) | Saved catalog history and result ID | `recovery.json` before approving retrieval |

### Try the bundled catalog

Paste this into the Actor’s JSON input. The bundled data needs no supplier account. The hosted Catalog sample costs **$0.013** at the [event rates](#pricing) below. You can also inspect the sample ZIP above without running the Actor.

```json
{
  "mode": "catalog",
  "operation": "full",
  "demo": true
}
```

Open **Output → Manifest → Catalog positions**. A101 has all three files. C303 has three missing positions, even though its supplier submitted no links. Use **All evidence** for the source row, field path, checksum and ZIP location of each accepted file.

### Use your own dataset

Turn off **Try five bundled files**. If your scraper stores photos in `images[].url` and a PDF in `manualUrl`, replace the dataset ID below and run in Standard mode.

```json
{
  "mode": "standard",
  "demo": false,
  "datasetId": "YOUR_DATASET_ID",
  "fields": [
    {"path": "images[].url"},
    {"path": "manualUrl"}
  ]
}
```

Repeated links share a request within a batch, apart from redirects and retries. Different links with identical content share one file in the ZIP. The manifest preserves each reference. To see the distinction in the code, follow [field mapping](src/input/mapping.ts), [file verification](src/files/inspect.ts) and [ZIP verification](src/delivery/verify.ts).

[Input schema](.actor/input_schema.json) · [Output schema](.actor/output_schema.json) · [Dataset views](.actor/dataset_schema.json) · [Catalog example](examples/catalog.json)

## From four corrections to a complete ZIP

Give each supplier its own correction sheet. The Actor prepares the files and you choose how to share them. Ask suppliers to fill only `replacementUrl`. To combine returns into one repair, fill the matching `url` fields in the original `retry.json` and submit that request once.

![The repaired catalog keeps five verified files, adds four new ones and brings all three products to nine of nine required positions.](docs/assets/catalog-repair.png)

**What if the manual disappears again?** After the next full audit, filter `comparison.csv` by SKU `B202`. A manual missing from both original supplier feeds is a `persistent` gap. If you restored it between feeds, it also appears as a `regression` against the corrected catalog.

[See the four edits](examples/repair.csv) · [Repair request](examples/repair.json) · [Replay and storage access](.actor/README.md#repair-a-catalog)

## Pricing

| Event | Rate |
| --- | --- |
| Unique file | $0.002 for the first 2 MB of a new, distinct original |
| Additional 2 MB | $0.002 for each additional started 2 MB of that file |
| Product assessment | $0.001 per eligible product in a full audit |
| Archive rebuild | $0.01 per started 10 MB of existing originals retained in a changed repair or recovery |

A single repair of the four sample gaps costs **$0.018**. Four small new files cost $0.008 and the retained files cost $0.010 to rebuild. All ZIP parts share one rebuild calculation. The initial ZIP, duplicate files and an identical completed repair replay add no Actor fees.

Check the [estimate and billing guide](.actor/README.md#pricing) before a large repair. The JSON examples under [examples](examples/) use reserved `catalog.example` addresses and placeholder IDs. Replace them before a live request.

---

Maintained by [GrandFork](https://github.com/GrandFork) · [Proprietary source, all rights reserved](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Use only public files you have permission to download. Keep real feeds, credentials, reports and private storage links out of public issues.
