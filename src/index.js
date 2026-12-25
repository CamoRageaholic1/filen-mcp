#!/usr/bin/env node
import path from "node:path"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { runDevices } from "./devices.js"
import { startHttp } from "./http.js"
import { createServer } from "./server.js"
import { lazySdk } from "./session.js"

const [command, ...args] = process.argv.slice(2)

if (command === "login") await import("./login.js")
else if (command === "device") runDevices(args)
else if (command === undefined || command === "--http") await serve()
else {
	console.error("Usage: filen-mcp [--http] | login | device add <name> [--read-only] | device remove <name> | device list")
	process.exitCode = 1
}

async function serve() {
	// In stdio mode stdout carries the MCP protocol, so nothing else may write to it.
	console.log = console.info = console.debug = console.error

	const env = process.env
	const localRoots = env.FILEN_LOCAL_DIRS?.split(path.delimiter).filter(Boolean)
	const options = {
		getSdk: lazySdk(),
		readOnly: /^(1|true|yes)$/i.test(env.FILEN_READ_ONLY ?? ""),
		...(localRoots?.length && { localRoots })
	}

	if (command === "--http") {
		try {
			// Upload and download would use the server's disk, not the caller's, so they are off unless folders are set.
			const listener = await startHttp({
				localRoots: [],
				...options,
				host: env.FILEN_HTTP_HOST || undefined,
				port: Number(env.FILEN_HTTP_PORT || 8787),
				cert: env.FILEN_TLS_CERT,
				key: env.FILEN_TLS_KEY
			})
			const { address, port } = listener.address()
			console.error(`Filen MCP listening on ${env.FILEN_TLS_CERT ? "https" : "http"}://${address}:${port}/mcp`)
		} catch (e) {
			console.error(e.message)
			process.exit(1)
		}
	} else {
		await createServer(options).connect(new StdioServerTransport())
	}
}
