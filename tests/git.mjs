#!/usr/bin/env node
import { deepEqual, equal, ok } from "node:assert/strict";
import { setImmediate as settled, setTimeout as sleep } from "node:timers/promises";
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
/** Answer one read and no more: its branch command, then its status command. */
async function answerRead() {
	for (let answered = 0; answered < 2; answered += 1) {
		held.shift()();
		await settled();
	}
}
/** Answer every read asked for, waiting past the short pause between two of these quick ones. */
async function letGitFinish() {
	while (held.length > 0) {
		await answerRead();
		await sleep(50);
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
/** Send an event and say whether Pi could go on before git answered. */
async function goesOn(event, details = {}) {
	let wentOn = false;
	void handlers.get(event)({ type: event, ...details }, context).then(() => { wentOn = true; });
	await settled();
	return wentOn;
}

const theme = { fg: (_token, text) => text, bg: (_token, text) => text, bold: (text) => text };
const tui = { requestRender() { renderRequests += 1; } };
let footer;
const place = () => stripVTControlCharacters(footer.render(200)[0]).split("  workspace/")[0].trim();

holding = true;
for (const reason of ["startup", "reload", "new"]) {
	if (reason !== "startup") await handlers.get("session_shutdown")({ type: "session_shutdown", reason }, context);
	footerFactory = undefined;
	ok(await goesOn("session_start", { reason }), `A session start (${reason}) must end without waiting for git`);
	footer = footerFactory(tui, theme, { onBranchChange: () => () => {}, getExtensionStatuses: () => new Map() });
	equal(place(), "", `Until git answers, the footer (${reason}) shows no branch`);
	const rendersBeforeAnswer = renderRequests;
	await letGitFinish();
	equal(place(), "\uf126 main ·", `The footer (${reason}) must show the branch once git answers`);
	ok(renderRequests > rendersBeforeAnswer, `Git's answer must redraw the footer (${reason})`);
}

const endRound = () => goesOn("turn_end");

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

// A slow git, as in a huge repository: the next read waits at least as long as the last one took.
for (const asked of ["during the read", "after it"]) {
	ok(await endRound(), "The slow round must not wait");
	await sleep(200);
	if (asked === "during the read") ok(await endRound(), "A round during a slow read must not wait");
	await answerRead();
	const answeredAt = performance.now();
	if (asked === "after it") ok(await endRound(), "A round during the pause must not wait");
	for (let tries = 0; held.length === 0 && tries < 1000; tries += 1) await sleep(5);
	const pause = performance.now() - answeredAt;
	equal(held.length, 1, `The read asked for ${asked} must still run`);
	ok(pause >= 180, `A 200 ms read asked again ${asked} must be followed by a pause as long, got ${Math.round(pause)} ms`);
	await answerRead();
	await sleep(300);
}

await handlers.get("session_shutdown")({ type: "session_shutdown", reason: "quit" }, context);
console.log("custom-footer git regression ok");
