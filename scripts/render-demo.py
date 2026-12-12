"""Create a captioned two-minute clip from the real browser capture frames."""
import io
import os
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parents[1]
CAPTURES = ROOT / "docs/.capture"
FPS = 10
WIDTH, HEIGHT = 1280, 800
SCENES = [
    ("workspace", 10, "FileClinic", "Prepare a scanned application for a 2 MB upload."),
    ("health", 14, "Inspect the original", "The Harbor scan has two pages and no searchable text."),
    ("goal", 13, "Describe the goal", "Make the scanned form searchable and fit it under 2 MB."),
    ("plan", 15, "Approve the plan", "Add OCR, then try compression using the Balance size and detail setting."),
    ("progress", 13, "Follow the actual jobs", "Watch Docker worker stages and the separate verification step."),
    ("result", 22, "Compare the output", "Check the measured size and the searchable text on both pages."),
    ("search", 16, "Search the prepared PDF", "Find Harbor and download the JSON verification report."),
    ("failure", 17, "Review a missed target", "The best approved encoding still exceeds the 1,000-byte limit."),
]

def font(size, bold=False):
    paths = ("/System/Library/Fonts/Supplemental/Arial%s.ttf" % (" Bold" if bold else ""),
             "/usr/share/fonts/truetype/dejavu/DejaVuSans%s.ttf" % ("-Bold" if bold else ""))
    for path in paths:
        if Path(path).is_file():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size=size)

def scene(name, title, subtitle, index):
    with Image.open(CAPTURES / (name + ".png")) as image:
        screenshot = ImageOps.contain(image.convert("RGB"), (WIDTH, 735), Image.Resampling.LANCZOS)
    canvas = Image.new("RGB", (WIDTH, HEIGHT), "#121712")
    canvas.paste(screenshot, ((WIDTH - screenshot.width) // 2, 0))
    draw = ImageDraw.Draw(canvas)
    draw.line((0, 735, WIDTH, 735), fill="#3f5239", width=1)
    draw.text((28, 748), title, font=font(18, True), fill="#c6f871")
    draw.text((28, 772), subtitle, font=font(15), fill="#f1f3ec")
    draw.text((1143, 756), "%02d / %02d" % (index, len(SCENES)), font=font(16, True), fill="#a0a79b")
    return canvas

def jpeg(frame):
    data = io.BytesIO()
    frame.save(data, "JPEG", quality=96, subsampling=0)
    return data.getvalue()

def main():
    binary = os.environ.get("CLINIC_FFMPEG", "ffmpeg")
    output = ROOT / "docs/fileclinic-demo.webm"
    render = subprocess.Popen(
        [binary, "-hide_banner", "-loglevel", "error", "-y", "-r", str(FPS),
         "-f", "image2pipe", "-c:v", "mjpeg", "-i", "pipe:0", "-an",
         "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "5", "-b:v", "1500k", "-pix_fmt", "yuv420p", str(output)],
        stdin=subprocess.PIPE,
    )
    prior = None
    with render.stdin as pipe:
        for index, (name, seconds, title, subtitle) in enumerate(SCENES, start=1):
            image = scene(name, title, subtitle, index)
            still = jpeg(image)
            transition = 4 if prior else 0
            for pos in range(transition):
                pipe.write(jpeg(Image.blend(prior, image, (pos + 1) / transition)))
            for _ in range(seconds * FPS - transition):
                pipe.write(still)
            prior = image
    if render.wait():
        raise SystemExit("Video encoding failed")
    print(output)

if __name__ == "__main__":
    main()
