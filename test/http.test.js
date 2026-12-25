import { test, before, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import https from "node:https"
import os from "node:os"
import path from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { addDevice, removeDevice, devicesPath } from "../src/devices.js"
import { startHttp } from "../src/http.js"

const entry = path.join(import.meta.dirname, "..", "src")
const sdk = { api: () => ({ user: () => ({ info: async () => ({ email: "a@b.c" }) }) }) }
let dir, listener, url, cert, key

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "filen-mcp-http-"))
	process.env.FILEN_DEVICES_FILE = path.join(dir, "devices.json")
	cert = path.join(dir, "cert.pem")
	key = path.join(dir, "key.pem")
	execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "1", "-subj", "/CN=t", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore", env: { ...process.env, MSYS_NO_PATHCONV: "1" } })
	listener = await startHttp({ port: 0, cert, key, getSdk: () => sdk, localRoots: [] })
	url = `https://127.0.0.1:${listener.address().port}/mcp`
})
after(() => {
	listener?.closeAllConnections()
	listener?.close()
	delete process.env.FILEN_DEVICES_FILE
	fs.rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => fs.rmSync(devicesPath(), { force: true }))

// fetch over https that trusts only the test certificate, as a client with NODE_EXTRA_CA_CERTS would.
const fetchTls = (u, { method = "GET", headers, body } = {}) =>
	new Promise((resolve, reject) => {
		const req = https.request(u, { method, headers: Object.fromEntries(new Headers(headers)), ca: fs.readFileSync(cert), agent: false }, res => {
			const c = []
			res.on("data", d => c.push(d))
			res.on("end", () => resolve(new Response(res.statusCode === 202 ? null : Buffer.concat(c), { status: res.statusCode, headers: Object.entries(res.headers).map(([k, v]) => [k, String(v)]) })))
		})
		req.on("error", reject)
		req.end(body)
	})
const connect = async token => {
	const c = new Client({ name: "t", version: "1" })
	await c.connect(new StreamableHTTPClientTransport(new URL(url), { fetch: fetchTls, requestInit: { headers: token ? { Authorization: `Bearer ${token}` } : {} } }))
	return c
}
const names = async c => (await c.listTools()).tools.map(t => t.name)

test("no token, a wrong token and another scheme are all refused", async () => {
	const token = addDevice("laptop")
	for (const Authorization of [undefined, "Bearer nope", `Basic ${token}`, "Bearer ", `Bearer ${token}x`]) {
		for (const u of [url, url.replace("/mcp", "/")]) {
			const r = await fetchTls(u, { method: "POST", headers: Authorization ? { Authorization } : {}, body: "{}" })
			assert.equal(r.status, 401)
		}
	}
	await assert.rejects(connect())
})

test("with no devices registered, nobody gets in", async () => {
	await assert.rejects(connect("anything"))
})

test("each machine works with its own token, and revoking one leaves the other", async () => {
	const [a, b] = [addDevice("laptop"), addDevice("desktop")]
	const [ca, cb] = [await connect(a), await connect(b)]
	assert.match((await ca.callTool({ name: "filen_account", arguments: {} })).content[0].text, /a@b\.c/)
	removeDevice("laptop")
	await assert.rejects(ca.callTool({ name: "filen_account", arguments: {} }))
	assert.match((await cb.callTool({ name: "filen_account", arguments: {} })).content[0].text, /a@b\.c/)
})

test("a read-only machine gets no write tools; upload and download are off remotely", async () => {
	const ro = await names(await connect(addDevice("phone", { readOnly: true })))
	assert.ok(ro.includes("filen_list") && !ro.includes("filen_write") && !ro.includes("filen_trash"))
	const full = await names(await connect(addDevice("laptop")))
	assert.ok(full.includes("filen_write") && !full.includes("filen_upload") && !full.includes("filen_download"))
})

test("tokens are not stored, and names are unique", () => {
	const token = addDevice("laptop")
	assert.ok(!fs.readFileSync(devicesPath(), "utf8").includes(token))
	assert.throws(() => addDevice("laptop"), /already exists/)
	assert.throws(() => addDevice("bad name"), /Device names/)
	assert.throws(() => removeDevice("ghost"), /No device/)
})

test("refuses to serve the network without HTTPS", async () => {
	await assert.rejects(startHttp({ host: "0.0.0.0", port: 0 }), /without HTTPS/)
	const r = spawnSync(process.execPath, [path.join(entry, "index.js"), "--http"], { env: { ...process.env, FILEN_HTTP_HOST: "0.0.0.0", FILEN_TLS_CERT: "", FILEN_TLS_KEY: "" }, encoding: "utf8", timeout: 20000 })
	assert.equal(r.status, 1)
	assert.match(r.stderr, /without HTTPS/)
})

test("device commands work from the command line", () => {
	const run = (...a) => execFileSync(process.execPath, [path.join(entry, "index.js"), "device", ...a], { encoding: "utf8" })
	assert.match(run("add", "tablet", "--read-only"), /filenmcp_/)
	assert.match(run("list"), /tablet\tread-only/)
	run("remove", "tablet")
	assert.equal(run("list"), "")
})
