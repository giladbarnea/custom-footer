#!/usr/bin/env node

import { deepEqual } from "node:assert/strict";
import fs, { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mock } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { getLoadedSkills: getProjectedLoadedSkills, isCopyCurrent, isNestedSkillRead } = await jiti.import("../skill-tracker.ts");
const projectedEntries = (messages) => messages.map((message) => ({ sourceEntry: { type: "message", message }, messages: [message] }));
const getLoadedSkills = (messages, skills, cwd) => getProjectedLoadedSkills(projectedEntries(messages), skills, cwd, new Map())
	.map(({ name, loadedAtTokens }) => ({ name, loadedAtTokens }));
// Setting the interval mock before the footer loads lets the tests run its minute tick by hand.
mock.timers.enable({ apis: ["setInterval"] });
const customFooterModule = await jiti.import("../index.ts");
const customFooter = customFooterModule.default ?? customFooterModule;

function assert(condition, message) {
	if (!condition) throw new Error(message);
}

function usage(promptTokens, output = 10_000) {
	return {
		input: promptTokens,
		output,
		cacheRead: 0,
		cacheWrite: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

const cwd = "/workspace";
const skillRoot = mkdtempSync(join(tmpdir(), "footer-skills-"));
process.on("exit", () => rmSync(skillRoot, { recursive: true, force: true }));
function writeSkill(relativePath, content) {
	const filePath = join(skillRoot, relativePath);
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content);
	return filePath;
}
const skills = [
	{ name: "ai-to-leader", filePath: writeSkill("ai-to-leader/SKILL.md", "skill contents") },
	{ name: "tdd", filePath: join(skillRoot, "tdd/SKILL.md") },
];
const directReadMessages = [
	{
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: "read-leader",
				name: "read",
				arguments: { path: skills[0].filePath, offset: 1, limit: 2000 },
			},
		],
		stopReason: "toolUse",
		timestamp: 10,
		usage: usage(100_000),
	},
	{
		role: "toolResult",
		toolCallId: "read-leader",
		toolName: "read",
		content: [{ type: "text", text: "skill contents" }],
		isError: false,
		timestamp: 11,
	},
	{
		role: "assistant",
		content: [{ type: "text", text: "loaded" }],
		stopReason: "stop",
		timestamp: 12,
		usage: usage(250_000),
	},
];

const directLoads = getLoadedSkills(directReadMessages, skills, cwd);
assert(
	JSON.stringify(directLoads) === JSON.stringify([{ name: "ai-to-leader", loadedAtTokens: 250_000 }]),
	`A successful partial read got the wrong prompt-token baseline: ${JSON.stringify(directLoads)}`,
);

const expandedMessages = [
	{
		role: "user",
		content: [
			{
				type: "text",
				text: [
					'<skill name="tdd" location="/skills/tdd/SKILL.md">Test first.</skill>',
					'<skill name="a/b" location="/tmp/invalid">invalid</skill>',
				].join("\n"),
			},
		],
		timestamp: 20,
	},
	{
		role: "assistant",
		content: [{ type: "text", text: "ok" }],
		stopReason: "stop",
		timestamp: 21,
		usage: usage(300_000),
	},
];
assert(
	JSON.stringify(getLoadedSkills(expandedMessages, skills, cwd)) ===
		JSON.stringify([{ name: "tdd", loadedAtTokens: 300_000 }]),
	"Expanded skills were not validated or assigned their next prompt-token baseline",
);

const nestedSkillMessages = [
	{
		role: "user",
		content: [
			{
				type: "text",
				text: '<skill-file skill="ai-to-leader" location="/skills/ai-to-leader/references/human.md">Human.</skill-file>',
			},
		],
		timestamp: 30,
	},
	{
		role: "assistant",
		content: [{ type: "text", text: "ok" }],
		stopReason: "stop",
		timestamp: 31,
		usage: usage(320_000),
	},
];
assert(
	getLoadedSkills(nestedSkillMessages, skills, cwd).length === 0,
	"An inline-commands-only skill-file block incorrectly loaded its parent skill",
);

const nestedReadMessages = [
	{
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: "read-reference",
				name: "read",
				arguments: { path: "/skills/tdd/references/example.md" },
			},
		],
		stopReason: "toolUse",
		timestamp: 40,
		usage: usage(325_000),
	},
	{
		role: "toolResult",
		toolCallId: "read-reference",
		toolName: "read",
		content: [{ type: "text", text: "files" }],
		isError: false,
		timestamp: 41,
	},
	{
		role: "assistant",
		content: [{ type: "text", text: "ok" }],
		stopReason: "stop",
		timestamp: 42,
		usage: usage(330_000),
	},
];
assert(
	getLoadedSkills(nestedReadMessages, skills, cwd).length === 0,
	"A nested skill-directory read incorrectly loaded its parent skill",
);

const failedReadMessages = [
	directReadMessages[0],
	{ ...directReadMessages[1], isError: true },
	directReadMessages[2],
];
assert(getLoadedSkills(failedReadMessages, skills, cwd).length === 0, "A failed read loaded its skill");

const compactedMessages = [
	{ role: "compactionSummary", summary: "summary", tokensBefore: 500_000, timestamp: 200 },
	{
		role: "user",
		content: '<skill name="tdd" location="/skills/tdd/SKILL.md">Test first.</skill>',
		timestamp: 100,
	},
	{
		role: "assistant",
		content: [{ type: "text", text: "before compaction" }],
		stopReason: "stop",
		timestamp: 150,
		usage: usage(500_000),
	},
	{
		role: "assistant",
		content: [{ type: "text", text: "after compaction" }],
		stopReason: "stop",
		timestamp: 250,
		usage: usage(90_000),
	},
];
assert(
	getLoadedSkills(compactedMessages, skills, cwd)[0]?.loadedAtTokens === 90_000,
	"A retained skill reused its stale pre-compaction token baseline",
);

const handlers = new Map();
let widgetFactory;
let currentTokens = 484_000;
let effectiveMessages = directReadMessages;
const fakePi = {
	events: { on() {} },
	on(eventName, handler) {
		handlers.set(eventName, handler);
	},
	async exec(command) {
		return { stdout: command === "git" ? "main\n" : "", stderr: "", code: 0 };
	},
	getCommands() {
		return skills.map((skill) => ({
			name: `skill:${skill.name}`,
			source: "skill",
			sourceInfo: { path: skill.filePath },
		}));
	},
	getSessionName() {
		return undefined;
	},
	getThinkingLevel() {
		return "high";
	},
};
customFooter(fakePi);
const extensionContext = {
	cwd,
	mode: "tui",
	getContextUsage: () => ({ tokens: currentTokens, contextWindow: 1_000_000, percent: 48.4 }),
	model: { name: "test-model" },
	sessionManager: {
		buildSessionProjection: () => ({ entries: projectedEntries(effectiveMessages) }),
		getBranch: () => [],
		getSessionId: () => "session-1",
		getLeafId: () => "leaf-1",
	},
	ui: {
		setFooter() {},
		setWidget(identifier, factory) {
			if (identifier === "custom-footer-above") widgetFactory = factory;
		},
	},
};
const sessionStart = handlers.get("session_start");
assert(sessionStart, "Custom footer did not register session_start");
await sessionStart({ type: "session_start", reason: "startup" }, extensionContext);
assert(widgetFactory, "Custom footer did not register its header widget");
const theme = {
	bg: (token, text) => `<bg:${token}>${text}</bg>`,
	bold: (text) => text,
	fg: (token, text) => `<fg:${token}>${text}</fg>`,
};
const tui = { terminal: { rows: 60 } };
const headerLines = widgetFactory(tui, theme).render(160);
const expectedSkillPill = "<fg:mdCode>ai-to-leader</fg><fg:dim> -234k</fg>";
assert(
	headerLines.length === 2 && headerLines[1].includes(expectedSkillPill),
	`Custom footer did not render the history-derived token age: ${JSON.stringify(headerLines)}`,
);

currentTokens = 500_000;
const unchangedDuringStreaming = widgetFactory(tui, theme).render(160);
assert(
	unchangedDuringStreaming[1].includes("<fg:dim> -234k</fg>"),
	"Rendering recomputed skill state before agent_end",
);
const runEnd = handlers.get("agent_end");
assert(runEnd, "Custom footer did not register agent_end");
await runEnd({ type: "agent_end" }, extensionContext);
const agedHeaderLines = widgetFactory(tui, theme).render(160);
assert(
	agedHeaderLines[1].includes("<fg:dim> -250k</fg>"),
	`agent_end did not refresh the token age: ${JSON.stringify(agedHeaderLines)}`,
);

const sessionCompact = handlers.get("session_compact");
const sessionTree = handlers.get("session_tree");
assert(sessionCompact, "Custom footer did not register session_compact");
assert(sessionTree, "Custom footer did not register session_tree");
effectiveMessages = [];
await sessionTree({ type: "session_tree" }, extensionContext);
const clearedHeaderLines = widgetFactory(tui, theme).render(160);
assert(clearedHeaderLines.length === 1, `session_tree left removed skill pills: ${JSON.stringify(clearedHeaderLines)}`);

effectiveMessages = directReadMessages;
await sessionCompact({ type: "session_compact" }, extensionContext);
const compactedHeaderLines = widgetFactory(tui, theme).render(160);
assert(
	compactedHeaderLines[1].includes("<fg:dim> -250k</fg>"),
	`session_compact did not refresh skill pills: ${JSON.stringify(compactedHeaderLines)}`,
);

effectiveMessages = [];
await sessionTree({ type: "session_tree" }, extensionContext);
const layoutTheme = { ...theme, fg: (_token, text) => `\x1b[36m${text}\x1b[39m` };
const layoutWidget = widgetFactory(tui, layoutTheme);
const metadataLines = layoutWidget.render(24).map(stripVTControlCharacters);
const metadataLinesAt45 = layoutWidget.render(45).map(stripVTControlCharacters);
const metadataLinesAt60 = layoutWidget.render(60).map(stripVTControlCharacters);
const layoutSkillNames = Array.from({ length: 13 }, (_, index) => `skill-${String(index + 1).padStart(2, "0")}`);
effectiveMessages = [{
	role: "user",
	content: layoutSkillNames.map((name) => `<skill name="${name}" location="/skills/${name}/SKILL.md">Loaded.</skill>`).join("\n"),
}];
await sessionTree({ type: "session_tree" }, extensionContext);
tui.terminal.rows = 40;
deepEqual(
	layoutWidget.render(24).map(stripVTControlCharacters),
	[...metadataLines, " skill-01 skill-02", " skill-03 skill-04", " skill-05 skill-06", " skill-07 skill-08 +5"],
	"A terminal with 40 rows must end its four skill rows with the exact hidden skill count, in the most compact layout",
);

const collapsedHeaderLines = layoutWidget.render(24).map(stripVTControlCharacters);
tui.terminal.rows = 41;
deepEqual(
	layoutWidget.render(24).map(stripVTControlCharacters),
	collapsedHeaderLines,
	"Growing the same terminal to 41 rows must keep the four-row skill budget without a session event",
);
tui.terminal.rows = 24;
deepEqual(
	layoutWidget.render(24).map(stripVTControlCharacters),
	[...metadataLines, " skill-01 skill-02", " skill-03 skill-04 +9"],
	"A 24-row terminal must fit the visible skills and exact hidden count into two rows",
);
tui.terminal.rows = 61;
deepEqual(
	layoutWidget.render(24).map(stripVTControlCharacters),
	[
		...metadataLines,
		" skill-01 skill-02", " skill-03 skill-04", " skill-05 skill-06",
		" skill-07 skill-08", " skill-09 skill-10", " skill-11 skill-12 +1",
	],
	"A 61-row terminal must keep the hidden count inside its six-row skill budget",
);
tui.terminal.rows = 62;
deepEqual(
	layoutWidget.render(24).map(stripVTControlCharacters),
	[
		...metadataLines,
		" skill-01 · skill-02", " skill-03 · skill-04", " skill-05 · skill-06",
		" skill-07 · skill-08", " skill-09 · skill-10", " skill-11 · skill-12", " skill-13",
	],
	"Growing the same terminal to 62 rows must raise the budget to seven and restore all skills without a session event",
);
tui.terminal.rows = 40;
deepEqual(
	layoutWidget.render(45).map(stripVTControlCharacters),
	[
		...metadataLinesAt45,
		" skill-01 · skill-02 · skill-03 · skill-04",
		" skill-05 · skill-06 · skill-07 · skill-08",
		" skill-09 · skill-10 · skill-11 · skill-12",
		" skill-13",
	],
	"Exactly four skills rows must remain unchanged even when metadata makes the widget taller",
);
deepEqual(
	layoutWidget.render(60).map(stripVTControlCharacters),
	[
		...metadataLinesAt60,
		" skill-01 · skill-02 · skill-03 · skill-04 · skill-05",
		" skill-06 · skill-07 · skill-08 · skill-09 · skill-10",
		" skill-11 · skill-12 · skill-13",
	],
	"Widening the same short terminal must restore the full list when it fits in fewer than four rows",
);

const ladderSkillNames = [
	"theory-of-mind", "cautious-refactor", "ai-to-delegated", "tdd",
	"pseudocode", "type-annotations", "write-tests", "herdr",
];
effectiveMessages = [
	{
		role: "user",
		content: ladderSkillNames.map((name) => `<skill name="${name}" location="/skills/${name}/SKILL.md">Loaded.</skill>`).join("\n"),
		timestamp: 300,
	},
	{ role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop", timestamp: 301, usage: usage(100_000) },
];
currentTokens = 121_000;
await sessionTree({ type: "session_tree" }, extensionContext);
tui.terminal.rows = 40;
const skillRowsAt = (width) => layoutWidget.render(width).slice(-4).map(stripVTControlCharacters);
deepEqual(
	skillRowsAt(46),
	[
		" theory-of-mind -21k · cautious-refactor -21k",
		" ai-to-delegated -21k · tdd -21k",
		" pseudocode -21k · type-annotations -21k",
		" write-tests -21k · herdr -21k",
	],
	"Skills that fit in four rows must keep their token ages and separators",
);
deepEqual(
	skillRowsAt(38),
	[" theory-of-mind · cautious-refactor", " ai-to-delegated · tdd · pseudocode", " type-annotations · write-tests", " herdr"],
	"The first thing a short terminal gives up must be the token ages",
);
deepEqual(
	skillRowsAt(30),
	[" theory…f-mind cautio…factor", " ai-to-…egated tdd pseudocode", " type-a…ations write-tests", " herdr"],
	"After the token ages, a short terminal must drop the separators, then cut the middle of the longest names",
);
deepEqual(
	skillRowsAt(16),
	[" theo…mind", " caut…ctor", " ai-t…ated tdd", " pseu…code +3"],
	"Hiding skills must come only after every long name keeps just four characters on each side",
);

const mobileSkills = [
	["handoff", 355_000], ["ai-to-delegated", 344_000], ["ai-to-leader", 226_000], ["theory-of-mind", 56_000],
	["review-ambition", 254_000], ["task-graph", 254_000], ["break-down-scope-by-discipline", 254_000], ["type-annotations", 160_000],
];
currentTokens = 440_000;
effectiveMessages = mobileSkills.flatMap(([name, tokenAge], index) => [
	{ role: "user", content: `<skill name="${name}" location="/skills/${name}/SKILL.md">Loaded.</skill>`, timestamp: 400 + index * 2 },
	{ role: "assistant", content: [], stopReason: "stop", timestamp: 401 + index * 2, usage: usage(currentTokens - tokenAge) },
]);
await sessionTree({ type: "session_tree" }, extensionContext);
tui.terminal.rows = 44;
deepEqual(
	layoutWidget.render(55).slice(1).map(stripVTControlCharacters),
	[
		" handoff · ai-to-delegated · ai-to-leader",
		" theory-of-mind · review-ambition · task-graph",
		" break-down-scope-by-discipline · type-annotations",
	],
	"A 55x44 mobile terminal must remove token ages to fit its four-row skill budget, even above 40 terminal rows",
);

for (const { columns, rows, expected } of [
	{
		columns: 55, rows: 23,
		expected: [
			" handoff ai-to-…egated ai-to-leader theory…f-mind",
			" review…bition task-graph break-…ipline type-a…ations",
		],
	},
	{
		columns: 44, rows: 18,
		expected: [" handoff ai-t…ated ai-t…ader theo…mind +4"],
	},
	{
		columns: 63, rows: 29,
		expected: [
			" handoff ai-to-delegated ai-to-leader theory-of-mind",
			" review-ambition task-graph break-do…scipline type-annotations",
		],
	},
	{
		columns: 82, rows: 36,
		expected: [
			" handoff -355k · ai-to-delegated -344k · ai-to-leader -226k · theory-of-mind -56k",
			" review-ambition -254k · task-graph -254k · break-down-scope-by-discipline -254k",
			" type-annotations -160k",
		],
	},
	{
		columns: 33, rows: 13,
		expected: [" handoff ai-t…ated ai-t…ader +5"],
	},
	{
		columns: 55, rows: 60,
		expected: [
			" handoff -355k · ai-to-delegated -344k",
			" ai-to-leader -226k · theory-of-mind -56k",
			" review-ambition -254k · task-graph -254k",
			" break-down-scope-by-discipline -254k",
			" type-annotations -160k",
		],
	},
	{
		columns: 80, rows: 40,
		expected: [
			" handoff -355k · ai-to-delegated -344k · ai-to-leader -226k",
			" theory-of-mind -56k · review-ambition -254k · task-graph -254k",
			" break-down-scope-by-discipline -254k · type-annotations -160k",
		],
	},
]) {
	tui.terminal.rows = rows;
	deepEqual(
		layoutWidget.render(columns).slice(1).map(stripVTControlCharacters),
		expected,
		`Resizing the same header to ${columns}x${rows} must preserve the fullest layout within its skill-row budget`,
	);
}

// Skill-row counts Gilad marked as right on his phone over SSH, on October 29, 2026.
// Each size is a Herdr pane in Pi's fullscreen layout. The screenshots loaded these twelve skills.
const phoneSkills = [
	"handoff", "ai-to-delegated", "ai-to-leader", "theory-of-mind", "review-ambition", "task-graph",
	"break-down-scope-by-discipline", "type-annotations", "plannotator", "md-metadata", "jsonl-toolkit", "herdr",
];
effectiveMessages = [{
	role: "user",
	content: phoneSkills.map((name) => `<skill name="${name}" location="/skills/${name}/SKILL.md">Loaded.</skill>`).join("\n"),
}];
await sessionTree({ type: "session_tree" }, extensionContext);
const phoneMetadataRowCount = 1;
for (const { columns, rows, skillRows } of [
	{ columns: 80, rows: 34, skillRows: 3 },
	{ columns: 69, rows: 30, skillRows: 3 },
	{ columns: 61, rows: 27, skillRows: 2 },
	{ columns: 61, rows: 26, skillRows: 2 },
	{ columns: 58, rows: 23, skillRows: 2 },
	{ columns: 53, rows: 21, skillRows: 1 },
]) {
	tui.terminal.rows = rows;
	const renderedSkillRows = layoutWidget.render(columns).slice(phoneMetadataRowCount).map(stripVTControlCharacters);
	assert(
		renderedSkillRows.length === skillRows,
		`A ${columns}x${rows} phone pane must give skills ${skillRows} rows, got ${renderedSkillRows.length}: ${JSON.stringify(renderedSkillRows)}`,
	);
}

// ── The changed-skill asterisk (custom-footer#18) ──────────────────────────
// A skill is "changed" when its latest copy in the window no longer matches its file on disk.

const readCall = (id, path, args = {}) => ({
	role: "assistant", content: [{ type: "toolCall", id, name: "read", arguments: { path, ...args } }],
	stopReason: "toolUse", timestamp: 500, usage: usage(1_000),
});
const readResult = (id, text) => ({ role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text }], isError: false, timestamp: 501 });
const read = (id, path, text, args) => [readCall(id, path, args), readResult(id, text)];
// The block Pi's `_expandSkillCommand` writes into the user message.
const piBlock = (name, filePath, body) => ({
	role: "user",
	content: [{ type: "text", text: `<skill name="${name}" location="${filePath}">\nReferences are relative to ${dirname(filePath)}.\n\n${body}\n</skill>` }],
	timestamp: 502,
});
const fileText = (filePath) => {
	try {
		return fs.readFileSync(filePath, "utf8");
	} catch {
		return null;
	}
};
function marksOf(entries, locations, recordings = new Map()) {
	return Object.fromEntries(getProjectedLoadedSkills(entries, locations, cwd, recordings).map(({ name, copies }) => [
		name, copies.length === 0 ? "unverifiable" : copies.every((copy) => isCopyCurrent(copy, fileText(copy.filePath))) ? "clean" : "changed",
	]));
}

const cleanupBody = "# Cleanup\n\nLeave no loose ends.\nReclaim disk space.";
const cleanupFile = `---\nname: cleanup\ndescription: Close out work.\n---\n${cleanupBody}\n`;
const cleanupLines = cleanupFile.split("\n");
const cleanup = { name: "cleanup", filePath: writeSkill("cleanup/SKILL.md", cleanupFile) };
const setCleanup = (content) => writeFileSync(cleanup.filePath, content);
const markOf = (messages, location = cleanup) => marksOf(projectedEntries(messages), [location])[location.name];
const expectMark = (messages, expected, message, location) => deepEqual(markOf(messages, location), expected, message);

// A /skill block compares with the body Pi builds from the file: no frontmatter, trimmed.
const cleanupBlock = [piBlock("cleanup", cleanup.filePath, cleanupBody)];
expectMark(cleanupBlock, "clean", "A /skill block that matches its file must be clean");
setCleanup(cleanupFile.replace("Reclaim", "Free"));
expectMark(cleanupBlock, "changed", "A /skill block whose file body changed must be marked");
setCleanup(cleanupFile.replace("Close out work.", "Close out all work."));
expectMark(cleanupBlock, "clean", "A frontmatter-only change must leave a /skill block clean: the block never held the frontmatter");
const invalidFrontmatter = cleanupFile.replace("description: Close out work.", "description: Use when: closing out");
setCleanup(invalidFrontmatter);
expectMark(cleanupBlock, "changed", "A /skill block whose file Pi can no longer parse must be marked, not throw");
expectMark(read("invalid-yaml", cleanup.filePath, invalidFrontmatter), "clean", "A read never parses frontmatter, so invalid YAML that matches its copy stays clean");
setCleanup(cleanupFile);

// A complete read holds the whole file, frontmatter included.
const completeRead = read("complete", cleanup.filePath, cleanupFile);
expectMark(completeRead, "clean", "A complete read that matches its file must be clean");
setCleanup(cleanupFile.replace("Close out work.", "Close out all work."));
expectMark(completeRead, "changed", "A frontmatter-only change must mark a complete read, which held the frontmatter");
setCleanup(`${cleanupFile}Appended line.\n`);
expectMark(completeRead, "changed", "Lines appended after a complete read must mark it");
setCleanup(`${cleanupFile}\n`);
expectMark(completeRead, "changed", "A blank line appended after a complete read must mark it: the read ran to the end of the file");
setCleanup(cleanupFile);
expectMark(
	read("toolkit-nulls", cleanup.filePath, cleanupFile, { offset: null, limit: null }),
	"clean",
	"A complete read persisted with offset: null and limit: null, as pi-output-data-toolkit stores it, must be clean",
);

// A line range compares only the lines it delivered.
const rangeRead = read(
	"range", cleanup.filePath,
	`${cleanupLines.slice(4, 7).join("\n")}\n\n[2 more lines in file. Use offset=8 to continue.]`,
	{ offset: 5, limit: 3 },
);
expectMark(rangeRead, "clean", "An offset/limit read that matches its lines must be clean");
setCleanup(cleanupFile.replace("Reclaim", "Free"));
expectMark(rangeRead, "clean", "A change outside an offset/limit read's lines must leave it clean");
setCleanup(cleanupFile.replace("Leave no", "Leave zero"));
expectMark(rangeRead, "changed", "A change inside an offset/limit read's lines must mark it");
setCleanup(cleanupFile);

// Pi's own truncation keeps the head of the file and ends with a notice.
for (const notice of ["[Showing lines 1-4 of 9. Use offset=5 to continue.]", "[Showing lines 1-4 of 9 (50.0KB limit). Use offset=5 to continue.]"]) {
	const truncatedRead = read("truncated", cleanup.filePath, `${cleanupLines.slice(0, 4).join("\n")}\n\n${notice}`);
	expectMark(truncatedRead, "clean", `A truncated read must compare its delivered head as a line range: ${notice}`);
	setCleanup(cleanupFile.replace("Reclaim", "Free"));
	expectMark(truncatedRead, "clean", `A change past a truncated read's head must leave it clean: ${notice}`);
	setCleanup(cleanupFile.replace("Close out work.", "Close out all work."));
	expectMark(truncatedRead, "changed", `A change inside a truncated read's head must mark it: ${notice}`);
	setCleanup(cleanupFile);
}

// pi-output-data-toolkit: a range that completes the file's coverage gets a notice; sampled and paged output is not a line range.
expectMark(
	read("completes", cleanup.filePath, `${cleanupLines.slice(4).join("\n")}\n\n[You’ve now seen 100% of this file’s contents (95B). Paging is reset and will start fresh on next invocation.]`, { offset: 5 }),
	"clean",
	"A read that ends with the toolkit's completion notice must compare only its lines",
);
setCleanup(cleanupFile.replace("Reclaim", "Free"));
for (const [kind, text] of [
	["sampled", `[Output truncated intelligently: showing only 1.0KB worth of sampled excerpts across the full 9.0KB output because file contents exceeded the 1.0KB output size limit.]\n\n<lines 1-2>\n---\nname: cleanup\n</lines 1-2>\n[Truncated lines 3-9]`],
	["paged", `<lines 5-6>\n# Cleanup\n\n</lines 5-6>`],
	["already shown", "[Lines 1-9 have all been shown already.]"],
]) {
	expectMark(read(kind, cleanup.filePath, text, { page: true }), "unverifiable", `A toolkit ${kind} read is not one line range, so it must get no asterisk (a known gap)`);
}
setCleanup(cleanupFile);

// The latest surviving copy wins.
const staleRead = read("stale", cleanup.filePath, cleanupFile.replace("Reclaim", "Free"));
const freshRead = read("fresh", cleanup.filePath, cleanupFile);
expectMark([...staleRead, ...freshRead], "clean", "A stale copy followed by a fresh read must be clean: the latest copy wins");
expectMark([...freshRead, ...staleRead], "changed", "A fresh copy followed by a stale one must be marked: the latest copy wins");
expectMark([...cleanupBlock, ...staleRead], "changed", "A stale read after a fresh /skill block must be marked: the latest copy wins across kinds");
expectMark([...staleRead, ...cleanupBlock], "clean", "A fresh /skill block after a stale read must be clean: the latest copy wins across kinds");
// A context edit that replaces the latest copy leaves the older one, which is what the model has.
const withLatestRemoved = (older, latest) => [
	...projectedEntries(older),
	latest[0] && { sourceEntry: { type: "message", message: latest[0] }, messages: [latest[0]] },
	{ sourceEntry: { type: "message", message: latest[1] }, messages: [{ ...latest[1], content: [{ type: "text", text: "[Folded by a context edit.]" }] }] },
];
deepEqual(marksOf(withLatestRemoved(staleRead, freshRead), [cleanup]), { cleanup: "changed" }, "With the latest copy edited out, the older stale copy must be compared");
deepEqual(marksOf(withLatestRemoved(freshRead, staleRead), [cleanup]), { cleanup: "clean" }, "With the latest stale copy edited out, the older fresh copy must be compared");
deepEqual(marksOf(withLatestRemoved([], freshRead), [cleanup]), {}, "With every copy edited out, the skill must have no pill");

// The agent edits a loaded skill: marked until it reads the skill again (Gilad's pick A).
const agentEdit = [
	{ role: "assistant", content: [{ type: "toolCall", id: "edit", name: "edit", arguments: { path: cleanup.filePath, edits: [{ oldText: "Reclaim", newText: "Free" }] } }], stopReason: "toolUse", timestamp: 510, usage: usage(1_000) },
	{ role: "toolResult", toolCallId: "edit", toolName: "edit", content: [{ type: "text", text: "Successfully replaced 1 block(s)." }], isError: false, timestamp: 511 },
];
setCleanup(cleanupFile.replace("Reclaim", "Free"));
expectMark([...freshRead, ...agentEdit], "changed", "The agent's own edit of a loaded skill must mark it");
expectMark([...freshRead, ...agentEdit, ...read("reread", cleanup.filePath, cleanupFile.replace("Reclaim", "Free"))], "clean", "Reading the edited skill again must clear the mark");
setCleanup(cleanupFile);

// A deleted or renamed file.
rmSync(cleanup.filePath);
expectMark(cleanupBlock, "changed", "A /skill block whose file was deleted or renamed must keep its pill and be marked");
expectMark(freshRead, "changed", "A read whose file was deleted must be marked");
setCleanup(cleanupFile);
deepEqual(marksOf(projectedEntries(freshRead), [{ name: "cleanup", filePath: join(skillRoot, "renamed/SKILL.md") }]), {}, "A read of a path no registered skill has must have no pill, as before");

// A symlinked skill directory: the agent reads the link path Pi lists, and the check reads through it.
symlinkSync(join(skillRoot, "cleanup"), join(skillRoot, "linked"));
const linked = { name: "cleanup", filePath: join(skillRoot, "linked/SKILL.md") };
const linkedRead = read("linked", linked.filePath, cleanupFile);
expectMark(linkedRead, "clean", "A read through a symlinked skill directory must be clean", linked);
setCleanup(cleanupFile.replace("Reclaim", "Free"));
expectMark(linkedRead, "changed", "A change to a symlinked skill's target must mark it", linked);
setCleanup(cleanupFile);

// The same symlinked directory, read through the other side: Pi lists the link, the agent reads the target, or the reverse.
const targetRead = read("target", cleanup.filePath, cleanupFile);
expectMark(targetRead, "clean", "A read through the symlink's target must match the skill Pi lists at the link", linked);
expectMark(linkedRead, "clean", "A read through the link must match the skill registered at its target");
setCleanup(cleanupFile.replace("Reclaim", "Free"));
expectMark(targetRead, "changed", "A change must mark a skill read through its symlink's target", linked);
setCleanup(cleanupFile);

// A nested read inside a codemode script, matched by the text this extension recorded.
const nestedResult = {
	role: "toolResult", toolCallId: "script", toolName: "codemode", isError: false, timestamp: 520,
	content: [{ type: "text", text: `Script output:\n${cleanupFile}` }],
	nestedCalls: { calls: [{ id: "script/1", name: "read", arguments: { path: cleanup.filePath } }] },
};
const nestedTexts = new Map([["script/1", [{ toolCallId: "script/1", text: cleanupFile }]]]);
deepEqual(marksOf(projectedEntries([nestedResult]), [cleanup], nestedTexts), { cleanup: "clean" }, "A nested read that matches its file must be clean");
setCleanup(cleanupFile.replace("Reclaim", "Free"));
deepEqual(marksOf(projectedEntries([nestedResult]), [cleanup], nestedTexts), { cleanup: "changed" }, "A nested read whose file changed must be marked");
setCleanup(cleanupFile);
deepEqual(marksOf(projectedEntries([nestedResult]), [linked], nestedTexts), { cleanup: "clean" }, "A nested read through the symlink's target must match the skill Pi lists at the link");
const nestedStart = (path) => ({ type: "tool_execution_start", toolCallId: "script/1", toolName: "read", args: { path }, parentToolCallId: "script" });
deepEqual(
	[isNestedSkillRead(nestedStart(cleanup.filePath), [linked], cwd), isNestedSkillRead(nestedStart(linked.filePath), [cleanup], cwd)],
	[true, true],
	"A nested read must be recorded through either side of a symlinked skill directory",
);

// Pi 1.10 reads `@pair/SKILL.md` from pair/, and 1.11 from @pair/. The pill must name the skill whose file Pi's own read opened.
const pairFolder = join(skillRoot, "at-prefix");
const pairSkills = [["plain-pair", "pair"], ["at-pair", "@pair"]].map(([name, folder]) => ({ name, filePath: writeSkill(`at-prefix/${folder}/SKILL.md`, name) }));
const pairResult = await createReadToolDefinition(pairFolder).execute("pair", { path: "@pair/SKILL.md" }, undefined, undefined, {});
const pairText = pairResult.content[0].text;
deepEqual(
	getLoadedSkills(read("pair", "@pair/SKILL.md", pairText), pairSkills, pairFolder).map(({ name }) => name),
	[pairText],
	"A read through a path that starts with @ must credit the skill whose file Pi opened",
);

// The widget: the asterisk, its colour, its place in the ladder, and when the files are compared.
const oneAtomDarkConservative = { mdCode: "86;182;194", dim: "74;80;90" };
const ansiTheme = {
	...theme,
	fg: (token, text) => `\x1b[38;2;${oneAtomDarkConservative[token] ?? "1;1;1"}m${text}\x1b[39m`,
	getFgAnsi: (token) => `\x1b[38;2;${oneAtomDarkConservative[token] ?? "1;1;1"}m`,
};
const ansiWidget = widgetFactory(tui, ansiTheme);
const plainRows = (columns) => ansiWidget.render(columns).slice(1).map(stripVTControlCharacters);
const rowNames = ["theory-of-mind", "cleanup", "tdd", "herdr"];
const rowFiles = Object.fromEntries(rowNames.filter((name) => name !== "cleanup").map((name) => [name, writeSkill(`${name}/SKILL.md`, `---\nname: ${name}\n---\nUse ${name}.\n`)]));
effectiveMessages = [
	...rowNames.map((name) => name === "cleanup" ? piBlock(name, cleanup.filePath, cleanupBody) : piBlock(name, rowFiles[name], `Use ${name}.`)),
	{ role: "assistant", content: [], stopReason: "stop", timestamp: 600, usage: usage(100_000) },
];
currentTokens = 118_000;
tui.terminal.rows = 40;
await sessionTree({ type: "session_tree" }, extensionContext);
deepEqual(plainRows(80), [" theory-of-mind -18k · cleanup -18k · tdd -18k · herdr -18k"], "Clean skills must show no asterisk");

setCleanup(cleanupFile.replace("Reclaim", "Free"));
// Redraws must not compare files: if any of these redraws did, the changed file would already show its asterisk.
for (let redraw = 0; redraw < 50; redraw += 1) ansiWidget.render(80);
deepEqual(plainRows(80), [" theory-of-mind -18k · cleanup -18k · tdd -18k · herdr -18k"], "A file change must not reach the row on a plain redraw");
mock.timers.tick(60_000);
deepEqual(plainRows(80), [" theory-of-mind -18k · cleanup* -18k · tdd -18k · herdr -18k"], "The minute tick must mark a skill whose file changed while idle");
const quietSkillHue = "\x1b[38;2;81;143;154m*\x1b[39m";
deepEqual(
	ansiWidget.render(80).at(-1).includes(`\x1b[38;2;86;182;194mcleanup\x1b[39m${quietSkillHue}`),
	true,
	"The asterisk must follow the name in the skill hue quieted toward dim, rgb(81,143,154) in one-atom-dark-conservative",
);

// The asterisk is part of the name, so it survives every ladder step until its skill hides behind +N.
const ladderNames = ["theory-of-mind", "cleanup", "cautious-refactor", "ai-to-delegated", "tdd", "herdr"];
const ladderFiles = Object.fromEntries(ladderNames.filter((name) => name !== "cleanup").map((name) => [name, writeSkill(`${name}/SKILL.md`, `Use ${name}.\n`)]));
await runEnd({ type: "agent_end" }, extensionContext);
setCleanup(cleanupFile);
effectiveMessages = [
	...ladderNames.map((name) => name === "cleanup" ? piBlock(name, cleanup.filePath, cleanupBody) : piBlock(name, ladderFiles[name], `Use ${name}.`)),
	{ role: "assistant", content: [], stopReason: "stop", timestamp: 610, usage: usage(100_000) },
];
await runEnd({ type: "agent_end" }, extensionContext);
assert(!ansiWidget.render(80).at(-1).includes("*"), "A agent_end after the file was restored must clear the asterisk");
writeFileSync(ladderFiles["cautious-refactor"], "Use it differently.\n");
setCleanup(cleanupFile.replace("Reclaim", "Free"));
await runEnd({ type: "agent_end" }, extensionContext);
for (const { columns, rows, step, expected } of [
	{ columns: 80, rows: 40, step: "the fullest layout", expected: [" theory-of-mind -18k · cleanup* -18k · cautious-refactor* -18k", " ai-to-delegated -18k · tdd -18k · herdr -18k"] },
	{ columns: 60, rows: 22, step: "no token ages", expected: [" theory-of-mind · cleanup* · cautious-refactor*", " ai-to-delegated · tdd · herdr"] },
	{ columns: 46, rows: 22, step: "no separators", expected: [" theory-of-mind cleanup* cautious-refactor*", " ai-to-delegated tdd herdr"] },
	{ columns: 40, rows: 22, step: "middle truncation", expected: [" theory…f-mind cleanup* cautio…factor*", " ai-to-…egated tdd herdr"] },
	{ columns: 40, rows: 21, step: "a phone's one row, with +N", expected: [" theo…mind cleanup* caut…ctor* +3"] },
	{ columns: 32, rows: 21, step: "the changed cautious-refactor hidden behind +N", expected: [" theo…mind cleanup* +4"] },
]) {
	tui.terminal.rows = rows;
	deepEqual(plainRows(columns), expected, `At ${columns}x${rows} (${step}), the asterisk must stay on its name until its skill hides`);
}

// A file the footer cannot use never crashes Pi, on a session event or on the minute tick: its skill is marked.
const unusable = {
	"bad-yaml": () => writeSkill("bad-yaml/SKILL.md", "---\nname: bad-yaml\ndescription: Use when: closing out\n---\nUse it.\n"),
	"a-directory": () => { const filePath = join(skillRoot, "a-directory/SKILL.md"); mkdirSync(filePath, { recursive: true }); return filePath; },
	"a-loop": () => { const filePath = join(skillRoot, "a-loop/SKILL.md"); mkdirSync(dirname(filePath), { recursive: true }); symlinkSync(filePath, filePath); return filePath; },
	"no-access": () => { const filePath = writeSkill("no-access/SKILL.md", "Use it.\n"); chmodSync(filePath, 0o000); return filePath; },
};
const unusablePaths = Object.fromEntries(Object.entries(unusable).map(([name, make]) => [name, join(skillRoot, `${name}/SKILL.md`)]));
for (const name of Object.keys(unusable)) writeSkill(`${name}/SKILL.md`, name === "bad-yaml" ? "---\nname: bad-yaml\ndescription: Fine.\n---\nUse it.\n" : "Use it.\n");
effectiveMessages = [
	...Object.keys(unusable).map((name) => piBlock(name, unusablePaths[name], "Use it.")),
	{ role: "assistant", content: [], stopReason: "stop", timestamp: 620, usage: usage(100_000) },
];
tui.terminal.rows = 40;
await runEnd({ type: "agent_end" }, extensionContext);
deepEqual(plainRows(80), [" bad-yaml -18k · a-directory -18k · a-loop -18k · no-access -18k"], "The usable files must start clean");
for (const [name, make] of Object.entries(unusable)) {
	rmSync(unusablePaths[name], { recursive: true, force: true });
	make();
}
assert(fileText(unusablePaths["no-access"]) === null, "The no-access fixture must be unreadable: run the tests as a non-root user");
mock.timers.tick(60_000);
deepEqual(plainRows(80), [" bad-yaml* -18k · a-directory* -18k · a-loop* -18k · no-access* -18k"], "The minute tick must survive and mark invalid YAML, a directory, a symlink loop and an unreadable file");
await runEnd({ type: "agent_end" }, extensionContext);
deepEqual(plainRows(80), [" bad-yaml* -18k · a-directory* -18k · a-loop* -18k · no-access* -18k"], "A session event must survive and mark the same files");
chmodSync(unusablePaths["no-access"], 0o644);

// Gilad's setup: Pi lists `…/agent/skills/<name>/SKILL.md`, a symlinked directory into `…/.agents/skills/<name>`.
const agentsSkills = join(skillRoot, ".agents/skills");
const piSkills = join(skillRoot, "agent/skills");
mkdirSync(piSkills, { recursive: true });
const agentsFile = (name) => join(agentsSkills, name, "SKILL.md");
const piFile = (name) => join(piSkills, name, "SKILL.md");
for (const name of ["create-project", "plain"]) writeSkill(`.agents/skills/${name}/SKILL.md`, `Use ${name}.\n`);
symlinkSync(join(agentsSkills, "create-project"), join(piSkills, "create-project"));
skills.splice(0, skills.length,
	{ name: "create-project", filePath: piFile("create-project") },
	{ name: "plain", filePath: agentsFile("plain") },
);
effectiveMessages = [
	...read("via-target", agentsFile("create-project"), "Use create-project.\n"),
	...read("plain", agentsFile("plain"), "Use plain.\n"),
	{ role: "assistant", content: [], stopReason: "stop", timestamp: 630, usage: usage(100_000) },
];
await runEnd({ type: "agent_end" }, extensionContext);
deepEqual(plainRows(80), [" create-project -117k · plain -18k"], "A skill read through its symlink's target must show its pill, beside a plain one");

// Matching runs on refresh only: repointing the link changes its real path, which no redraw may notice.
writeSkill(".agents/skills/elsewhere/SKILL.md", "Use create-project.\n");
rmSync(join(piSkills, "create-project"));
symlinkSync(join(agentsSkills, "elsewhere"), join(piSkills, "create-project"));
for (let redraw = 0; redraw < 50; redraw += 1) ansiWidget.render(80);
deepEqual(plainRows(80), [" create-project -117k · plain -18k"], "A plain redraw must not follow symlinks again");
mock.timers.tick(60_000);
deepEqual(plainRows(80), [" create-project -117k · plain -18k"], "The minute tick must not follow symlinks again");
await runEnd({ type: "agent_end" }, extensionContext);
deepEqual(plainRows(80), [" plain -18k"], "agent_end must match against the link's new real path");
rmSync(join(piSkills, "create-project"));
symlinkSync(join(agentsSkills, "create-project"), join(piSkills, "create-project"));
await runEnd({ type: "agent_end" }, extensionContext);

// A skill deleted between turns: realpath cannot follow a missing file, and the footer neither crashes nor drops the mark.
effectiveMessages = [
	...read("via-link", piFile("create-project"), "Use create-project.\n"),
	...read("plain", agentsFile("plain"), "Use plain.\n"),
	{ role: "assistant", content: [], stopReason: "stop", timestamp: 640, usage: usage(100_000) },
];
await runEnd({ type: "agent_end" }, extensionContext);
deepEqual(plainRows(80), [" create-project -117k · plain -18k"], "The skills must start clean");
rmSync(join(agentsSkills, "create-project"), { recursive: true });
rmSync(join(agentsSkills, "plain"), { recursive: true });
mock.timers.tick(60_000);
deepEqual(plainRows(80), [" create-project* -117k · plain* -18k"], "The minute tick must mark deleted skills, behind a dangling link or not");
await runEnd({ type: "agent_end" }, extensionContext);
deepEqual(plainRows(80), [" create-project* -117k · plain* -18k"], "agent_end must keep deleted skills' pills and mark them");

console.log("custom-footer skill tracking regression ok");
