import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Controller } from "./controller";

const hw = vi.hoisted(() => ({
	known: vi.fn(),
	pick: vi.fn(),
	claim: vi.fn(),
	authorize: vi.fn(),
	deactivate: vi.fn(),
}));
vi.mock("../adb/usb", () => ({
	knownPhone: hw.known,
	pickPhone: hw.pick,
	claimUsb: hw.claim,
	authorizeUsb: hw.authorize,
	sameUsbPhone: Object.is,
	UsbBusyError: class extends Error {},
}));
vi.mock("./airi", () => ({ hasAiri: async () => false }));
vi.mock("./minori", () => ({ hasMinori: async () => false }));
vi.mock("@wonderhoy-labs/shira", async (importOriginal) => ({
	...(await importOriginal<typeof import("@wonderhoy-labs/shira")>()),
	connectWisp: async () => ({ close: vi.fn(), wisp_version: 2 }),
	ShiraLink: class {
		constructor(private options: { events: { onState(s: string): void } }) {}
		start() {
			this.options.events.onState("live");
		}
		stop = vi.fn();
		deactivate = hw.deactivate;
	},
}));
vi.mock("@wonderhoy-labs/shinonome", async (importOriginal) => ({
	...(await importOriginal<typeof import("@wonderhoy-labs/shinonome")>()),
	DesktopSession: class {
		constructor(
			readonly canvas: unknown,
			readonly events: { onAuthenticated(): void; onFirstFrame(): void },
		) {}
		setSound = vi.fn();
		setSharp = vi.fn();
		detach = vi.fn();
		stop = vi.fn();
		dispose = vi.fn();
	},
	runDesktopLink: async (
		socket: { end: Promise<void> },
		session: { events: { onAuthenticated(): void; onFirstFrame(): void } },
	) => {
		session.events.onAuthenticated();
		session.events.onFirstFrame();
		await socket.end;
	},
}));

const device = { name: "Test Android", raw: { close: async () => undefined } };
function phone() {
	const gone = Promise.withResolvers<void>();
	return {
		name: device.name,
		kind: "usb",
		switchNetworkApp: vi.fn(),
		disconnected: gone.promise,
		unplug: () => gone.resolve(),
		close: async () => gone.resolve(),
		network: {
			packagesByUid: vi.fn(async () => new Map()),
			appInfo: vi.fn(async () => ({ installed: true, versionCode: 999999 })),
		},
		desktop: {
			desktopProblem: vi.fn(async () => null),
			serverMode: vi.fn(async () => ({ kind: "desktop" })),
			isServerRunning: vi.fn(async () => true),
			openDesktopSocket: vi.fn(async () => ({ end: gone.promise, close: vi.fn() })),
		},
	};
}

describe("live WebUSB recovery", () => {
	let c: Controller;
	let first: ReturnType<typeof phone>;
	let bus: EventTarget;
	beforeEach(async () => {
		vi.resetAllMocks();
		vi.useFakeTimers();
		bus = new EventTarget();
		vi.stubGlobal("window", new EventTarget());
		vi.stubGlobal("navigator", { usb: bus });
		vi.stubGlobal("location", new URL("https://usb.test"));
		vi.stubGlobal("fetch", async () => new Response(new Uint8Array()));
		first = phone();
		hw.known.mockResolvedValue(device);
		hw.authorize.mockResolvedValueOnce(first);
		c = new (await import("./controller")).Controller();
		await c.connectUsb();
		c.setServerInput("wss://usb.test/w/");
		await c.chooseServer("");
		c.confirmApp();
		await c.launch();
		c.attachCanvas({} as HTMLCanvasElement);
		await vi.advanceTimersByTimeAsync(0);
		expect(c.getState()).toMatchObject({ step: "live", network: "up", desktop: "up", hasPicture: true });
	});
	afterEach(() => {
		c?.endSession();
		vi.clearAllTimers();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});
	it("recovers two transport drops without USB connect events or another chooser, and skips setup probes", async () => {
		for (let attempt = 0; attempt < 2; attempt++) {
			const next = phone();
			hw.authorize.mockResolvedValueOnce(next);
			hw.known.mockResolvedValueOnce(null);
			first.unplug();
			await vi.advanceTimersByTimeAsync(0);
			expect(c.getState()).toMatchObject({ step: "live", desktop: "phone-lost", hasPicture: false });
			await vi.advanceTimersByTimeAsync(5000);
			expect(c.getState()).toMatchObject({ step: "live", desktop: "up", network: "up", hasPicture: true });
			expect(next.network.packagesByUid).not.toHaveBeenCalled();
			expect(next.desktop.desktopProblem).not.toHaveBeenCalled();
			first = next;
		}
		expect(hw.pick).not.toHaveBeenCalled();
		expect(hw.authorize).toHaveBeenCalledTimes(3);
	});
	it("restores the phone network without reopening the desktop or reactivating the relay on replug", async () => {
		c.switchToPhoneNetwork();
		expect(hw.deactivate).toHaveBeenCalledOnce();
		expect(c.getState()).toMatchObject({
			step: "live",
			desktop: "up",
			hasPicture: true,
			phoneNetwork: true,
			network: "off",
		});
		expect(first.desktop.openDesktopSocket).toHaveBeenCalledOnce();
		hw.authorize.mockResolvedValueOnce(phone());
		first.unplug();
		await vi.advanceTimersByTimeAsync(3000);
		expect(c.getState()).toMatchObject({ step: "live", desktop: "up", phoneNetwork: true, network: "off" });
	});
	it("does not race a replug with a click or restart after leaving a pending reconnect", async () => {
		const pending = Promise.withResolvers<ReturnType<typeof phone>>();
		hw.authorize.mockReturnValueOnce(pending.promise);
		first.unplug();
		await vi.advanceTimersByTimeAsync(1000);
		bus.dispatchEvent(new Event("connect"));
		await c.connectUsb();
		await vi.advanceTimersByTimeAsync(2000);
		expect(hw.claim).toHaveBeenCalledTimes(2);
		c.endSession();
		const late = phone();
		pending.resolve(late);
		await vi.advanceTimersByTimeAsync(5000);
		expect(c.getState()).toMatchObject({ step: "usb", phone: null, desktop: "off", network: "off" });
		expect(late.desktop.openDesktopSocket).not.toHaveBeenCalled();
	});
	it("stops background enumeration after two minutes", async () => {
		hw.known.mockResolvedValue(null);
		first.unplug();
		await vi.advanceTimersByTimeAsync(121000);
		const calls = hw.known.mock.calls.length;
		await vi.advanceTimersByTimeAsync(60000);
		expect(hw.known).toHaveBeenCalledTimes(calls);
		expect(hw.pick).not.toHaveBeenCalled();
	});
});
