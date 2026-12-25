// Saved login: created by `filen-mcp login`, read by the server.
// The file holds the API key and decryption keys, never the account password.
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const require = createRequire(import.meta.url)
const { FilenSDK } = require("@filen/sdk")
const { APIClientDefaults } = require("@filen/sdk/dist/node/api/client.js")

// The SDK retries failed requests 3600 times by default, so a network outage would hang a tool for an hour.
APIClientDefaults.maxRetries = 5
APIClientDefaults.gatewayTimeout = 60_000

export const sessionPath = () => process.env.FILEN_SESSION_FILE || path.join(os.homedir(), ".filen-mcp", "session")

const FIELDS = ["email", "masterKeys", "apiKey", "publicKey", "privateKey", "authVersion", "baseFolderUUID", "userId"]

// Windows: encrypt with DPAPI, so only this Windows user account can read the file.
function dpapi(method, base64) {
	const script =
		"$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
		"$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
		`[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${method}($b,$null,'CurrentUser'))`
	const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	return execFileSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
		input: base64,
		encoding: "utf8",
		windowsHide: true,
		stdio: ["pipe", "pipe", "pipe"]
	}).trim()
}

export function saveSession(config) {
	const data = Buffer.from(JSON.stringify(Object.fromEntries(FIELDS.map(k => [k, config[k]])))).toString("base64")
	const file = sessionPath()
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
	fs.writeFileSync(file, process.platform === "win32" ? dpapi("Protect", data) : data, { mode: 0o600 })
	if (process.platform !== "win32") fs.chmodSync(file, 0o600)
	return file
}

export function loadSession() {
	let raw
	try {
		raw = fs.readFileSync(sessionPath(), "utf8").trim()
	} catch (e) {
		if (e.code === "ENOENT") throw new Error("Not logged in to Filen. The user needs to run `npx filen-mcp login` in a terminal.")
		throw e
	}
	try {
		return JSON.parse(Buffer.from(process.platform === "win32" ? dpapi("Unprotect", raw) : raw, "base64").toString("utf8"))
	} catch {
		throw new Error("The saved Filen login can't be read. The user needs to run `npx filen-mcp login` again.")
	}
}

export const newSdk = config => new FilenSDK({ ...config, metadataCache: true, connectToSocket: false })

// Connects on first use, so the server starts (and explains itself) even before login.
export function lazySdk() {
	let sdk
	return () => (sdk ??= newSdk(loadSession()))
}
