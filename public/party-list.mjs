// Queue and result lines, used by the party screen and the guest page.
export function button(label, onClick, name = label) {
	const node = document.createElement("button");
	node.type = "button";
	node.textContent = label;
	node.setAttribute("aria-label", name);
	node.addEventListener("click", onClick);
	return node;
}

function line(className, value) {
	const node = document.createElement("div");
	node.className = className;
	node.textContent = value;
	return node;
}

// Same list item as the YouTube page.
export function row(item, buttons) {
	const li = document.createElement("li");
	const image = document.createElement("img");
	image.alt = "";
	image.src = item.thumbnail;
	const copy = document.createElement("div");
	copy.append(
		line("item-kind", item.source === "youtube" ? "YouTube" : "My music"),
		line("item-title", item.title),
		line("item-author", item.artist || "Unknown artist"),
	);
	const actions = line("item-actions", "");
	actions.append(...buttons);
	li.append(image, copy, actions);
	return li;
}

export function youtubeId(value) {
	try {
		const url = new URL(value);
		if (url.hostname === "youtu.be") return url.pathname.slice(1);
		if (/(^|\.)youtube\.com$/.test(url.hostname)) return url.searchParams.get("v") || "";
	} catch {}
	return "";
}
