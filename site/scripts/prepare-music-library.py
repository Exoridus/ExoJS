"""Reproduce the v2 bank from pinned recordings with Python, NumPy, SoundFile, FFmpeg and 7-Zip."""

import hashlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import urllib.parse
import urllib.request

import numpy as np
import soundfile as sf

SITE = Path(__file__).resolve().parents[1]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check(data, expected):
    if digest(data) != expected:
        raise ValueError(f"Unexpected digest for {expected}")
    return data


def prepare(source, sample):
    pcm, rate = sf.read(io.BytesIO(source), dtype="float32", always_2d=True)
    if rate != sample["rate"] or pcm.shape[1] != sample["channels"]:
        raise ValueError(sample["file"])
    pcm = pcm[sample["start"]:] * np.float32(sample["scale"])
    if "loop" in sample:
        # Blend toward the audio immediately preceding the return point in both channels.
        start, end = sample["loop"]
        width = rate // 5
        fade = np.linspace(0, 1, width, dtype=np.float32)[:, None]
        pcm[end-width:end] = pcm[end-width:end] * (1-fade) + pcm[start-width:start] * fade
        pcm = pcm[:end + rate // 10]
    elif sample.get("edge"):
        width = rate // 40
        pcm[-width:] *= np.linspace(1, 0, width, dtype=np.float32)[:, None]
    return subprocess.check_output([
        "ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(rate), "-ac", str(pcm.shape[1]),
        "-i", "pipe:0", "-bitexact", "-c:a", "libvorbis", "-q:a", "6", "-f", "ogg", "pipe:1",
    ], input=pcm.astype("<f4").tobytes())


def download(url):
    with urllib.request.urlopen(url, timeout=90) as response:
        return response.read()


def main():
    catalog = json.loads((SITE / "src/music/sources.json").read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory() as folder:
        for sample in catalog["samples"]:
            source = catalog["sources"][sample["source"]]
            if "archive" in source:
                archive = Path(folder) / (sample["source"] + ".7z")
                if not archive.exists():
                    archive.write_bytes(check(download(source["url"]), source["archive"]))
                data = subprocess.check_output(["7z", "x", "-so", str(archive), sample["path"]])
            else:
                data = download(source["url"] + urllib.parse.quote(sample["path"]))
            output = prepare(check(data, sample["sourceHash"]), sample)
            (SITE / "public/music" / sample["file"]).write_bytes(check(output, sample["sha256"]))


if __name__ == "__main__":
    main()
