#!/bin/sh
# Run before every push: stamps a new version so phones pick up the update on their own.
# Portable: works with both BSD (macOS) and GNU (Linux) sed.
cd "$(dirname "$0")/docs" || exit 1
V=$(date +%Y%m%d%H%M)
printf %s "$V" > version.txt
sed -i.bak -E 's#<script src="(config|sample|calc|adherence|app)\.js(\?v=[0-9]+)?"></script>#<script src="\1.js?v='"$V"'"></script>#' index.html && rm -f index.html.bak
sed -i.bak -E "s#^const APP_V = '[0-9]+';#const APP_V = '$V';#" app.js && rm -f app.js.bak
echo "version $V"
