// Network mode: MCP over HTTPS, where every machine signs in with its own token.
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { authenticate } from "./devices.js"
import { createServer } from "./server.js"

const MAX_BODY = 10 * 1024 * 1024
const isLoopback = host => ["127.0.0.1", "::1", "localhost"].includes(host)

async function readJson(req) {
	const chunks = []
	let size = 0
	for await (const chunk of req) {
		size += chunk.length
		if (size > MAX_BODY) throw Object.assign(new Error("Request is too large"), { status: 413 })
		chunks.push(chunk)
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"))
	} catch {
		throw Object.assign(new Error("Invalid JSON"), { status: 400 })
	}
}

export async function startHttp({ host = "127.0.0.1", port = 8787, cert, key, readOnly = false, ...options }) {
	if (Boolean(cert) !== Boolean(key)) throw new Error("Set both FILEN_TLS_CERT and FILEN_TLS_KEY.")
	if (!cert && !isLoopback(host)) throw new Error("Refusing to serve the network without HTTPS, because tokens could be intercepted. Set FILEN_TLS_CERT and FILEN_TLS_KEY.")

	const handler = async (req, res) => {
		const reply = (status, message, headers = {}) => {
			if (!res.headersSent) res.writeHead(status, { "Content-Type": "application/json", ...headers })
			res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }))
		}
		try {
			// Authenticate before looking at anything else in the request.
			const device = authenticate(req.headers.authorization)
			if (!device) {
				console.error(`${new Date().toISOString()} DENIED ${req.socket.remoteAddress}`)
				return reply(401, "A valid device token is required", { "WWW-Authenticate": "Bearer", Connection: "close" })
			}
			if (req.url.split("?")[0] !== "/mcp") return reply(404, "Not found")
			if (req.method !== "POST") return reply(405, "Method not allowed", { Allow: "POST" })

			const body = await readJson(req)
			for (const m of Array.isArray(body) ? body : [body]) {
				if (m?.method === "tools/call") console.error(`${new Date().toISOString()} ${device.name} ${JSON.stringify(m.params?.name)}`)
			}
			// Stateless: a fresh server per request, so nothing is shared between machines except the Filen login.
			const server = createServer({ ...options, readOnly: readOnly || device.readOnly })
			const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
			res.on("close", () => server.close().catch(() => {}))
			await server.connect(transport)
			await transport.handleRequest(req, res, body)
		} catch (e) {
			if (!e.status) console.error(e)
			reply(e.status ?? 500, e.status ? e.message : "Internal error")
		}
	}

	const listener = cert ? https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, handler) : http.createServer(handler)
	await new Promise((resolve, reject) => listener.once("error", reject).listen(port, host, resolve))
	return listener
}
