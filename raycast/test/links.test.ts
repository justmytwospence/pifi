import assert from "node:assert/strict";
import { test } from "node:test";
import { webBase, webLinks } from "../src/lib/links.ts";

test("webBase prefers publicUrl", () => {
  assert.equal(webBase("https://pifi.example.com/", "https://internal.lan:7400"), "https://pifi.example.com");
});

test("webBase falls back to the coordinator URL for a loopback publicUrl seen from elsewhere", () => {
  assert.equal(webBase("http://127.0.0.1:7400", "https://pifi.example.com"), "https://pifi.example.com");
  assert.equal(webBase("http://localhost:7400", "http://localhost:7400"), "http://localhost:7400");
});

test("webBase copes with a missing or invalid publicUrl", () => {
  assert.equal(webBase("", "https://pifi.example.com/"), "https://pifi.example.com");
  assert.equal(webBase("not a url", "https://pifi.example.com"), "https://pifi.example.com");
  assert.equal(webBase(undefined, "https://pifi.example.com"), "https://pifi.example.com");
});

test("deep links", () => {
  const l = webLinks("https://pifi.example.com/");
  assert.equal(l.session("ses_1"), "https://pifi.example.com/code/ses_1");
  assert.equal(l.session("ses 1", "int/1"), "https://pifi.example.com/code/ses%201?interaction=int%2F1");
  assert.equal(l.task("tsk_9"), "https://pifi.example.com/tasks/tsk_9");
  assert.equal(l.tasks, "https://pifi.example.com/tasks");
  assert.equal(l.board, "https://pifi.example.com/board");
  assert.equal(l.attention, "https://pifi.example.com/attention");
  assert.equal(l.queue, "https://pifi.example.com/queue");
  assert.equal(l.hosts, "https://pifi.example.com/settings/hosts");
});

test("coordinator-supplied deep links are prefixed, and never leave the origin", () => {
  const l = webLinks("https://pifi.example.com");
  assert.equal(l.path("/code/ses_1?interaction=i1"), "https://pifi.example.com/code/ses_1?interaction=i1");
  assert.equal(l.path("https://evil.example.com/x"), "https://pifi.example.com/attention");
  assert.equal(l.path("//evil.example.com/x"), "https://pifi.example.com/attention");
  assert.equal(l.path(null), "https://pifi.example.com/attention");
  assert.equal(l.path("", "/board"), "https://pifi.example.com/board");
});
