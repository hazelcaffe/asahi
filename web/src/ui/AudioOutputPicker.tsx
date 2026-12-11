import type { AsahiState, Controller } from "../asahi/controller";

export function AudioOutputPicker({
	controller,
	state,
	live = false,
}: {
	controller: Controller;
	state: AsahiState;
	live?: boolean;
}) {
	const needsClick = state.sound === "needs-click";
	const retry =
		live && state.desktop === "up" && state.audioOutput === "computer" && (needsClick || state.sound === "failed");
	return (
		<div className="audio-output">
			<label>
				<span>Audio output</span>
				<select
					value={state.audioOutput}
					onChange={(event) =>
						controller.setAudioOutput(event.target.value === "phone" ? "phone" : "computer")
					}
				>
					<option value="computer">Computer (USB)</option>
					<option value="phone">Phone / Bluetooth</option>
				</select>
			</label>
			{retry ? (
				<mdui-button variant="text" onClick={() => controller.setAudioOutput("computer")}>
					{needsClick ? "Enable sound" : "Retry sound"}
				</mdui-button>
			) : null}
		</div>
	);
}
