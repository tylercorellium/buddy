import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = fs.readFileSync(path.join(root, "public", "app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "public", "app.css"), "utf8");
const html = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");

test("campaign review renders informed decision sections before exact approval", () => {
  const render = app.slice(app.indexOf("function renderCampaign(campaign)"), app.indexOf("async function acknowledgeCampaignWarnings"));
  const order = [
    "renderPlanningDisposition(campaign)",
    "renderCampaignBasis(campaign)",
    "renderCampaignCriteriaAndControls(campaign)",
    "renderCampaignStages(campaign)",
    "renderCampaignAuthority(campaign)",
    "renderApprovalDecision(campaign)",
  ].map((call) => render.indexOf(call));
  assert.ok(order.every((index) => index >= 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(app, /Approval is blocked because/);
  assert.match(app, /Only these tasks enter the scheduler/);
  assert.match(app, /maximum planned .* impact/);
});

test("campaign question and task editors expose complete review controls", () => {
  assert.match(app, /aria-labelledby/);
  assert.match(app, /campaign-answer-error/);
  assert.match(html, /id="task-context"/);
  assert.match(app, /context: els\.taskContext\.value\.trim\(\)/);
  assert.match(app, /evidence retention/);
  assert.match(app, /dependency terms/);
  assert.match(app, /stop conditions/);
  assert.match(html, /id="task-recovery-prerequisites"/);
  assert.match(html, /id="task-recovery-finalizers"/);
  assert.match(app, /Known-state prerequisite .* invalid type/);
  assert.match(app, /Cleanup finalizer .* input must be valid JSON/);
  assert.match(app, /request scoped waiver/);
  assert.match(app, /control-waivers/);
  assert.match(app, /passing/);
  assert.match(app, /expiresAt/);
  assert.match(app, /campaign\.status === "awaiting_approval"/);
  assert.match(app, /campaign\.status === "checkpointing"/);
  assert.match(app, /Required limitation on all resulting claims/);
  assert.match(html, /id="campaign-resolve-references"/);
  assert.match(app, /external source provenance/);
  assert.match(app, /source\.extractedText\.slice\(0, 1000\)/);
});

test("campaign review has narrow-width and keyboard affordances", () => {
  const narrow = css.slice(css.indexOf("@media (max-width: 420px)"));
  assert.match(narrow, /campaign-review-grid/);
  assert.match(narrow, /campaign-decision-actions/);
  assert.match(narrow, /flex-wrap: wrap/);
  assert.match(css, /campaign-action:focus-visible/);
  assert.match(css, /campaign-list-item:focus-visible/);
}
);
