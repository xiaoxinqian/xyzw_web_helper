import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import process from "node:process";
import { g_utils } from "../../src/utils/bonProtocol.js";

const payload = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(Buffer.from(g_utils.encode(payload, "lx")));
