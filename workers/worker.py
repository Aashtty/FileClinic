"""FileClinic worker. All paths and stage names are supplied by the coordinator."""
import hashlib
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from importlib import metadata
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps, ImageStat, PngImagePlugin, UnidentifiedImageError
import PIL

try:
    import pymupdf as fitz
except ImportError:
    fitz = None

Image.MAX_IMAGE_PIXELS = 32_000_000
FORMATS = {"png": "PNG", "jpeg": "JPEG", "webp": "WEBP"}
MAX_PREVIEW_EDGE = 1800
MAX_PAGES = 40
SENSITIVE = {
    "Email address": r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b",
    "Phone number": r"(?<!\w)(?:\+?\d{1,3}[-. ]?)?(?:\(\d{2,4}\)|\d{3})[-. ]?\d{3}[-. ]?\d{4}(?!\w)",
    "Street address": r"\b\d{1,6}\s+[\w .'-]{2,45}\s(?:Road|Street|Lane|Avenue|Drive|Way|Court|Rd|St|Ave|Blvd)\b",
    "Possible name": r"(?i:(?:full name|name|applicant|customer|contact)\s*[:=]\s*)([A-Z][a-z]+(?:[-' ][A-Z][a-z]+){1,3})",
    "Identifier": r"(?i:\b(?:ID|reference|account|passport|SSN)\s*[:=#]\s*)([A-Z0-9][A-Z0-9-]{3,})",
}


class FileIssue(Exception):
    pass


def versions():
    result = {"Pillow": PIL.__version__}
    if fitz is not None:
        result["PyMuPDF"] = fitz.VersionBind
    for package in ("ocrmypdf", "opencv-python-headless"):
        try:
            result[package] = metadata.version(package)
        except metadata.PackageNotFoundError:
            pass
    if shutil.which("tesseract"):
        version = subprocess.run(["tesseract", "--version"], capture_output=True, text=True, timeout=5)
        first = version.stdout.splitlines()
        if first:
            result["Tesseract"] = first[0].removeprefix("tesseract ")
    return result


def image_rgb(image):
    if image.mode in ("RGBA", "LA") or "transparency" in image.info:
        rgba = image.convert("RGBA")
        background = Image.new("RGB", rgba.size, "white")
        background.paste(rgba, mask=rgba.getchannel("A"))
        return background
    return image.convert("RGB")


def open_image(path, kind):
    image = Image.open(path)
    if image.format != FORMATS[kind]:
        raise FileIssue("The decoded image type does not match its file signature.")
    if getattr(image, "n_frames", 1) != 1:
        raise FileIssue("Animated images are unsupported. Export a single frame and upload it again.")
    if image.width * image.height > 32_000_000:
        raise FileIssue("This image exceeds the 32 megapixel limit.")
    image.load()
    return image


def pdf_open(path):
    if fitz is None:
        raise FileIssue("The PDF worker is unavailable.")
    document = fitz.open(path)
    if not document.is_pdf or document.needs_pass or document.is_encrypted:
        document.close()
        raise FileIssue("This PDF is encrypted. Export an unlocked copy before uploading.")
    if document.is_repaired:
        document.close()
        raise FileIssue("This PDF appears damaged. Re-export it from its original app and try again.")
    if not 1 <= len(document) <= MAX_PAGES:
        document.close()
        raise FileIssue("A PDF must contain between 1 and 40 pages.")
    for page in document:
        if min(page.rect.width, page.rect.height) < 1 or max(page.rect.width, page.rect.height) > 14400:
            document.close()
            raise FileIssue("A PDF page has unsupported dimensions.")
    return document


def raster(page, dpi, edge=MAX_PREVIEW_EDGE):
    scale = min(dpi / 72, edge / max(page.rect.width, page.rect.height))
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), colorspace=fitz.csRGB, alpha=False)
    return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)


def write_preview(image, output, index):
    preview = image_rgb(image)
    preview.thumbnail((MAX_PREVIEW_EDGE, MAX_PREVIEW_EDGE))
    preview.save(output / ("page-%d.jpg" % index), quality=88, optimize=True)


def ocr_words(image):
    if not shutil.which("tesseract"):
        return None
    with tempfile.TemporaryDirectory() as scratch:
        raw = Path(scratch) / "scan.png"
        image.save(raw, dpi=(175, 175))
        try:
            extracted = subprocess.run(
                ["tesseract", str(raw), "stdout", "-l", "eng", "--psm", "11", "tsv"],
                capture_output=True, text=True, timeout=10, check=False,
            )
        except subprocess.TimeoutExpired:
            return None
    if extracted.returncode:
        return None
    words = []
    for line in extracted.stdout.splitlines()[1:]:
        fields = line.split("\t", 11)
        if len(fields) != 12 or not fields[-1].strip():
            continue
        left, top, width, height = map(int, fields[6:10])
        words.append((left, top, left + width, top + height, fields[-1], int(fields[2]), int(fields[3]), int(fields[4])))
    return words


def group_lines(words):
    groups = {}
    for x0, y0, x1, y1, word, block, paragraph, line in words:
        groups.setdefault((block, paragraph, line), []).append((x0, y0, x1, y1, word))
    return groups.values()


def regions_from_words(words, width, height, page):
    regions = []
    for line in group_lines(words):
        text = " ".join(word[4] for word in line)
        for label, pattern in SENSITIVE.items():
            for match in re.finditer(pattern, text, flags=re.IGNORECASE if label not in ("Possible name", "Identifier") else 0):
                start, stop = match.span(1 if match.lastindex else 0)
                offset = 0
                boxes = []
                for word in line:
                    end = offset + len(word[4])
                    if end > start and offset < stop:
                        boxes.append(word[:4])
                    offset = end + 1
                if not boxes:
                    continue
                x0 = max(0, min(box[0] for box in boxes) / width - .004)
                y0 = max(0, min(box[1] for box in boxes) / height - .004)
                x1 = min(1, max(box[2] for box in boxes) / width + .004)
                y1 = min(1, max(box[3] for box in boxes) / height + .004)
                if x1 <= x0 or y1 <= y0:
                    continue
                region_id = hashlib.sha256(str((page, x0, y0, x1, y1, label)).encode()).hexdigest()[:20]
                regions.append({"id": region_id, "page": page, "box": [x0, y0, x1, y1], "label": label, "text": match.group(1 if match.lastindex else 0)})
    return regions


def faces(image, page):
    try:
        import cv2
        import numpy as np
        gray = np.array(ImageOps.grayscale(image))
        cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
        rectangles = cascade.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=6, minSize=(36, 36))
        width, height = image.size
        return [
            {"id": "face-%d-%d" % (page, index), "page": page, "label": "Possible face",
             "box": [max(0, (x - w * .12) / width), max(0, (y - h * .17) / height),
                     min(1, (x + w * 1.12) / width), min(1, (y + h * 1.15) / height)]}
            for index, (x, y, w, h) in enumerate(rectangles)
        ]
    except (ImportError, AttributeError):
        return []


def scan_corrections(image, clockwise=None):
    try:
        import cv2
        import numpy as np
    except ImportError:
        return 0, 0
    sample = image.copy().convert("L")
    sample.thumbnail((700, 700))
    gray = np.asarray(sample)
    mask = ((gray < 125) * 255).astype(np.uint8)
    if not .01 < (mask > 0).mean() < .35:
        return 0, 0
    row_spread = np.var(np.sum(mask > 0, axis=1) / mask.shape[1])
    col_spread = np.var(np.sum(mask > 0, axis=0) / mask.shape[0])
    rotation = clockwise if clockwise is not None else (270 if col_spread > row_spread * 2.6 else 0)
    mask = np.rot90(mask, k=-(rotation // 90))
    height, width = mask.shape
    def score(angle):
        matrix = cv2.getRotationMatrix2D((width / 2, height / 2), float(angle), 1)
        shifted = cv2.warpAffine(mask, matrix, (width, height))
        return np.var(np.diff(np.sum(shifted > 127, axis=1).astype(float)))
    base = score(0)
    best = max(range(-7, 8), key=score)
    return rotation, best if abs(best) >= 2 and score(best) > base * 1.55 else 0


def image_metadata(image):
    result = []
    exif = image.getexif()
    if exif:
        result.append("EXIF")
        if exif.get(34853):
            result.append("GPS location")
    for key, label in (("icc_profile", "Color profile"), ("xmp", "XMP"), ("XML:com.adobe.xmp", "XMP"), ("comment", "Comment"), ("iptc", "IPTC")):
        if image.info.get(key) and label not in result:
            result.append(label)
    if getattr(image, "text", {}):
        result.append("Text fields")
    return result


def orientation(w, h):
    return "Landscape" if w > h else "Portrait" if h > w else "Square"


def inspect_pdf(path, output, detect):
    pages, candidates, texts, warnings = [], [], [], []
    duplicate_pages = {}
    with pdf_open(path) as document:
        meta = ["PDF " + label for label in ("title", "author", "subject", "keywords", "creator", "producer", "creationDate", "modDate") if document.metadata.get(label)]
        if document.get_xml_metadata():
            meta.append("XMP")
        if document.embfile_count():
            meta.append("Embedded attachments")
        metadata_text = " ".join(str(v) for v in document.metadata.values() if v) + " " + document.get_xml_metadata()
        for index, page in enumerate(document):
            text = page.get_text().strip()
            text = text[:100_000]
            texts.append(text)
            image = raster(page, 155)
            write_preview(image, output, index)
            thumb = ImageOps.grayscale(image)
            thumb.thumbnail((240, 240))
            binned = thumb.point(lambda value: 255 if value > 220 else 0)
            blank = binned.histogram()[0] <= max(2, thumb.width * thumb.height * .001)
            digest = hashlib.sha256(thumb.tobytes() + str(thumb.size).encode()).hexdigest()
            duplicate = duplicate_pages.setdefault(digest, index)
            rotate, deskew = (
                scan_corrections(image, (-page.rotation % 360) if page.rotation else None)
                if detect and not text and not blank and index < 8 else (0, 0)
            )
            page_data = {"width": round(page.rect.width, 2), "height": round(page.rect.height, 2),
                         "searchable": bool(text), "orientation": orientation(page.rect.width, page.rect.height),
                         "rotation": page.rotation, "suggestedRotation": rotate, "suggestedDeskew": deskew, "blank": blank}
            if duplicate != index and not blank:
                page_data["duplicateOf"] = duplicate
            image_info = page.get_image_info()
            if image_info:
                largest = max(image_info, key=lambda value: value["width"] * value["height"])
                box = fitz.Rect(largest["bbox"])
                if box.width > 0:
                    page_data["dpi"] = round(largest["width"] * 72 / box.width)
            pages.append(page_data)
            if detect and index < 8 and not blank:
                if text:
                    words = []
                    for *coords, word, block, line, _ in page.get_text("words"):
                        rect = fitz.Rect(coords) * page.rotation_matrix
                        words.append((*rect, word, block, 0, line))
                    candidates.extend(regions_from_words(words, page.rect.width, page.rect.height, index))
                else:
                    candidates.extend(regions_from_words(ocr_words(image) or [], image.width, image.height, index))
                candidates.extend(faces(image, index))
        if detect and len(document) > 8:
            warnings.append("Automatic region and skew suggestions cover the first 8 pages. Review the rest manually.")
    return pages, meta, candidates, texts, warnings, metadata_text


def inspect(path, kind, output, detect=False):
    if kind == "pdf":
        pages, meta, candidates, texts, warnings, metadata_text = inspect_pdf(path, output, detect)
        signature = "PDF"
    else:
        with open_image(path, kind) as raw:
            meta = image_metadata(raw)
            metadata_text = repr(raw.getexif()) + repr(getattr(raw, "text", {})) + str(raw.info.get("comment", "")) + str(raw.info.get("xmp", "")) + repr(raw.info.get("exif", ""))
            image = ImageOps.exif_transpose(raw)
            write_preview(image, output, 0)
            flags = {}
            if raw.info.get("dpi"):
                flags["dpi"] = round(raw.info["dpi"][0])
            pages = [{"width": image.width, "height": image.height, "orientation": orientation(*image.size), "searchable": False, **flags}]
            candidates = []
            if detect:
                sample = image_rgb(image)
                sample.thumbnail((MAX_PREVIEW_EDGE, MAX_PREVIEW_EDGE))
                candidates = regions_from_words(ocr_words(sample) or [], *sample.size, 0) + faces(sample, 0)
            texts, warnings = [], []
        signature = FORMATS[kind]
    count = sum(page["searchable"] for page in pages)
    result = {"format": kind, "signature": signature, "bytes": path.stat().st_size, "pageCount": len(pages), "pages": pages,
              "searchable": count > 0, "textPages": count, "metadata": meta, "regions": candidates[:100],
              "warnings": warnings, "tools": versions()}
    return result, "\n\n".join(texts)[:200_000], metadata_text


def save_pdf(document, target):
    document.save(target, garbage=4, deflate=True, deflate_images=True, deflate_fonts=True, use_objstms=1)


def add_image_page(document, image):
    source = image_rgb(image)
    width = min(612, source.width)
    height = source.height * width / source.width
    scale = min(1, 14400 / height)
    page = document.new_page(width=width * scale, height=height * scale)
    encoded = io.BytesIO()
    source.save(encoded, format="PNG")
    page.insert_image(page.rect, stream=encoded.getvalue())


def combine(paths, formats, target):
    with fitz.open() as document:
        for path, kind in zip(paths, formats):
            if kind == "pdf":
                with pdf_open(path) as source:
                    document.insert_pdf(source)
            else:
                with open_image(path, kind) as image:
                    add_image_page(document, ImageOps.exif_transpose(image))
        save_pdf(document, target)


def cleanup(source, target, fixes):
    by_page = {fix["page"]: fix for fix in fixes}
    with pdf_open(source) as original, fitz.open() as result:
        for index, page in enumerate(original):
            fix = by_page.get(index, {})
            if fix.get("remove"):
                continue
            turn = fix.get("rotate", 0)
            angle = fix.get("deskew", 0)
            rotation = (page.rotation + turn) % 360
            if angle:
                # PDF /Rotate is clockwise; show_pdf_page uses counterclockwise degrees.
                # Clear /Rotate and pass one composed angle so embedding cannot drop it.
                width, height = page.rect.width, page.rect.height
                if turn in (90, 270):
                    width, height = height, width
                page.set_rotation(0)
                out = result.new_page(width=width, height=height)
                out.show_pdf_page(out.rect, original, index, rotate=angle - rotation)
            else:
                page.set_rotation(rotation)
                result.insert_pdf(original, from_page=index, to_page=index)
        save_pdf(result, target)


def ocr(source, kind, target):
    if not shutil.which("ocrmypdf"):
        raise FileIssue("OCRmyPDF is unavailable. Start the PDF worker with Docker Compose.")
    pdf = source
    if kind != "pdf":
        pdf = Path(tempfile.gettempdir()) / "ocr-input.pdf"
        combine([source], [kind], pdf)
    result = subprocess.run(
        ["ocrmypdf", "--skip-text", "--jobs", "1", "--tesseract-timeout", "12", "--output-type", "pdf",
         "--optimize", "0", str(pdf), str(target)],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
    )
    if result.returncode:
        raise FileIssue("OCR could not read or write this PDF (exit %d). Try a clearer, unencrypted scan." % result.returncode)


def save_image(image, target, kind, quality=89, keep_metadata=False, lossless_webp=False):
    options = {}
    if kind == "jpeg":
        image = image_rgb(image)
        options = {"quality": quality, "optimize": True, "progressive": True}
    elif kind == "webp":
        options = {"quality": quality, "method": 4, "lossless": lossless_webp}
    else:
        options = {"optimize": True}
    if keep_metadata:
        if kind == "png" and getattr(image, "text", None):
            text = PngImagePlugin.PngInfo()
            for label, value in image.text.items():
                text.add_itxt(label, value)
            options["pnginfo"] = text
        if kind == "jpeg" and image.info.get("comment"):
            options["comment"] = image.info["comment"]
        for key in ("icc_profile", "exif", "xmp"):
            if image.info.get(key) and (key != "xmp" or kind == "webp"):
                options[key] = image.info[key]
    image.save(target, FORMATS[kind], **options)


def pixels(box, width, height):
    x, y, x2, y2 = box
    return (math.floor(x * width), math.floor(y * height),
            min(width - 1, math.ceil(x2 * width)), min(height - 1, math.ceil(y2 * height)))


def cover(image, selections):
    canvas = ImageDraw.Draw(image)
    for region in selections:
        canvas.rectangle(pixels(region["box"], *image.size), fill="black")


def redact(source, kind, target, regions):
    if kind == "pdf":
        with pdf_open(source) as original, fitz.open() as result:
            for idx, page in enumerate(original):
                image = raster(page, 180, 2500)
                cover(image, [region for region in regions if region["page"] == idx])
                buffer = io.BytesIO()
                image.save(buffer, format="PNG")
                out = result.new_page(width=page.rect.width, height=page.rect.height)
                out.insert_image(out.rect, stream=buffer.getvalue())
            save_pdf(result, target)
    else:
        with open_image(source, kind) as original:
            image = image_rgb(ImageOps.exif_transpose(original))
            cover(image, regions)
            image.info.clear()
            save_image(image, target, kind, quality=94)


def strip_metadata(source, kind, target):
    if kind == "pdf":
        with pdf_open(source) as document, fitz.open() as result:
            result.insert_pdf(document, links=False, annots=False, widgets=False)
            result.set_metadata({})
            save_pdf(result, target)
        return
    with open_image(source, kind) as original:
        image = ImageOps.exif_transpose(original)
        # Rebuild pixels so even Pillow's implicit metadata such as PNG text is removed.
        clean = Image.frombytes(image.mode, image.size, image.tobytes())
        if image.mode == "P":
            clean.putpalette(image.getpalette())
        if "transparency" in image.info:
            clean = image.convert("RGBA")
            clean.info.clear()
        if kind == "webp":
            clean.save(target, "WEBP", lossless=True, method=4)
        else:
            save_image(clean, target, kind, quality=97)


def compress(source, kind, target, settings):
    goal, quality = settings["limit"], settings["quality"]
    measured = [{"label": "Before compression", "bytes": source.stat().st_size}]
    variants = [(source, "Original encoding")]
    if source.stat().st_size <= goal:
        shutil.copyfile(source, target)
        return {"quality": "Existing encoding retained", "measurements": measured}
    with tempfile.TemporaryDirectory() as temporary:
        scratch = Path(temporary)
        if kind == "pdf":
            lossless = scratch / "lossless.pdf"
            with pdf_open(source) as document:
                save_pdf(document, lossless)
            variants.append((lossless, "Lossless PDF optimization"))
        elif kind == "png":
            lossless = scratch / "lossless.png"
            with open_image(source, kind) as original:
                save_image(ImageOps.exif_transpose(original), lossless, kind, keep_metadata=True)
            variants.append((lossless, "Lossless PNG optimization"))

        profiles = [("Balanced", 82, 180), ("Compact", 69, 150)]
        if quality == "lossless":
            profiles = []
        if quality == "balanced":
            profiles = profiles[:1]
        if min(path.stat().st_size for path, _ in variants) > goal:
            for label, jpeg, dpi in profiles:
                candidate = scratch / (label.lower() + "." + kind)
                if kind == "pdf":
                    with pdf_open(source) as document:
                        document.rewrite_images(dpi_threshold=dpi + 30, dpi_target=dpi, quality=jpeg, bitonal=False)
                        save_pdf(document, candidate)
                elif kind in ("jpeg", "webp"):
                    with open_image(source, kind) as original:
                        save_image(ImageOps.exif_transpose(original), candidate, kind, quality=jpeg, keep_metadata=True)
                else:
                    continue
                variants.append((candidate, label))
                if candidate.stat().st_size <= goal:
                    break
        chosen = next(((path, label) for path, label in variants if path.stat().st_size <= goal), None)
        chosen = chosen or min(variants, key=lambda variant: variant[0].stat().st_size)
        for path, label in variants[1:]:
            measured.append({"label": label, "bytes": path.stat().st_size})
        shutil.copyfile(chosen[0], target)
        descriptor = {"Balanced": "Balanced compression · images may lose detail", "Compact": "Compact compression · images may lose detail"}.get(chosen[1], chosen[1])
        return {"quality": descriptor, "measurements": measured}


def operation(input_dir, output, manifest):
    paths = [input_dir / filename for filename in manifest["files"]]
    kinds = manifest["formats"]
    settings = manifest["settings"]
    op = settings["id"]
    source, kind = paths[0], kinds[0]
    target = output / ("result." + manifest["outputFormat"])
    details = {"tools": versions(), "warnings": [], "measurements": []}
    if op == "combine":
        combine(paths, kinds, target)
        details["quality"] = "Image pixels embedded at their original resolution"
    elif op == "cleanup":
        cleanup(source, target, settings["fixes"])
        if any(fix["deskew"] for fix in settings["fixes"]):
            details["warnings"].append("Straightened pages were fitted inside their original page dimensions.")
    elif op == "ocr":
        ocr(source, kind, target)
        details["warnings"].append("The presence of a text layer does not establish OCR accuracy. Search a known word and review the result.")
    elif op == "redact":
        redact(source, kind, target, settings["regions"])
        details["quality"] = "Selected regions were painted into the pixels"
        if kind == "pdf":
            details["warnings"].append("Redaction rebuilds the PDF from rendered pages. The original text layer, forms, and attachments are removed.")
    elif op == "metadata":
        strip_metadata(source, kind, target)
        if kind == "jpeg":
            details["quality"] = "JPEG was re-encoded at high quality"
        if kind == "pdf":
            details["warnings"].append("Metadata cleanup also drops PDF attachments, annotations, links, and form widgets.")
    elif op == "rotate" and kind == "pdf":
        with pdf_open(source) as document:
            for page in document:
                page.set_rotation((page.rotation + settings["degrees"]) % 360)
            save_pdf(document, target)
    elif op in ("resize", "rotate"):
        with open_image(source, kind) as original:
            image = ImageOps.exif_transpose(original)
            if op == "rotate":
                image = image.rotate(-settings["degrees"], expand=True)
            else:
                edge = settings["maxEdge"]
                scale = min(1, edge / max(image.size))
                dimensions = tuple(max(1, math.floor(length * scale + .5)) for length in image.size)
                if dimensions != image.size:
                    if image.mode == "P":
                        image = image.convert("RGBA" if "transparency" in image.info else "RGB")
                    image = image.resize(dimensions, Image.Resampling.LANCZOS)
                else:
                    shutil.copyfile(source, target)
            if not target.exists():
                save_image(image, target, kind, quality=96, keep_metadata=True, lossless_webp=True)
        if op == "resize":
            details["quality"] = "Longest side limited to %d pixels without enlarging the image" % settings["maxEdge"]
        if kind == "jpeg" and (op == "rotate" or scale < 1):
            details["warnings"].append("JPG pixels were re-encoded at high quality.")
    elif op == "convert":
        export = settings["format"]
        if export == "pdf":
            combine([source], [kind], target)
        elif kind == "pdf":
            with pdf_open(source) as document:
                image = raster(document[settings["page"]], settings["dpi"], edge=4000)
                save_image(image, target, export)
            details["warnings"].append("Export contains only page %d as pixels, with no text layer." % (settings["page"] + 1))
        else:
            with open_image(source, kind) as image:
                save_image(ImageOps.exif_transpose(image), target, export)
        if export == "jpeg":
            details["quality"] = "JPEG compression used; transparency is flattened onto white"
        elif export == "webp":
            details["quality"] = "WebP lossy compression used"
    elif op == "compress":
        details.update(compress(source, kind, target, settings))
    else:
        raise FileIssue("This worker does not support that operation.")
    if not target.is_file() or not 0 < target.stat().st_size <= 90_000_000:
        raise FileIssue("The operation produced an empty or oversized result.")
    return details


def region_dark(image, region):
    x, y, x2, y2 = pixels(region["box"], *image.size)
    dx = max(1, int((x2 - x) * .15))
    dy = max(1, int((y2 - y) * .15))
    if x + dx >= x2 - dx or y + dy >= y2 - dy:
        return False
    content = ImageOps.grayscale(image.crop((x + dx, y + dy, x2 - dx, y2 - dy)))
    return ImageStat.Stat(content).mean[0] < 26


def verify(path, kind, output, plan):
    analysis, text, embedded = inspect(path, kind, output)
    checks = []
    warnings = []
    def check(label, passed, detail):
        checks.append({"label": label, "passed": bool(passed), "detail": detail})
    check("File opens and format matches", analysis["format"] == plan["format"], analysis["signature"] + " decoded in a separate verification stage.")
    check("Page count", analysis["pageCount"] == plan["pageCount"], "%d page(s); expected %d." % (analysis["pageCount"], plan["pageCount"]))
    dimensions = [abs(page["width"] - expected["width"]) <= 2 and abs(page["height"] - expected["height"]) <= 2
                  for page, expected in zip(analysis["pages"], plan["expectedPages"])]
    first = analysis["pages"][0]
    check("Page dimensions", len(dimensions) == plan["pageCount"] and all(dimensions),
          "First page: %g × %g %s. Checked every output page against the planned dimensions." % (first["width"], first["height"], "pt" if kind == "pdf" else "px"))
    ocr_requested = any(step["id"] == "ocr" for step in plan["steps"])
    if plan["expectText"]:
        populated = all(page["searchable"] or page.get("blank") for page in analysis["pages"])
        passed = analysis["searchable"] and (populated or not ocr_requested)
        check("Searchable text", passed, "Extractable text on %d of %d page(s). Blank pages do not require OCR." % (analysis["textPages"], analysis["pageCount"]))
    for step in plan["steps"]:
        if step["id"] == "compress":
            met = analysis["bytes"] <= step["limit"]
            check("Upload size limit", met, "%s bytes measured, %s bytes allowed." % (format(analysis["bytes"], ","), format(step["limit"], ",")))
            if not met:
                warnings.append("The size limit could not be reached at the approved quality floor. Review the smallest acceptable result or change the plan.")
        if step["id"] == "metadata":
            check("Embedded metadata", not analysis["metadata"], "No supported metadata fields detected." if not analysis["metadata"] else "Detected: " + ", ".join(analysis["metadata"]))
        if step["id"] == "redact":
            selections = step["regions"]
            covered, visible_words = [], []
            ocr_missing = False
            def crosscheck(image):
                nonlocal ocr_missing
                words = ocr_words(image)
                if words is None:
                    ocr_missing = True
                else:
                    visible_words.extend(word[4] for word in words)
            needs_ocr = {region["page"] for region in selections if region.get("text")}
            if kind == "pdf":
                with pdf_open(path) as document:
                    for page_number in sorted({region["page"] for region in selections} | needs_ocr):
                        preview = raster(document[page_number], 175, 2300)
                        covered.extend(region_dark(preview, region) for region in selections if region["page"] == page_number)
                        if page_number in needs_ocr:
                            crosscheck(preview)
            else:
                with open_image(path, kind) as raw:
                    preview = image_rgb(ImageOps.exif_transpose(raw))
                    covered.extend(region_dark(preview, region) for region in selections)
                    preview.thumbnail((2300, 2300))
                    if needs_ocr:
                        crosscheck(preview)
            check("Redaction regions", len(covered) == len(selections) and all(covered), "Pixel coverage checked for %d approved region(s)." % len(selections))
            combined = re.sub(r"\s+", " ", " ".join((text, embedded, " ".join(visible_words)))).casefold()
            remains = any(re.sub(r"\s+", " ", region["text"]).casefold() in combined for region in selections if region.get("text"))
            checked = "Checked the extractable text layer and supported metadata."
            if needs_ocr and not ocr_missing:
                checked += " OCR was also checked on affected pages."
            if ocr_missing:
                warnings.append("OCR could not cross-check visible text on some affected pages.")
            check("Selected text and metadata", not remains, checked)
            warnings.append("Review every page before sharing. Unrecognized or unselected information may remain.")
    if plan.get("unselected", 0):
        check("Remaining suggested regions", False, "%d suggested region(s) were left unredacted. Review your selections." % plan["unselected"])
    return {"passed": all(item["passed"] for item in checks), "checks": checks, "analysis": analysis, "text": text, "warnings": warnings}


def main():
    input_dir, output = Path(sys.argv[2]), Path(sys.argv[3])
    manifest = json.loads((input_dir / "manifest.json").read_text())
    mode = sys.argv[1]
    if mode == "operate":
        result = operation(input_dir, output, manifest)
    else:
        source = input_dir / manifest["files"][0]
        kind = manifest["formats"][0]
        if mode == "inspect":
            result, _, _ = inspect(source, kind, output, True)
        elif mode == "verify":
            result = verify(source, kind, output, manifest["plan"])
        else:
            raise FileIssue("Unknown worker stage.")
    (output / "result.json").write_text(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (FileIssue, Image.DecompressionBombError, UnidentifiedImageError) as issue:
        output = Path(sys.argv[3])
        public = str(issue) if isinstance(issue, FileIssue) else "This image is corrupt or exceeds the 32 megapixel limit."
        (output / "error.json").write_text(json.dumps({"error": public}))
        sys.exit(2)
    except Exception as issue:
        # Avoid logging parser messages or tracebacks containing source data.
        (Path(sys.argv[3]) / "error.json").write_text(json.dumps({"error": "The file could not be decoded or processed. It may be damaged or use an unsupported feature.", "type": type(issue).__name__}))
        sys.exit(3)
