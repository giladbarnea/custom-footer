#!/usr/bin/env node
import { deepEqual, equal, ok } from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const loaded = await jiti.import("../index.ts");
const customFooter = loaded.default ?? loaded;

// A git that answers only when the test lets it. Each command reads the repository as it starts.
let repository = { branch: "main", status: "" };
let holding = false;
const held = [];
const commands = [];
let mostAtOnce = 0;
const exec = async (_command, args) => {
	commands.push(args.join(" "));
	const stdout = args.includes("status") ? repository.status : `${repository.branch}\n`;
	if (holding) {
		const answered = new Promise((resolve) => held.push(resolve));
		mostAtOnce = Math.max(mostAtOnce, held.length);
		await answered;
	}
	return { stdout };
};
async function letGitFinish() {
	while (held.length > 0) {
		held.shift()();
		await settled();
	}
}

const handlers = new Map();
let footerFactory;
let renderRequests = 0;
const context = {
	cwd: "/workspace",
	getContextUsage: () => undefined,
	sessionManager: {
		getSessionId: () => "session",
		getLeafId: () => "leaf",
		getBranch: () => [],
		buildSessionProjection: () => ({ entries: [] }),
	},
	ui: {
		setFooter(factory) { footerFactory = factory; },
		setWidget() {},
	},
};
customFooter({
	on: (event, handler) => handlers.set(event, handler),
	events: { on() {} },
	exec,
	getThinkingLevel: () => "off",
	getSessionName: () => null,
	getCommands: () => [],
});
await handlers.get("session_start")({ type: "session_start", reason: "startup" }, context);
const theme = { fg: (_token, text) => text, bg: (_token, text) => text, bold: (text) => text };
const tui = { requestRender() { renderRequests += 1; } };
const footer = footerFactory(tui, theme, { onBranchChange: () => () => {}, getExtensionStatuses: () => new Map() });
const place = () => stripVTControlCharacters(footer.render(200)[0]).split("  workspace/")[0].trim();
equal(place(), "\uf126 main ·", "The footer's first frame must already show the branch");

/** End a round and say whether Pi could go on before git answered. */
async function endRound() {
	let wentOn = false;
	void handlers.get("turn_end")({ type: "turn_end" }, context).then(() => { wentOn = true; });
	await settled();
	return wentOn;
}

holding = true;
repository = { branch: "main", status: " M index.ts\n" };
ok(await endRound(), "A tool round must end without waiting for git");
equal(place(), "\uf126 main ·", "Until git answers, the footer keeps the last reading");
const rendersBefore = renderRequests;
await letGitFinish();
equal(place(), "\uf126 main* ·", "The footer must show git's answer");
ok(renderRequests > rendersBefore, "Git's answer must redraw the footer");

// Three rounds while the first one's git is still running.
commands.length = 0;
mostAtOnce = 0;
ok(await endRound(), "The first quick round must not wait");
repository = { branch: "main", status: "" };
ok(await endRound(), "The second quick round must not wait");
repository = { branch: "feature", status: " M index.ts\n" };
ok(await endRound(), "The third quick round must not wait");
await letGitFinish();
equal(place(), "\uf126 feature* ·", "After quick rounds, the footer must show the newest state");
equal(mostAtOnce, 1, "Git commands must never run side by side");
deepEqual(
	commands,
	["branch --show-current", "--no-optional-locks status --porcelain", "branch --show-current", "--no-optional-locks status --porcelain"],
	"Rounds that arrive during a read share one more read, and status must not take the index lock the agent's git needs",
);

await handlers.get("session_shutdown")({ type: "session_shutdown", reason: "quit" }, context);
console.log("custom-footer git regression ok");
