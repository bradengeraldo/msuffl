#!/bin/bash
# Double-click to pull the latest MSUFFL stats from ESPN and rebuild historyData.js.
# Then deploy the files listed at the end, the way you normally do.

cd "$(dirname "$0")" || exit 1
clear
echo "MSUFFL - updating stats from ESPN"
echo "================================="
echo

# Use the private Python environment if one was set up, otherwise the system python3.
if [ -f "$HOME/.venvs/msuffl/bin/activate" ]; then
  source "$HOME/.venvs/msuffl/bin/activate"
fi
PY=python3
if ! command -v "$PY" >/dev/null 2>&1; then
  echo "Python 3 isn't installed. Install it from python.org, then double-click this again."
  read -n 1 -s -r -p "Press any key to close."; exit 1
fi

# One-time setup: install the espn-api library if it's missing.
if ! "$PY" -c "import espn_api" >/dev/null 2>&1; then
  echo "First run: installing the espn-api library..."
  if ! "$PY" -m pip install --user -q espn_api >/dev/null 2>&1; then
    "$PY" -m venv "$HOME/.venvs/msuffl" && source "$HOME/.venvs/msuffl/bin/activate" \
      && PY=python3 && pip install -q espn_api
  fi
  if ! "$PY" -c "import espn_api" >/dev/null 2>&1; then
    echo; echo "Couldn't install espn-api. Send this window to Claude."
    read -n 1 -s -r -p "Press any key to close."; exit 1
  fi
  echo
fi

# Compare the stats only (line 4 on), not the "synced at" timestamp lines.
before=$(tail -n +4 historyData.js 2>/dev/null | cksum)
"$PY" tools/espn_sync.py
status=$?
after=$(tail -n +4 historyData.js 2>/dev/null | cksum)

echo
if [ $status -ne 0 ]; then
  echo "Something went wrong (details above). Nothing needs to be deployed."
  echo "Send a screenshot of this window to Claude."
elif [ "$before" = "$after" ]; then
  echo "Done. No new results since the last update, so there's nothing to deploy."
  echo "(You can still deploy to refresh the 'Synced from ESPN' time on the site.)"
else
  echo "Done! Stats updated. Deploy these files:"
  echo "   historyData.js"
  echo "   index.html"
  echo "   Data/  (the msuffl_*.json and bench_*.json files)"
  echo "   tools/owners.json  (only matters if it changed)"
fi
echo
read -n 1 -s -r -p "Press any key to close."
echo
