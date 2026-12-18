"""HDB resale pipeline: download every official HDB resale file from data.gov.sg,
merge and normalise them, and write small aggregated JSON for the dashboard.

Run:  python hdb/scripts/prepare_data.py              (downloads from data.gov.sg)
      python hdb/scripts/prepare_data.py --raw DIR    (uses DIR/<dataset_id>.csv if present)
Needs: pandas. The raw CSVs (~85 MB) are never committed.
"""
import argparse
import io
import json
import re
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd

OUT = Path(__file__).resolve().parents[1] / "data"
UA = {"User-Agent": "razakworkemail-hdb-dashboard (github.com/Razakworkemail)"}
SGT = timezone(timedelta(hours=8))

# Oldest to newest. "basis" is HDB's own date basis for the month column.
DATASETS = [
    ("d_ebc5ab87086db484f88045b47411ebc5", "approval"),
    ("d_43f493c6c50d54243cc1eab0df142d6a", "approval"),
    ("d_2d5ff9ea31397b66239f245f57751537", "registration"),
    ("d_ea9ed51da2787afaf8e51f827c304208", "registration"),
    ("d_8b84c4ee58e3cfc0ece0d773c8ca6abc", "registration"),
]
FLAT_TYPES = ["1 ROOM", "2 ROOM", "3 ROOM", "4 ROOM", "5 ROOM", "EXECUTIVE", "MULTI-GENERATION"]
LEASE_BINS = list(range(40, 101, 5))
# Remaining-lease filter bands (years left at the time of sale). "<60" includes flats with under 40 years left.
LEASE_BANDS = ["<60", "60-69", "70-79", "80-89", "90+"]
LEASE_EDGES = [-0.001, 60, 70, 80, 90, 100]


def get_json(url, tries=5):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 429 and i < tries - 1:
                time.sleep(12)
                continue
            raise


def metadata(ds):
    return get_json(f"https://api-production.data.gov.sg/v2/public/api/datasets/{ds}/metadata")["data"]


def download_csv(ds):
    base = f"https://api-open.data.gov.sg/v1/public/api/datasets/{ds}"
    get_json(base + "/initiate-download")
    for _ in range(30):
        time.sleep(6)  # stay under 2 download calls / 10 s without a key
        data = get_json(base + "/poll-download").get("data") or {}
        if data.get("status") == "DOWNLOAD_SUCCESS" and data.get("url"):
            with urllib.request.urlopen(urllib.request.Request(data["url"], headers=UA), timeout=300) as r:
                return r.read()
    raise RuntimeError(f"download for {ds} did not finish")


def parse_remaining(s):
    if not isinstance(s, str) or not s.strip():
        return None
    s = s.strip()
    if s.isdigit():
        return float(s)
    y = re.search(r"(\d+)\s*year", s)
    m = re.search(r"(\d+)\s*month", s)
    if not y and not m:
        return None
    return (int(y.group(1)) if y else 0) + (int(m.group(1)) if m else 0) / 12


def load(raw_dir):
    frames, sources = [], []
    for ds, basis in DATASETS:
        meta = metadata(ds)
        local = raw_dir / f"{ds}.csv" if raw_dir else None
        if local and local.exists():
            df = pd.read_csv(local, dtype=str)
        else:
            df = pd.read_csv(io.BytesIO(download_csv(ds)), dtype=str)
        df["basis"] = basis
        df["lease_source"] = "reported" if "remaining_lease" in df.columns else "estimated"
        if "remaining_lease" not in df.columns:
            df["remaining_lease"] = None
        frames.append(df)
        sources.append({"id": ds, "name": meta["name"], "rows": int(len(df)),
                        "from": df["month"].min(), "to": df["month"].max(), "basis": basis,
                        "last_updated": meta.get("lastUpdatedAt"),
                        "url": f"https://data.gov.sg/datasets/{ds}/view"})
        print(f"{ds}: {len(df):,} rows {df['month'].min()}..{df['month'].max()}", flush=True)
    return pd.concat(frames, ignore_index=True), sources


def clean(df):
    df["town"] = df["town"].str.strip().str.upper()
    df["flat_type"] = df["flat_type"].str.strip().str.upper().str.replace("MULTI GENERATION", "MULTI-GENERATION")
    df["price"] = pd.to_numeric(df["resale_price"], errors="coerce")
    df["area"] = pd.to_numeric(df["floor_area_sqm"], errors="coerce")
    df["lcd"] = pd.to_numeric(df["lease_commence_date"], errors="coerce")
    df = df.dropna(subset=["price", "area", "month"])
    df = df[df["area"] > 0].copy()
    df["year"] = df["month"].str[:4].astype(int)
    df["psm"] = df["price"] / df["area"]
    rl = df["remaining_lease"].map(parse_remaining)
    # Older files have no remaining lease: estimate it from a 99-year lease.
    est = 99 - (df["year"] - df["lcd"])
    df["lease"] = rl.where(rl.notna(), est).clip(lower=0, upper=99)
    df.loc[rl.isna(), "lease_source"] = "estimated"
    return df


def med(s):
    return None if s.empty else int(round(s.median()))


def r1(x):
    return None if x is None or pd.isna(x) else round(float(x), 1)


def group_stats(df, keys):
    g = df.groupby(keys, observed=True)
    out = g.agg(n=("price", "size"), p=("price", "median"), s=("psm", "median"),
                l=("lease", "median"), m=("price", lambda x: int((x >= 1_000_000).sum())))
    return out


def add_lease_band(df):
    df = df.copy()
    df["lease_band"] = pd.cut(df["lease"], LEASE_EDGES, right=False, labels=LEASE_BANDS).astype(str)
    return df


def with_all(df, col):
    """Duplicate rows with col='ALL' so medians for 'all towns / all types' are exact."""
    a = df.copy()
    a[col] = "ALL"
    return pd.concat([df, a], ignore_index=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", type=Path, default=None, help="folder with cached <dataset_id>.csv files")
    args = ap.parse_args()

    raw, sources = load(args.raw)
    df = clean(raw)
    towns = sorted(df["town"].unique())
    types = [t for t in FLAT_TYPES if t in set(df["flat_type"])]
    months = sorted(df["month"].unique())
    years = list(range(df["year"].min(), df["year"].max() + 1))

    # Latest month: partial if it is the current SGT month or clearly thinner than usual.
    now = datetime.now(SGT)
    counts = df.groupby("month").size()
    latest = months[-1]
    typical = counts.iloc[-7:-1].median() if len(counts) > 6 else counts.median()
    partial = latest == now.strftime("%Y-%m") or counts[latest] < 0.6 * typical
    complete = [m for m in months if not (partial and m == latest)]
    last_complete = complete[-1]

    # Lease bands are added as a third dimension; "ALL" rows keep the exact medians for all leases.
    ext = with_all(with_all(with_all(add_lease_band(df), "town"), "flat_type"), "lease_band")

    # 1) National monthly series by flat type and remaining-lease band.
    #    Keys are "flat_type" for all leases (unchanged) and "flat_type|band" for a band.
    nat = group_stats(with_all(with_all(add_lease_band(df), "flat_type"), "lease_band"), ["flat_type", "lease_band", "month"])
    national = {"months": months, "lease_bands": ["ALL"] + LEASE_BANDS, "series": {}}
    for t in ["ALL"] + types:
        for lb in ["ALL"] + LEASE_BANDS:
            if t not in nat.index.get_level_values(0):
                continue
            try:
                sub = nat.loc[(t, lb)].reindex(months)
            except KeyError:
                continue
            if sub["n"].fillna(0).sum() == 0:
                continue
            national["series"][t if lb == "ALL" else f"{t}|{lb}"] = {
                "n": [int(x) if pd.notna(x) else 0 for x in sub["n"]],
                "p": [int(round(x)) if pd.notna(x) else None for x in sub["p"]],
                "s": [int(round(x)) if pd.notna(x) else None for x in sub["s"]],
                "m": [int(x) if pd.notna(x) else 0 for x in sub["m"]],
            }

    # 2) Town x flat type x remaining-lease band x year.
    #    Keys are "town|flat_type" for all leases (unchanged) and "town|flat_type|band" for a band.
    ty = group_stats(ext, ["town", "flat_type", "lease_band", "year"])
    town_year = {"years": years, "lease_bands": ["ALL"] + LEASE_BANDS, "series": {}}
    for (town, ft, lb), sub in ty.groupby(level=[0, 1, 2]):
        sub = sub.droplevel([0, 1, 2]).reindex(years)
        town_year["series"][f"{town}|{ft}" if lb == "ALL" else f"{town}|{ft}|{lb}"] = {
            "n": [int(x) if pd.notna(x) else 0 for x in sub["n"]],
            "p": [int(round(x)) if pd.notna(x) else None for x in sub["p"]],
            "s": [int(round(x)) if pd.notna(x) else None for x in sub["s"]],
            "l": [r1(x) for x in sub["l"]],
            "m": [int(x) if pd.notna(x) else 0 for x in sub["m"]],
        }

    # 3) Rolling 12 complete months vs the 12 before (YoY), town x flat type x remaining-lease band
    last12 = complete[-12:]
    prev12 = complete[-24:-12]
    cur = group_stats(ext[ext["month"].isin(last12)], ["town", "flat_type", "lease_band"])
    prv = group_stats(ext[ext["month"].isin(prev12)], ["town", "flat_type", "lease_band"])
    rolling = {"window": [last12[0], last12[-1]], "prev_window": [prev12[0], prev12[-1]],
               "lease_bands": ["ALL"] + LEASE_BANDS, "series": {}}
    for idx, row in cur.iterrows():
        rec = {"n": int(row["n"]), "p": int(round(row["p"])), "s": int(round(row["s"])),
               "l": r1(row["l"]), "m": int(row["m"])}
        if idx in prv.index and prv.loc[idx, "n"] >= 10:
            rec["yoy_p"] = r1((row["p"] / prv.loc[idx, "p"] - 1) * 100)
            rec["yoy_s"] = r1((row["s"] / prv.loc[idx, "s"] - 1) * 100)
        rolling["series"][f"{idx[0]}|{idx[1]}" if idx[2] == "ALL" else f"{idx[0]}|{idx[1]}|{idx[2]}"] = rec

    # 4) Remaining lease vs $/sqm, last 36 complete months, reported lease only
    w36 = complete[-36:]
    lz = df[df["month"].isin(w36) & (df["lease_source"] == "reported")].copy()
    lz["bin"] = pd.cut(lz["lease"], LEASE_BINS, right=False, labels=[f"{b}-{b + 4}" for b in LEASE_BINS[:-1]])
    lg = group_stats(with_all(lz, "flat_type"), ["flat_type", "bin"])
    labels = [f"{b}-{b + 4}" for b in LEASE_BINS[:-1]]
    lease = {"window": [w36[0], w36[-1]], "bins": labels, "series": {}}
    for t in ["ALL"] + types:
        if t not in lg.index.get_level_values(0):
            continue
        sub = lg.loc[t].reindex(labels)
        lease["series"][t] = {"n": [int(x) if pd.notna(x) else 0 for x in sub["n"]],
                              "s": [int(round(x)) if pd.notna(x) and n >= 20 else None
                                    for x, n in zip(sub["s"], sub["n"].fillna(0))]}

    meta = {
        "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generated_at_sgt": now.strftime("%d %b %Y, %H:%M SGT"),
        "rows": int(len(df)),
        "first_month": months[0], "latest_month": latest, "latest_month_rows": int(counts[latest]),
        "latest_month_partial": bool(partial), "last_complete_month": last_complete,
        "towns": towns, "flat_types": types, "years": years,
        "lease_bands": LEASE_BANDS,
        "sources": sources,
        "boundaries": {"id": "d_4765db0e87b9c86336792efe8a1f7a66",
                       "name": "Master Plan 2019 Planning Area Boundary (No Sea)",
                       "url": "https://data.gov.sg/datasets/d_4765db0e87b9c86336792efe8a1f7a66/view"},
        "licence": "https://data.gov.sg/open-data-licence",
    }

    # Sanity checks before anything is written, so a bad download never replaces good data.
    assert len(df) == sum(x["rows"] for x in sources), "rows dropped during cleaning"
    assert sum(national["series"]["ALL"]["n"]) == len(df), "monthly counts do not add up"
    assert sum(town_year["series"]["ALL|ALL"]["n"]) == len(df), "yearly counts do not add up"
    band_total = sum(sum(town_year["series"].get(f"ALL|ALL|{b}", {"n": []})["n"]) for b in LEASE_BANDS)
    assert band_total == len(df), "lease-band counts do not add up"
    band_total = sum(sum(national["series"].get(f"ALL|{b}", {"n": []})["n"]) for b in LEASE_BANDS)
    assert band_total == len(df), "monthly lease-band counts do not add up"
    assert len(df) > 900_000 and months[0] == "1990-01", "unexpectedly small or truncated history"
    assert latest >= "2026-11", "latest month is older than expected"

    OUT.mkdir(parents=True, exist_ok=True)
    for name, obj in [("national_monthly", national), ("town_year", town_year),
                      ("town_rolling", rolling), ("lease_psm", lease), ("meta", meta)]:
        p = OUT / f"{name}.json"
        p.write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False))
        print(f"wrote {p.name}: {p.stat().st_size:,} bytes")
    print(f"rows={len(df):,} months={months[0]}..{latest} partial={partial}")


if __name__ == "__main__":
    sys.exit(main())
