// Interactive login. Run it yourself in a terminal: the password goes only to the Filen SDK.
import readline from "node:readline"
import { newSdk, saveSession } from "./session.js"

function ask(question, hidden = false) {
	return new Promise((resolve, reject) => {
		const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
		let answered = false
		rl.question(question, answer => {
			answered = true
			rl.close()
			if (hidden) process.stdout.write("\n")
			resolve(answer)
		})
		if (hidden) rl._writeToOutput = () => {}
		rl.on("close", () => answered || reject(new Error("Cancelled.")))
	})
}

async function main() {
	if (!process.stdin.isTTY) throw new Error("Run this in an interactive terminal.")
	const email = (await ask("Filen email: ")).trim()
	const password = await ask("Password (hidden): ", true)
	const sdk = newSdk({})
	try {
		await sdk.login({ email, password })
	} catch (e) {
		if (e?.code !== "enter_2fa") throw e
		const twoFactorCode = (await ask("Two-factor code: ")).trim()
		await sdk.login({ email, password, twoFactorCode })
	}
	console.log(`Logged in as ${email}. Session saved to ${saveSession(sdk.config)}`)
}

main().then(
	() => process.exit(0),
	e => {
		console.error(`Login failed: ${e.message}`)
		process.exit(1)
	}
)
