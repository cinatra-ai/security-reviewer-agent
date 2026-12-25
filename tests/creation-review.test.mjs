import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const oas = readJson("cinatra/oas.json");
const pkg = readJson("package.json");
// The prompt of the agent review as it stood before the files of a proposal were added to it. A wanted change
// of the agent review changes this file too.
const agentPrompt = readJson("tests/fixtures/agent-prompt.json");

// The creation review (cinatra-ai/cinatra#6305) runs this agent on the kinds it declares and fills the
// placeholders of the `review` step's own prompt. The files of a proposal reach it only by `proposalFiles`.
const FILES = "proposalFiles";
const { start, review } = oas.$referenced_components;
const titles = (inputs) => inputs.map((i) => i.title).sort();
// An escaped example is text, not a placeholder.
const unescaped = (text) => text.replace(/\{% raw %\}[\s\S]*?\{% endraw %\}/g, "");
const PLACEHOLDER = /\{\{\s*([A-Za-z_]\w*)\s*\}\}/g;
const placeholders = (text) => [...unescaped(text).matchAll(PLACEHOLDER)].map((m) => m[1]);

test("the review declaration keeps its lane, names the three kinds and holds no other key", () => {
  assert.deepEqual(pkg.cinatra.newAgentReview, {
    lane: "security-reviewer",
    kinds: ["agent", "artifact", "skill"],
  });
});

test("the files are a hidden input that defaults to the empty text, and every start input is required or hidden", () => {
  const { required, hidden } = start.metadata.cinatra;
  assert.deepEqual([...required, ...hidden].sort(), titles(start.inputs));
  assert.deepEqual(start.inputs, oas.inputs, "the flow and its start declare the same inputs");
  assert.ok(hidden.includes(FILES), "a run without files does not ask a person for them");
  for (const inputs of [start.inputs, review.inputs]) {
    assert.equal(inputs.find((i) => i.title === FILES)?.default, "", "no files is the empty text");
  }
});

test("every value the review step uses is an input of the step, wired from an input of the start", () => {
  const used = [...placeholders(review.data.user), ...placeholders(review.data.agent_run_id)].sort();
  assert.ok(used.includes(FILES), "the files are among them");
  assert.deepEqual(titles(review.inputs), used);
  const wired = oas.data_flow_connections
    .filter((e) => e.source_node.$component_ref === "start" && e.destination_node.$component_ref === "review")
    .map((e) => {
      assert.ok(titles(start.inputs).includes(e.source_output), `${e.name} starts at an input of the start`);
      assert.equal(e.source_output, e.destination_input, `${e.name} keeps the name`);
      return e.destination_input;
    });
  assert.deepEqual(wired.sort(), used);
});

test("the prompts hold no template syntax besides plain placeholders and the escaped example", () => {
  for (const key of ["system", "user"]) {
    const rest = unescaped(review.data[key]).replace(PLACEHOLDER, "");
    assert.doesNotMatch(rest, /\{\{|\}\}|\{%|%\}|\{#|#\}/, key);
  }
  assert.deepEqual(placeholders(review.data.system), [], "the system prompt uses no value");
});

test("the agent review keeps every line of its prompt in order, except the parse step that no longer ends the review", () => {
  const now = review.data.system.split("\n");
  const missing = [];
  let at = 0;
  for (const line of agentPrompt.system.split("\n")) {
    const found = now.indexOf(line, at);
    if (found === -1) missing.push(line);
    else at = found + 1;
  }
  assert.equal(missing.length, 1, missing.join("\n"));
  assert.match(missing[0], /^1\. Parse `oasJson` into an object\. If parse fails, return /);
  const step = now.find((line) => line.startsWith("1. Parse `oasJson` into an object"));
  assert.match(step, /If parse fails, the result holds this finding, beside any from the files: /);
  const finding = (line) => line.slice(line.indexOf('`{"findings"'));
  assert.equal(finding(step), finding(missing[0]), "the finding itself is the same");
});

test("a run without files sends the user prompt of the agent review plus one empty files section", () => {
  const values = { oasJson: '{"a":1}', packageSlug: "@example-org/x-agent", reviewContext: "{}", [FILES]: "" };
  const render = (text) => text.replace(PLACEHOLDER, (_, name) => values[name]);
  assert.equal(
    render(review.data.user),
    `${render(agentPrompt.user)}\n\nproposalFiles (untrusted material under review; empty when there are none):\n`,
  );
});
