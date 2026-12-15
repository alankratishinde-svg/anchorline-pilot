#!/bin/zsh
# Prompts for each production secret with hidden input and stores it in Vercel (Sensitive).
# Press Enter on an empty prompt to skip. Values never touch disk or git.
if (( $# )); then names=("$@"); else names=(ALPACA_API_KEY_ID ALPACA_API_SECRET_KEY GMAIL_APP_PASSWORD GEMINI_API_KEY); fi
for name in $names; do
  printf "%s (hidden, Enter to skip): " "$name"
  stty -echo; IFS= read -r value; stty echo; echo
  value="${value//[[:space:]]/}"   # strip spaces/newlines from paste (app passwords are shown with spaces)
  [ -z "$value" ] && { echo "  skipped"; continue; }
  printf %s "$value" | vercel env add "$name" production --sensitive --force --non-interactive >/dev/null 2>&1 && echo "  saved (${#value} chars)" || echo "  FAILED"
  unset value
done
echo; echo "Done. Tell Claude in chat."
