#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

branch=$(git branch --show-current)
[[ -n "$branch" ]] || { echo "Detached HEAD; check out the release branch first." >&2; exit 1; }

untracked=$(git ls-files --others --exclude-standard)
if [[ -n "$untracked" ]]; then
  printf 'New files are not in git yet. Add or ignore them first:\n%s\n' "$untracked" >&2
  exit 1
fi

current=$(node -p "require('./package.json').version")
[[ "$current" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || { echo "Expected a numeric x.y.z package version." >&2; exit 1; }
suggested="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((BASH_REMATCH[3] + 1))"
default_message=""
if [[ -f .release-message ]]; then
  default_message=$(cat .release-message)
fi
if [[ -n "$default_message" ]]; then
  read -rp "Commit message [$default_message]: " message
  message=${message:-$default_message}
else
  read -rp "Commit message: " message
fi
[[ "$message" =~ [^[:space:]] ]] || { echo "Commit message is required." >&2; exit 1; }
read -rp "Version [$suggested]: " version
version=${version:-$suggested}
version=${version#v}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Expected x.y.z or vx.y.z (for example, 1.2.3 or v1.2.3)." >&2; exit 1; }
if git show-ref --verify --quiet "refs/tags/v$version"; then
  echo "Tag v$version already exists; choose an unused version." >&2
  exit 1
fi
[[ "$version" != "$current" ]] || { echo "Version is unchanged; choose a new version." >&2; exit 1; }

echo "Running checks..."
npm run check || { echo "Checks failed; nothing changed." >&2; exit 1; }

git status --short
read -rp "Commit these changes, tag v$version and push? [y/N] " confirmation
[[ "$confirmation" == [yY] ]] || { echo "Stopped; nothing changed."; exit 1; }

npm version "$version" --no-git-tag-version
build_date=$(date -u +'%Y-%m-%dT%H:%M:%SZ')
printf '%s\n' "$build_date" > BUILD_DATE
node -e 'const fs=require("node:fs");fs.writeFileSync("public/app-info.json",JSON.stringify({version:require("./package.json").version,date:fs.readFileSync("BUILD_DATE","utf8").trim()})+"\n")'

git add -u
git commit -m "$message"
git tag "v$version"
git push origin "$branch" "refs/tags/v$version"
if [[ -f .release-message ]]; then
  : > .release-message
fi
