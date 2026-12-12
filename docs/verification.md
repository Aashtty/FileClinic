# Verification outcomes

The fixtures use fictional records. FileClinic opens the output in a separate stage and reports individual checks, even when a processing command succeeds.

| Journey | Evidence |
| --- | --- |
| Application upload | The two-page Harbor scan began without extractable text. OCR and balanced compression produced a 571,393-byte PDF against a 2,000,000-byte limit, with extractable text on both pages. The browser test found “Harbor” in the result. [Verification JSON](sample-success.json) · [Comparison](screenshots/result.png) |
| Safe sharing | The service form exposed five suggested text regions. The selected regions passed the pixel-coverage checks. The prepared PDF had no extractable text layer and none of the supported metadata fields. |
| Messy scan cleanup | The fixture had a sideways page, a crooked page, a duplicate and a blank. The approved plan kept two pages and the sideways page became portrait. |
| Photo and format tools | An EXIF-oriented JPG was rotated and resized to a 512 px longest side. A photo exported as a one-page PDF. The second page of a multi-page PDF exported as a 1,056 × 816 px PNG. |
| Email attachment | Three reordered images produced a three-page PDF. The worker honored EXIF orientation. The app measured the attachment against the 1 MB target. |
| Batch preparation | Ten independent jobs ran through one queue. A mixed-outcome test used nine metadata cleanups and one impossible size target, then checked that the ZIP contained nine verified outputs and a failure entry. |
| Deliberately impossible target | The best approved encoding measured 1,484 bytes against a 1,000-byte limit. Output decoding passed and the overall status was **Needs review**. [Verification JSON](sample-needs-review.json) · [Comparison](screenshots/needs-review.png) |

All 21 applicable checks passed against the Compose application. The optional host-only timeout check was skipped. Docker timeout and cleanup checks passed. The suite covers signatures, a valid image near the upload cap, oversized and corrupt uploads, unsupported operation IDs, guest-session isolation, cancellation, and worker timeout and cleanup. The browser walkthrough covers upload, plan approval, OCR, result search, report download, mobile layout, theme switching and keyboard dismissal.

OCR accuracy and redaction discovery remain dependent on the source. Use the previews to check readability and confirm sensitive content manually.

The batch review browser check covered a mixed PDF and JPG run, including box placement at 150% zoom, coordinate entry, deleting a box, preserving selections when switching files, and downloading both verified outputs. A separate reviewed PDF page cleanup finished with **Goal met**. Run the check with `node scripts/check-batch-review.mjs` with Playwright Chromium available.
