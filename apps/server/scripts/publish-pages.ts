/**
 *   npm run publish:pages                 build, check for leaks, show what changes (nothing is committed)
 *   npm run publish:pages -- --yes        also replace the local gh-pages branch with one commit
 *   npm run publish:pages -- --yes --push also force-push gh-pages to the repository in settings
 */
import { buildSite, publish } from "../src/publish.js";
import { loadSettings } from "../src/store.js";

const args = new Set(process.argv.slice(2));
const s = loadSettings();
const site = await buildSite(s);
const { added, changed, removed } = site.changes;
console.log(`Site: ${site.outDir}`);
console.log(`${site.index.papers.length} papers to publish, ${site.excluded.length} left out (hidden, trashed or needing review)`);
console.log(`Added ${added.length}, changed ${changed.length}, removed ${removed.length}`);
for (const [label, ids] of [["+", added], ["~", changed], ["-", removed]] as const) for (const id of ids) console.log(`  ${label} ${id}`);
if (site.problems.length) {
  console.error(`\nStopped. The site would contain private data:\n  ${site.problems.join("\n  ")}`);
  process.exit(1);
}
if (!args.has("--yes")) {
  console.log("\nNothing committed. Run again with --yes to commit to gh-pages, and --push to upload.");
  process.exit(0);
}
const r = await publish(s, { push: args.has("--push") });
console.log(`\nCommitted ${r.commit} to ${s.publish.branch}${r.pushedAt ? ` and pushed. Site: ${r.url}` : " (not pushed)"}`);
