# filen-mcp

An unofficial MCP server for [Filen](https://filen.io), built on Filen's own SDK (`@filen/sdk`). Not affiliated with Filen. Encryption and decryption happen on the machine that runs the server.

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

**Status:** early release. Only login and folder listing have been tried on a real Filen account; everything else is tested against a stand-in. Try it on files you have backups of. The network installer below has not been run on a real machine yet.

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

`npm test` uses an in-memory stand-in for Filen; no account is needed.

The Filen SDK is AGPL-3.0, so sharing this server or offering it as a service carries that license's obligations.
