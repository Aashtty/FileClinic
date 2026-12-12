"""Regenerate fictional samples from geometry and system fonts."""
from pathlib import Path
import io
import random

import pymupdf as fitz
from PIL import Image, ImageDraw, ImageFont
from PIL.TiffImagePlugin import IFDRational

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / "samples"
SAMPLES.mkdir(exist_ok=True)

def font(size, bold=False):
    names = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans%s.ttf" % ("-Bold" if bold else ""),
        "/System/Library/Fonts/Supplemental/Arial%s.ttf" % (" Bold" if bold else ""),
    ]
    for name in names:
        if Path(name).is_file():
            return ImageFont.truetype(name, size)
    return ImageFont.load_default(size=size)

def scan(title, subtitle, rows, seed=9):
    rng = random.Random(seed)
    image = Image.new("RGB", (1500, 1950))
    texture = bytes(rng.choices([240, 241, 242, 243, 244, 245, 246, 247, 248, 249], k=image.width * image.height))
    image = Image.frombytes("L", image.size, texture).convert("RGB")
    draw = ImageDraw.Draw(image)
    draw.rectangle((71, 70, 1427, 1878), outline="#9a9b91", width=3)
    draw.rectangle((101, 118, 1395, 151), fill="#263d34")
    draw.text((111, 213), title, font=font(72, True), fill="#172822")
    draw.text((116, 310), subtitle, font=font(33), fill="#38423b")
    draw.line((116, 383, 1384, 383), fill="#7d8b80", width=3)
    for index, (label, value) in enumerate(rows):
        y = 466 + index * 207
        draw.text((117, y), label.upper(), font=font(26, True), fill="#40544a")
        draw.text((120, y + 53), value, font=font(43), fill="#212c25")
        draw.line((116, y + 134, 1384, y + 134), fill="#9daba2", width=2)
    draw.text((116, 1765), "FICTIONAL RECORD  /  FILECLINIC SAMPLE", font=font(24, True), fill="#586359")
    return image

def put(document, image, rotate=0):
    page = document.new_page(width=612, height=792)
    stream = io.BytesIO()
    image.save(stream, "PNG")
    page.insert_image(page.rect, stream=stream.getvalue())
    page.set_rotation(rotate)

def save(document, name):
    document.save(SAMPLES / name, garbage=4, deflate=True, deflate_images=True, use_objstms=1)

with fitz.open() as harbor:
    put(harbor, scan("Harbor Workshop", "Application for tool library membership", [
        ("Applicant", "Rowan Willow"), ("Program", "Harbor Community Workshop"),
        ("Membership", "Tool library and Saturday orientation"), ("Application ID", "HARBOR-042"),
        ("Submitted", "12 December 2026"),
    ]))
    put(harbor, scan("Workshop checklist", "Harbor membership  /  supplemental page", [
        ("Required", "Safety orientation and visitor badge"), ("Workshop", "Woodworking and hand tools"),
        ("Access", "Saturday morning appointment"), ("Reference", "HARBOR-042"),
    ], seed=42))
    harbor.set_metadata({"title": "Harbor Workshop Membership", "author": "FileClinic fixture generator"})
    save(harbor, "harbor-application-scan.pdf")

with fitz.open() as private:
    page = private.new_page(width=612, height=792)
    page.draw_rect(page.rect + (24, 24, -24, -24), color=(.24, .35, .3))
    page.insert_text((54, 91), "Field Service Form", fontsize=31, fontname="hebo", color=(.12, .2, .16))
    page.insert_text((55, 121), "FICTIONAL WORK ORDER  /  7B", fontsize=12)
    for index, line in enumerate([
        "Name: Morgan Vale", "Delivery address: 147 Willow Lane", "Phone: (202) 555-0143",
        "Email: morgan.vale@example.invalid", "ID: VALE-4817", "Equipment: Garden weather station",
        "Status: Intake complete",
    ]):
        baseline = 186 + index * 55
        page.insert_text((54, baseline), line, fontsize=19)
        page.draw_line((54, baseline + 16), (558, baseline + 16), color=(.78, .82, .8))
    private.set_metadata({"title": "Field Service Form", "author": "Morgan Vale", "subject": "VALE-4817"})
    save(private, "field-service-form.pdf")

with fitz.open() as scans:
    source = scan("Workshop Intake", "Page 1  /  inventory and notes", [("Location", "Juniper Room"), ("Inventory", "Two rulers and a spirit level"), ("Check", "Materials recorded and labeled")])
    crooked = source.rotate(4, resample=Image.Resampling.BICUBIC, fillcolor=(246, 246, 246))
    put(scans, crooked)
    put(scans, scan("Tool Schedule", "Page 2  /  upcoming inspection", [("Next review", "Hand tools and workbench"), ("Time", "Monday at noon")], seed=32), rotate=90)
    put(scans, crooked)
    scans.new_page(width=612, height=792)
    save(scans, "workshop-scans.pdf")

with fitz.open() as dense:
    page = dense.new_page(width=612, height=792)
    page.insert_text((53, 62), "Reference Catalog  /  Aster Workshop", fontsize=24, fontname="hebo")
    for index in range(53):
        page.insert_text((53, 99 + index * 12), "%03d  %s  %s" % (
            index + 1, ("Metric gauge", "Joinery template", "Laminated reference", "Spacing card")[index % 4],
            random.Random(index).randint(1000000, 9999999),
        ), fontsize=8.5)
    save(dense, "dense-reference.pdf")

def card(title, index, main):
    image = Image.new("RGB", (1050, 780), "#e5e9dc")
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((46, 46, 1004, 731), radius=26, fill="#f8f7ef", outline="#c4cdb9", width=3)
    draw.rectangle((83, 92, 964, 145), fill=main)
    draw.text((100, 102), "NORTH RIVER FIELD STATION", fill="#fffef5", font=font(24, True))
    draw.text((101, 205), title, fill="#212d23", font=font(67, True))
    draw.text((105, 326), "Fictional observation log  /  " + index, fill="#3e4e40", font=font(31))
    for row, detail in enumerate(["Overcast skies, diffuse light", "Water level within the seasonal range", "Next reading scheduled for Friday"]):
        y = 410 + row * 71
        draw.text((108, y), detail, fill="#334239", font=font(27))
        draw.line((102, y + 42, 940, y + 42), fill="#ccd3c4", width=2)
    return image

def sample_exif(orientation=1):
    exif = Image.Exif()
    exif[274] = orientation
    exif[271] = "Fictional North River Camera"
    exif[315] = "FileClinic Sample"
    exif[34853] = {1: "N", 2: (IFDRational(0), IFDRational(0), IFDRational(0)),
                   3: "E", 4: (IFDRational(0), IFDRational(0), IFDRational(0))}
    return exif

card("River notes", "01", "#446544").transpose(Image.Transpose.ROTATE_90).save(SAMPLES / "river-notes-01.jpg", quality=92, exif=sample_exif(6))
card("Shoreline notes", "02", "#4d655f").save(SAMPLES / "river-notes-02.png", optimize=True)
card("Station notes", "03", "#5d5f79").save(SAMPLES / "river-notes-03.webp", quality=92)
for index in range(1, 11):
    card("Archive card %02d" % index, "%02d" % index, "#456049").save(
        SAMPLES / ("archive-card-%d.jpg" % index), quality=92, exif=sample_exif())
