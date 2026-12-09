// Pulls the "Equipment Inventory" list from Notion and writes gear.json.
// Runs in GitHub Actions (see .github/workflows/sync-notion.yml).
// Needs the NOTION_TOKEN secret, from a Notion integration that has access to the database.
import { writeFile, readFile } from "node:fs/promises";

const TOKEN = process.env.NOTION_TOKEN;
const DATA_SOURCE_ID = process.env.NOTION_DATA_SOURCE_ID || "029306c6-3421-4f34-986a-bde8430393ca";
const OUT = "gear.json";

if (!TOKEN) {
  console.error("NOTION_TOKEN is not set. Add it under Settings → Secrets and variables → Actions.");
  process.exit(1);
}

const text = (arr) => (arr || []).map((t) => t.plain_text).join("").trim();

// Turn any Notion property into plain text (or a number for number properties).
function value(p) {
  if (!p) return "";
  switch (p.type) {
    case "title": return text(p.title);
    case "rich_text": return text(p.rich_text);
    case "number": return p.number ?? "";
    case "select": return p.select?.name ?? "";
    case "status": return p.status?.name ?? "";
    case "multi_select": return p.multi_select.map((o) => o.name).join(", ");
    case "url": return p.url ?? "";
    case "email": return p.email ?? "";
    case "phone_number": return p.phone_number ?? "";
    case "checkbox": return p.checkbox ? "Yes" : "";
    case "formula": return p.formula?.[p.formula?.type] ?? "";
    case "unique_id": return [p.unique_id?.prefix, p.unique_id?.number].filter(Boolean).join("-");
    default: return "";
  }
}

async function query(cursor) {
  const res = await fetch(`https://api.notion.com/v1/data_sources/${DATA_SOURCE_ID}/query`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Notion-Version": "2025-09-03",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
  });
  if (!res.ok) {
    const body = await res.text();
    if (res.status === 404 || res.status === 403) {
      console.error("Notion can't see the database. In Notion, open Equipment Inventory → ••• → Connections and add your integration.");
    }
    throw new Error(`Notion API ${res.status}: ${body}`);
  }
  return res.json();
}

const rows = [];
let cursor;
do {
  const page = await query(cursor);
  for (const r of page.results) {
    if (r.in_trash || r.archived) continue;
    const row = { url: r.url };
    for (const [name, p] of Object.entries(r.properties)) {
      if (p.type === "date") {
        if (p.date?.start) row[`date:${name}:start`] = p.date.start.slice(0, 10);
      } else {
        row[name] = value(p);
      }
    }
    rows.push(row);
  }
  cursor = page.has_more ? page.next_cursor : undefined;
} while (cursor);

if (!rows.length) {
  console.error("Notion returned no items. Leaving gear.json unchanged.");
  process.exit(1);
}

rows.sort((a, b) => String(a.url).localeCompare(String(b.url)));

// Only bump the timestamp when the list itself changed, so unchanged runs make no commit.
let previous = null;
try { previous = JSON.parse(await readFile(OUT, "utf8")); } catch {}
const same = previous && JSON.stringify(previous.results) === JSON.stringify(rows);
const out = { generated_at: same ? previous.generated_at : new Date().toISOString(), results: rows };
await writeFile(OUT, JSON.stringify(out, null, 2) + "\n");
console.log(same ? `No changes (${rows.length} items).` : `Wrote ${rows.length} items to ${OUT}.`);
