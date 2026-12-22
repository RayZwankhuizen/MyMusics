export function wireManageVolume({ el, request }) {
	const box = el("#host-normalize");
	const status = el("#host-normalize-status");
	request("/api/host-player/audio-device")
		.then((settings) => {
			box.checked = settings.normalize !== false;
			box.disabled = false;
		})
		.catch((error) => {
			status.textContent = error.message;
		});
	box.addEventListener("change", async () => {
		try {
			await request("/api/host-player/normalize", "PUT", { normalize: box.checked });
			status.textContent = box.checked ? "Volume levelling is on." : "Volume levelling is off.";
		} catch (error) {
			box.checked = !box.checked;
			status.textContent = error.message;
		}
	});
}
