import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createJiti } from "jiti";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, createCodemodeExtension, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

const customFooter = (await createJiti(import.meta.url).import("../index.ts")).default;
const theme = { fg: (_token, text) => text, bg: (_token, text) => text, bold: (text) => text };

async function fixture({ persisted = false, withFooter = true, mode = "tui" } = {}) {
	const directory = await mkdtemp(join(tmpdir(), "footer-context-"));
	const skills = await Promise.all(["skill-alpha", "skill-beta"].map(async (name) => {
		const baseDir = join(directory, name);
		await mkdir(baseDir);
		const filePath = join(baseDir, "SKILL.md");
		const content = `---\nname: ${name}\ndescription: Fixture skill.\n---\nFollow the complete ${name} instructions.\n`;
		await writeFile(filePath, content);
		return { name, description: "Fixture skill.", filePath, baseDir, source: "test", disableModelInvocation: false };
	}));
	const faux = fauxProvider({ provider: "footer-test", models: [{ id: "local", contextWindow: 1_000_000 }], tokensPerSecond: 0 });
	let manager = persisted ? SessionManager.create(directory, join(directory, "sessions")) : SessionManager.inMemory(directory);
	let session;
	const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false, keepRecentTokens: 1 }, retry: { enabled: false } });
	let edits = [];
	let firstKeptEntryId;
	let events;
	let header;
	let footer;
	const errors = [];
	const render = () => header.render(200).join("\n");
	const tui = { terminal: { rows: 60 }, requestRender() { header?.render(200); footer?.render(200); } };
	async function start() {
		const resourceLoader = new DefaultResourceLoader({
			cwd: directory, agentDir: directory, settingsManager,
			noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
			skillsOverride: () => ({ skills, diagnostics: [] }),
			extensionFactories: [
				...(withFooter ? [customFooter] : []),
				createCodemodeExtension({ models: false }),
				(pi) => {
					events = pi.events;
					pi.registerProvider(faux.provider);
					pi.registerVirtualModel({
						provider: "footer-router", id: "router", name: "Router", contextWindow: 2_000_000,
						route: () => ({ model: faux.getModel(), thinkingLevel: "off" }),
					});
					pi.on("session_before_compact", (event) => ({
						compaction: { summary: "Earlier skills were summarized.", firstKeptEntryId, tokensBefore: event.preparation.tokensBefore },
					}));
					pi.on("turn_end", (event) => {
						const pending = edits;
						edits = [];
						return { entries: [...event.entries, ...pending] };
					});
				},
			],
		});
		await resourceLoader.reload();
		assert.deepEqual(resourceLoader.getExtensions().errors, []);
		({ session } = await createAgentSession({
			cwd: directory, agentDir: directory, model: faux.getModel(), thinkingLevel: "off",
			resourceLoader, settingsManager, sessionManager: manager, tools: ["read", "bash", "edit", "write", "codemode"],
		}));
		await session.bindExtensions({
			mode,
			uiContext: {
				setFooter(factory) {
					footer = factory(tui, theme, { getGitBranch: () => null, onBranchChange: () => () => {}, getExtensionStatuses: () => new Map() });
				},
				setWidget(_name, factory) { header = factory(tui, theme); },
				notify() {},
			},
			onError: (error) => errors.push(error),
		});
	}
	// Pi's runtime ends a session this way. The footer's git read can outlive a turn, so the order matters.
	async function close() {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}
	await start();
	return {
		get session() { return session; },
		get manager() { return manager; },
		faux, skills, render, errors, directory,
		footerAt: (width) => footer.render(width).join("\n"),
		async reopen(nextMode = mode) {
			const sessionFile = manager.getSessionFile();
			await close();
			mode = nextMode;
			manager = SessionManager.open(sessionFile);
			await start();
		},
		/** What pi-shallow-fork does with saved records: only those an extension asks for come along. */
		async reopenShallowFork() {
			const types = new Set();
			events.emit("shallow-fork:records", types);
			const kept = manager.getBranch().filter((entry) => entry.type !== "custom" || types.has(entry.customType));
			const file = join(directory, "fork.jsonl");
			const lines = [manager.getHeader(), ...kept.map((entry, index) => ({ ...entry, parentId: kept[index - 1]?.id ?? null }))];
			await writeFile(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
			await close();
			manager = SessionManager.open(file);
			await start();
		},
		async dispose() {
			await close();
			await rm(directory, { recursive: true, force: true });
		},
		async compact(keptEntryId) {
			firstKeptEntryId = keptEntryId;
			await session.compact();
			assert.deepEqual(errors, []);
		},
		async edit(targetId, content) {
			await this.editMany([{ type: "context_edit", targetId, replacement: content === null ? null : { content } }]);
		},
		async editMany(entries, inspectNextRequest) {
			edits = entries;
			faux.setResponses(inspectNextRequest ? [
				fauxAssistantMessage(fauxToolCall("read", { path: skills[1].filePath })),
				(context) => {
					inspectNextRequest(context, render());
					return fauxAssistantMessage("Verified in the same run.");
				},
			] : [fauxAssistantMessage("Edited.")]);
			await session.prompt("Apply the queued context edit.");
			assert.deepEqual(errors, [], "The real Pi extension runtime must not report errors");
			const lastAssistant = session.messages.findLast((message) => message.role === "assistant");
			assert.notEqual(lastAssistant.stopReason, "error", lastAssistant.errorMessage);
		},
		async runScript(code) {
			faux.setResponses([fauxAssistantMessage(fauxToolCall("codemode", { code })), fauxAssistantMessage("Script seen.")]);
			await session.prompt("Run the script.");
			assert.deepEqual(errors, []);
			return manager.getBranch().findLast((entry) => entry.type === "message" && entry.message.role === "toolResult");
		},
		async runBash(command) {
			faux.setResponses([fauxAssistantMessage(fauxToolCall("bash", { command })), fauxAssistantMessage("Output seen.")]);
			await session.prompt("Run the command.");
			assert.deepEqual(errors, []);
		},
		async load() {
			for (const { name, filePath } of skills) {
				faux.setResponses([
					fauxAssistantMessage(fauxToolCall("read", { path: filePath })),
					fauxAssistantMessage("Loaded."),
				]);
				await session.prompt(`Load ${name}.`);
			}
			assert.deepEqual(errors, []);
			assert.match(render(), /skill-alpha/);
			assert.match(render(), /skill-beta/);
		},
	};
}

test("the real Pi footer renders one cache summary and drops only its optional suffix when space runs out", async () => {
	const setup = await fixture();
	try {
		setup.manager.appendMessage({
			...fauxAssistantMessage("Cached response."),
			provider: "footer-test", model: "local",
			usage: {
				input: 940_000, output: 10, cacheRead: 38_000_000, cacheWrite: 0, totalTokens: 38_940_010,
				cost: { input: 0, output: 0, cacheRead: 0.1, cacheWrite: 0, total: 0.1 },
			},
		});
		const wide = setup.footerAt(240);
		assert.match(wide, /cache 97\.6% session \(38M reused\)/);
		assert.doesNotMatch(wide, /reused \/|\bnew\b/);
		const suffixBoundary = wide.length;
		assert.equal(setup.footerAt(suffixBoundary), wide.replace(" (38M reused)", ""), "One column short must remove only the optional suffix in the real SDK-bound footer");
		assert.deepEqual(setup.errors, []);
		assert.equal(setup.faux.state.callCount, 0, "Rendering saved usage must not send a model request");
	} finally {
		await setup.dispose();
	}
});

test("the context numbers are Pi's: from the last entries, and from Pi itself after a context edit", async () => {
	const setup = await fixture();
	try {
		setup.manager.appendMessage({ role: "user", content: "x", timestamp: Date.now() });
		setup.manager.appendMessage({
			...fauxAssistantMessage("Answer."),
			provider: "footer-test", model: "local",
			usage: {
				input: 399_990, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 400_000,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		});
		const followUp = setup.manager.appendMessage({ role: "user", content: "y".repeat(400_000), timestamp: Date.now() });
		assert.equal(setup.session.getContextUsage().tokens, 500_000, "Pi counts the response's usage and a quarter of the later characters");
		assert.match(setup.footerAt(240), /context \S50% {2}500k \/ 1\.0M tokens/);
		setup.manager.appendContextEdit(followUp, { content: "y".repeat(40_000) });
		assert.equal(setup.session.getContextUsage().tokens, 10_003, "After an edit Pi no longer trusts the response's usage");
		assert.match(setup.footerAt(240), /context \S1% {2}10k \/ 1\.0M tokens/);
	} finally {
		await setup.dispose();
	}
});

test("with a model that routes to other models, the window is the routed model's, as in Pi", async () => {
	const setup = await fixture();
	try {
		// Pi routes only to a provider with credentials.
		await setup.session.modelRuntime.setRuntimeApiKey("footer-test", "unused");
		await setup.session.setModel(setup.session.modelRuntime.getModel("footer-router", "router"));
		setup.faux.setResponses([fauxAssistantMessage("Routed.")]);
		await setup.session.prompt("Answer through the router.");
		assert.equal(setup.session.getContextUsage().contextWindow, 1_000_000);
		assert.match(setup.footerAt(240), / \/ 1\.0M tokens/, "The router's own 2M window is only what Pi shows before the first response");
		assert.deepEqual(setup.errors, []);
	} finally {
		await setup.dispose();
	}
});

test("with the footer, a run makes Pi read the whole context only once more per model request", async () => {
	const reads = [];
	for (const withFooter of [false, true]) {
		const setup = await fixture({ withFooter });
		// Before a session's first response only Pi knows the size, so the count starts after one.
		setup.faux.setResponses([fauxAssistantMessage("Ready.")]);
		await setup.session.prompt("Start.");
		const prototype = Object.getPrototypeOf(setup.manager);
		const { buildSessionProjection } = prototype;
		let count = 0;
		prototype.buildSessionProjection = function (...args) {
			count += 1;
			return buildSessionProjection.apply(this, args);
		};
		try {
			const toolRound = () => fauxAssistantMessage(fauxToolCall("read", { path: setup.skills[0].filePath }));
			setup.faux.setResponses([toolRound(), toolRound(), toolRound(), fauxAssistantMessage("Done.")]);
			await setup.session.prompt("Work.");
			assert.equal(setup.faux.state.callCount, 5);
			reads.push(count);
		} finally {
			prototype.buildSessionProjection = buildSessionProjection;
			await setup.dispose();
		}
	}
	const [without, withFooter] = reads;
	assert.equal(withFooter - without, 4, `Pi read the context ${without} times without the footer and ${withFooter} times with it`);
});

test("compaction removes summarized skills while retaining verbatim skills", async () => {
	const setup = await fixture();
	try {
		await setup.load();
		const kept = setup.manager.getBranch().find((entry) => entry.type === "message" && entry.message.role === "user" && entry.message.content.some((block) => block.type === "text" && block.text === "Load skill-beta."));
		assert.ok(kept, "The second skill has its own user-message span");
		await setup.compact(kept.id);
		assert.doesNotMatch(setup.render(), /skill-alpha/, "A summarized read must no longer be listed");
		assert.match(setup.render(), /skill-beta/, "A retained read must still be listed");
		assert.ok(setup.manager.buildSessionProjection().messages.some((message) => message.role === "compactionSummary"));
		setup.faux.setResponses([(context) => {
			const results = context.messages.filter((message) => message.role === "toolResult");
			assert.equal(results.length, 1, "Only the retained read reaches the provider");
			assert.match(results[0].content[0].text, /skill-beta/);
			return fauxAssistantMessage("Compacted.");
		}]);
		await setup.session.prompt("Continue after compaction.");
		assert.equal(setup.session.getLastAssistantText(), "Compacted.");
	} finally {
		await setup.dispose();
	}
});

test("a compaction committed at turn_end invalidates the already-rendered skill snapshot", async () => {
	const setup = await fixture();
	try {
		await setup.load();
		const kept = setup.manager.getBranch().find((entry) => entry.type === "message" && entry.message.role === "user" && entry.message.content.some((block) => block.type === "text" && block.text === "Load skill-beta."));
		await setup.editMany([{ type: "compaction", summary: "Summarized skill-alpha.", firstKeptEntryId: kept.id, tokensBefore: 1000 }]);
		assert.doesNotMatch(setup.render(), /skill-alpha/, "Committed boundary compaction must invalidate the pre-commit render");
		assert.match(setup.render(), /skill-beta/);
	} finally {
		await setup.dispose();
	}
});

test("omitting and restoring a native read exchange updates the footer", async () => {
	const setup = await fixture();
	try {
		await setup.load();
		const exchange = setup.manager.getBranch().filter((entry) => entry.type === "message" && (entry.message.role === "toolResult" || (entry.message.role === "assistant" && entry.message.content.some((block) => block.type === "toolCall")))).slice(0, 2);
		assert.equal(exchange.length, 2);
		await setup.editMany(exchange.map((entry) => ({ type: "context_edit", targetId: entry.id, replacement: null })));
		assert.doesNotMatch(setup.render(), /skill-alpha/, "An omitted exchange must not be listed");
		assert.match(setup.render(), /skill-beta/);
		await setup.editMany(exchange.map((entry) => ({ type: "context_edit", targetId: entry.id, replacement: { content: entry.message.content } })));
		assert.match(setup.render(), /skill-alpha/, "A restored exchange must be listed again");
	} finally {
		await setup.dispose();
	}
});

test("a codemode script that prints a complete skill read loads that skill", async () => {
	const setup = await fixture();
	try {
		const [alpha] = setup.skills;
		const result = await setup.runScript(`text(await tools.read({ path: ${JSON.stringify(alpha.filePath)} }));`);
		assert.equal(result.message.toolName, "codemode");
		assert.equal(result.message.nestedCalls.calls[0].status, "ok");
		assert.match(setup.render(), /skill-alpha -\d/, "A skill whose complete text reached the model must be listed with its token age");
		assert.doesNotMatch(setup.render(), /skill-beta/);
		await setup.edit(result.id, "The script output was summarized.");
		assert.doesNotMatch(setup.render(), /skill-alpha/, "A replaced codemode result must no longer claim its skill");
		await setup.edit(result.id, result.message.content);
		assert.match(setup.render(), /skill-alpha/, "Restoring the codemode result must restore its skill");
		await writeFile(alpha.filePath, "Rewritten after the read.\n");
		setup.faux.setResponses([fauxAssistantMessage("Later.")]);
		await setup.session.prompt("Continue after the file changed.");
		assert.match(setup.render(), /skill-alpha/, "Changing the file on disk must not unload the text the model already received");
		assert.match(setup.render(), /skill-alpha\* -\d/, "A codemode read whose file changed must get the asterisk");
	} finally {
		await setup.dispose();
	}
});

// Session 01a1c060 lost every pill after a context trim: its scripts printed reads inside objects, which codemode sends as JSON.
test("a codemode script that prints a skill read inside an object loads that skill", async () => {
	const setup = await fixture();
	try {
		const [alpha] = setup.skills;
		const result = await setup.runScript(`text({ path: "skill-alpha/SKILL.md", content: await tools.read({ path: ${JSON.stringify(alpha.filePath)} }) });`);
		const forwarded = result.message.content.map((block) => block.text).join("\n");
		assert.match(forwarded, /\\nFollow the complete skill-alpha instructions\.\\n/, "The fixture must deliver the read JSON-escaped, as in the trigger session");
		assert.match(setup.render(), /skill-alpha -\d/, "A skill whose complete text reached the model JSON-escaped must be listed");
	} finally {
		await setup.dispose();
	}
});

test("a bash command loads each skill whose whole file it printed, and no skill it named without printing it whole", async () => {
	const setup = await fixture();
	try {
		const [alpha, beta] = setup.skills.map(({ filePath }) => JSON.stringify(filePath));
		for (const command of [`cat ${alpha} | head -2`, `cat -n ${alpha}`, `cat ${alpha} > ${JSON.stringify(join(setup.directory, "copy.md"))}`]) {
			await setup.runBash(command);
			assert.doesNotMatch(setup.render(), /skill-alpha/, `A command that did not print the whole file must not load it: ${command}`);
		}
		await setup.runBash(`cat ${alpha}; sleep 0`);
		assert.match(setup.render(), /skill-alpha -\d/, "A compound command that printed the whole file must load it");
		assert.doesNotMatch(setup.render(), /skill-beta/);
		await setup.runBash(`echo --- && cat ${alpha} ${beta}`);
		assert.match(setup.render(), /skill-beta -\d/, "Every file a multi-path cat printed whole must load its skill");
	} finally {
		await setup.dispose();
	}
});

test("a codemode script that prints a bash cat of a skill loads that skill", async () => {
	const setup = await fixture();
	try {
		const command = `cat ${JSON.stringify(setup.skills[0].filePath)}`;
		await setup.runScript(`text(await tools.bash({ command: ${JSON.stringify(command)} }));`);
		assert.match(setup.render(), /skill-alpha -\d/, "A skill a nested bash cat printed whole, and the script delivered, must be listed");
	} finally {
		await setup.dispose();
	}
});

test("a later script error does not unload a successful codemode skill read the model received", async () => {
	const setup = await fixture();
	try {
		const lateError = await setup.runScript(`text(await tools.read({ path: ${JSON.stringify(setup.skills[0].filePath)} })); throw new Error("Late failure.");`);
		assert.equal(lateError.message.isError, true);
		assert.match(setup.render(), /skill-alpha/, "A later script error must not unload a successful read the model received");
	} finally {
		await setup.dispose();
	}
});

test("editing only unrelated codemode output keeps the intact skill", async () => {
	const setup = await fixture();
	try {
		const beta = setup.skills[1];
		const diagnosed = await setup.runScript(`text("Diagnostic one."); text(await tools.read({ path: ${JSON.stringify(beta.filePath)} }));`);
		assert.match(setup.render(), /skill-beta/);
		const changedDiagnostic = diagnosed.message.content.map((block) => ({ ...block, text: block.text.replace("Diagnostic one.", "Changed.") }));
		assert.notDeepEqual(changedDiagnostic, diagnosed.message.content);
		await setup.edit(diagnosed.id, changedDiagnostic);
		assert.match(setup.render(), /skill-beta/, "Editing only unrelated script output must keep the intact skill");
	} finally {
		await setup.dispose();
	}
});

test("a codemode read truncated by the read tool counts like the same direct read", async () => {
	const setup = await fixture();
	try {
		const [alpha] = setup.skills;
		await writeFile(alpha.filePath, Array.from({ length: 2105 }, (_, index) => `Line ${index + 1}.`).join("\n"));
		const result = await setup.runScript(`text(await tools.read({ path: ${JSON.stringify(alpha.filePath)} }));`);
		const forwarded = result.message.content.map((block) => block.text).join("\n");
		assert.match(forwarded, /Showing lines 1-2000 of 2105/);
		assert.doesNotMatch(forwarded, /truncated output/, "Codemode itself must forward the whole read result");
		assert.match(setup.render(), /skill-alpha -\d/, "A fully forwarded truncated read must count, as the direct read does, and match its file's first 2000 lines");
	} finally {
		await setup.dispose();
	}
});

test("reopening a persisted session with a fresh footer keeps a delivered codemode skill and still drops it when its text leaves the context", async () => {
	const setup = await fixture({ persisted: true });
	try {
		const [alpha, beta] = setup.skills;
		const nested = await setup.runScript(`text("Diagnostic first."); text(await tools.read({ path: ${JSON.stringify(alpha.filePath)} }));`);
		setup.faux.setResponses([fauxAssistantMessage(fauxToolCall("read", { path: beta.filePath })), fauxAssistantMessage("Loaded.")]);
		await setup.session.prompt("Load skill-beta directly.");
		assert.match(setup.render(), /skill-alpha/);
		assert.match(setup.render(), /skill-beta/);

		await setup.reopen();
		let received;
		setup.faux.setResponses([(context) => {
			received = context.messages.filter((message) => message.role === "toolResult").map((message) => message.content.map((block) => block.text).join("\n")).join("\n");
			return fauxAssistantMessage("Reopened.");
		}]);
		await setup.session.prompt("Continue after reopening.");
		assert.deepEqual(setup.errors, []);
		for (const name of ["skill-alpha", "skill-beta"]) assert.match(received, new RegExp(`Follow the complete ${name} instructions.`), `The reopened provider request must still carry ${name}`);
		assert.match(setup.render(), /skill-beta/, "The direct read stays listed after reopening");
		assert.match(setup.render(), /skill-alpha/, "A fresh footer instance must keep a delivered codemode skill the model still receives");

		await setup.edit(nested.id, "The script output was summarized.");
		assert.doesNotMatch(setup.render(), /skill-alpha/, "After reopening, recorded bookkeeping alone must not keep a skill whose text left the context");
		assert.match(setup.render(), /skill-beta/);
		await setup.edit(nested.id, nested.message.content);
		assert.match(setup.render(), /skill-alpha/, "Restoring the original result must restore the skill after reopening");
	} finally {
		await setup.dispose();
	}
});

// Pi runs a background teammate in "rpc" mode and a side chat in "print" mode.
for (const mode of ["rpc", "print"]) {
	test(`a session in ${mode} mode asks Git nothing and keeps no minute timer, and its skills show once a terminal opens it`, async (t) => {
		const setup = await fixture({ persisted: true, mode });
		const path = process.env.PATH;
		try {
			const bin = join(setup.directory, "bin");
			const log = join(setup.directory, "git.log");
			await mkdir(bin);
			await writeFile(log, "");
			await writeFile(join(bin, "git"), `#!/bin/sh\necho "$*" >> '${log}'\necho main\n`);
			await chmod(join(bin, "git"), 0o755);
			process.env.PATH = `${bin}:${path}`;
			const intervals = t.mock.method(globalThis, "setInterval").mock;
			const minuteTimers = () => intervals.calls.filter(({ arguments: [, milliseconds] }) => milliseconds === 60_000).length;
			// Git's answer is not awaited by Pi, so give a read time to start.
			const gitCommands = async () => {
				await sleep(500);
				return (await readFile(log, "utf8")).split("\n").filter(Boolean);
			};

			await setup.reopen();
			await setup.runScript(`text(await tools.read({ path: ${JSON.stringify(setup.skills[0].filePath)} }));`);
			await setup.runBash(`cat ${JSON.stringify(setup.skills[1].filePath)}`);
			assert.deepEqual(await gitCommands(), [], "Nothing is drawn, so Git must not run at the start or after a turn");
			assert.equal(minuteTimers(), 0, "Nothing is drawn, so there must be no minute timer");

			await setup.reopen("tui");
			assert.match(setup.render(), /skill-alpha -\d/, "The skill a script loaded without a terminal must show in the terminal");
			assert.match(setup.render(), /skill-beta -\d/, "The skill a bash command loaded without a terminal must show in the terminal");
			assert.deepEqual(await gitCommands(), ["branch --show-current", "--no-optional-locks status --porcelain"], "In a terminal the footer must read Git at once");
			assert.match(setup.footerAt(240), / main\*? /, "In a terminal the footer must show the branch");
			assert.equal(minuteTimers(), 1, "In a terminal the minute timer must run");
		} finally {
			process.env.PATH = path;
			await setup.dispose();
		}
	});
}

test("a shallow fork lists the skills that a script and a bash command loaded, because the footer asks for its records", async () => {
	const setup = await fixture({ persisted: true });
	try {
		const [alpha, beta] = setup.skills;
		await setup.runScript(`text(await tools.read({ path: ${JSON.stringify(alpha.filePath)} }));`);
		await setup.runBash(`cat ${JSON.stringify(beta.filePath)}`);
		await setup.reopenShallowFork();
		assert.match(setup.render(), /skill-alpha/);
		assert.match(setup.render(), /skill-beta/);
		assert.deepEqual(setup.errors, []);
	} finally {
		await setup.dispose();
	}
});

test("reopening a persisted session does not load codemode skill reads that failed or were not delivered", async () => {
	const setup = await fixture({ persisted: true });
	try {
		const path = JSON.stringify(setup.skills[0].filePath);
		await setup.runScript(`await tools.read({ path: ${path} }); text("Discarded.");`);
		await setup.runScript(`text((await tools.read({ path: ${path} })).slice(0, 40));`);
		await setup.runScript(`try { await tools.read({ path: ${path}, offset: 9999 }); } catch (error) { text(String(error)); }`);
		await setup.reopen();
		setup.faux.setResponses([fauxAssistantMessage("Reopened.")]);
		await setup.session.prompt("Continue after reopening.");
		assert.doesNotMatch(setup.render(), /skill-alpha/, "Undelivered or failed codemode reads must stay unlisted after reopening");
	} finally {
		await setup.dispose();
	}
});

test("codemode skill reads that failed or whose result did not reach the model do not load it", async () => {
	const setup = await fixture();
	try {
		const path = JSON.stringify(setup.skills[0].filePath);
		for (const [code, status] of [
			[`await tools.read({ path: ${path} }); text("Discarded.");`, "ok"],
			[`text((await tools.read({ path: ${path} })).slice(0, 40));`, "ok"],
			[`// @options: {"max_output_tokens": 8}\ntext("x".repeat(200) + await tools.read({ path: ${path} }));`, "ok"],
			[`try { await tools.read({ path: ${path}, offset: 9999 }); } catch (error) { text(String(error)); }`, "error"],
		]) {
			const result = await setup.runScript(code);
			assert.equal(result.message.nestedCalls.calls[0].status, status, `Unexpected nested read status for: ${code}`);
			assert.doesNotMatch(setup.render(), /skill-alpha/, `A failed or undelivered codemode read must not load the skill: ${code}`);
		}
	} finally {
		await setup.dispose();
	}
});

test("editing an expanded skill body invalidates it even when its tags survive", async () => {
	const setup = await fixture();
	try {
		for (const { name } of setup.skills) {
			setup.faux.setResponses([fauxAssistantMessage("Loaded expansion.")]);
			await setup.session.prompt(`/skill:${name}`);
		}
		assert.match(setup.render(), /skill-alpha/);
		assert.match(setup.render(), /skill-beta/);
		const expanded = setup.manager.getBranch().find((entry) => entry.type === "message" && entry.message.role === "user");
		const originalText = expanded.message.content[0].text;
		const changed = originalText.replace("Follow the complete skill-alpha instructions.", "Short summary.");
		assert.notEqual(changed, originalText);
		await setup.edit(expanded.id, changed);
		assert.doesNotMatch(setup.render(), /skill-alpha/, "Tags alone do not prove that a skill remains verbatim");
		assert.match(setup.render(), /skill-beta/);
		await setup.edit(expanded.id, expanded.message.content);
		assert.match(setup.render(), /skill-alpha/);
		await setup.edit(expanded.id, `New introduction.\n${originalText}`);
		assert.match(setup.render(), /skill-alpha/, "Changing surrounding prose must not invalidate the intact expansion");
		await setup.edit(expanded.id, null);
		assert.doesNotMatch(setup.render(), /skill-alpha/);
	} finally {
		await setup.dispose();
	}
});

test("a native context edit replacing a successful read removes only that skill from the rendered footer", async () => {
	const setup = await fixture();
	try {
		await setup.load();
		const result = setup.manager.getBranch().find((entry) => entry.type === "message" && entry.message.role === "toolResult");
		await setup.editMany([{
			type: "context_edit", targetId: result.id,
			replacement: { content: "The skill was summarized, not retained verbatim." },
		}], (context, header) => {
			const projected = context.messages.find((message) => message.role === "toolResult" && message.toolCallId === result.message.toolCallId);
			assert.deepEqual(projected.content, [{ type: "text", text: "The skill was summarized, not retained verbatim." }]);
			assert.doesNotMatch(header, /skill-alpha/, "The next provider request and footer must agree in the same run");
		});
		assert.equal(setup.session.getLastAssistantText(), "Verified in the same run.");
		assert.doesNotMatch(setup.render(), /skill-alpha/, "A read result replaced by a summary must no longer claim its skill is loaded");
		assert.match(setup.render(), /skill-beta/, "An untouched read must remain loaded");
		await setup.edit(result.id, result.message.content);
		assert.match(setup.render(), /skill-alpha/, "Restoring the original result must restore its skill");
		await setup.edit(result.id, [...result.message.content, { type: "text", text: "An added note." }]);
		assert.match(setup.render(), /skill-alpha/, "An edit that retains the entire read verbatim must keep its skill");
	} finally {
		await setup.dispose();
	}
});

test("in real Pi, a skill whose file changed gets the asterisk until the agent reads it again, after its own edit or write too", async () => {
	const setup = await fixture();
	try {
		const [alpha, beta] = setup.skills;
		await setup.load();
		assert.doesNotMatch(setup.render(), /\*/, "Skills read by Pi's real read tool must start clean");
		const reread = async (skill) => {
			setup.faux.setResponses([fauxAssistantMessage(fauxToolCall("read", { path: skill.filePath })), fauxAssistantMessage("Read again.")]);
			await setup.session.prompt(`Read ${skill.name} again.`);
		};

		setup.faux.setResponses([
			fauxAssistantMessage(fauxToolCall("edit", { path: alpha.filePath, edits: [{ oldText: "Follow the complete", newText: "Follow every part of the" }] })),
			fauxAssistantMessage("Edited."),
		]);
		await setup.session.prompt("Edit skill-alpha.");
		assert.match(await readFile(alpha.filePath, "utf8"), /Follow every part of the skill-alpha/, "Pi's edit tool must have changed the file");
		assert.match(setup.render(), /skill-alpha\* -\d/, "The agent's own edit of a loaded skill must mark it");
		assert.match(setup.render(), /skill-beta -\d/, "An untouched skill must stay clean");
		await reread(alpha);
		assert.match(setup.render(), /skill-alpha -\d/, "Reading the edited skill again must clear the asterisk");

		setup.faux.setResponses([
			fauxAssistantMessage(fauxToolCall("write", { path: beta.filePath, content: "---\nname: skill-beta\ndescription: Fixture skill.\n---\nRewritten whole.\n" })),
			fauxAssistantMessage("Written."),
		]);
		await setup.session.prompt("Rewrite skill-beta.");
		assert.match(setup.render(), /skill-beta\* -\d/, "A full write of a loaded skill must mark it too: no special case");
		await reread(beta);
		assert.doesNotMatch(setup.render(), /\*/, "Reading the written skill again must clear the asterisk");
		assert.deepEqual(setup.errors, []);
	} finally {
		await setup.dispose();
	}
});

test("in real Pi, a changed file under a loaded skill's folder marks the skill while the window holds its copy, and gives no pill alone", async () => {
	const setup = await fixture();
	try {
		const [alpha] = setup.skills;
		const reference = join(alpha.baseDir, "references", "x.md");
		await mkdir(dirname(reference));
		await writeFile(reference, "Reference text.\n");
		const read = async (path) => {
			setup.faux.setResponses([fauxAssistantMessage(fauxToolCall("read", { path })), fauxAssistantMessage("Read.")]);
			await setup.session.prompt("Read the file.");
			return setup.manager.getBranch().findLast((entry) => entry.type === "message" && entry.message.role === "toolResult");
		};

		const referenceRead = await read(reference);
		assert.doesNotMatch(setup.render(), /skill-alpha/, "A skill file other than SKILL.md must not show a pill");
		await read(alpha.filePath);
		assert.match(setup.render(), /skill-alpha -\d/, "Unchanged skill files must leave the pill clean");

		await writeFile(reference, "Changed reference text.\n");
		setup.faux.setResponses([fauxAssistantMessage("Later.")]);
		await setup.session.prompt("Continue after the reference changed.");
		assert.match(setup.render(), /skill-alpha\* -\d/, "A changed reference file whose copy the window holds must mark its skill");

		await setup.edit(referenceRead.id, "The reference read was folded.");
		assert.match(setup.render(), /skill-alpha/, "Folding a reference read must keep the pill, which SKILL.md decides");
		assert.doesNotMatch(setup.render(), /skill-alpha\*/, "A changed reference file whose copy left the window must not mark its skill");
		assert.deepEqual(setup.errors, []);
	} finally {
		await setup.dispose();
	}
});

test("in real Pi, a /skill expansion is clean, a body change on disk marks it, and a frontmatter-only change does not", async () => {
	const setup = await fixture();
	try {
		const [alpha] = setup.skills;
		const original = await readFile(alpha.filePath, "utf8");
		setup.faux.setResponses([fauxAssistantMessage("Loaded expansion.")]);
		await setup.session.prompt("/skill:skill-alpha");
		assert.match(setup.render(), /skill-alpha -\d/, "Pi's own /skill block must match the body Pi builds from the file");
		await writeFile(alpha.filePath, original.replace("description: Fixture skill.", "description: Changed description."));
		setup.faux.setResponses([fauxAssistantMessage("Later.")]);
		await setup.session.prompt("Continue.");
		assert.match(setup.render(), /skill-alpha -\d/, "A frontmatter-only change must leave a /skill block clean");
		await writeFile(alpha.filePath, original.replace("Follow the complete", "Follow some of the"));
		setup.faux.setResponses([fauxAssistantMessage("Later again.")]);
		await setup.session.prompt("Continue again.");
		assert.match(setup.render(), /skill-alpha\* -\d/, "A body change on disk must mark a /skill block");
	} finally {
		await setup.dispose();
	}
});
