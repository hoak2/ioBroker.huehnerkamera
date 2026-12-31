#!/usr/bin/env python3
"""Auto-label chicken snapshots with YOLO-World (open vocabulary) as a starting point.

Outputs YOLO-format label files (class 0 = chicken) and annotated preview images
for quick manual review. Boxes are only proposals - review them before training.

Usage:
    python tools/autolabel.py --images /path/to/dataset --labels /path/to/labels --previews /path/to/previews
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path

from PIL import Image, ImageDraw
from ultralytics import YOLO


def iou(a, b):
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    return inter / (area_a + area_b - inter + 1e-9)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--images", required=True, help="directory with .jpg snapshots")
    ap.add_argument("--labels", default="labels", help="output directory for YOLO .txt labels")
    ap.add_argument("--previews", default="previews", help="output directory for annotated previews")
    ap.add_argument("--model", default="yolov8s-worldv2.pt", help="YOLO-World weights")
    ap.add_argument("--prompts", default="chicken,hen,rooster", help="comma separated class prompts")
    ap.add_argument("--conf", type=float, default=0.06, help="confidence threshold (low on purpose)")
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--dedupe-iou", type=float, default=0.45)
    ap.add_argument("--overwrite", action="store_true", help="existing label files overwrite")
    args = ap.parse_args()

    images_dir = Path(args.images)
    labels_dir = Path(args.labels)
    previews_dir = Path(args.previews)
    labels_dir.mkdir(parents=True, exist_ok=True)
    previews_dir.mkdir(parents=True, exist_ok=True)

    model = YOLO(args.model)
    prompts = [p.strip() for p in args.prompts.split(",") if p.strip()]
    model.set_classes(prompts)

    files = sorted([p for p in images_dir.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png")])
    if not files:
        raise SystemExit(f"No images found in {images_dir}")

    for img_path in files:
        label_path = labels_dir / f"{img_path.stem}.txt"
        if label_path.exists() and not args.overwrite:
            print(f"{img_path.name}: übersprungen (Label existiert bereits, --overwrite zum Ersetzen)")
            continue
        try:
            result = model.predict(str(img_path), imgsz=args.imgsz, conf=args.conf, verbose=False)[0]
            img_w, img_h = result.orig_shape[1], result.orig_shape[0]
            candidates = []
            for box in result.boxes:
                xyxy = [float(v) for v in box.xyxy[0]]
                score = float(box.conf)
                candidates.append((score, xyxy))
            candidates.sort(key=lambda c: c[0], reverse=True)
            kept = []
            for score, xyxy in candidates:
                if any(iou(xyxy, other) > args.dedupe_iou for _, other in kept):
                    continue
                kept.append((score, xyxy))

            lines = []
            valid_boxes = []
            for score, (x1, y1, x2, y2) in kept:
                x1c, x2c = max(0.0, min(float(img_w), x1)), max(0.0, min(float(img_w), x2))
                y1c, y2c = max(0.0, min(float(img_h), y1)), max(0.0, min(float(img_h), y2))
                w, h = x2c - x1c, y2c - y1c
                if w < 2 or h < 2:
                    continue
                cx = (x1c + x2c) / 2.0 / img_w
                cy = (y1c + y2c) / 2.0 / img_h
                lines.append(f"0 {cx:.6f} {cy:.6f} {w / img_w:.6f} {h / img_h:.6f}")
                valid_boxes.append((x1c, y1c, x2c, y2c))

            tmp_label = label_path.with_suffix(f".txt.tmp-{os.getpid()}")
            tmp_label.write_text("\n".join(lines) + ("\n" if lines else ""))
            tmp_label.replace(label_path)

            with Image.open(img_path) as src:
                im = src.convert("RGB")
            draw = ImageDraw.Draw(im)
            for x1, y1, x2, y2 in valid_boxes:
                draw.rectangle([x1, y1, x2, y2], outline=(0, 255, 0), width=4)
            im.save(previews_dir / img_path.name)

            print(f"{img_path.name}: {len(lines)} chicken(s)")
        except Exception as err:  # noqa: BLE001
            print(f"{img_path.name}: ERROR {err}")


if __name__ == "__main__":
    main()
