// One token per machine. Only token hashes are stored, and changes apply immediately without a restart.
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { sessionPath } from "./session.js"

export const devicesPath = () => process.env.FILEN_DEVICES_FILE || path.join(path.dirname(sessionPath()), "devices.json")

const sha256 = token => crypto.createHash("sha256").update(token).digest()

export function listDevices() {
	try {
		return JSON.parse(fs.readFileSync(devicesPath(), "utf8"))
	} catch (e) {
		if (e.code === "ENOENT") return []
		throw e
	}
}

function save(devices) {
	const file = devicesPath()
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
	// Write then rename, so the server never reads a half-written file.
	fs.writeFileSync(`${file}.tmp`, JSON.stringify(devices, null, 1), { mode: 0o600 })
	fs.renameSync(`${file}.tmp`, file)
}

export function addDevice(name, { readOnly = false } = {}) {
	if (!/^[\w.-]{1,64}$/.test(name ?? "")) throw new Error("Device names use letters, digits, dot, dash and underscore only.")
	const devices = listDevices()
	if (devices.some(d => d.name === name)) throw new Error(`"${name}" already exists. Remove it first to issue a new token.`)
	const token = `filenmcp_${crypto.randomBytes(32).toString("base64url")}`
	save([...devices, { name, readOnly, hash: sha256(token).toString("hex"), created: new Date().toISOString() }])
	return token
}

export function removeDevice(name) {
	const devices = listDevices()
	if (!devices.some(d => d.name === name)) throw new Error(`No device named "${name}".`)
	save(devices.filter(d => d.name !== name))
}

export function authenticate(header) {
	const token = /^Bearer (\S+)$/i.exec(header ?? "")?.[1]
	if (!token) return undefined
	const hash = sha256(token)
	return listDevices().find(d => crypto.timingSafeEqual(Buffer.from(d.hash, "hex"), hash))
}

function main([command, name, ...flags]) {
	if (command === "add") {
		const readOnly = flags.includes("--read-only")
		const token = addDevice(name, { readOnly })
		console.log(`Token for ${name}${readOnly ? " (read-only)" : ""}. It is shown only once:\n\n${token}`)
	} else if (command === "remove") {
		removeDevice(name)
		console.log(`${name} can no longer connect.`)
	} else if (command === "list") {
		for (const d of listDevices()) console.log(`${d.name}\t${d.readOnly ? "read-only" : "full"}\t${d.created}`)
	} else {
		throw new Error("Usage: devices.js add <name> [--read-only] | remove <name> | list")
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
	try {
		main(process.argv.slice(2))
	} catch (e) {
		console.error(e.message)
		process.exitCode = 1
	}
}
