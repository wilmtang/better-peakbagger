# Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Build the standalone map's local index from the places project's full source records.

Run with the places repository on PYTHONPATH. See docs/standalone-peak-markers.md.
Ordinary extension builds copy the checked-in output and need neither Python nor a network.
"""

import argparse
from collections import defaultdict
from datetime import date
import hashlib
import json
from pathlib import Path
import struct

from bpb_places import encode
from bpb_places.build import ATTRIBUTION, coverage_gate
from bpb_places.geonames import KINDS, label_duplicates, read_admin, read_aliases, read_crosswalk, read_places
from bpb_places.normalize import SPEC_PATH, SPEC_SHA256, is_unspaced, normalize_place, place_key

ROOT = Path(__file__).resolve().parents[1]
SOURCES = ("allCountries.zip", "alternateNamesV2.zip", "countryInfo.txt", "admin1CodesASCII.txt", "admin2Codes.txt", "crosswalk.tsv")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def build(source, output, snapshot, coverage):
    if digest(ROOT / "src/maps/place-normalization.json") != SPEC_SHA256:
        raise ValueError("Place normalization differs from the extension")
    if output.exists() and any(output.iterdir()):
        raise ValueError("Use an empty output directory")
    admin = read_admin(*(source / name for name in SOURCES[2:5]))
    places, towns = read_places(source / SOURCES[0])
    read_aliases(source / SOURCES[1], places)
    counts = coverage_gate(places, coverage)
    duplicates, labelled = label_duplicates(places, towns)
    del towns
    linked = read_crosswalk(source / "crosswalk.tsv", places)
    if not linked:
        raise ValueError("Missing Wikidata links")
    report = dict(format=1, date=snapshot.isoformat(), attribution=ATTRIBUTION, normalization=SPEC_SHA256,
                  sources={name: digest(source / name) for name in SOURCES},
                  places=len(places), aliases=sum(len(p.aliases) for p in places), counts=counts,
                  duplicates=duplicates, near=labelled, linked=linked, files={})
    print(counts, flush=True)

    # Every place has one row, even without a country or continent. Index every
    # spelling, including generic words, with no top-N cut at generation time.
    localities = {}
    names = bytearray()
    columns = [bytearray() for _ in range(7)]
    lists = defaultdict(bytearray)
    last = {}
    previous = 0
    for index, place in enumerate(places):
        if place.id <= previous:
            raise ValueError("Duplicate or unordered GeoNames ID")
        previous = place.id
        parts = encode.locality(place, admin)
        country, code, first, postal, second = parts
        terms = normalize_place(" ".join((country, code, admin.iso3.get(code, ""), first, postal, second,
                                          admin.admin1_ascii.get(f"{code}.{place.admin1}", ""))), "locality")
        area = (country, first, postal, second, terms)
        locality = localities.setdefault(area, len(localities))
        names_row = "\t".join((place.near or "", str(place.peakbagger or ""), place.name,
                               *(alias for alias, _ in place.aliases))).encode()
        columns[0] += struct.pack(">I", place.id)
        columns[1] += encode.fixed24(place.lat, -90, 180) + encode.fixed24(place.lon, -180, 360)
        columns[2].append(KINDS.index(place.kind))
        columns[3] += struct.pack(">H", 0 if place.elevation is None else place.elevation + encode.ELEVATION_OFFSET)
        columns[4] += struct.pack(">H", locality)
        columns[5] += struct.pack(">H", place.notability)
        columns[6] += struct.pack(">H", len(names_row))
        names += names_row
        keys = set()
        for words in (place.words, *(words for _, words in place.aliases)):
            for word in words:
                keys.add(place_key(word))
                if is_unspaced(word):
                    keys.update(place_key(word[i:]) for i in range(1, len(word)))
        for key in keys:
            lists[key] += encode.varint(index - last.get(key, -1))
            last[key] = index

    # UTF-16 sort matches JS string comparisons, including supplementary scripts.
    postings = bytearray()
    for key in sorted(lists, key=lambda s: s.encode("utf-16-be")):
        values = lists[key]
        postings += encode.text(key) + encode.varint(len(values)) + values
    report["keys"] = len(lists)
    report["localities"] = len(localities)
    output.mkdir(parents=True, exist_ok=True)
    for name, payload in (("rows", b"".join(columns)), ("names", names), ("index", postings),
                          ("areas", json.dumps(list(localities), ensure_ascii=False, separators=(",", ":")).encode())):
        data = encode.gzip_bytes(payload)
        (output / f"{name}.bin.gz").write_bytes(data)
        report["files"][name] = dict(bytes=len(data), raw=len(payload), sha256=hashlib.sha256(data).hexdigest())
    (output / "dataset.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--date", type=date.fromisoformat, required=True)
    args = parser.parse_args()
    build(args.source, args.output, args.date, SPEC_PATH.parents[1] / "coverage.json")
