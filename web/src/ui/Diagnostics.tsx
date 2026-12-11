import { useSyncExternalStore } from "react";
import { available, getDiagnostics, setSharing, subscribe } from "../diagnostics/client";

export function Diagnostics() {
	const { id, status } = useSyncExternalStore(subscribe, getDiagnostics);
	if (!available) return null;
	return (
		<details className="diagnostics">
			<summary>{id ? "Diagnostics on" : "Diagnostics"}</summary>
			<div>
				<p>
					Share this tab’s Asahi errors, console event categories, and USB, network, video and audio status
					for troubleshooting. Reports expire after 48 hours. Message arguments, passwords, browsing
					destinations and device contents are excluded.
				</p>
				<label>
					<input
						type="checkbox"
						checked={Boolean(id)}
						onChange={(event) => setSharing(event.target.checked)}
					/>{" "}
					Share diagnostics
				</label>
				{id ? (
					<p role="status">
						{status} · Report ID: <code>{id}</code>
					</p>
				) : null}
			</div>
		</details>
	);
}
