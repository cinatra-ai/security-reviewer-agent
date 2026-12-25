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

// The review is a flat list of blocks that all run. A jump from one block to a later one leaves out what stands
// between them, for example the files beside a flow that does not parse. These tests pin the shape of the prompt
// text; they do not show what a model makes of it.
const JUMP_PHRASES = [
  "go to",
  "goto",
  "skip to",
  "skip the",
  "jump to",
  "move on to",
  "proceed to",
  "proceed directly",
  "continue with",
  "continue at",
  "stop here",
  "stop the review",
  "end the review",
  "ends the review",
  "early return",
];
const [preamble, ...sections] = review.data.system.split("## Checks\n")[1].split("\n## ")[0].split(/^### /m);
const blocks = sections.map((section) => {
  const [title, ...body] = section.split("\n");
  return { title, body: body.join("\n") };
});
const block = (title) => blocks.find((b) => b.title === title)?.body ?? "";

test("the prompt holds no jump phrase and no step number, and no block before the result returns", () => {
  const text = review.data.system.toLowerCase();
  assert.deepEqual(JUMP_PHRASES.filter((phrase) => text.includes(phrase)), []);
  assert.doesNotMatch(text, /\bstep \d/);
  const returning = blocks.filter((b) => /\breturn/i.test(b.body)).map((b) => b.title);
  assert.deepEqual(returning, ["D. Result"]);
});

test("the four blocks stand once each in the fixed order, and the text above them says that all run", () => {
  assert.deepEqual(
    blocks.map((b) => b.title),
    ["A. Kind consistency", "B. Agent flow", "C. Files", "D. Result"],
  );
  assert.match(preamble, /All blocks run for every proposal, in the order below\./);
  assert.match(preamble, /no outcome of one block cancels another/);
});

test("each check block opens with its own condition and names the findings that are its own", () => {
  assert.match(block("A. Kind consistency").trim(), /^This check always runs, with or without an agent flow\./);
  assert.match(block("B. Agent flow").trim(), /^If the kind of the request is agent, whatever the manifest says,/);
  assert.match(block("C. Files").trim(), /^If files are present, whatever the kind and whatever blocks A and B found,/);
  const codes = blocks.map((b) => [...b.body.matchAll(/"code":"([a-z_]+)"/g)].map((m) => m[1]));
  assert.deepEqual(codes, [
    ["unclear_kind"],
    ["unparseable_oas"],
    ["files_incomplete", "files_not_handed_over"],
    [],
  ]);
});
