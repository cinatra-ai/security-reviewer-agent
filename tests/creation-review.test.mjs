import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

// The creation review (cinatra-ai/cinatra#6305) runs this agent on the kinds it declares and fills the
// placeholders of the `review` step's own prompt. The files of a proposal reach it only by `proposalFiles`.
const FILES = "proposalFiles";
const { start, review } = oas.$referenced_components;
const titles = (inputs) => inputs.map((i) => i.title).sort();
// The names a prompt template interpolates; an escaped example is text, not a placeholder.
const placeholders = (text) =>
  [...text.replace(/\{% raw %\}[\s\S]*?\{% endraw %\}/g, "").matchAll(/\{\{\s*(.*?)\s*\}\}/g)].map((m) => m[1]);

test("the review declaration keeps its lane, names the three kinds and holds no other key", () => {
  assert.deepEqual(pkg.cinatra.newAgentReview, {
    lane: "security-reviewer",
    kinds: ["agent", "artifact", "skill"],
  });
});

test("the review step's prompt takes the files of the proposal once, beside the three other values", () => {
  assert.deepEqual(placeholders(review.data.user).sort(), ["oasJson", "packageSlug", FILES, "reviewContext"]);
  assert.deepEqual(placeholders(review.data.system), [], "the system prompt interpolates nothing");
});

test("every value the review step interpolates is an input of the step and wired from the start", () => {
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

test("every start input is required or hidden, never both, and every hidden one has a default", () => {
  const { required, hidden } = start.metadata.cinatra;
  assert.deepEqual([...required, ...hidden].sort(), titles(start.inputs));
  assert.deepEqual(start.inputs, oas.inputs, "the flow and its start declare the same inputs");
  assert.ok(hidden.includes(FILES), "a run without files does not ask a person for them");
  for (const input of start.inputs.filter((i) => hidden.includes(i.title))) {
    assert.ok(Object.hasOwn(input, "default"), `${input.title} has a default`);
  }
  for (const inputs of [start.inputs, review.inputs]) {
    assert.equal(inputs.find((i) => i.title === FILES)?.default, "", "no files is the empty text");
  }
});

// A step that returns early would leave the files of the proposal unread, for example a script beside a
// flow that does not parse.
test("only the last step of the review returns, and the step before it reads the files", () => {
  const steps = review.data.system
    .split("## Steps\n")[1]
    .split("\n## ")[0]
    .split("\n")
    .filter((line) => /^\d+\. /.test(line));
  const returning = steps.filter((line) => /\breturn\b/i.test(line));
  assert.deepEqual(returning, [steps.at(-1)]);
  assert.match(steps.at(-2), /^\d+\. Read the files one by one/);
});
