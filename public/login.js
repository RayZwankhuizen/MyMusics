import { request } from "./manage-api.mjs";

// Only return to a page on this server.
function destination() {
	const next = new URLSearchParams(location.search).get("next") || "/";
	const url = new URL(next, location.origin);
	return url.origin === location.origin ? `${url.pathname}${url.search}${url.hash}` : "/";
}

document.querySelector("#login-password").focus();
document.querySelector("#login-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const status = document.querySelector("#login-status");
	status.textContent = "";
	try {
		await request("/api/auth/login", "POST", { password: document.querySelector("#login-password").value });
		location.replace(destination());
	} catch (error) {
		status.textContent = error.message;
	}
});
