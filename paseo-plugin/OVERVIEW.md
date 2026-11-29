# Modal Studio for Paseo

Open a workspace and choose **Open Modal Studio** in Paseo's Command Center. The panel shows the Studio model catalog, available credit by account, recent jobs, and recent Gallery items. Use **Refresh** to fetch a new snapshot. **Open Studio on this device** opens the full Studio on the machine running the Paseo client.

## Create media

1. Select **Create media**, then choose Image, Edit, or Video. Enter your prompt and pick an engine, compatible LoRAs, and settings.
2. To use an input image, pick one from the Studio Gallery or enter a PNG, JPEG, or WebP path relative to this workspace. A workspace input can be up to 10 MB.
3. Use **Improve prompt** if you want a rewrite and settings recommendation. Review the recommendation before applying it.
4. Request an estimate, then explicitly submit the job. An estimate represents a cold start and expires after five minutes. Studio uses its own credit policy and routing for the actual job.
5. Follow progress in the panel. Save completed results into `studio-outputs/` under this workspace. Saving an existing result keeps the file already there.

The Paseo daemon connects to Studio at `http://127.0.0.1:8787`. Start Studio on the same machine as the daemon before opening the panel. Studio holds the Modal and NanoGPT credentials. Prompt Coach sends your draft and relevant catalog details to NanoGPT. Reference pixels are only used for the generation job.

To use a separate credential for Paseo Prompt Coach, set `NANOGPT_PASEO_API_KEY_FILE` in Studio's `.env.local`. The NanoGPT key must have paid balance spending disabled.

## Local development

From this plugin directory, run `npm ci` and `npm run typecheck`. On the Studio host, install this directory as a local plugin with `paseo plugin install "$PWD"`. After changing the plugin code, run `paseo plugin reload modal-studio`.
