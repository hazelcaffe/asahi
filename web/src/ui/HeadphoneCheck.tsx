import { useRef, useState } from "react";

/** Exercises the same default computer output as phone playback, even before USB setup. */
export function HeadphoneCheck() {
	const playing = useRef(false);
	const [status, setStatus] = useState("");
	return (
		<div>
			<p>Plug your headphones into this computer and select them as its sound output.</p>
			<mdui-button
				variant="tonal"
				onClick={async () => {
					if (playing.current) return;
					playing.current = true;
					let context: AudioContext | undefined;
					try {
						context = new AudioContext({ latencyHint: "interactive" });
						await context.resume();
						const tone = context.createOscillator();
						const gain = context.createGain();
						const start = context.currentTime;
						tone.frequency.value = 440;
						gain.gain.setValueAtTime(0, start);
						gain.gain.linearRampToValueAtTime(0.045, start + 0.025);
						gain.gain.linearRampToValueAtTime(0, start + 0.4);
						tone.connect(gain).connect(context.destination);
						const ended = new Promise<void>((resolve) => {
							tone.onended = () => resolve();
						});
						tone.start(start);
						tone.stop(start + 0.41);
						await ended;
						setStatus(
							"If you heard the tone, your computer output works. After Launch, click the desktop to hear your phone.",
						);
					} catch {
						setStatus(
							"Couldn’t play the test tone. Check the tab is unmuted and your computer has an output selected.",
						);
					} finally {
						playing.current = false;
						await context?.close().catch(() => undefined);
					}
				}}
			>
				<mdui-icon-volume-up slot="icon" /> Test headphones
			</mdui-button>
			<p role="status">{status}</p>
		</div>
	);
}
