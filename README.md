# FileClinic

FileClinic prepares PDFs and images for a specific goal. It inspects the original, proposes a fixed sequence of operations, and independently verifies the output. The workspace includes seven fictional sample workflows.

To host it online, follow the [Vercel setup](docs/vercel.md). The web app, queue, private file storage, and isolated workers all run on Vercel.

## Start it

Install Docker with Compose v2. Start or resume Docker Desktop if you use it, then run the setup script.

~~~sh
./scripts/start.sh
~~~

Open [FileClinic](http://localhost:3000) and choose **Sample files → Application scan**. The script builds both worker images and starts the Next.js web app, Node coordinator, and Redis queue. The web app binds to loopback. Run `docker compose logs -f coordinator` for stage errors and `docker compose down` when finished. The build-worker profile builds images only. The coordinator launches workers on demand.

On a different Docker setup, set `DOCKER_SOCKET` to the daemon’s local Unix socket. `CLINIC_HOST_DATA_DIR` defaults to `.clinic-data` under this workspace. Use an absolute path shared with Docker Desktop if you override it. The data directory holds guest originals, previews, and results until deletion or expiry.

## Choose a task

Choose a task first or add files and select one. The cards show accepted formats, and the plan shows the output type and size or dimensions before you run it. **Make one PDF** combines the ordered files. **Batch** applies a task separately and shows why any file is skipped.

For private details, select a suggestion or use **Draw a box** above the preview. Add the box only after checking its position. In Batch, choose **Cover private details** or **Review PDF pages**, then review each file. Each file retains its own selections when you switch between files. The run count only includes ready files.

For a first image task, choose **Sample files → Photo for a web form**. The sample is set to a 640 px longest side. Change the value, check the predicted dimensions, and choose **Resize image**.

## Available tasks

| Goal | Workflow |
| --- | --- |
| Make searchable | PDF or static image → English OCR where needed → extract text independently |
| Fit an upload limit | Set a decimal MB limit and quality floor → compare measured encodings → verify bytes |
| Share privately | Review suggested text regions, faces and location metadata → approve regions or draw your own → burn them in and verify the export |
| Fix orientation | Rotate a JPG, PNG, WebP or PDF. For PDFs, review and approve per-page rotation, straightening or removal. |
| Combine files | Drag files or use the arrow controls → build one PDF → optionally measure compression |
| Change file format | Convert JPG, PNG or WebP to another image format or to PDF. Export a specific PDF page as an image at 96, 150 or 300 DPI. |
| Resize an image | Set a longest side in pixels. The image keeps its proportions and smaller images stay at their original dimensions. |
| Batch | Save a browser-local recipe, preview one file, run independent jobs, and export a ZIP of verified files and a failure report |

The goal prompt recognizes common file requests and proposes operations from the registry. It runs without a model or API key. Batch recipes support OCR, rotation, size limits, metadata removal, image resizing, conversion, and per-file approval of redactions or PDF page changes. The batch conversion preset exports the first page of PDFs. Make page-level decisions in the workspace for the affected file.

## Limits

- PDF, PNG, JPG and static WebP. Each upload may have up to 30 MB. Each image may have up to 32 megapixels.
- Up to 10 files per submission and 40 pages in one PDF result. Animated, encrypted, unsupported and corrupt files return an explanation.
- Guest files expire after 24 hours. Delete jobs from the result page. The coordinator retains originals referenced by other jobs.
- PII, face and skew suggestions are heuristic and inspect the first 8 PDF pages. Manual review applies to every page. Browser previews have an 1,800-pixel edge limit. Download the original or result to inspect at native resolution.
- OCR checks whether text can be extracted. Recognition quality varies, including on handwritten, multilingual or noisy scans. Lossy profiles preserve decoded page size and can reduce image resolution and detail. Review small print at full size.
- Metadata and redaction checks cover supported fields, approved regions and extractable text. Redaction rebuilds a PDF using rendered pages, removing PDF text, forms and other interactive content. Review preview and verification warnings before sharing.

## Architecture

~~~mermaid
flowchart LR
    B["Browser"] --> W["Next.js web"]
    W --> C["Node job coordinator"]
    C --> Q["Redis queue"]
    Q --> C
    C --> D["Private guest workspace"]
    C --> E["Docker engine"]
    E --> P["PDF/OCR worker"]
    E --> I["Image worker"]
    P --> V["Fresh verification worker"]
    I --> V
    V --> C
~~~

The coordinator validates file signatures, operation IDs, parameter bounds and ordering. It constructs a fixed worker invocation with generated paths. Only the coordinator accesses the Docker socket and launches the two predefined images. Each stage gets a fresh, non-root worker with no network, a read-only root filesystem and read-only inputs. Workers mount only their stage input and output directories. Docker enforces CPU, memory and process limits. The coordinator terminates the worker on cancellation or after a 150-second stage timeout. Reports include decoded output checks, measurements, operation settings, versions and stage exit codes. [Docker Engine security](https://docs.docker.com/engine/security/) · [OCRmyPDF advanced features](https://ocrmypdf.readthedocs.io/en/latest/advanced.html)

Docker workers share the host kernel or the Docker Desktop VM kernel. The Docker socket grants broad daemon control to the coordinator, so Compose keeps that service off published ports. A parser or kernel flaw can exceed a container boundary. Downloads and reports are guest-session scoped. This development setup assumes a trusted local host. [Docker daemon socket security](https://docs.docker.com/engine/security/protect-access/)

## Verify and demo

~~~sh
npm ci
npm run typecheck
npm test
CLINIC_TEST_URL=http://localhost:3000/api CLINIC_TEST_OCR=1 CLINIC_TEST_DOCKER=1 npm test
~~~

- [Two-minute video](docs/fileclinic-demo.webm) · [Walkthrough](docs/demo.md)
- [Verification outcomes](docs/verification.md)
- [Desktop screenshot](docs/screenshots/workspace.png) · [Mobile screenshot](docs/screenshots/mobile-dark.png) · [Verified result](docs/screenshots/result.png) · [Photo workflow](docs/screenshots/photo-workflow.png) · [Batch review](docs/screenshots/batch-review.png) · [Redaction editor](docs/screenshots/redaction-review.png)
- [Fictional samples](samples/) · [Sample generator](scripts/make_samples.py) · [Artwork credit](docs/image-credit.md)

For UI development, run `npm run dev` in one terminal. For trusted fixture testing on the host, install `workers/requirements-pdf.txt` in a project virtual environment, ensure Tesseract is on the path, and use the following command. This opt-in mode runs worker subprocesses on the host and uses an in-memory queue when Redis is absent.

~~~sh
CLINIC_RUNNER=local CLINIC_PYTHON=.venv/bin/python PATH="$PWD/.venv/bin:$PATH" npm run api
~~~
