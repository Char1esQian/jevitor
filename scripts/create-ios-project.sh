#!/bin/sh
set -eu
task_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$task_root"
if ! command -v xcrun >/dev/null 2>&1; then
  echo 'Run this script on a Mac with Xcode. For Windows, use the ZIP with the App Store Connect Safari packager.' >&2
  exit 1
fi
node scripts/build-ios.mjs
if [ -d "$task_root/dist/ios-xcode" ]; then
  echo 'Existing Xcode output preserved. Open the project in dist/ios-xcode; resources reference dist/ios-extension.'
  exit 0
fi
if xcrun --find safari-web-extension-packager >/dev/null 2>&1; then
  task_packager=safari-web-extension-packager
else
  task_packager=safari-web-extension-converter
fi
xcrun "$task_packager" "$task_root/dist/ios-extension" \
  --project-location "$task_root/dist/ios-xcode" \
  --app-name Jevitor --bundle-identifier com.char1esqian.jevitor.personal \
  --swift --ios-only --no-open --no-prompt
echo 'Open the generated Xcode project. Select your signing team and connected iPhone, then Run.'
echo 'No account, team, paid enrollment, or signing certificate has been selected automatically.'
