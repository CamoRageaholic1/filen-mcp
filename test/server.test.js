import { test, beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { createServer } from "../src/server.js"
import { saveSession, loadSession, newSdk } from "../src/session.js"

const KEY = "SECRET-FILE-KEY"

// In-memory stand-in that copies the real SDK's signatures and hazards.
function fakeSdk() {
	const items = new Map()
	const trash = new Map()
	const links = new Map()
	const add = (type, parent, name, data) => {
		const uuid = randomUUID()
		const mime = name.endsWith(".png") ? "image/png" : "text/plain"
		items.set(uuid, { type, uuid, parent, name, lastModified: 1e12, timestamp: 1e12, size: data?.length ?? 0, ...(type === "file" && { data, key: KEY, mime }) })
		return uuid
	}
	const replaceFile = (parent, name, data) => {
		for (const i of items.values()) if (i.parent === parent && i.name === name) items.delete(i.uuid)
		return items.get(add("file", parent, name, data))
	}
	const cloud = {
		calls: [],
		async listDirectory({ uuid }) { return [...items.values()].filter(i => i.parent === uuid) },
		async createDirectory({ name, parent }) { return add("directory", parent, name) },
		async getDirectoryTree({ uuid }) {
			const out = { "/": { type: "directory", name: "x", uuid, parent: "base" } }
			const rec = (id, pre) => { for (const i of items.values()) if (i.parent === id) { out[pre + i.name] = i; rec(i.uuid, pre + i.name + "/") } }
			rec(uuid, "/")
			return out
		},
		downloadFileToReadableStream({ uuid, start, end }) { return new Blob([items.get(uuid).data.subarray(start, end + 1)]).stream() },
		async uploadLocalFileStream({ source, parent, name }) {
			const c = []
			for await (const x of source) c.push(x)
			return replaceFile(parent, name, Buffer.concat(c))
		},
		async uploadLocalFile({ source, parent, name }) { return replaceFile(parent, name, fs.readFileSync(source)) },
		async uploadLocalDirectory({ source, parent, name }) {
			const id = add("directory", parent, name)
			for (const f of fs.readdirSync(source)) replaceFile(id, f, fs.readFileSync(path.join(source, f)))
		},
		async renameFile({ uuid, name }) { if (!cloud.failRename) items.get(uuid).name = name },
		async renameDirectory({ uuid, name }) { items.get(uuid).name = name },
		async moveFile({ uuid, to }) { items.get(uuid).parent = to },
		async moveDirectory({ uuid, to }) { items.get(uuid).parent = to },
		async trashFile({ uuid }) { trash.set(uuid, items.get(uuid)); items.delete(uuid) },
		async trashDirectory(a) { await cloud.trashFile(a) },
		async listTrash() { return [...trash.values()] },
		async restoreFile({ uuid }) { items.set(uuid, trash.get(uuid)); trash.delete(uuid) },
		async restoreDirectory(a) { await cloud.restoreFile(a) },
		async downloadFileToLocal({ uuid, to }) { fs.rmSync(to, { recursive: true, force: true }); fs.writeFileSync(to, items.get(uuid).data) },
		async downloadDirectoryToLocal({ uuid, to }) {
			fs.rmSync(to, { recursive: true, force: true }); fs.mkdirSync(to)
			for (const i of items.values()) if (i.parent === uuid && i.type === "file") fs.writeFileSync(path.join(to, i.name), i.data)
		},
		async publicLinkStatus({ type, uuid }) {
			const l = links.get(uuid)
			return type === "file" ? { enabled: !!l, ...l } : l ? { exists: true, key: "enc", ...l } : { exists: false }
		},
		async enablePublicLink({ uuid }) { const id = randomUUID(); links.set(uuid, { uuid: id, expirationText: "never", password: null }); return id },
		async editPublicLink({ itemUUID, password, expiration }) {
			if (cloud.failEdit) throw new Error("edit failed")
			Object.assign(links.get(itemUUID), { password: password ? "notempty" : null, expirationText: expiration })
		},
		async disablePublicLink({ itemUUID }) { links.delete(itemUUID) }
	}
	return {
		config: { baseFolderUUID: "root" }, items, links, cloudObj: cloud, add,
		cloud: () => cloud,
		crypto: () => ({ decrypt: () => ({ folderLinkKey: async () => "FOLDERKEY" }) }),
		api: () => ({ user: () => ({ info: async () => ({ email: "a@b.c", storageUsed: 1, maxStorage: 2 }) }) })
	}
}

let sdk, client, dir, docs
const connect = async opts => {
	const c = new Client({ name: "t", version: "1" })
	const [a, b] = InMemoryTransport.createLinkedPair()
	await Promise.all([createServer({ getSdk: () => sdk, localRoots: [dir], ...opts }).connect(a), c.connect(b)])
	return c
}
const raw = (name, args = {}) => client.callTool({ name, arguments: args })
const ok = async (name, args) => {
	const r = await raw(name, args)
	assert.ok(!r.isError, r.content[0].text)
	assert.ok(name.endsWith("link") || !JSON.stringify(r).includes(KEY), "leaked file key")
	return JSON.parse(r.content[0].text)
}
const fails = async (name, args, re) => {
	const r = await raw(name, args)
	assert.ok(r.isError, "expected failure")
	assert.match(r.content[0].text, re)
}

beforeEach(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "filen-mcp-test-"))
	sdk = fakeSdk()
	docs = sdk.add("directory", "root", "Docs")
	sdk.add("file", docs, "a.txt", Buffer.from("hello"))
	client = await connect()
})
afterEach(async () => {
	await client.close()
	fs.rmSync(dir, { recursive: true, force: true })
})

test("list, info, search and account", async () => {
	assert.equal((await ok("filen_list")).items[0].path, "/Docs")
	assert.equal((await ok("filen_info", { path: "/docs/A.TXT" })).path, "/Docs/a.txt")
	assert.equal((await ok("filen_search", { query: "*.txt" })).items[0].path, "/Docs/a.txt")
	assert.equal((await ok("filen_search", { query: "A", type: "file", folder: "/Docs" })).total, 1)
	assert.equal((await ok("filen_search", { query: "*.tx" })).total, 0)
	assert.equal((await ok("filen_account")).email, "a@b.c")
	await fails("filen_info", { path: "/nope" }, /Not found/)
	await fails("filen_info", { path: "/Docs/../x" }, /can't contain/)
})

test("paged reads never split characters", async () => {
	const text = "aé€😀".repeat(20)
	sdk.add("file", docs, "u.txt", Buffer.from(text))
	for (const max_bytes of [4, 5, 7, 50]) {
		let out = "", offset = 0
		for (;;) {
			const r = await raw("filen_read", { path: "/Docs/u.txt", offset, max_bytes })
			out += r.content[0].text
			const m = r.content[1]?.text.match(/next_offset=(\d+)/)
			if (!m) break
			assert.ok(+m[1] > offset)
			offset = +m[1]
		}
		assert.equal(out, text)
	}
})

test("images are viewable, binaries are refused", async () => {
	sdk.add("file", docs, "p.png", Buffer.from([1, 0, 2]))
	sdk.add("file", docs, "b.bin", Buffer.from([1, 0, 2]))
	assert.equal((await raw("filen_read", { path: "/Docs/p.png" })).content[0].type, "image")
	await fails("filen_read", { path: "/Docs/b.bin" }, /not a text file/)
})

test("write creates parents and only overwrites when told to", async () => {
	await ok("filen_write", { path: "/New/Sub/n.txt", content: "1" })
	await fails("filen_write", { path: "/New/Sub/n.txt", content: "2" }, /already exists/)
	await ok("filen_write", { path: "/New/Sub/n.txt", content: "2", overwrite: true })
	assert.equal((await raw("filen_read", { path: "/New/Sub/n.txt" })).content[0].text, "2")
	await fails("filen_write", { path: "/Docs", content: "x", overwrite: true }, /is a folder/)
})

test("move: rename, relocate, collisions, self-nesting, swallowed errors", async () => {
	assert.equal((await ok("filen_move", { from: "/Docs/a.txt", to: "/Docs/A.txt" })).path, "/Docs/A.txt")
	assert.equal((await ok("filen_move", { from: "/Docs/A.txt", to: "/Else/b.txt" })).path, "/Else/b.txt")
	sdk.add("file", docs, "c.txt", Buffer.from("c"))
	await fails("filen_move", { from: "/Docs/c.txt", to: "/Else/b.txt" }, /already exists/)
	await fails("filen_move", { from: "/Docs", to: "/docs/in" }, /into itself/)
	sdk.cloudObj.failRename = true
	await fails("filen_move", { from: "/Docs/c.txt", to: "/Docs/d.txt" }, /did not complete/)
})

test("trash and restore", async () => {
	const { uuid } = await ok("filen_trash", { path: "/Docs/a.txt" })
	await fails("filen_info", { path: "/Docs/a.txt" }, /Not found/)
	assert.equal((await ok("filen_list_trash")).items[0].uuid, uuid)
	await ok("filen_restore", { uuid })
	await ok("filen_info", { path: "/Docs/a.txt" })
	await fails("filen_trash", { path: "/" }, /root/)
})

test("download never deletes or replaces local data", async () => {
	fs.writeFileSync(path.join(dir, "keep.txt"), "precious")
	const r = await ok("filen_download", { path: "/Docs/a.txt", local_path: dir })
	assert.equal(fs.readFileSync(r.local_path, "utf8"), "hello")
	await fails("filen_download", { path: "/Docs/a.txt", local_path: dir }, /already exists/)
	await fails("filen_download", { path: "/Docs/a.txt", local_path: path.join(dir, "keep.txt") }, /already exists/)
	await ok("filen_download", { path: "/Docs", local_path: dir })
	assert.equal(fs.readFileSync(path.join(dir, "keep.txt"), "utf8"), "precious")
	assert.deepEqual(fs.readdirSync(dir).sort(), ["Docs", "a.txt", "keep.txt"])
})

test("local access stays inside the allowed folders", async () => {
	const outside = fs.mkdtempSync(path.join(os.tmpdir(), "filen-mcp-out-"))
	try {
		fs.writeFileSync(path.join(outside, "s.txt"), "s")
		await fails("filen_upload", { local_path: path.join(outside, "s.txt"), path: "/s.txt" }, /outside the allowed/)
		await fails("filen_upload", { local_path: dir + "/../" + path.basename(outside) + "/s.txt", path: "/s.txt" }, /outside the allowed/)
		await fails("filen_download", { path: "/Docs/a.txt", local_path: path.join(outside, "x") }, /outside the allowed/)
		fs.symlinkSync(outside, path.join(dir, "link"), "junction")
		await fails("filen_upload", { local_path: path.join(dir, "link", "s.txt"), path: "/s.txt" }, /outside the allowed/)
		await fails("filen_upload", { local_path: dir, path: "/all" }, /symbolic link/)
	} finally {
		fs.rmSync(outside, { recursive: true, force: true })
	}
})

test("upload file and folder", async () => {
	fs.mkdirSync(path.join(dir, "f"))
	fs.writeFileSync(path.join(dir, "f", "1.txt"), "one")
	await ok("filen_upload", { local_path: path.join(dir, "f"), path: "/Up" })
	await ok("filen_info", { path: "/Up/1.txt" })
	await fails("filen_upload", { local_path: path.join(dir, "f"), path: "/Up", overwrite: true }, /is a folder/)
	await fails("filen_upload", { local_path: path.join(dir, "f", "1.txt"), path: "/Up/1.txt" }, /already exists/)
	await ok("filen_upload", { local_path: path.join(dir, "f", "1.txt"), path: "/Up/1.txt", overwrite: true })
})

test("public links", async () => {
	assert.equal((await ok("filen_get_link", { path: "/Docs/a.txt" })).url, null)
	const l = await ok("filen_create_link", { path: "/Docs/a.txt", password: "pw" })
	assert.match(l.url, /^https:\/\/drive\.filen\.io\/d\/[\w-]+#SECRET-FILE-KEY$/)
	assert.deepEqual([l.password_protected, l.expires], [true, "7d"])
	assert.equal((await ok("filen_disable_link", { path: "/Docs/a.txt" })).disabled, true)
	assert.match((await ok("filen_create_link", { path: "/Docs" })).url, /\/f\/[\w-]+#FOLDERKEY$/)
	sdk.cloudObj.failEdit = true
	await fails("filen_create_link", { path: "/Docs/a.txt", password: "pw" }, /edit failed/)
	assert.equal(sdk.links.size, 1, "unprotected link must be removed")
})

test("read-only mode exposes no write tools, and timeouts are reported", async () => {
	const ro = await connect({ readOnly: true, timeoutMs: 50 })
	const names = (await ro.listTools()).tools.map(t => t.name).sort()
	assert.deepEqual(names, ["filen_account", "filen_get_link", "filen_info", "filen_list", "filen_list_trash", "filen_read", "filen_search"])
	sdk.cloudObj.listDirectory = () => new Promise(() => {})
	assert.match((await ro.callTool({ name: "filen_info", arguments: { path: "/x" } })).content[0].text, /did not respond/)
	await ro.close()
})

test("the real SDK has every method the server uses", () => {
	const config = { apiKey: "x".repeat(64), masterKeys: ["k"], publicKey: "p", privateKey: "p", baseFolderUUID: "u", authVersion: 2, userId: 5 }
	const real = newSdk(config)
	for (const m of Object.keys(sdk.cloudObj).filter(k => typeof sdk.cloudObj[k] === "function")) assert.equal(typeof real.cloud()[m], "function", m)
	assert.equal(typeof real.crypto().decrypt().folderLinkKey, "function")
	assert.equal(typeof real.api(3).user().info, "function")
})

test("real SDK: metadata encryption round-trips", async () => {
	const { FilenSDK } = createRequire(import.meta.url)("@filen/sdk")
	const s = new FilenSDK({ masterKeys: ["a".repeat(64)], authVersion: 2 })
	const metadata = await s.crypto().encrypt().metadata({ metadata: JSON.stringify({ name: "x" }) })
	assert.equal((await s.crypto().decrypt().folderMetadata({ metadata })).name, "x")
})

test("session is saved without the password and unreadable as plain text", () => {
	process.env.FILEN_SESSION_FILE = path.join(dir, "session")
	try {
		assert.throws(loadSession, /filen-mcp login/)
		saveSession({ email: "a@b.c", password: "hunter2", masterKeys: ["mk"], apiKey: "ak", authVersion: 2, userId: 5 })
		const s = loadSession()
		assert.equal(s.apiKey, "ak")
		assert.equal(s.password, undefined)
		if (process.platform === "win32") assert.ok(!Buffer.from(fs.readFileSync(process.env.FILEN_SESSION_FILE, "utf8"), "base64").includes("ak"))
	} finally {
		delete process.env.FILEN_SESSION_FILE
	}
})

test("starts over stdio and explains a missing login", async () => {
	const c = new Client({ name: "t", version: "1" })
	const entry = path.join(import.meta.dirname, "..", "src", "index.js")
	await c.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env: { ...process.env, FILEN_SESSION_FILE: path.join(dir, "none") } }))
	assert.equal((await c.listTools()).tools.length, 16)
	const r = await c.callTool({ name: "filen_list", arguments: {} })
	assert.ok(r.isError)
	assert.match(r.content[0].text, /filen-mcp login/)
	await c.close()
})
