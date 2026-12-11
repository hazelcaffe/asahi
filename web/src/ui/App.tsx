import { useSyncExternalStore } from "react";
import { Controller } from "../asahi/controller";
import { watchController } from "../diagnostics/client";
import { AppBar } from "./Brand";
import { Diagnostics } from "./Diagnostics";
import { Live } from "./Live";
import { Onboarding } from "./Onboarding";

// Only one, because it listens for USB and page events for as long as the page is open.
const controller = new Controller();
watchController(controller);

export function App() {
	const state = useSyncExternalStore(controller.subscribe, controller.getState);
	if (state.step === "live") return <Live controller={controller} state={state} />;
	return (
		<div className="app">
			<AppBar logo="./logo.webp">
				<Diagnostics />
			</AppBar>
			<Onboarding controller={controller} state={state} />
		</div>
	);
}
