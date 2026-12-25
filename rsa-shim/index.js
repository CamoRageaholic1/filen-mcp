// Stands in for js-crypto-key-utils, which depends on the unpatched elliptic library.
// The Filen SDK uses only one thing from it: new Key("der", der).export("pem"), for RSA keys.
const { createPrivateKey, createPublicKey } = require("node:crypto")

class Key {
	constructor(format, der) {
		if (format !== "der") throw new Error("Only DER keys are supported")
		this.der = der
	}

	async export(format) {
		if (format !== "pem") throw new Error("Only PEM export is supported")
		let key
		try {
			key = createPublicKey({ key: this.der, format: "der", type: "spki" })
		} catch {
			key = createPrivateKey({ key: this.der, format: "der", type: "pkcs8" })
		}
		return key.export({ format: "pem", type: key.type === "public" ? "spki" : "pkcs8" })
	}
}

exports.__esModule = true
exports.default = { Key }
