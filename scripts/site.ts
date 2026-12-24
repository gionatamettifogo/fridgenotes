// Build only the files intended for a public static host.
import { rmSync } from "node:fs";
const out = "dist/public/";
rmSync(out, { recursive: true, force: true });

const assets = [
  "lake.svg",
  "print.png",
  "seeed.jpg",
  "pair.png",
  "wifi.png",
  "ready.png",
  "style.css",
];
for (const file of assets)
  await Bun.write(out + file, Bun.file("site/" + file));

const links = (html: string) =>
  html
    .replace(/href="([^":]+?)\.md(?=["#])/g, 'href="$1.html"')
    .replace(/href="(\.\.\/)?LICENSE"/g, 'href="$1LICENSE.html"');
const home = await Bun.file("site/index.html").text();
await Bun.write(
  out + "index.html",
  links(home.replaceAll('href="../', 'href="')),
);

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
  await Bun.write(
    out + file.replace(/\.md$/, "") + ".html",
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fridge Notes · ${file}</title>
 <style>body{max-width:760px;margin:3rem auto;padding:0 5%;font:17px/1.6 system-ui;color:#203d36;background:#faf8ef;overflow-wrap:anywhere}a{color:#aa3620}pre,table{display:block;overflow:auto;background:white;padding:1rem}td,th{padding:.5rem;text-align:left}img{max-width:100%;height:auto}summary{cursor:pointer}</style>
 <a href="${root}index.html">← Fridge Notes</a><main>${body}</main></html>`,
  );
}
