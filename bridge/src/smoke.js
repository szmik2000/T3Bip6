// Quick check that the bridge can reach T3: lists recent threads and reads one.
//   npm run smoke [threadId]
import { listThreads, getThread } from "./threads.js";

const threads = await listThreads({ limit: 5 });
for (const t of threads.items) console.log(`${t.status.padEnd(10)} ${t.id}  ${t.title}  (${t.project})`);
const id = process.argv[2] || threads.items[0]?.id;
if (id) {
  const thread = await getThread(id, { limit: 4 });
  console.log(JSON.stringify(thread, null, 2).slice(0, 4000));
}
process.exitCode = 0;
setTimeout(() => process.exit(), 100);
