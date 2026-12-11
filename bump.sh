#!/bin/sh
# Run before every push: stamps a new version so phones pick up the update on their own.
cd "$(dirname "$0")/docs" || exit 1
V=$(date +%Y%m%d%H%M)
printf %s "$V" > version.txt
sed -i '' -E 's#<script src="(config|sample|app)\.js(\?v=[0-9]+)?"></script>#<script src="\1.js?v='"$V"'"></script>#' index.html
sed -i '' -E "s#^const APP_V = '[0-9]+';#const APP_V = '$V';#" app.js
echo "version $V"
