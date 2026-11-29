# Modal Studio

Self-hosted AI studio on [Modal](https://modal.com): seven serverless GPU apps, a local FastAPI backend and React UI with credit-aware routing across one or more Modal workspaces, an OpenAI-compatible `/v1` proxy, and an optional [Paseo](https://paseo.sh) plugin.

**GPU time is billed to your Modal account.** Every chat message or media job starts or keeps a GPU warm. Check [Modal pricing](https://modal.com/pricing) before you deploy and set a spend limit in the Modal dashboard.

## Set it up with an AI agent

Clone this repository, open it in your coding agent (Claude Code, Codex, or similar), and paste this prompt:

```text
Set up this repository (Modal Studio) on my own Modal account. Read README.md first,
then the files it references. Work through it step by step.

Before changing anything, ask me:
1. Which Modal workspace profile name(s) I want to use (one is fine).
2. Which of the seven apps I want. Start with one chat app if I am unsure.
3. My maximum spend for this setup.

Rules:
- Never print, log, or commit tokens or keys. Put local values only in .env.local
  (mode 600) and cloud values only in Modal secrets. Have me type or paste secret
  values into my own terminal instead of into this chat.
- Ask me before anything that costs money or changes my Modal account: creating
  secrets or volumes, `modal run`, `modal deploy`, uploading weights, or sending a
  request that boots a GPU. Give an estimated cost with each request.
- Never delete or stop existing apps, volumes, or secrets in my account. If a name
  in this repo is already taken, stop and ask me.
- Keep the /v1 proxy and the UI bound to 127.0.0.1. They have no authentication.

Steps:
1. Check Python 3.12+, uv, Node and npm. Run `uv sync --extra dev` and
   `uv run pytest -q`. Report failures before continuing.
2. Replace the placeholder profiles account-a ... account-d with my profile names
   everywhere listed under "Choose your profiles" in the README. If I have fewer
   than four, remove the extra entries and update the tests and UI text that assume
   four. Rerun the tests.
3. Walk me through Modal tokens, the two secrets, Proxy Auth tokens and .env.local.
4. Confirm each model repository in modal_apps/common.py still exists on Hugging
   Face, and tell me about licences or gated access I must accept.
5. Show me `deploy_all.py --dry-run` output. After I approve, sync weights and
   deploy only the apps I chose.
6. For image and video apps, tell me which weight files I must supply myself (see
   "Model weights") and replace the example LoRA entries with mine.
7. Build the UI, start Studio, run scripts/verify_parity.py, then, after I approve
   the cost, send one small test request.

Finish with: what is deployed, what you verified and how, what you did not verify,
approximate spend, and how to stop everything.
```

## Apps

| App | Model | Purpose |
|---|---|---|
| `uncensored-creative` | Gemma 4 31B (AWQ) | Writing and vision |
| `uncensored-coding` | Qwen 3.6 35B-A3B (GPTQ) | Coding |
| `uncensored-hard` | Qwen 3.8 27B (AWQ) | Reasoning and vision |
| `studio-image-service` | FLUX, Pony, Chroma1-HD, FLUX.3 Klein | Image generation |
| `studio-edit-service` | Qwen-Image-Edit-2511 | Image editing |
| `wan-video` | Wan 2.2 I2V | Image to video |
| `ltx-video` | LTX-2.3 | Text or image to video |

Model repository IDs and GPU choices are in `modal_apps/common.py`. Several are community repositories that can change or disappear.

Some models are unfiltered and can produce adult content. You are responsible for complying with each model licence, [Modal's terms](https://modal.com/legal/terms), and the law where you live.

## Manual setup

Requirements: Python 3.12+, [uv](https://docs.astral.sh/uv/), Node.js with npm, and a Modal account.

### 1. Install and test

```bash
uv sync --extra dev
uv run pytest -q
```

### 2. Choose your profiles

The code ships with four placeholder Modal profiles: `account-a`, `account-b`, `account-c`, `account-d`. Replace them with your own names (a single profile is enough) in:

- `modal_apps/common.py`
- `studio_backend/modal_bridge.py`, `credit_router.py`, `schemas.py`
- `scripts/deploy_all.py` (default targets), `setup_profiles.py`, `verify_parity.py`, `benchmark_gpus.py`, `sync_private_loras.py`
- `studio_ui/src/components/RoutingSelect.tsx`, `studio_ui/src/lib/normalize.ts`
- `tests/`

`rg 'account-[a-d]|ACCOUNT_[A-D]'` finds every occurrence. Some UI text and scripts assume four accounts.

### 3. Add Modal credentials

For each profile, create an API token in the Modal dashboard, then run these in your own terminal:

```bash
uv run modal token set --profile account-a --token-id <id> --token-secret <secret>
MODAL_PROFILE=account-a uv run modal secret create llm-api-key LLM_API_KEY=<long-random-string>
MODAL_PROFILE=account-a uv run modal secret create huggingface HF_TOKEN=<hugging-face-read-token>
uv run python scripts/setup_profiles.py
```

Then create a **Proxy Auth Token** in the dashboard settings of each workspace. The chat endpoints reject requests without it.

```bash
cp .env.example .env.local
chmod 600 .env.local
```

Fill in `LLM_API_KEY` (same value as the secret) and the proxy token pair for each profile.

### 4. Sync weights and deploy

```bash
uv run python scripts/deploy_all.py --profiles account-a --dry-run
uv run python scripts/deploy_all.py --profiles account-a
```

The first step runs CPU jobs that download many gigabytes into Modal volumes. To deploy a subset, add `--only coding` (also `creative`, `hard`, `wan_video`, and so on). The weight sync still downloads everything; to limit it, add `--skip-sync` and run `MODAL_PROFILE=account-a uv run modal run modal_apps/sync_weights.py --only llm` (choices: `next`, `llm`, `edit`, `wan`).

### 5. Model weights you supply

The sync job covers the chat models, Qwen Image Edit, the Wan base model, Chroma1-HD, FLUX.3 Klein, and LTX-2.3. It does **not** download the FLUX.1 or Pony checkpoints or any LoRA. Upload those yourself with `modal volume put <volume> <local> <remote>`.

| Volume | Path | Contents |
|---|---|---|
| `img-models` | `flux_components/` | FLUX.1-dev diffusers layout: encoders, VAE, tokenizers, scheduler, `transformer/config.json` |
| `img-models` | `checkpoints/` | FLUX single-file transformers (file name containing `pulsar` for `flux_pulsar`, `flux1-dev-fp8` for `flux_clean`), `ponyRealism_v22.safetensors`, `ponyRealism_V11.safetensors` |
| `img-models` | `sdxl_vae_fp16_fix/` | Optional SDXL VAE |
| `studio-loras` | `flux/`, `pony/` | Your image LoRAs |
| `custom-loras` | `results/flux/`, `results/pony/` | LoRAs you trained |
| `wan-video-weights` | `loras/` | Pairs named `<id>_high.safetensors` and `<id>_low.safetensors`, including `lightning` |

The LoRA entries in `studio_backend/catalog.py` are examples. Replace them so each `id` matches a file name, then update `_PONY_SHARED_MODEL_LORAS` in `modal_apps/studio_image_service.py` and the LoRA assertions in `tests/`.

### 6. Build the UI and start Studio

```bash
(cd studio_ui && npm ci && npm run build)
uv run modal-studio
```

Open http://127.0.0.1:8787. Check apps, volumes, and credit with `uv run python scripts/verify_parity.py`.

## OpenAI-compatible `/v1` proxy

Point a local client at it:

```bash
OPENAI_API_BASE=http://127.0.0.1:8787/v1
OPENAI_API_KEY=dummy
```

The proxy does not check the key. Do not expose port 8787 to a network. A cold start can take several minutes (about five in one measurement of the coding model).

## Optional extras

### Run automatically (Linux, systemd)

The unit expects the checkout at `~/Downloads/modal`; edit `scripts/modal-studio.service` if yours is elsewhere. Stop any manually started Studio first.

```bash
cp scripts/modal-studio.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now modal-studio
```

Logs: `journalctl --user -u modal-studio`.

### Prompt Coach

**Improve prompt** in the image and video views uses a NanoGPT subscription. Set `NANOGPT_PROMPT_COACH_MODEL` and `NANOGPT_API_KEY_FILE` (or `NANOGPT_API_KEY`) in `.env.local` and restart. It sends your draft and relevant catalog entries to NanoGPT; reference images stay local. Built-in presets work without it.

### Paseo

- Plugin: see `paseo-plugin/OVERVIEW.md`.
- Agent provider: `scripts/opencode-modal.sh` runs [OpenCode](https://opencode.ai) over ACP, limited to the three chat models. Add it to `~/.paseo/config.json` under `agents.providers`, then run `paseo reload`:

```json
"modal-studio-llm": {
  "extends": "acp",
  "label": "Modal Studio (billed GPU)",
  "command": ["/path/to/checkout/scripts/opencode-modal.sh"],
  "enabled": true
}
```

Tool calls depend on the vLLM parser flags in `modal_apps/vllm_apps.py`.

## Stopping charges

GPU containers scale down after 90 idle seconds. To stop an app completely:

```bash
MODAL_PROFILE=account-a uv run modal app stop uncensored-coding
```

Volumes keep their data until you delete them. Check the Modal dashboard for storage and usage.

## Security

Never commit `~/.modal.toml`, `.env.local`, key files, `data/`, or `outputs/`.
