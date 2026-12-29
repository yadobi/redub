**English** | [ภาษาไทย](README.th.md)

# Redub

Redub adds Thai subtitles and dubbing to YouTube videos with captions. Install the extension in Chrome 138 or newer on a computer, open a video with captions, and press **Dub in Thai** in the player, or open the panel from the Redub toolbar icon. Edge and Brave are untested.

## Install and watch

The Chrome Web Store listing is coming. For manual installation:

1. Download `redub-0.21.1-github.zip` from [GitHub Releases](https://github.com/yadobi/redub/releases), then extract it to a folder you will keep.
2. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select the extracted folder containing `manifest.json`.
3. Open a captioned video or try the sample from the welcome page. Press **Dub in Thai** to open the panel, then choose:
   - **Watch with Thai subtitles**: free. Chrome translates on your computer and may download a language pack.
   - **Dub with the basic voice**: free. The first time, press **Download and dub**; the voice is about 60 MB. The dub starts playing as soon as the first part is ready.

Use the Redub toolbar icon to reopen the panel or find recent clips and the library.

## Better voices (optional, paid)

With your own OpenRouter key, Redub dubs with Gemini voices and translates through OpenRouter. In Redub's settings, under **Better voices**, create a key at OpenRouter (set a spending limit, such as $5), paste it, press **Save** and allow the connection to `openrouter.ai`. Every button that starts work then shows its own price, or that it is free. For 15 minutes of video that is about $0.14 for the cheaper voices plus $0.05 for translation. You pay OpenRouter, not Redub.

Prices come from OpenRouter's public price list, read again after an hour. When the list cannot be read, Redub uses the last known price and says so. The library shows what each clip has cost and how much space it takes. Translation is the amount OpenRouter reports; voices are an estimate from the length of the sound. Your OpenRouter bill is what counts.

In the library, **Manage** shows a clip's subtitles and voices with their cost and size, and deletes one voice, one set of subtitles, or everything. Deleting frees space; money already spent does not come back.

With a key, caption text, the clip's title, the channel name and the Thai text to speak go to OpenRouter. The key is kept unencrypted in this Chrome profile. To remove it, press **Remove key** there, then delete the key at OpenRouter.

## Optional service

The extension works alone. A service on your own computer adds more voices, translators and voice providers, and features such as background separation. It has its own keys file: a key saved in the extension is never sent to it.

It needs macOS, or Linux with systemd (user services), and Node.js 20 or newer with npm, [uv](https://docs.astral.sh/uv/), ffmpeg, and Chrome or Chromium.

```bash
git clone https://github.com/yadobi/redub.git
cd redub
./redub install
```

Keep the folder where it is: the service runs from it, and so do all `./redub` commands. Then:

1. In Redub's settings, open **Advanced** and connect. `./redub status` shows the service address.
2. New jobs on the service translate with [OpenRouter](https://openrouter.ai) (paid). Put your key in the keys file as a line `OPENROUTER_API_KEY=...`; `./redub status` shows where the file is. No restart is needed. Without a key, choose another translator in the panel: Claude or Gemini if their command line tool is signed in, or NLLB.
3. Add the optional features you want: `./redub add <id>`.

| id | What it is for | Download |
|---|---|---|
| `piper` | Backup Thai voice for the service, used when an online voice cannot do a line (recommended) | 61 MB |
| `nllb` | Translation on this computer | 601 MB |
| `demucs` | "Music only" original audio | 80 MB, plus about 1000 MB of Python packages |
| `whisper` | Speech to text for local audio files (command line only) | 464 MB |

| Command | What it does | Flags |
|---|---|---|
| `./redub status` | Shows the service, its folders and the features. Changes nothing | |
| `./redub install` | Installs the service | `--piper=yes` or `--piper=no`, `--replace-unit` |
| `./redub add <id>` | Downloads an optional feature | `--yes` |
| `./redub remove <id>` | Deletes a feature's files | `--yes` |
| `./redub restart` | Restarts the service | `--force` (even while it is working) |
| `./redub update` | Gets the newest version on `master` and restarts if needed | `--force` |
| `./redub uninstall` | Stops and removes the service. Your library, keys and models stay | `--yes` |

On Linux, keep the service running while you are logged out with `loginctl enable-linger $USER`. Windows is not tested and not supported; WSL2 with systemd enabled may work, provided Chrome on Windows can reach the service at `127.0.0.1:17342`.

If you load the extension from this folder, press reload on `chrome://extensions` after an update.

### Extension from source

Load `poc/extension` as an unpacked extension. The Thai voice in the browser is not part of the source: run `npm ci --include=dev` and `npm run runtime` once in `poc/` first. Without it the extension shows subtitles on this device, and dubs through the service.

## License and privacy

Redub code is [GPL-3.0-or-later](LICENSE). Runtime notices ship in `runtime/LICENSES.txt`. The Thai voice model, trained on NECTEC's TSync2 corpus, is downloaded separately and is free for non-commercial use only under [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/).

[Privacy policy](docs/store/privacy.md)
