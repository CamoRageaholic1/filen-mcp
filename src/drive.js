// Path-based operations on top of the SDK's UUID-based cloud API.
// The SDK's own fs() class is avoided: it caches paths, so it acts on stale items after changes made elsewhere.
import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Readable } from "node:stream"

const posix = path.posix
const same = (a, b) => a.toLowerCase() === b.toLowerCase()
const undecryptable = item => item.name.startsWith("CANNOT_DECRYPT_NAME_")

export function cleanPath(p) {
	const parts = p.split("/").filter(Boolean)
	if (parts.some(s => s === "." || s === "..")) throw new Error(`Filen paths can't contain "." or "..": ${p}`)
	return "/" + parts.join("/")
}

export class Drive {
	constructor(sdk, localRoots) {
		this.sdk = sdk
		this.localRoots = localRoots
	}

	get cloud() {
		return this.sdk.cloud()
	}

	root() {
		return { type: "directory", uuid: this.sdk.config.baseFolderUUID, name: "/", path: "/", ancestors: [] }
	}

	async children(dir) {
		return await this.cloud.listDirectory({ uuid: dir.uuid })
	}

	// Filen names are case-insensitive; an exact match still wins.
	async child(dir, name) {
		const items = await this.children(dir)
		const item = items.find(i => i.name === name) ?? items.find(i => same(i.name, name))
		return item && { ...item, path: posix.join(dir.path, item.name), ancestors: [...dir.ancestors, dir.uuid] }
	}

	async find(p) {
		let item = this.root()
		for (const part of cleanPath(p).split("/").filter(Boolean)) {
			if (item.type !== "directory") return undefined
			item = await this.child(item, part)
			if (!item) return undefined
		}
		return item
	}

	async get(p, type) {
		const item = await this.find(p)
		if (!item) throw new Error(`Not found in Filen: ${cleanPath(p)}`)
		if (type && item.type !== type) throw new Error(`${item.path} is a ${item.type === "file" ? "file" : "folder"}, not a ${type === "file" ? "file" : "folder"}.`)
		return item
	}

	async ensureFolder(p) {
		let dir = this.root()
		for (const name of cleanPath(p).split("/").filter(Boolean)) {
			const next = await this.child(dir, name)
			if (next && next.type !== "directory") throw new Error(`${next.path} is a file, not a folder.`)
			dir = next ?? {
				type: "directory",
				uuid: await this.cloud.createDirectory({ name, parent: dir.uuid }),
				name,
				path: posix.join(dir.path, name),
				ancestors: [...dir.ancestors, dir.uuid]
			}
		}
		return dir
	}

	// Checks a destination before anything is changed, then creates its parent folder.
	async prepareTarget(p, overwrite) {
		const target = cleanPath(p)
		if (target === "/") throw new Error("Give a full destination path including the name.")
		const existing = await this.find(target)
		if (existing && !(overwrite && existing.type === "file")) {
			throw new Error(`${existing.path} already exists${existing.type === "file" ? "; set overwrite to replace it" : " and is a folder"}.`)
		}
		return { name: existing?.name ?? posix.basename(target), parent: await this.ensureFolder(posix.dirname(target)) }
	}

	async walk(dir) {
		const tree = await this.cloud.getDirectoryTree({ uuid: dir.uuid, skipCache: true })
		return Object.entries(tree)
			.filter(([key, item]) => key !== "/" && !undecryptable(item))
			.map(([key, item]) => ({ ...item, path: posix.join(dir.path, key) }))
	}

	async search({ query, folder = "/", type, limit }) {
		const dir = await this.get(folder, "directory")
		const q = query.toLowerCase()
		const re = /[*?]/.test(q) && new RegExp(`^${q.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "s")
		const hits = (await this.walk(dir)).filter(i => {
			const name = i.name.toLowerCase()
			return (!type || i.type === type) && (re ? re.test(name) : name.includes(q))
		})
		hits.sort((a, b) => a.path.localeCompare(b.path))
		return { total: hits.length, items: hits.slice(0, limit) }
	}

	async read(p, { offset = 0, length }) {
		const file = await this.get(p, "file")
		if (!file.key) throw new Error(`${file.path} can't be decrypted with this account's keys.`)
		const want = Math.max(0, Math.min(length, file.size - offset))
		if (want === 0) return { file, data: Buffer.alloc(0) }
		const stream = this.cloud.downloadFileToReadableStream({ ...pickFile(file), start: offset, end: offset + want - 1 })
		const chunks = []
		for await (const chunk of stream) chunks.push(Buffer.from(chunk))
		const data = Buffer.concat(chunks).subarray(0, want)
		if (data.length < want) throw new Error(`Download of ${file.path} was incomplete (${data.length} of ${want} bytes).`)
		return { file, data }
	}

	async write(p, content, overwrite) {
		const { name, parent } = await this.prepareTarget(p, overwrite)
		const item = await this.cloud.uploadLocalFileStream({ source: Readable.from([Buffer.from(content, "utf8")]), parent: parent.uuid, name })
		return { ...item, path: posix.join(parent.path, name) }
	}

	async move(from, to) {
		const item = await this.get(from)
		const target = cleanPath(to)
		if (item.path === "/" || target === "/") throw new Error("Can't move or replace the drive root.")
		if (item.path === target) return item
		const name = posix.basename(target)
		const existing = await this.find(target)
		// Same UUID means a case-only rename, which is fine.
		if (existing && existing.uuid !== item.uuid) throw new Error(`${existing.path} already exists. Move needs a free destination path.`)
		if (item.type === "directory" && same(target.slice(0, item.path.length + 1), item.path + "/")) throw new Error("Can't move a folder into itself.")
		const parent = await this.ensureFolder(posix.dirname(target))

		const { size, mime, lastModified, creation, hash, key } = item
		const metadata = item.type === "file" ? { name, size, mime, lastModified, creation, hash, key } : { name }
		if (name !== item.name) {
			if (item.type === "file") await this.cloud.renameFile({ uuid: item.uuid, metadata, name })
			else await this.cloud.renameDirectory({ uuid: item.uuid, name })
		}
		if (parent.uuid !== item.ancestors.at(-1)) {
			const args = { uuid: item.uuid, to: parent.uuid, metadata }
			if (item.type === "file") await this.cloud.moveFile(args)
			else await this.cloud.moveDirectory(args)
		}
		// The SDK swallows some rename errors, so confirm the result.
		const moved = (await this.children(parent)).find(i => i.uuid === item.uuid)
		if (moved?.name !== name) throw new Error(`Filen did not complete the move of ${item.path}. List both folders to see its current state.`)
		return { ...moved, path: posix.join(parent.path, name) }
	}

	async trash(p) {
		const item = await this.get(p)
		if (item.path === "/") throw new Error("Can't trash the drive root.")
		if (item.type === "file") await this.cloud.trashFile({ uuid: item.uuid })
		else await this.cloud.trashDirectory({ uuid: item.uuid })
		return item
	}

	async restore(uuid) {
		const item = (await this.cloud.listTrash()).find(i => i.uuid === uuid)
		if (!item) throw new Error("No trashed item has that uuid.")
		if (item.type === "file") await this.cloud.restoreFile({ uuid })
		else await this.cloud.restoreDirectory({ uuid })
		return item
	}

	// Resolves symlinks and refuses anything outside the allowed local folders.
	async local(p) {
		if (!path.isAbsolute(p)) throw new Error(`Local path must be absolute: ${p}`)
		const real = await realish(path.resolve(p))
		for (const root of this.localRoots) {
			const rel = path.relative(await realish(path.resolve(root)), real)
			if (rel === "" || (!path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..")) return real
		}
		throw new Error(`Local path is outside the allowed folders (${this.localRoots.join(", ")}). The user can change these with FILEN_LOCAL_DIRS.`)
	}

	async upload(localPath, remotePath, overwrite, abortSignal) {
		const source = await this.local(localPath)
		const stat = await fs.stat(source)
		const { name, parent } = await this.prepareTarget(remotePath, overwrite && stat.isFile())
		const args = { source, parent: parent.uuid, name, abortSignal }
		if (stat.isDirectory()) {
			// The SDK follows links, which could pull in files from outside the allowed folders.
			const entries = await fs.readdir(source, { recursive: true, withFileTypes: true })
			const link = entries.find(e => e.isSymbolicLink())
			if (link) throw new Error(`Folder contains a symbolic link (${path.join(link.parentPath, link.name)}); remove it or upload files individually.`)
			await this.cloud.uploadLocalDirectory({ ...args, throwOnSingleFileUploadError: true })
		} else {
			await this.cloud.uploadLocalFile(args)
		}
		return { type: stat.isDirectory() ? "directory" : "file", path: posix.join(parent.path, name), size: stat.isDirectory() ? undefined : stat.size }
	}

	async download(remotePath, localPath, abortSignal) {
		const item = await this.get(remotePath)
		let dest = await this.local(localPath)
		if ((await statOrNull(dest))?.isDirectory()) {
			const name = item.path === "/" ? "Filen" : item.name
			if (/[\\/:*?"<>|\0]/.test(name) || /^\.+$/.test(name)) throw new Error("This item's name isn't a safe local file name; give a full local path including a new name.")
			dest = await this.local(path.join(dest, name))
		}
		// The SDK recursively deletes whatever is at its destination, so it only ever gets a fresh temporary path.
		if (await statOrNull(dest)) throw new Error(`${dest} already exists; choose another local path.`)
		const tmp = path.join(path.dirname(dest), `.filen-${randomUUID()}.part`)
		let skipped = 0
		await fs.mkdir(path.dirname(dest), { recursive: true })
		try {
			if (item.type === "file") {
				if (!item.key) throw new Error(`${item.path} can't be decrypted with this account's keys.`)
				await this.cloud.downloadFileToLocal({ ...pickFile(item), to: tmp, abortSignal })
				const got = (await fs.stat(tmp)).size
				if (got !== item.size) throw new Error(`Download was incomplete (${got} of ${item.size} bytes).`)
			} else {
				const expected = (await this.walk(item)).filter(i => i.type === "file").length
				await this.cloud.downloadDirectoryToLocal({ uuid: item.uuid, to: tmp, abortSignal })
				const got = (await fs.readdir(tmp, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).length
				skipped = Math.max(0, expected - got)
			}
			if (await statOrNull(dest)) throw new Error(`${dest} already exists; choose another local path.`)
			await fs.rename(tmp, dest)
		} finally {
			await fs.rm(tmp, { recursive: true, force: true })
		}
		return { path: item.path, local_path: dest, ...(skipped && { warning: `${skipped} file(s) could not be saved, e.g. because of names this system doesn't allow.` }) }
	}

	async link(item) {
		const s = await this.cloud.publicLinkStatus({ type: item.type, uuid: item.uuid })
		if (item.type === "file" ? !s.enabled : !s.exists) return null
		const key = item.type === "file" ? item.key : await this.sdk.crypto().decrypt().folderLinkKey({ metadata: s.key })
		return {
			uuid: s.uuid,
			url: `https://drive.filen.io/${item.type === "file" ? "d" : "f"}/${s.uuid}#${key}`,
			expires: s.expirationText ?? "never",
			password_protected: Boolean(s.password)
		}
	}

	async createLink(p, { password, expires }) {
		const item = await this.get(p)
		if (item.path === "/") throw new Error("Can't share the whole drive.")
		if (await this.link(item)) throw new Error(`${item.path} already has a public link. Disable it first to change its settings.`)
		const linkUUID = await this.cloud.enablePublicLink({ type: item.type, uuid: item.uuid })
		if (password || expires !== "never") {
			try {
				await this.cloud.editPublicLink({ type: item.type, itemUUID: item.uuid, linkUUID, password, expiration: expires })
			} catch (e) {
				// Never leave a link public without the protection that was asked for.
				await this.cloud.disablePublicLink({ type: item.type, itemUUID: item.uuid, linkUUID })
				throw e
			}
		}
		const link = await this.link(item)
		if (!link) throw new Error("Filen did not create the link. An empty folder can't be shared.")
		return { path: item.path, ...link }
	}

	async disableLink(p) {
		const item = await this.get(p)
		const link = await this.link(item)
		if (!link) return { path: item.path, disabled: false, note: "It had no public link." }
		await this.cloud.disablePublicLink({ type: item.type, itemUUID: item.uuid, linkUUID: link.uuid })
		if (await this.link(item)) throw new Error("The public link is still active; disable it in the Filen app.")
		return { path: item.path, disabled: true }
	}
}

const pickFile = ({ uuid, bucket, region, chunks, version, key, size }) => ({ uuid, bucket, region, chunks, version, key, size })

const statOrNull = p => fs.lstat(p).catch(e => (e.code === "ENOENT" ? null : Promise.reject(e)))

// realpath that also works for paths that don't exist yet.
async function realish(p) {
	try {
		return await fs.realpath(p)
	} catch (e) {
		if (e.code !== "ENOENT") throw e
		if (await statOrNull(p)) throw new Error(`Broken symbolic link: ${p}`)
		const parent = path.dirname(p)
		return parent === p ? p : path.join(await realish(parent), path.basename(p))
	}
}
