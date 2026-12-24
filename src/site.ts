// Only these generated pages and named assets are public.
export const pages = new Map<string, string | Bun.BunFile>();

const assets = [
  "family.webp",
  "seeed.jpg",
  "pair.png",
  "wifi.png",
  "ready.png",
  "style.css",
];
for (const file of assets) pages.set(file, Bun.file("site/" + file));

const links = (html: string) =>
  html
    .replace(/href="([^":]+?)\.md(?=["#])/g, 'href="$1.html"')
    .replace(/href="(\.\.\/)?LICENSE"/g, 'href="$1LICENSE.html"');
let home = await Bun.file("site/index.html").text();
const repository = process.env.GITHUB_REPOSITORY_URL;
if (
  repository &&
  /^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repository)
) {
  home = home.replace('hidden href="#repository"', `href="${repository}"`);
}
pages.set("index.html", links(home.replaceAll('href="../', 'href="')));

for (const file of [
  "README.md",
  "AGENTS.md",
  "docs/diy.md",
  "docs/server.md",
  "docs/updates.md",
  "LICENSE",
]) {
  const root = file.startsWith("docs/") ? "../" : "";
  const source = await Bun.file(file).text();
  const body = links(Bun.markdown.html(source, { headings: { ids: true } }))
    .replaceAll('src="site/', 'src="')
    .replaceAll('href="site/index.html"', 'href="index.html"');
  pages.set(
    file.replace(/\.md$/, "") + ".html",
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fridge Notes · ${file}</title>
 <style>body{max-width:760px;margin:3rem auto;padding:0 5%;font:17px/1.6 system-ui;color:#203d36;background:#faf8ef;overflow-wrap:anywhere}a{color:#aa3620}pre,table{display:block;overflow:auto;background:white;padding:1rem}td,th{padding:.5rem;text-align:left}img{max-width:100%;height:auto}summary{cursor:pointer}</style>
 <a href="${root}index.html">← Fridge Notes</a><main>${body}</main></html>`,
  );
}

export function siteResponse(path: string, method: string) {
  if (method !== "GET" && method !== "HEAD") return;
  const page = pages.get(path === "/" ? "index.html" : path.slice(1));
  if (!page) return;
  return new Response(method === "HEAD" ? null : page, {
    headers: {
      "Content-Type":
        typeof page === "string" ? "text/html; charset=utf-8" : page.type,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
    },
  });
}
