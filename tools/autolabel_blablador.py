#!/usr/bin/env python3
"""Auto-label chicken snapshots with a multimodal Blablador model (e.g. alias-code).

Needs a Blablador API token (env BLABLADOR_API_TOKEN, or --token). Requests are
sent strictly sequentially with a configurable delay to respect the rate limits
(alias-code: 40 requests / 60 s for external keys).

Usage:
    BLABLADOR_API_TOKEN=... python tools/autolabel_blablador.py \
        --images dataset/images --labels dataset/labels --previews previews
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw

PROMPT = (
    "You label a fixed camera view inside a chicken coop (night vision IR or daylight). "
    "Count every visible chicken, including partially visible birds cut off at the top edge "
    "(only part of the body visible). Do not count the same chicken twice. "
    'Return ONLY strict JSON: {"count": integer, "boxes": [[x1,y1,x2,y2], ...]} '
    "with integer coordinates in 0..1000 (x and y from top-left)."
)


def request_count(base_url, token, model, image_bytes, timeout, max_tokens):
    img_b64 = base64.b64encode(image_bytes).decode()
    body = {
        "model": model,
        "temperature": 0,
        "max_tokens": max_tokens,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": PROMPT},
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + img_b64}},
            ],
        }],
    }
    req = urllib.request.Request(
        base_url.rstrip("/") + "/v1/chat/completions",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + token},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode())
    content = data["choices"][0]["message"].get("content")
    if not content:
        raise RuntimeError("empty content (raise --max-tokens?)")
    return json.loads(content[content.find("{"):content.rfind("}") + 1])


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--images", required=True, help="directory with .jpg snapshots")
    ap.add_argument("--labels", default="labels", help="output directory for YOLO .txt labels")
    ap.add_argument("--previews", default="previews", help="output directory for annotated previews")
    ap.add_argument("--model", default="alias-qwen4-35b", help="multimodal Blablador model alias")
    ap.add_argument("--base-url", default="https://api.blablador.fz-juelich.de")
    ap.add_argument("--token", default=os.environ.get("BLABLADOR_API_TOKEN", ""))
    ap.add_argument("--delay", type=float, default=3.0, help="seconds between requests")
    ap.add_argument("--timeout", type=int, default=120)
    ap.add_argument("--max-tokens", type=int, default=3000)
    ap.add_argument("--max-size", type=int, default=1024)
    ap.add_argument("--overwrite", action="store_true", help="existing label files overwrite")
    args = ap.parse_args()

    if not args.token:
        raise SystemExit("No token: set BLABLADOR_API_TOKEN or pass --token")

    images_dir = Path(args.images)
    labels_dir = Path(args.labels)
    previews_dir = Path(args.previews)
    labels_dir.mkdir(parents=True, exist_ok=True)
    previews_dir.mkdir(parents=True, exist_ok=True)
    files = sorted(p for p in images_dir.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
    if not files:
        raise SystemExit(f"No images found in {images_dir}")

    for idx, img_path in enumerate(files):
        try:
            label_path = labels_dir / f"{img_path.stem}.txt"
            if label_path.exists() and not args.overwrite:
                print(f"[{idx + 1}/{len(files)}] {img_path.name}: übersprungen (Label existiert bereits)")
                continue
            with Image.open(img_path) as im:
                im = im.convert("RGB")
                im.thumbnail((args.max_size, args.max_size))
                buf = io.BytesIO()
                im.save(buf, format="JPEG", quality=85)
                img_bytes = buf.getvalue()
            try:
                obj = request_count(args.base_url, args.token, args.model, img_bytes, args.timeout, args.max_tokens)
            except (urllib.error.URLError, RuntimeError, ValueError, TimeoutError, OSError, json.JSONDecodeError) as err:
                print(f"{img_path.name}: ERROR {err}")
                continue
            raw_count = obj.get("count")
            if not isinstance(raw_count, int) or raw_count < 0 or raw_count > 500:
                print(f"{img_path.name}: ERROR ungültige Zählung {raw_count!r}")
                continue
            lines = []
            boxes = []
            for b in obj.get("boxes", []) if isinstance(obj.get("boxes"), list) else []:
                if not isinstance(b, (list, tuple)) or len(b) < 4:
                    continue
                try:
                    vals = [float(v) for v in b[:4]]
                except (TypeError, ValueError):
                    continue
                if not all(v == v and abs(v) != float("inf") for v in vals):
                    continue
                x1, y1, x2, y2 = [max(0.0, min(1000.0, v)) for v in vals]
                bw, bh = (x2 - x1) / 1000.0, (y2 - y1) / 1000.0
                if bw <= 0.002 or bh <= 0.002:
                    continue
                lines.append(f"0 {((x1+x2)/2000.0):.6f} {((y1+y2)/2000.0):.6f} {bw:.6f} {bh:.6f}")
                boxes.append((x1 / 1000.0, y1 / 1000.0, x2 / 1000.0, y2 / 1000.0))
            if raw_count > 0 and not lines:
                print(f"{img_path.name}: WARNUNG count={raw_count}, aber keine gültigen Boxen – Label wird nicht geschrieben")
                continue
            tmp_label = label_path.with_suffix(f".txt.tmp-{os.getpid()}")
            tmp_label.write_text("\n".join(lines) + ("\n" if lines else ""))
            tmp_label.replace(label_path)
            with Image.open(img_path) as src:
                im = src.convert("RGB")
            draw = ImageDraw.Draw(im)
            w, h = im.size
            for x1, y1, x2, y2 in boxes:
                draw.rectangle([x1 * w, y1 * h, x2 * w, y2 * h], outline=(0, 255, 0), width=6)
            im.save(previews_dir / img_path.name, quality=85)
            print(f"[{idx + 1}/{len(files)}] {img_path.name}: {len(lines)} chicken(s)")
        except Exception as err:  # noqa: BLE001
            print(f"{img_path.name}: ERROR {err}")
        finally:
            if idx + 1 < len(files):
                time.sleep(args.delay)


if __name__ == "__main__":
    main()
