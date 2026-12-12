"""Regression tests for composed PDF rotation and deskew."""
import math
from pathlib import Path
import tempfile
import unittest

import pymupdf
from PIL import Image, ImageDraw

from workers.worker import cleanup, scan_corrections


class DeskewTest(unittest.TestCase):
    def test_composes_clockwise_page_rotation_and_counterclockwise_deskew(self):
        for original_rotation, user_turn, deskew in [(0, 90, 4), (90, 0, -5), (90, 180, 2), (270, 90, -4)]:
            with self.subTest(original_rotation=original_rotation, user_turn=user_turn, deskew=deskew):
                with tempfile.TemporaryDirectory() as scratch:
                    source = Path(scratch) / "input.pdf"
                    output = Path(scratch) / "result.pdf"
                    with pymupdf.open() as doc:
                        page = doc.new_page(width=360, height=540)
                        page.insert_text((72, 112), "Directional text", fontsize=24)
                        page.set_cropbox(pymupdf.Rect(36, 36, 330, 500))
                        page.set_rotation(original_rotation)
                        doc.save(source)
                    cleanup(source, output, [{"page": 0, "rotate": user_turn, "deskew": deskew, "remove": False}])
                    with pymupdf.open(output) as doc:
                        page = doc[0]
                        turn = (original_rotation + user_turn) % 360
                        expected_size = (464, 294) if turn in (90, 270) else (294, 464)
                        self.assertEqual((page.rect.width, page.rect.height), expected_size)
                        self.assertEqual(page.get_text().strip(), "Directional text")
                        direction = page.get_text("dict")["blocks"][0]["lines"][0]["dir"]
                        expected = math.radians(turn - deskew)
                        self.assertAlmostEqual(direction[0], math.cos(expected), delta=.003)
                        self.assertAlmostEqual(direction[1], math.sin(expected), delta=.003)

    def test_estimates_deskew_after_quarter_turn(self):
        image = Image.new("L", (700, 900), 255)
        draw = ImageDraw.Draw(image)
        for row in range(100, 780, 27):
            draw.rectangle((90, row, 560, row + 5), fill=0)
        sideways = image.rotate(4, fillcolor=255).rotate(-90, expand=True)
        turn, correction = scan_corrections(sideways, 270)
        self.assertEqual(turn, 270)
        self.assertAlmostEqual(correction, -4, delta=1)


if __name__ == "__main__":
    unittest.main()
