export function wireManagePassword({ el, request }) {
	const form = el("#password-form");
	const status = el("#password-status");
	form.addEventListener("submit", async (event) => {
		event.preventDefault();
		try {
			const result = await request("/api/auth/password", "PUT", {
				current: el("#password-current").value,
				password: el("#password-new").value,
			});
			form.reset();
			status.textContent = result.passwordSet
				? "Password saved. Other devices have to log in again."
				: "Password removed.";
		} catch (error) {
			status.textContent = error.message;
		}
	});
}
