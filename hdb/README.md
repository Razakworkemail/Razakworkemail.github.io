# Singapore HDB Resale Dashboard

Live: https://razakworkemail.github.io/hdb/

An interactive dashboard of every HDB resale transaction published on data.gov.sg, from January 1990 to the latest registrations (about 990,000 sales). Filters cover town, flat type, remaining-lease band and year range. It shows median price and $ per sqm trends, year-on-year growth, price appreciation, volumes by flat type, remaining lease, town comparisons, and a 3D town map.

## How it works

1. `scripts/prepare_data.py` (Python, pandas) downloads all five official HDB resale files through the data.gov.sg download API, merges them, cleans labels (for example `MULTI GENERATION` → `MULTI-GENERATION`), parses or estimates remaining lease, and computes $ per sqm.
2. It writes small summary files to `data/` (about 1.2 MB in total, roughly 300 KB gzipped). Each summary is also split by remaining-lease band. The raw CSVs (~85 MB) are never committed.
3. The GitHub Action `.github/workflows/hdb-refresh.yml` reruns the pipeline every Monday at 06:00 Singapore time (and on demand), commits the new summaries if they changed, and GitHub Pages serves them.
4. The page (`index.html`, `js/app.js`) uses Chart.js for charts and MapLibre GL JS with OpenFreeMap tiles for the 3D map. No API keys are needed.

`scripts/build_towns_geojson.py` is a one-off script that turned URA Master Plan 2019 planning areas into HDB town shapes (`data/towns.geojson`).

## Data files

| File | Contents |
|---|---|
| `meta.json` | Row counts, sources, latest month, whether it is partial, refresh time |
| `national_monthly.json` | Monthly count, median price, median $ per sqm, S$1m+ count, by flat type and remaining-lease band |
| `town_year.json` | Yearly count, medians, median remaining lease, S$1m+ count, by town, flat type and remaining-lease band |
| `town_rolling.json` | Last 12 complete months vs the 12 before, by town, flat type and remaining-lease band |
| `lease_psm.json` | Median $ per sqm by remaining-lease band (last 36 complete months) |
| `towns.geojson` | Simplified town boundaries |

## Limits

- Appreciation means the change in median prices for a group of flats. It is not profit: the data has no purchase prices or costs.
- Flat type is only a stand-in for household size.
- The newest month is partial until HDB finishes registering its sales.
- Prices are nominal (not inflation-adjusted). Data up to February 2012 is by approval date; later data is by registration date.
- Remaining lease before 2015 is estimated as 99 years minus flat age. The remaining-lease filter bands are `<60`, `60-69`, `70-79`, `80-89` and `90+` years left at the time of sale. In the summary files, keys without a band (for example `ALL|4 ROOM`) are all leases, and keys ending in a band (for example `ALL|4 ROOM|<60`) are that band; `ALL` medians are computed directly, not averaged across bands.
- HDB towns are drawn with URA planning areas; Central Area and Kallang/Whampoa are approximations.

## Sources and licence

Contains information from HDB's Resale Flat Prices datasets (1990–1999, 2000–Feb 2012, Mar 2012–Dec 2014, Jan 2015–Dec 2016, Jan 2017 onwards) and URA's Master Plan 2019 Planning Area Boundary (No Sea), accessed from data.gov.sg, which is made available under the terms of the [Singapore Open Data Licence version 1.0](https://data.gov.sg/open-data-licence). Map tiles © OpenFreeMap, OpenMapTiles, OpenStreetMap contributors.

This is a personal portfolio project, not an official HDB or URA product, and not financial advice.
