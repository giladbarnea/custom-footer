import {
	parseSkillBlock, stripFrontmatter,
	type ProjectedSessionEntry, type SessionEntry, type ToolExecutionEndEvent, type ToolExecutionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve, sep } from "node:path";

export type SkillLocation = {
	filePath: string;
	name: string;
};

/**
 * A skill's latest copy in the window, kept as a hash of its text. A block is a
 * `/skill` expansion. A read holds file lines from `startLine` (zero-based), and
 * a null `lineCount` means it ran to the end of the file.
 */
export type SkillCopy =
	| { kind: "block"; filePath: string; hash: string }
	| { kind: "read"; filePath: string; startLine: number; lineCount: number | null; hash: string };

export type LoadedSkill = {
	/** Null when the latest copy cannot be compared with the file: a sampled or paged read, or a block not in Pi's format. */
	copy: SkillCopy | null;
	loadedAtTokens: number | null;
	name: string;
};

type SkillCopyText =
	| { kind: "block"; filePath: string; text: string }
	| { kind: "read"; filePath: string; startLine: number; lineCount: number | null; text: string };

/**
 * A skill file's text that a call printed, kept as a custom session entry: Pi does not persist nested results,
 * and bash output does not say which file it holds.
 */
export type SkillFileRecording = {
	toolCallId: string;
	text: string;
	/** The file the text is. Absent for a nested read, whose own path names it. */
	filePath?: string;
};

// Named before bash recordings existed; the value stays for sessions that already hold these entries.
export const SKILL_FILE_RECORDING_ENTRY = "custom-footer-nested-skill-read";

type UnknownRecord = Record<string, unknown>;

const MAX_SKILL_NAME_LENGTH = 64;
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Pi's `/skill` block starts its body with this line.
const BLOCK_PREAMBLE = /^References are relative to [^\n]*\n\n/;
// Pi's read, and pi-output-data-toolkit's, end a range that stops before the end of the file with this notice.
const RANGE_NOTICE = /\n\n\[(?:Showing lines \d+-\d+ of \d+(?: \([^)]*\))?|\d+ more lines in file)\. Use offset=\d+ to continue\.\]$/;
// pi-output-data-toolkit appends this when a read completes the file's coverage.
const COMPLETION_NOTICE = /\n\n\[You’ve now seen 100% of this file’s contents [^\]]*\]$/;
// pi-output-data-toolkit's sampled and paged reads, which are not one contiguous line range.
const NONCONTIGUOUS_READ = /^(?:\[Output truncated intelligently: |<lines \d+-\d+>\n|\[Lines \d+-\d+ have all been shown already\.\])/;

function isRecord(value: unknown): value is UnknownRecord {
	return typeof value === "object" && value !== null;
}

function resolvePath(cwd: string, rawPath: string): string {
	const path = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
	return path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(cwd, path);
}

/** The path with symlinks followed, or just resolved when it cannot be followed, such as a deleted file. */
function realPath(cwd: string, rawPath: string): string {
	const path = resolvePath(cwd, rawPath);
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

function textFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.flatMap((block) =>
		isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : [],
	).join("\n");
}

function isValidSkillName(name: string): boolean {
	return name.length <= MAX_SKILL_NAME_LENGTH && SKILL_NAME_PATTERN.test(name);
}

function hashText(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function hashedCopy({ text, ...location }: SkillCopyText): SkillCopy {
	return { ...location, hash: hashText(text) };
}

function blockCopy(block: string): SkillCopyText | null {
	const parsed = parseSkillBlock(block);
	return parsed && { kind: "block", filePath: parsed.location, text: parsed.content.replace(BLOCK_PREAMBLE, "") };
}

function readCopy(filePath: string, offset: unknown, delivered: string): SkillCopyText | null {
	if (NONCONTIGUOUS_READ.test(delivered)) return null;
	const untilNotice = delivered.replace(COMPLETION_NOTICE, "");
	const text = untilNotice.replace(RANGE_NOTICE, "");
	return {
		kind: "read",
		filePath,
		startLine: typeof offset === "number" ? Math.max(0, offset - 1) : 0,
		lineCount: text === untilNotice ? null : text.split("\n").length,
		text,
	};
}

/** The block body Pi would build from the file now, or null when Pi cannot parse its frontmatter. */
function blockBody(diskText: string): string | null {
	try {
		return stripFrontmatter(diskText).trim();
	} catch {
		return null;
	}
}

function comparableDiskText(copy: SkillCopy, diskText: string): string | null {
	if (copy.kind === "block") return blockBody(diskText);
	const end = copy.lineCount === null ? undefined : copy.startLine + copy.lineCount;
	return diskText.split("\n").slice(copy.startLine, end).join("\n");
}

/**
 * Whether a skill's copy in the window still matches its file's text now. A missing file never matches,
 * nor does a block's file whose frontmatter Pi can no longer parse.
 *
 * @example
 * const copy = { kind: "read", filePath: "/s/SKILL.md", startLine: 1, lineCount: 1, hash: createHash("sha256").update("b").digest("hex") } as const;
 * [isCopyCurrent(copy, "a\nb\nc"), isCopyCurrent(copy, "a\nB\nc"), isCopyCurrent(copy, null)] // [true, false, false]
 */
export function isCopyCurrent(copy: SkillCopy, diskText: string | null): boolean {
	const comparable = diskText === null ? null : comparableDiskText(copy, diskText);
	return comparable !== null && hashText(comparable) === copy.hash;
}

function expandedSkillBlocks(content: unknown, originalContent: unknown): Array<{ name: string; copy: SkillCopyText | null }> {
	const text = textFromContent(content);
	return [...textFromContent(originalContent).matchAll(/<skill name="([^"]+)" location="[^"]+">[\s\S]*?<\/skill>/g)]
		.filter((match) => text.includes(match[0]) && isValidSkillName(match[1]!))
		.map((match) => ({ name: match[1]!, copy: blockCopy(match[0]) }));
}

function readPaths(toolCall: UnknownRecord): string[] {
	if (!isRecord(toolCall.arguments)) return [];
	if (toolCall.name === "read" && typeof toolCall.arguments.path === "string") {
		return [toolCall.arguments.path];
	}
	return [];
}

/** Skill names by their file's real path, so a read through a symlink or its target both match. */
type SkillsByRealPath = ReadonlyMap<string, readonly string[]>;

function skillsByRealPath(skills: readonly SkillLocation[], cwd: string): SkillsByRealPath {
	const byPath = new Map<string, string[]>();
	for (const skill of skills) {
		const path = realPath(cwd, skill.filePath);
		byPath.set(path, [...(byPath.get(path) ?? []), skill.name]);
	}
	return byPath;
}

function skillNamesForReadPath(rawPath: string, skills: SkillsByRealPath, cwd: string): readonly string[] {
	return skills.get(realPath(cwd, rawPath)) ?? [];
}

/**
 * Whether a starting tool call is a nested skill read, such as one from a codemode script.
 *
 * @example
 * isNestedSkillRead({ type: "tool_execution_start", toolCallId: "c/1", toolName: "read", args: { path: "/s/SKILL.md" }, parentToolCallId: "c" }, [{ name: "s", filePath: "/s/SKILL.md" }], "/") // true
 */
export function isNestedSkillRead(event: ToolExecutionStartEvent, skills: readonly SkillLocation[], cwd: string): boolean {
	if (event.parentToolCallId === undefined) return false;
	const paths = readPaths({ name: event.toolName, arguments: event.args });
	if (paths.length === 0) return false;
	const skillPaths = skillsByRealPath(skills, cwd);
	return paths.some((path) => skillNamesForReadPath(path, skillPaths, cwd).length > 0);
}

/** The folders skill files live in: each skill's listed folder and its SKILL.md's real folder. */
function skillFolders(skills: readonly SkillLocation[], cwd: string): string[] {
	return [...new Set(skills.flatMap((skill) => [dirname(resolvePath(cwd, skill.filePath)), dirname(realPath(cwd, skill.filePath))]))]
		.map((folder) => folder + sep);
}

/**
 * The skill files a starting bash call names: each word of its command that resolves under a skill folder.
 * Paths the shell decides, through `cd`, variables or globs, are not followed.
 *
 * @example
 * bashSkillFiles({ type: "tool_execution_start", toolCallId: "c", toolName: "bash", args: { command: "echo x && cat '/s/SKILL.md' /t.md" } }, [{ name: "s", filePath: "/s/SKILL.md" }], "/") // ["/s/SKILL.md"]
 */
export function bashSkillFiles(event: ToolExecutionStartEvent, skills: readonly SkillLocation[], cwd: string): string[] {
	if (event.toolName !== "bash" || typeof event.args?.command !== "string") return [];
	const folders = skillFolders(skills, cwd);
	const paths = event.args.command.split(/[\s;&|<>()`]+/)
		.map((word: string) => word.replace(/^['"]|['"]$/g, ""))
		.filter(Boolean)
		.map((word: string) => resolvePath(cwd, word))
		.filter((path: string) => folders.some((folder) => path.startsWith(folder)));
	return [...new Set<string>(paths)];
}

/**
 * Recordings of the named skill files whose whole current text an ended bash call printed.
 *
 * @example
 * printedSkillFiles({ type: "tool_execution_end", toolCallId: "c", toolName: "bash", result: { content: [{ type: "text", text: "---\nBody.\n" }] }, isError: false }, ["/s/SKILL.md", "/s/x.md"], (path) => path === "/s/SKILL.md" ? "Body.\n" : "Other.") // [{ toolCallId: "c", filePath: "/s/SKILL.md", text: "Body.\n" }]
 */
export function printedSkillFiles(event: ToolExecutionEndEvent, filePaths: readonly string[], readFile: (filePath: string) => string | null): SkillFileRecording[] {
	const output = textFromContent(event.result?.content);
	return filePaths.flatMap((filePath) => {
		const text = readFile(filePath);
		return text && output.includes(text) ? [{ toolCallId: event.toolCallId, filePath, text }] : [];
	});
}

/**
 * The text a successful nested read returned to its caller, to match against the parent result later.
 *
 * @example
 * nestedReadText({ type: "tool_execution_end", toolCallId: "c/1", toolName: "read", result: { content: [{ type: "text", text: "Body." }] }, isError: false }) // "Body."
 */
export function nestedReadText(event: ToolExecutionEndEvent): string | null {
	return event.isError ? null : textFromContent(event.result?.content);
}

/**
 * Skill-file recordings on a session branch, by the tool call id that printed them.
 *
 * @example
 * skillFileRecordings([]) // Map(0) {}
 */
export function skillFileRecordings(branch: readonly SessionEntry[]): Map<string, SkillFileRecording[]> {
	const recordings = new Map<string, SkillFileRecording[]>();
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== SKILL_FILE_RECORDING_ENTRY) continue;
		const recording = entry.data as SkillFileRecording;
		recordings.set(recording.toolCallId, [...(recordings.get(recording.toolCallId) ?? []), recording]);
	}
	return recordings;
}

/**
 * Whether a call's text reached the model inside a result, as written or JSON-escaped, as codemode prints an object.
 *
 * @example
 * [isDelivered("a\nb", 'x{"c":"a\\nb"}'), isDelivered("a\nb", "a")] // [true, false]
 */
function isDelivered(text: string, result: string): boolean {
	return result.includes(text) || result.includes(JSON.stringify(text).slice(1, -1));
}

/** Skills whose recorded text, from the result's own call or its nested calls, survives in the projected result. */
function deliveredRecordedSkills(
	message: UnknownRecord,
	skills: SkillsByRealPath,
	cwd: string,
	recordings: ReadonlyMap<string, readonly SkillFileRecording[]>,
): Array<{ name: string; copy: SkillCopyText | null }> {
	const nestedCalls = isRecord(message.nestedCalls) && Array.isArray(message.nestedCalls.calls) ? message.nestedCalls.calls.filter(isRecord) : [];
	const calls = [{ id: message.toolCallId }, ...nestedCalls];
	const deliveredText = textFromContent(message.content);
	return calls.flatMap((call) => (typeof call.id === "string" ? recordings.get(call.id) ?? [] : []).flatMap(({ text, filePath }) => {
		if (!isDelivered(text, deliveredText)) return [];
		const offset = filePath === undefined && isRecord(call.arguments) ? call.arguments.offset : undefined;
		return (filePath === undefined ? readPaths(call) : [filePath]).flatMap((path) => skillNamesForReadPath(path, skills, cwd)
			.map((name) => ({ name, copy: readCopy(resolvePath(cwd, path), offset, text) })));
	}));
}

function assistantPromptTokens(message: UnknownRecord, compactionTimestamp: number | null): number | null {
	if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") return null;
	if (compactionTimestamp !== null && (typeof message.timestamp !== "number" || message.timestamp <= compactionTimestamp)) return null;
	if (!isRecord(message.usage)) return null;
	const { input, cacheRead, cacheWrite } = message.usage;
	if (typeof input !== "number" || typeof cacheRead !== "number" || typeof cacheWrite !== "number") return null;
	const promptTokens = input + cacheRead + cacheWrite;
	return promptTokens > 0 ? promptTokens : null;
}

function latestCompactionTimestamp(history: readonly unknown[]): number | null {
	return history.reduce<number | null>((latest, message) => {
		if (!isRecord(message) || message.role !== "compactionSummary" || typeof message.timestamp !== "number") return latest;
		return latest === null ? message.timestamp : Math.max(latest, message.timestamp);
	}, null);
}

/**
 * Return skills whose loaded text survives verbatim in Pi's projection, with their first valid post-load prompt size
 * and their latest surviving copy.
 *
 * @example
 * getLoadedSkills([], [], "/workspace", new Map()) // []
 */
export function getLoadedSkills(
	entries: readonly ProjectedSessionEntry[],
	skills: readonly SkillLocation[],
	cwd: string,
	recordings: ReadonlyMap<string, readonly SkillFileRecording[]>,
): LoadedSkill[] {
	const history: Array<{ message: unknown; originalContent: unknown }> = entries.flatMap(({ sourceEntry, messages }) => messages.map((message) => ({
		message,
		originalContent: sourceEntry.type === "message" && "content" in sourceEntry.message ? sourceEntry.message.content : undefined,
	})));
	const compactionTimestamp = latestCompactionTimestamp(history.map(({ message }) => message));
	const skillPaths = skillsByRealPath(skills, cwd);
	const loadedSkills = new Map<string, number | null>();
	const latestCopies = new Map<string, SkillCopyText | null>();
	const pendingBaselines = new Set<string>();
	const readsByToolCall = new Map<string, { skillNames: string[]; filePath: string; offset: unknown }>();

	const markLoaded = ({ name, copy }: { name: string; copy: SkillCopyText | null }) => {
		loadedSkills.set(name, null);
		latestCopies.set(name, copy);
		pendingBaselines.add(name);
	};

	for (const { message, originalContent } of history) {
		if (!isRecord(message)) continue;

		if (message.role === "user") {
			for (const block of expandedSkillBlocks(message.content, originalContent)) markLoaded(block);
			continue;
		}

		if (message.role === "toolResult") {
			for (const recorded of deliveredRecordedSkills(message, skillPaths, cwd, recordings)) markLoaded(recorded);
			if (message.isError !== false || typeof message.toolCallId !== "string") continue;
			const deliveredText = textFromContent(originalContent);
			if (!textFromContent(message.content).includes(deliveredText)) continue;
			const read = readsByToolCall.get(message.toolCallId);
			if (!read) continue;
			for (const name of read.skillNames) markLoaded({ name, copy: readCopy(read.filePath, read.offset, deliveredText) });
			continue;
		}

		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		const promptTokens = assistantPromptTokens(message, compactionTimestamp);
		if (promptTokens !== null) {
			for (const skillName of pendingBaselines) loadedSkills.set(skillName, promptTokens);
			pendingBaselines.clear();
		}

		for (const toolCall of message.content.filter(isRecord)) {
			if (toolCall.type !== "toolCall" || typeof toolCall.id !== "string") continue;
			for (const path of readPaths(toolCall)) {
				const skillNames = skillNamesForReadPath(path, skillPaths, cwd);
				const offset = isRecord(toolCall.arguments) ? toolCall.arguments.offset : undefined;
				if (skillNames.length > 0) readsByToolCall.set(toolCall.id, { skillNames: [...new Set(skillNames)], filePath: resolvePath(cwd, path), offset });
			}
		}
	}

	return [...loadedSkills].map(([name, loadedAtTokens]) => {
		const copy = latestCopies.get(name)!;
		return { name, loadedAtTokens, copy: copy && hashedCopy(copy) };
	});
}
