(function() {
	// src/color-scheme.ts
	/**
	* The extension's offscreen document: a service worker cannot read the browser's colour scheme, so this page reports
	* it to the worker at load and on every change, and the worker shows the toolbar icon drawn for that scheme.
	*/
	const query = matchMedia("(prefers-color-scheme: dark)");
	const report = () => {
		chrome.runtime.sendMessage({ colorScheme: query.matches ? "dark" : "light" });
	};
	query.addEventListener("change", report);
	report();
})();
