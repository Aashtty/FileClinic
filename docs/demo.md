# Two-minute FileClinic demo

[Watch the captioned video](fileclinic-demo.webm). The screens and measurements come from a Docker-backed run.

Start FileClinic with `./scripts/start.sh`. The application scan fixture is `samples/harbor-application-scan.pdf`.

| Time | What to show |
| --- | --- |
| 0:00–0:18 | Drop the application scan on Workspace. Open its file health check and show the PDF signature, about 4 MB, two pages and no searchable text. |
| 0:18–0:38 | Enter “Make this scanned form searchable and fit under 2 MB” in the goal field. Keep a 2 MB limit and the Balance size and detail setting. |
| 0:38–0:52 | Review the OCR and compression steps. Point out that compression can reduce image detail, then choose **Prepare file**. |
| 0:52–1:15 | Follow the real stage events. The coordinator runs approved operations and then starts a separate verification worker. |
| 1:15–1:38 | Open the side-by-side preview and move between pages. Compare both file sizes and the text layer indicators. |
| 1:38–1:52 | Search for **Harbor** in the extracted text. Download the PDF and use the PDF viewer’s Find command to look up the same word. |
| 1:52–2:00 | Open the text or JSON verification report and show the measured bytes and searchable-page check. |

For the failure branch, choose **Sample files → Impossible size target** and run the 0.001 MB plan. The result shows **Needs review** and retains the best available encoding for inspection.
