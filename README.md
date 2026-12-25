# filen-mcp

Lets Claude and other MCP clients work with files in your [Filen](https://filen.io) cloud drive.

## Purpose

Filen is end-to-end encrypted storage, so an assistant can't simply read it through a web API: files have to be decrypted with your keys first. This server does that on your own machine. You can then ask in plain language to find a file, read a document, save notes, upload or download files, tidy folders, or create a share link.

It is built on Filen's own SDK (`@filen/sdk`) and logs in with your account; no browser automation is involved. It is unofficial and not affiliated with Filen.

It is meant for personal use of your own drive. It is not a sync client or a backup tool.

## Setup

Needs Node 20.12 or later.

1. `npx filen-mcp login` asks for your email, password and, if enabled, two-factor code.
2. `claude mcp add --scope user filen -- npx -y filen-mcp`

On Windows, if the server does not start, use `cmd /c npx -y filen-mcp` as the command.

For Claude Desktop, add this under `mcpServers` in `claude_desktop_config.json`:

```json
"filen": { "command": "npx", "args": ["-y", "filen-mcp"] }
```

To run from source instead, clone the repository, run `npm install`, and replace `npx -y filen-mcp` with `node <full path>/src/index.js`.

## What has been tested

This is an early release. Try it on files you have copies of.

| Feature | Real Filen account | Automated tests (stand-in for Filen) |
| --- | --- | --- |
| Login with two-factor code, saved session | Yes | Saved session only |
| List, file details, search by name | Yes | Yes |
| Upload and download | Yes: one 0.8 MB file, identical after the round trip | Yes, including folders |
| Refusing to overwrite an existing file | Yes, for upload | Yes |
| Move to trash | Yes | Yes |
| Read text and images, write text | Not yet | Yes |
| Move, rename, restore from trash | Not yet | Yes |
| Public links | Not yet | Yes |
| Large files and whole folders | Not yet | Small folders only |
| Network mode: HTTPS, tokens, revoking | Not yet | Yes, on one machine |
| `deploy/install.sh` | Not yet run on a real server | No |

Real-account testing was on Windows 11, mostly with a small MCP test client running the published package. Claude Code connects to the server, but the tools have not been tried from a Claude conversation yet. The automated tests pass on Node 20 and 26, also on Windows. macOS, Linux and Claude Desktop have not been tried.

## Share one server between your machines

Network mode serves MCP over HTTPS. Being on the network is not enough: every machine needs its own token, which you can revoke separately.

Create an unprivileged Debian 13 container (on Proxmox: 1 core, 512 MB RAM, 4 GB disk, fixed IP). Inside it, as root, with a copy of this repository:

```sh
bash deploy/install.sh <container IP>
filen-mcp login
filen-mcp device add laptop              # prints that machine's token once
filen-mcp device add phone --read-only
filen-mcp device list
filen-mcp device remove laptop           # takes effect immediately
```

On each machine:

1. Copy `/etc/filen-mcp/cert.pem` from the container. It is not secret. Set the environment variable `NODE_EXTRA_CA_CERTS` to its path, so the machine trusts this server.
2. `claude mcp add --scope user --transport http filen https://<container IP>:8787/mcp --header "Authorization: Bearer <that machine's token>"`

`filen_upload` and `filen_download` are off in this mode, because they would use the server's disk. Do not forward the port to the internet; use a VPN for access from outside.

## Tools

| Read | Change |
| --- | --- |
| `filen_account`, `filen_list`, `filen_info`, `filen_search`, `filen_read`, `filen_list_trash`, `filen_get_link` | `filen_write`, `filen_create_folder`, `filen_move`, `filen_trash`, `filen_restore`, `filen_upload`, `filen_download`, `filen_create_link`, `filen_disable_link` |

Nothing deletes permanently. Search matches names, not contents.

## Settings (environment variables)

| Variable | Effect |
| --- | --- |
| `FILEN_READ_ONLY=1` | Removes every tool in the "Change" column, including download |
| `FILEN_LOCAL_DIRS` | Local folders that upload and download may use, separated by `;` on Windows and `:` elsewhere. Default: your Downloads folder |
| `FILEN_SESSION_FILE` | Where the login is saved. Default: `~/.filen-mcp/session` |
| `FILEN_HTTP_HOST`, `FILEN_HTTP_PORT` | Address for `--http`. Default: `127.0.0.1`, `8787` |
| `FILEN_TLS_CERT`, `FILEN_TLS_KEY` | HTTPS certificate and key. Required unless serving only this machine |
| `FILEN_DEVICES_FILE` | Registered machines (token hashes only). Default: next to the session file |

## Security

- The password is not saved. The session file holds the API key and decryption keys, which give **full access to the drive**. On Windows it is encrypted for your Windows account (DPAPI); elsewhere it is only protected by file permissions (0600).
- To log out, delete the session file. If it may have leaked, change your Filen password too.
- In network mode, root on the server and anyone who can read its backups can reach the session file.
- Files Claude reads are sent to the model, so they leave Filen's end-to-end encryption.

## Tests

`npm test` uses an in-memory stand-in for Filen; no account is needed. See [What has been tested](#what-has-been-tested) for what that does and does not cover.

The Filen SDK is AGPL-3.0, so sharing this server or offering it as a service carries that license's obligations.
