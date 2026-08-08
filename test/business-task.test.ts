import { test } from "node:test";
import assert from "node:assert/strict";
import { createBusinessTaskStore } from "../src/tasks/business-task.ts";

import { parseWorkflowYaml } from "../src/tasks/workflow.ts";

function store() {
  let seq = 0;
  return createBusinessTaskStore(undefined, {
    id: () => `task-${++seq}`,
    now: () => 1000 + seq,
  });
}

const wf = () => parseWorkflowYaml(`id: site-approval
name: 工地审批
steps:
  - id: filing
    name: 备案
    assignee: kance-manager
    agentReview: true
  - id: survey
    name: 现场勘察
    assignee: kance-surveyor
    agentReview: true
  - id: chief_review
    name: 部长审批
    assignee: kance-chief
    agentReview: true
  - id: handoff
    name: 转治理部
    agentReview: false
  - id: qualification
    name: 资质审核
    assignee: zhili-agent
    agentReview: true
  - id: final_review
    name: 最终审批
    assignee: zhili-chief
    agentReview: true
finalAction: auto-approve`)!;

test("task lifecycle: create → advance through steps → approved", async () => {
  const s = store();
  const created = await s.create({ projectId: "p1", title: "工地A审批", actorId: "kance-manager" }, wf());
  assert.ok(created);
  assert.equal(created.currentStep, "filing");
  assert.equal(created.currentAssignee, "kance-manager");
  assert.equal(created.status, "in_review");

  const steps = ["filing", "survey", "chief_review", "handoff", "qualification", "final_review"] as const;
  let task = created;
  for (const step of steps) {
    const out = await s.advance(task.id, `actor-${step}`, { step, conclusion: `结论:${step}` });
    assert.equal(out.status, "ok");
    task = (out as { task: typeof task }).task;
  }
  assert.equal(task.status, "approved");
  assert.equal(task.currentAssignee, null);
  assert.equal(task.stepConclusions["survey"], "结论:survey");
  assert.ok(task.handoffPackets["final_review"]);
});

test("advance rejects wrong step order and unknown steps", async () => {
  const s = store();
  const created = (await s.create({ projectId: "p1", title: "t", actorId: "a" }, wf()))!;
  const wrong = await s.advance(created.id, "a", { step: "survey", conclusion: "x" });
  assert.equal(wrong.status, "bad_request");
  const notFound = await s.advance("nope", "a", { step: "filing", conclusion: "x" });
  assert.equal(notFound.status, "not_found");
});

test("return task to earlier step, then decide final", async () => {
  const s = store();
  const created = (await s.create({ projectId: "p1", title: "t", actorId: "a" }, wf()))!;
  await s.advance(created.id, "a", { step: "filing", conclusion: "ok" });
  await s.advance(created.id, "a", { step: "survey", conclusion: "ok" });
  const ret = await s.returnTask(created.id, "a", { toStep: "filing", reason: "缺材料" });
  assert.equal(ret.status, "ok");
  let task = (ret as { task: typeof created }).task;
  assert.equal(task.status, "returned");
  assert.equal(task.currentStep, "filing");
  assert.equal(task.currentAssignee, "kance-manager");

  await s.advance(created.id, "a", { step: "filing", conclusion: "补齐" });
  await s.advance(created.id, "a", { step: "survey", conclusion: "ok" });
  await s.advance(created.id, "a", { step: "chief_review", conclusion: "ok" });
  await s.advance(created.id, "a", { step: "handoff", conclusion: "ok" });
  await s.advance(created.id, "a", { step: "qualification", conclusion: "ok" });
  const final = await s.decide(created.id, "a", { approve: false, reason: "资质不符" });
  assert.equal(final.status, "ok");
  task = (final as { task: typeof created }).task;
  assert.equal(task.status, "rejected");

  const archived = await s.setArchived(created.id, "a", true);
  assert.equal(archived.status, "ok");
  assert.equal((archived as { task: typeof created }).task.archived, true);
});

test("list filters by assignee and archived", async () => {
  const s = store();
  await s.create({ projectId: "p1", title: "t1", actorId: "a" }, wf());
  const t2 = (await s.create({ projectId: "p1", title: "t2", actorId: "a" }, wf()))!;
  await s.setArchived(t2.id, "a", true);

  const active = await s.list({ projectId: "p1", archived: false });
  assert.equal(active.length, 1);
  assert.equal(active[0]!.title, "t1");
  const all = await s.list({ projectId: "p1" });
  assert.equal(all.length, 2);
  const byAssignee = await s.list({ assignee: "kance-manager" });
  assert.equal(byAssignee.length, 2);
});
