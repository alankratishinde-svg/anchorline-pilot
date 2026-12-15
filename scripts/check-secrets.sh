#!/bin/sh
# Blocks commits that contain key-shaped strings or local secret files. Run by .githooks/pre-commit.
fail=0
staged=$(git diff --cached --name-only --diff-filter=ACM)
for f in $staged; do
  case "$f" in .env|.env.local|.env.*.local|.secrets.local|ACCESS.local.md) echo "blocked: $f must never be committed"; fail=1;; esac
done
pattern='(PK[A-Z0-9]{18,}|AK[A-Z0-9]{18,}|AIza[0-9A-Za-z_-]{30,}|sk-or-v1-[0-9a-f]{20,}|sk-[A-Za-z0-9]{20,}|re_[A-Za-z0-9]{20,}|postgres(ql)?://[^ "]*:[^ "@]+@|PASSWORD[^ ]*[=:] *[a-z]{4} ?[a-z]{4} ?[a-z]{4} ?[a-z]{4}|[0-9a-f]{64})'
if git diff --cached -U0 -- . ':!package-lock.json' | grep '^+' | grep -Eq "$pattern"; then
  echo "blocked: staged change looks like it contains a secret"; fail=1
fi
exit $fail
