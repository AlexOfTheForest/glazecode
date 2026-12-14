// Fake editor host so the webview UIs can be previewed in a normal browser (dev only).
window.__emit = (m) => window.dispatchEvent(new MessageEvent('message', { data: m }));
