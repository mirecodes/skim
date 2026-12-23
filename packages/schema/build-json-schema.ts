/**
 * Writes the JSON Schemas passed to `claude -p --json-schema`.
 * Keep target "draft-7": Claude Code 2.1.356 rejects zod's default (draft 2020-12) with
 * `no schema with key or ref "https://json-schema.org/draft/2020-12/schema"`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AnalysisResult, Digest, FixResult, VerificationResult } from "./schema.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
for (const [name, schema] of Object.entries({ analysis: AnalysisResult, verification: VerificationResult, fix: FixResult, digest: Digest }))
  fs.writeFileSync(path.join(dir, `${name}.schema.json`), JSON.stringify(z.toJSONSchema(schema, { target: "draft-7", io: "input" }), null, 2) + "\n");
