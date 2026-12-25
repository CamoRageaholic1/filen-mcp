import { test } from "node:test"
import assert from "node:assert/strict"
import { createPublicKey, generateKeyPairSync } from "node:crypto"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { FilenSDK } = require("@filen/sdk")
const utils = require("@filen/sdk/dist/node/crypto/utils.js")
const { Key } = require("js-crypto-key-utils").default

const pair = () => {
	const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 4096 })
	const both = (key, type) => ({ der: key.export({ format: "der", type }), pem: key.export({ format: "pem", type }) })
	return { pub: both(publicKey, "spki"), priv: both(privateKey, "pkcs8") }
}

test("the SDK loads the replacement, which has no dependencies", () => {
	const sdkRequire = createRequire(require.resolve("@filen/sdk"))
	const shim = sdkRequire("js-crypto-key-utils/package.json")
	assert.equal(shim.name, "filen-mcp-rsa-der-to-pem")
	assert.equal(shim.dependencies, undefined)
})

test("public and private keys convert to the right PEM through the SDK", async () => {
	const { pub, priv } = pair()
	assert.equal(await utils.derKeyToPem({ key: pub.der.toString("base64") }), pub.pem)
	assert.equal(await utils.derKeyToPem({ key: priv.der.toString("base64") }), priv.pem)
})

test("a private key is never turned into its public half", async () => {
	const { pub, priv } = pair()
	const pem = await new Key("der", priv.der).export("pem")
	assert.match(pem, /^-----BEGIN PRIVATE KEY-----/)
	assert.equal(createPublicKey(pem).export({ format: "pem", type: "spki" }), pub.pem)
})

test("sharing encryption works end to end with SDK-generated keys", async () => {
	const { publicKey, privateKey } = await utils.generateKeyPair()
	const crypto = new FilenSDK().crypto()
	const metadata = JSON.stringify({ name: "épreuve 😀.txt", key: "k".repeat(32) })
	const encrypted = await crypto.encrypt().metadataPublic({ metadata, publicKey })
	assert.notEqual(encrypted, metadata)
	assert.equal(await crypto.decrypt().metadataPrivate({ metadata: encrypted, privateKey }), metadata)

	const other = await utils.generateKeyPair()
	await assert.rejects(crypto.decrypt().metadataPrivate({ metadata: encrypted, privateKey: other.privateKey }))
})

test("bad input fails instead of producing a key", async () => {
	await assert.rejects(new Key("der", Buffer.from("not a key")).export("pem"))
	assert.throws(() => new Key("jwk", {}), /Only DER/)
	await assert.rejects(new Key("der", pair().pub.der).export("jwk"), /Only PEM/)
})
