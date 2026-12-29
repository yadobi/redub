# Installing and operating Redub (for coding agents)

Run everything from the repository root. See [README.md](README.md) for what Redub is.

To use Redub without the service, load the extracted GitHub ZIP or build the source extension once from `poc/` with `npm ci --include=dev` and `npm run runtime`. The source runtime build is optional for service-only users.

## Order (optional service)

1. `./redub status` (read-only). Read it before doing anything else, and again after each change.
2. `./redub install`
3. Tell the user to Load unpacked `poc/extension` in `chrome://extensions` (Developer mode). You cannot do this for them.
4. API key (below).
5. `./redub add <id>` for the features the user asks for.

Exit codes: 0 done, 1 failed or refused, 2 wrong usage, 3 the service is busy (`restart`, `update`). Exit 0 from `install` does not mean every step ran: read the output (a busy service makes it skip the unit replacement or `npm ci`).

## Flags: one question each, only after the user agrees to that question

Without a terminal the answer is "no" and the flag name is printed. Ask the user, then pass only the flag they agreed to. There is no flag that approves everything.

| Flag | It approves |
|---|---|
| `install --piper=yes` / `--piper=no` | downloading the Piper backup voice (61 MB) |
| `install --replace-unit` | overwriting the installed launchd agent / systemd unit; show the user the printed diff first |
| `add <id> --yes` | the download (`demucs` also pulls about 1000 MB of Python packages) |
| `remove <id> --yes` | deleting that feature's files |
| `uninstall --yes` | stopping and removing the service |
| `restart --force`, `update --force`, `install --replace-unit --force` | cutting off work in progress |

## API key

Let the user add the key to the keys file themselves. If they ask you to do it, append `OPENROUTER_API_KEY=...` on its own line to the keys file that `./redub status` shows (`>>`, starting with a newline), then `chmod 600` it. The last such line wins. Never rewrite or read the file, also not to check it. Never print, echo or log a key, and never put it in git.

## The service

- Never create a second service (no extra unit, no `node service.cjs` with `nohup` or `&`).
- If `install` stops with a note saying why, report it to the user. Do not edit, move or delete the unit yourself.
- Do not run `launchctl` or `systemctl` by hand to work around `./redub`.
- `update` needs the `master` branch and no modified tracked files. Do not stash or discard the user's changes to get there.
