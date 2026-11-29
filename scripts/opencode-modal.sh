#!/usr/bin/env bash
# Paseo ACP wrapper: OpenCode restricted to the local Modal Studio /v1 proxy.
# Every model request starts or keeps a billed Modal GPU warm.
set -euo pipefail

here="$(cd -- "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")" && pwd)"

# No other provider credentials reach this session, so it cannot fail over to them.
unset NANOGPT_API_KEY NANOGPT_SUBSCRIPTION_KEY NANOGPT_PAYGO_API_KEY NANOGPT_PAYGO_KEY
unset OPENAI_API_KEY OPENROUTER_API_KEY ANTHROPIC_API_KEY GEMINI_API_KEY GOOGLE_API_KEY
# Inline content outranks other configs, and a project opencode.json could otherwise
# re-enable other providers or allow every tool.
export OPENCODE_CONFIG="$here/opencode-modal.json"
export OPENCODE_CONFIG_CONTENT="$(<"$OPENCODE_CONFIG")"
export OPENCODE_DISABLE_PROJECT_CONFIG=1

opencode_bin="$(command -v opencode || true)"
[[ -n $opencode_bin ]] || opencode_bin="$HOME/.local/npm-global/bin/opencode"
if [[ ! -x $opencode_bin ]]; then
    printf 'ERROR: opencode binary not found.\n' >&2
    exit 127
fi

[[ ${1:-} != acp ]] || shift
exec "$opencode_bin" acp "$@"
