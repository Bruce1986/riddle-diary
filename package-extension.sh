#!/bin/bash
set -euo pipefail
# package-extension.sh — Creates a clean ZIP for Chrome Web Store submission

EXTENSION_NAME="riddle-diary"
VERSION=$(node -p "require('./manifest.json').version")
if [ -z "$VERSION" ]; then
  echo "ERROR: could not read version from manifest.json" >&2
  exit 1
fi
OUTPUT="${EXTENSION_NAME}-v${VERSION}.zip"

# Remove old package if exists
rm -f "$OUTPUT"

# Create ZIP excluding dev, test, and documentation files
zip -r "$OUTPUT" . \
  -x ".git" \
  -x ".git/*" \
  -x ".github/*" \
  -x ".gemini/*" \
  -x ".claude/*" \
  -x "node_modules/*" \
  -x "tests/*" \
  -x "scripts/*" \
  -x "package.json" \
  -x "package-lock.json" \
  -x "eslint.config.js" \
  -x "eslint.config.mjs" \
  -x "CHROMEWEBSTORE.md" \
  -x "README.md" \
  -x "PRIVACY.md" \
  -x "AGENTS.md" \
  -x "GEMINI.md" \
  -x "TODO-*.md" \
  -x "WORKLOG.md" \
  -x "project-handbook.md" \
  -x ".gitignore" \
  -x "package-extension.sh" \
  -x "*.zip" \
  -x "*/.DS_Store" \
  -x ".DS_Store" \
  -x "icons/*.svg"

# 在 ZIP 內的 manifest.json 寫入 version_name＝「版號 (commit)」，讓擴充頁一眼看出是哪個 commit 打的包
# （Chrome 的 version 只能是 1～4 段純數字，commit 雜湊放不進去；version_name 可放任意字串，
# 擴充頁會優先顯示它）。工作區有未提交改動時加 -dirty。repo 裡的 manifest.json 不動。
COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "nogit")
if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
  COMMIT="${COMMIT}-dirty"
fi
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
node -e '
const fs = require("fs");
// node -e 沒有腳本路徑那一格：argv[0] 是 node，後面帶的參數從 argv[1] 起算（不是 argv[2]）
const [commit, out] = process.argv.slice(1);
const m = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
m.version_name = m.version + " (" + commit + ")";
fs.writeFileSync(out + "/manifest.json", JSON.stringify(m, null, 2) + "\n");
' "$COMMIT" "$STAGE"
(cd "$STAGE" && zip -q "$OLDPWD/$OUTPUT" manifest.json)

echo "✅ Packaged: $OUTPUT ($(du -h "$OUTPUT" | cut -f1)) — version_name: $VERSION ($COMMIT)"
