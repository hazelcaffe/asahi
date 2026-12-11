import type { AsahiState, Controller } from "../asahi/controller";
import schema from "./schema.json";

export const available = location.origin === "https://www.infinitecampus.courses";
const key = "asahi.diagnostics.tab.v1";
type Level = "debug" | "info" | "log" | "warn" | "error";
type Entry = { t: number; k: string; v: string; n: number; line: number; col: number };
const backlog: Entry[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let active: AbortController | null = null;
let delay = 2000;
let snapshot = { id: "", status: "Off" };
const listeners = new Set<() => void>();
export const subscribe = (f: () => void) => {
	listeners.add(f);
	return () => {
		listeners.delete(f);
	};
};
export const getDiagnostics = () => snapshot;
function show(id: string, status: string) {
	snapshot = { id, status };
	for (const f of listeners) f();
}
function schedule(ms: number) {
	if (snapshot.id && !active && timer === undefined)
		timer = setTimeout(() => {
			timer = undefined;
			void flush();
		}, ms);
}
function record(k: string, v: string, line = 0, col = 0) {
	if (!available) return;
	const t = Math.min(0xffffffff, Math.round(performance.now()));
	const last = backlog.at(-1);
	if (last && last.k === k && last.v === v && last.line === line && last.col === col && last.n < 65535) last.n++;
	else {
		if (backlog.length >= 120) backlog.shift();
		backlog.push({ t, k, v, n: 1, line, col });
	}
	schedule(delay);
}
async function flush() {
	const { id } = snapshot;
	if (!id || active || !backlog.length) return;
	const req = new AbortController();
	active = req;
	const events = backlog.splice(0, 24);
	const deadline = setTimeout(() => req.abort(), 10000);
	try {
		const response = await fetch("/api/diagnostics", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			credentials: "omit",
			referrerPolicy: "no-referrer",
			cache: "no-store",
			keepalive: true,
			signal: req.signal,
			body: JSON.stringify({ id, events }),
		});
		if (response.status !== 204) throw new Error("Upload failed");
		if (snapshot.id === id) {
			delay = 2000;
			show(id, "Uploaded");
		}
	} catch {
		if (snapshot.id === id) {
			backlog.unshift(...events);
			backlog.splice(120);
			delay = Math.min(60000, delay * 2);
			show(id, "Retrying upload");
		}
	} finally {
		clearTimeout(deadline);
		if (active === req) {
			active = null;
			if (backlog.length) schedule(delay);
		}
	}
}
function begin(id: string) {
	show(id, "Waiting to upload");
	record("session", "sharing");
	record("session", navigator.usb ? "webusb-present" : "webusb-missing");
	record("session", typeof VideoDecoder === "undefined" ? "decoder-missing" : "decoder-present");
	void flush();
}
export function setSharing(on: boolean) {
	if (!available || on === Boolean(snapshot.id)) return;
	const id = on ? crypto.randomUUID().replaceAll("-", "").slice(-16) : "";
	try {
		if (on) sessionStorage.setItem(key, id);
		else sessionStorage.removeItem(key);
	} catch {
		/* Works for this page without storage. */
	}
	if (on) {
		begin(id);
		return;
	}
	show("", "Off");
	clearTimeout(timer);
	timer = undefined;
	active?.abort();
	active = null;
	backlog.length = 0;
	delay = 2000;
}

// Only fixed strings from this app can leave the browser. Never serialize arbitrary arguments, errors, or URLs.
function reason(value: unknown): string {
	const text = (typeof value === "string" ? value : value instanceof Error ? value.message : "").slice(0, 512);
	for (const s of schema.messages) if (text.startsWith(s)) return s;
	for (const [pattern, label] of rules) if (pattern.test(text)) return label;
	if (value instanceof Error) return schema.messages.includes(value.name) ? value.name : "operation failed";
	return "unclassified";
}
const rules: [RegExp, string][] = [
	[/password|credential|login/i, "relay login"],
	[/busy|claim interface/i, "USB busy"],
	[/notallowed|denied|permission/i, "permission denied"],
	[/time.?out|timed out/i, "timeout"],
	[/disconnect|unplug/i, "disconnected"],
	[/unsupported|codec|decoder/i, "unsupported codec"],
	[/install|apk/i, "app install"],
	[/webusb|usb/i, "USB connection"],
	[/wisp/i, "Wisp connection"],
	[/socket/i, "socket connection"],
	[/audio|sound/i, "audio playback"],
	[/fetch|network/i, "network fetch"],
];
function capture(k: string, args: unknown[]) {
	const err = args.find((a) => a instanceof Error);
	// Only numeric source coordinates from the compiled first-party bundle, never a stack or a path.
	const frame = err?.stack
		?.slice(0, 2048)
		.match(/https:\/\/www\.infinitecampus\.courses\/assets\/[\w-]+\.js:(\d{1,7}):(\d{1,7})/);
	const v = args.map(reason).find((s) => s !== "unclassified") ?? "unclassified";
	record(k, v, Number(frame?.[1] ?? 0), Number(frame?.[2] ?? 0));
}
if (available) {
	for (const k of ["debug", "info", "log", "warn", "error"] as Level[]) {
		// biome-ignore lint/suspicious/noConsole: Keep each original method working when the diagnostic hook is installed.
		const original = console[k].bind(console);
		console[k] = (...args: unknown[]) => {
			original(...args);
			try {
				capture(k, args.slice(0, 4));
			} catch {
				/* Diagnostics must never interrupt the app. */
			}
		};
	}
	window.addEventListener(
		"error",
		(e) => {
			if (e instanceof ErrorEvent) capture("exception", [e.error, e.message]);
			else record("exception", "resource load");
		},
		true,
	);
	window.addEventListener("unhandledrejection", (e) => capture("rejection", [e.reason]));
	window.addEventListener("online", () => record("session", "online"));
	window.addEventListener("offline", () => record("session", "offline"));
	document.addEventListener("visibilitychange", () => {
		if (document.hidden) void flush();
	});
	window.addEventListener("pagehide", () => void flush());
	try {
		const id = sessionStorage.getItem(key);
		if (id && /^[0-9a-f]{16}$/.test(id)) begin(id);
	} catch {
		/* Storage may be disabled. */
	}
}

export function watchController(controller: Controller) {
	if (!available) return;
	const last = new Map<string, string>();
	let lastError: AsahiState["error"] = null;
	const onChange = () => {
		const s = controller.getState();
		const fields = {
			step: s.step,
			desktop: s.desktop,
			network: s.network,
			route: s.phoneNetwork ? "phone" : s.route,
			audio: s.sound,
			output: s.audioOutput,
			picture: s.hasPicture ? "received" : "waiting",
			source: s.setup,
		};
		for (const [k, v] of Object.entries(fields))
			if (last.get(k) !== v) {
				last.set(k, v);
				record(k, v);
			}
		const error = s.error ?? s.desktopProblem;
		if (error && error !== lastError) record("ui-error", reason(error));
		lastError = error;
	};
	controller.subscribe(onChange);
	onChange();
}
