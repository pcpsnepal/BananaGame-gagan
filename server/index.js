// Written with help from an AI coding agent.
import { build } from './app.js';
// Data lives in data.db (SQLite). An old data.json from the JSON-file version is imported once, on the first start.
build({ dataFile: new URL('./data.db', import.meta.url).pathname, importFrom: new URL('./data.json', import.meta.url).pathname }).listen({ port: 3001 }, () => console.log('API on :3001'));
