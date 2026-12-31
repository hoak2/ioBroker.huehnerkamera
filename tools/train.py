#!/usr/bin/env python3
"""Train a small YOLO chicken detector on labeled coop snapshots and export ONNX.

Dataset: two parallel folders with the same base names:
    images/snapshot_2026-12-26_22-00-00.jpg
    labels/snapshot_2026-12-26_22-00-00.txt   (YOLO: "0 cx cy w h", empty file = no chickens)

Usage:
    python tools/train.py --images dataset --labels labels --output dist/model.onnx
"""
from __future__ import annotations

import argparse
import os
import random
import shutil
from pathlib import Path

import yaml
from ultralytics import YOLO


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--images", required=True, help="directory with images")
    ap.add_argument("--labels", required=True, help="directory with YOLO label .txt files")
    ap.add_argument("--workdir", default="training_data", help="working directory for split dataset")
    ap.add_argument("--output", default="dist/model.onnx", help="output ONNX path")
    ap.add_argument("--model", default="yolo11n.pt", help="base weights")
    ap.add_argument("--epochs", type=int, default=80)
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--batch", type=int, default=4, help="low-RAM default (raise if enough memory)")
    ap.add_argument("--workers", type=int, default=1, help="dataloader workers (low-RAM default)")
    ap.add_argument("--val-ratio", type=float, default=0.2)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--device", default=None, help="e.g. cpu, 0 (default: auto)")
    ap.add_argument("--patience", type=int, default=25)
    args = ap.parse_args()

    images_dir = Path(args.images)
    labels_dir = Path(args.labels)
    workdir = Path(args.workdir)
    output = Path(args.output)

    if not images_dir.is_dir():
        raise SystemExit(f"Bildverzeichnis nicht gefunden: {images_dir}")
    if not labels_dir.is_dir():
        raise SystemExit(f"Label-Verzeichnis nicht gefunden: {labels_dir}")
    exts = {".jpg", ".jpeg", ".png"}
    pairs = []
    stems = set()
    for img in sorted(images_dir.iterdir()):
        if img.suffix.lower() not in exts:
            continue
        if img.stem in stems:
            print(f"skip (doppelter stem): {img.name}")
            continue
        stems.add(img.stem)
        label = labels_dir / f"{img.stem}.txt"
        if not label.exists():
            print(f"skip (no label): {img.name}")
            continue
        pairs.append((img, label))
    if len(pairs) < 2:
        raise SystemExit("Need at least 2 labeled images (more is much better; aim for 30+)")

    random.Random(args.seed).shuffle(pairs)
    val_count = max(1, round(len(pairs) * args.val_ratio))
    if val_count >= len(pairs):
        val_count = 1
    splits = {"val": pairs[:val_count], "train": pairs[val_count:]}
    for split in ("train", "val"):
        for sub in ("images", "labels"):
            d = workdir / "dataset" / sub / split
            if d.exists():
                shutil.rmtree(d)
            d.mkdir(parents=True, exist_ok=True)
        for img, label in splits[split]:
            shutil.copy2(img, workdir / "dataset" / "images" / split / img.name)
            shutil.copy2(label, workdir / "dataset" / "labels" / split / label.name)

    data_yaml = {
        "path": str((workdir / "dataset").resolve()),
        "train": "images/train",
        "val": "images/val",
        "names": {0: "chicken"},
    }
    yaml_path = workdir / "data.yaml"
    yaml_path.write_text(yaml.safe_dump(data_yaml, sort_keys=False))
    print(f"Dataset: {len(splits['train'])} train / {len(splits['val'])} val images")

    weights_dir = workdir / "runs" / "chicken" / "weights"
    for stale in (weights_dir / "best.pt", weights_dir / "last.pt"):
        if stale.exists():
            stale.unlink()
    model = YOLO(args.model)
    train_kwargs = dict(
        data=str(yaml_path),
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        project=str((workdir / "runs").resolve()),
        name="chicken",
        exist_ok=True,
        seed=args.seed,
        patience=args.patience,
        workers=args.workers,
        plots=True,
    )
    if args.device:
        train_kwargs["device"] = args.device
    model.train(**train_kwargs)

    best = workdir / "runs" / "chicken" / "weights" / "best.pt"
    if not best.exists():
        raise SystemExit(f"Training did not produce {best}")
    print(f"Training done: {best}")

    export_model = YOLO(str(best))
    exported = Path(export_model.export(format="onnx", imgsz=args.imgsz, opset=12, simplify=True, dynamic=False))
    output.parent.mkdir(parents=True, exist_ok=True)
    tmp_onnx = output.with_name(f".{output.name}.tmp-{os.getpid()}")
    shutil.copy2(exported, tmp_onnx)
    os.replace(tmp_onnx, output)
    tmp_pt = output.with_suffix(".pt.tmp")
    shutil.copy2(best, tmp_pt)
    os.replace(tmp_pt, output.with_suffix(".pt"))
    print(f"ONNX exported: {output} ({output.stat().st_size / 1024:.0f} KB)")
    print("Publish with: tools/publish_model.sh")


if __name__ == "__main__":
    main()
