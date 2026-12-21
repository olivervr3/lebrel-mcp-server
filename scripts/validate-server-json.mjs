// Validates server.json against the JSON schema it names, fetched from the MCP registry's site.
import { readFile } from "node:fs/promises";

import Ajv from "ajv";
import addFormats from "ajv-formats";

const server = JSON.parse(await readFile(new URL("../server.json", import.meta.url), "utf8"));
const response = await fetch(server.$schema);
if (!response.ok) throw new Error(`could not fetch ${server.$schema}: HTTP ${response.status}`);
const schema = await response.json();

const ajv = new Ajv.default({ allErrors: true, strict: false });
addFormats.default(ajv);
const validate = ajv.compile(schema);
if (!validate(server)) {
  console.error(JSON.stringify(validate.errors, null, 2));
  process.exit(1);
}
console.log(`server.json is valid against ${server.$schema}`);
console.log(`name: ${server.name} | version: ${server.version} | description: ${server.description.length}/100 characters`);
