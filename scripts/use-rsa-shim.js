// Swaps js-crypto-key-utils (which needs the unpatched elliptic library) for rsa-shim.
// npm runs this as "prepare": after an install from source and before packing, never for people installing from npm.
// npm's own overrides can't do this: npm 10 and 11 resolve local folders in overrides differently.
import fs from "node:fs"
import path from "node:path"

const root = path.join(import.meta.dirname, "..")
const target = path.join(root, "node_modules", "js-crypto-key-utils")
if (!fs.existsSync(target)) throw new Error(`${target} is missing; run npm install first.`)
fs.rmSync(target, { recursive: true, force: true })
fs.cpSync(path.join(root, "rsa-shim"), target, { recursive: true })
