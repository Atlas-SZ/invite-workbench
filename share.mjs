export function escapeAttr(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// WeChat reads Open Graph tags and needs an absolute image URL it can fetch,
// so the published HTML gets these injected right before upload.
export function injectShareMeta(html, meta = {}) {
  const tags = [
    '<meta property="og:type" content="website">',
    `<meta property="og:title" content="${escapeAttr(meta.title)}">`,
    `<meta property="og:description" content="${escapeAttr(meta.description)}">`,
    `<meta property="og:url" content="${escapeAttr(meta.url)}">`,
    meta.coverUrl ? `<meta property="og:image" content="${escapeAttr(meta.coverUrl)}">` : "",
    meta.coverUrl ? '<meta property="og:image:width" content="1200">' : "",
    meta.coverUrl ? '<meta property="og:image:height" content="630">' : "",
    `<meta name="description" content="${escapeAttr(meta.description)}">`,
    meta.coverUrl ? `<meta itemprop="image" content="${escapeAttr(meta.coverUrl)}">` : ""
  ].filter(Boolean).join("");
  return html.includes("</head>") ? html.replace("</head>", `${tags}</head>`) : html;
}
